import {
  RAW_RESPONSE_SCHEMAS,
  validateRaw,
  validateRawIssues,
} from './rawSchemas';

describe('raw response schemas (written from the REST reference, strict)', () => {
  it('names the path of an undocumented field', () => {
    const errors = validateRaw('deployments.list', {
      deployments: [
        {
          environment: 'env-dev',
          apiProxy: 'orders-api',
          revision: '1',
          deployStartTime: '1700000000000',
          inventedField: true,
        },
      ],
    });
    expect(errors).toEqual(['$.deployments[0].inventedField: unknown field']);
  });

  it('names the path of a wrong type', () => {
    const errors = validateRaw('targetservers.get', {
      name: 'orders-backend',
      host: 'orders-backend.example',
      port: '443',
    });
    expect(errors).toEqual(['$.port: expected an integer']);
  });

  it('rejects an enum value the reference does not list', () => {
    const errors = validateRaw('targetservers.get', {
      name: 'a',
      host: 'a.example',
      port: 80,
      protocol: 'FTP',
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('$.protocol');
  });

  it('rejects the stats dimension fields the plugin never queries', () => {
    const errors = validateRaw('stats.get', {
      environments: [{ name: 'env-dev', dimensions: [{ nom: 'x' }] }],
    });
    expect(errors).toEqual([
      '$.environments[0].dimensions[0].nom: unknown field',
    ]);
  });

  it('accepts a minimal valid response of every kind', () => {
    const samples: Record<string, unknown> = {
      'environments.list': ['env-dev'],
      'apis.list': { proxies: [{ name: 'orders-api' }] },
      'apiproducts.list': { apiProduct: [{ name: 'product-a' }] },
      'sharedflows.list': { sharedFlows: [{ name: 'common-auth' }] },
      'deployments.list': { deployments: [] },
      'apis.revisions.get': { name: 'orders-api', revision: '1' },
      'keyvaluemaps.list': [],
      'targetservers.list': ['a'],
      'targetservers.get': { name: 'a', host: 'a.example', port: 443 },
      'flowhooks.list': ['PreProxyFlowHook'],
      'flowhooks.get': { flowHookPoint: 'PreProxyFlowHook' },
      'stats.get': { environments: [{ name: 'env-dev', dimensions: [] }] },
    };
    expect(Object.keys(samples).sort()).toEqual(
      Object.keys(RAW_RESPONSE_SCHEMAS).sort(),
    );
    for (const [kind, sample] of Object.entries(samples)) {
      expect({ kind, errors: validateRaw(kind, sample) }).toEqual({
        kind,
        errors: [],
      });
    }
  });

  it('reports an unknown kind instead of accepting the file', () => {
    expect(validateRaw('nope.get', {})).toEqual([
      '$: no response schema for kind "nope.get"',
    ]);
  });
});

describe('validateRawIssues', () => {
  const server = (protocol: unknown) => ({
    name: 'a',
    host: 'h.example',
    port: 443,
    protocol,
  });

  it('gives the same messages as validateRaw, each with a code', () => {
    const value = { ...server('HTTP'), extra: 1 };
    const issues = validateRawIssues('targetservers.get', value);
    expect(issues.map(i => i.message)).toEqual(
      validateRaw('targetservers.get', value),
    );
    expect(issues).toEqual([
      { message: '$.extra: unknown field', code: 'unknown-field' },
    ]);
  });

  it('tells a string outside an enum from a value that is not a string', () => {
    const outside = validateRawIssues('targetservers.get', server('LATER'));
    expect(outside).toHaveLength(1);
    expect(outside[0].code).toBe('not-in-enum');
    for (const wrong of [{}, ['HTTP'], 3, null, true]) {
      const issues = validateRawIssues('targetservers.get', server(wrong));
      expect(issues).toHaveLength(1);
      expect(issues[0].code).toBe('other');
      expect(issues[0].message).toMatch(/^\$\.protocol: expected one of /);
    }
  });

  it('gives a missing required field the code other', () => {
    const issues = validateRawIssues('targetservers.get', {});
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every(i => i.code === 'other')).toBe(true);
  });
});
