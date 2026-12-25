import { checkApigeeBaseUrl } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { raceAbort } from './abort';
import type { AccessTokenProvider } from './auth';
import {
  ApigeeAuthError,
  ApigeeNotFoundError,
  ApigeeRequestError,
  ApigeeResponseError,
  ApigeeTimeoutError,
} from './errors';
import type { Clock, RateLimiter } from './rateLimiter';
import {
  ApigeeRequest,
  assertReadOnly,
  assertSentUrlReachesNoEntries,
  permissionOf,
} from './requests';
import { ApigeeTransport, TransportRefusedError } from './transport';

/** What the client logs through: structurally a Backstage `LoggerService`, narrowed to what is used. */
export interface ApigeeLogger {
  debug(message: string): void;
  warn(message: string): void;
}

export interface ApigeeHttpOptions {
  baseUrl: string;
  transport: ApigeeTransport;
  tokenProvider: AccessTokenProvider;
  limiter: RateLimiter;
  clock: Clock;
  /** Uniform in [0, 1): the jitter of the backoff. */
  random: () => number;
  logger?: ApigeeLogger;
  requestTimeoutMs: number;
  maxAttempts: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
}

/** What one logical call shares with its collection run. */
export interface RequestContext {
  signal?: AbortSignal;
  /** Called once per HTTP attempt, retries included (the run log of ADR 0003 section 6 counts calls). */
  onAttempt?: () => void;
}

/** Why an attempt did not give an answer worth returning. */
interface Failure {
  status?: number;
  apiStatus?: string;
  network?: string;
  timedOut?: boolean;
  /** The transport refused the request on purpose; not retried. */
  refused?: string;
}

/** `error.status` of a Google API error body (a short upper-case code); anything else is ignored. */
function apiStatusOf(body: string): string | undefined {
  try {
    const status = JSON.parse(body)?.error?.status;
    return typeof status === 'string' && /^[A-Z_]{1,40}$/.test(status)
      ? status
      : undefined;
  } catch {
    return undefined;
  }
}

/** A message with the token, and anything that looks like an authorization value, removed. */
function redact(message: string, token: string): string {
  return message
    .split(token)
    .join('[redacted]')
    .replace(/bearer\s+\S+/gi, '[redacted]')
    .slice(0, 200);
}

/**
 * The base URL without its trailing slash, after the check shared with the configuration reader (`checkApigeeBaseUrl`
 * of `-common`): https (http for a loopback host only), no query, fragment or credentials, and a path of plain
 * segments only (no `//`, `.`, `..`, `;`, `%`, backslash, space or control character). The value is the checked URL,
 * and it is the one that is sent; the guard on the URL that is sent then refuses a plain path that spells an entries path.
 */
function checkedBaseUrl(baseUrl: string): string {
  const checked = checkApigeeBaseUrl(baseUrl);
  if (!checked.ok) throw new Error(`The Apigee base URL ${checked.problem}`);
  return checked.value;
}

/**
 * The one place that talks to the transport: allow-list check, rate limit, token, timeout, retries with jittered
 * exponential backoff, and the mapping of every outcome to a typed error. It logs the name of the method and the
 * status, never a URL, a header or a body.
 */
export class ApigeeHttp {
  private readonly baseUrl: string;

  constructor(private readonly options: ApigeeHttpOptions) {
    this.baseUrl = checkedBaseUrl(options.baseUrl);
  }

