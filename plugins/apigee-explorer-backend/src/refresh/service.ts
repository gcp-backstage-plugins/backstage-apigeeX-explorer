/**
 * The requests to read again, and their runs (#30). The database holds them, so that several instances agree. Each scope
 * has at most one run reading and one waiting; a request joins the one waiting. A run starts no sooner than the minimum
 * interval after the last one of its scope ended. A request carries no data: it only brings the next read forward.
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
  /** Past this, a run still said to be reading is given up. */
  limitMs: number;
  run(): Promise<RunOutcome>;
}

export type Answer =
  | { kind: 'accepted'; runId: string; coalesced: boolean }
  | { kind: 'too-soon'; retryAfterSeconds: number };

/** Ended runs are kept this long, or the minimum interval if that is longer. */
const KEPT_MS = 7 * 24 * 3600_000;
type Transaction = Parameters<Parameters<Knex['transaction']>[0]>[0];
const RUNS = 'apigee_refresh_runs';
const TOKENS = 'apigee_refresh_tokens';

export class RefreshService {
  private readonly working = new Map<RefreshScope, Promise<void>>();

  /** For the local scopes: the last run whose reading this instance has done. */
  private readonly read = new Map<RefreshScope, string>();

  private readonly bootedAt: Date;

  constructor(
    private readonly options: {
      knex: Knex;
      runners: Partial<Record<RefreshScope, Runner>>;
      minIntervalSeconds: number;
      logger: LoggerService;
      now?: () => Date;
    },
  ) {
    this.bootedAt = this.now();
  }

  private now() {
    return this.options.now?.() ?? new Date();
  }

  scopes(): RefreshScope[] {
    return Object.keys(this.options.runners) as RefreshScope[];
  }

  /** One decision at a time, across instances. */
  private decide<T>(fn: (trx: Transaction) => Promise<T>): Promise<T> {
    return this.options.knex.transaction(async trx => {
      await trx.raw('select pg_advisory_xact_lock(hashtext(?))', [
        'apigee-explorer:refresh',
      ]);
      return fn(trx);
    });
  }

  /** Milliseconds before a run of this scope may start. */
  private async wait(trx: Transaction | Knex, scope: RefreshScope) {
    const last = await trx(RUNS)
      .where({ scope })
      .whereNotNull('ended_at')
      .orderBy('ended_at', 'desc')
      .first();
    return last
      ? new Date(last.ended_at).getTime() +
          this.options.minIntervalSeconds * 1000 -
          this.now().getTime()
      : 0;
  }

  /** A token serves once per scope: asked again, it is told the same run, and nothing more is read. */
  async request(
    scope: RefreshScope,
    token?: { id: string; expiresAt: Date },
  ): Promise<Answer> {
    const now = this.now();
    return this.decide(async (trx): Promise<Answer> => {
      await trx(TOKENS).where('expires_at', '<', now).delete();
      await trx(RUNS)
        .where(
          'ended_at',
          '<',
          new Date(
            now.getTime() -
              Math.max(KEPT_MS, this.options.minIntervalSeconds * 1000),
          ),
        )
        .delete();
      const served =
        token && (await trx(TOKENS).where({ id: token.id, scope }).first());
      if (served) {
        return { kind: 'accepted', runId: served.run_id, coalesced: true };
      }
      const accept = async (runId: string, coalesced: boolean) => {
        if (token) {
          await trx(TOKENS).insert({
            id: token.id,
            scope,
            run_id: runId,
            expires_at: token.expiresAt,
          });
        }
        return { kind: 'accepted' as const, runId, coalesced };
      };
      const queued = await trx(RUNS).where({ scope, state: 'queued' }).first();
      if (queued) return accept(queued.id, true);
      // While one reads, the next is set down, to start after the interval. Otherwise, not too soon.
      if (!(await trx(RUNS).where({ scope, state: 'running' }).first())) {
        const wait = await this.wait(trx, scope);
        // The token is kept for a later try.
        if (wait > 0) {
          return {
            kind: 'too-soon',
            retryAfterSeconds: Math.ceil(wait / 1000),
          };
        }
      }
      const id = randomUUID();
      await trx(RUNS).insert({
        id,
        scope,
        state: 'queued',
        requested_at: now,
      });
      return accept(id, false);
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
      ...(row.state === 'queued' ? await this.waitingFor(row.scope) : {}),
    };
  }

  /** Why a queued run has not started, when there is a reason. */
  private async waitingFor(scope: RefreshScope) {
    const { knex } = this.options;
    if (await knex(RUNS).where({ scope, state: 'running' }).first()) {
      return { afterCurrent: true };
    }
    const wait = await this.wait(knex, scope);
    return wait > 0
      ? { startsAt: new Date(this.now().getTime() + wait).toISOString() }
      : {};
  }

  /** Does what is waiting, each scope on its own. Calls while a scope works share that work. */
  async tick(scope?: RefreshScope): Promise<void> {
    if (!scope) {
      await Promise.all(this.scopes().map(s => this.tick(s)));
      return;
    }
    let working = this.working.get(scope);
    if (!working) {
      working = this.work(scope).finally(() => this.working.delete(scope));
      this.working.set(scope, working);
    }
    await working;
  }

  private async work(scope: RefreshScope) {
    const { knex } = this.options;
    const runner = this.options.runners[scope];
    if (!runner) return;
    await knex(RUNS)
      .where({ scope, state: 'running' })
      .where('started_at', '<', new Date(this.now().getTime() - runner.limitMs))
      .update({
        state: 'failed',
        error_class: 'abandoned',
        ended_at: this.now(),
      });
    if (runner.where === 'local') await this.catchUp(scope, runner);
    const id = await this.claim(scope);
    if (id) await this.execute(scope, id, runner);
  }

  /** Reads this instance's own copy for a run another instance started. */
  private async catchUp(scope: RefreshScope, runner: Runner) {
    const latest = await this.options
      .knex(RUNS)
      .where({ scope })
      .whereNotNull('started_at')
      .orderBy('started_at', 'desc')
      .first();
    if (!latest || this.read.get(scope) === latest.id) return;
    this.read.set(scope, latest.id);
    // What was over before this instance started is already in what it read at start.
    if (latest.ended_at && new Date(latest.ended_at) < this.bootedAt) return;
    await runner.run().catch(() => undefined);
  }

  private claim(scope: RefreshScope): Promise<string | undefined> {
    return this.decide(async trx => {
      const queued = await trx(RUNS).where({ scope, state: 'queued' }).first();
      if (
        !queued ||
        (await trx(RUNS).where({ scope, state: 'running' }).first()) ||
        (await this.wait(trx, scope)) > 0
      ) {
        return undefined;
      }
      await trx(RUNS)
        .where({ id: queued.id })
        .update({ state: 'running', started_at: this.now() });
      return queued.id as string;
    });
  }

  private async execute(scope: RefreshScope, id: string, runner: Runner) {
    const { knex, logger } = this.options;
    this.read.set(scope, id);
    let outcome: RunOutcome;
    try {
      outcome = await runner.run();
    } catch (error) {
      outcome = { errorClass: (error as Error)?.name ?? 'unknown' };
    }
    // A run given up in the meantime stays as it was said.
    const mine = knex(RUNS).where({ id, state: 'running' });
    if (outcome === 'busy') {
      await mine.update({ state: 'queued', started_at: null });
      return;
    }
    const state = outcome.errorClass ? 'failed' : 'succeeded';
    const done = await mine.update({
      state,
      error_class: outcome.errorClass ?? null,
      ended_at: this.now(),
    });
    if (done) logger.info(`Refresh of ${scope}: ${state}`);
  }
}
