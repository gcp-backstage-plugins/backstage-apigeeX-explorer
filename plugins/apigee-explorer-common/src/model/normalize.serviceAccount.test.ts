import { normalizeSnapshot, RawOrganization } from './normalize';

// `Deployment.serviceAccount` is carried as Apigee writes it, and stays absent when the response has none.

const SA = 'projects/-/serviceAccounts/<service-account-email>';

it('carries the service account of proxy and shared flow deployments', () => {
  const item = { apiProxy: 'x', environment: 'env-a', revision: '1' };
  const raw: RawOrganization = {
    organization: 'my-org',
    apisList: { proxies: [{ name: 'x' }] },
    sharedFlowsList: {},
    deploymentsList: {
      deployments: [
        { ...item, serviceAccount: SA },
        { ...item, environment: 'env-b' },
      ],
    },
    sharedFlowDeploymentsList: {
      deployments: [{ ...item, serviceAccount: SA }],
    },
    revisions: [],
    organizationKeyValueMaps: [],
    proxyKeyValueMaps: {},
    environments: [],
  };
  const [first, second, flow] = normalizeSnapshot(
    raw,
    '2026-11-30T12:00:00Z',
  ).deployments;
  expect(first.serviceAccount).toBe(SA);
  expect(second).not.toHaveProperty('serviceAccount');
  expect(flow).toMatchObject({ kind: 'sharedFlow', serviceAccount: SA });
});
