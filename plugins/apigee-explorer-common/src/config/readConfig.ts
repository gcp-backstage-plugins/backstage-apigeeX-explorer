import { checkApigeeBaseUrl } from './baseUrl';
import {
  APIGEE_EXPLORER_CONFIG_DEFAULTS as D,
  MAX_WINDOW_DAYS,
} from './defaults';
import {
  ApigeeExplorerConfig,
  ApigeeExplorerConfigResult,
  ConfigIssue,
  ConfigSection,
  DormancyException,
  DormancyRule,
  DriftExclusion,
  OrganizationConfig,
  RefreshCaller,
  RefreshScope,
  ScheduleConfig,
  SourceConfig,
} from './types';

const ROOT = 'apigeeExplorer';
const SECTIONS: ConfigSection[] = [
  'demo',
  'apigee',
  'organizations',
  'sources',
  'allowedFetchHosts',
  'schedules',
  'drift',
  'refresh',
  'usage',
  'dormancy',
  'links',
  'annotations',
  'catalogProvider',
];
const REFRESH_SCOPES: RefreshScope[] = [
  'inventory',
  'spaces',
  'desired-state',
  'usage',
];
const SEVERITIES = ['info', 'low', 'medium', 'high'] as const;
const LINK_PLACEHOLDERS = [
  '{organization}',
  '{environment}',
  '{proxy}',
  '{revision}',
];
// Backstage evaluates a `${VAR}` that is not set to `undefined`, so the key looks missing
// (https://backstage.io/docs/conf/writing).
const MISSING_HINT =
  'required but missing; if it is set from an environment variable (${VAR}), check that the variable is set';
// No credential key exists: the backend authenticates with Application Default Credentials (ADR 0003 §2).
const CREDENTIAL_KEY =
  /token|secret|passw(or)?d|credential|private[-_]?key|api[-_]?key|(^|[-_])key$|[a-z0-9]Key$/i;

// A list or source emptied by an unset `${VAR}` fails a "at least one" or "exactly one" rule: say where to look.
const EMPTY_HINT =
  ' (if a value comes from an environment variable (${VAR}), check that the variable is set)';

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== '';
}

/** Names the kind of a value, never the value: a secret set in a field of the wrong type must not reach a log. */
function describe(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'a list';
  if (typeof v === 'object') return 'an object';
  if (typeof v === 'undefined') return 'nothing';
  return `a ${typeof v}`;
}

