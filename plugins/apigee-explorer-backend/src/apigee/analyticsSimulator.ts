/**
 * A simulated Analytics API, and it says so (`metaData.notices`, and `simulated: true` on the source made of it). It
 * answers `stats` requests from a model of the traffic, and can give each bad answer the client has to refuse. Its
 * shapes are those of the recorded fixtures: nothing it does says how Apigee behaves (issue of the real-organisation
 * trial, `docs/analytics.md`).
 */
import { createApigeeUsageSource, UsageSource } from './analytics';
import type { ApigeeTransport, ApigeeTransportResponse } from './transport';

export const SIMULATED_NOTICE = 'SIMULATED: these figures are not from Apigee';

export interface SimulatedDay {
  date: string;
  requests: number;
  errors: number;
}
/** Proxy name to its days, per environment. */
export type SimulatedTraffic = Record<string, Record<string, SimulatedDay[]>>;

type Metric = 'sum(message_count)' | 'sum(is_error)';
interface Value {
  timestamp: unknown;
  value: unknown;
}
interface Row {
  name: string;
  individualNames: string[];
  metrics: Array<{ name: Metric; values: Value[] }>;
}

/** The ways the simulated API can answer badly. */
export interface SimulatedFaults {
  /** No more rows than this in one answer, whatever `limit` asks; `offset` counts rows. */
  rowCap?: number;
  /** No more days (rows times days) than this in one answer; the rest of a row is cut off. */
  pointCap?: number;
  /** `offset` counts days instead of rows. */
  offsetCountsDays?: boolean;
  /** Changes the rows of an answer: reorder, drop or spoil them. */
  rows?: (rows: Row[]) => unknown[];
  /** Changes the answer of the total of the environment. */
  total?: (body: Record<string, unknown>) => unknown;
  /** Changes the whole answer. */
  body?: (body: Record<string, unknown>) => unknown;
  /** The add-on is off: the documented "unable to access this API". */
  disabled?: boolean;
}

const json = (status: number, body: unknown): ApigeeTransportResponse => ({
  status,
  body: JSON.stringify(body),
});

/** `MM/DD/YYYY HH:MM` in GMT, to milliseconds. */
function instant(stamp: string): number {
  const [date, time] = stamp.split(' ');
  const [month, day, year] = date.split('/');
  return Date.parse(`${year}-${month}-${day}T${time}:00Z`);
}

/** The values of one metric, one per day, as the recorded answers write them. */
const metric = (days: SimulatedDay[], name: Metric) => ({
  name,
  values: days.map(d => ({
    timestamp: Date.parse(`${d.date}T00:00:00Z`),
    value: `${name === 'sum(message_count)' ? d.requests : d.errors}.0`,
  })),
});
export function simulatedAnalyticsTransport(
  traffic: SimulatedTraffic,
  faults: SimulatedFaults = {},
): ApigeeTransport {
  return async request => {
    const url = new URL(request.url);
    const environment = /environments\/([^/]+)\/stats/.exec(url.pathname)?.[1];
    if (faults.disabled || !environment) {
      return json(403, { error: { status: 'PERMISSION_DENIED' } });
    }
    const [from, to] = url.searchParams.get('timeRange')!.split('~');
    const limit = Number(url.searchParams.get('limit'));
    const offset = Number(url.searchParams.get('offset'));
    const all = Object.entries(traffic[environment] ?? {})
      .map(([proxy, days]) => ({
        proxy,
        days: days.filter(d => {
          const at = Date.parse(`${d.date}T00:00:00Z`);
          return at >= instant(from) && at <= instant(to);
        }),
      }))
      .filter(r => r.days.length);
    // The total of the environment: every row of the model, whatever is cut from the listing.
    if (url.pathname.endsWith('/stats/')) {
      const days = new Map<string, SimulatedDay>();
      for (const d of all.flatMap(r => r.days)) {
        const sum = days.get(d.date) ?? {
          date: d.date,
          requests: 0,
          errors: 0,
        };
        sum.requests += d.requests;
        sum.errors += d.errors;
        days.set(d.date, sum);
      }
      const total = {
        environments: [
          {
            name: environment,
            metrics: [
              metric([...days.values()], 'sum(message_count)'),
              metric([...days.values()], 'sum(is_error)'),
            ],
          },
        ],
        metaData: { notices: [SIMULATED_NOTICE] },
      };
      return json(200, faults.total ? faults.total(total) : total);
    }
    let kept = all;
    if (faults.offsetCountsDays) {
      let skip = offset;
      kept = all.flatMap(r => {
        const days = r.days.slice(skip);
        skip = Math.max(0, skip - r.days.length);
        return days.length ? [{ proxy: r.proxy, days }] : [];
      });
    } else {
      kept = all.slice(offset);
    }
    kept = kept.slice(0, Math.min(limit, faults.rowCap ?? limit));
    if (faults.pointCap !== undefined) {
      let room = faults.pointCap;
      kept = kept.flatMap(r => {
        const days = r.days.slice(0, room);
        room -= days.length;
        return days.length ? [{ proxy: r.proxy, days }] : [];
      });
    }
    const rows: Row[] = kept.map(r => ({
      name: r.proxy,
      individualNames: [r.proxy],
      metrics: [
        metric(r.days, 'sum(message_count)'),
        metric(r.days, 'sum(is_error)'),
      ],
    }));
    const body = {
      environments: [
        {
          name: environment,
          dimensions: faults.rows ? faults.rows(rows) : rows,
        },
      ],
      metaData: { notices: [SIMULATED_NOTICE] },
    };
    return json(200, faults.body ? faults.body(body) : body);
  };
}

/** A usage source that reads the simulated API: for tests and the demo, never a real organisation. */
export function createSimulatedUsageSource(
  traffic: SimulatedTraffic,
  faults: SimulatedFaults = {},
  options: { pageSize?: number } = {},
): UsageSource & { simulated: true } {
  return {
    ...createApigeeUsageSource({
      ...options,
      baseUrl: 'https://simulated.invalid',
      transport: simulatedAnalyticsTransport(traffic, faults),
      tokenProvider: async () => 'simulated',
      backoffBaseMs: 1,
      backoffMaxMs: 2,
    }),
    simulated: true,
  };
}
