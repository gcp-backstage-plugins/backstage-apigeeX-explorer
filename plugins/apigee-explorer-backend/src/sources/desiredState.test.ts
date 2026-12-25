/** The desired-state loader (LOT-017): per organisation, on the real document source over files. */
import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import {
  ApigeeExplorerConfig,
  readApigeeExplorerConfig,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { apigeeExplorerPlugin } from '../plugin';
import { createDesiredStateSource } from './desiredState';

const NOW = new Date('2026-03-10T12:00:00.000Z');
const hoursBefore = (h: number) =>
  new Date(NOW.getTime() - h * 3_600_000).toISOString();

const document = (organization: string, generatedAt: string) => ({
  schemaVersion: '1.1',
  organization,
  generatedAt,
  generator: 'ci',
  environments: [{ name: 'env-a', proxies: [{ name: 'a-api' }] }],
});

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function directory() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desired-'));
  dirs.push(dir);
  return dir;
}
const write = (dir: string, name: string, content: unknown) =>
  fs.writeFileSync(
    path.join(dir, name),
    typeof content === 'string' ? content : JSON.stringify(content),
  );

function settings(raw: object): ApigeeExplorerConfig {
  const result = readApigeeExplorerConfig(raw);
  if (!result.configured) throw new Error('not configured');
  expect(result.issues).toEqual([]);
  return result.config;
}

const ONE = [{ name: 'org-a', environments: ['env-a'] }];

async function load(config: ApigeeExplorerConfig) {
  let task: ((signal: AbortSignal) => unknown) | undefined;
  const logger = mockServices.logger.mock();
  const source = await createDesiredStateSource({
    config,
    logger,
    reader: mockServices.urlReader.mock(),
    scheduler: {
      scheduleTask: async (t: any) => {
        task = t.fn;
      },
    } as any,
  });
  const refresh = async () => {
    await task?.(new AbortController().signal);
  };
  const lines = (level: 'info' | 'warn' | 'error') =>
    logger[level].mock.calls.map(c => String(c[0])).join('\n');
  return { source, refresh, lines, scheduled: () => task !== undefined };
}

async function oneFile(content: unknown) {
  const dir = directory();
  write(dir, 'desired.json', content);
  const loader = await load(
    settings({
      organizations: ONE,
      sources: { baseDir: dir, desiredState: { path: 'desired.json' } },
    }),
  );
  await loader.refresh();
  return { dir, ...loader };
}

describe('the desired state of an organisation', () => {
  it('is loaded, with the date it was generated', async () => {
    const { source } = await oneFile(document('org-a', hoursBefore(1)));
    const state = source.get('org-a', NOW);
    expect(state).toMatchObject({
      status: 'loaded',
      generatedAt: hoursBefore(1),
      lastRead: 'ok',
    });
    expect(state.input).toMatchObject({
      status: 'loaded',
      document: { organization: 'org-a' },
    });
  });

  it('is stale when older than the configured age, and still handed on', async () => {
    const { source, lines } = await oneFile(document('org-a', hoursBefore(49)));
    expect(source.get('org-a', NOW)).toMatchObject({
      status: 'stale',
      input: { status: 'loaded' },
    });
    expect(source.get('org-a', new Date(hoursBefore(2))).status).toBe('loaded');
    expect(lines('warn')).toContain('older than 48 hour(s)');
  });

  it('is invalid when dated in the future beyond five minutes', async () => {
    const { source } = await oneFile(document('org-a', hoursBefore(-1)));
    expect(source.get('org-a', NOW)).toMatchObject({
      status: 'invalid',
      reason: 'generated-at-in-future',
    });
  });

  it('refuses a document of another organisation and names both', async () => {
    const { source, lines } = await oneFile(document('org-z', hoursBefore(1)));
    const state = source.get('org-a', NOW);
    expect(state).toMatchObject({
      status: 'invalid',
      input: { status: 'invalid' },
      lastRead: 'invalid-update',
    });
    expect(state.errors[0].message).toContain('"org-z"');
    expect(state.errors[0].message).toContain('"org-a"');
    expect(lines('warn')).toContain('"org-z"');
  });

  it('keeps the last valid document over an invalid or oversized update', async () => {
    const { source, refresh, dir } = await oneFile(
      document('org-a', hoursBefore(1)),
    );
    for (const [content, lastRead] of [
      ['{', 'invalid-update'],
      [' '.repeat(10 * 1024 * 1024 + 1), 'too-large'],
    ] as const) {
      write(dir, 'desired.json', content);
      await refresh();
      expect(source.get('org-a', NOW)).toMatchObject({
        status: 'loaded',
        lastRead,
        input: { status: 'loaded' },
      });
    }
  }, 30_000);

  it('is absent when the file was never readable, loading before the first read', async () => {
    const loader = await load(
      settings({
        organizations: ONE,
        sources: {
          baseDir: directory(),
          desiredState: { path: 'missing.json' },
        },
      }),
    );
    expect(loader.source.get('org-a', NOW)).toMatchObject({
      status: 'loading',
    });
    expect(loader.source.get('org-a', NOW).input).toBeUndefined();
    await loader.refresh();
    expect(loader.source.get('org-a', NOW)).toMatchObject({
      status: 'absent',
      input: { status: 'absent' },
      errorClass: 'ENOENT',
    });
  });

  it('is not configured without a source, and nothing is scheduled', async () => {
    const loader = await load(settings({ organizations: ONE }));
    expect(loader.source.get('org-a', NOW)).toMatchObject({
      status: 'not-configured',
    });
    expect(loader.source.get('org-a', NOW).input).toBeUndefined();
    expect(loader.scheduled()).toBe(false);
  });

  it('is one document per organisation with several', async () => {
    const dir = directory();
    write(dir, 'a.json', document('org-a', hoursBefore(1)));
    write(dir, 'b.json', document('org-b', hoursBefore(1)));
    const { source, refresh, lines } = await load(
      settings({
        organizations: [
          { ...ONE[0], desiredState: { path: 'a.json' } },
          {
            name: 'org-b',
            environments: ['env-a'],
            desiredState: { path: 'b.json' },
          },
          { name: 'org-c', environments: ['env-a'] },
        ],
        sources: { baseDir: dir, desiredState: { path: 'a.json' } },
      }),
    );
    await refresh();
    expect(source.get('org-a', NOW).status).toBe('loaded');
    expect(source.get('org-b', NOW).status).toBe('loaded');
    // The single source names no organisation: with several it serves none.
    expect(source.get('org-c', NOW).status).toBe('not-configured');
    expect(lines('error')).toContain('organizations[].desiredState');
  });
});

describe('the desired state in the started plugin', () => {
  it('is read and said in the log', async () => {
    const dir = directory();
    write(dir, 'desired.json', document('org-a', new Date().toISOString()));
    const logger = mockServices.logger.mock();
    await startTestBackend({
      features: [
        apigeeExplorerPlugin,
        logger.factory,
        mockServices.rootConfig.factory({
          data: {
            apigeeExplorer: {
              organizations: ONE,
              sources: { baseDir: dir, desiredState: { path: 'desired.json' } },
            },
          },
        }),
      ],
    });
    const end = Date.now() + 5_000;
    const said = () =>
      logger.info.mock.calls.some(c =>
        /Desired state of "org-a": loaded/.test(String(c[0])),
      );
    while (!said() && Date.now() < end) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    expect(said()).toBe(true);
  });
});
