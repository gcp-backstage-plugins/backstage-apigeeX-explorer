import { normalizeSnapshot, RawOrganization } from './normalize';
import { validateRaw } from './rawSchemas';

const raw = (
  apiProducts?: RawOrganization['apiProducts'],
): RawOrganization => ({
  organization: 'my-org',
  apisList: {},
  sharedFlowsList: {},
  deploymentsList: {},
  sharedFlowDeploymentsList: {},
  revisions: [],
  organizationKeyValueMaps: [],
  proxyKeyValueMaps: {},
  environments: [],
  ...(apiProducts ? { apiProducts } : {}),
});

const NOW = '2026-11-30T12:00:00Z';

it('has no apiProducts when they were not read', () => {
  expect(normalizeSnapshot(raw(), NOW)).not.toHaveProperty('apiProducts');
});

it('carries the compared fields; an omitted list is empty, an omitted value absent', () => {
  const response = {
    apiProduct: [
      {
        name: 'a',
        displayName: 'A',
        approvalType: 'auto',
        environments: ['env-a'],
        quota: '5',
        quotaTimeUnit: 'day',
      },
      { name: 'b' },
    ],
  };
  expect(validateRaw('apiproducts.list', response)).toEqual([]);
  expect(
    normalizeSnapshot(raw({ response, complete: true }), NOW).apiProducts,
  ).toEqual({
    coverage: 'complete',
    items: [
      {
        name: 'a',
        displayName: 'A',
        approvalType: 'auto',
        environments: ['env-a'],
        proxies: [],
        quota: { limit: '5', timeUnit: 'day' },
      },
      { name: 'b', environments: [], proxies: [] },
    ],
  });
});

it('is partial when the read was refused or truncated, without touching the coverage of the rest', () => {
  const snapshot = normalizeSnapshot(raw({ complete: false }), NOW);
  expect(snapshot.apiProducts).toEqual({ coverage: 'partial', items: [] });
  expect(snapshot.coverage).toBe('complete');
});

it.each([
  'operationGroup',
  'graphqlOperationGroup',
  'grpcOperationGroup',
  'llmOperationGroup',
  'payloadOperationGroup',
])('says that a product binds through %s, without keeping its content', key => {
  const response = { apiProduct: [{ name: 'a', [key]: {} }] };
  expect(
    normalizeSnapshot(raw({ response, complete: true }), NOW).apiProducts
      ?.items,
  ).toEqual([
    { name: 'a', environments: [], proxies: [], operationGroups: true },
  ]);
});
