import fs from 'node:fs';
import path from 'node:path';
import type { Matrix, MatrixRow } from '../api';
import type { Deployment, ObservedSnapshot } from '../model';
import { parseSpaces } from '../contracts';
import { buildMatrix } from './matrix';
import { resolveSpaces } from './spaces';
import type { SpacesResolution } from './spaces';

// Tests of the matrix builder (issue #17, ADR 0004 section 4). The golden file `matrix.golden.json` is the matrix of
// the LOT-005 fixture snapshot in the configured order of its three environments; it was checked row by row against
// `fixtures/apigee/expected/snapshot.json` by an independent script, and is reviewed in the PR.

const FIXTURES = path.resolve(__dirname, '../../../../fixtures/apigee');
const snapshot: ObservedSnapshot = JSON.parse(
  fs.readFileSync(path.join(FIXTURES, 'expected/snapshot.json'), 'utf8'),
);
const ENVS = ['env-dev', 'env-test', 'env-prod'];

const empty: ObservedSnapshot = {
  organization: 'my-org',
  collectedAt: '2026-11-30T12:00:00.000Z',
  coverage: 'complete',
  unlisted: [],
  proxies: [],
  sharedFlows: [],
  deployments: [],
  revisionInfo: [],
  organizationKeyValueMaps: [],
  proxyKeyValueMaps: [],
  environments: [],
};

const dep = (
  name: string,
  environment: string,
  revision: string,
  extra: Partial<Deployment> = {},
): Deployment => ({ kind: 'proxy', name, environment, revision, ...extra });

/** A snapshot with one listed proxy `p` and the given environments collected. */
function small(
  deployments: Deployment[],
  collected: string[] = ENVS,
  overrides: Partial<ObservedSnapshot> = {},
): ObservedSnapshot {
  return {
    ...empty,
    proxies: [{ name: 'p', revisions: ['1'] }],
    deployments,
    environments: collected.map(environment => ({
      environment,
      targetServers: [],
      flowHooks: [],
      keyValueMaps: [],
    })),
    ...overrides,
  };
}

const row = (m: Matrix, name: string, kind = 'proxy'): MatrixRow => {
  const r = m.rows.find(x => x.name === name && x.kind === kind);
  if (!r) throw new Error(`no row ${kind} ${name}`);
  return r;
};

describe('buildMatrix on the fixture snapshot', () => {
  it('equals the reviewed golden matrix', () => {
    const golden = JSON.parse(
      fs.readFileSync(path.join(__dirname, 'matrix.golden.json'), 'utf8'),
    );
    expect(buildMatrix(snapshot, ENVS)).toEqual(golden);
  });

  it('has one row per listed proxy and shared flow, and one cell per configured environment in order', () => {
    const m = buildMatrix(snapshot, ENVS);
    expect(m.rows.filter(r => r.kind === 'proxy')).toHaveLength(
      snapshot.proxies.length,
    );
    expect(m.rows.filter(r => r.kind === 'sharedFlow')).toHaveLength(
      snapshot.sharedFlows.length,
    );
    for (const r of m.rows)
      expect(r.cells.map(c => c.environment)).toEqual(ENVS);
    expect(m.environments.map(e => e.name)).toEqual(ENVS);
  });

  it('shows a proxy deployed nowhere with every cell absent', () => {
    const r = row(buildMatrix(snapshot, ENVS), 'undeployed-api');
    expect(r.cells.map(c => c.status)).toEqual(['absent', 'absent', 'absent']);
    expect(r.revisionSkew).toBe('no');
  });

  it('agrees with the deployments of the snapshot, cell by cell (independent derivation)', () => {
    const m = buildMatrix(snapshot, ENVS);
    for (const r of m.rows) {
      for (const c of r.cells) {
        const expected = snapshot.deployments
          .filter(
            d =>
              d.kind === r.kind &&
              d.name === r.name &&
              d.environment === c.environment,
          )
          .map(d => d.revision)
          .sort();
        const actual =
          c.status === 'deployed'
            ? c.revisions.map(x => x.revision).sort()
            : [];
        expect(actual).toEqual(expected);
      }
    }
  });

  it('is deterministic and does not modify the snapshot', () => {
    const before = JSON.stringify(snapshot);
    expect(buildMatrix(snapshot, ENVS)).toEqual(buildMatrix(snapshot, ENVS));
    expect(JSON.stringify(snapshot)).toBe(before);
  });
});

