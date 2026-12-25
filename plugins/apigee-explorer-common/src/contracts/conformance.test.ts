import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import fs from 'node:fs';
import path from 'node:path';
import { parseDesiredState, parseSpaces } from './index';
import {
  exampleNames,
  exampleText,
  EXAMPLES_DIR,
  SCHEMAS_DIR,
} from './testExamples';

// Every committed example is judged twice, by the Zod reader and by an independent JSON Schema validator (Ajv)
// loaded with the COMMITTED schema file, and the verdicts must agree (ADR 0002 section 4). The committed file, not
// the generator, is what adopters read.
const ajv = addFormats(new Ajv2020({ strict: true, allErrors: true }));
const validators = {
  spaces: ajv.compile(
    JSON.parse(
      fs.readFileSync(path.join(SCHEMAS_DIR, 'spaces.schema.json'), 'utf8'),
    ),
  ),
  'desired-state': ajv.compile(
    JSON.parse(
      fs.readFileSync(
        path.join(SCHEMAS_DIR, 'desired-state.schema.json'),
        'utf8',
      ),
    ),
  ),
};
const readers = { spaces: parseSpaces, 'desired-state': parseDesiredState };
type Kind = keyof typeof validators;

function kindOf(file: string): Kind {
  if (file.startsWith('spaces.')) return 'spaces';
  if (file.startsWith('desired-state.')) return 'desired-state';
  throw new Error(
    `example ${file} must start with "spaces." or "desired-state."`,
  );
}

// The JSON pointer the Zod error must name, one entry per file of invalid/schema (the files are JSON documents with
// no room for a comment, and the schemas reject unknown properties).
const expectedPath: Record<string, string> = {
  'spaces.missing-schemaVersion.json': '/schemaVersion',
  'spaces.missing-spaces.json': '/spaces',
  'spaces.missing-space-id.json': '/spaces/0/id',
  'spaces.missing-space-title.json': '/spaces/0/title',
  'spaces.missing-space-owner.json': '/spaces/0/owner',
  'spaces.missing-proxy-name.json': '/spaces/0/proxies/0/name',
  'spaces.unknown-property.json': '/spaces/0/titel',
  'spaces.wrong-type-proxies.json': '/spaces/0/proxies',
  'spaces.empty-allowed-environments.json': '/spaces/0/allowedEnvironments',
  'spaces.empty-allowed-environment-name.json':
    '/spaces/0/allowedEnvironments/0',
  'spaces.duplicate-allowed-environment.json':
    '/spaces/0/allowedEnvironments/1',
  'spaces.bad-owner-ref.json': '/spaces/0/owner',
  'spaces.bad-space-id.json': '/spaces/0/id',
  'spaces.bad-pattern-question-mark.json': '/spaces/0/proxyPatterns/1',
  'spaces.bad-pattern-double-star.json': '/spaces/0/proxyPatterns/1',
  'spaces.bad-pattern-bare-star.json': '/spaces/0/proxyPatterns/1',
  'spaces.bad-pattern-whitespace.json': '/spaces/0/proxyPatterns/1',
  'spaces.bad-pattern-too-long.json': '/spaces/0/proxyPatterns/1',
  'spaces.bad-pattern-zero-width-space.json': '/spaces/0/proxyPatterns/1',
  'spaces.unsupported-major.json': '/schemaVersion',
  'spaces.bad-version-format.json': '/schemaVersion',
  'desired-state.missing-schemaVersion.json': '/schemaVersion',
  'desired-state.missing-generatedAt.json': '/generatedAt',
  'desired-state.missing-generator.json': '/generator',
  'desired-state.missing-organization.json': '/organization',
  'desired-state.missing-environments.json': '/environments',
  'desired-state.missing-api-product-name.json': '/apiProducts/0/name',
  'desired-state.missing-environment-name.json': '/environments/0/name',
  'desired-state.missing-proxy-name.json': '/environments/0/proxies/0/name',
  'desired-state.missing-shared-flow-name.json':
    '/environments/0/sharedFlows/0/name',
  'desired-state.missing-target-server-name.json':
    '/environments/0/targetServers/0/name',
  'desired-state.missing-flow-hook-point.json':
    '/environments/0/flowHooks/0/point',
  'desired-state.missing-organization-kvm-name.json': '/keyValueMaps/0/name',
  'desired-state.missing-environment-kvm-name.json':
    '/environments/0/keyValueMaps/0/name',
  'desired-state.missing-proxy-kvm-name.json':
    '/environments/0/proxies/0/keyValueMaps/0/name',
  'desired-state.unknown-property.json':
    '/environments/0/targetServers/0/tls/enforced',
  'desired-state.wrong-type-port.json': '/environments/0/targetServers/0/port',
  'desired-state.port-out-of-range.json':
    '/environments/0/targetServers/0/port',
  'desired-state.unknown-hook-point.json': '/environments/0/flowHooks/0/point',
  'desired-state.bad-source-url.json': '/environments/0/proxies/0/sourceUrl',
  'desired-state.source-url-without-host.json':
    '/environments/0/proxies/0/sourceUrl',
  'desired-state.source-url-port-only.json':
    '/environments/0/proxies/0/sourceUrl',
  'desired-state.source-url-backslash-host.json':
    '/environments/0/proxies/0/sourceUrl',
  'desired-state.source-url-empty-ipv6.json':
    '/environments/0/proxies/0/sourceUrl',
  'desired-state.bad-generated-at.json': '/generatedAt',
  'desired-state.unsupported-major.json': '/schemaVersion',
};

