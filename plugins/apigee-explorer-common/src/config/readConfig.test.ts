import { readApigeeExplorerConfig } from './readConfig';
import { ConfigIssue } from './types';

const ROOT = 'apigeeExplorer';

function valid(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    organizations: [{ name: 'demo-org', environments: ['env-a', 'env-b'] }],
    ...extra,
  };
}

function read(raw: unknown) {
  const result = readApigeeExplorerConfig(raw);
  if (!result.configured) throw new Error('expected a configured result');
  return result;
}

function issuesOf(raw: unknown): ConfigIssue[] {
  return read(raw).issues;
}

function expectIssue(raw: unknown, path: string, text: string) {
  const issues = issuesOf(raw);
  const found = issues.find(i => i.path === path);
  expect(issues.map(i => i.path)).toContain(path);
  expect(found?.message).toContain(text);
}

describe('readApigeeExplorerConfig', () => {
  it.each([undefined, null])('reports "not configured" for %s', raw => {
    expect(readApigeeExplorerConfig(raw)).toEqual({ configured: false });
  });

  it('returns the documented technical defaults for a minimal valid config', () => {
    const result = read(valid());
    expect(result.issues).toEqual([]);
    expect(result.invalidSections).toEqual([]);
    expect(result.config).toEqual({
      demo: false,
      apigee: {
        baseUrl: 'https://apigee.googleapis.com',
        rateLimits: { managementPerMinute: 600, analyticsPerMinute: 30 },
      },
      organizations: [{ name: 'demo-org', environments: ['env-a', 'env-b'] }],
      sources: {},
      allowedFetchHosts: [],
      schedules: {
        inventory: { frequencyMinutes: 30, timeoutMinutes: 10 },
        usage: { frequencyMinutes: 360, timeoutMinutes: 30 },
        desiredState: { frequencyMinutes: 30, timeoutMinutes: 10 },
        spaces: { frequencyMinutes: 30, timeoutMinutes: 10 },
      },
      drift: {
        maxDesiredAgeHours: 48,
        compareApiProducts: false,
        exclusions: [],
      },
      refresh: {
        enabled: false,
        minIntervalSeconds: 300,
        allowedScopes: ['inventory', 'spaces', 'desired-state'],
        allowedSubjects: [],
        maxRequestsPerMinute: 30,
        callers: [],
      },
      usage: { enabled: false, toleranceHours: 36, inventoryMaxAgeHours: 36 },
      dormancy: { windows: [7, 30, 90], rules: [], exceptions: {} },
      links: {},
      catalogProvider: {
        enabled: false,
        frequencyMinutes: 30,
        emitUnassigned: false,
        maxRemovalPercent: 20,
      },
      annotations: { lifecycleExceptions: false },
    });
  });

  it('returns an empty rule list and an empty link map when none are configured', () => {
    const { config } = read(valid());
    expect(config.dormancy.rules).toEqual([]);
    expect(config.links).toEqual({});
  });

  it('keeps the configured values, the environment order included', () => {
    const { config, issues } = read(
      valid({
        organizations: [
          { name: 'demo-org', environments: ['env-b', 'env-a'] },
          { name: 'demo-org-2', environments: ['env-c'] },
        ],
        demo: false,
        apigee: {
          baseUrl: 'http://localhost:9999',
          rateLimits: { managementPerMinute: 10, analyticsPerMinute: 2 },
        },
        sources: {
          spaces: { path: '/data/spaces.json' },
          desiredState: { url: 'https://example.com/desired-state.json' },
        },
        allowedFetchHosts: ['example.com'],
        schedules: { usage: { frequencyMinutes: 60, timeoutMinutes: 5 } },
        drift: {
          maxDesiredAgeHours: 12,
          exclusions: [
            {
              resourceType: 'type-a',
              environment: 'env-a',
              pattern: 'proxy-*',
              reason: 'owned elsewhere',
            },
          ],
        },
        refresh: {
          enabled: true,
          minIntervalSeconds: 60,
          allowedScopes: ['usage'],
          allowedSubjects: ['external:<subject-pattern>'],
        },
        dormancy: {
          windows: [14, 60],
          rules: [
            {
              id: 'rule-a',
              windowDays: 60,
              maxRequests: 0,
              minDeployedDays: 30,
              severity: 'high',
              environments: ['env-a'],
            },
          ],
          exceptions: {
            'class-a': { skipRules: ['rule-a'], windowDaysOverride: 90 },
            'class-b': { skipRules: 'all' },
          },
        },
        links: {
          'link-a':
            'https://example.com/{organization}/{environment}?p={proxy}',
        },
      }),
    );
    expect(issues).toEqual([]);
    expect(config.organizations[0].environments).toEqual(['env-b', 'env-a']);
    expect(config.schedules.usage).toEqual({
      frequencyMinutes: 60,
      timeoutMinutes: 5,
    });
    expect(config.schedules.inventory.frequencyMinutes).toBe(30);
    expect(config.dormancy.exceptions['class-b']).toEqual({ skipRules: 'all' });
    expect(config.sources.spaces).toEqual({ path: '/data/spaces.json' });
    expect(config.links['link-a']).toContain('{proxy}');
  });

  describe('CI callers of a refresh', () => {
    const gitlab = {
      provider: 'gitlab',
      issuer: 'https://scm.example.com',
      audience: 'https://backstage.example.com',
      projectId: 42,
      branch: 'main',
    };
    const github = {
      provider: 'github',
      issuer: 'https://tokens.example.com',
      audience: 'backstage',
      repositoryId: '7',
      branch: 'main',
      workflows: ['o/r/.github/workflows/w.yml@refs/heads/main'],
    };

    it('reads both platforms, with the events that may start a run', () => {
      const config = read(
        valid({ refresh: { callers: [gitlab, github] } }),
      ).config;
      expect(config.refresh.callers).toEqual([
        {
          ...gitlab,
          projectId: '42',
          workflows: [],
          events: ['push', 'schedule', 'web'],
        },
        { ...github, events: ['push', 'schedule', 'workflow_dispatch'] },
      ]);
    });

    it.each([
      [
        'an issuer that is not https',
        { issuer: 'http://scm.example.com' },
        'issuer',
      ],
      [
        'a keys address that is not https',
        { jwksUrl: 'http://x.example.com' },
        'jwksUrl',
      ],
      ['no audience', { audience: undefined }, 'audience'],
      ['no branch', { branch: '' }, 'branch'],
      [
        'a project that is not an id',
        { projectId: 'group/project' },
        'projectId',
      ],
      ['a key of the other platform', { repositoryId: '7' }, 'repositoryId'],
      ['an unknown platform', { provider: 'other' }, 'provider'],
    ])('refuses %s', (_name, change, key) => {
      expectIssue(
        valid({ refresh: { callers: [{ ...gitlab, ...change }] } }),
        `apigeeExplorer.refresh.callers[0].${key}`,
        '',
      );
    });

    it('asks a GitHub caller for its workflows', () => {
      expectIssue(
        valid({ refresh: { callers: [{ ...github, workflows: [] }] } }),
        'apigeeExplorer.refresh.callers[0].workflows',
        'at least one',
      );
    });
  });

  describe('required adopter values', () => {
    it('names apigeeExplorer.organizations when it is missing', () => {
      expectIssue({}, `${ROOT}.organizations`, 'required');
    });

    it('names apigeeExplorer.organizations when it is empty', () => {
      expectIssue(
        { organizations: [] },
        `${ROOT}.organizations`,
        'at least one',
      );
    });

    it('does not require organizations in demo mode', () => {
      expect(issuesOf({ demo: true })).toEqual([]);
    });

    it('names the key of an organisation without a name, with an environment-variable hint', () => {
      expectIssue(
        { organizations: [{ environments: ['env-a'] }] },
        `${ROOT}.organizations[0].name`,
        '${VAR}',
      );
    });

    it('names the key of an organisation without environments', () => {
      expectIssue(
        { organizations: [{ name: 'demo-org' }] },
        `${ROOT}.organizations[0].environments`,
        'required',
      );
    });

    it('rejects empty environments and names the key', () => {
      expectIssue(
        { organizations: [{ name: 'demo-org', environments: [] }] },
        `${ROOT}.organizations[0].environments`,
        'at least one',
      );
    });

    it('keeps environments: all explicit and does not discover names', () => {
      const result = read({
        organizations: [{ name: 'demo-org', environments: 'all' }],
      });
      expect(result.issues).toEqual([]);
      expect(result.config.organizations[0].environments).toBe('all');
    });

    it('rejects any other string for environments and names the allowed forms', () => {
      expectIssue(
        { organizations: [{ name: 'demo-org', environments: 'every' }] },
        `${ROOT}.organizations[0].environments`,
        '"all"',
      );
    });

    it('does not check rule environments against names when an organisation uses all', () => {
      expect(
        issuesOf({
          organizations: [{ name: 'demo-org', environments: 'all' }],
          dormancy: {
            rules: [
              {
                id: 'r',
                windowDays: 7,
                maxRequests: 0,
                severity: 'low',
                environments: ['anything'],
              },
            ],
          },
        }),
      ).toEqual([]);
    });

    it('adds the environment-variable hint to the empty-list and exactly-one messages', () => {
      for (const [raw, path] of [
        [
          { organizations: [{ name: 'demo-org', environments: [] }] },
          `${ROOT}.organizations[0].environments`,
        ],
        [valid({ sources: { spaces: {} } }), `${ROOT}.sources.spaces`],
        [
          valid({
            drift: { exclusions: [{ resourceType: 't', reason: 'r' }] },
          }),
          `${ROOT}.drift.exclusions[0]`,
        ],
      ] as const) {
        expectIssue(raw, path, '${VAR}');
      }
    });

    it('rejects a duplicated environment', () => {
      expectIssue(
        { organizations: [{ name: 'demo-org', environments: ['a', 'a'] }] },
        `${ROOT}.organizations[0].environments[1]`,
        'duplicate',
      );
    });

    it('rejects a duplicated organisation', () => {
      expectIssue(
        {
          organizations: [
            { name: 'demo-org', environments: ['a'] },
            { name: 'demo-org', environments: ['a'] },
          ],
        },
        `${ROOT}.organizations[1].name`,
        'duplicate',
      );
    });
  });

  describe('dormancy', () => {
    it('rejects a window above 90 days and names the allowed values', () => {
      expectIssue(
        valid({ dormancy: { windows: [7, 120] } }),
        `${ROOT}.dormancy.windows[1]`,
        '1 to 90',
      );
    });

    it('rejects a rule window above 90 days', () => {
      expectIssue(
        valid({
          dormancy: {
            rules: [
              { id: 'r', windowDays: 91, maxRequests: 0, severity: 'low' },
            ],
          },
        }),
        `${ROOT}.dormancy.rules[0].windowDays`,
        '1 to 90',
      );
    });

    it('rejects a duplicate rule id', () => {
      const rule = { id: 'r', windowDays: 7, maxRequests: 0, severity: 'low' };
      expectIssue(
        valid({ dormancy: { rules: [rule, { ...rule }] } }),
        `${ROOT}.dormancy.rules[1].id`,
        'duplicate',
      );
    });

    it('rejects a severity outside the allowed values', () => {
      expectIssue(
        valid({
          dormancy: {
            rules: [
              { id: 'r', windowDays: 7, maxRequests: 0, severity: 'urgent' },
            ],
          },
        }),
        `${ROOT}.dormancy.rules[0].severity`,
        'info, low, medium, high',
      );
    });

    it('rejects a rule with no condition (it would match everything)', () => {
      expectIssue(
        valid({
          dormancy: { rules: [{ id: 'r', windowDays: 7, severity: 'low' }] },
        }),
        `${ROOT}.dormancy.rules[0]`,
        'condition',
      );
    });

    it('rejects an error rate outside 0 to 1', () => {
      expectIssue(
        valid({
          dormancy: {
            rules: [
              { id: 'r', windowDays: 7, minErrorRate: 1.5, severity: 'low' },
            ],
          },
        }),
        `${ROOT}.dormancy.rules[0].minErrorRate`,
        '0 to 1',
      );
    });

    it('rejects a rule environment that is not configured', () => {
      expectIssue(
        valid({
          dormancy: {
            rules: [
              {
                id: 'r',
                windowDays: 7,
                maxRequests: 0,
                severity: 'low',
                environments: ['env-z'],
              },
            ],
          },
        }),
        `${ROOT}.dormancy.rules[0].environments[0]`,
        'not in apigeeExplorer.organizations[i].environments',
      );
    });

    it('rejects skipRules naming an unknown rule', () => {
      expectIssue(
        valid({
          dormancy: {
            rules: [
              { id: 'r', windowDays: 7, maxRequests: 0, severity: 'low' },
            ],
            exceptions: { batch: { skipRules: ['nope'] } },
          },
        }),
        `${ROOT}.dormancy.exceptions.batch.skipRules[0]`,
        'not in apigeeExplorer.dormancy.rules[i].id',
      );
    });

    it('rejects an unknown exception field', () => {
      expectIssue(
        valid({
          dormancy: { exceptions: { batch: { skipRules: 'all', note: 'x' } } },
        }),
        `${ROOT}.dormancy.exceptions.batch.note`,
        'unknown',
      );
    });

    it('rejects a window override above 90 days', () => {
      expectIssue(
        valid({
          dormancy: {
            exceptions: {
              batch: { skipRules: 'all', windowDaysOverride: 100 },
            },
          },
        }),
        `${ROOT}.dormancy.exceptions.batch.windowDaysOverride`,
        '1 to 90',
      );
    });
  });

  describe('drift exclusions', () => {
    const base = { resourceType: 'type-a', reason: 'why' };

    it('rejects an exclusion without a reason', () => {
      expectIssue(
        valid({
          drift: { exclusions: [{ resourceType: 'type-a', name: 'x' }] },
        }),
        `${ROOT}.drift.exclusions[0].reason`,
        'required',
      );
    });

    it('rejects a match-everything pattern without acknowledgeAll', () => {
      expectIssue(
        valid({ drift: { exclusions: [{ ...base, pattern: '*' }] } }),
        `${ROOT}.drift.exclusions[0].pattern`,
        'acknowledgeAll',
      );
    });

    it('accepts a match-everything pattern with acknowledgeAll: true', () => {
      expect(
        issuesOf(
          valid({
            drift: {
              exclusions: [{ ...base, pattern: '*', acknowledgeAll: true }],
            },
          }),
        ),
      ).toEqual([]);
    });

    it('rejects an exclusion with both or neither of name and pattern', () => {
      expectIssue(
        valid({ drift: { exclusions: [{ ...base }] } }),
        `${ROOT}.drift.exclusions[0]`,
        'exactly one',
      );
      expectIssue(
        valid({
          drift: { exclusions: [{ ...base, name: 'a', pattern: 'b*' }] },
        }),
        `${ROOT}.drift.exclusions[0]`,
        'exactly one',
      );
    });
  });

  describe('credentials', () => {
    it.each(['token', 'apiKey', 'secret', 'serviceAccountKey', 'password'])(
      'rejects a credential-looking key %s at the root',
      key => {
        expectIssue(valid({ [key]: 'x' }), `${ROOT}.${key}`, 'credential');
      },
    );

    it('rejects a credential-looking key in a nested section and voids that section', () => {
      const result = read(valid({ apigee: { token: 'x' } }));
      expect(result.issues.map(i => i.path)).toContain(`${ROOT}.apigee.token`);
      expect(result.invalidSections).toContain('apigee');
    });

    it('rejects any other unknown key, naming the allowed ones', () => {
      expectIssue(valid({ colour: 'x' }), `${ROOT}.colour`, 'allowed');
    });
  });

  describe('refresh, schedules, sources, links, hosts', () => {
    it('rejects an unknown refresh scope and lists the allowed ones', () => {
      expectIssue(
        valid({ refresh: { allowedScopes: ['everything'] } }),
        `${ROOT}.refresh.allowedScopes[0]`,
        'inventory, spaces, desired-state, usage',
      );
    });

    it('rejects a non-positive minimum interval', () => {
      expectIssue(
        valid({ refresh: { minIntervalSeconds: 0 } }),
        `${ROOT}.refresh.minIntervalSeconds`,
        'positive',
      );
    });

    it('rejects a non-positive schedule frequency', () => {
      expectIssue(
        valid({ schedules: { inventory: { frequencyMinutes: -1 } } }),
        `${ROOT}.schedules.inventory.frequencyMinutes`,
        'positive',
      );
    });

    it('rejects a source with both or neither of url and path', () => {
      expectIssue(
        valid({
          sources: { spaces: { url: 'https://example.com/a', path: 'b' } },
        }),
        `${ROOT}.sources.spaces`,
        'exactly one',
      );
      expectIssue(
        valid({ sources: { desiredState: {} } }),
        `${ROOT}.sources.desiredState`,
        'exactly one',
      );
    });

    it('rejects an allowed fetch host written as a URL', () => {
      expectIssue(
        valid({ allowedFetchHosts: ['https://example.com/x'] }),
        `${ROOT}.allowedFetchHosts[0]`,
        'host name',
      );
    });

    it('rejects a link that is not https', () => {
      expectIssue(
        valid({ links: { a: 'http://example.com/{proxy}' } }),
        `${ROOT}.links.a`,
        'https',
      );
    });

    it('rejects a placeholder in the link host', () => {
      expectIssue(
        valid({ links: { a: 'https://{organization}.example.com/x' } }),
        `${ROOT}.links.a`,
        'path and query',
      );
    });

    it('rejects an unknown link placeholder and lists the known ones', () => {
      expectIssue(
        valid({ links: { a: 'https://example.com/{team}' } }),
        `${ROOT}.links.a`,
        '{organization}, {environment}, {proxy}, {revision}',
      );
    });

    it('rejects a non-boolean demo flag', () => {
      expectIssue(valid({ demo: 'yes' }), `${ROOT}.demo`, 'boolean');
    });

    it.each([
      'http://apigee.example.com',
      'http://apigee.example.com:8080/x',
      'http://localhost.example.com',
      'http://127.0.0.1.example.com',
      'ftp://apigee.example.com',
    ])('rejects a base URL the client refuses: %s (#93)', baseUrl => {
      expectIssue(
        valid({ apigee: { baseUrl } }),
        `${ROOT}.apigee.baseUrl`,
        'https',
      );
    });

    it.each([
      ['https://apigee.example.com?x=1', 'query'],
      ['https://apigee.example.com#f', 'fragment'],
      ['https://user:pw@apigee.example.com', 'credentials'],
      ['https://apigee.example.com/a%2Fb', 'percent-encoded'],
    ])('rejects a base URL the client refuses: %s (#106)', (baseUrl, why) => {
      expectIssue(
        valid({ apigee: { baseUrl } }),
        `${ROOT}.apigee.baseUrl`,
        why,
      );
    });

    it.each([
      'https://apigee.example.com',
      'https://apigee.example.com/',
      'https://gateway.example.com/apigee/',
      'https://gateway.example.com/a/b',
      'http://localhost:9999',
      'http://127.0.0.1:8123',
      'http://[::1]:9999',
    ])('accepts the base URL %s (#93)', baseUrl => {
      expect(issuesOf(valid({ apigee: { baseUrl } }))).toEqual([]);
    });

    it('keeps the base URL that was checked, not the raw text (what the client sends is what was checked)', () => {
      expect(
        read(
          valid({ apigee: { baseUrl: 'HTTPS://Apigee.example.com:443/a/b/' } }),
        ).config.apigee.baseUrl,
      ).toBe('https://apigee.example.com/a/b');
    });

    // BREAKING CHANGE (operator decision `base-url.plain-path`, 2026-12-17): the path is a sequence of plain segments.
    it.each([
      'https://gateway.example.com/a//b',
      'https://gateway.example.com/a;x/b',
      'https://gateway.example.com/apigee//',
      'https://gateway.example.com/a/../b',
    ])('reports the base URL %j: the path must be plain', baseUrl => {
      expectIssue(
        valid({ apigee: { baseUrl } }),
        `${ROOT}.apigee.baseUrl`,
        'path',
      );
    });

    it('reports a space in the base URL', () => {
      expectIssue(
        valid({ apigee: { baseUrl: 'https://apigee.example.com/a/b/ ' } }),
        `${ROOT}.apigee.baseUrl`,
        'space',
      );
    });

    it('rejects an invalid API base URL', () => {
      expectIssue(
        valid({ apigee: { baseUrl: 'not a url' } }),
        `${ROOT}.apigee.baseUrl`,
        'URL',
      );
    });
  });

  it('leaves the other sections valid when one section has an issue (ADR 0004 §6)', () => {
    const result = read(valid({ dormancy: { windows: [120] } }));
    expect(result.invalidSections).toEqual(['dormancy']);
    expect(result.config.organizations).toHaveLength(1);
    expect(result.config.dormancy.windows).toEqual([7, 30, 90]);
  });

  it('lists every issue, not only the first', () => {
    const result = read({
      dormancy: { windows: [120] },
      refresh: { minIntervalSeconds: 0 },
    });
    expect(result.issues.map(i => i.path)).toEqual(
      expect.arrayContaining([
        `${ROOT}.organizations`,
        `${ROOT}.dormancy.windows[0]`,
        `${ROOT}.refresh.minIntervalSeconds`,
      ]),
    );
    expect(result.invalidSections.sort()).toEqual(
      ['dormancy', 'organizations', 'refresh'].sort(),
    );
  });

  it('rejects a root that is not an object', () => {
    expectIssue('x', ROOT, 'object');
  });

  describe('hardening', () => {
    const SECRET = 's3cr3t-token-value';

    it('never echoes a configuration value in an issue (secret-looking values in every kind of position)', () => {
      const rule = { windowDays: 7, maxRequests: 0, severity: 'low' };
      const fixtures: unknown[] = [
        valid({ demo: SECRET }),
        valid({ apigee: { baseUrl: SECRET } }),
        valid({ apigee: { rateLimits: { managementPerMinute: SECRET } } }),
        valid({ organizations: [{ name: SECRET, environments: SECRET }] }),
        valid({
          organizations: [
            { name: SECRET, environments: [SECRET, SECRET] },
            { name: SECRET, environments: ['a'] },
          ],
        }),
        valid({ allowedFetchHosts: [`https://${SECRET}/x`, [SECRET]] }),
        valid({ refresh: { allowedScopes: [SECRET], enabled: SECRET } }),
        valid({
          dormancy: {
            windows: [SECRET],
            rules: [{ id: 'r', ...rule, severity: SECRET }],
          },
        }),
        valid({
          dormancy: {
            rules: [{ id: SECRET, ...rule, environments: [SECRET] }],
            exceptions: { x: { skipRules: [SECRET] } },
          },
        }),
        valid({
          links: {
            a: `https://${SECRET}.example.com/{${SECRET}}`,
            b: `ftp://${SECRET}`,
          },
        }),
        valid({
          drift: {
            exclusions: [
              {
                resourceType: SECRET,
                name: SECRET,
                pattern: SECRET,
                reason: SECRET,
              },
            ],
          },
        }),
        valid({ sources: { spaces: { url: SECRET, path: SECRET } } }),
        SECRET,
      ];
      for (const raw of fixtures) {
        const text = JSON.stringify(issuesOf(raw));
        expect(text).not.toContain(SECRET);
      }
    });

    it('never lists configured environments or rule ids when it reports an unknown reference', () => {
      const issues = issuesOf({
        organizations: [{ name: 'demo-org', environments: [SECRET] }],
        dormancy: {
          rules: [
            {
              id: `${SECRET}-rule`,
              windowDays: 7,
              maxRequests: 0,
              severity: 'low',
              environments: ['unknown-env'],
            },
          ],
          exceptions: { x: { skipRules: ['unknown-rule'] } },
        },
      });
      expect(issues.map(i => i.path)).toEqual([
        `${ROOT}.dormancy.rules[0].environments[0]`,
        `${ROOT}.dormancy.exceptions.x.skipRules[0]`,
      ]);
      expect(JSON.stringify(issues)).not.toContain(SECRET);
    });

    it('does not throw on a value whose conversion methods are hostile', () => {
      const hostile = { toString: 'invalid', valueOf: 'invalid' };
      expectIssue(valid({ demo: hostile }), `${ROOT}.demo`, 'boolean');
      expectIssue(
        valid({ demo: Object.create(null) }),
        `${ROOT}.demo`,
        'boolean',
      );
    });

    it('keeps an own __proto__ entry of the links and exceptions maps as data', () => {
      const links = JSON.parse('{"__proto__": "https://example.com/{proxy}"}');
      const exceptions = JSON.parse('{"__proto__": {"skipRules": "all"}}');
      const { config, issues } = read(
        valid({ links, dormancy: { exceptions } }),
      );
      expect(issues).toEqual([]);
      expect(Object.keys(config.links)).toEqual(['__proto__']);
      expect(Object.keys(config.dormancy.exceptions)).toEqual(['__proto__']);
      expect(Object.getPrototypeOf(config.dormancy.exceptions)).toBe(
        Object.prototype,
      );
    });

    it.each(['https://', 'https:///x', 'https://?p={proxy}'])(
      'rejects the link template %s that has no host',
      template => {
        expectIssue(
          valid({ links: { a: template } }),
          `${ROOT}.links.a`,
          'https',
        );
      },
    );

    it('reports an allowed fetch host at its original index when an earlier item is dropped', () => {
      const issues = issuesOf(
        valid({ allowedFetchHosts: [17, 'https://example.com/x'] }),
      );
      expect(issues.map(i => i.path)).toEqual(
        expect.arrayContaining([
          `${ROOT}.allowedFetchHosts[0]`,
          `${ROOT}.allowedFetchHosts[1]`,
        ]),
      );
      expect(
        issues.find(i => i.path === `${ROOT}.allowedFetchHosts[1]`)?.message,
      ).toContain('host name');
    });
  });
});

