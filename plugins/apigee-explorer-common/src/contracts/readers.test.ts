import {
  MAX_DOCUMENT_BYTES,
  parseDesiredState,
  parseSpaces,
  SCHEMA_VERSION,
  SUPPORTED_SCHEMA_MAJOR,
  SUPPORTED_SCHEMA_MINOR,
} from './index';
import { example, exampleText } from './testExamples';

// The two readers share their envelope (size bound, JSON, schemaVersion, unknown-property tolerance); the cases
// run against both documents.
const documents = [
  {
    name: 'spaces',
    parse: parseSpaces,
    base: () => example('valid', 'spaces.minimal.json'),
    identityKey: 'spaces',
  },
  {
    name: 'desired-state',
    parse: parseDesiredState,
    base: () => example('valid', 'desired-state.minimal.json'),
    identityKey: 'organization',
  },
] as const;

describe('contract constants', () => {
  it('write schemaVersion 1.1, major 1, with a 10 MB bound', () => {
    expect(SCHEMA_VERSION).toBe('1.1');
    expect(SUPPORTED_SCHEMA_MINOR).toBe(1);
    expect(SUPPORTED_SCHEMA_MAJOR).toBe(1);
    expect(MAX_DOCUMENT_BYTES).toBe(10 * 1024 * 1024);
  });
});

describe.each(documents)(
  '$name reader envelope',
  ({ name, parse, base, identityKey }) => {
    it('accepts a valid document given as an object or as its text', () => {
      const doc = base();
      const fromObject = parse(doc);
      const fromText = parse(JSON.stringify(doc));
      expect(fromObject).toEqual({ ok: true, data: doc, warnings: [] });
      expect(fromText).toEqual(fromObject);
    });

    it.each([
      // The reader never looks at the value: an address that is no longer the `$id` reads the same.
      ['a former `$id`', 'https://old.example.com/schemas/v1/'],
      [
        'the current `$id`',
        'https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/schemas/v1/',
      ],
    ])('reads a document that names %s in `$schema`', (_label, idBase) => {
      const doc = { $schema: `${idBase}${name}.schema.json`, ...base() };
      expect(parse(doc)).toEqual({ ok: true, data: doc, warnings: [] });
    });

    it.each([
      ['text that is not JSON', '{ not json'],
      ['an empty text', ''],
    ])('refuses %s, with no partial result', (_label, text) => {
      const result = parse(text);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].path).toBe('');
      expect(result.errors[0].message).toContain('not valid JSON');
      expect('data' in result).toBe(false);
    });

    it.each([
      ['null', null],
      ['an array', []],
      ['a string', 'x'],
    ])('refuses a root that is %s', (_label, value) => {
      const result = parse(value);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.errors[0].path).toBe('');
    });

    it('refuses a text over the size bound, counted in bytes, before parsing it', () => {
      const text = JSON.stringify(base());
      const tooSmall = parse(text, { maxBytes: text.length - 1 });
      expect(tooSmall.ok).toBe(false);
      if (tooSmall.ok) return;
      expect(tooSmall.errors[0].message).toContain('larger than');
      // exactly at the bound is accepted
      expect(parse(text, { maxBytes: text.length }).ok).toBe(true);
      // UTF-8 bytes, not characters: "€" is three bytes
      const wide = '{"x":"€€€"}';
      const result = parse(wide, { maxBytes: wide.length + 5 });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.errors[0].message).toContain('larger than');
    });

    it('refuses a missing, non-string or malformed schemaVersion and names the supported versions', () => {
      for (const value of [
        undefined,
        1,
        1.0,
        null,
        '',
        'v1',
        '1',
        '1.',
        '1.x',
        '01.0',
      ]) {
        const doc = base();
        if (value === undefined) delete doc.schemaVersion;
        else doc.schemaVersion = value;
        const result = parse(doc);
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].path).toBe('/schemaVersion');
        expect(result.errors[0].message).toContain('supported');
        expect(result.errors[0].message).toContain('1.0');
      }
    });

    it('refuses an unsupported major and loads nothing', () => {
      for (const version of ['0.9', '2.0', '10.0']) {
        const doc = base();
        doc.schemaVersion = version;
        const result = parse(doc);
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].path).toBe('/schemaVersion');
        expect(result.errors[0].message).toContain(`"${version}"`);
        expect(result.errors[0].message).toContain('supported');
      }
    });

    it('refuses an unknown property of the current version, with its JSON pointer', () => {
      const doc = base();
      doc.surprise = true;
      const result = parse(doc);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.errors.map(e => e.path)).toEqual(['/surprise']);
    });

    it('ignores unknown properties at a higher minor, with one warning per property, and keeps the rest', () => {
      const doc = base();
      doc.schemaVersion = '1.9';
      doc.surprise = { deep: 1 };
      const result = parse(doc);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.warnings.map(w => w.path)).toEqual(['/surprise']);
      expect(result.warnings[0].message).toContain('1.9');
      expect(result.warnings[0].message).toContain('ignored');
      expect('surprise' in (result.data as object)).toBe(false);
      expect((result.data as { schemaVersion: string }).schemaVersion).toBe(
        '1.9',
      );
    });

    it('does not tolerate unknown properties when the document has errors of another kind', () => {
      const doc = base();
      doc.schemaVersion = '1.9';
      doc.surprise = true;
      delete doc[identityKey];
      const result = parse(doc);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.errors.every(e => e.path !== '/surprise')).toBe(true);
    });

    it('never lets an own "__proto__" key reach the prototype of the result', () => {
      const text = JSON.stringify({ ...base(), schemaVersion: '1.9' });
      // JSON.parse keeps "__proto__" as an own property, the way a hostile document would arrive.
      const doc = JSON.parse(`{"__proto__":{"polluted":true},${text.slice(1)}`);
      const result = parse(doc);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(Object.getPrototypeOf(result.data)).toBe(Object.prototype);
      expect(({} as any).polluted).toBeUndefined();
      expect(
        Object.prototype.hasOwnProperty.call(result.data, '__proto__'),
      ).toBe(false);
    });
  },
);

