// @ts-check

// Snapshot store (LOT-008, ADR 0003 decision 6). Never edit a released migration: add a new one.

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable('apigee_snapshots', table => {
    table.text('organization').primary();
    table.integer('format_version').notNullable();
    table.timestamp('collected_at', { useTz: true }).notNullable();
    // JSON, as text: it is written and read whole, so a field added by a later release is kept as it is.
    table.text('data').notNullable();
  });
  await knex.schema.createTable('apigee_revision_metadata', table => {
    table.text('organization').notNullable();
    table.text('proxy').notNullable();
    table.text('revision').notNullable();
    table.timestamp('fetched_at', { useTz: true }).notNullable();
    table.text('data').notNullable();
    table.primary(['organization', 'proxy', 'revision']);
  });
  await knex.schema.createTable('apigee_collector_runs', table => {
    table.increments('id').primary();
    table.text('collector').notNullable();
    table.text('organization').notNullable();
    table.timestamp('started_at', { useTz: true }).notNullable();
    table.timestamp('ended_at', { useTz: true });
    // running | succeeded | partial | failed
    table.text('status').notNullable();
    table.text('error_class');
    table.integer('api_calls');
    table.text('warnings');
    table.index(['collector', 'organization', 'id']);
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTable('apigee_collector_runs');
  await knex.schema.dropTable('apigee_revision_metadata');
  await knex.schema.dropTable('apigee_snapshots');
};