describe('apigeeExplorer.annotations', () => {
  const readWith = (annotations?: unknown) => {
    const result = readApigeeExplorerConfig({
      organizations: [{ name: 'demo-org', environments: ['env-a'] }],
      ...(annotations === undefined ? {} : { annotations }),
    });
    if (!result.configured) throw new Error('not configured');
    return result;
  };

  it('does not accept exceptions of annotations unless told to', () => {
    expect(readWith().config.annotations.lifecycleExceptions).toBe(false);
    expect(readWith({}).config.annotations.lifecycleExceptions).toBe(false);
    expect(
      readWith({ lifecycleExceptions: true }).config.annotations
        .lifecycleExceptions,
    ).toBe(true);
  });

  it.each(['yes', 'true', 1, null, []])(
    'refuses %p, which is not a boolean, and stays off',
    value => {
      const result = readWith({ lifecycleExceptions: value });

      expect(result.config.annotations.lifecycleExceptions).toBe(false);
      expect(result.issues.map(i => i.path)).toEqual([
        'apigeeExplorer.annotations.lifecycleExceptions',
      ]);
      expect(result.invalidSections).toEqual(['annotations']);
    },
  );
});

describe('drift.compareApiProducts', () => {
  const readDrift = (drift: object) => {
    const result = readApigeeExplorerConfig({
      organizations: [{ name: 'my-org', environments: ['env-a'] }],
      drift,
    });
    if (!result.configured) throw new Error('not configured');
    return result;
  };

  it('is off by default and read when set', () => {
    expect(readDrift({}).config.drift.compareApiProducts).toBe(false);
    expect(
      readDrift({ compareApiProducts: true }).config.drift.compareApiProducts,
    ).toBe(true);
  });

  it('refuses a value that is not a boolean', () => {
    const result = readDrift({ compareApiProducts: 'yes' });
    expect(result.issues.map(i => i.path)).toEqual([
      'apigeeExplorer.drift.compareApiProducts',
    ]);
    expect(result.invalidSections).toEqual(['drift']);
  });
});

