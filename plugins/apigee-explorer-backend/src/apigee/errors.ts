/**
 * Typed errors of the Apigee client (LOT-007, issue #14). None of them carries a header, a token or a response body:
 * they reach logs and run records, and a credential must never land there (ADR 0003 section 1, AGENTS.md).
 */

/** Documentation of Application Default Credentials, named by the error raised when none is available (ADR 0003). */
export const ADC_DOCS_URL =
  'https://docs.cloud.google.com/docs/authentication/application-default-credentials';

/**
 * Base class of every error the client raises on purpose.
 *
 * @public
 */
export class ApigeeClientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/**
 * The API refused the identity (HTTP 401 or 403). Not retried: the collector run fails and the previous snapshot is
 * kept. `permission` is the IAM permission the reference page of the method requires, when known.
 *
 * @public
 */
export class ApigeeAuthError extends ApigeeClientError {
  constructor(
    /** Name of the REST method, as in the reference (`organizations.apis.list`). */
    readonly method: string,
    readonly status: number,
    readonly permission?: string,
  ) {
    super(
      `Apigee refused ${method} (HTTP ${status})${
        permission
          ? `: the runtime identity needs the permission ${permission}`
          : ''
      }. Grant the read-only role at organisation or project level (docs/iam-permissions.md).`,
    );
  }
}

/**
 * No Application Default Credentials could be obtained. Raised at the first use, never retried by the client.
 *
 * @public
 */
export class ApigeeCredentialsError extends ApigeeClientError {
  constructor(detail?: string) {
    super(
      `No Application Default Credentials are available to call the Apigee API; see ${ADC_DOCS_URL}${
        detail ? ` (${detail})` : ''
      }`,
    );
  }
}

/**
 * The Analytics of one environment could not be read: what it says of its traffic is unknown, never "no calls".
 * `refused` is a permission; `unavailable` covers an environment without Analytics (the reference does not say which
 * status that gives); `unreadable` is an answer this client cannot tell the whole of; `nothing-said` is an empty
 * answer or an empty range, which is never "no traffic".
 *
 * @public
 */
export class AnalyticsUnavailable extends ApigeeClientError {
  constructor(
    readonly environment: string,
    readonly reason: 'refused' | 'unavailable' | 'unreadable' | 'nothing-said',
    detail: string,
  ) {
    super(
      `The Analytics of environment "${environment}" could not be read (${detail})`,
    );
  }
}

/**
 * HTTP 404 on an organisation, an environment or a proxy named by the configuration or by an earlier response.
 * `environment` and `proxy` are set when the request was scoped to one, so the message names what was not found.
 *
 * @public
 */
export class ApigeeNotFoundError extends ApigeeClientError {
  constructor(
    readonly method: string,
    readonly organization: string,
    readonly environment?: string,
    readonly proxy?: string,
  ) {
    let what = `organization "${organization}"`;
    if (environment !== undefined) what = `environment "${environment}"`;
    if (proxy !== undefined) what = `API proxy "${proxy}"`;
    super(`Apigee answered 404 to ${method}: ${what} was not found`);
  }
}

/**
 * The request failed: a 429, a 5xx or a network error after every attempt, or a 4xx that is not worth retrying.
 *
 * @public
 */
export class ApigeeRequestError extends ApigeeClientError {
  constructor(
    readonly method: string,
    readonly attempts: number,
    /** HTTP status of the last answer; absent when the last failure was a network error. */
    readonly status?: number,
    /** `error.status` of a Google API error body (a short code such as `UNAVAILABLE`), when the body had one. */
    readonly apiStatus?: string,
    /** Message of the last network error, with any credential removed. */
    readonly networkMessage?: string,
  ) {
    super(
      `Apigee request ${method} failed after ${attempts} attempt${
        attempts === 1 ? '' : 's'
      }: ${
        status !== undefined
          ? `HTTP ${status}${apiStatus ? ` ${apiStatus}` : ''}`
          : `network error${networkMessage ? ` (${networkMessage})` : ''}`
      }`,
    );
  }
}

/**
 * A response did not have the expected shape. `issues` are the JSON paths of the offending values and what was
 * expected there, never the values.
 *
 * @public
 */
export class ApigeeResponseError extends ApigeeClientError {
  constructor(readonly method: string, readonly issues: string[]) {
    super(
      `Apigee response of ${method} does not have the expected shape: ${issues.join(
        '; ',
      )}`,
    );
  }
}

/**
 * A time limit passed: one request (`scope` `request`, after every attempt) or the whole collection run (`run`).
 *
 * @public
 */
export class ApigeeTimeoutError extends ApigeeClientError {
  constructor(
    readonly scope: 'request' | 'run',
    readonly timeoutMs: number,
    readonly method?: string,
  ) {
    super(
      scope === 'run'
        ? `The Apigee collection run exceeded its time limit of ${timeoutMs} ms`
        : `Apigee request ${method} exceeded its time limit of ${timeoutMs} ms on every attempt`,
    );
  }
}

/**
 * A request was refused before it left the process because it is not one of the allow-listed read methods
 * (a programming error, never a runtime condition).
 *
 * @public
 */
export class ApigeeReadOnlyViolation extends ApigeeClientError {}
