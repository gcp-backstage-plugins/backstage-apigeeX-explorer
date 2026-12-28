/**
 * The real PostgreSQL 16 the database tests run against (SUITE.md §3, never SQLite), from the variable `TestDatabases`
 * of `@backstage/backend-test-utils` reads. Without it those tests are skipped and jest reports them as skipped.
 */
import { TestDatabases } from '@backstage/backend-test-utils';

export const PG_URL_VARIABLE =
  'BACKSTAGE_TEST_DATABASE_POSTGRES16_CONNECTION_STRING';

export const hasPostgres = Boolean(process.env[PG_URL_VARIABLE]);
export const describePostgres = hasPostgres ? describe : describe.skip;

export function postgres() {
  const databases = TestDatabases.create({ ids: ['POSTGRES_16'] });
  return () => databases.init('POSTGRES_16');
}
