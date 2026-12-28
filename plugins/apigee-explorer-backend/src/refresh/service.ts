/**
 * The requests to read again, and their runs (#30). The database holds them, so that several instances agree: one run of
 * a scope at a time, a second request joins it, and never more often than the minimum interval. A request carries no
 * data: it only brings the next read forward.
 */
import type { LoggerService } from '@backstage/backend-plugin-api';
import type {
  RefreshRun,
  RefreshScope,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { randomUUID } from 'crypto';
import type { Knex } from '../store/database';

/** `busy`: somebody else is reading, the run waits for its turn. */
export type RunOutcome = 'busy' | { errorClass?: string };

export interface Runner {
  /**
   * `shared`: what it reads is kept in the database, one instance reads it for all. `local`: each instance keeps its own
   * copy in memory and reads it itself.
   */
  where: 'shared' | 'local';
  run(): Promise<RunOutcome>;
}

export type Answer =
  | { kind: 'accepted'; runId: string; coalesced: boolean }
  | { kind: 'too-soon'; retryAfterSeconds: number }
  | { kind: 'replayed' };

/** A run nobody finished: its instance stopped. */
const ABANDONED_MS = 30 * 60_000;
const RUNS = 'apigee_refresh_runs';
const TOKENS = 'apigee_refresh_tokens';

export class RefreshService {
  private working: Promise<void> | undefined;

  private readonly handled = new Map<string, string>();

  private started = false;

  constructor(
    private readonly options: {
      knex: Knex;
      runners: Partial<Record<RefreshScope, Runner>>;
      minIntervalSeconds: number;
      logger: LoggerService;
      now?: () => Date;
    },
  ) {}

  private now() {
    return this.options.now?.() ?? new Date();
  }

  scopes(): RefreshScope[] {
    return Object.keys(this.options.runners) as RefreshScope[];
  }

  async request(
    scope: RefreshScope,
    token?: { id: string; expiresAt: Date },
  ): Promise<Answer> {
    const { knex, minIntervalSeconds } = this.options;
    const now = this.now();
    return knex.transaction(async trx => {
      // One request is decided at a time, across instances.
      await trx.raw('select pg_advisory_xact_lock(hashtext(?))', [
        'apigee-explorer:refresh',
      ]);
      await trx(TOKENS).where('expires_at', '<', now).delete();
      if (token && (await trx(TOKENS).where({ id: token.id }).first())) {
        return { kind: 'replayed' as const };
      }
      const consume = async () => {
        if (token) {
          await trx(TOKENS).insert({
            id: token.id,
            expires_at: token.expiresAt,
          });
        }
      };
      const active = await trx(RUNS)
        .where({ scope })
        .whereIn('state', ['queued', 'running'])
        .first();
      if (active) {
        // Joined; if it was already reading, it reads once more: what was just published is not missed.
        await trx(RUNS).where({ id: active.id }).increment('requests', 1);
        await consume();
        return { kind: 'accepted' as const, runId: active.id, coalesced: true };
      }
      const last = await trx(RUNS)
        .where({ scope })
        .whereNotNull('ended_at')
        .orderBy('ended_at', 'desc')
        .first();
      const wait = last
        ? new Date(last.ended_at).getTime() +
          minIntervalSeconds * 1000 -
          now.getTime()
        : 0;
      // The token is kept for a later try.
      if (wait > 0) {
        return {
          kind: 'too-soon' as const,
          retryAfterSeconds: Math.ceil(wait / 1000),
        };
      }
      const id = randomUUID();
      await trx(RUNS).insert({
        id,
        scope,
        state: 'queued',
        requests: 1,
        requested_at: now,
      });
      await consume();
      return { kind: 'accepted' as const, runId: id, coalesced: false };
    });
  }

  async get(id: string): Promise<RefreshRun | undefined> {
    const row = await this.options.knex(RUNS).where({ id }).first();
    if (!row) return undefined;
    const at = (value: unknown) =>
      value ? new Date(value as string).toISOString() : undefined;
    return {
      id: row.id,
      scope: row.scope,
      state: row.state,
      requestedAt: at(row.requested_at)!,
      startedAt: at(row.started_at),
      endedAt: at(row.ended_at),
      errorClass: row.error_class ?? undefined,
    };
  }

  /** Does what is waiting. Calls while it works share that work. */
  tick(): Promise<void> {
    this.working ??= this.work().finally(() => {
      this.working = undefined;
    });
    return this.working;
  }

  private async work() {
    const { knex, runners } = this.options;
    await knex(RUNS)
      .where({ state: 'running' })
      .where('started_at', '<', new Date(this.now().getTime() - ABANDONED_MS))
      .update({
        state: 'failed',
        error_class: 'abandoned',
        ended_at: this.now(),
      });
    for (const [scope, runner] of Object.entries(runners)) {
      const latest = await knex(RUNS)
        .where({ scope })
        .orderBy('requested_at', 'desc')
        .first();
      if (!latest) continue;
      const open = latest.state === 'queued' || latest.state === 'running';
      if (runner!.where === 'shared') {
        if (latest.state === 'queued') await this.execute(latest.id, runner!);
        continue;
      }
      // A local copy: read it again for every request this instance has not answered yet.
      const seen = `${latest.id}/${latest.requests}`;
      if (this.handled.get(scope) === seen) continue;
      this.handled.set(scope, seen);
      // What was over before this instance started is already in what it read at start.
      if (!this.started && !open) continue;
      if (latest.state === 'queued') await this.execute(latest.id, runner!);
      else await runner!.run().catch(() => undefined);
    }
    this.started = true;
  }

  private async execute(id: string, runner: Runner) {
    const { knex, logger } = this.options;
    const claimed = await knex(RUNS)
      .where({ id, state: 'queued' })
      .update({ state: 'running', started_at: this.now() });
    if (!claimed) {
      // Another instance took it in between: a local copy is still to be read here.
      if (runner.where === 'local') await runner.run().catch(() => undefined);
      return;
    }
    for (;;) {
      const { requests } = await knex(RUNS).where({ id }).first();
      let outcome: RunOutcome;
      try {
        outcome = await runner.run();
      } catch (error) {
        outcome = { errorClass: (error as Error)?.name ?? 'unknown' };
      }
      if (outcome === 'busy') {
        await knex(RUNS).where({ id }).update({ state: 'queued' });
        return;
      }
      // Finished only if nobody joined while it read.
      const done = await knex(RUNS)
        .where({ id, requests })
        .update({
          state: outcome.errorClass ? 'failed' : 'succeeded',
          error_class: outcome.errorClass ?? null,
          ended_at: this.now(),
        });
      if (done) {
        const row = await knex(RUNS).where({ id }).first();
        this.handled.set(row.scope, `${id}/${requests}`);
        logger.info(`Refresh of ${row.scope}: ${row.state}`);
        return;
      }
    }
  }
}