describe('parseSpaces', () => {
  it('parses the minimal and the full example', () => {
    for (const name of ['spaces.minimal.json', 'spaces.full.json']) {
      const result = parseSpaces(exampleText('valid', name));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.warnings).toEqual([]);
    }
  });

  it('types the data: ids, owner, proxies and exception class', () => {
    const result = parseSpaces(exampleText('valid', 'spaces.full.json'));
    if (!result.ok) throw new Error('expected a valid document');
    const first = result.data.spaces[0];
    expect(first.id).toBe('space-a');
    expect(first.proxies?.[1]).toEqual({
      name: 'proxy-batch-a',
      lifecycleException: 'batch',
    });
    expect(first.proxyPatterns).toEqual(['team-a-*']);
  });

  it('refuses a duplicate Space id and names both occurrences', () => {
    const result = parseSpaces(
      example('invalid', 'semantic', 'spaces.duplicate-space-id.json'),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].path).toBe('/spaces/1/id');
    expect(result.errors[0].related).toEqual(['/spaces/0/id']);
    // the message cites paths and never echoes a name from the document
    expect(result.errors[0].message).not.toContain('space-a');
    expect(result.errors[0].message).toContain('/spaces/0/id');
  });

  it('names every occurrence of an id used three times', () => {
    const doc = example('valid', 'spaces.minimal.json');
    const space = doc.spaces[0];
    doc.spaces = [space, { ...space }, { ...space }];
    const result = parseSpaces(doc);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map(e => e.path)).toEqual([
      '/spaces/1/id',
      '/spaces/2/id',
    ]);
    expect(result.errors.every(e => e.related?.[0] === '/spaces/0/id')).toBe(
      true,
    );
  });

  it("accepts a proxy named in two Spaces: the conflict is the resolver's to report", () => {
    const doc = example('valid', 'spaces.full.json');
    doc.spaces[1].proxies = [{ name: 'proxy-a' }];
    const result = parseSpaces(doc);
    expect(result.ok).toBe(true);
  });

  it('refuses Space ids that differ only in case: catalog names are unique case-insensitively', () => {
    const doc = example('valid', 'spaces.minimal.json');
    doc.spaces.push({ ...doc.spaces[0], id: 'SPACE-a' });
    const result = parseSpaces(doc);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map(e => e.path)).toEqual(['/spaces/1/id']);
    expect(result.errors[0].related).toEqual(['/spaces/0/id']);
  });

  it.each([
    ['team-a', true],
    ['group:default/team-a', true],
    ['default/team-a', true],
    ['user:my.team_1', true],
    ['team--a', true],
    ['team-_a', true],
    ['group:my-ns/team-a', true],
    ['group:my--ns/team-a', true],
    ['group:my_ns/team-a', false],
    ['group:my.ns/team-a', false],
    ['group:-ns/team-a', false],
    ['', false],
    ['group:', false],
    [':team-a', false],
    ['group:default/team a', false],
    ['a/b/c', false],
    ['group:default/-team', false],
    ['group:default/team-', false],
    [`group:default/${'a'.repeat(64)}`, false],
    [`group:${'n'.repeat(64)}/team-a`, false],
    [`group:default/${'a'.repeat(63)}`, true],
  ])('owner entity reference %j is valid: %s', (owner, valid) => {
    const doc = example('valid', 'spaces.minimal.json');
    doc.spaces[0].owner = owner;
    const result = parseSpaces(doc);
    expect(result.ok).toBe(valid);
    const errorPaths = result.ok ? [] : result.errors.map(e => e.path);
    expect(errorPaths).toEqual(valid ? [] : ['/spaces/0/owner']);
  });

  it('refuses an empty proxy pattern and an empty exception class', () => {
    const doc = example('valid', 'spaces.full.json');
    doc.spaces[0].proxyPatterns = [''];
    doc.spaces[0].proxies[1].lifecycleException = '';
    const result = parseSpaces(doc);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map(e => e.path).sort()).toEqual([
      '/spaces/0/proxies/1/lifecycleException',
      '/spaces/0/proxyPatterns/0',
    ]);
  });

  it('keeps `extensions` free-form and drops a "__proto__" key of it instead of setting a prototype', () => {
    const doc = JSON.parse(
      '{"schemaVersion":"1.0","spaces":[],"extensions":{"__proto__":{"polluted":true},"mine":1}}',
    );
    const result = parseSpaces(doc);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.data.extensions!)).toEqual(['mine']);
    expect((result.data.extensions as any).polluted).toBeUndefined();
  });

  it('escapes "/" and "~" in the pointer of a property name', () => {
    const doc = example('valid', 'spaces.minimal.json');
    doc['a/b~c'] = 1;
    const result = parseSpaces(doc);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0].path).toBe('/a~1b~0c');
  });
});

