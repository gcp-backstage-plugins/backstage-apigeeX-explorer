/**
 * The demo (LOT-012, #21): `apigeeExplorer.demo: true` shows an invented organisation, read from the recorded-style
 * fixtures of the repository, with its dates moved to today. No Google account, no call to Google: every client the
 * plugin uses is given a transport that reads files or a model, and a token that opens nothing.
 */
import { resolvePackagePath } from '@backstage/backend-plugin-api';
import { ApigeeExplorerConfig } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  ApigeeTransport,
  createApigeeInventoryClient,
  createApigeeUsageSource,
} from '../apigee';
import {
  simulatedAnalyticsTransport,
  SimulatedTraffic,
} from '../apigee/analyticsSimulator';

/** The invented organisation: the fixtures call it `my-org`, which somebody could own. */
export const DEMO_ORGANIZATION = 'demo-invented-org';
const FIXTURE_ORGANIZATION = 'my-org';
const DAY_MS = 86_400_000;
/** Analytics of this environment is refused, to show what "cannot tell" looks like. */
const REFUSED = 'env-test';
/**
 * Unused in production, used in development, and not deployed where the traffic is refused: nothing of it "cannot be
 * told", so the page says it is partly unused.
 */
const PARTLY = 'tracking-api';
const TIMES = new Set(['deployStartTime', 'createdAt', 'lastModifiedAt']);

const SPACES = [
  {
    id: 'demo-orders',
    title: 'Orders (invented)',
    proxies: [
      { name: 'orders-api' },
      { name: 'legacy-orders-api' },
      { name: 'payments-api' },
      { name: 'inventory-api' },
      { name: 'shipping-api' },
      { name: 'tracking-api' },
      { name: 'new-api' },
    ],
  },
  {
    id: 'demo-reports',
    title: 'Reports and partners (invented)',
    proxies: [
      { name: 'quarterly-reports-api', lifecycleException: 'batch' },
      { name: 'retired-reports-api' },
      { name: 'ratings-api', lifecycleException: 'longview' },
      { name: 'taxes-api', lifecycleException: 'quiet' },
      { name: 'partner-sync-api' },
      { name: 'flaky-api' },
    ],
  },
];

/** A reason the demo is not served: `message` for the pages (no path), `detail` for the log. */
export class DemoRefused extends Error {
  constructor(message: string, readonly detail: string = '') {
    super(message);
  }
}

const NOT_HERE =
  'The demo data is not in this installation: run the demo from a clone of the repository (README, "Try it"), or remove apigeeExplorer.demo.';
const OTHER_DATA =
  'The database holds data that is not the demo, so the demo leaves it alone: point the plugin at an empty database (as yarn dev does), or remove apigeeExplorer.demo.';
const NOT_CHECKED =
  'The database could not be checked for data that is not the demo, so the demo does not start: restart once it answers, or remove apigeeExplorer.demo.';

/** Where the fixtures are: a `demo-data` folder of the package, or those of the repository it was cloned from. */
export function demoDataPath(
  from: string = resolvePackagePath(
    '@gcp-backstage/backstage-plugin-apigee-explorer-backend',
  ),
): string {
  const candidates = [
    // the folder of this package, and names written here
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    path.resolve(from, 'demo-data'),
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    path.resolve(from, '../../fixtures/apigee'),
  ];
  const found = candidates.find(c =>
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    fs.existsSync(path.join(c, 'dataset.json')),
  );
  if (!found) {
    throw new DemoRefused(
      NOT_HERE,
      `no dataset.json in ${candidates.join(' or ')}`,
    );
  }
  return found;
}

/** Every time of a recorded answer, moved by the same whole number of days. */
export function shifted(value: unknown, offsetMs: number): unknown {
  if (Array.isArray(value)) return value.map(v => shifted(v, offsetMs));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => {
      if (TIMES.has(key) && (typeof v === 'string' || typeof v === 'number')) {
        const at = Number(v) + offsetMs;
        return [key, typeof v === 'string' ? String(at) : at];
      }
      return [key, shifted(v, offsetMs)];
    }),
  );
}

const requestKey = (pathname: string, query: Array<[string, string]>) =>
  `${pathname}?${query
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join('&')}`;

/** Every table that says which organisation a row belongs to. */
export const TABLES = [
  'apigee_snapshots',
  'apigee_revision_metadata',
  'apigee_collector_runs',
  'apigee_drift_reports',
  'apigee_usage_days',
  'apigee_usage_environments',
  'apigee_usage_seen',
];

/** Refuses, before anything is written or migrated, a database that holds another organisation than the demo's. */
export async function refuseOtherData(database: {
  getClient(): Promise<any>;
}): Promise<void> {
  let foreign: string | undefined;
  try {
    const knex = await database.getClient();
    for (const table of TABLES) {
      if (!(await knex.schema.hasTable(table))) continue;
      const row = await knex(table)
        .whereNot('organization', DEMO_ORGANIZATION)
        .first('organization');
      if (row) {
        foreign = table;
        break;
      }
    }
  } catch (error) {
    throw new DemoRefused(NOT_CHECKED, (error as Error)?.name);
  }
  if (foreign) throw new DemoRefused(OTHER_DATA, `table ${foreign}`);
}

export interface Demo {
  config: ApigeeExplorerConfig;
  /** What stands for the Apigee management API: recorded answers, named after the invented organisation. */
  transport: ApigeeTransport;
  apigeeClient: typeof createApigeeInventoryClient;
  usageSource: typeof createApigeeUsageSource;
  /** Removes the files written for the demo. */
  remove(): void;
}

