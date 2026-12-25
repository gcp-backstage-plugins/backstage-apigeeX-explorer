// @ts-check

// Drift reports (LOT-019). Additive: a table of its own, the earlier ones are unchanged. Never edit once released.

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable('apigee_drift_reports', table => {
    table.text('organization').primary();
    // What the report was computed from, and the report with its dates as JSON text; null until one succeeded.
    table.text('input_digest');
    table.text('data');
    // Of the last good desired state, only what the next one is compared with (#158): how many environments it lists.
    table.integer('desired_environments');
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTable('apigee_drift_reports');
};
