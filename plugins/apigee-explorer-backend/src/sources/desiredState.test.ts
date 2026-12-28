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

// The same bound as its neighbours: a loaded machine is not a failure.
jest.setTimeout(60_000);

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
    // test: temporary directory, names written in the test
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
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
    now: () => NOW,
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

/** A loader over a URL that never answers for `org-a` and a file for `org-b`, with its task run by hand. */
async function hangingAndFile() {
  const dir = directory();
  write(dir, 'b.json', document('org-b', hoursBefore(1)));
  const reader = mockServices.urlReader.mock();
  reader.readUrl.mockImplementation(() => new Promise(() => {}));
  let task: any;
  const source = await createDesiredStateSource({
    config: settings({
      allowedFetchHosts: ['files.example.com'],
      organizations: [
        {
          ...ONE[0],
          desiredState: { url: 'https://files.example.com/a.json' },
        },
        {
          name: 'org-b',
          environments: ['env-a'],
          desiredState: { path: 'b.json' },
        },
      ],
      sources: { baseDir: dir },
    }),
    logger: mockServices.logger.mock(),
    reader,
    scheduler: {
      scheduleTask: async (t: any) => {
        task = t;
      },
    } as any,
    now: () => NOW,
  });
  return { dir, reader, source, task };
}

const until = async (done: () => boolean) => {
  const end = Date.now() + 2_000;
  while (!done() && Date.now() < end) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

describe('the organisations of one refresh', () => {
  afterEach(() => jest.restoreAllMocks());

  it('are each read whatever another one does, at every refresh', async () => {
    const { dir, source, task } = await hangingAndFile();
    for (const hours of [2, 1]) {
      write(dir, 'b.json', document('org-b', hoursBefore(hours)));
      const run = new AbortController();
      const running = task.fn(run.signal);
      await until(
        () => source.get('org-b', NOW).generatedAt === hoursBefore(hours),
      );
      expect(source.get('org-b', NOW).generatedAt).toBe(hoursBefore(hours));
      run.abort(new Error('end of the run'));
      await running;
    }
  });

  it('each have their own time limit, under the bound of the task', async () => {
    const limits: AbortController[] = [];
    const asked: number[] = [];
    jest.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
      asked.push(ms);
      const controller = new AbortController();
      limits.push(controller);
      return controller.signal;
    });
    const { source, task } = await hangingAndFile();
    expect(task).toMatchObject({
      id: 'desired-state-refresh',
      scope: 'local',
      frequency: { minutes: 30 },
      timeout: { minutes: 11 },
    });
    const running = task.fn(new AbortController().signal);
    await until(() => asked.length === 2);
    expect(asked).toEqual([10 * 60_000, 10 * 60_000]);
    limits[0].abort(Object.assign(new Error('late'), { name: 'TimeoutError' }));
    await running;
    expect(source.get('org-a', NOW)).toMatchObject({
      status: 'absent',
      errorClass: 'TimeoutError',
    });
    expect(source.get('org-b', NOW).status).toBe('loaded');
  });

  it('ends a read of a file that never answers', async () => {
    const dir = directory();
    write(dir, 'desired.json', document('org-a', hoursBefore(1)));
    const promises = require('fs/promises');
    jest
      .spyOn(promises, 'realpath')
      .mockImplementation(() => new Promise(() => {}));
    const limit = new AbortController();
    jest.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    const loader = await load(
      settings({
        organizations: ONE,
        sources: { baseDir: dir, desiredState: { path: 'desired.json' } },
      }),
    );
    const running = loader.refresh();
    limit.abort(Object.assign(new Error('late'), { name: 'TimeoutError' }));
    await running;
    expect(loader.source.get('org-a', NOW)).toMatchObject({
      status: 'absent',
      errorClass: 'TimeoutError',
    });
  });

  it('are not read from a host that is not allowed', async () => {
    const reader = mockServices.urlReader.mock();
    let task: any;
    const source = await createDesiredStateSource({
      config: settings({
        allowedFetchHosts: ['files.example.com'],
        organizations: ONE,
        sources: {
          desiredState: { url: 'https://elsewhere.example.com/a.json' },
        },
      }),
      logger: mockServices.logger.mock(),
      reader,
      scheduler: {
        scheduleTask: async (t: any) => {
          task = t;
        },
      } as any,
    });
    await task.fn(new AbortController().signal);
    expect(source.get('org-a', NOW)).toMatchObject({
      status: 'absent',
      errorClass: 'host-not-allowed',
    });
    expect(reader.readUrl).not.toHaveBeenCalled();
  });
});

