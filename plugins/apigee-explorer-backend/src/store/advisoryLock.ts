/**
 * One holder at a time across the replicas, through a PostgreSQL session-level advisory lock on a dedicated pool
 * connection kept out of any transaction (PostgreSQL 16 documentation, "Advisory Lock Functions"). The same scheme as
 * `withAdvisoryLock` of gcp-core, which this plugin does not depend on yet. The server releases the lock if the process
 * or the connection dies.
 */
import { createHash } from 'node:crypto';
import type { Knex } from './database';

interface PgConnection {
  query(
    sql: string,
    params: unknown[],
  ): Promise<{ rows: Array<Record<string, unknown>> }>;
  on(event: 'error' | 'end', listener: () => void): void;
  removeListener(event: 'error' | 'end', listener: () => void): void;
  __knex__disposed?: unknown;
}

/** Two signed 32-bit keys from a SHA-256 of the lock name, stable across processes and releases. */
export function advisoryLockKeys(name: string): [number, number] {
  const digest = createHash('sha256').update(name).digest();
  return [digest.readInt32BE(0), digest.readInt32BE(4)];
}

/**
 * Runs `fn` if nobody else holds `name`; `false` without waiting when somebody does. The signal given to `fn` aborts
 * if the connection holding the lock is lost: another replica may then start.
 */
export async function withAdvisoryLock(
  knex: Knex,
  name: string,
  fn: (lost: AbortSignal) => Promise<void>,
): Promise<boolean> {
  const keys = advisoryLockKeys(name);
  const connection: PgConnection = await knex.client.acquireConnection();
  const lost = new AbortController();
  const onLost = () => lost.abort(new Error('the advisory lock was lost'));
  connection.on('error', onLost);
  connection.on('end', onLost);
  let locked = false;
  try {
    const { rows } = await connection.query(
      'select pg_try_advisory_lock($1, $2) as locked',
      keys,
    );
    locked = Boolean(rows[0]?.locked);
    if (!locked) return false;
    await fn(lost.signal);
    return true;
  } finally {
    if (locked && !lost.signal.aborted) {
      try {
        await connection.query('select pg_advisory_unlock($1, $2)', keys);
      } catch {
        // The session may still hold the lock: the pool discards a connection marked so (knex 3, lib/client.js).
        connection.__knex__disposed = 'advisory lock not released';
      }
    }
    connection.removeListener('end', onLost);
    // A lost connection stays with its error listener (a late event must not crash the process) and leaves the pool.
    if (lost.signal.aborted) {
      connection.__knex__disposed = 'advisory lock connection lost';
    } else {
      connection.removeListener('error', onLost);
    }
    await knex.client.releaseConnection(connection);
  }
}
