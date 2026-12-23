// Import boundary (ADR 0001): the backend never imports the frontend or browser-side Backstage packages; it shares
// types and constants through the `-common` package. Package names follow ADR 0001.
const boundary = require('../../scripts/eslint-import-boundary.cjs');

module.exports = boundary(__dirname, [
  '@gcp-backstage/backstage-plugin-apigee-explorer',
  '@gcp-backstage/backstage-plugin-apigee-explorer/**',
  '@backstage/core-*',
  '@backstage/core-*/**',
  '@backstage/frontend-*',
  '@backstage/frontend-*/**',
  '@backstage/plugin-*-react',
  '@backstage/plugin-*-react/**',
]);