describe('examples folder', () => {
  it('holds exactly a minimal and a full valid example per document', () => {
    expect(exampleNames('valid')).toEqual([
      'desired-state.full.json',
      'desired-state.minimal.json',
      'spaces.full.json',
      'spaces.minimal.json',
    ]);
  });

  it('lists the expected pointer of every invalid/schema example, and no stale entry', () => {
    expect(exampleNames('invalid', 'schema')).toEqual(
      Object.keys(expectedPath).sort(),
    );
  });

  it('holds one invalid example per cross-field rule of ADR 0002 section 7', () => {
    expect(exampleNames('invalid', 'semantic')).toEqual([
      'desired-state.duplicate-api-product-name.json',
      'desired-state.duplicate-environment.json',
      'desired-state.duplicate-flow-hook-point.json',
      'desired-state.duplicate-key-value-map-name.json',
      'desired-state.duplicate-proxy-name.json',
      'desired-state.duplicate-shared-flow-name.json',
      'desired-state.duplicate-target-server-name.json',
      'spaces.duplicate-space-id-case.json',
      'spaces.duplicate-space-id.json',
    ]);
  });

  it('has a missing-identity example for every required field of both schemas', () => {
    const required = (schema: any, at: string[] = []): string[] => {
      const found: string[] = [];
      const walk = (s: any, trail: string[]) => {
        for (const key of s.required ?? [])
          found.push([...trail, key].join('/'));
        for (const [key, child] of Object.entries<any>(s.properties ?? {})) {
          walk(child.type === 'array' ? child.items ?? {} : child, [
            ...trail,
            key + (child.type === 'array' ? '/0' : ''),
          ]);
        }
      };
      walk(schema, at);
      return found;
    };
    for (const kind of Object.keys(validators) as Kind[]) {
      const schema = JSON.parse(
        fs.readFileSync(path.join(SCHEMAS_DIR, `${kind}.schema.json`), 'utf8'),
      );
      const pointers = required(schema).map(p => `/${p}`);
      const covered = Object.entries(expectedPath)
        .filter(([file]) => file.startsWith(`${kind}.missing-`))
        .map(([, p]) => p);
      expect(covered.sort()).toEqual(pointers.sort());
    }
  });
});

