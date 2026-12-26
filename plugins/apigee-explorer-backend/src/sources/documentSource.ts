/**
 * A contract document read from a local file or a URL, and kept (LOT-033). The last valid document survives every
 * failure: an unreadable, oversized, refused or invalid update changes the status, never the document. The state is
 * in memory: each backend instance reads its own copy.
 *
 * Nothing here puts a URL, a path or an error message in the state or in a log: a URL may carry a signature, and the
 * URL reader writes the whole URL in its messages. Only an error class and the contract issues (which name no value)
 * are kept.
 */
import type { UrlReaderService } from '@backstage/backend-plugin-api';
import {
  ContractIssue,
  ContractParseResult,
  MAX_DOCUMENT_BYTES,
  SourceConfig,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { createReadStream } from 'fs';
import { realpath, stat } from 'fs/promises';
import path from 'path';
import { Readable } from 'stream';
import { raceAbort } from '../apigee/abort';

/** Errors and warnings kept in the state, the first ones. */
export const MAX_REPORTED_ISSUES = 50;

export type DocumentStatus =
  /** No source is configured. */
  | 'not-configured'
  /** Configured, not read yet. */
  | 'loading'
  | 'ok'
  /** The last read failed (unreachable, timed out). */
  | 'stale'
  /** The last read returned a document the contract refuses. */
  | 'invalid-update'
  | 'too-large'
  /** The location is not allowed: nothing was requested. */
  | 'refused';

export interface DocumentState<T> {
  status: DocumentStatus;
  /** The last valid document; absent until one was read. Never an empty stand-in. */
  document?: T;
  /** When `document` was read. */
  fetchedAt?: string;
  /** When the last attempt ended. */
  checkedAt?: string;
  /** Why the last attempt failed: a short class (`ENOENT`, `host-not-allowed`, an error name). */
  errorClass?: string;
  errors: ContractIssue[];
  warnings: ContractIssue[];
}

export interface DocumentSourceOptions<T> {
  config: SourceConfig | undefined;
  parse: (text: string) => ContractParseResult<T>;
  reader: UrlReaderService;
  /** `apigeeExplorer.allowedFetchHosts`: the only hosts a URL may name. */
  allowedFetchHosts: string[];
  /** The directory a local `path` must stay in, links resolved. */
  baseDir: string;
  /** Bound on one read. */
  timeoutMs: number;
  now?: () => Date;
  /** Bound on the size of a document; {@link MAX_DOCUMENT_BYTES}, the bound of the contracts, when not given. */
  maxBytes?: number;
  /**
   * Why a document that reads and matches its contract cannot be used, given the one in use: it is then refused as an
   * invalid update, and the one in use stays.
   */
  refuse?: (next: T, current: T | undefined) => ContractIssue | undefined;
}

class SourceFailure extends Error {
  constructor(
    readonly status: 'refused' | 'stale' | 'too-large',
    readonly errorClass: string,
  ) {
    super(errorClass);
  }
}

/** `host[:port]` as `URL.host` writes it: lower case, the default https port left out. */
function canonicalHost(entry: string): string | undefined {
  try {
    return new URL(`https://${entry}`).host;
  } catch {
    return undefined;
  }
}

function isInside(base: string, target: string): boolean {
  const relative = path.relative(base, target);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/** Reads a stream and stops as soon as it passes the bound or the signal aborts. */
async function readBounded(
  stream: Readable,
  signal: AbortSignal,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  const onAbort = () => stream.destroy(signal.reason);
  if (signal.aborted) onAbort();
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    // Leaving the loop by an exception destroys the stream, so nothing more is received.
    for await (const chunk of stream) {
      const buffer = Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > maxBytes) {
        throw new SourceFailure('too-large', 'too-large');
      }
      chunks.push(buffer);
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  signal.throwIfAborted();
  return Buffer.concat(chunks);
}

function errorClassOf(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code)) return code;
  // Not `instanceof Error`: an abort reason is a DOMException, which does not always pass it.
  const name = (error as { name?: unknown } | null | undefined)?.name;
  return typeof name === 'string' ? name : 'unknown';
}

export class DocumentSource<T> {
  private state: DocumentState<T>;

  private readonly maxBytes: number;

  constructor(private readonly options: DocumentSourceOptions<T>) {
    this.maxBytes = options.maxBytes ?? MAX_DOCUMENT_BYTES;
    this.state = {
      status: options.config ? 'loading' : 'not-configured',
      errors: [],
      warnings: [],
    };
  }

