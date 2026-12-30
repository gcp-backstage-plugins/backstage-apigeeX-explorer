/**
 * The backend of the demo and of development: the plugin alone, with stand-ins for sign-in and the catalog.
 * `yarn dev` from the root of the repository (README, "Try it").
 */
import { createBackend } from '@backstage/backend-defaults';
import { mockServices } from '@backstage/backend-test-utils';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';

const backend = createBackend();
// Nobody signs in here: every request is the same made-up user. Never wire these in a real application.
backend.add(mockServices.auth.factory());
backend.add(mockServices.httpAuth.factory());
backend.add(catalogServiceMock.factory({ entities: [] }));
backend.add(import('../src'));
backend.start();