describe('revision skew', () => {
  it('is true for revision 7 in one environment and 5 in another', () => {
    const m = buildMatrix(
      small([dep('p', 'env-a', '7'), dep('p', 'env-b', '5')]),
      ['env-a', 'env-b'],
    );
    expect(row(m, 'p').revisionSkew).toBe('yes');
  });

  it('is false when every deployed environment runs the same revision', () => {
    const m = buildMatrix(
      small([dep('p', 'env-a', '7'), dep('p', 'env-b', '7')]),
      ['env-a', 'env-b'],
    );
    expect(row(m, 'p').revisionSkew).toBe('no');
  });

  it('is unknown, not no, when a cell is unknown and the known cells do not differ', () => {
    const m = buildMatrix(small([dep('p', 'env-a', '7')], ['env-a', 'env-b']), [
      'env-a',
      'env-b',
      'env-c',
    ]);
    const r = row(m, 'p');
    expect(r.cells.map(c => c.status)).toEqual([
      'deployed',
      'absent',
      'unknown',
    ]);
    expect(r.revisionSkew).toBe('unknown');
  });

  it('is yes when the known cells already differ, whatever the unknown ones hold', () => {
    const m = buildMatrix(
      small(
        [dep('p', 'env-a', '7'), dep('p', 'env-b', '5')],
        ['env-a', 'env-b'],
      ),
      ['env-a', 'env-b', 'env-c'],
    );
    expect(row(m, 'p').cells[2].status).toBe('unknown');
    expect(row(m, 'p').revisionSkew).toBe('yes');
  });

  it('is unknown for a proxy absent from a partial snapshot, not no', () => {
    const m = buildMatrix(
      small([dep('p', 'env-a', '7')], ['env-a', 'env-b'], {
        coverage: 'partial',
        unlisted: ['g'],
      }),
      ['env-a', 'env-b'],
    );
    expect(row(m, 'p').revisionSkew).toBe('unknown');
  });

  it('compares revisions as opaque strings, not as numbers', () => {
    const m = buildMatrix(
      small([dep('p', 'env-a', '7'), dep('p', 'env-b', '07')]),
      ['env-a', 'env-b'],
    );
    expect(row(m, 'p').revisionSkew).toBe('yes');
  });

  it('is true when two different revisions are deployed in a single environment', () => {
    const m = buildMatrix(
      small([dep('p', 'env-a', '7'), dep('p', 'env-a', '8')]),
      ['env-a'],
    );
    expect(row(m, 'p').revisionSkew).toBe('yes');
  });

  it('applies to shared flows too', () => {
    const s = small([
      { kind: 'sharedFlow', name: 'f', environment: 'env-a', revision: '1' },
      { kind: 'sharedFlow', name: 'f', environment: 'env-b', revision: '2' },
    ]);
    s.sharedFlows = [{ name: 'f', revisions: ['1', '2'] }];
    expect(
      row(buildMatrix(s, ['env-a', 'env-b']), 'f', 'sharedFlow').revisionSkew,
    ).toBe('yes');
  });

  it('is true for the fixture proxy that runs two revisions in different environments', () => {
    const skewed = new Set(
      buildMatrix(snapshot, ENVS)
        .rows.filter(r => r.revisionSkew === 'yes')
        .map(r => `${r.kind}:${r.name}`),
    );
    expect(skewed.has('proxy:orders-api')).toBe(true);
    expect(skewed.size).toBeGreaterThan(0);
  });
});