export function prepareDemo(
  adopter: ApigeeExplorerConfig,
  options: { now?: Date; data?: string } = {},
): Demo {
  const data = options.data ?? demoDataPath();
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
  if (!fs.existsSync(path.join(data, 'dataset.json'))) {
    throw new DemoRefused(NOT_HERE, `no dataset.json in ${data}`);
  }
  const now = options.now ?? new Date();
  const read = (file: string) =>
    JSON.parse(
      // test and demo data of this package or of the repository: the names come from its own index
      // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
      fs.readFileSync(path.join(data, file), 'utf8'),
    );
  const dataset = read('dataset.json');
  const dayOf = (at: number) => Math.floor(at / DAY_MS);
  const offsetDays = dayOf(now.getTime()) - dayOf(Date.parse(dataset.now));
  const offsetMs = offsetDays * DAY_MS;
  const moved = (date: string) =>
    new Date(Date.parse(date) + offsetMs).toISOString().slice(0, 10);

  const files = new Map<string, string>(
    dataset.files
      .filter((f: any) => !f.variant && f.kind !== 'stats.get')
      .map((f: any) => [
        requestKey(f.request.path, Object.entries(f.request.query ?? {})),
        f.path,
      ]),
  );
  const inventory: ApigeeTransport = async request => {
    const url = new URL(request.url);
    const file = files.get(
      requestKey(
        url.pathname.replace(DEMO_ORGANIZATION, FIXTURE_ORGANIZATION),
        [...url.searchParams.entries()],
      ),
    );
    if (!file) {
      return {
        status: 404,
        body: '{"error":{"code":404,"status":"NOT_FOUND"}}',
      };
    }
    const answer = read(file);
    if (answer.deployments) {
      answer.deployments = answer.deployments.filter(
        (d: any) => d.environment !== REFUSED || d.apiProxy !== PARTLY,
      );
    }
    const body = JSON.stringify(shifted(answer, offsetMs));
    return {
      status: 200,
      body: body.split(FIXTURE_ORGANIZATION).join(DEMO_ORGANIZATION),
    };
  };

  const traffic: SimulatedTraffic = {};
  for (const s of read('expected/usage-series.json').series) {
    traffic[s.environment] ??= {};
    traffic[s.environment][s.proxy] = s.days.map((d: any) => ({
      ...d,
      date: moved(d.date),
    }));
  }
  // One proxy unused in one environment and used in another: its production calls stopped some weeks ago.
  const stopped = moved(
    new Date(Date.parse(dataset.now) - 40 * DAY_MS).toISOString(),
  );
  traffic['env-prod'][PARTLY] = traffic['env-prod'][PARTLY].filter(
    d => d.date < stopped,
  );
  const answered = simulatedAnalyticsTransport(traffic);
  const refused = simulatedAnalyticsTransport(traffic, { disabled: true });
  const analytics: ApigeeTransport = request =>
    request.url.includes(`/environments/${REFUSED}/`)
      ? refused(request)
      : answered(request);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'apigee-demo-'));
  const write = (name: string, document: unknown) =>
    fs.writeFileSync(
      // a directory this process just made, and a name written here
      // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
      path.join(directory, name),
      JSON.stringify(document),
    );
  write('spaces.json', {
    schemaVersion: '1.1',
    spaces: SPACES.map(s => ({ ...s, owner: 'group:default/demo-team' })),
  });
  const declared = JSON.parse(
    JSON.stringify(read('expected/declared.json'))
      .split(FIXTURE_ORGANIZATION)
      .join(DEMO_ORGANIZATION),
  );
  for (const environment of declared.environments ?? []) {
    if (environment.name === REFUSED) {
      environment.proxies = environment.proxies.filter(
        (p: any) => p.name !== PARTLY,
      );
    }
  }
  write('desired-state.json', {
    ...declared,
    organization: DEMO_ORGANIZATION,
    generatedAt: new Date(now.getTime() - 3_600_000).toISOString(),
  });

  const illustration = dataset.illustrativeConfig;
  return {
    config: {
      ...adopter,
      organizations: [
        {
          name: DEMO_ORGANIZATION,
          environments: dataset.environments,
        },
      ],
      // Nothing of the adopter's sources is read: no URL is fetched.
      sources: {
        baseDir: directory,
        spaces: { path: 'spaces.json' },
        desiredState: { path: 'desired-state.json' },
      },
      usage: { ...adopter.usage, enabled: true },
      dormancy: {
        ...adopter.dormancy,
        ...(illustration.dormancy as Pick<
          ApigeeExplorerConfig['dormancy'],
          'rules' | 'exceptions'
        >),
      },
      drift: { ...adopter.drift, exclusions: illustration.driftExclusions },
      annotations: { ...adopter.annotations, lifecycleExceptions: false },
    },
    transport: inventory,
    apigeeClient: clientOptions =>
      createApigeeInventoryClient({
        ...clientOptions,
        transport: inventory,
        tokenProvider: async () => 'demo',
      }),
    usageSource: sourceOptions =>
      createApigeeUsageSource({
        ...sourceOptions,
        transport: analytics,
        tokenProvider: async () => 'demo',
      }),
    remove: () => fs.rmSync(directory, { recursive: true, force: true }),
  };
}
