// @ts-check

// The daily traffic of the proxies (LOT-023). Additive: tables of their own, the earlier ones are unchanged. Never
// edit once released. Days are `YYYY-MM-DD` in UTC, as text: no time zone of the server changes them.

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable('apigee_usage_days', table => {
    table.text('organization').notNullable();
    table.text('environment').notNullable();
    table.text('proxy').notNullable();
    table.text('day').notNullable();
    table.bigInteger('requests').notNullable();
    table.bigInteger('errors').notNullable();
    table.primary(['organization', 'environment', 'proxy', 'day']);
    table.index(['organization', 'environment', 'day']);
  });
  await knex.schema.createTable('apigee_usage_environments', table => {
    table.text('organization').notNullable();
    table.text('environment').notNullable();
    // The last attempt.
    table.text('status').notNullable();
    table.text('error_class');
    table.text('because');
    // The last good read: when, the last day its data covers, and the first day from which every day is covered.
    table.timestamp('read_at', { useTz: true });
    table.text('last_day');
    table.text('covered_from');
    // The last attempt, whatever it gave: the environment waiting the longest is read first.
    table.timestamp('tried_at', { useTz: true });
    table.primary(['organization', 'environment']);
  });
  await knex.schema.createTable('apigee_usage_seen', table => {
    table.text('organization').notNullable();
    table.text('environment').notNullable();
    table.text('proxy').notNullable();
    table.text('last_call').notNullable();
    table.primary(['organization', 'environment', 'proxy']);
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTable('apigee_usage_seen');
  await knex.schema.dropTable('apigee_usage_environments');
  await knex.schema.dropTable('apigee_usage_days');
};