  /** `GET` of an allow-listed request: the parsed JSON body of a 2xx answer. */
  async getJson(
    request: ApigeeRequest,
    context: RequestContext = {},
  ): Promise<unknown> {
    assertReadOnly(request);
    const { options } = this;
    const url = this.urlOf(request);
    // The same guard on what is actually sent: the base URL may carry a path of its own.
    assertSentUrlReachesNoEntries(
      new URL(url).pathname,
      request.path,
      request.method,
    );
    let failure: Failure = {};

    for (let attempt = 1; attempt <= options.maxAttempts; attempt++) {
      context.signal?.throwIfAborted();
      // A credentials error of this first read is raised before a slot is taken or anything is sent, and is never
      // retried (one of the second read, below, gives the slot back). The wait ends when this read's own signal
      // aborts (the lookup itself may be shared and goes on). The slot is taken after this first lookup: a slot
      // reserved before a slow lookup would not be the moment of the send.
      await raceAbort(options.tokenProvider(), context.signal);
      const slot = await options.limiter.acquire(context.signal);
      let token: string;
      try {
        context.signal?.throwIfAborted();
        // The wait for the slot can outlive the token: the one that is sent is read again now. The provider caches and
        // refreshes it (an unexpired token costs nothing), so an expiry during the wait is not a 401 of the run.
        token = await raceAbort(options.tokenProvider(), context.signal);
        // `raceAbort` does not look again once the token is in: an abort between its answer and here ends the read.
        context.signal?.throwIfAborted();
      } catch (error) {
        // A credentials error (or an abort) here comes after the slot was granted but before anything was sent: the
        // slot goes back, so that a request that never started does not spend quota.
        options.limiter.release(slot);
        throw error;
      }
      context.onAttempt?.();

      const outcome = await this.attempt(url, token, context.signal);
      if (
        'status' in outcome &&
        outcome.status >= 200 &&
        outcome.status < 300
      ) {
        options.logger?.debug(
          `Apigee ${request.method} answered ${outcome.status}`,
        );
        return this.parse(request, outcome.body);
      }
      if ('status' in outcome) {
        const { status } = outcome;
        if (status === 401 || status === 403) {
          throw new ApigeeAuthError(
            request.method,
            status,
            permissionOf(request.method),
          );
        }
        if (status === 404) {
          throw new ApigeeNotFoundError(
            request.method,
            request.organization,
            request.environment,
            request.proxy,
          );
        }
        const apiStatus = apiStatusOf(outcome.body);
        if (status !== 429 && status < 500) {
          // Not a condition that another attempt changes (a 400, a redirect, ...).
          throw new ApigeeRequestError(
            request.method,
            attempt,
            status,
            apiStatus,
          );
        }
        failure = { status, apiStatus };
      } else {
        failure = outcome.failure;
      }

      if (failure.refused !== undefined) {
        throw new ApigeeRequestError(
          request.method,
          attempt,
          undefined,
          undefined,
          failure.refused,
        );
      }

      if (attempt < options.maxAttempts) {
        const ceiling = Math.min(
          options.backoffMaxMs,
          options.backoffBaseMs * 2 ** (attempt - 1),
        );
        const delay = Math.floor(options.random() * ceiling);
        options.logger?.warn(
          `Apigee ${request.method} failed (${describe(
            failure,
          )}); attempt ${attempt} of ${
            options.maxAttempts
          }, retrying in ${delay} ms`,
        );
        await options.clock.sleep(delay, context.signal);
      }
    }

    if (failure.timedOut) {
      throw new ApigeeTimeoutError(
        'request',
        options.requestTimeoutMs,
        request.method,
      );
    }
    throw new ApigeeRequestError(
      request.method,
      options.maxAttempts,
      failure.status,
      failure.apiStatus,
      failure.network,
    );
  }

  private urlOf(request: ApigeeRequest): string {
    const query = new URLSearchParams(request.query).toString();
    return `${this.baseUrl}${request.path}${query ? `?${query}` : ''}`;
  }

  /** One attempt: the answer, or why there is none. Rethrows the reason when the caller's signal aborted. */
  private async attempt(
    url: string,
    token: string,
    signal: AbortSignal | undefined,
  ): Promise<{ status: number; body: string } | { failure: Failure }> {
    const { options } = this;
    const controller = new AbortController();
    let timedOut = false;
    const onCallerAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', onCallerAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error('request timeout'));
    }, options.requestTimeoutMs);
    try {
      const response = await options.transport({
        method: 'GET',
        url,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      return { status: response.status, body: response.body };
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (timedOut) return { failure: { timedOut: true } };
      if (error instanceof TransportRefusedError) {
        return { failure: { refused: redact(error.message, token) } };
      }
      return {
        failure: {
          network: redact(
            error instanceof Error ? error.message : 'unknown',
            token,
          ),
        },
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  private parse(request: ApigeeRequest, body: string): unknown {
    try {
      return JSON.parse(body);
    } catch {
      // The body is not quoted: it is not ours to log.
      throw new ApigeeResponseError(request.method, ['$: not valid JSON']);
    }
  }
}

function describe(failure: Failure): string {
  if (failure.timedOut) return 'timeout';
  if (failure.status !== undefined) return `HTTP ${failure.status}`;
  return 'network error';
}