describe('an export that cannot be used', () => {
  const empty = (generatedAt: string) => ({
    ...document('org-a', generatedAt),
    environments: [],
  });

  it('never replaces the last good one when dated ahead, and says so', async () => {
    const { source, refresh, lines, dir } = await oneFile(
      document('org-a', hoursBefore(1)),
    );
    write(dir, 'desired.json', document('org-a', hoursBefore(-72)));
    await refresh();
    expect(source.get('org-a', NOW)).toMatchObject({
      status: 'loaded',
      generatedAt: hoursBefore(1),
      lastRead: 'invalid-update',
    });
    // Still not once the refused date is reached: nothing was kept of it.
    expect(source.get('org-a', new Date(hoursBefore(-72))).generatedAt).toBe(
      hoursBefore(1),
    );
    expect(lines('warn')).toContain('generated-at-in-future');
    expect(lines('warn')).toContain('is still used');
  });

  it('is not kept when dated ahead with nothing before it', async () => {
    const { source } = await oneFile(document('org-a', hoursBefore(-72)));
    expect(source.get('org-a', NOW)).toMatchObject({
      status: 'invalid',
      input: { status: 'invalid' },
      reason: 'generated-at-in-future',
    });
  });

  it('never replaces one that lists environments by one that lists none', async () => {
    const { source, refresh, lines, dir } = await oneFile(
      document('org-a', hoursBefore(2)),
    );
    write(dir, 'desired.json', empty(hoursBefore(1)));
    await refresh();
    expect(source.get('org-a', NOW)).toMatchObject({
      status: 'loaded',
      generatedAt: hoursBefore(2),
      lastRead: 'invalid-update',
    });
    expect(lines('warn')).toContain('lists no environment');
    expect(lines('warn')).toContain('is still used');
  });

  it('accepts a first one that lists no environment, with a warning', async () => {
    const { source, refresh, lines } = await oneFile(empty(hoursBefore(1)));
    await refresh();
    expect(source.get('org-a', NOW)).toMatchObject({
      status: 'loaded',
      lastRead: 'ok',
    });
    expect(lines('warn')).toContain('every deployment will count as unmanaged');
  });

  it('is invalid when the first read is too large', async () => {
    const { source } = await oneFile(' '.repeat(10 * 1024 * 1024 + 1));
    expect(source.get('org-a', NOW)).toMatchObject({
      status: 'invalid',
      lastRead: 'too-large',
    });
  }, 30_000);
});

describe('the last good export, kept beyond a restart', () => {
  function memory(environments?: number) {
    const kept = new Map<string, number>(
      environments === undefined ? [] : [['org-a', environments]],
    );
    return {
      kept,
      loadDesired: async (organization: string) => kept.get(organization),
      saveDesired: async (organization: string, count: number) => {
        kept.set(organization, count);
      },
      keepOnly: async () => {},
    };
  }

  async function started(content: unknown, store: any) {
    const dir = directory();
    write(dir, 'desired.json', content);
    let task: any;
    const logger = mockServices.logger.mock();
    const source = await createDesiredStateSource({
      config: settings({
        organizations: ONE,
        sources: { baseDir: dir, desiredState: { path: 'desired.json' } },
      }),
      logger,
      reader: mockServices.urlReader.mock(),
      memory: store,
      now: () => NOW,
      scheduler: {
        scheduleTask: async (t: any) => {
          task = t.fn;
        },
      } as any,
    });
    const refresh = () => task(new AbortController().signal);
    await refresh();
    return { source, logger, refresh };
  }

  it('is saved when read, once per new document', async () => {
    const store = memory();
    const save = jest.spyOn(store, 'saveDesired');
    const { refresh } = await started(document('org-a', hoursBefore(1)), store);
    await refresh();
    expect(store.kept.get('org-a')).toBe(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('refuses an empty export after a restart, without serving the old one', async () => {
    const store = memory(1);
    const { source } = await started(
      { ...document('org-a', hoursBefore(1)), environments: [] },
      store,
    );
    expect(source.get('org-a', NOW)).toMatchObject({
      status: 'invalid',
      input: { status: 'invalid' },
      lastRead: 'invalid-update',
    });
    expect(store.kept.get('org-a')).toBe(1);
  });

  it('reads on when it cannot be loaded or saved, and says so', async () => {
    const broken = {
      loadDesired: async () => {
        throw new TypeError('nope');
      },
      saveDesired: async () => {
        throw new TypeError('nope');
      },
      keepOnly: async () => {},
    };
    const { source, logger } = await started(
      document('org-a', hoursBefore(1)),
      broken,
    );
    expect(source.get('org-a', NOW).status).toBe('loaded');
    expect(logger.warn.mock.calls.map(c => String(c[0])).join()).toContain(
      'the kept export',
    );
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
