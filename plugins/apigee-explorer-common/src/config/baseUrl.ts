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

/** The outcome of {@link checkApigeeBaseUrl}: the base URL to use, or what is wrong with it (never its value). */
export type ApigeeBaseUrlCheck =
  | { ok: true; value: string }
  | { ok: false; problem: string };

/**
 * The one check of the Apigee base URL, called by the configuration reader (`readApigeeExplorerConfig`) and by the
 * client, so that they cannot disagree. The bearer token must not travel in clear text to a host the configuration
 * names: only `https` is accepted, and `http` only for a loopback host (a local stub). What would change what is sent
 * or leak a secret into it is refused too: a query, a fragment, credentials and a percent-encoded path. Everything
 * else that was accepted before stays accepted (no breaking change of the configuration contract, operator decision
 * 2026-12-16), among it a path with an empty segment (`//`) or a path parameter (`;`): the parser and the HTTP client
 * keep them as written, so they are sent as written, and the guard on the URL that is sent reads them in the eight ways
 * listed in `PREFIX_READINGS` and refuses a path that any of them turns into an entries path
 * (`assertSentUrlReachesNoEntries`). Trailing slashes are not part of the path (they are dropped
 * from `value`). `value` is rebuilt from the parsed URL (origin and path), so the URL that is sent is the one that was
 * checked. The problem never carries the value: it may hold a secret.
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
  // A percent-encoded path could spell `entries` (`%65ntries`, `m%2Fentries`) past the guard of the URL that is sent.
  if (url.pathname.includes('%')) {
    return { ok: false, problem: 'path must not be percent-encoded' };
  }
  const loopback = isLoopbackHostname(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    return {
      ok: false,
      problem:
        'must use https (http is accepted for a loopback host only): the OAuth token is sent to it',
    };
  }
  // The value is built from the parsed URL, never from the raw text: the parser drops what surrounds a lone base (a
  // trailing space or control character, a dot segment, the default port), so the text that is sent is exactly the one
  // that was checked. `//` and `;` stay as the parser keeps them, which is how they are sent.
  return {
    ok: true,
    value: `${url.origin}${url.pathname.replace(/\/+$/, '')}`,
  };
}