/** Stores an own data property, so a key such as `__proto__` is kept as an entry and never reaches the setter. */
function setOwn<T>(map: Record<string, T>, key: string, value: T) {
  Object.defineProperty(map, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

class Reader {
  readonly issues: ConfigIssue[] = [];
  section: ConfigSection = 'root';

  add(path: string, message: string) {
    this.issues.push({ section: this.section, path, message });
  }

  /** Runs one section; an issue inside it voids the section, which then holds `fallback`. */
  run<T>(section: ConfigSection, fallback: T, fn: () => T): T {
    this.section = section;
    const before = this.issues.length;
    const value = fn();
    this.section = 'root';
    return this.issues.length > before ? fallback : value;
  }

  object(v: unknown, path: string): Obj | undefined {
    if (isObj(v)) return v;
    this.add(path, `must be an object (got ${describe(v)})`);
    return undefined;
  }

  array(v: unknown, path: string): unknown[] | undefined {
    if (Array.isArray(v)) return v;
    this.add(path, `must be a list (got ${describe(v)})`);
    return undefined;
  }

  /** Reports every key of `o` that is not in `allowed`, a credential-looking one with its own message. */
  keys(o: Obj, allowed: readonly string[], path: string) {
    for (const key of Object.keys(o)) {
      if (allowed.includes(key)) continue;
      this.add(
        `${path}.${key}`,
        CREDENTIAL_KEY.test(key)
          ? 'unknown key: the plugin reads no credential from configuration (it uses the runtime identity, ADR 0003 §2)'
          : `unknown key; allowed: ${allowed.join(', ')}`,
      );
    }
  }

  int(v: unknown, path: string, min: number, max?: number): number | undefined {
    if (typeof v === 'number' && Number.isInteger(v) && v >= min) {
      if (max === undefined || v <= max) return v;
    }
    this.add(
      path,
      max === undefined
        ? `must be a positive integer (got ${describe(v)})`
        : `must be an integer from ${min} to ${max} (got ${describe(v)})`,
    );
    return undefined;
  }

  string(v: unknown, path: string): string | undefined {
    if (isNonEmptyString(v)) return v;
    this.add(path, `must be a non-empty string (got ${describe(v)})`);
    return undefined;
  }

  stringList(v: unknown, path: string): string[] {
    const list = this.array(v, path);
    const out: string[] = [];
    list?.forEach((item, i) => {
      const s = this.string(item, `${path}[${i}]`);
      if (s !== undefined) out.push(s);
    });
    return out;
  }

  oneOf<T extends string>(
    v: unknown,
    allowed: readonly T[],
    path: string,
  ): T | undefined {
    if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) {
      return v as T;
    }
    this.add(
      path,
      `must be one of: ${allowed.join(', ')} (got ${describe(v)})`,
    );
    return undefined;
  }
}

/** An address the backend will call: `https` only. */
function readHttps(r: Reader, v: unknown, path: string): string | undefined {
  const text = r.string(v, path);
  if (text === undefined) return undefined;
  try {
    if (new URL(text).protocol === 'https:') return text;
  } catch {
    // Said below.
  }
  r.add(path, 'must be an https URL');
  return undefined;
}

/** A numeric id, written as a string or a number. */
function readId(r: Reader, v: unknown, path: string): string | undefined {
  const text = typeof v === 'number' ? String(v) : v;
  if (typeof text === 'string' && /^[0-9]{1,20}$/.test(text)) return text;
  r.add(path, `must be the numeric id (got ${describe(v)})`);
  return undefined;
}

function readCallers(r: Reader, raw: unknown, path: string): RefreshCaller[] {
  const out: RefreshCaller[] = [];
  r.array(raw, path)?.forEach((item, i) => {
    const p = `${path}[${i}]`;
    const o = r.object(item, p);
    if (!o) return;
    const provider = r.oneOf(
      o.provider,
      ['gitlab', 'github'] as const,
      `${p}.provider`,
    );
    if (!provider) return;
    const own =
      provider === 'gitlab' ? ['projectId'] : ['repositoryId', 'workflows'];
    r.keys(
      o,
      [
        'provider',
        'issuer',
        'audience',
        'jwksUrl',
        'branch',
        'environment',
        'events',
        ...own,
      ],
      p,
    );
    const issuer = readHttps(r, o.issuer, `${p}.issuer`);
    const audience = r.string(o.audience, `${p}.audience`);
    const branch = r.string(o.branch, `${p}.branch`);
    const workflows =
      provider === 'github' ? r.stringList(o.workflows, `${p}.workflows`) : [];
    if (
      provider === 'github' &&
      Array.isArray(o.workflows) &&
      !workflows.length
    ) {
      r.add(`${p}.workflows`, 'must name at least one workflow');
    }
    const events =
      o.events === undefined
        ? [
            'push',
            'schedule',
            provider === 'gitlab' ? 'web' : 'workflow_dispatch',
          ]
        : r.stringList(o.events, `${p}.events`);
    const caller: RefreshCaller = {
      provider,
      issuer: issuer!,
      audience: audience!,
      branch: branch!,
      workflows,
      events,
      ...(o.jwksUrl === undefined
        ? {}
        : { jwksUrl: readHttps(r, o.jwksUrl, `${p}.jwksUrl`) }),
      ...(o.environment === undefined
        ? {}
        : { environment: r.string(o.environment, `${p}.environment`) }),
      ...(provider === 'gitlab'
        ? { projectId: readId(r, o.projectId, `${p}.projectId`) }
        : {
            repositoryId: readId(r, o.repositoryId, `${p}.repositoryId`),
          }),
    };
    out.push(caller);
  });
  return out;
}

function readOrganizations(
  r: Reader,
  raw: unknown,
  demo: boolean,
): OrganizationConfig[] {
  const path = `${ROOT}.organizations`;
  if (raw === undefined) {
    // Demo mode is the zero-configuration path on synthetic data (ADR 0007, Consequences).
    if (!demo) r.add(path, MISSING_HINT);
    return [];
  }
  const list = r.array(raw, path);
  if (!list) return [];
  if (list.length === 0) {
    r.add(path, `must hold at least one organisation${EMPTY_HINT}`);
    return [];
  }
  const names = new Set<string>();
  const out: OrganizationConfig[] = [];
  list.forEach((item, i) => {
    const p = `${path}[${i}]`;
    const o = r.object(item, p);
    if (!o) return;
    r.keys(o, ['name', 'environments', 'desiredState'], p);
    let name: string | undefined;
    if (o.name === undefined) r.add(`${p}.name`, MISSING_HINT);
    else name = r.string(o.name, `${p}.name`);
    if (name !== undefined) {
      if (names.has(name)) r.add(`${p}.name`, 'duplicate organisation name');
      names.add(name);
    }
    let environments: string[] | 'all' = [];
    if (o.environments === undefined) r.add(`${p}.environments`, MISSING_HINT);
    else if (typeof o.environments === 'string') {
      // Explicit opt-in to every environment of the organisation (ADR 0007 §5); never implied.
      if (o.environments === 'all') environments = 'all';
      else {
        r.add(
          `${p}.environments`,
          `must be a list of environment names, or "all" (got ${describe(
            o.environments,
          )})`,
        );
      }
    } else {
      const envList: string[] = [];
      environments = envList;
      const envs = r.array(o.environments, `${p}.environments`);
      if (envs && envs.length === 0) {
        r.add(
          `${p}.environments`,
          `must hold at least one environment name (the matrix columns, in this order)${EMPTY_HINT}`,
        );
      }
      const seen = new Set<string>();
      envs?.forEach((e, j) => {
        const env = r.string(e, `${p}.environments[${j}]`);
        if (env === undefined) return;
        if (seen.has(env)) {
          r.add(`${p}.environments[${j}]`, 'duplicate environment name');
        }
        seen.add(env);
        envList.push(env);
      });
    }
    if (name !== undefined) out.push({ name, environments });
  });
  return out;
}

function readSource(r: Reader, raw: unknown, path: string) {
  const o = r.object(raw, path);
  if (!o) return undefined;
  r.keys(o, ['url', 'path'], path);
  const hasUrl = o.url !== undefined;
  const hasPath = o.path !== undefined;
  if (hasUrl === hasPath) {
    r.add(path, `must set exactly one of url or path${EMPTY_HINT}`);
    return undefined;
  }
  const value = r.string(
    hasUrl ? o.url : o.path,
    `${path}.${hasUrl ? 'url' : 'path'}`,
  );
  if (value === undefined) return undefined;
  return (hasUrl ? { url: value } : { path: value }) as SourceConfig;
}

function readSchedule(
  r: Reader,
  raw: unknown,
  path: string,
  base: ScheduleConfig,
) {
  const out = { ...base };
  const o = r.object(raw, path);
  if (!o) return out;
  r.keys(o, ['frequencyMinutes', 'timeoutMinutes'], path);
  for (const k of ['frequencyMinutes', 'timeoutMinutes'] as const) {
    if (o[k] !== undefined) out[k] = r.int(o[k], `${path}.${k}`, 1) ?? base[k];
  }
  return out;
}

function isMatchAll(v: string | undefined) {
  return v !== undefined && /^\*+$/.test(v.trim());
}

function readExclusions(
  r: Reader,
  raw: unknown,
  path: string,
): DriftExclusion[] {
  const out: DriftExclusion[] = [];
  r.array(raw, path)?.forEach((item, i) => {
    const p = `${path}[${i}]`;
    const o = r.object(item, p);
    if (!o) return;
    r.keys(
      o,
      [
        'resourceType',
        'environment',
        'name',
        'pattern',
        'reason',
        'acknowledgeAll',
      ],
      p,
    );
    const ex: Partial<DriftExclusion> = {};
    ex.resourceType =
      o.resourceType === undefined
        ? (r.add(`${p}.resourceType`, MISSING_HINT), undefined)
        : r.string(o.resourceType, `${p}.resourceType`);
    ex.reason =
      o.reason === undefined
        ? (r.add(
            `${p}.reason`,
            `${MISSING_HINT}; every exclusion states why (ADR 0004 §5)`,
          ),
          undefined)
        : r.string(o.reason, `${p}.reason`);
    if (o.environment !== undefined)
      ex.environment = r.string(o.environment, `${p}.environment`);
    if (o.acknowledgeAll !== undefined) {
      if (typeof o.acknowledgeAll === 'boolean')
        ex.acknowledgeAll = o.acknowledgeAll;
      else
        r.add(
          `${p}.acknowledgeAll`,
          `must be a boolean (got ${describe(o.acknowledgeAll)})`,
        );
    }
    if ((o.name === undefined) === (o.pattern === undefined)) {
      r.add(p, `must set exactly one of name or pattern${EMPTY_HINT}`);
    } else {
      const key = o.name !== undefined ? 'name' : 'pattern';
      const value = r.string(o[key], `${p}.${key}`);
      ex[key] = value;
      if (isMatchAll(value) && ex.acknowledgeAll !== true) {
        r.add(
          `${p}.${key}`,
          'matches everything: set acknowledgeAll: true to exclude every resource explicitly',
        );
      }
    }
    out.push(ex as DriftExclusion);
  });
  return out;
}

function readRules(
  r: Reader,
  raw: unknown,
  path: string,
  environments: Set<string>,
): DormancyRule[] {
  const out: DormancyRule[] = [];
  const ids = new Set<string>();
  r.array(raw, path)?.forEach((item, i) => {
    const p = `${path}[${i}]`;
    const o = r.object(item, p);
    if (!o) return;
    r.keys(
      o,
      [
        'id',
        'windowDays',
        'maxRequests',
        'minRequests',
        'minErrorRate',
        'minDeployedDays',
        'severity',
        'environments',
      ],
      p,
    );
    const rule: Partial<DormancyRule> = {};
    if (o.id === undefined) r.add(`${p}.id`, MISSING_HINT);
    else {
      rule.id = r.string(o.id, `${p}.id`);
      if (rule.id !== undefined) {
        if (ids.has(rule.id)) r.add(`${p}.id`, 'duplicate rule id');
        ids.add(rule.id);
      }
    }
    if (o.windowDays === undefined) r.add(`${p}.windowDays`, MISSING_HINT);
    else
      rule.windowDays = r.int(
        o.windowDays,
        `${p}.windowDays`,
        1,
        MAX_WINDOW_DAYS,
      );
    if (o.severity === undefined) r.add(`${p}.severity`, MISSING_HINT);
    else rule.severity = r.oneOf(o.severity, SEVERITIES, `${p}.severity`);
    for (const k of [
      'maxRequests',
      'minRequests',
      'minDeployedDays',
    ] as const) {
      if (o[k] !== undefined) rule[k] = r.int(o[k], `${p}.${k}`, 0);
    }
    if (o.minErrorRate !== undefined) {
      const v = o.minErrorRate;
      if (typeof v === 'number' && v >= 0 && v <= 1) rule.minErrorRate = v;
      else
        r.add(
          `${p}.minErrorRate`,
          `must be a number from 0 to 1 (got ${describe(v)})`,
        );
    }
    if (
      o.maxRequests === undefined &&
      o.minRequests === undefined &&
      o.minErrorRate === undefined
    ) {
      r.add(
        p,
        'needs at least one condition (maxRequests, minRequests or minErrorRate), otherwise it matches everything',
      );
    }
    if (o.environments !== undefined) {
      const envs: string[] = [];
      r.array(o.environments, `${p}.environments`)?.forEach((e, j) => {
        const ep = `${p}.environments[${j}]`;
        const env = r.string(e, ep);
        if (env === undefined) return;
        if (environments.size > 0 && !environments.has(env)) {
          r.add(
            ep,
            'unknown environment: not in apigeeExplorer.organizations[i].environments',
          );
        }
        envs.push(env);
      });
      rule.environments = envs;
    }
    out.push(rule as DormancyRule);
  });
  return out;
}

function readExceptions(
  r: Reader,
  raw: unknown,
  path: string,
  ruleIds: Set<string>,
): Record<string, DormancyException> {
  const out: Record<string, DormancyException> = {};
  const map = r.object(raw, path);
  if (!map) return out;
  for (const [cls, item] of Object.entries(map)) {
    const p = `${path}.${cls}`;
    const o = r.object(item, p);
    if (!o) continue;
    r.keys(o, ['skipRules', 'windowDaysOverride'], p);
    const ex: Partial<DormancyException> = {};
    if (o.skipRules === undefined) r.add(`${p}.skipRules`, MISSING_HINT);
    else if (o.skipRules === 'all') ex.skipRules = 'all';
    else {
      const skip: string[] = [];
      r.array(o.skipRules, `${p}.skipRules`)?.forEach((s, j) => {
        const sp = `${p}.skipRules[${j}]`;
        const id = r.string(s, sp);
        if (id === undefined) return;
        if (!ruleIds.has(id)) {
          r.add(
            sp,
            'unknown rule id: not in apigeeExplorer.dormancy.rules[i].id (or use "all")',
          );
        }
        skip.push(id);
      });
      ex.skipRules = skip;
    }
    if (o.windowDaysOverride !== undefined) {
      ex.windowDaysOverride = r.int(
        o.windowDaysOverride,
        `${p}.windowDaysOverride`,
        1,
        MAX_WINDOW_DAYS,
      );
    }
    setOwn(out, cls, ex as DormancyException);
  }
  return out;
}

/** True when the template, once its placeholders are filled with an inert value, is an https URL with a host. */
function hasHost(template: string): boolean {
  try {
    const u = new URL(template.replace(/\{[^{}]*\}/g, 'x'));
    return u.protocol === 'https:' && u.hostname !== '';
  } catch {
    return false;
  }
}

function readLinks(
  r: Reader,
  raw: unknown,
  path: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  const map = r.object(raw, path);
  if (!map) return out;
  for (const [name, v] of Object.entries(map)) {
    const p = `${path}.${name}`;
    const t = r.string(v, p);
    if (t === undefined) continue;
    const allowed = `an https:// URL template; placeholders only in the path and query: ${LINK_PLACEHOLDERS.join(
      ', ',
    )}`;
    const m = /^https:\/\/([^/?#]*)(.*)$/s.exec(t);
    if (!m || m[1] === '' || /[{}]/.test(m[1]) || !hasHost(t)) {
      r.add(p, `must be ${allowed}`);
      continue;
    }
    const bad = (t.match(/\{[^{}]*\}/g) ?? []).filter(
      x => !LINK_PLACEHOLDERS.includes(x),
    );
    if (bad.length > 0)
      r.add(p, `unknown placeholder; allowed: ${LINK_PLACEHOLDERS.join(', ')}`);
    else if (/[{}]/.test(t.replace(/\{[^{}]*\}/g, '')))
      r.add(p, `has an unbalanced brace; must be ${allowed}`);
    else setOwn(out, name, t);
  }
  return out;
}

/**
 * Validates the raw `apigeeExplorer` section (for example `config.getOptional('apigeeExplorer')`) and returns the
 * typed configuration with the technical defaults applied, or every issue found with its exact key. It never
 * throws, guesses or discovers a value: adopter values with no default are reported when missing (ADR 0007 §2).
 *
 * @public
 */
export function readApigeeExplorerConfig(
  raw: unknown,
): ApigeeExplorerConfigResult {
  if (raw === undefined || raw === null) return { configured: false };

  const r = new Reader();
  const config: ApigeeExplorerConfig = {
    demo: D.demo,
    apigee: {
      baseUrl: D.apigee.baseUrl,
      rateLimits: { ...D.apigee.rateLimits },
    },
    organizations: [],
    sources: {},
    allowedFetchHosts: [],
    schedules: {
      inventory: { ...D.schedules.inventory },
      usage: { ...D.schedules.usage },
      desiredState: { ...D.schedules.desiredState },
      spaces: { ...D.schedules.spaces },
    },
    drift: {
      maxDesiredAgeHours: D.drift.maxDesiredAgeHours,
      compareApiProducts: D.drift.compareApiProducts,
      exclusions: [],
    },
    refresh: {
      enabled: D.refresh.enabled,
      minIntervalSeconds: D.refresh.minIntervalSeconds,
      allowedScopes: [...D.refresh.allowedScopes],
      allowedSubjects: [],
      maxRequestsPerMinute: D.refresh.maxRequestsPerMinute,
      callers: [],
    },
    usage: { ...D.usage },
    dormancy: { windows: [...D.dormancy.windows], rules: [], exceptions: {} },
    links: {},
    annotations: { ...D.annotations },
    catalogProvider: { ...D.catalogProvider },
  };

  const root = r.object(raw, ROOT);
  if (!root) {
    return {
      configured: true,
      config,
      issues: r.issues,
      invalidSections: SECTIONS,
    };
  }
  r.keys(
    root,
    SECTIONS.filter(s => s !== 'root'),
    ROOT,
  );

  config.demo = r.run('demo', config.demo, () => {
    if (root.demo === undefined) return config.demo;
    if (typeof root.demo === 'boolean') return root.demo;
    r.add(`${ROOT}.demo`, `must be a boolean (got ${describe(root.demo)})`);
    return config.demo;
  });

  config.apigee = r.run('apigee', config.apigee, () => {
    const out = {
      baseUrl: config.apigee.baseUrl,
      rateLimits: { ...config.apigee.rateLimits },
    };
    if (root.apigee === undefined) return out;
    const p = `${ROOT}.apigee`;
    const o = r.object(root.apigee, p);
    if (!o) return out;
    r.keys(o, ['baseUrl', 'rateLimits'], p);
    if (o.baseUrl !== undefined) {
      const s = r.string(o.baseUrl, `${p}.baseUrl`);
      if (s !== undefined) {
        // The check of the client, so that the two cannot disagree.
        const checked = checkApigeeBaseUrl(s);
        if (checked.ok) out.baseUrl = checked.value;
        else r.add(`${p}.baseUrl`, checked.problem);
      }
    }
    if (o.rateLimits !== undefined) {
      const rl = r.object(o.rateLimits, `${p}.rateLimits`);
      if (rl) {
        r.keys(
          rl,
          ['managementPerMinute', 'analyticsPerMinute'],
          `${p}.rateLimits`,
        );
        for (const k of [
          'managementPerMinute',
          'analyticsPerMinute',
        ] as const) {
          if (rl[k] !== undefined) {
            out.rateLimits[k] =
              r.int(rl[k], `${p}.rateLimits.${k}`, 1) ?? out.rateLimits[k];
          }
        }
      }
    }
    return out;
  });

  config.organizations = r.run('organizations', [], () =>
    readOrganizations(r, root.organizations, config.demo),
  );
  // A drift setting written under the organisation: a mistake in one leaves the organisation and its inventory on.
  const listed = Array.isArray(root.organizations) ? root.organizations : [];
  listed.forEach((item, i) => {
    if (!isObj(item) || item.desiredState === undefined) return;
    const organization = config.organizations.find(o => o.name === item.name);
    if (!organization) return;
    const source = r.run('drift', undefined, () =>
      readSource(
        r,
        item.desiredState,
        `${ROOT}.organizations[${i}].desiredState`,
      ),
    );
    if (source) organization.desiredState = source;
  });
  // With `environments: all` somewhere the names are not known here: rule environments are not cross-checked.
  const envNames = new Set(
    config.organizations.some(o => o.environments === 'all')
      ? []
      : config.organizations.flatMap(o => o.environments as string[]),
  );

  config.sources = r.run('sources', {}, () => {
    const out: ApigeeExplorerConfig['sources'] = {};
    if (root.sources === undefined) return out;
    const p = `${ROOT}.sources`;
    const o = r.object(root.sources, p);
    if (!o) return out;
    r.keys(o, ['spaces', 'desiredState', 'baseDir'], p);
    if (o.baseDir !== undefined) {
      out.baseDir = r.string(o.baseDir, `${p}.baseDir`);
    }
    if (o.spaces !== undefined)
      out.spaces = readSource(r, o.spaces, `${p}.spaces`);
    if (o.desiredState !== undefined) {
      out.desiredState = readSource(r, o.desiredState, `${p}.desiredState`);
    }
    return out;
  });

  config.allowedFetchHosts = r.run('allowedFetchHosts', [], () => {
    if (root.allowedFetchHosts === undefined) return [];
    const p = `${ROOT}.allowedFetchHosts`;
    const hosts: string[] = [];
    r.array(root.allowedFetchHosts, p)?.forEach((item, i) => {
      const h = r.string(item, `${p}[${i}]`);
      if (h === undefined) return;
      if (/[/@\s]/.test(h)) {
        r.add(
          `${p}[${i}]`,
          'must be a host name (optionally with a port), without scheme or path',
        );
      }
      hosts.push(h);
    });
    return hosts;
  });

  config.schedules = r.run('schedules', config.schedules, () => {
    const out = { ...config.schedules };
    if (root.schedules === undefined) return out;
    const p = `${ROOT}.schedules`;
    const o = r.object(root.schedules, p);
    if (!o) return out;
    const names = ['inventory', 'usage', 'desiredState', 'spaces'] as const;
    r.keys(o, names, p);
    for (const n of names) {
      if (o[n] !== undefined)
        out[n] = readSchedule(r, o[n], `${p}.${n}`, out[n]);
    }
    return out;
  });

  config.drift = r.run('drift', config.drift, () => {
    const out = { ...config.drift };
    if (root.drift === undefined) return out;
    const p = `${ROOT}.drift`;
    const o = r.object(root.drift, p);
    if (!o) return out;
    r.keys(o, ['maxDesiredAgeHours', 'compareApiProducts', 'exclusions'], p);
    if (o.compareApiProducts !== undefined) {
      if (typeof o.compareApiProducts === 'boolean')
        out.compareApiProducts = o.compareApiProducts;
      else
        r.add(
          `${p}.compareApiProducts`,
          `must be a boolean (got ${describe(o.compareApiProducts)})`,
        );
    }
    if (o.maxDesiredAgeHours !== undefined) {
      out.maxDesiredAgeHours =
        r.int(o.maxDesiredAgeHours, `${p}.maxDesiredAgeHours`, 1) ??
        out.maxDesiredAgeHours;
    }
    if (o.exclusions !== undefined)
      out.exclusions = readExclusions(r, o.exclusions, `${p}.exclusions`);
    return out;
  });

  config.refresh = r.run('refresh', config.refresh, () => {
    const out = { ...config.refresh };
    if (root.refresh === undefined) return out;
    const p = `${ROOT}.refresh`;
    const o = r.object(root.refresh, p);
    if (!o) return out;
    r.keys(
      o,
      [
        'enabled',
        'minIntervalSeconds',
        'allowedScopes',
        'allowedSubjects',
        'maxRequestsPerMinute',
        'callers',
      ],
      p,
    );
    if (o.enabled !== undefined) {
      if (typeof o.enabled === 'boolean') out.enabled = o.enabled;
      else
        r.add(`${p}.enabled`, `must be a boolean (got ${describe(o.enabled)})`);
    }
    if (o.minIntervalSeconds !== undefined) {
      out.minIntervalSeconds =
        r.int(o.minIntervalSeconds, `${p}.minIntervalSeconds`, 1) ??
        out.minIntervalSeconds;
    }
    if (o.allowedScopes !== undefined) {
      const scopes: RefreshScope[] = [];
      r.array(o.allowedScopes, `${p}.allowedScopes`)?.forEach((s, i) => {
        const v = r.oneOf(s, REFRESH_SCOPES, `${p}.allowedScopes[${i}]`);
        if (v !== undefined) scopes.push(v);
      });
      out.allowedScopes = scopes;
    }
    if (o.allowedSubjects !== undefined) {
      out.allowedSubjects = r.stringList(
        o.allowedSubjects,
        `${p}.allowedSubjects`,
      );
    }
    if (o.maxRequestsPerMinute !== undefined) {
      out.maxRequestsPerMinute =
        r.int(o.maxRequestsPerMinute, `${p}.maxRequestsPerMinute`, 1) ??
        out.maxRequestsPerMinute;
    }
    if (o.callers !== undefined) {
      out.callers = readCallers(r, o.callers, `${p}.callers`);
    }
    return out;
  });

  config.usage = r.run('usage', config.usage, () => {
    const out = { ...config.usage };
    if (root.usage === undefined) return out;
    const p = `${ROOT}.usage`;
    const o = r.object(root.usage, p);
    if (!o) return out;
    r.keys(o, ['enabled', 'toleranceHours', 'inventoryMaxAgeHours'], p);
    if (o.enabled !== undefined) {
      if (typeof o.enabled === 'boolean') out.enabled = o.enabled;
      else
        r.add(`${p}.enabled`, `must be a boolean (got ${describe(o.enabled)})`);
    }
    if (o.toleranceHours !== undefined) {
      out.toleranceHours =
        r.int(o.toleranceHours, `${p}.toleranceHours`, 1) ?? out.toleranceHours;
    }
    if (o.inventoryMaxAgeHours !== undefined) {
      out.inventoryMaxAgeHours =
        r.int(o.inventoryMaxAgeHours, `${p}.inventoryMaxAgeHours`, 1) ??
        out.inventoryMaxAgeHours;
    }
    return out;
  });

  config.dormancy = r.run('dormancy', config.dormancy, () => {
    const out = { ...config.dormancy };
    if (root.dormancy === undefined) return out;
    const p = `${ROOT}.dormancy`;
    const o = r.object(root.dormancy, p);
    if (!o) return out;
    r.keys(o, ['windows', 'rules', 'exceptions'], p);
    if (o.windows !== undefined) {
      const windows: number[] = [];
      const list = r.array(o.windows, `${p}.windows`);
      if (list && list.length === 0) {
        r.add(
          `${p}.windows`,
          `must hold at least one window, each an integer from 1 to ${MAX_WINDOW_DAYS}${EMPTY_HINT}`,
        );
      }
      list?.forEach((w, i) => {
        const v = r.int(w, `${p}.windows[${i}]`, 1, MAX_WINDOW_DAYS);
        if (v !== undefined) windows.push(v);
      });
      out.windows = windows;
    }
    if (o.rules !== undefined)
      out.rules = readRules(r, o.rules, `${p}.rules`, envNames);
    if (o.exceptions !== undefined) {
      out.exceptions = readExceptions(
        r,
        o.exceptions,
        `${p}.exceptions`,
        new Set(out.rules.map(x => x.id)),
      );
    }
    return out;
  });

  config.links = r.run('links', {}, () =>
    root.links === undefined ? {} : readLinks(r, root.links, `${ROOT}.links`),
  );

  config.annotations = r.run('annotations', config.annotations, () => {
    const out: ApigeeExplorerConfig['annotations'] = { ...config.annotations };
    if (root.annotations === undefined) return out;
    const p = `${ROOT}.annotations`;
    const o = r.object(root.annotations, p);
    if (!o) return out;
    r.keys(o, ['lifecycleExceptions'], p);
    if (o.lifecycleExceptions !== undefined) {
      if (typeof o.lifecycleExceptions === 'boolean')
        out.lifecycleExceptions = o.lifecycleExceptions;
      else
        r.add(
          `${p}.lifecycleExceptions`,
          `must be a boolean (got ${describe(o.lifecycleExceptions)})`,
        );
    }
    return out;
  });

  config.catalogProvider = r.run(
    'catalogProvider',
    config.catalogProvider,
    () => {
      const out: ApigeeExplorerConfig['catalogProvider'] = {
        ...config.catalogProvider,
      };
      if (root.catalogProvider === undefined) return out;
      const p = `${ROOT}.catalogProvider`;
      const o = r.object(root.catalogProvider, p);
      if (!o) return out;
      r.keys(
        o,
        [
          'enabled',
          'frequencyMinutes',
          'emitUnassigned',
          'maxRemovalPercent',
          'defaultOwner',
        ],
        p,
      );
      for (const k of ['enabled', 'emitUnassigned'] as const) {
        const v = o[k];
        if (typeof v === 'boolean') out[k] = v;
        else if (v !== undefined) {
          r.add(`${p}.${k}`, `must be a boolean (got ${describe(v)})`);
        }
      }
      if (o.frequencyMinutes !== undefined) {
        out.frequencyMinutes =
          r.int(o.frequencyMinutes, `${p}.frequencyMinutes`, 1) ??
          out.frequencyMinutes;
      }
      if (o.maxRemovalPercent !== undefined) {
        out.maxRemovalPercent =
          r.int(o.maxRemovalPercent, `${p}.maxRemovalPercent`, 0, 100) ??
          out.maxRemovalPercent;
      }
      if (o.defaultOwner !== undefined) {
        out.defaultOwner = r.string(o.defaultOwner, `${p}.defaultOwner`);
      }
      if (out.emitUnassigned && o.defaultOwner === undefined) {
        r.add(
          `${p}.defaultOwner`,
          'is required with emitUnassigned: an entity has an owner',
        );
      }
      return out;
    },
  );

  const invalidSections = [
    ...new Set(r.issues.map(i => i.section).filter(s => s !== 'root')),
  ];
  return { configured: true, config, issues: r.issues, invalidSections };
}