describe('parseDesiredState', () => {
  it('parses the minimal and the full example', () => {
    for (const name of [
      'desired-state.minimal.json',
      'desired-state.full.json',
    ]) {
      const result = parseDesiredState(exampleText('valid', name));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.warnings).toEqual([]);
    }
  });

  it('accepts an environment that declares nothing but its name, and no environment-scoped array at all', () => {
    const doc = example('valid', 'desired-state.minimal.json');
    doc.environments = [{ name: 'env-a' }];
    delete doc.keyValueMaps;
    expect(parseDesiredState(doc).ok).toBe(true);
  });

  it('accepts a proxy with its name only: revision is not managed, not required', () => {
    const doc = example('valid', 'desired-state.minimal.json');
    doc.environments[0].proxies = [{ name: 'proxy-a' }];
    expect(parseDesiredState(doc).ok).toBe(true);
  });

  it('refuses an environment listed twice and names both occurrences', () => {
    const result = parseDesiredState(
      example(
        'invalid',
        'semantic',
        'desired-state.duplicate-environment.json',
      ),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].path).toBe('/environments/1/name');
    expect(result.errors[0].related).toEqual(['/environments/0/name']);
    expect(result.errors[0].message).not.toContain('env-a');
    expect(result.errors[0].message).toContain('/environments/0/name');
  });

  it('accepts the same proxy name in two environments', () => {
    const doc = example('valid', 'desired-state.full.json');
    expect(doc.environments[0].proxies[0].name).toBe(
      doc.environments[1].proxies[0].name,
    );
    expect(parseDesiredState(doc).ok).toBe(true);
  });

  it.each([
    ['port', 0],
    ['port', 65536],
    ['port', 443.5],
    ['port', '443'],
    ['enabled', 'true'],
    ['protocol', 1],
    ['host', ''],
  ])('refuses target server %s = %j', (key, value) => {
    const doc = example('valid', 'desired-state.minimal.json');
    doc.environments[0].targetServers[0][key] = value;
    const result = parseDesiredState(doc);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0].path).toBe(
      `/environments/0/targetServers/0/${key}`,
    );
  });

  it('accepts ports 1 and 65535', () => {
    for (const port of [1, 65535]) {
      const doc = example('valid', 'desired-state.minimal.json');
      doc.environments[0].targetServers[0].port = port;
      expect(parseDesiredState(doc).ok).toBe(true);
    }
  });

  it('refuses a hook point that is not one of the four of the platform', () => {
    const doc = example('valid', 'desired-state.full.json');
    doc.environments[0].flowHooks[0].point = 'PreFlowHook';
    const result = parseDesiredState(doc);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0].path).toBe('/environments/0/flowHooks/0/point');
  });

  it('refuses a sourceUrl that is not http or https', () => {
    for (const url of [
      // concatenated: the lint rule no-script-url would flag the literal
      `${'java'}script:alert(1)`,
      'ftp://example.com/x',
      'example.com/x',
      '',
      'https://#',
      'https://:443',
      'https://:443/path',
      'https://\\#',
      'https://[]/path',
      'https://[2001:db8::1]/repo',
      'https://bad_host.example/x',
      'https://-bad.example/x',
      'https://example.com:999999/x',
      'https://?x=1',
      'https:///path',
      'https://@host/x',
      'https://exa mple.com/x',
    ]) {
      const doc = example('valid', 'desired-state.full.json');
      doc.environments[0].proxies[0].sourceUrl = url;
      const result = parseDesiredState(doc);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.errors[0].path).toBe('/environments/0/proxies/0/sourceUrl');
    }
  });

  it.each([
    '2026-01-15T03:00:00Z',
    '2026-01-15T03:00:00.250+01:00',
    '2026-01-15T03:00:00-05:30',
  ])('accepts the RFC 3339 timestamp %s', generatedAt => {
    const doc = example('valid', 'desired-state.minimal.json');
    doc.generatedAt = generatedAt;
    expect(parseDesiredState(doc).ok).toBe(true);
  });

  it.each([
    'yesterday',
    '2026-01-15',
    '2026-01-15 03:00:00Z',
    '2026-02-30T03:00:00Z',
    '2026-01-15T03:00:00',
  ])('refuses the timestamp %s', generatedAt => {
    const doc = example('valid', 'desired-state.minimal.json');
    doc.generatedAt = generatedAt;
    const result = parseDesiredState(doc);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0].path).toBe('/generatedAt');
  });

  it('tolerates an unknown nested property at a higher minor and names its full pointer', () => {
    const doc = example('valid', 'desired-state.full.json');
    doc.schemaVersion = '1.4';
    doc.environments[0].targetServers[0].tls.futureKnob = 1;
    doc.environments[1].futureList = [];
    const result = parseDesiredState(doc);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings.map(w => w.path).sort()).toEqual([
      '/environments/0/targetServers/0/tls/futureKnob',
      '/environments/1/futureList',
    ]);
  });

  it('keeps a semantic error after unknown properties were set aside', () => {
    const doc = example(
      'invalid',
      'semantic',
      'desired-state.duplicate-environment.json',
    );
    doc.schemaVersion = '1.4';
    doc.futureKnob = 1;
    const result = parseDesiredState(doc);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map(e => e.path)).toEqual(['/environments/1/name']);
  });
});