describe('cells', () => {
  it('reports both revisions of a proxy deployed twice in one environment, lowest first', () => {
    const m = buildMatrix(
      small([
        dep('p', 'env-a', '10', {
          deployStartTime: '2026-11-02T00:00:00.000Z',
        }),
        dep('p', 'env-a', '9', { deployStartTime: '2026-11-01T00:00:00.000Z' }),
      ]),
      ['env-a'],
    );
    expect(row(m, 'p').cells[0]).toEqual({
      environment: 'env-a',
      status: 'deployed',
      revisions: [
        { revision: '9', deployStartTime: '2026-11-01T00:00:00.000Z' },
        { revision: '10', deployStartTime: '2026-11-02T00:00:00.000Z' },
      ],
    });
  });

  it('keeps a missing deployStartTime missing, never a date', () => {
    const m = buildMatrix(small([dep('p', 'env-a', '3')]), ['env-a']);
    const cell = row(m, 'p').cells[0];
    if (cell.status !== 'deployed') throw new Error('expected deployed');
    expect(cell.revisions).toEqual([{ revision: '3' }]);
    expect('deployStartTime' in cell.revisions[0]).toBe(false);
    expect(JSON.stringify(m)).not.toContain('1970');
  });

  it('marks a configured environment missing from the snapshot as unknown, not absent', () => {
    const m = buildMatrix(small([dep('p', 'env-a', '3')], ['env-a']), [
      'env-a',
      'env-b',
    ]);
    expect(row(m, 'p').cells[1]).toEqual({
      environment: 'env-b',
      status: 'unknown',
      reason: 'environment-not-collected',
    });
    expect(m.environments[1]).toEqual({ name: 'env-b', collected: false });
  });

  it('shows an observed deployment even when its environment resources were not collected', () => {
    const m = buildMatrix(small([dep('p', 'env-b', '3')], ['env-a']), [
      'env-a',
      'env-b',
    ]);
    expect(row(m, 'p').cells[1].status).toBe('deployed');
  });

  it('ignores deployments in environments that are not configured', () => {
    const m = buildMatrix(small([dep('p', 'env-x', '3')], ['env-a']), [
      'env-a',
    ]);
    expect(row(m, 'p').cells).toEqual([
      { environment: 'env-a', status: 'absent' },
    ]);
    expect(row(m, 'p').revisionSkew).toBe('no');
  });

  it('gives a row to an unlisted shared flow deployed only in an unconfigured environment, with no extra column', () => {
    const m = buildMatrix(
      small(
        [
          { ...dep('sf-only', 'env-x', '1'), kind: 'sharedFlow' },
          dep('p', 'env-a', '1'),
        ],
        ['env-a'],
      ),
      ['env-a'],
    );
    expect(m.environments.map(e => e.name)).toEqual(['env-a']);
    expect(row(m, 'sf-only', 'sharedFlow')).toMatchObject({
      listed: false,
      cells: [{ environment: 'env-a', status: 'absent' }],
    });
  });

  it('lists the shared flows and target servers of the deployed revision metadata', () => {
    const s = small([dep('p', 'env-a', '2')], ['env-a'], {
      revisionInfo: [
        {
          proxy: 'p',
          revision: '2',
          sharedFlows: ['sf-b', 'sf-a'],
          targetServers: ['ts-1'],
        },
        { proxy: 'p', revision: '1', sharedFlows: ['other'] },
      ],
    });
    const cell = row(buildMatrix(s, ['env-a']), 'p').cells[0];
    expect(cell).toMatchObject({
      sharedFlows: ['sf-a', 'sf-b'],
      targetServers: ['ts-1'],
    });
  });

  it('omits a resource list the API did not fill instead of showing it empty', () => {
    const s = small([dep('p', 'env-a', '2')], ['env-a'], {
      revisionInfo: [{ proxy: 'p', revision: '2', sharedFlows: [] }],
    });
    const cell = row(buildMatrix(s, ['env-a']), 'p').cells[0];
    expect(cell).toMatchObject({ sharedFlows: [] });
    expect('targetServers' in cell).toBe(false);
    const none = row(
      buildMatrix(small([dep('p', 'env-a', '2')], ['env-a']), ['env-a']),
      'p',
    ).cells[0];
    expect('sharedFlows' in none).toBe(false);
  });

  it('unions the resources of two deployed revisions only when both filled the list', () => {
    const s = small(
      [dep('p', 'env-a', '1'), dep('p', 'env-a', '2')],
      ['env-a'],
      {
        revisionInfo: [
          { proxy: 'p', revision: '1', targetServers: ['t1'] },
          { proxy: 'p', revision: '2' },
        ],
      },
    );
    const cell = row(buildMatrix(s, ['env-a']), 'p').cells[0];
    expect('targetServers' in cell).toBe(false);
  });
});

