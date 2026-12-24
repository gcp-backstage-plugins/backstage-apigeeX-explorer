import type { SpacesDocument } from '../contracts';
import type { Deployment, ObservedSnapshot } from '../model';
import { checkAllowedEnvironments } from './allowedEnvironments';
import { resolveSpaces } from './spaces';

// Issue #125: a Space may say in which environments its proxies are deployed (`allowedEnvironments`); one finding per
// proxy and environment outside the list.

const KNOWN = ['env-a', 'env-b', 'env-c'];

type Space = SpacesDocument['spaces'][number];

const space = (id: string, extra: Partial<Space> = {}): Space => ({
  id,
  title: id,
  owner: 'group:default/team-a',
  ...extra,
});

const spaces = (...list: Space[]): SpacesDocument => ({
  schemaVersion: '1.1',
  spaces: list,
});

const dep = (
  name: string,
  environment: string,
  revision = '1',
  kind: Deployment['kind'] = 'proxy',
): Deployment => ({ kind, name, environment, revision });

const snapshot = (
  deployments: Deployment[],
  coverage: ObservedSnapshot['coverage'] = 'complete',
): ObservedSnapshot => ({
  organization: 'my-org',
  collectedAt: '2026-11-30T12:00:00Z',
  coverage,
  unlisted: [],
  proxies: [],
  sharedFlows: [],
  deployments,
  revisionInfo: [],
  organizationKeyValueMaps: [],
  proxyKeyValueMaps: [],
  environments: [],
});

const check = (
  document: SpacesDocument,
  observed: ObservedSnapshot,
  known: readonly string[] = KNOWN,
) =>
  checkAllowedEnvironments(
    document,
    resolveSpaces(
      document,
      observed.deployments.filter(d => d.kind === 'proxy').map(d => d.name),
    ),
    observed,
    { knownEnvironments: known },
  );

describe('checkAllowedEnvironments', () => {
  const restricted = spaces(
    space('space-a', {
      proxies: [{ name: 'proxy-a' }],
      allowedEnvironments: ['env-a'],
    }),
  );

  it('reports one finding per proxy and environment outside the list', () => {
    const report = check(
      restricted,
      snapshot([
        dep('proxy-a', 'env-c', '3'),
        dep('proxy-a', 'env-a'),
        dep('proxy-a', 'env-b', '2'),
        dep('proxy-a', 'env-b', '10'),
      ]),
    );
    expect(report.findings).toEqual([
      {
        proxy: 'proxy-a',
        space: 'space-a',
        environment: 'env-b',
        revisions: ['10', '2'],
        allowedEnvironments: ['env-a'],
      },
      {
        proxy: 'proxy-a',
        space: 'space-a',
        environment: 'env-c',
        revisions: ['3'],
        allowedEnvironments: ['env-a'],
      },
    ]);
    expect(report.warnings).toEqual([]);
    expect(report.coverage).toBe('complete');
  });

  it('applies to a proxy placed by a pattern', () => {
    const document = spaces(
      space('space-a', {
        proxyPatterns: ['team-a-*'],
        allowedEnvironments: ['env-a'],
      }),
    );
    const report = check(document, snapshot([dep('team-a-x', 'env-b')]));
    expect(report.findings.map(f => [f.proxy, f.environment])).toEqual([
      ['team-a-x', 'env-b'],
    ]);
  });

  it('has no restriction without the list', () => {
    const document = spaces(
      space('space-a', { proxies: [{ name: 'proxy-a' }] }),
    );
    expect(
      check(document, snapshot([dep('proxy-a', 'env-c')])).findings,
    ).toEqual([]);
  });

  it('does not evaluate a proxy in a conflict between Spaces, nor an unassigned one', () => {
    const document = spaces(
      space('space-a', {
        proxies: [{ name: 'proxy-a' }],
        allowedEnvironments: ['env-a'],
      }),
      space('space-b', {
        proxies: [{ name: 'proxy-a' }],
        allowedEnvironments: ['env-a'],
      }),
    );
    const report = check(
      document,
      snapshot([dep('proxy-a', 'env-b'), dep('proxy-z', 'env-b')]),
    );
    expect(report.findings).toEqual([]);
  });

  it('does not restrict shared flows', () => {
    const report = check(
      restricted,
      snapshot([dep('proxy-a', 'env-b', '1', 'sharedFlow')]),
    );
    expect(report.findings).toEqual([]);
  });

  it('compares environment names exactly, and warns about a name the organisation does not have', () => {
    const document = spaces(
      space('space-b', { allowedEnvironments: ['env-a', 'env-typo'] }),
      space('space-a', {
        proxies: [{ name: 'proxy-a' }],
        allowedEnvironments: ['ENV-A'],
      }),
    );
    const report = check(document, snapshot([dep('proxy-a', 'env-a')]));
    expect(report.findings.map(f => f.environment)).toEqual(['env-a']);
    expect(report.warnings).toEqual([
      {
        code: 'unknown-environment',
        space: 'space-a',
        path: '/spaces/1/allowedEnvironments/0',
      },
      {
        code: 'unknown-environment',
        space: 'space-b',
        path: '/spaces/0/allowedEnvironments/1',
      },
    ]);
  });

  it('says when the inventory is partial: an absence of findings then proves nothing', () => {
    expect(check(restricted, snapshot([], 'partial')).coverage).toBe('partial');
  });

  it('does not depend on the order of the deployments', () => {
    const list = [
      dep('proxy-a', 'env-c'),
      dep('proxy-a', 'env-b', '2'),
      dep('proxy-a', 'env-b', '1'),
    ];
    expect(check(restricted, snapshot([...list].reverse()))).toEqual(
      check(restricted, snapshot(list)),
    );
  });
});