describe('parseDesiredState: duplicates inside one environment', () => {
  const cases: Array<[string, (doc: any) => void, string]> = [
    [
      'proxy name',
      d => d.environments[0].proxies.push({ name: 'proxy-a' }),
      '/environments/0/proxies/1/name',
    ],
    [
      'shared flow name',
      d => d.environments[0].sharedFlows.push({ name: 'shared-flow-a' }),
      '/environments/0/sharedFlows/1/name',
    ],
    [
      'target server name',
      d => d.environments[0].targetServers.push({ name: 'target-a' }),
      '/environments/0/targetServers/1/name',
    ],
    [
      'key value map name (environment)',
      d => d.environments[0].keyValueMaps.push({ name: 'env-settings' }),
      '/environments/0/keyValueMaps/1/name',
    ],
    [
      'key value map name (organization)',
      d => d.keyValueMaps.push({ name: 'org-settings' }),
      '/keyValueMaps/1/name',
    ],
    [
      'key value map name (proxy)',
      d =>
        d.environments[0].proxies[0].keyValueMaps.push({
          name: 'proxy-a-settings',
        }),
      '/environments/0/proxies/0/keyValueMaps/1/name',
    ],
    [
      'flow hook point',
      d => d.environments[0].flowHooks.push({ point: 'PreProxyFlowHook' }),
      '/environments/0/flowHooks/2/point',
    ],
  ];

  it.each(cases)(
    'refuses a duplicate %s and names both paths',
    (_n, mutate, second) => {
      const doc = example('valid', 'desired-state.full.json');
      mutate(doc);
      const result = parseDesiredState(doc);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.errors.map(e => e.path)).toEqual([second]);
      expect(result.errors[0].related).toHaveLength(1);
      expect(result.errors[0].message).toContain(result.errors[0].related![0]);
    },
  );

  it('compares names exactly: a different case is another resource (Apigee names are case sensitive)', () => {
    const doc = example('valid', 'desired-state.full.json');
    doc.environments[0].proxies.push({ name: 'PROXY-A' });
    expect(parseDesiredState(doc).ok).toBe(true);
  });

  it('never echoes a name from the document, however long', () => {
    const doc = example('valid', 'desired-state.full.json');
    const long = 'n'.repeat(5000);
    doc.environments[0].proxies = [{ name: long }, { name: long }];
    doc.environments[1].name = doc.environments[0].name;
    const result = parseDesiredState(doc);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.length).toBe(2);
    for (const e of result.errors) {
      expect(e.message.length).toBeLessThan(300);
      expect(e.message).not.toContain('nnnnn');
    }
  });

  it('defines a flow hook declared without sharedFlow: its attachment is not managed', () => {
    const doc = example('valid', 'desired-state.minimal.json');
    doc.environments[0].flowHooks = [{ point: 'PreProxyFlowHook' }];
    expect(parseDesiredState(doc).ok).toBe(true);
  });
});

