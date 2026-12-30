#!/usr/bin/env node
// `yarn dev`: the demo on your own machine (README, "Try it"). It uses a PostgreSQL that is already there, makes a
// database of its own in it, and removes that database when the demo stops.
'use strict';
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const net = require('node:net');
const path = require('node:path');

const VARIABLE = 'APIGEE_EXPLORER_DEMO_DATABASE_URL';
// A role of its own that may create databases (README, "Try it"), never the password of the superuser.
const USUAL = 'postgresql://demo:demo@127.0.0.1:5432/postgres';
const EXAMPLE = `${VARIABLE}=postgresql://user:password@host:port/postgres`;
const PREFIX = 'apigee_explorer_demo_';
// dev/app-config.demo.yaml
const PORTS = [7007, 3000];
const PACKAGES = ['plugins/apigee-explorer-backend', 'plugins/apigee-explorer'];
const STOP_WITHIN_MS = 20_000;
const UNREACHABLE = [
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ECONNRESET',
];

/** Where the PostgreSQL is: the variable, else the usual local one. */
function serverOf(env) {
  const given = env[VARIABLE] || USUAL;
  const wrong = () =>
    new Error(`${VARIABLE} is not a PostgreSQL address: give ${EXAMPLE}`);
  let url;
  try {
    url = new URL(given);
  } catch {
    throw wrong();
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) {
    throw wrong();
  }
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(url.port || 5432),
    user: decodeURIComponent(url.username) || 'postgres',
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)) || 'postgres',
  };
}

/** What a failure of PostgreSQL means and what to do, without the password. */
function told(error, server) {
  const at = `${server.host}:${server.port}`;
  const code = error?.code;
  if (UNREACHABLE.includes(code) || /timeout/i.test(error?.message ?? '')) {
    return new Error(
      `No PostgreSQL answers at ${at}. Start one (README, "Try it"), or give its address in ${EXAMPLE}`,
    );
  }
  if (
    code === '28P01' ||
    code === '28000' ||
    /password/i.test(error?.message ?? '')
  ) {
    return new Error(
      `PostgreSQL at ${at} refuses the user "${server.user}" or its password: give the right ones in ${EXAMPLE}`,
    );
  }
  if (code === '42501') {
    return new Error(
      `The user "${server.user}" may not create a database at ${at}: give one who may in ${EXAMPLE}`,
    );
  }
  return new Error(
    `PostgreSQL at ${at} cannot be used (${
      code ?? error?.name
    }): give another one in ${EXAMPLE}`,
  );
}

/** A new database of the demo's own; `drop` removes that one and no other. */
async function createDatabase(server, { Client = require('pg').Client } = {}) {
  const name = `${PREFIX}${randomBytes(6).toString('hex')}`;
  const run = async sql => {
    const client = new Client({ ...server, connectionTimeoutMillis: 5000 });
    try {
      await client.connect();
      await client.query(sql);
    } catch (error) {
      throw told(error, server);
    } finally {
      await client.end().catch(() => {});
    }
  };
  // The name is made here, of letters, digits and underscores.
  await run(`CREATE DATABASE "${name}"`);
  return { name, drop: () => run(`DROP DATABASE "${name}" WITH (FORCE)`) };
}

const free = port =>
  new Promise(resolve => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });

/** Why the demo cannot start, one sentence each. */
async function problems({ ports = PORTS } = {}) {
  const found = [];
  for (const port of ports) {
    if (!(await free(port))) {
      found.push(
        `Port ${port} is already taken: stop what uses it (another \`yarn dev\`?), then run \`yarn dev\` again.`,
      );
    }
  }
  return found;
}

const groupAlive = pid => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Runs Node with these arguments and returns once everything it started has stopped. */
async function run(args, { env = process.env, signals = process } = {}) {
  // A group of its own, so that one signal from here reaches all of it, once.
  const grouped = process.platform !== 'win32';
  const child = spawn(process.execPath, args, {
    detached: grouped,
    stdio: ['ignore', 'inherit', 'inherit'],
    env,
  });
  const send = signal => {
    try {
      if (grouped) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch {
      // Gone already.
    }
  };
  let asked = false;
  const stop = () => {
    send(asked ? 'SIGKILL' : 'SIGINT');
    asked = true;
  };
  const events = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const event of events) signals.on(event, stop);
  const code = await new Promise(resolve => {
    child.once('error', () => resolve(1));
    child.once('exit', status => resolve(status ?? 0));
  });
  const until = Date.now() + STOP_WITHIN_MS;
  while (grouped && child.pid && groupAlive(child.pid)) {
    if (Date.now() > until) {
      send('SIGKILL');
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  for (const event of events) signals.removeListener(event, stop);
  return code;
}

/** Makes the database, runs the backend and the page on it, removes it. */
async function demo(args, { env = process.env, signals, ports } = {}) {
  // Heard from the start: a stop while the database is made or removed must not leave it behind.
  const from = signals ?? process;
  const events = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  let stopped = false;
  const heard = () => {
    stopped = true;
  };
  for (const event of events) from.on(event, heard);
  const forget = () => {
    for (const event of events) from.removeListener(event, heard);
  };
  let server;
  let database;
  try {
    const found = await problems({ ports });
    if (found.length) throw new Error(found.join('\nerror: '));
    server = serverOf(env);
    database = await createDatabase(server);
  } catch (error) {
    console.error(`error: ${error.message}`);
    forget();
    return 1;
  }
  try {
    if (stopped) return 0;
    return await run(args, {
      signals,
      env: {
        ...env,
        APP_CONFIG_backend_database: JSON.stringify({
          client: 'pg',
          // One database for the run, a schema for each plugin.
          pluginDivisionMode: 'schema',
          connection: { ...server, database: database.name },
        }),
      },
    });
  } finally {
    await database.drop().catch(() => {
      console.error(
        `error: the database ${database.name} of this demo could not be removed: drop it yourself.`,
      );
    });
    forget();
  }
}

module.exports = { serverOf, createDatabase, problems, run, demo };

if (require.main === module) {
  const cli = path.join(
    path.dirname(require.resolve('@backstage/cli/package.json')),
    'bin',
    'backstage-cli',
  );
  demo([
    cli,
    'repo',
    'start',
    '--config',
    '../../dev/app-config.demo.yaml',
    ...PACKAGES,
  ]).then(code => process.exit(code));
}
