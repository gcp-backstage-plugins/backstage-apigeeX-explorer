#!/usr/bin/env node
// `yarn dev`: the demo on your own machine (README, "Try it"). It says in plain words why it cannot start, gives the
// run a temporary directory of its own, and removes it when the demo stops: the throwaway database goes with Ctrl-C.
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

// dev/app-config.demo.yaml
const PORTS = [7007, 3000];
const PACKAGES = ['plugins/apigee-explorer-backend', 'plugins/apigee-explorer'];
const STOP_WITHIN_MS = 20_000;

const free = port =>
  new Promise(resolve => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });

/** Why the demo cannot start, one sentence each. */
async function problems({ uid, isFree = free, ports = PORTS }) {
  const found = [];
  if (uid === 0) {
    found.push(
      'Do not run the demo as root: its throwaway PostgreSQL refuses to. Run `yarn dev` as an ordinary user.',
    );
  }
  for (const port of ports) {
    if (!(await isFree(port))) {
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

/** Runs the command with a temporary directory of its own, removed once everything it started has stopped. */
async function run(command, args, { signals = process } = {}) {
  const temporary = fs.mkdtempSync(
    path.join(os.tmpdir(), 'apigee-explorer-dev-'),
  );
  // A group of its own, so that one signal from here reaches all of it, once: a second one would cut its clean-up.
  const grouped = process.platform !== 'win32';
  const child = spawn(command, args, {
    detached: grouped,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, TMPDIR: temporary },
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
  fs.rmSync(temporary, { recursive: true, force: true });
  return code;
}

async function main() {
  const found = await problems({ uid: process.getuid?.() });
  if (found.length) {
    console.error(found.map(line => `error: ${line}`).join('\n'));
    return 1;
  }
  const cli = path.join(
    path.dirname(require.resolve('@backstage/cli/package.json')),
    'bin',
    'backstage-cli',
  );
  return run(process.execPath, [
    cli,
    'repo',
    'start',
    '--config',
    '../../dev/app-config.demo.yaml',
    ...PACKAGES,
  ]);
}

module.exports = { problems, run };

if (require.main === module) {
  main().then(code => process.exit(code));
}