describe('valid examples', () => {
  it.each(exampleNames('valid'))(
    '%s is accepted by the Zod reader and by the JSON Schema',
    file => {
      const kind = kindOf(file);
      const doc = JSON.parse(exampleText('valid', file));
      const validate = validators[kind];
      expect([file, validate(doc), validate.errors]).toEqual([
        file,
        true,
        null,
      ]);
      const result = readers[kind](exampleText('valid', file));
      expect(result).toEqual({
        ok: true,
        data: expect.anything(),
        warnings: [],
      });
    },
  );

  it('the minimal desired state declares the core set only', () => {
    const doc = JSON.parse(exampleText('valid', 'desired-state.minimal.json'));
    const env = doc.environments[0];
    expect(Object.keys(env).sort()).toEqual([
      'keyValueMaps',
      'name',
      'proxies',
      'sharedFlows',
      'targetServers',
    ]);
    expect(Object.keys(env.targetServers[0].tls)).toEqual(['enabled']);
    expect(doc.source).toBeUndefined();
    expect(doc.coverage).toBeUndefined();
  });

  it('the full desired state declares every compared attribute', () => {
    const doc = JSON.parse(exampleText('valid', 'desired-state.full.json'));
    const server = doc.environments[0].targetServers[0];
    expect(Object.keys(server).sort()).toEqual(
      ['enabled', 'host', 'name', 'port', 'protocol', 'tls'].sort(),
    );
    expect(Object.keys(server.tls).sort()).toEqual(
      [
        'ciphers',
        'clientAuthEnabled',
        'commonName',
        'enabled',
        'enforce',
        'ignoreValidationErrors',
        'keyAlias',
        'keyStore',
        'protocols',
        'trustStore',
      ].sort(),
    );
    expect(Object.keys(server.tls.commonName).sort()).toEqual([
      'value',
      'wildcardMatch',
    ]);
    const hooks = doc.environments[0].flowHooks;
    expect(hooks.some((h: any) => h.sharedFlow)).toBe(true);
    expect(doc.environments[0].proxies[0].sourceUrl).toBeDefined();
    expect(Object.keys(doc.apiProducts[0]).sort()).toEqual([
      'approvalType',
      'displayName',
      'environments',
      'name',
      'proxies',
      'quota',
    ]);
    expect(Object.keys(doc.apiProducts[0].quota).sort()).toEqual([
      'interval',
      'limit',
      'timeUnit',
    ]);
  });
});

describe('invalid/schema examples', () => {
  it.each(exampleNames('invalid', 'schema'))(
    '%s is rejected by both, and the Zod error names the expected path',
    file => {
      const kind = kindOf(file);
      const doc = JSON.parse(exampleText('invalid', 'schema', file));
      expect([file, validators[kind](doc)]).toEqual([file, false]);
      const result = readers[kind](exampleText('invalid', 'schema', file));
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.errors.map(e => e.path)).toContain(expectedPath[file]);
    },
  );
});

describe('invalid/semantic examples', () => {
  it.each(exampleNames('invalid', 'semantic'))(
    '%s is accepted by the JSON Schema and rejected by the Zod reader with both paths',
    file => {
      const kind = kindOf(file);
      const doc = JSON.parse(exampleText('invalid', 'semantic', file));
      expect([file, validators[kind](doc), validators[kind].errors]).toEqual([
        file,
        true,
        null,
      ]);
      const result = readers[kind](exampleText('invalid', 'semantic', file));
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].related).toHaveLength(1);
      expect(result.errors[0].message).toContain(result.errors[0].related![0]);
    },
  );
});

describe('schemas README', () => {
  const readme = fs.readFileSync(path.join(SCHEMAS_DIR, 'README.md'), 'utf8');

  it('lists the rules not expressible in JSON Schema as enforced by the CLI', () => {
    expect(readme).toContain(
      'not expressible in JSON Schema, enforced by the CLI',
    );
    expect(readme).toContain('duplicate Space id');
    expect(readme).toContain('environment listed twice');
    expect(readme).toContain('case-insensitive');
    for (const rule of [
      'proxy name',
      'API product name',
      'shared flow name',
      'target server name',
      'key value map name',
      'flow hook point',
    ]) {
      expect(readme).toContain(`duplicate ${rule}`);
    }
  });

  it('refers to every example file', () => {
    for (const dir of [
      ['valid'],
      ['invalid', 'schema'],
      ['invalid', 'semantic'],
    ]) {
      expect(fs.existsSync(path.join(EXAMPLES_DIR, ...dir))).toBe(true);
    }
    expect(readme).toContain('examples/valid/');
    expect(readme).toContain('examples/invalid/schema/');
    expect(readme).toContain('examples/invalid/semantic/');
  });

  it('maps every compared attribute to its Apigee API field and gives the reference URL', () => {
    for (const apigeeField of [
      'isEnabled',
      'sSLInfo.enabled',
      'sSLInfo.clientAuthEnabled',
      'sSLInfo.ignoreValidationErrors',
      'sSLInfo.enforce',
      'sSLInfo.protocols',
      'sSLInfo.ciphers',
      'sSLInfo.keyStore',
      'sSLInfo.keyAlias',
      'sSLInfo.trustStore',
      'sSLInfo.commonName.value',
      'sSLInfo.commonName.wildcardMatch',
      'flowHookPoint',
      'sharedFlow',
    ]) {
      expect(readme).toContain(apigeeField);
    }
    expect(readme).toContain(
      'https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.targetservers',
    );
    expect(readme).toContain(
      'https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.flowhooks',
    );
  });
});
