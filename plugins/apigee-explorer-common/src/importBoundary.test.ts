import { spawnSync } from 'node:child_process';
import path from 'node:path';

// ADR 0001: `-common` is isomorphic. It may import `@backstage/plugin-*-common` (role `common-library`) but no other
// `@backstage/plugin-*` package. The `backstage.role` of each package.json, at Backstage 1.57.4 (backstage.json):
//   @backstage/plugin-catalog          frontend-plugin   (also plugin-catalog-graph, plugin-techdocs)
//   @backstage/plugin-catalog-react    web-library       (also plugin-scaffolder-react)
//   @backstage/plugin-catalog-node     node-library      (installed: plugin-auth-node, plugin-permission-node)
//   @backstage/plugin-catalog-common   common-library    (installed: plugin-permission-common, plugin-search-common)
// (the backstage/backstage repository, tag v1.57.4, plugins/<name>/package.json). Only `-common` is
// isomorphic, and a frontend plugin has no suffix, so the rule is an allow-list of that one suffix.
// These tests lint a virtual file of this package, through the ESLint CLI (the ESLint API cannot load its plugins
// inside Jest), with the package's own ESLint configuration.
const packageDir = path.resolve(__dirname, '..');
const eslintBin = path.join(
  path.dirname(require.resolve('eslint/package.json')),
  'bin',
  'eslint.js',
);

type Message = { ruleId: string | null; severity: number; message: string };

function boundaryErrors(code: string, filename = 'virtualFixture.ts') {
  const run = spawnSync(
    process.execPath,
    [
      eslintBin,
      '--stdin',
      '--stdin-filename',
      path.join('src', filename),
      '--format',
      'json',
    ],
    { cwd: packageDir, input: code, encoding: 'utf8', timeout: 30000 },
  );
  if (run.error) {
    throw run.error;
  }
  if (run.status !== 0 && run.status !== 1) {
    throw new Error(`eslint failed to run: ${run.stderr}`);
  }
  const [result] = JSON.parse(run.stdout) as Array<{ messages: Message[] }>;
  return result.messages.filter(
    m =>
      m.severity === 2 && /no-restricted-(imports|syntax)/.test(m.ruleId ?? ''),
  );
}

describe('common import boundary', () => {
  it.each([
    ['a frontend plugin', `import '@backstage/plugin-catalog';\n`],
    ['another frontend plugin', `import '@backstage/plugin-techdocs';\n`],
    [
      'a frontend plugin sub-path',
      `import '@backstage/plugin-catalog/alpha';\n`,
    ],
    [
      'a frontend plugin re-export',
      `export * from '@backstage/plugin-catalog';\n`,
    ],
    [
      'a frontend plugin dynamic import',
      `export const load = () => import('@backstage/plugin-catalog');\n`,
    ],
    [
      'a frontend plugin require call',
      `export const c = require('@backstage/plugin-catalog');\n`,
    ],
    ['a web library', `import '@backstage/plugin-catalog-react';\n`],
    ['a node library', `import '@backstage/plugin-catalog-node';\n`],
    ['a backend plugin', `import '@backstage/plugin-catalog-backend';\n`],
    [
      'a Backstage backend package',
      `import '@backstage/backend-plugin-api';\n`,
    ],
    [
      'the frontend package',
      `import '@gcp-backstage/backstage-plugin-apigee-explorer';\n`,
    ],
  ])('fails on %s', (_name, code) => {
    expect(boundaryErrors(code).length).toBeGreaterThan(0);
  });

  it('names the import in the message', () => {
    const messages = boundaryErrors(`import '@backstage/plugin-catalog';\n`)
      .map(e => e.message)
      .join('\n');

    expect(messages).toContain('@backstage/plugin-catalog');
  });

  it.each([
    ['catalog-common', `import '@backstage/plugin-catalog-common';\n`],
    ['permission-common', `import '@backstage/plugin-permission-common';\n`],
    [
      'a sub-path of a common package',
      `import '@backstage/plugin-catalog-common/package.json';\n`,
    ],
    [
      'a type import of a common package',
      `import type { Permission } from '@backstage/plugin-permission-common';\n\nexport type P = Permission;\n`,
    ],
    [
      'a require call of a common package',
      `export const c = require('@backstage/plugin-catalog-common');\n`,
    ],
    [
      'a require call of a common sub-path',
      `export const c = require('@backstage/plugin-catalog-common/package.json');\n`,
    ],
    [
      'a dynamic import of a common package',
      `export const load = () => import('@backstage/plugin-catalog-common');\n`,
    ],
    [
      'a dynamic import of a common sub-path',
      `export const load = () => import('@backstage/plugin-catalog-common/package.json');\n`,
    ],
    [
      'a template-literal dynamic import of a common package',
      `export const load = () => import(\`@backstage/plugin-catalog-common\`);\n`,
    ],
    [
      'an import-equals require of a common package',
      `import c = require('@backstage/plugin-catalog-common');\n\nexport { c };\n`,
    ],
    [
      'an import-equals require of a common sub-path',
      `import c = require('@backstage/plugin-catalog-common/package.json');\n\nexport { c };\n`,
    ],
  ])('accepts %s', (_name, code) => {
    expect(boundaryErrors(code)).toEqual([]);
  });
});