describe('parseDesiredState: unknown enum values of a newer minor', () => {
  it('sets aside an unknown coverage resource type with a warning', () => {
    const doc = example('valid', 'desired-state.full.json');
    doc.schemaVersion = '1.3';
    doc.coverage.resourceTypes = ['proxy', 'futureKind', 'flowHook'];
    const result = parseDesiredState(doc);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.coverage?.resourceTypes).toEqual(['proxy', 'flowHook']);
    expect(result.warnings.map(w => w.path)).toEqual([
      '/coverage/resourceTypes/1',
    ]);
    expect(result.warnings[0].message).toContain('unknown value ignored');
    expect(result.warnings[0].message).not.toContain('futureKind');
  });

  it('sets aside a flow hook whose point is unknown, and keeps the others', () => {
    const doc = example('valid', 'desired-state.full.json');
    doc.schemaVersion = '1.3';
    doc.environments[0].flowHooks.push(
      { point: 'FutureHook' },
      { point: 'FutureHook' },
    );
    const result = parseDesiredState(doc);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.environments[0].flowHooks).toHaveLength(2);
    expect(result.warnings.map(w => w.path).sort()).toEqual([
      '/environments/0/flowHooks/2/point',
      '/environments/0/flowHooks/3/point',
    ]);
  });

  it('still refuses the same values at the current minor', () => {
    const a = example('valid', 'desired-state.full.json');
    a.coverage.resourceTypes = ['futureKind'];
    const b = example('valid', 'desired-state.full.json');
    b.environments[0].flowHooks[0].point = 'FutureHook';
    expect(parseDesiredState(a).ok).toBe(false);
    expect(parseDesiredState(b).ok).toBe(false);
  });

  it('does not tolerate a wrong type, only an unknown value', () => {
    const doc = example('valid', 'desired-state.full.json');
    doc.schemaVersion = '1.3';
    doc.coverage.resourceTypes = [1];
    const result = parseDesiredState(doc);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map(e => e.path)).toEqual([
      '/coverage/resourceTypes/0',
    ]);
  });

  it('reports the real errors after the unknown values were set aside', () => {
    const doc = example('valid', 'desired-state.full.json');
    doc.schemaVersion = '1.3';
    doc.coverage.resourceTypes = ['futureKind'];
    doc.environments[0].targetServers[0].port = 0;
    const result = parseDesiredState(doc);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map(e => e.path)).toEqual([
      '/environments/0/targetServers/0/port',
    ]);
  });
});