  getState(): DocumentState<T> {
    return this.state;
  }

  /** One attempt. It never throws: the outcome is the returned state. */
  async refresh(signal?: AbortSignal): Promise<DocumentState<T>> {
    const { config, parse } = this.options;
    if (!config) return this.state;
    const timeout = AbortSignal.timeout(this.options.timeoutMs);
    const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const at = () => (this.options.now?.() ?? new Date()).toISOString();
    try {
      // Raced as a whole: a file system that never answers does not end a read on its own either.
      const body = await raceAbort(
        'url' in config
          ? this.readUrl(config.url, bounded)
          : this.readFile(config.path, bounded),
        bounded,
      );
      // A byte order mark is not JSON; some tools that write UTF-8 add one.
      const result = parse(body.toString('utf8').replace(/^\uFEFF/, ''));
      const checkedAt = at();
      const refusal = result.ok
        ? this.options.refuse?.(result.data, this.state.document)
        : undefined;
      if (refusal) {
        this.state = this.kept('invalid-update', checkedAt, {
          errors: [refusal],
        });
      } else if (result.ok) {
        this.state = {
          status: 'ok',
          document: result.data,
          fetchedAt: checkedAt,
          checkedAt,
          errors: [],
          warnings: result.warnings.slice(0, MAX_REPORTED_ISSUES),
        };
      } else {
        this.state = this.kept('invalid-update', checkedAt, {
          errors: result.errors.slice(0, MAX_REPORTED_ISSUES),
        });
      }
    } catch (error) {
      // A timeout surfaces as whatever the reader or the stream throws; the signal says what really happened.
      const failure = error instanceof SourceFailure ? error : undefined;
      this.state = this.kept(failure?.status ?? 'stale', at(), {
        errorClass:
          failure?.errorClass ??
          errorClassOf(bounded.aborted ? bounded.reason : error),
      });
    }
    return this.state;
  }

  /** The state after a failed attempt: the last valid document stays, with its own date and warnings. */
  private kept(
    status: DocumentStatus,
    checkedAt: string,
    failure: { errorClass?: string; errors?: ContractIssue[] },
  ): DocumentState<T> {
    const { document, fetchedAt, warnings } = this.state;
    return {
      status,
      document,
      fetchedAt,
      checkedAt,
      errorClass: failure.errorClass,
      errors: failure.errors ?? [],
      warnings,
    };
  }

  /**
   * Through the URL reader service, so that the adopter's integrations and their credentials apply. The location is
   * checked here first: an integration would send its credential to any path of its host.
   */
  private async readUrl(value: string, signal: AbortSignal): Promise<Buffer> {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new SourceFailure('refused', 'invalid-url');
    }
    if (url.protocol !== 'https:') {
      throw new SourceFailure('refused', 'not-https');
    }
    if (url.username || url.password) {
      throw new SourceFailure('refused', 'credentials-in-url');
    }
    if (!this.options.allowedFetchHosts.map(canonicalHost).includes(url.host)) {
      throw new SourceFailure('refused', 'host-not-allowed');
    }
    const response = await raceAbort(
      this.options.reader.readUrl(url.toString(), { signal }),
      signal,
    );
    if (response.stream) {
      return readBounded(response.stream(), signal, this.maxBytes);
    }
    // `stream` is optional in the service contract: without it the bound can only be applied afterwards.
    const body = await raceAbort(response.buffer(), signal);
    if (body.length > this.maxBytes) {
      throw new SourceFailure('too-large', 'too-large');
    }
    return body;
  }

  private async readFile(value: string, signal: AbortSignal): Promise<Buffer> {
    const base = path.resolve(this.options.baseDir);
    // operator-configured path, refused outside baseDir before and after realpath
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    const target = path.resolve(base, value);
    const outside = () =>
      new SourceFailure('refused', 'outside-base-directory');
    // Before the disk is touched, then again once every symbolic link is resolved.
    if (!isInside(base, target)) throw outside();
    const real = await realpath(target);
    if (!isInside(await realpath(base), real)) throw outside();
    // A pipe or a device would block or never end.
    if (!(await stat(real)).isFile()) {
      throw new SourceFailure('stale', 'not-a-file');
    }
    return readBounded(createReadStream(real), signal, this.maxBytes);
  }
}
