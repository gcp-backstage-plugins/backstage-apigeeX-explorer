/**
 * Action links (#24, ADR 0005 §5): URL templates of the adopter, ending in an `href`. The template fixes the scheme, the
 * host and the parameters; a value is only ever inserted encoded into the path or the value of a query parameter. No
 * template is built in.
 */

/** @public */
export const LINK_PLACEHOLDERS = [
  '{organization}',
  '{environment}',
  '{proxy}',
  '{revision}',
];

/** @public */
export type LinkValues = Partial<
  Record<'organization' | 'environment' | 'proxy' | 'revision', string>
>;

/** A name or a bracketed IPv6 address, then an optional port: no user, no encoding, no empty label. */
const AUTHORITY =
  /^(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.?|\[[0-9A-Fa-f:.]+\])(?::[0-9]{1,5})?$/;
/** White space, control characters and the backslash, which a browser reads as a slash or drops. */
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\s\u0000-\u001f\u007f-\u009f\\]/;

const isDotSegment = (segment: string) => {
  const plain = segment.replace(/%2e/gi, '.');
  return plain === '.' || plain === '..';
};

/** The path, the query and the fragment of what follows the authority. */
function split(rest: string) {
  const hash = rest.indexOf('#');
  const beforeHash = hash < 0 ? rest : rest.slice(0, hash);
  const question = beforeHash.indexOf('?');
  return {
    path: question < 0 ? beforeHash : beforeHash.slice(0, question),
    query: question < 0 ? '' : beforeHash.slice(question + 1),
    fragment: hash < 0 ? '' : rest.slice(hash + 1),
  };
}

/**
 * Why a template cannot be used; `undefined` when it can.
 *
 * @public
 */
export function linkTemplateProblem(template: string): string | undefined {
  if (FORBIDDEN.test(template)) {
    return 'holds a space, a line end, a control character or a backslash';
  }
  if (!template.startsWith('https://')) return 'does not start with https://';
  const after = template.slice('https://'.length);
  const end = after.search(/[/?#]/);
  const authority = end < 0 ? after : after.slice(0, end);
  if (!AUTHORITY.test(authority)) {
    return 'must name a host (and optionally a port) with no user, no placeholder and no encoding';
  }
  try {
    if (!new URL(`https://${authority}/`).host) throw new Error('no host');
  } catch {
    return 'must name a valid host and port';
  }
  const unknown = (template.match(/\{[^{}]*\}/g) ?? []).some(
    p => !LINK_PLACEHOLDERS.includes(p),
  );
  if (unknown) {
    return `has an unknown placeholder; allowed: ${LINK_PLACEHOLDERS.join(
      ', ',
    )}`;
  }
  if (/[{}]/.test(template.replace(/\{[^{}]*\}/g, ''))) {
    return 'has an unbalanced brace';
  }
  const { path, query, fragment } = split(end < 0 ? '' : after.slice(end));
  if (fragment.includes('{')) return 'has a placeholder after #';
  const named = query.split('&').some(parameter => {
    const at = parameter.indexOf('{');
    return at >= 0 && !parameter.slice(0, at).includes('=');
  });
  if (named)
    return 'has a placeholder where a parameter is named: write name={…}';
  if (path.split('/').some(isDotSegment))
    return 'has a "." or ".." in its path';
  return undefined;
}

/**
 * Whether a template needs a deployment (an environment, a revision) and not only a proxy.
 *
 * @public
 */
export const perDeployment = (template: string) =>
  template.includes('{environment}') || template.includes('{revision}');

const encode = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/**
 * The address a template gives with these values; `undefined` when the template cannot be used, a value it needs is
 * missing, or a value would change the shape of the path.
 *
 * @public
 */
export function buildLink(
  template: string,
  values: LinkValues,
): string | undefined {
  if (linkTemplateProblem(template)) return undefined;
  let href = template;
  for (const placeholder of LINK_PLACEHOLDERS) {
    if (!href.includes(placeholder)) continue;
    const value = values[placeholder.slice(1, -1) as keyof LinkValues];
    if (!value) return undefined;
    let encoded: string;
    try {
      encoded = encode(value);
    } catch {
      // Half of a surrogate pair.
      return undefined;
    }
    // An encoded value holds no brace: what is inserted is never read as a placeholder.
    href = href.split(placeholder).join(encoded);
  }
  const rest = href.slice('https://'.length);
  const start = rest.search(/[/?#]/);
  const { path } = split(start < 0 ? '' : rest.slice(start));
  return path.split('/').some(isDotSegment) ? undefined : href;
}

/**
 * The named links that can be made with these values.
 *
 * @public
 */
export function buildLinks(
  templates: Record<string, string>,
  values: LinkValues,
): Array<{ name: string; href: string }> {
  return Object.entries(templates).flatMap(([name, template]) => {
    const href = buildLink(template, values);
    return href ? [{ name, href }] : [];
  });
}