describe('sourceUrl and the envelope, round 2', () => {
  it.each([
    'https://example.com',
    'https://example.com/path',
    'http://example.com:8080/x?y=1#z',
    'https://scm.example.com/a/b/blob/main/p.yaml',
    'https://192.0.2.1:8443/repo',
    'https://git-scm.example.com:65535/x',
  ])('accepts the link %s', url => {
    const doc = example('valid', 'desired-state.full.json');
    doc.environments[0].proxies[0].sourceUrl = url;
    expect(parseDesiredState(doc).ok).toBe(true);
  });

  it('counts an unpaired high surrogate as 3 bytes, so it cannot slip under the bound', () => {
    // "\uD800" followed by "\u0800": the second unit is not a low surrogate, each unit is 3 bytes in UTF-8.
    const text = `{"schemaVersion":"1.0","spaces":[],"extensions":{"x":"${'\uD800\u0800'.repeat(
      10,
    )}"}}`;
    const bytes = new TextEncoder().encode(text).length;
    const result = parseSpaces(text, { maxBytes: bytes - 1 });
    expect(result.ok).toBe(false);
    expect(parseSpaces(text, { maxBytes: bytes }).ok).toBe(true);
  });

  it('counts a real surrogate pair as 4 bytes', () => {
    const text = `{"schemaVersion":"1.0","spaces":[],"extensions":{"x":"😀"}}`;
    const bytes = new TextEncoder().encode(text).length;
    expect(parseSpaces(text, { maxBytes: bytes }).ok).toBe(true);
    expect(parseSpaces(text, { maxBytes: bytes - 1 }).ok).toBe(false);
  });

  it('sets aside many unknown values of one array in order, keeping the rest', () => {
    const doc = example('valid', 'desired-state.full.json');
    doc.schemaVersion = '1.2';
    const n = 20000;
    doc.coverage.resourceTypes = [
      ...Array(n).fill('x'),
      ...Array(n).fill('proxy'),
    ];
    doc.coverage.resourceTypes[n + 1] = 'flowHook';
    const result = parseDesiredState(doc);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const kept = result.data.coverage!.resourceTypes!;
    expect(kept).toHaveLength(n);
    expect(kept[0]).toBe('proxy');
    expect(kept[1]).toBe('flowHook');
    expect(result.warnings).toHaveLength(n);
  });

  it('reports a second-pass error at the index of the submitted document', () => {
    const doc = example('valid', 'desired-state.full.json');
    doc.schemaVersion = '1.2';
    doc.environments[0].flowHooks = [
      { point: 'FutureHook', sharedFlow: 'flow-a' },
      { point: 'PreProxyFlowHook', sharedFlow: 42 },
    ];
    const result = parseDesiredState(doc);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map(e => e.path)).toEqual([
      '/environments/0/flowHooks/1/sharedFlow',
    ]);
  });

  it('maps the related path of a duplicate found after cleanup to the submitted document', () => {
    const doc = example('valid', 'desired-state.minimal.json');
    doc.schemaVersion = '1.2';
    doc.coverage = { resourceTypes: ['futureKind', 'proxy', 'x', 'proxy'] };
    doc.environments[0].flowHooks = [
      { point: 'FutureHook' },
      { point: 'PreProxyFlowHook' },
      { point: 'PreProxyFlowHook' },
    ];
    const result = parseDesiredState(doc);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0].path).toBe('/environments/0/flowHooks/2/point');
    expect(result.errors[0].related).toEqual([
      '/environments/0/flowHooks/1/point',
    ]);
    expect(result.errors[0].message).toContain(
      '/environments/0/flowHooks/1/point',
    );
  });
});

describe('parseSpaces: allowedEnvironments (schema 1.1)', () => {
  const withList = (list: unknown, schemaVersion = '1.1') => {
    const doc = example('valid', 'spaces.minimal.json');
    doc.schemaVersion = schemaVersion;
    doc.spaces[0].allowedEnvironments = list;
    return doc;
  };

  it('keeps the list, and leaves a 1.0 document without one as it was', () => {
    const result = parseSpaces(withList(['env-a', 'env-b']));
    expect(result.ok && result.data.spaces[0].allowedEnvironments).toEqual([
      'env-a',
      'env-b',
    ]);
    const old = example('valid', 'spaces.minimal.json');
    expect(old.schemaVersion).toBe('1.0');
    expect(parseSpaces(old)).toEqual({ ok: true, data: old, warnings: [] });
  });

  it.each([
    ['an empty list', [], '/spaces/0/allowedEnvironments'],
    ['an empty name', [''], '/spaces/0/allowedEnvironments/0'],
    [
      'a name listed twice',
      ['env-a', 'env-a'],
      '/spaces/0/allowedEnvironments/1',
    ],
  ])('refuses %s', (_label, list, pointer) => {
    const result = parseSpaces(withList(list));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map(e => e.path)).toEqual([pointer]);
  });

  it('keeps two names that differ only in case: Apigee names are case-sensitive', () => {
    expect(parseSpaces(withList(['env-a', 'ENV-A'])).ok).toBe(true);
  });
});