describe('organizations[].desiredState', () => {
  const readSource = (desiredState: unknown) => {
    const result = readApigeeExplorerConfig({
      organizations: [{ name: 'org-a', environments: ['env-a'], desiredState }],
    });
    if (!result.configured) throw new Error('not configured');
    return result;
  };

  it('is a source of its own', () => {
    expect(
      readSource({ path: 'a.json' }).config.organizations[0].desiredState,
    ).toEqual({ path: 'a.json' });
  });

  it('voids the drift section only when it is wrong', () => {
    const result = readSource({
      path: 'a.json',
      url: 'https://example.com/a.json',
    });
    expect(result.invalidSections).toEqual(['drift']);
    expect(result.config.organizations).toEqual([
      { name: 'org-a', environments: ['env-a'] },
    ]);
    expect(result.issues[0].path).toContain(
      'apigeeExplorer.organizations[0].desiredState',
    );
  });
});

describe('the catalog provider settings', () => {
  const readProvider = (catalogProvider?: unknown) =>
    readApigeeExplorerConfig({
      organizations: [{ name: 'my-org', environments: ['env-a'] }],
      ...(catalogProvider === undefined ? {} : { catalogProvider }),
    }) as Extract<
      ReturnType<typeof readApigeeExplorerConfig>,
      { configured: true }
    >;

  it('are off by default', () => {
    expect(readProvider().config.catalogProvider).toEqual({
      enabled: false,
      frequencyMinutes: 30,
      emitUnassigned: false,
      maxRemovalPercent: 20,
    });
  });

  it('are read', () => {
    const settings = {
      enabled: true,
      frequencyMinutes: 5,
      emitUnassigned: true,
      defaultOwner: 'group:default/platform',
      maxRemovalPercent: 100,
    };
    expect(readProvider(settings).config.catalogProvider).toEqual(settings);
    expect(readProvider(settings).issues).toEqual([]);
  });

  it.each([
    [{ enabled: 'yes' }, 'enabled'],
    [{ enabled: true, frequencyMinutes: 0 }, 'frequencyMinutes'],
    [{ enabled: true, emitUnassigned: true }, 'defaultOwner'],
    [{ enabled: true, other: 1 }, 'other'],
    [{ enabled: true, maxRemovalPercent: 101 }, 'maxRemovalPercent'],
  ])('refuses %o, and stays off', (settings, key) => {
    const result = readProvider(settings);
    expect(result.issues.map(i => i.path)).toContain(
      `apigeeExplorer.catalogProvider.${key}`,
    );
    expect(result.invalidSections).toEqual(['catalogProvider']);
    expect(result.config.catalogProvider.enabled).toBe(false);
  });
});
