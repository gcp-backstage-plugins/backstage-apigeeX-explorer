// Import boundary (ADR 0001): the frontend never imports the backend, the catalog module or any Node-side Backstage
// package; it shares types and constants through the `-common` package. Package names follow ADR 0001.
const boundary = require('../../scripts/eslint-import-boundary.cjs');

module.exports = boundary(__dirname, [
  '@gcp-backstage/backstage-plugin-apigee-explorer-backend',
  '@gcp-backstage/backstage-plugin-apigee-explorer-backend/**',
  '@gcp-backstage/backstage-plugin-catalog-backend-module-apigee-explorer',
  '@gcp-backstage/backstage-plugin-catalog-backend-module-apigee-explorer/**',
  '@backstage/backend-*',
  '@backstage/backend-*/**',
  '@backstage/plugin-*-backend',
  '@backstage/plugin-*-backend/**',
  '@backstage/plugin-*-backend-module-*',
  '@backstage/plugin-*-backend-module-*/**',
  '@backstage/plugin-*-node',
  '@backstage/plugin-*-node/**',
]);
