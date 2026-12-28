import type {
  UrlReaderService,
  UrlReaderServiceReadUrlResponse,
} from '@backstage/backend-plugin-api';
import {
  MAX_DOCUMENT_BYTES,
  parseSpaces,
  SpacesDocument,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { DocumentSource, DocumentSourceOptions } from './documentSource';

const VALID = JSON.stringify({
  schemaVersion: '1.0',
  spaces: [
    {
      id: 'payments',
      title: 'Payments',
      owner: 'group:default/team-a',
      proxies: [{ name: 'a' }],
    },
  ],
});
const URL_OK = 'https://files.example.com/x/spaces.json';

// A guard against a test that hangs, not a measure: nothing here depends on how fast the disk or the machine is.
jest.setTimeout(60_000);

/** The read limits asked for, in order: none ends by itself, a test ends the one it speaks of. */
let limits: Array<{ ms: number; end: () => void }>;

let tmp: string;
let base: string;
beforeEach(() => {
  limits = [];
  jest.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController();
    limits.push({
      ms,
      end: () => controller.abort(new DOMException('late', 'TimeoutError')),
    });
    return controller.signal;
  });
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'apigee-source-'));
  base = path.join(tmp, 'base');
  fs.mkdirSync(base);
});
afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function response(stream: Readable): UrlReaderServiceReadUrlResponse {
  return {
    stream: () => stream,
    buffer: async () => {
      throw new Error('the body must be streamed');
    },
  };
}

function reader(
  answer: (url: string) => Promise<UrlReaderServiceReadUrlResponse>,
) {
  const readUrl = jest.fn(answer);
  return {
    readUrl,
    service: { readUrl } as unknown as UrlReaderService,
  };
}
const serving = (body: () => string) =>
  reader(async () => response(Readable.from([Buffer.from(body())])));
const unused = () => reader(async () => response(Readable.from([])));

function source(
  options: Partial<DocumentSourceOptions<SpacesDocument>>,
): DocumentSource<SpacesDocument> {
  return new DocumentSource<SpacesDocument>({
    parse: parseSpaces,
    reader: unused().service,
    allowedFetchHosts: ['files.example.com'],
    baseDir: base,
    timeoutMs: 5_000,
    now: () => new Date('2026-12-25T10:00:00.000Z'),
    config: { url: URL_OK },
    ...options,
  });
}

const write = (name: string, content: string) => {
  // test: temporary directory, basename of a literal
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
  const file = path.join(base, path.basename(name));
  fs.writeFileSync(file, content);
  return file;
};

