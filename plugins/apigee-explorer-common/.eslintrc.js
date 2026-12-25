// Import boundary (ADR 0001): `-common` is isomorphic. It imports no Backstage backend or frontend package and none
// of the three other packages of this plugin. Package names follow ADR 0001. Backstage
// plugin packages: only `-common` (role `common-library`) is isomorphic; frontend plugins (`@backstage/plugin-catalog`,
// role `frontend-plugin`) have no suffix, so every `@backstage/plugin-*` is forbidden except `-common`, and the
// backend, node and react suffixes are forbidden again after the exception.
const boundary = require('../../scripts/eslint-import-boundary.cjs');

module.exports = boundary(__dirname, [
  '@gcp-backstage/backstage-plugin-apigee-explorer',
  '@gcp-backstage/backstage-plugin-apigee-explorer/**',
  '@gcp-backstage/backstage-plugin-apigee-explorer-backend',
  '@gcp-backstage/backstage-plugin-apigee-explorer-backend/**',
  '@gcp-backstage/backstage-plugin-catalog-backend-module-apigee-explorer',
  '@gcp-backstage/backstage-plugin-catalog-backend-module-apigee-explorer/**',
  '@backstage/backend-*',
  '@backstage/backend-*/**',
  '@backstage/plugin-*',
  '@backstage/plugin-*/**',
  '!@backstage/plugin-*-common',
  '!@backstage/plugin-*-common/**',
  '@backstage/plugin-*-backend',
  '@backstage/plugin-*-backend/**',
  '@backstage/plugin-*-backend-module-*',
  '@backstage/plugin-*-backend-module-*/**',
  '@backstage/plugin-*-node',
  '@backstage/plugin-*-node/**',
  '@backstage/core-*',
  '@backstage/core-*/**',
  '@backstage/frontend-*',
  '@backstage/frontend-*/**',
  '@backstage/plugin-*-react',
  '@backstage/plugin-*-react/**',
  'express',
  'express/**',
]);