describe('environments (columns)', () => {
  it('follows the configured order, not the snapshot order nor any name', () => {
    const m = buildMatrix(
      small([dep('p', 'prod', '1'), dep('p', 'dev', '2')], ['dev', 'prod']),
      ['prod', 'dev'],
    );
    expect(m.environments.map(e => e.name)).toEqual(['prod', 'dev']);
    expect(row(m, 'p').cells.map(c => c.environment)).toEqual(['prod', 'dev']);
  });

  it('treats prototype-like names as plain names', () => {
    const names = ['__proto__', 'constructor', 'toString'];
    const m = buildMatrix(
      small(
        [dep('p', '__proto__', '1'), dep('constructor', 'toString', '2')],
        names,
        {
          proxies: [
            { name: 'p', revisions: ['1'] },
            { name: 'constructor', revisions: ['2'] },
          ],
        },
      ),
      names,
    );
    expect(row(m, 'p').cells.map(c => c.status)).toEqual([
      'deployed',
      'absent',
      'absent',
    ]);
    expect(row(m, 'constructor').cells.map(c => c.status)).toEqual([
      'absent',
      'absent',
      'deployed',
    ]);
  });

  it('keeps the first of a duplicated configured name', () => {
    const m = buildMatrix(small([dep('p', 'env-a', '1')]), ['env-a', 'env-a']);
    expect(m.environments.map(e => e.name)).toEqual(['env-a']);
    expect(row(m, 'p').cells).toHaveLength(1);
  });

  it('gives the resources of each collected environment, names only', () => {
    const m = buildMatrix(snapshot, ENVS);
    const dev = snapshot.environments.find(e => e.environment === 'env-dev')!;
    expect(m.environments[0]).toEqual({
      name: 'env-dev',
      collected: true,
      resources: {
        targetServers: dev.targetServers.map(t => t.name).sort(),
        flowHooks: dev.flowHooks,
        keyValueMaps: [...dev.keyValueMaps].sort(),
      },
    });
    expect(m.organizationKeyValueMaps).toEqual(
      [...snapshot.organizationKeyValueMaps].sort(),
    );
  });

  it('copies the flow hooks instead of sharing the snapshot objects', () => {
    const s = small([], ['env-a']);
    s.environments[0].flowHooks = [
      { hookPoint: 'PreProxyFlowHook', sharedFlow: 'f' },
    ];
    const hooks = buildMatrix(s, ['env-a']).environments[0].resources!
      .flowHooks;
    expect(hooks).toEqual(s.environments[0].flowHooks);
    expect(hooks).not.toBe(s.environments[0].flowHooks);
    expect(hooks[0]).not.toBe(s.environments[0].flowHooks[0]);
  });

  it('gives the proxy-scope key value maps of a proxy row only', () => {
    const m = buildMatrix(snapshot, ENVS);
    expect(row(m, 'orders-api').proxyKeyValueMaps).toEqual([
      'orders-cache-config',
    ]);
    expect(row(m, 'undeployed-api').proxyKeyValueMaps).toEqual([]);
    expect(
      'proxyKeyValueMaps' in m.rows.find(r => r.kind === 'sharedFlow')!,
    ).toBe(false);
  });

  it('gives an empty column list for an empty configuration', () => {
    const m = buildMatrix(snapshot, []);
    expect(m.environments).toEqual([]);
    expect(
      m.rows.every(r => r.cells.length === 0 && r.revisionSkew === 'no'),
    ).toBe(true);
  });
});

