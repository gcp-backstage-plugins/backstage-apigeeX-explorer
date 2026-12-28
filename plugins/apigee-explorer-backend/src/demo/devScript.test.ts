/** `yarn dev` (scripts/dev.cjs): what stops it, in plain words, and what it leaves behind. */
import { EventEmitter } from 'events';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';

const dev = require(path.join(__dirname, '../../../../scripts/dev.cjs'));

jest.setTimeout(60_000);

describe('yarn dev', () => {
  it('says in plain words that root and a taken port stop it', async () => {
    const server = net.createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    try {
      expect(await dev.problems({ uid: 0, ports: [port] })).toEqual([
        expect.stringContaining('Do not run the demo as root'),
        expect.stringContaining(`Port ${port} is already taken`),
      ]);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
    expect(await dev.problems({ uid: 1000, ports: [port] })).toEqual([]);
  });

  it.each(['SIGINT', 'SIGTERM'])(
    'removes what the run kept in its temporary directory, stopped by %s',
    async signal => {
      const told = path.join(
        fs.mkdtempSync(path.join(os.tmpdir(), 'dev-test-')),
        'where',
      );
      const signals = new EventEmitter();
      // Stands for the CLI: keeps a file in its temporary directory, as the throwaway database does.
      const script = `
        const fs = require('fs');
        const os = require('os');
        fs.writeFileSync(os.tmpdir() + '/database', 'x');
        setInterval(() => {}, 1000);
        fs.writeFileSync(${JSON.stringify(told)}, os.tmpdir());
      `;
      const done = dev.run(process.execPath, ['-e', script], { signals });
      while (!fs.existsSync(told) || !fs.readFileSync(told, 'utf8')) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      const temporary = fs.readFileSync(told, 'utf8');
      expect(fs.existsSync(path.join(temporary, 'database'))).toBe(true);
      signals.emit(signal);
      await done;
      expect(fs.existsSync(temporary)).toBe(false);
      fs.rmSync(path.dirname(told), { recursive: true });
    },
  );
});
