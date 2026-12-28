/**
 * What the page says of a verdict. A proxy somebody may delete: "unused" is never said without the day it holds
 * through, the days it was read over and the environment, and it is an invitation to check.
 */
import type { UsageResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { minute } from '../format';

export type UsageProxy = UsageResponse['proxies'][number];
export type Verdict = UsageProxy['environments'][number];

const UNKNOWN: Record<string, string> = {
  'not-read': 'the traffic of this environment was not read yet',
  'analytics-unavailable': 'Apigee Analytics could not be read',
  'partial-read': 'the traffic was not read whole',
  'usage-run-stale': 'what was read is too old',
  'read-date-invalid': 'the date of the reading cannot be trusted',
  'call-date-invalid': 'a date of a call cannot be trusted',
  'exception-date-invalid': 'an exception has a date that cannot be read',
  coverage: 'fewer days were read than the rule asks for',
  'too-recent': 'deployed too recently to tell',
  'deploy-date-unknown': 'Apigee gives no deployment date',
  contradiction: 'two sources disagree about the calls',
  'environment-not-read': 'the inventory does not read this environment',
  'inventory-partial': 'the inventory may miss deployments',
  'inventory-too-old': 'the inventory is too old',
  'exceptions-not-read': 'an exception that names it cannot be applied',
  'exception-class-undefined': 'an exception names a class nobody defined',
  'inventory-of-earlier-version': 'the inventory is from an earlier version',
};

const why = (reason: string | undefined) =>
  UNKNOWN[reason?.split(':')[0] ?? ''] ?? reason ?? 'no reason was given';

const count = (n: number) => n.toLocaleString('en-US');
const calls = (n: number) => `${count(n)} ${n === 1 ? 'call' : 'calls'}`;

/** A rule of the configuration names this proxy here. */
export const isNamed = (verdict: Verdict) => verdict.severity !== undefined;

/** The sentence of one environment. */
export function say(verdict: Verdict, rules: UsageResponse['rules']): string {
  const { status, through, lastCallDate } = verdict;
  if (status === 'unknown') return `Cannot tell: ${why(verdict.reason)}.`;
  if (status === 'exempt') {
    return `Exempt (${verdict.exceptionClass}): the exception silences the rule "${verdict.silencedRule}".`;
  }
  const last = lastCallDate
    ? `Last call known: ${lastCallDate}.`
    : 'No call known.';
  const rule = rules.find(r => r.id === status);
  if (!rule) {
    const month = verdict.windows['30'];
    const recent = month
      ? ` ${calls(month.requests)} in the last 30 days read.`
      : '';
    return `${
      lastCallDate ? 'In use, or named by no rule.' : 'Named by no rule.'
    } ${last}${recent}`;
  }
  const window = verdict.windows[String(rule.windowDays)];
  if (window && window.requests === 0) {
    return `Possibly unused (rule "${rule.id}"): no calls through ${through}, over the ${rule.windowDays} days read back from it. Check before you decide anything. ${last}`;
  }
  const seen = window
    ? `${calls(window.requests)}, ${count(window.errors)} in error, in the ${
        rule.windowDays
      } days read through ${through}. `
    : '';
  return `Named by the rule "${rule.id}": ${seen}${last}`;
}

/** What the verdict stands on; empty when nothing was read. */
export function standsOn(verdict: Verdict): string {
  return verdict.from && verdict.to && verdict.readAt
    ? `Read ${minute(verdict.readAt)}; days covered ${verdict.from} to ${
        verdict.to
      } (${verdict.dataCoverageDays}).`
    : '';
}

const percent = (errors: number, requests: number) =>
  requests ? ` (${Math.round((errors / requests) * 1000) / 10} %)` : '';

/** Calls, errors and error rate of each window; "not read" for a window longer than the days read. */
export function figures(verdict: Verdict, windows: number[]): string {
  if (!verdict.from) return '';
  return windows
    .filter(
      days =>
        verdict.windows[String(days)] !== undefined ||
        days > verdict.dataCoverageDays,
    )
    .map(days => {
      const of = verdict.windows[String(days)];
      return of
        ? `${days} days: ${calls(of.requests)}, ${count(
            of.errors,
          )} in error${percent(of.errors, of.requests)}`
        : `${days} days: not read (${verdict.dataCoverageDays} of ${days} days read)`;
    })
    .join('; ');
}

/** The few words of a cell of the matrix. About this environment only, and "unused" with its day. */
export function badge(
  proxy: UsageProxy,
  verdict: Verdict,
  rules: UsageResponse['rules'],
): string {
  if (verdict.status === 'unknown') return 'Traffic: cannot tell';
  if (verdict.status === 'exempt') return 'Traffic: exempt';
  if (proxy.unusedIn.includes(verdict.environment)) {
    return `Possibly unused here: no calls through ${verdict.through}`;
  }
  if (rules.some(r => r.id === verdict.status)) {
    return `Named by "${verdict.status}"`;
  }
  return verdict.lastCallDate
    ? `Called, last on ${verdict.lastCallDate}`
    : 'Traffic: named by no rule';
}

export const SEVERITIES = ['info', 'low', 'medium', 'high'] as const;
export type Severity = (typeof SEVERITIES)[number];

const lastCall = (proxy: UsageProxy) =>
  proxy.environments
    .map(e => e.lastCallDate ?? '')
    .reduce((a, b) => (a > b ? a : b), '');

/**
 * The proxies a rule of at least `lowest` names somewhere, with every environment they are in known; those silent the
 * longest first. Only those marked `candidate` are unused everywhere.
 */
export function namedOf(proxies: UsageProxy[], lowest: Severity): UsageProxy[] {
  const rank = SEVERITIES.indexOf(lowest);
  return proxies
    .filter(
      p =>
        p.environments.every(e => e.status !== 'unknown') &&
        p.environments.some(
          e => e.severity && SEVERITIES.indexOf(e.severity) >= rank,
        ),
    )
    .sort(
      (a, b) =>
        lastCall(a).localeCompare(lastCall(b)) || a.name.localeCompare(b.name),
    );
}

/** Where the proxy is unused and where it is used: never one without the other. */
export function summary(proxy: UsageProxy): string | undefined {
  if (!proxy.unusedIn.length) return undefined;
  const unused = `unused in ${proxy.unusedIn.join(', ')}`;
  if (proxy.candidate) {
    return `Candidate: ${unused}, everywhere it is deployed. Check before you decide anything.`;
  }
  const used = proxy.usedIn.length
    ? `used in ${proxy.usedIn.join(', ')}`
    : 'not shown unused elsewhere';
  return `Not a candidate: ${unused}, ${used}. Removing the proxy removes it everywhere.`;
}

/** A cell that a spreadsheet would take for a formula is kept as text. */
const cell = (value: unknown) => {
  const text = value === undefined || value === null ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
};

export function csv(
  proxies: UsageProxy[],
  windows: number[],
  inventoryReadAt?: string,
): string {
  const head = [
    'proxy',
    'candidate',
    'unused in',
    'used in',
    'environment',
    'status',
    'reason',
    'severity',
    'exception class',
    'read through',
    'covered from',
    'read at',
    'last call known',
    'inventory read at',
    ...windows.flatMap(w => [`calls ${w}d`, `errors ${w}d`]),
  ];
  const rows = proxies.flatMap(proxy =>
    proxy.environments.map(v => [
      proxy.name,
      proxy.candidate ? 'yes' : 'no',
      proxy.unusedIn.join(' '),
      proxy.usedIn.join(' '),
      v.environment,
      v.status,
      v.reason,
      v.severity,
      v.exceptionClass,
      v.through,
      v.from,
      v.readAt,
      v.lastCallDate,
      inventoryReadAt,
      ...windows.flatMap(w => [
        v.windows[String(w)]?.requests,
        v.windows[String(w)]?.errors,
      ]),
    ]),
  );
  return [head, ...rows].map(r => r.map(cell).join(',')).join('\r\n');
}
