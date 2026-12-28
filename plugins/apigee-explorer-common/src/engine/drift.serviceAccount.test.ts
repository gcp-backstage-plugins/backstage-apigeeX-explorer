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

    const EMAIL = '<service-account-email>';

    it.each([
      ['the bare e-mail declared, the resource name observed', EMAIL, SA],
      ['the resource name declared, the bare e-mail observed', SA, EMAIL],
      ['the bare e-mail on both sides', EMAIL, EMAIL],
    ])('is in sync with %s: one account, two spellings', (_, d, o) => {
      const [finding] = run(
        { serviceAccount: d },
        { serviceAccount: o },
      ).findings;
      expect(finding).toMatchObject({ kind: 'in-sync', attributes: [] });
    });

    it('is changed for another account in either spelling, showing both values as written', () => {
      const [finding] = run(
        { serviceAccount: '<other-service-account-email>' },
        { serviceAccount: SA },
      ).findings;
      expect(finding.attributes).toEqual([
        {
          attribute: 'serviceAccount',
          expected: '<other-service-account-email>',
          actual: SA,
        },
      ]);
    });

    it('does not drop a project id from the resource name: a difference, with the reason as a hint', () => {
      const named = `projects/<gcp-project-id>/serviceAccounts/${EMAIL}`;
      for (const observed of [SA, EMAIL]) {
        const [finding] = run(
          { serviceAccount: named },
          { serviceAccount: observed },
        ).findings;
        expect(finding.kind).toBe('changed');
        expect(finding.attributes[0].hint).toContain('project');
      }
    });

    it.each([
      `projects/-/serviceaccounts/${EMAIL}`,
      ` projects/-/serviceAccounts/${EMAIL}`,
      `projects/-/serviceAccounts/projects/-/serviceAccounts/${EMAIL}`,
    ])('removes the exact prefix once and nothing else (%s)', written => {
      const [finding] = run(
        { serviceAccount: written },
        { serviceAccount: SA },
      ).findings;
      expect(finding.kind).toBe('changed');
    });

    it('hints at a difference of case between two spellings', () => {
      const [finding] = run(
        { serviceAccount: '<Service-Account-Email>' },
        { serviceAccount: SA },
      ).findings;
      expect(finding.attributes[0].hint).toContain('case');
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
