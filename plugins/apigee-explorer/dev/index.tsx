/** The frontend of the demo and of development: an application that holds this plugin only. */
import { createDevApp } from '@backstage/frontend-dev-utils';
import apigeeExplorerPlugin from '../src';

createDevApp({ features: [apigeeExplorerPlugin] });
