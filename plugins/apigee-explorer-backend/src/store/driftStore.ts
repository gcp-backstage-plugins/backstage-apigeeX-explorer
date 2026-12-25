/** The last drift report of each organisation (LOT-019), and what is kept of its desired state. */
import type { DriftReport } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import type { Knex } from './database';
import { MAX_SNAPSHOT_BYTES, SnapshotTooLargeError } from './snapshotStore';

export interface StoredDrift {
  report: DriftReport;
  evaluatedAt: string;
  /** `collectedAt` of the snapshot compared. */
  observedAt: string;
}

/** How long a statement on the drift table may take: a locked table must not hold a request. */
const STATEMENT_TIMEOUT_MS = 5_000;
const bounded = { cancel: true };

export class DriftStore {
  constructor(private readonly knex: Knex) {}

  private async column<T>(
    organization: string,
    column: string,
  ): Promise<T | undefined> {
    const row = await this.knex('apigee_drift_reports')
      .where({ organization })
      .select(column)
      .first()
      .timeout(STATEMENT_TIMEOUT_MS, bounded);
    return row?.[column] ?? undefined;
  }

  inputDigest(organization: string): Promise<string | undefined> {
    return this.column(organization, 'input_digest');
  }

  async report(organization: string): Promise<StoredDrift | undefined> {
    const data = await this.column<string>(organization, 'data');
    return data ? JSON.parse(data) : undefined;
  }

  async save(
    organization: string,
    inputDigest: string,
    evaluation: StoredDrift,
  ): Promise<void> {
    const data = JSON.stringify(evaluation);
    if (Buffer.byteLength(data) > MAX_SNAPSHOT_BYTES) {
      throw new SnapshotTooLargeError();
    }
    await this.knex('apigee_drift_reports')
      .insert({ organization, data, input_digest: inputDigest })
      .onConflict('organization')
      .merge(['data', 'input_digest'])
      .timeout(STATEMENT_TIMEOUT_MS, bounded);
  }

  loadDesired(organization: string): Promise<number | undefined> {
    return this.column(organization, 'desired_environments');
  }

  async saveDesired(organization: string, environments: number): Promise<void> {
    await this.knex('apigee_drift_reports')
      .insert({ organization, desired_environments: environments })
      .onConflict('organization')
      .merge(['desired_environments'])
      .timeout(STATEMENT_TIMEOUT_MS, bounded);
  }

  /** Removes what is kept of the organisations that have no desired state any more. */
  async keepOnly(organizations: string[]): Promise<void> {
    await this.knex('apigee_drift_reports')
      .whereNotIn('organization', organizations)
      .delete()
      .timeout(STATEMENT_TIMEOUT_MS, bounded);
  }
}
