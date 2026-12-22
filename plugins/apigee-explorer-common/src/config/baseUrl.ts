/**
 * Whether a URL host name (`URL.hostname`) is a loopback one: `localhost`, `[::1]` or `127.x.x.x`. The Apigee base URL
 * may use plain `http` for such a host only (a local stub): the bearer token is sent to it. One test for the
 * configuration (`readApigeeExplorerConfig`) and the client, so they cannot disagree.
 */
export function isLoopbackHostname(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '[::1]' ||
    /^127(\.\d{1,3}){3}$/.test(hostname)
  );
}

/** A space, a C0 or C1 control character or DEL: what the URL parser drops or rewrites. */
function isSpaceOrControl(char: string): boolean {
  const code = char.charCodeAt(0);
  return code <= 0x20 || (code >= 0x7f && code <= 0x9f);
}

/** The outcome of {@link checkApigeeBaseUrl}: the base URL to use, or what is wrong with it (never its value). */
export type ApigeeBaseUrlCheck =
  | { ok: true; value: string }
  | { ok: false; problem: string };

/**
 * The one check of the Apigee base URL, called by the configuration reader (`readApigeeExplorerConfig`) and by the
 * client, so that they cannot disagree. The bearer token must not travel in clear text to a host the configuration
 * names: only `https` is accepted, and `http` only for a loopback host (a local stub). What would change what is sent
 * or leak a secret into it is refused too: a query, a fragment, credentials.
 *
 * The path is a sequence of plain segments (operator decision `base-url.plain-path`, 2026-12-17, a BREAKING CHANGE of
 * the configuration contract: use a plain path). A server, a gateway or a chain of both may read an empty segment
 * (`//`), a dot segment (`.`, `..`), a path parameter (`;`) or a percent-encoded character in many ways that differ
 * from one another, so none of them is accepted; neither is a backslash, a space or a control character, which the URL
 * parser would drop or turn into something else. With plain segments only, every reading of the prefix is the same one.
 * One trailing slash is not part of the path (it is dropped from `value`). Scheme, host and port are not restricted
 * beyond the rules above (an upper-case scheme or host is read as it always was). `value` is the origin plus the path
 * as written, and the parser leaves that path untouched, so the URL that is sent is the one that was checked.
 * The problem never carries the value: it may hold a secret.
 */
export function checkApigeeBaseUrl(baseUrl: string): ApigeeBaseUrlCheck {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return { ok: false, problem: 'is not a valid URL' };
  }
  // `URL` reports an empty query or fragment (`...#`, `...?`) as empty, so the text is looked at too.
  if (/[?#]/.test(baseUrl) || url.username || url.password) {
    return {
      ok: false,
      problem: 'must not carry a query, a fragment or credentials',
    };
  }
  const loopback = isLoopbackHostname(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    return {
      ok: false,
      problem:
        'must use https (http is accepted for a loopback host only): the OAuth token is sent to it',
    };
  }
  // The parser drops, resolves or rewrites what it finds in a path (tabs and newlines, leading and trailing controls
  // and spaces, dot segments, backslashes): nothing of the kind may be there, whatever the part of the text.
  if ([...baseUrl].some(isSpaceOrControl)) {
    return {
      ok: false,
      problem: 'must not contain a space or a control character',
    };
  }
  // The path as written: after the scheme and the slashes (or backslashes) that introduce the host, up to the next one.
  const afterScheme = baseUrl.replace(/^[A-Za-z][A-Za-z0-9+.-]*:[/\\]*/, '');
  const slash = afterScheme.search(/[/\\]/);
  const written = slash === -1 ? '' : afterScheme.slice(slash);
  if (written.includes('\\')) {
    return { ok: false, problem: 'path must not contain a backslash' };
  }
  if (written.includes('%')) {
    return { ok: false, problem: 'path must not be percent-encoded' };
  }
  const path = written.endsWith('/') ? written.slice(0, -1) : written;
  const segments = path === '' ? [] : path.slice(1).split('/');
  if (segments.some(segment => segment === '')) {
    return {
      ok: false,
      problem: 'path must not contain an empty segment (//)',
    };
  }
  if (segments.some(segment => segment === '.' || segment === '..')) {
    return { ok: false, problem: 'path must not contain a . or .. segment' };
  }
  if (path.includes(';')) {
    return { ok: false, problem: 'path must not contain a ; (path parameter)' };
  }
  // The parser must leave the path as it is (a character it would encode, such as `"` or a non-ASCII one, is not plain).
  if (url.pathname.replace(/\/$/, '') !== path) {
    return { ok: false, problem: 'path must be made of plain segments' };
  }
  return { ok: true, value: `${url.origin}${path}` };
}
