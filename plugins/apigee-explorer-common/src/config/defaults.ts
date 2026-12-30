import { RefreshScope } from './types';

/**
 * Neutral technical defaults (ADR 0007 §2). Adopter values (organisations, environments, sources, hosts, links,
 * subjects, rules, exclusions) have none. Every value here is mirrored by an `@default` tag of
 * `plugins/apigee-explorer-backend/config.d.ts`; a test compares the two.
 *
 * @public
 */
export const APIGEE_EXPLORER_CONFIG_DEFAULTS = {
  demo: false,
  apigee: {
    // The documented Apigee API service endpoint (ADR 0003, ADR 0007 §5).
    baseUrl: 'https://apigee.googleapis.com',
    // Client-side limits of ADR 0003 §4 (Management 600 per minute, Analytics 30 per minute).
    rateLimits: { managementPerMinute: 600, analyticsPerMinute: 30 },
  },
  // Frequencies of ADR 0003 §5; the `spaces` source follows the desired-state cadence.
  schedules: {
    inventory: { frequencyMinutes: 30, timeoutMinutes: 10 },
    usage: { frequencyMinutes: 360, timeoutMinutes: 30 },
    desiredState: { frequencyMinutes: 30, timeoutMinutes: 10 },
    spaces: { frequencyMinutes: 30, timeoutMinutes: 10 },
  },
  drift: { maxDesiredAgeHours: 48, compareApiProducts: false },
  refresh: {
    enabled: false,
    minIntervalSeconds: 300,
    // `usage` spends Analytics quota: off unless listed (ADR 0003 §11).
    allowedScopes: ['inventory', 'spaces', 'desired-state'] as RefreshScope[],
    // Per calling address, before anything is looked at.
    maxRequestsPerMinute: 30,
  },
  // Windows only: no rule and no exception class is built in (ADR 0004 §6).
  usage: { enabled: false, toleranceHours: 36, inventoryMaxAgeHours: 36 },
  dormancy: { windows: [7, 30, 90] },
  // Off: it writes entities into the catalog (ADR 0005 §3).
  catalogProvider: {
    enabled: false,
    frequencyMinutes: 30,
    emitUnassigned: false,
    maxRemovalPercent: 20,
  },
  // Off: whoever writes a catalog entity would otherwise set one (ADR 0005).
  annotations: { lifecycleExceptions: false },
} as const;

/**
 * Longest window, in days, the Analytics range is capped at (ADR 0003 §3).
 *
 * @public
 */
export const MAX_WINDOW_DAYS = 90;
