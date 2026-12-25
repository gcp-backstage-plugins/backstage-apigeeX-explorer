/**
 * The plugin's database: PostgreSQL only (SUITE.md §3), migrations run at start.
 *
 * https://backstage.io/docs/backend-system/core-services/database
 */
import {
  DatabaseService,
  LoggerService,
  resolvePackagePath,
} from '@backstage/backend-plugin-api';

export type Knex = Awaited<ReturnType<DatabaseService['getClient']>>;

export const MIGRATIONS_DIRECTORY = resolvePackagePath(
  '@gcp-backstage/backstage-plugin-apigee-explorer-backend',
  'migrations',
);

const MIGRATIONS = {
  directory: MIGRATIONS_DIRECTORY,
  loadExtensions: ['.js'],
};

/** Why the database is not usable, as the status of the API says it: a class, never a detail of the database. */
export type StorageProblem =
  | 'setup-failed'
  | 'unsupported-database'
  | 'schema-behind';

/**
 * The client with its tables in place, or `undefined`, with the reason logged: the plugin then stores nothing. With
 * `backend.database.migrations.skip` no migration runs, and the missing ones are named.
 */
export async function prepareDatabase(
  database: DatabaseService,
  logger: LoggerService,
  onUnusable: (problem: StorageProblem) => void = () => {},
): Promise<Knex | undefined> {
  const knex = await database.getClient();
  const client = String(knex.client.config.client);
  if (!['pg', 'postgres', 'postgresql'].includes(client)) {
    logger.error(
      `The Apigee explorer stores its data in PostgreSQL only and backend.database uses "${client}": the inventory is not collected`,
    );
    onUnusable('unsupported-database');
    return undefined;
  }
  if (!database.migrations?.skip) {
    await knex.migrate.latest(MIGRATIONS);
    return knex;
  }
  // knex `migrate.list` answers `[completed, pending]`.
  const [, pending] = await knex.migrate.list(MIGRATIONS);
  if (pending.length) {
    const names = pending.map((m: string | { file: string }) =>
      typeof m === 'string' ? m : m.file,
    );
    logger.error(
      `backend.database.migrations.skip is set and the schema is behind, missing: ${names.join(
        ', ',
      )}. The inventory is not collected`,
    );
    onUnusable('schema-behind');
    return undefined;
  }
  return knex;
}