describe('empty and partial snapshots', () => {
  it('returns an empty matrix for an empty snapshot, without throwing', () => {
    expect(buildMatrix(empty, ENVS)).toEqual({
      organization: 'my-org',
      collectedAt: '2026-11-30T12:00:00.000Z',
      coverage: 'complete',
      unlisted: [],
      notCheckedEnvironments: [...ENVS].sort(),
      environments: ENVS.map(name => ({ name, collected: false })),
      organizationKeyValueMaps: [],
      rows: [],
    });
  });

  it('copies a partial coverage and the unlisted proxies, never reading it as complete', () => {
    const m = buildMatrix(
      small([dep('p', 'env-a', '1'), dep('ghost', 'env-a', '4')], ['env-a'], {
        coverage: 'partial',
        unlisted: ['ghost'],
      }),
      ['env-a', 'env-b'],
    );
    expect(m.coverage).toBe('partial');
    expect(m.unlisted).toEqual(['ghost']);
  });

  it('adds a row for a proxy named by a deployment but missing from the list, flagged not listed', () => {
    const m = buildMatrix(
      small([dep('p', 'env-a', '1'), dep('ghost', 'env-a', '4')], ['env-a'], {
        coverage: 'partial',
        unlisted: ['ghost'],
      }),
      ['env-a'],
    );
    expect(row(m, 'ghost')).toMatchObject({ listed: false });
    expect(row(m, 'ghost').cells[0].status).toBe('deployed');
    expect(row(m, 'p').listed).toBe(true);
  });

  it('gives a listed:false row with unknown cells to an unlisted name that has no deployment', () => {
    const m = buildMatrix(
      small([dep('p', 'env-a', '1')], ['env-a'], {
        coverage: 'partial',
        unlisted: ['ghost'],
      }),
      ['env-a', 'env-b'],
    );
    expect(row(m, 'ghost')).toMatchObject({
      kind: 'proxy',
      listed: false,
      revisionSkew: 'unknown',
      cells: [
        {
          environment: 'env-a',
          status: 'unknown',
          reason: 'inventory-incomplete',
        },
        {
          environment: 'env-b',
          status: 'unknown',
          reason: 'environment-not-collected',
        },
      ],
    });
    expect(m.rows.filter(r => r.name === 'ghost')).toHaveLength(1);
  });

  it('turns an absent cell into unknown when the inventory is partial', () => {
    const m = buildMatrix(
      small([dep('p', 'env-a', '1')], ['env-a', 'env-b'], {
        coverage: 'partial',
        unlisted: ['ghost'],
      }),
      ['env-a', 'env-b'],
    );
    expect(row(m, 'p').cells).toEqual([
      {
        environment: 'env-a',
        status: 'deployed',
        revisions: [{ revision: '1' }],
      },
      {
        environment: 'env-b',
        status: 'unknown',
        reason: 'inventory-incomplete',
      },
    ]);
  });

  it('keeps environment-not-collected as the reason when both apply', () => {
    const m = buildMatrix(
      small([], ['env-a'], { coverage: 'partial', unlisted: ['g'] }),
      ['env-b'],
    );
    expect(row(m, 'p').cells[0]).toMatchObject({
      status: 'unknown',
      reason: 'environment-not-collected',
    });
  });

  it('keeps an absent cell absent when the snapshot is complete', () => {
    const m = buildMatrix(small([], ['env-a']), ['env-a']);
    expect(row(m, 'p').cells[0].status).toBe('absent');
  });
});

