/** What the service puts to the engine (#34): each input that protects a proxy reaches it. */
import { readApigeeExplorerConfig } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { CandidateCache, usageReport } from './usage';

const NOW = new Date('2026-11-30T12:00:00.000Z');
const DAY = 86_400_000;
const date = (back: number) =>
  new Date(NOW.getTime() - back * DAY).toISOString().slice(0, 10);
const instant = (back: number) =>
  new Date(NOW.getTime() - back * DAY).toISOString();

const read = readApigeeExplorerConfig({
  usage: { enabled: true },
  annotations: { lifecycleExceptions: true },
  dormancy: {
    rules: [{ id: 'quiet', windowDays: 30, maxRequests: 0, severity: 'low' }],
    exceptions: { batch: { skipRules: 'all' } },
  },
});
if (!read.configured) throw new Error('not configured');
const { config } = read;

const deployment = (name: string) => ({
  kind: 'proxy' as const,
  name,
  environment: 'prod',
  revision: '1',
  deployStartTime: instant(400),
});

async function report(
  over: {
    stale?: boolean;
    staleDays?: number;
    status?: 'ok' | 'partial';
    lastDay?: string;
    lastSeen?: string;
    claim?: string;
    lowest?: 'info' | 'high';
    calls?: number;
    cache?: CandidateCache;
    revision?: string;
    exceptionsRead?: boolean;
    unreadable?: Array<{ proxy: string; cause: string }>;
    now?: Date;
    /** Counts the computations: the list reads every last call, a page only its own. */
    computed?: () => void;
    fail?: boolean;
    /** A rule that names a proxy with few calls, instead of the one of this suite. */
    rule?: 'loud';
  } = {},
) {
  const view: any = {
    revision: over.revision ?? 'r1',
    columns: ['prod'],
    stored: {
      snapshot: {
        notCheckedDeployments: [],
        collectedAt: instant(0),
        coverage: 'complete',
        deployments: over.stale ? [] : [deployment('a')],
      },
      staleEnvironments: over.stale
        ? [
            {
              environment: 'prod',
              collectedAt: instant(over.staleDays ?? 0),
              deployments: [deployment('a')],
            },
          ]
        : [],
      failedEnvironments: [],
    },
    claims: {
      lifecycleExceptions: over.claim
        ? [{ proxy: 'a', exception: over.claim }]
        : [],
    },
    document: { spaces: [] },
  };
  const store: any = {
    runs: async () => [
      {
        environment: 'prod',
        status: over.status ?? 'ok',
        readAt: instant(0),
        lastDay: over.lastDay ?? date(1),
        coveredFrom: date(100),
      },
    ],
    lastSeen: async (_o: string, proxies?: string[]) => {
      if (!proxies) {
        over.computed?.();
        if (over.fail) throw new Error('the database is gone');
      }
      return over.lastSeen
        ? [{ environment: 'prod', proxy: 'a', date: over.lastSeen }]
        : [];
    },
    windows: async (_o: string, _e: string, _a: string, windows: number[]) =>
      new Map(
        over.calls
          ? [
              [
                'a',
                Object.fromEntries(
                  windows.map(w => [w, { requests: over.calls, errors: 0 }]),
                ),
              ],
            ]
          : [],
      ),
  };
  return usageReport({
    config: over.rule
      ? {
          ...config,
          dormancy: {
            ...config.dormancy,
            rules: [
              {
                id: 'loud',
                windowDays: 30,
                maxRequests: 10,
                severity: 'low',
              },
            ],
          },
        }
      : config,
    organization: 'my-org',
    view,
    store,
    names: new Set(['a']),
    exceptionsRead: over.exceptionsRead ?? true,
    unreadable: over.unreadable,
    cache: over.cache,
    lowest: over.lowest,
    offset: 0,
    limit: 10,
    now: over.now ?? NOW,
  });
}
const prod = async (over: Parameters<typeof report>[0] = {}) =>
  (await report(over)).proxies[0].environments[0];

describe('usageReport', () => {
  it('names a silent proxy with the rules of the defaults', async () => {
    expect(await prod()).toMatchObject({
      status: 'quiet',
      through: date(1),
    });
  });

  it('passes the remembered last call to the engine', async () => {
    expect(await prod({ lastSeen: date(3) })).toMatchObject({
      lastCallDate: date(3),
      severity: undefined,
    });
  });

  it('passes the exceptions of the catalog', async () => {
    expect(await prod({ claim: 'batch' })).toMatchObject({
      status: 'exempt',
      exceptionClass: 'batch',
      silencedRule: 'quiet',
    });
  });

  it('reads the deployments of a stale environment', async () => {
    expect((await report({ stale: true })).total).toBe(1);
  });

  it('takes the age of the oldest part of the inventory', async () => {
    expect((await prod({ stale: true, staleDays: 3 })).reason).toBe(
      'inventory-too-old',
    );
  });

  it('counts no covered day of a read in part', async () => {
    expect(await prod({ status: 'partial', calls: 3 })).toMatchObject({
      status: 'unknown',
      dataCoverageDays: 0,
      windows: {},
    });
  });

  it('takes the age of the data, not of the reading', async () => {
    expect((await prod({ lastDay: date(3) })).reason).toBe('usage-run-stale');
  });

  it('lists only the candidates of the severity asked, and above', async () => {
    expect((await report({ lowest: 'info' })).total).toBe(1);
    expect((await report({ lowest: 'high' })).total).toBe(0);
  });
});

describe('the kept list of candidates', () => {
  const run = async (
    changes: Array<Parameters<typeof report>[0]>,
  ): Promise<{ computed: number; totals: number[] }> => {
    const cache = new CandidateCache();
    const computed = jest.fn();
    const totals = [];
    for (const change of changes) {
      totals.push(
        (
          await report({
            lowest: 'info',
            cache,
            computed,
            ...change,
          })
        ).total,
      );
    }
    return { computed: computed.mock.calls.length, totals };
  };

  it('is computed once while nothing changes', async () => {
    expect(await run([{}, {}, {}])).toEqual({
      computed: 1,
      totals: [1, 1, 1],
    });
  });

  it.each([
    ['the inventory changed', { revision: 'r2' }, 1],
    ['the exceptions were not read', { exceptionsRead: false }, 0],
    [
      'an exception cannot be applied',
      { unreadable: [{ proxy: 'a', cause: 'x' }] },
      0,
    ],
    ['the reading is in part', { status: 'partial' as const }, 0],
    ['an exception applies', { claim: 'batch' }, 0],
  ])('is computed again when %s', async (_n, change, total) => {
    expect(await run([{}, change])).toEqual({
      computed: 2,
      totals: [1, total],
    });
  });

  it('is computed again when the day turns', async () => {
    const got = await run([
      {},
      { now: new Date('2026-11-30T23:59:59.000Z') },
      { now: new Date('2026-12-01T00:00:00.000Z') },
    ]);
    expect(got.computed).toBe(2);
  });

  it('is not kept when it failed', async () => {
    const cache = new CandidateCache();
    await expect(report({ lowest: 'info', cache, fail: true })).rejects.toThrow(
      /gone/,
    );
    expect((await report({ lowest: 'info', cache })).total).toBe(1);
  });

  it('calls a proxy with calls inside the rule named, not unused', async () => {
    const got = await report({ calls: 3, rule: 'loud' });
    expect(got.proxies[0]).toMatchObject({
      unusedIn: [],
      usedIn: ['prod'],
      candidate: false,
    });
    expect(got.proxies[0].environments[0].status).toBe('loud');
  });
});
