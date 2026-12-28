// @ts-check

// The requests to read again (LOT-037) and the CI tokens already used. Additive: tables of their own. Never edit once
// released.

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable('apigee_refresh_runs', table => {
    table.text('id').primary();
    table.text('scope').notNullable();
    table.text('state').notNullable();
    // How many asked for it: a request that joins a run already reading makes it read once more.
    table.integer('requests').notNullable();
    table.text('error_class');
    table.timestamp('requested_at', { useTz: true }).notNullable();
    table.timestamp('started_at', { useTz: true });
    table.timestamp('ended_at', { useTz: true });
    table.index(['scope', 'requested_at']);
  });
  await knex.schema.createTable('apigee_refresh_tokens', table => {
    // A digest of the issuer and the token id, never the token.
    table.text('id').primary();
    table.timestamp('expires_at', { useTz: true }).notNullable();
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTable('apigee_refresh_tokens');
  await knex.schema.dropTable('apigee_refresh_runs');
};
