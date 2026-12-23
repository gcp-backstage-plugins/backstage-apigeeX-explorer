import { spawnSync } from 'node:child_process';
import path from 'node:path';

// ADR 0001: the frontend never imports the backend (nor the catalog module, nor Node-side Backstage packages).
// These tests lint a virtual file of this package, through the ESLint CLI (the ESLint API cannot load its plugins
// inside Jest), with the package's own ESLint configuration.
const packageDir = path.resolve(__dirname, '..');
const eslintBin = path.join(
  path.dirname(require.resolve('eslint/package.json')),
  'bin',
  'eslint.js',
);

type Message = { ruleId: string | null; severity: number; message: string };

function lint(code: string, filename = 'virtualFixture.ts'): Message[] {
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
  return result.messages.filter(m => m.severity === 2);
}

describe('frontend import boundary', () => {
  const backend = '@gcp-backstage/backstage-plugin-apigee-explorer-backend';

  it.each([
    ['a static import', `import '${backend}';\n`],
    ['a sub-path import', `import '${backend}/package.json';\n`],
    ['a re-export', `export * from '${backend}';\n`],
    ['a dynamic import', `export const load = () => import('${backend}');\n`],
    [
      'a require call',
      `const backend = require('${backend}');\n\nexport { backend };\n`,
    ],
    [
      'a template-literal require call',
      `const backend = require(\`${backend}\`);\n\nexport { backend };\n`,
    ],
    [
      'an import-equals require',
      `import backend = require('${backend}');\n\nexport { backend };\n`,
    ],
    [
      'a template-literal dynamic import',
      `export const load = () => import(\`${backend}\`);\n`,
    ],
    [
      'a Backstage backend package',
      `import '@backstage/backend-plugin-api';\n`,
    ],
    [
      'a Backstage backend module',
      `import '@backstage/plugin-auth-backend-module-guest-provider';\n`,
    ],
    [
      'a sub-path of a Backstage backend module',
      `import '@backstage/plugin-auth-backend-module-guest-provider/package.json';\n`,
    ],
  ])('fails on %s of a forbidden package', (_name, code) => {
    const errors = lint(code);

    expect(errors.length).toBeGreaterThan(0);
    expect(
      errors.some(e => /no-restricted-(imports|syntax)/.test(e.ruleId ?? '')),
    ).toBe(true);
  });

  // The Backstage test override replaces no-restricted-imports and drops the package patterns.
  it.each([
    ['a static import', `import '${backend}';\n`],
    ['a re-export', `export * from '${backend}';\n`],
    ['a require call', `export const b = require('${backend}');\n`],
    ['a dynamic import', `export const l = () => import('${backend}');\n`],
  ])('fails on %s of a forbidden package in a test file', (_name, code) => {
    const errors = lint(code, 'consumer.test.ts');

    expect(
      errors.some(e => /no-restricted-(imports|syntax)/.test(e.ruleId ?? '')),
    ).toBe(true);
  });

  it('names the import in the message of a static import', () => {
    const errors = lint(`import '${backend}';\n`);

    expect(errors.map(e => e.message).join('\n')).toContain(backend);
  });

  it('accepts the common package', () => {
    const errors = lint(
      `import { APIGEE_EXPLORER_PLUGIN_ID } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';\n\nexport const id = APIGEE_EXPLORER_PLUGIN_ID;\n`,
    );

    expect(errors).toEqual([]);
  });
});
