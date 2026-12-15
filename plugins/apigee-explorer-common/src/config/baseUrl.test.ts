import { checkApigeeBaseUrl, isLoopbackHostname } from './baseUrl';

const problemOf = (baseUrl: string) => {
  const r = checkApigeeBaseUrl(baseUrl);
  return r.ok ? undefined : r.problem;
};

describe('checkApigeeBaseUrl', () => {
  it.each([
    'https://apigee.googleapis.com',
    'https://apigee.googleapis.com/',
    'https://apigee.googleapis.com///',
    'https://gateway.example.com/apigee/',
    'https://gateway.example.com/apigee/v2//',
    'http://localhost:9999',
    'http://127.0.0.1:8123/',
    'http://[::1]:9999',
  ])('accepts %s', baseUrl => {
    expect(checkApigeeBaseUrl(baseUrl).ok).toBe(true);
  });

  it('returns the base URL without its trailing slashes', () => {
    expect(checkApigeeBaseUrl('https://gateway.example.com/apigee//')).toEqual({
      ok: true,
      value: 'https://gateway.example.com/apigee',
    });
    expect(checkApigeeBaseUrl('https://apigee.googleapis.com')).toEqual({
      ok: true,
      value: 'https://apigee.googleapis.com',
    });
  });

  it.each([
    ['not a url', /not a valid URL/],
    ['https://apigee.example.com?x=1', /query, a fragment or credentials/],
    ['https://apigee.example.com?', /query, a fragment or credentials/],
    ['https://apigee.example.com#', /query, a fragment or credentials/],
    ['https://user:secret@apigee.example.com', /credentials/],
    ['https://apigee.example.com/a/%65ntries', /percent-encoded/],
    ['https://apigee.example.com/a%2Fb', /percent-encoded/],
    ['http://apigee.example.com', /https/],
    ['ftp://apigee.example.com', /https/],
  ])('refuses %s', (baseUrl, problem) => {
    expect(problemOf(baseUrl)).toMatch(problem);
  });

  it.each([
    'https://apigee.example.com//v1',
    'https://apigee.example.com/a//b',
    'https://apigee.example.com/a/b//c/',
    'https://apigee.example.com/a;x',
    'https://apigee.example.com/a;x/b',
    'https://apigee.example.com/a/b;',
  ])('refuses a path that is not in plain form: %s', baseUrl => {
    expect(problemOf(baseUrl)).toMatch(/plain path/);
  });

  it('never carries the value in its problem', () => {
    expect(
      problemOf('https://user:s3cr3t-token-value@example.com'),
    ).not.toMatch(/s3cr3t/);
  });
});

describe('isLoopbackHostname', () => {
  it('knows the loopback hosts only', () => {
    expect(isLoopbackHostname('localhost')).toBe(true);
    expect(isLoopbackHostname('127.0.0.1')).toBe(true);
    expect(isLoopbackHostname('[::1]')).toBe(true);
    expect(isLoopbackHostname('127.0.0.1.example.com')).toBe(false);
  });
});
