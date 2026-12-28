/** The frontend of the demo and of development: an application that holds this plugin only. */
import { createDevApp } from '@backstage/frontend-dev-utils';
import apigeeExplorerPlugin from '../src';

// This application holds the plugin only: its first page is the plugin's, not a page that does not exist.
if (window.location.pathname === '/') {
  window.history.replaceState(null, '', '/apigee-explorer');
}

createDevApp({ features: [apigeeExplorerPlugin] });