describe('DocumentSource', () => {
  it('reports not-configured and reads nothing without a source', async () => {
    const stub = unused();
    const s = source({ config: undefined, reader: stub.service });

    const state = await s.refresh();

    expect(state.status).toBe('not-configured');
    expect(state.document).toBeUndefined();
    expect(stub.readUrl).not.toHaveBeenCalled();
  });

  it('is loading before the first read', () => {
    expect(source({}).getState().status).toBe('loading');
  });

  it('reads a local file, relative to the base directory', async () => {
    write('spaces.json', VALID);

    const state = await source({ config: { path: 'spaces.json' } }).refresh();

    expect(state.status).toBe('ok');
    expect(state.document?.spaces[0].id).toBe('payments');
    expect(state.fetchedAt).toBe('2026-12-25T10:00:00.000Z');
  });

  it('keeps the last valid document when an update is invalid', async () => {
    let body = VALID;
    const stub = serving(() => body);
    const s = source({ reader: stub.service });
    await s.refresh();
    body = JSON.stringify({ schemaVersion: '1.0', spaces: 'nope' });

    const state = await s.refresh();

    expect(state.status).toBe('invalid-update');
    expect(state.document?.spaces[0].id).toBe('payments');
    expect(state.errors.map(e => e.path)).toContain('/spaces');
  });

  it('bounds the validation errors to the first 50', async () => {
    const spaces = Array.from({ length: 80 }, () => ({}));
    const s = source({
      reader: serving(() => JSON.stringify({ schemaVersion: '1.0', spaces }))
        .service,
    });

    const state = await s.refresh();

    expect(state.errors).toHaveLength(50);
    expect(state.document).toBeUndefined();
  });

  it('keeps the last valid document and says stale when the read fails', async () => {
    let fail = false;
    const stub = reader(async () => {
      if (fail) throw new TypeError(`cannot read ${URL_OK}?token=secret`);
      return response(Readable.from([Buffer.from(VALID)]));
    });
    const s = source({ reader: stub.service });
    await s.refresh();
    fail = true;

    const state = await s.refresh();

    expect(state.status).toBe('stale');
    expect(state.errorClass).toBe('TypeError');
    expect(state.document?.spaces).toHaveLength(1);
    expect(JSON.stringify(state)).not.toContain('secret');
  });

  it('stops reading at the size bound', async () => {
    const chunk = Buffer.alloc(1024 * 1024, 32);
    let pulled = 0;
    // Twice the bound and then an end: without the bound the test fails, it does not fill the memory.
    const endless = new Readable({
      read() {
        pulled++;
        this.push(
          pulled <= (2 * MAX_DOCUMENT_BYTES) / chunk.length ? chunk : null,
        );
      },
    });
    const s = source({ reader: reader(async () => response(endless)).service });

    const state = await s.refresh();

    expect(state.status).toBe('too-large');
    expect(pulled * chunk.length).toBeLessThan(MAX_DOCUMENT_BYTES * 1.5);
    expect(endless.destroyed).toBe(true);
  });

  it('refuses a local file over the size bound and keeps the last valid one', async () => {
    const file = write('spaces.json', VALID);
    const maxBytes = VALID.length + 100;
    const s = source({ config: { path: file }, maxBytes });
    await s.refresh();
    expect(s.getState().status).toBe('ok');
    fs.writeFileSync(file, VALID.padEnd(maxBytes + 1));

    const state = await s.refresh();

    expect(state.status).toBe('too-large');
    expect(state.document?.spaces).toHaveLength(1);
  });

  it('bounds a body that the reader gives whole, too', async () => {
    const s = source({
      maxBytes: 8,
      reader: reader(async () => ({
        buffer: async () => Buffer.from(VALID),
      })).service,
    });

    expect((await s.refresh()).status).toBe('too-large');
  });

  it('accepts up to the bound of the contract when given none', async () => {
    const file = write('spaces.json', VALID.padEnd(1024 * 1024));

    const state = await source({ config: { path: file } }).refresh();

    expect(state.status).toBe('ok');
  });

  it.each([
    ['http://files.example.com/spaces.json', 'not-https'],
    ['ftp://files.example.com/spaces.json', 'not-https'],
    ['https://other.example.com/spaces.json', 'host-not-allowed'],
    ['https://files.example.com.evil.test/s', 'host-not-allowed'],
    ['https://files.example.com:8443/s', 'host-not-allowed'],
    ['https://user:pw@files.example.com/s', 'credentials-in-url'],
    ['spaces.json', 'invalid-url'],
  ])('refuses %s before any request (%s)', async (url, errorClass) => {
    const stub = unused();
    const s = source({ config: { url }, reader: stub.service });

    const state = await s.refresh();

    expect(state.status).toBe('refused');
    expect(state.errorClass).toBe(errorClass);
    expect(stub.readUrl).not.toHaveBeenCalled();
  });

  it('allows a listed port, and the default port written out', async () => {
    const s = source({
      allowedFetchHosts: ['Files.Example.com:443', 'other.example.com:8443'],
      reader: serving(() => VALID).service,
    });
    expect((await s.refresh()).status).toBe('ok');
  });

  it('refuses a path that leaves the base directory', async () => {
    fs.writeFileSync(path.join(tmp, 'outside.json'), VALID);

    for (const p of ['../outside.json', path.join(tmp, 'outside.json')]) {
      const state = await source({ config: { path: p } }).refresh();
      expect(state.status).toBe('refused');
      expect(state.errorClass).toBe('outside-base-directory');
      expect(state.document).toBeUndefined();
    }
  });

  it('refuses a symbolic link that leaves the base directory', async () => {
    fs.writeFileSync(path.join(tmp, 'outside.json'), VALID);
    fs.symlinkSync(
      path.join(tmp, 'outside.json'),
      path.join(base, 'link.json'),
    );

    const state = await source({ config: { path: 'link.json' } }).refresh();

    expect(state.errorClass).toBe('outside-base-directory');
    expect(state.document).toBeUndefined();
  });

  it('refuses a sibling whose name starts like the base directory', async () => {
    const sibling = `${base}-other`;
    fs.mkdirSync(sibling);
    fs.writeFileSync(`${sibling}/spaces.json`, VALID);
    fs.symlinkSync(`${sibling}/spaces.json`, `${base}/sibling.json`);
    fs.symlinkSync(sibling, `${base}/sibling`);

    for (const p of [
      '../base-other/spaces.json',
      `${sibling}/spaces.json`,
      'x/../../base-other/spaces.json',
      'sibling.json',
      'sibling/spaces.json',
    ]) {
      const state = await source({ config: { path: p } }).refresh();
      expect(state.errorClass).toBe('outside-base-directory');
      expect(state.document).toBeUndefined();
    }
  });

  it('reads a file behind a link that stays inside (a Kubernetes ConfigMap)', async () => {
    fs.mkdirSync(path.join(base, '..data'));
    fs.writeFileSync(path.join(base, '..data', 'spaces.json'), VALID);
    fs.symlinkSync('..data/spaces.json', path.join(base, 'spaces.json'));

    const state = await source({ config: { path: 'spaces.json' } }).refresh();

    expect(state.status).toBe('ok');
  });

  it('says stale with the system code for a missing file', async () => {
    const state = await source({ config: { path: 'none.json' } }).refresh();

    expect(state.status).toBe('stale');
    expect(state.errorClass).toBe('ENOENT');
  });

  it('refuses what is not a regular file', async () => {
    fs.mkdirSync(path.join(base, 'dir.json'));

    const state = await source({ config: { path: 'dir.json' } }).refresh();

    expect(state.status).toBe('stale');
    expect(state.errorClass).toBe('not-a-file');
  });

  it('gives up on a read that never answers', async () => {
    const s = source({
      timeoutMs: 20,
      reader: reader(() => new Promise(() => {})).service,
    });

    const running = s.refresh();
    expect(limits.map(l => l.ms)).toEqual([20]);
    limits[0].end();
    const state = await running;

    expect(state.status).toBe('stale');
    expect(state.errorClass).toBe('TimeoutError');
  });

  it('gives up on a body that stalls', async () => {
    let reading!: () => void;
    const started = new Promise<void>(resolve => {
      reading = resolve;
    });
    const stalled = new Readable({
      read() {
        reading();
      },
    });
    const s = source({
      timeoutMs: 20,
      reader: reader(async () => response(stalled)).service,
    });

    const running = s.refresh();
    await started;
    limits[0].end();
    const state = await running;

    expect(state.status).toBe('stale');
    expect(stalled.destroyed).toBe(true);
  });

  it('reads a file that starts with a byte order mark', async () => {
    write('spaces.json', `\uFEFF${VALID}`);

    const state = await source({ config: { path: 'spaces.json' } }).refresh();

    expect(state.status).toBe('ok');
  });
});
