/**
 * The wiring of `templates/frontend-wiring-legacy.tsx` as it is written there. `@backstage/plugin-catalog` is not a
 * dependency of this package: its two components are stood in for by what they do with `if`.
 */
import type { Entity } from '@backstage/catalog-model';
import { EntityProvider } from '@backstage/plugin-catalog-react';
import { renderInTestApp, TestApiProvider } from '@backstage/test-utils';
import { screen } from '@testing-library/react';
import { apigeeExplorerApiRef } from './api';
import { fakeApi, statusAnswer } from './testData';
// Required, not imported: the type check of the workspace has no `@backstage/plugin-catalog` for the template.
const template = () =>
  require(`${__dirname}/../../../templates/frontend-wiring-legacy`);

jest.mock(
  '@backstage/plugin-catalog',
  () => {
    const { useEntity } = require('@backstage/plugin-catalog-react');
    const When = (props: any) =>
      props.if(useEntity().entity) ? props.children : null;
    return {
      EntityLayout: { Route: When },
      EntitySwitch: Object.assign((props: any) => props.children, {
        Case: When,
      }),
    };
  },
  { virtual: true },
);

const offering = () =>
  fakeApi({
    getStatus: async () => ({
      ...statusAnswer(),
      refresh: { scopes: ['inventory'] },
    }),
  });
const entity = (kind: string, annotations: Record<string, string>): Entity => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind,
  metadata: { name: 'one', annotations },
  spec: {},
});
const BOTH = {
  'apigee.googleapis.com/space': 'payments',
  'apigee.googleapis.com/proxy-name': 'billing-api',
};

it.each([
  ['System', true, false],
  ['Component', false, true],
  ['API', false, true],
  ['Resource', false, true],
  ['Group', false, false],
])('%s: the tab %s, the card %s', async (kind, tab, card) => {
  const { apigeeSpaceRoute, apigeeProxyCard } = template();
  await renderInTestApp(
    <TestApiProvider apis={[[apigeeExplorerApiRef, offering()]]}>
      <EntityProvider entity={entity(kind, BOTH)}>
        <div>page</div>
        {apigeeSpaceRoute}
        {apigeeProxyCard}
      </EntityProvider>
    </TestApiProvider>,
  );
  await screen.findByText('page');
  // The one expected is awaited; then neither has anything it should not.
  await screen
    .findAllByRole('heading', { name: /Payments|Apigee API/ })
    .catch(() => []);
  expect(
    screen.queryByRole('heading', { name: 'Apigee API proxies' }) !== null,
  ).toBe(card);
  expect(screen.queryByRole('heading', { name: 'Payments' }) !== null).toBe(
    tab,
  );
  if (tab) await screen.findByRole('button', { name: 'Refresh now' });
  expect(screen.queryByRole('button', { name: 'Refresh now' }) !== null).toBe(
    tab,
  );
  expect(screen.queryByText(/Missing Annotation/)).not.toBeInTheDocument();
});
