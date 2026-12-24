import type { DesiredStateDocument } from '../contracts';
import { parseDesiredState } from '../contracts';
import type { Deployment, ObservedSnapshot } from '../model';
import { computeDrift } from './drift';

// Issue #126: the service account of a proxy or shared flow deployment is compared with the declared one, exactly. A
// value Apigee does not report is unknown, never in sync.

const NOW = '2026-11-30T12:00:00Z';
const SA = 'projects/-/serviceAccounts/<service-account-email>';
const OTHER = 'projects/-/serviceAccounts/<other-service-account-email>';

const KINDS = [
  ['proxy', 'proxies'],
  ['sharedFlow', 'sharedFlows'],
] as const;

describe.each(KINDS)(
  'computeDrift: service account of a %s deployment',
  (kind, collection) => {
    const run = (declared: object, observed: Partial<Deployment>) => {
      const document = {
        schemaVersion: '1.1',
        generatedAt: '2026-11-30T06:00:00Z',
        generator: 'test-export',
        organization: 'my-org',
        environments: [
          { name: 'env-a', [collection]: [{ name: 'x', ...declared }] },
        ],
      };
      const parsed = parseDesiredState(document);
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
      const snapshot: ObservedSnapshot = {
        organization: 'my-org',
        collectedAt: NOW,
        coverage: 'complete',
        unlisted: [],
        proxies: [],
        sharedFlows: [],
        deployments: [
          { kind, name: 'x', environment: 'env-a', revision: '1', ...observed },
        ],
        revisionInfo: [],
        organizationKeyValueMaps: [],
        proxyKeyValueMaps: [],
        environments: [
          {
            environment: 'env-a',
            targetServers: [],
            flowHooks: [],
            keyValueMaps: [],
          },
        ],
      };
      return computeDrift(
        { status: 'loaded', document: parsed.data as DesiredStateDocument },
        snapshot,
        {
          now: NOW,
          maxDesiredAgeHours: 48,
        },
      );
    };

    it('is in sync when equal', () => {
      const [finding] = run(
        { revision: '1', serviceAccount: SA },
        { serviceAccount: SA },
      ).findings;
      expect(finding).toMatchObject({
        kind: 'in-sync',
        attributes: [],
        notDeclared: [],
      });
      expect(finding.unobserved).toBeUndefined();
    });

    it('is changed when another account runs the deployment', () => {
      const [finding] = run(
        { serviceAccount: SA },
        { serviceAccount: OTHER },
      ).findings;
      expect(finding.kind).toBe('changed');
      expect(finding.attributes).toEqual([
        { attribute: 'serviceAccount', expected: SA, actual: OTHER },
      ]);
    });

    it('does not take the bare e-mail for the full resource name', () => {
      const email = '<service-account-email>';
      const [finding] = run(
        { serviceAccount: email },
        { serviceAccount: SA },
      ).findings;
      expect(finding.kind).toBe('changed');
    });

    it('is unknown, never in sync, when Apigee reports none', () => {
      const report = run({ revision: '1', serviceAccount: SA }, {});
      expect(report.findings[0]).toMatchObject({
        kind: 'unknown',
        reason: 'attribute-not-observed',
        unobserved: ['serviceAccount'],
        attributes: [],
      });
      expect(report.counts.byKind).toMatchObject({
        unknown: 1,
        inSync: 0,
        deviations: 0,
      });
    });

    it('stays changed when another attribute differs, and still says what it could not read', () => {
      const [finding] = run({ revision: '2', serviceAccount: SA }, {}).findings;
      expect(finding.kind).toBe('changed');
      expect(finding.attributes.map(a => a.attribute)).toEqual(['revision']);
      expect(finding.unobserved).toEqual(['serviceAccount']);
    });

    it('is not managed when the document omits it', () => {
      const [finding] = run(
        { revision: '1' },
        { serviceAccount: OTHER },
      ).findings;
      expect(finding).toMatchObject({
        kind: 'in-sync',
        notDeclared: ['serviceAccount'],
      });
    });
  },
);
