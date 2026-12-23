import { ConfigReader } from '@backstage/config';
import {
  ConfigSchema,
  ConfigSources,
  loadConfigSchema,
} from '@backstage/config-loader';
import { AppConfig } from '@backstage/config';
import {
  APIGEE_EXPLORER_CONFIG_DEFAULTS,
  readApigeeExplorerConfig,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import fs from 'fs';
import os from 'os';
import path from 'path';
import ts from 'typescript';

const PACKAGE_JSON = path.resolve(__dirname, '../package.json');
const CONFIG_DTS = path.resolve(__dirname, '../config.d.ts');
const EXAMPLE = path.resolve(
  __dirname,
  '../../../templates/app-config.example.yaml',
);

jest.setTimeout(60_000);

let schema: ConfigSchema;
let tmp: string;

beforeAll(async () => {
  schema = await loadConfigSchema({
    dependencies: [],
    packagePaths: [PACKAGE_JSON],
    excludePackageDependencies: true,
    noUndeclaredProperties: true,
  });
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'apigee-explorer-config-'));
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Loads files in `--config` order with the Backstage loader; `env` feeds `${VAR}` substitution. */
async function load(
  files: string[],
  env: Record<string, string | undefined> = {},
): Promise<AppConfig[]> {
  const source = ConfigSources.defaultForTargets({
    rootDir: tmp,
    targets: files.map(target => ({ type: 'path' as const, target })),
    substitutionFunc: async name => env[name],
  });
  for await (const { configs } of source.readConfigData()) {
    return configs;
  }
  throw new Error('no config data');
}

function write(name: string, content: string): string {
  // Fixture names are plain file names: keep them inside the temporary directory.
  const base = path.basename(name);
  if (base !== name)
    throw new Error(`fixture name must be a plain file name: ${name}`);
  // The guard above is the sanitizer; Semgrep's pattern rule cannot see it, and only literal test names reach here.
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
  const file = path.join(tmp, base);
  fs.writeFileSync(file, content);
  return file;
}

function rawSection(configs: AppConfig[]): unknown {
  return ConfigReader.fromConfigs(configs).getOptional('apigeeExplorer');
}

function validate(configs: AppConfig[]) {
  return schema.process(configs, { ignoreSchemaErrors: false });
}

const PLACEHOLDER = /^<[^<>]+>$/;

/** Every leaf is a placeholder, or equals the technical default at its path. */
function offenders(value: unknown, defaults: unknown, at: string): string[] {
  if (
    defaults !== undefined &&
    JSON.stringify(value) === JSON.stringify(defaults)
  ) {
    return [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((v, i) => offenders(v, undefined, `${at}[${i}]`));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([k, v]) =>
      offenders(
        v,
        typeof defaults === 'object' && defaults !== null
          ? (defaults as Record<string, unknown>)[k]
          : undefined,
        `${at}.${k}`,
      ),
    );
  }
  return typeof value === 'string' && PLACEHOLDER.test(value) ? [] : [at];
}

/** `@default` tags of config.d.ts, by key path under apigeeExplorer. */
function declaredDefaults(): Record<string, unknown> {
  const source = ts.createSourceFile(
    CONFIG_DTS,
    fs.readFileSync(CONFIG_DTS, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const found: Record<string, unknown> = {};
  const visit = (node: ts.Node, prefix: string[]) => {
    if (ts.isPropertySignature(node) && ts.isIdentifier(node.name)) {
      const here = [...prefix, node.name.text];
      for (const tag of ts.getJSDocTags(node)) {
        if (tag.tagName.text === 'default') {
          found[here.join('.')] = JSON.parse(String(tag.comment).trim());
        }
      }
      ts.forEachChild(node, c => visit(c, here));
      return;
    }
    ts.forEachChild(node, c => visit(c, prefix));
  };
  visit(source, []);
  return found;
}

function flatten(value: unknown, at: string, out: Record<string, unknown>) {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) flatten(v, `${at}.${k}`, out);
  } else {
    out[at] = value;
  }
  return out;
}

describe('apigeeExplorer configuration', () => {
  it('validates templates/app-config.example.yaml and the reader returns the defaults', async () => {
    const configs = await load([EXAMPLE]);
    expect(() => validate(configs)).not.toThrow();

    const result = readApigeeExplorerConfig(rawSection(configs));
    if (!result.configured) throw new Error('example is not configured');
    expect(result.issues).toEqual([]);
    expect(result.config.dormancy.rules).toEqual([]);
    expect(result.config.links).toEqual({});
    expect(result.config.refresh.allowedScopes).toEqual([
      ...APIGEE_EXPLORER_CONFIG_DEFAULTS.refresh.allowedScopes,
    ]);
    expect(result.config.organizations[0].environments).toHaveLength(2);
  });

  it('keeps only placeholders or technical defaults in the example', async () => {
    const raw = rawSection(await load([EXAMPLE]));
    expect(
      offenders(raw, APIGEE_EXPLORER_CONFIG_DEFAULTS, 'apigeeExplorer'),
    ).toEqual([]);
  });

  it('declares in config.d.ts exactly the defaults the reader applies', () => {
    const declared = declaredDefaults();
    const applied = flatten(
      APIGEE_EXPLORER_CONFIG_DEFAULTS,
      'apigeeExplorer',
      {},
    );
    // Arrays are leaves of the flattened view.
    expect(declared).toEqual(applied);
  });

  it('gives no value frontend or secret visibility', async () => {
    const configs = await load([EXAMPLE]);
    for (const visibility of [['frontend'], ['secret']] as const) {
      const out = schema.process(configs, { visibility: [...visibility] });
      expect(out.flatMap(c => Object.keys(c.data))).not.toContain(
        'apigeeExplorer',
      );
    }
  });

  it('rejects a credential-looking key in the schema and in the reader', async () => {
    const file = write(
      'credential.yaml',
      'apigeeExplorer:\n  token: abc\n  organizations:\n    - name: demo-org\n      environments: [env-a]\n',
    );
    const configs = await load([file]);
    expect(() => validate(configs)).toThrow(/token/);
    const result = readApigeeExplorerConfig(rawSection(configs));
    if (!result.configured) throw new Error('not configured');
    expect(result.issues.map(i => i.path)).toContain('apigeeExplorer.token');
  });

  it('merges objects and replaces a list from the overlay (--config order)', async () => {
    const base = write(
      'base.yaml',
      [
        'apigeeExplorer:',
        '  organizations:',
        '    - name: demo-org',
        '      environments: [env-a, env-b]',
        '  refresh:',
        '    enabled: true',
        '    minIntervalSeconds: 60',
        '  dormancy:',
        '    rules:',
        '      - { id: r1, windowDays: 7, maxRequests: 0, severity: low }',
        '      - { id: r2, windowDays: 30, maxRequests: 0, severity: low }',
        '',
      ].join('\n'),
    );
    const overlay = write(
      'overlay.yaml',
      [
        'apigeeExplorer:',
        '  organizations:',
        '    - name: demo-org',
        '      environments: [env-c]',
        '  refresh:',
        '    minIntervalSeconds: 120',
        '  dormancy:',
        '    rules:',
        '      - { id: r3, windowDays: 90, maxRequests: 0, severity: high }',
        '',
      ].join('\n'),
    );
    const result = readApigeeExplorerConfig(
      rawSection(await load([base, overlay])),
    );
    if (!result.configured) throw new Error('not configured');
    expect(result.issues).toEqual([]);
    // Lists are replaced as a whole...
    expect(result.config.organizations[0].environments).toEqual(['env-c']);
    expect(result.config.dormancy.rules.map(r => r.id)).toEqual(['r3']);
    // ...objects merge key by key.
    expect(result.config.refresh.enabled).toBe(true);
    expect(result.config.refresh.minIntervalSeconds).toBe(120);
  });

  it('reports a ${VAR} left unresolved as the missing key, with an environment-variable hint', async () => {
    const file = write(
      'unresolved.yaml',
      'apigeeExplorer:\n  organizations:\n    - name: ${APIGEE_EXPLORER_TEST_UNSET}\n      environments: [env-a]\n',
    );
    const result = readApigeeExplorerConfig(rawSection(await load([file], {})));
    if (!result.configured) throw new Error('not configured');
    const issue = result.issues.find(
      i => i.path === 'apigeeExplorer.organizations[0].name',
    );
    expect(issue?.message).toContain('environment variable');
  });

  it('reports "not configured" when the section is absent', async () => {
    const file = write('empty.yaml', 'app:\n  title: x\n');
    expect(readApigeeExplorerConfig(rawSection(await load([file])))).toEqual({
      configured: false,
    });
  });

  it('puts the environment-variable hint on a list or source emptied by an unset ${VAR}', async () => {
    const file = write(
      'emptied.yaml',
      [
        'apigeeExplorer:',
        '  organizations:',
        '    - name: demo-org',
        '      environments: ["${APIGEE_EXPLORER_TEST_UNSET}"]',
        '  sources:',
        '    spaces:',
        '      url: ${APIGEE_EXPLORER_TEST_UNSET}',
        '',
      ].join('\n'),
    );
    const result = readApigeeExplorerConfig(rawSection(await load([file])));
    if (!result.configured) throw new Error('not configured');
    for (const p of [
      'apigeeExplorer.organizations[0].environments',
      'apigeeExplorer.sources.spaces',
    ]) {
      expect(result.issues.find(i => i.path === p)?.message).toContain(
        'environment variable',
      );
    }
  });

  it('documents a loader limit: an unset ${VAR} among several list items is dropped without trace', async () => {
    const file = write(
      'dropped.yaml',
      'apigeeExplorer:\n  organizations:\n    - name: demo-org\n      environments: [env-a, "${APIGEE_EXPLORER_TEST_UNSET}"]\n',
    );
    const configs = await load([file]);
    // The Backstage loader removes the item before the plugin sees it, so no reader can report it
    // (https://backstage.io/docs/conf/writing); the example and HOW_TO_INTEGRATE.md tell adopters to avoid it.
    expect(rawSection(configs)).toEqual({
      organizations: [{ name: 'demo-org', environments: ['env-a'] }],
    });
  });
});
