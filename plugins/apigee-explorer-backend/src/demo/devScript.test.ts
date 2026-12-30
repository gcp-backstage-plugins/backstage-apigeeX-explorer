/** `yarn dev` (scripts/dev.cjs): the database it makes and removes, what stops it, in plain words. */
import { EventEmitter } from 'events';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import {
  describePostgres,
  PG_URL_VARIABLE,
} from '../store/__testUtils__/testDatabase';

const dev = require(path.join(__dirname, '../../../../scripts/dev.cjs'));

jest.setTimeout(60_000);

const VARIABLE = 'APIGEE_EXPLORER_DEMO_DATABASE_URL';

/** A client of PostgreSQL that fails to connect, or to create, with this code. */
const failing = (code: string, at: 'connect' | 'query') =>
  class {
    async connect() {
      if (at === 'connect') throw Object.assign(new Error(code), { code });
    }
    async query() {
      throw Object.assign(new Error(code), { code });
    }
    async end() {}
  };

async function freePort() {
  const server = net.createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise(resolve => server.close(resolve));
  return port;
}

describe('the PostgreSQL of yarn dev', () => {
  it('is the usual local one unless the variable names another', () => {
    expect(dev.serverOf({})).toMatchObject({
      host: '127.0.0.1',
      port: 5432,
      user: 'postgres',
      password: 'postgres',
      database: 'postgres',
    });
    expect(
      dev.serverOf({ [VARIABLE]: 'postgresql://me@db.example:6000' }),
    ).toMatchObject({
      host: 'db.example',
      port: 6000,
      user: 'me',
      password: '',
      database: 'postgres',
    });
    expect(
      dev.serverOf({ [VARIABLE]: 'postgres://a%40b:p%23w@[::1]/admin' }),
    ).toMatchObject({
      host: '::1',
      user: 'a@b',
      password: 'p#w',
      database: 'admin',
    });
    for (const wrong of ['db.example:5432', 'http://db.example', '']) {
      expect(() => dev.serverOf({ [VARIABLE]: wrong || ' ' })).toThrow(
        /is not a PostgreSQL address/,
      );
    }
  });

  it('says where nothing answers and what to do, never the password', async () => {
    const port = await freePort();
    const server = dev.serverOf({
      [VARIABLE]: `postgresql://me:s3cret@127.0.0.1:${port}/postgres`,
    });
    const refused = dev.createDatabase(server);
    await expect(refused).rejects.toThrow(
      new Error(
        `No PostgreSQL answers at 127.0.0.1:${port}. Start one (README, "Try it"), or give its address in ${VARIABLE}=postgresql://user:password@host:port/postgres`,
      ),
    );
  });

  it.each([
    ['28P01', 'connect' as const, /refuses the user "me" or its password/],
    ['28000', 'connect' as const, /refuses the user "me" or its password/],
    [
      'SASL: client password must be a non-empty string',
      'connect' as const,
      /refuses the user "me" or its password/,
    ],
    ['42501', 'query' as const, /may not create a database/],
    ['53300', 'connect' as const, /cannot be used \(53300\)/],
  ])('says what code %s means', async (code, at, words) => {
    const server = dev.serverOf({
      [VARIABLE]: 'postgresql://me:s3cret@127.0.0.1:5432',
    });
    const error = await dev
      .createDatabase(server, { Client: failing(code, at) })
      .catch((e: Error) => e);
    expect(error.message).toMatch(words);
    expect(error.message).toContain(VARIABLE);
    expect(error.message).not.toContain('s3cret');
  });
});

describePostgres('the database of yarn dev', () => {
  const url = process.env[PG_URL_VARIABLE]!;
  const { Client } = require('pg');
  const databases = async () => {
    const client = new Client({ connectionString: url });
    await client.connect();
    const { rows } = await client.query(
      "select datname from pg_database where datname like 'apigee\\_explorer\\_demo\\_%'",
    );
    await client.end();
    return rows.map((r: any) => r.datname);
  };

  it('is new, its own, and removed: no other one is touched', async () => {
    const before = await databases();
    const made = await dev.createDatabase(dev.serverOf({ [VARIABLE]: url }));
    expect(before).not.toContain(made.name);
    expect(await databases()).toContain(made.name);
    // Still in use by somebody: removed all the same.
    const user = new Client({ connectionString: url, database: made.name });
    user.on('error', () => {});
    await user.connect();
    await made.drop();
    expect(await databases()).toEqual(before);
    await user.end().catch(() => {});
  });

  it('is given to the backend, and removed when the demo stops', async () => {
    const before = await databases();
    const told = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'dev-test-')),
      'config',
    );
    const signals = new EventEmitter();
    // Stands for the CLI: says what database it was given, and waits.
    const script = `
      require('fs').writeFileSync(${JSON.stringify(
        told,
      )}, process.env.APP_CONFIG_backend_database);
      setInterval(() => {}, 1000);
    `;
    const done = dev.demo(['-e', script], {
      env: { ...process.env, [VARIABLE]: url },
      signals,
      ports: [],
    });
    while (!fs.existsSync(told) || !fs.readFileSync(told, 'utf8')) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const config = JSON.parse(fs.readFileSync(told, 'utf8'));
    expect(config).toMatchObject({
      client: 'pg',
      pluginDivisionMode: 'schema',
    });
    expect(await databases()).toContain(config.connection.database);
    signals.emit('SIGINT');
    await done;
    expect(await databases()).toEqual(before);
    fs.rmSync(path.dirname(told), { recursive: true });
  });

  it('is removed, and nothing started, when stopped while it is made', async () => {
    const before = await databases();
    const signals = new EventEmitter();
    const done = dev.demo(['-e', 'process.exit(3)'], {
      env: { ...process.env, [VARIABLE]: url },
      signals,
      ports: [],
    });
    signals.emit('SIGINT');
    expect(await done).toBe(0);
    expect(await databases()).toEqual(before);
  });
});

describe('yarn dev', () => {
  it('says in plain words that a taken port stops it', async () => {
    const server = net.createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    try {
      expect(await dev.problems({ ports: [port] })).toEqual([
        expect.stringContaining(`Port ${port} is already taken`),
      ]);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
    expect(await dev.problems({ ports: [port] })).toEqual([]);
  });

  it('kills what does not stop when asked twice', async () => {
    const told = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'dev-test-')),
      'ready',
    );
    const signals = new EventEmitter();
    const done = dev.run(
      [
        '-e',
        `process.on('SIGINT', () => {}); setInterval(() => {}, 1000);
         require('fs').writeFileSync(${JSON.stringify(told)}, '1')`,
      ],
      { signals },
    );
    while (!fs.existsSync(told)) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    signals.emit('SIGINT');
    signals.emit('SIGINT');
    // It ignores the first: only the second ends it.
    await expect(done).resolves.toBe(0);
    fs.rmSync(path.dirname(told), { recursive: true });
  });
});
