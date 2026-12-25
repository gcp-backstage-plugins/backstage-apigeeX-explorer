/** The last drift report of each organisation (LOT-019), and whether the evaluation after it failed. */
import type {
  DesiredStateDocument,
  DriftReport,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import type { Knex } from './database';
import { MAX_SNAPSHOT_BYTES, SnapshotTooLargeError } from './snapshotStore';

export interface StoredDrift {
  report: DriftReport;
  evaluatedAt: string;
  /** `collectedAt` of the snapshot compared. */
  observedAt: string;
  /** A digest of the desired state compared. */
  desiredDigest: string;
}

/** The state of the row, without the report. */
export interface DriftState {
  inputDigest?: string;
  failedAt?: string;
  errorClass?: string;
}

export class DriftStore {
  constructor(private readonly knex: Knex) {}

  async loadDesired(
    organization: string,
  ): Promise<DesiredStateDocument | undefined> {
    const row = await this.knex('apigee_drift_reports')
      .where({ organization })
      .select('desired_document')
      .first();
    return row?.desired_document ? JSON.parse(row.desired_document) : undefined;
  }

  async saveDesired(
    organization: string,
    document: DesiredStateDocument,
  ): Promise<void> {
    await this.knex('apigee_drift_reports')
      .insert({ organization, desired_document: JSON.stringify(document) })
      .onConflict('organization')
      .merge(['desired_document']);
  }

  async state(organization: string): Promise<DriftState> {
    const row = await this.knex('apigee_drift_reports')
      .where({ organization })
      .select('input_digest', 'failed_at', 'error_class')
      .first();
    if (!row) return {};
    return {
      inputDigest: row.input_digest ?? undefined,
      failedAt: row.failed_at
        ? new Date(row.failed_at).toISOString()
        : undefined,
      errorClass: row.error_class ?? undefined,
    };
  }

  async report(organization: string): Promise<StoredDrift | undefined> {
    const row = await this.knex('apigee_drift_reports')
      .where({ organization })
      .select('data')
      .first();
    return row?.data ? JSON.parse(row.data) : undefined;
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
      .insert({
        organization,
        data,
        input_digest: inputDigest,
        failed_at: null,
        error_class: null,
      })
      .onConflict('organization')
      .merge();
  }

  /** The previous report stays. */
  async fail(
    organization: string,
    errorClass: string,
    at: Date,
  ): Promise<void> {
    await this.knex('apigee_drift_reports')
      .insert({ organization, failed_at: at, error_class: errorClass })
      .onConflict('organization')
      .merge(['failed_at', 'error_class']);
  }
}