describe('spaces assignment', () => {
  const s = small([dep('p', 'env-a', '1')], ['env-a'], {
    proxies: [
      { name: 'p', revisions: ['1'] },
      { name: 'q', revisions: ['1'] },
      { name: 'r', revisions: ['1'] },
      { name: 'c', revisions: ['1'] },
    ],
  });

  it('gives no space field without an assignment', () => {
    const m = buildMatrix(s, ['env-a']);
    expect(m.rows.every(r => !('space' in r))).toBe(true);
  });

  // Shape of `SpacesResolution` of the LOT-009 resolver (PR #83, extra fields included): accepted as is.
  const resolution: SpacesResolution = {
    bySpace: [
      {
        id: 'space-1',
        declared: true,
        proxies: [
          { name: 'p', source: 'name' as const },
          { name: 'q', source: 'pattern' as const },
        ],
      },
      {
        id: 'space-2',
        declared: true,
        proxies: [{ name: 'r', source: 'annotation' as const }],
      },
    ],
    unassigned: [],
    conflicts: [
      {
        proxy: 'c',
        spaces: ['space-1', 'space-2'],
        layer: 'name',
        claims: [],
      },
    ],
    warnings: [],
  };

  it('accepts the resolver output as is and marks assigned, unassigned and conflicting proxies', () => {
    const m = buildMatrix(s, ['env-a'], resolution);
    expect(row(m, 'p').space).toEqual({ status: 'assigned', space: 'space-1' });
    expect(row(m, 'r').space).toEqual({ status: 'assigned', space: 'space-2' });
    expect(row(m, 'c').space).toEqual({
      status: 'conflict',
      spaces: ['space-1', 'space-2'],
    });
    const none = buildMatrix(s, ['env-a'], { bySpace: [] });
    expect(row(none, 'p').space).toEqual({ status: 'unassigned' });
  });

  it('takes the real output of resolveSpaces, with no cast', () => {
    const parsed = parseSpaces({
      schemaVersion: '1.0',
      spaces: ['s1', 's2'].map(id => ({
        id,
        title: id,
        owner: 'group:default/team',
        proxies: [{ name: id === 's1' ? 'p' : 'q' }, { name: 'c' }],
      })),
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    const real = resolveSpaces(parsed.data, ['p', 'q', 'r', 'c']);
    const m = buildMatrix(s, ['env-a'], real);
    expect(row(m, 'p').space).toEqual({ status: 'assigned', space: 's1' });
    expect(row(m, 'q').space).toEqual({ status: 'assigned', space: 's2' });
    expect(row(m, 'r').space).toEqual({ status: 'unassigned' });
    expect(row(m, 'c').space).toEqual({
      status: 'conflict',
      spaces: ['s1', 's2'],
    });
  });

  it('does not re-detect conflicts: the resolver is the single place (ADR 0004 section 3)', () => {
    const m = buildMatrix(s, ['env-a'], {
      bySpace: [
        { id: 'a', proxies: [{ name: 'p' }] },
        { id: 'b', proxies: [{ name: 'p' }] },
      ],
    });
    expect(row(m, 'p').space).toEqual({ status: 'assigned', space: 'a' });
  });

  it('does not change the order of the rows or the cells', () => {
    const plain = buildMatrix(s, ['env-a']);
    const withSpaces = buildMatrix(s, ['env-a'], {
      bySpace: [{ id: 'x', proxies: [{ name: 'q' }] }],
    });
    expect(withSpaces.rows.map(r => r.name)).toEqual(
      plain.rows.map(r => r.name),
    );
    expect(withSpaces.rows.map(r => r.cells)).toEqual(
      plain.rows.map(r => r.cells),
    );
  });

  it('does not give a space to a shared flow', () => {
    const m = buildMatrix(snapshot, ENVS, { bySpace: [] });
    expect(
      m.rows.filter(r => r.kind === 'sharedFlow').every(r => !('space' in r)),
    ).toBe(true);
  });
});

describe('performance', () => {
  const synthetic = (proxies: number, envs: string[]): ObservedSnapshot => {
    const deployments: Deployment[] = [];
    for (let i = 0; i < proxies; i++)
      for (const e of envs)
        deployments.push(dep(`proxy-${i}`, e, String(i % 9)));
    return small(deployments, envs, {
      proxies: Array.from({ length: proxies }, (_, i) => ({
        name: `proxy-${i}`,
        revisions: ['1'],
      })),
    });
  };

  /** Wraps every array of the snapshot in a Proxy that counts the reads, so the test is deterministic. */
  function counted(s: ObservedSnapshot): {
    snapshot: ObservedSnapshot;
    reads: () => number;
  } {
    let reads = 0;
    const wrap = <T extends object>(a: T): T =>
      new Proxy(a, {
        get(target, key, receiver) {
          reads++;
          return Reflect.get(target, key, receiver);
        },
      });
    const copy = { ...s } as Record<string, unknown>;
    for (const [k, v] of Object.entries(s))
      if (Array.isArray(v)) copy[k] = wrap(v);
    return {
      snapshot: copy as unknown as ObservedSnapshot,
      reads: () => reads,
    };
  }

  it('builds 6,000 deployments within the time bound', () => {
    const envs = ['e1', 'e2', 'e3'];
    const s = synthetic(2000, envs);
    expect(s.deployments).toHaveLength(6000);
    const t0 = performance.now();
    buildMatrix(s, envs);
    expect(performance.now() - t0).toBeLessThan(2000);
  });

  it('reads the snapshot arrays a number of times linear in their size (6,000 deployments)', () => {
    const envs = ['e1', 'e2', 'e3'];
    const { snapshot: s, reads } = counted(synthetic(2000, envs));
    buildMatrix(s, envs);
    const n = s.deployments.length + s.proxies.length;
    expect(reads()).toBeLessThanOrEqual(10 * n);
  });

  it('keeps the reads per item constant when the size grows', () => {
    const envs = ['e1', 'e2', 'e3', 'e4'];
    const perItem = (proxies: number) => {
      const { snapshot: s, reads } = counted(synthetic(proxies, envs));
      buildMatrix(s, envs);
      return reads() / (s.deployments.length + s.proxies.length);
    };
    expect(perItem(4000)).toBeLessThanOrEqual(perItem(500) * 1.5);
  });
});

describe('buildMatrix, environments that were not checked', () => {
  it('lists the environments known and not observed: of the snapshot, of its deployments and of the columns', () => {
    const matrix = buildMatrix(
      {
        ...empty,
        notCheckedEnvironments: ['env-prod'],
        deployments: [
          { kind: 'proxy', name: 'p', environment: 'env-x', revision: '1' },
        ],
      },
      ['env-column'],
    );
    expect(matrix.notCheckedEnvironments).toEqual([
      'env-column',
      'env-prod',
      'env-x',
    ]);
  });
});
