import {
  buildLink,
  buildLinks,
  linkTemplateProblem,
  perDeployment,
} from './links';

const VALUES = {
  organization: 'org',
  environment: 'env-a',
  proxy: 'billing',
  revision: '3',
};

describe('a link template', () => {
  it.each([
    'https://console.example.com/a/{organization}/{environment}?proxy={proxy}&rev={revision}',
    'https://console.example.com:8443/p/{proxy}',
    'https://console.example.com',
    'https://console.example.com/x.y/p-{proxy}.html#tab',
    'https://[2001:db8::1]/{proxy}',
    'https://console.example.com/a?x=1&q=a:{proxy}',
  ])('takes %s', template => {
    expect(linkTemplateProblem(template)).toBeUndefined();
  });

  it.each([
    ['another scheme', ['javascript', 'alert({proxy})'].join(':')],
    ['a scheme in capitals', 'HTTPS://example.com/'],
    ['http', 'http://example.com/{proxy}'],
    ['no scheme', '//example.com/{proxy}'],
    ['a relative address', '/{proxy}'],
    ['no host', 'https:///{proxy}'],
    ['a third slash', 'https:////example.com/x'],
    ['a user before the host', 'https://user@example.com/x'],
    ['a host before the host', 'https://example.com:80@other.example.com/'],
    ['a backslash', 'https://example.com\\@other.example.com/'],
    ['a backslash in the path', 'https://example.com/a\\..\\b'],
    ['a line end', 'https://example.com/a\nb'],
    ['a tab', 'https://exam\tple.com/'],
    ['a space', 'https://example.com/a b'],
    ['a line separator', 'https://example.com/a\u2028b'],
    ['an empty label', 'https://a..example.test/'],
    ['an encoded host', 'https://ex%61mple.com/'],
    ['a port that is not a number', 'https://example.com:x/'],
    ['a value in the host', 'https://{organization}.example.com/'],
    ['a value after the host', ['https://a.test', '{proxy}/'].join('')],
    ['a value in the port', 'https://example.com:{revision}/'],
    ['a value as the scheme', '{proxy}://example.com/'],
    ['a value in the fragment', 'https://example.com/#{proxy}'],
    ['a value as a parameter name', 'https://example.com/?{proxy}=1'],
    ['a value beside a parameter name', 'https://example.com/?a=1&x{proxy}'],
    ['a dot segment', 'https://example.com/a/../{proxy}'],
    ['an encoded dot segment', 'https://example.com/a/%2E%2e/{proxy}'],
    ['an unknown placeholder', 'https://example.com/{team}'],
    ['a brace left open', 'https://example.com/{proxy'],
  ])('refuses %s', (_name, template) => {
    expect(linkTemplateProblem(template)).toEqual(expect.any(String));
    expect(buildLink(template, VALUES)).toBeUndefined();
  });
});

describe('a link', () => {
  const template =
    'https://console.example.com/o/{organization}/p/{proxy}?env={environment}&r={revision}';

  it.each([
    ['a/b', 'a%2Fb'],
    ['a?b=1&c=2#d', 'a%3Fb%3D1%26c%3D2%23d'],
    ['a b', 'a%20b'],
    ['"<\'>', '%22%3C%27%3E'],
    ['x\r\nSet: y', 'x%0D%0ASet%3A%20y'],
    ['https://other.example.com', 'https%3A%2F%2Fother.example.com'],
    ['@other.example.com', '%40other.example.com'],
    ['..\\..', '..%5C..'],
    ['%2e%2e', '%252e%252e'],
    ['{environment}', '%7Benvironment%7D'],
    ['...', '...'],
    ['é', '%C3%A9'],
  ])('encodes %j for the path and the query', (value, encoded) => {
    const href = buildLink(template, {
      ...VALUES,
      proxy: value,
      environment: value,
    })!;
    expect(href).toBe(
      `https://console.example.com/o/org/p/${encoded}?env=${encoded}&r=3`,
    );
  });

  it.each(['.', '..'])(
    'is not made with %j as a segment of the path, which would change it',
    value => {
      expect(buildLink(template, { ...VALUES, proxy: value })).toBeUndefined();
      // In the query it is only a value.
      expect(buildLink(template, { ...VALUES, environment: value })).toContain(
        `env=${value}&`,
      );
    },
  );

  it('is not made of a dot before a value that is a dot', () => {
    expect(
      buildLink('https://example.com/a/.{proxy}/b', { proxy: '.' }),
    ).toBeUndefined();
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['that cannot be encoded', '\ud800'],
  ])('is not made with a value %s', (_name, proxy) => {
    expect(buildLink(template, { ...VALUES, proxy })).toBeUndefined();
  });

  it('keeps the host, the scheme, the path and the parameters, whatever the value', () => {
    const chars = [...'ab./\\?#&=@:%<>"\' \n\t{}[]|^`~!*()+,;$é\u2028\u0000'];
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 2000; i++) {
      const value = Array.from(
        { length: 1 + next(12) },
        () => chars[next(chars.length)],
      ).join('');
      const href = buildLink(template, {
        ...VALUES,
        organization: value,
        proxy: value,
        revision: value,
      });
      if (value === '.' || value === '..') continue;
      const url = new URL(href!);
      expect([url.protocol, url.host, url.username, url.hash]).toEqual([
        'https:',
        'console.example.com',
        '',
        '',
      ]);
      expect(url.pathname.split('/')).toHaveLength(5);
      expect([...url.searchParams.keys()]).toEqual(['env', 'r']);
      expect(url.searchParams.get('r')).toBe(value);
    }
  });

  it('gives the named links that can be made, and says which need a deployment', () => {
    const templates = {
      console: 'https://example.com/{proxy}',
      deployment: 'https://example.com/{environment}/{proxy}',
      broken: 'http://example.com/{proxy}',
    };
    expect(buildLinks(templates, { proxy: 'p' })).toEqual([
      { name: 'console', href: 'https://example.com/p' },
    ]);
    expect(perDeployment(templates.console)).toBe(false);
    expect(perDeployment(templates.deployment)).toBe(true);
    expect(perDeployment('https://example.com/?r={revision}')).toBe(true);
  });
});
