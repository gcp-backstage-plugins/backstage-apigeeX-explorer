import fs from 'node:fs';
import path from 'node:path';
import {
  CONTRACT_SCHEMA_FILES,
  DESIRED_STATE_COMPARED_RESOURCES,
  generateContractSchemas,
} from './index';
import { SCHEMAS_DIR } from './testExamples';

type Json = any;

const generated = generateContractSchemas();
const spaces: Json = JSON.parse(generated[CONTRACT_SCHEMA_FILES.spaces]);
const desired: Json = JSON.parse(generated[CONTRACT_SCHEMA_FILES.desiredState]);

/** Every object schema of a tree, keyed by its path (`environments[].targetServers[].tls`). */
function objects(schema: Json, at = ''): Array<[string, Json]> {
  const found: Array<[string, Json]> = [];
  if (schema.type === 'object' && schema.properties) {
    found.push([at, schema]);
    for (const [key, child] of Object.entries<Json>(schema.properties)) {
      found.push(...objects(child, at ? `${at}.${key}` : key));
    }
  } else if (schema.type === 'array' && schema.items) {
    found.push(...objects(schema.items, `${at}[]`));
  }
  return found;
}

/** Every property of a tree (objects and leaves), keyed by its path. */
function properties(schema: Json, at = ''): Array<[string, Json]> {
  const found: Array<[string, Json]> = [];
  if (schema.type === 'object' && schema.properties) {
    for (const [key, child] of Object.entries<Json>(schema.properties)) {
      const here = at ? `${at}.${key}` : key;
      found.push([here, child], ...properties(child, here));
    }
  } else if (schema.type === 'array' && schema.items) {
    found.push(...properties(schema.items, `${at}[]`));
  }
  return found;
}

/** A leaf: a property that is not an object with declared properties (an array of scalars is a leaf). */
function leaves(schema: Json): string[] {
  return properties(schema)
    .filter(([, s]) => {
      if (s.type === 'object' && s.properties) return false;
      if (
        s.type === 'array' &&
        s.items?.type === 'object' &&
        s.items.properties
      )
        return false;
      return true;
    })
    .map(([p]) => p);
}

describe('generated JSON Schemas', () => {
  it.each([
    ['spaces', spaces, 'spaces.schema.json'],
    ['desired-state', desired, 'desired-state.schema.json'],
  ])(
    '%s has $schema 2020-12, $id with /v1/, a title and an object root',
    (name, schema, file) => {
      expect(schema.$schema).toBe(
        'https://json-schema.org/draft/2020-12/schema',
      );
      expect(schema.$id).toBe(
        `https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/schemas/v1/${file}`,
      );
      expect(schema.$id).toContain('/v1/');
      expect(typeof schema.title).toBe('string');
      expect(schema.title.length).toBeGreaterThan(0);
      expect(typeof schema.description).toBe('string');
      expect(schema.type).toBe('object');
      expect(Object.keys(schema)[0]).toBe('$schema');
      expect(name).toBeTruthy();
    },
  );

  it('names the two files as the committed contract', () => {
    expect(Object.keys(generated).sort()).toEqual([
      'desired-state.schema.json',
      'spaces.schema.json',
    ]);
  });

  it.each([
    ['spaces', spaces],
    ['desired-state', desired],
  ])(
    '%s: a description on every property, and no object accepts unknown properties',
    (_name, schema) => {
      const props = properties(schema);
      expect(props.length).toBeGreaterThan(5);
      for (const [at, s] of props) {
        expect([at, typeof s.description]).toEqual([at, 'string']);
        expect(s.description.trim().length).toBeGreaterThan(10);
      }
      for (const [at, s] of objects(schema)) {
        if (at.startsWith('extensions')) continue;
        expect([at, s.additionalProperties]).toEqual([at, false]);
      }
    },
  );

  it('keeps `extensions` as the one free-form place, on both documents', () => {
    for (const schema of [spaces, desired]) {
      expect(schema.properties.extensions.type).toBe('object');
      expect(schema.properties.extensions.additionalProperties).not.toBe(false);
    }
  });

  it('spaces: required holds only the identity fields', () => {
    const required: Record<string, string[]> = {};
    for (const [at, s] of objects(spaces)) required[at] = s.required ?? [];
    expect(required).toEqual({
      '': ['schemaVersion', 'spaces'],
      'spaces[]': ['id', 'title', 'owner'],
      'spaces[].proxies[]': ['name'],
    });
  });

  it('desired-state: required holds only the identity fields', () => {
    const required: Record<string, string[]> = {};
    for (const [at, s] of objects(desired)) required[at] = s.required ?? [];
    expect(required).toEqual({
      '': [
        'schemaVersion',
        'generatedAt',
        'generator',
        'organization',
        'environments',
      ],
      source: [],
      coverage: [],
      'keyValueMaps[]': ['name'],
      'environments[]': ['name'],
      'environments[].proxies[]': ['name'],
      'environments[].proxies[].keyValueMaps[]': ['name'],
      'environments[].sharedFlows[]': ['name'],
      'environments[].targetServers[]': ['name'],
      'environments[].targetServers[].tls': [],
      'environments[].targetServers[].tls.commonName': [],
      'environments[].flowHooks[]': ['point'],
      'environments[].keyValueMaps[]': ['name'],
      'apiProducts[]': ['name'],
      'apiProducts[].quota': [],
    });
  });

  it('desired-state: the leaf properties are exactly the compared attributes of ADR 0004 section 5', () => {
    // Hand-copied from the table of docs/adr/0004-drift-and-dormancy-engine.md section 5: the test fails if the
    // schema, the shared table of the drift engine or this list moves alone.
    const adrCompared = [
      'proxies[].revision',
      'proxies[].serviceAccount',
      'sharedFlows[].revision',
      'sharedFlows[].serviceAccount',
      'targetServers[].host',
      'targetServers[].port',
      'targetServers[].enabled',
      'targetServers[].protocol',
      'targetServers[].tls.enabled',
      'targetServers[].tls.clientAuthEnabled',
      'targetServers[].tls.ignoreValidationErrors',
      'targetServers[].tls.enforce',
      'targetServers[].tls.protocols',
      'targetServers[].tls.ciphers',
      'targetServers[].tls.keyStore',
      'targetServers[].tls.keyAlias',
      'targetServers[].tls.trustStore',
      'targetServers[].tls.commonName.value',
      'targetServers[].tls.commonName.wildcardMatch',
      'flowHooks[].sharedFlow',
    ].sort();
    // Identity of each resource (compared as presence) and the informational leaves.
    const identity = [
      'proxies[].name',
      'sharedFlows[].name',
      'targetServers[].name',
      'flowHooks[].point',
      'keyValueMaps[].name',
      'proxies[].keyValueMaps[].name',
    ];
    const informational = ['proxies[].sourceUrl'];

    const environment = desired.properties.environments.items;
    const envLeaves = leaves(environment).filter(l => l !== 'name');
    const comparedLeaves = envLeaves.filter(
      l => !identity.includes(l) && !informational.includes(l),
    );
    expect(comparedLeaves.sort()).toEqual(adrCompared);
    expect(
      envLeaves
        .filter(l => identity.includes(l) || informational.includes(l))
        .sort(),
    ).toEqual([...identity, ...informational].sort());

    // API products are declared at the organisation level (issue #127), compared behind a switch.
    const products = leaves(desired.properties.apiProducts.items);
    const adrProducts = [
      'approvalType',
      'displayName',
      'environments',
      'proxies',
      'quota.interval',
      'quota.limit',
      'quota.timeUnit',
    ];
    expect(products.filter(l => l !== 'name').sort()).toEqual(adrProducts);
    adrCompared.push(...adrProducts.map(a => `apiProducts[].${a}`));
    adrCompared.sort();
    identity.push('apiProducts[].name');

    // The table the drift engine shares says the same.
    const fromTable = Object.values(DESIRED_STATE_COMPARED_RESOURCES).flatMap(
      r => r.attributes.map(a => `${r.collection}[].${a}`),
    );
    expect(fromTable.sort()).toEqual(adrCompared);
    const identityFromTable = Object.values(
      DESIRED_STATE_COMPARED_RESOURCES,
    ).map(r => `${r.collection}[].${r.identity}`);
    for (const id of identityFromTable) expect(identity).toContain(id);
  });

  it('desired-state: every compared attribute says it is compared by exact match', () => {
    const byPath = new Map([
      ...properties(desired.properties.environments.items),
      ...properties(desired.properties.apiProducts.items).map(
        ([at, s]) => [`apiProducts[].${at}`, s] as [string, any],
      ),
    ]);
    const infos: string[] = [];
    for (const r of Object.values(DESIRED_STATE_COMPARED_RESOURCES)) {
      for (const a of r.attributes) {
        const found = byPath.get(`${r.collection}[].${a}`);
        expect(found).toBeDefined();
        expect([a, found.description]).toEqual([
          a,
          expect.stringContaining('exact match'),
        ]);
        infos.push(a);
      }
    }
    expect(infos.length).toBe(27);
  });

  it('desired-state: the lists say they are compared element by element, order included', () => {
    const tls =
      desired.properties.environments.items.properties.targetServers.items
        .properties.tls.properties;
    expect(tls.protocols.description).toContain('order included');
    expect(tls.ciphers.description).toContain('order included');
  });

  it('desired-state: coverage is described as informational and never suppressing a finding', () => {
    const description: string = desired.properties.coverage.description;
    expect(description).toContain('informational');
    expect(description).toMatch(/never (suppress|hide)/);
    for (const [, s] of properties(desired.properties.coverage)) {
      expect(s.description).not.toContain('exact match');
    }
  });

  it('desired-state: states that an omitted attribute or array is not managed', () => {
    expect(desired.description).toContain('not managed');
    expect(desired.description).toContain('unmanaged');
  });

  it('both documents list the cross-field rules enforced only by the reader', () => {
    expect(spaces.description).toContain('Not expressible in JSON Schema');
    expect(spaces.description).toContain('unique');
    expect(spaces.description).toContain('case-insensitive');
    expect(desired.description).toContain('proxy');
    expect(desired.description).toContain('flow hook');
    expect(desired.description).toContain('listed once');
    expect(desired.description).toContain('Not expressible in JSON Schema');
    expect(desired.description).toContain('environment');
  });

  it('schemaVersion is a pattern for major 1, not a constant', () => {
    for (const schema of [spaces, desired]) {
      const re = new RegExp(schema.properties.schemaVersion.pattern);
      expect(re.test('1.0')).toBe(true);
      expect(re.test('1.12')).toBe(true);
      expect(re.test('2.0')).toBe(false);
      expect(re.test('1')).toBe(false);
    }
  });

  it('is deterministic', () => {
    expect(generateContractSchemas()).toEqual(generated);
  });
});

describe('committed schemas', () => {
  it.each(Object.values(CONTRACT_SCHEMA_FILES))(
    '%s is up to date with the Zod contract',
    file => {
      const committed = fs.readFileSync(path.join(SCHEMAS_DIR, file), 'utf8');
      expect(committed).toBe(generated[file]);
    },
  );
});
