/**
 * Contracts, types and pure engines shared by the apigee-explorer frontend, backend and catalog module.
 *
 * Isomorphic: no Node-only and no browser-only import (enforced by the lint rule of `.eslintrc.js`).
 *
 * @packageDocumentation
 */

/**
 * Id of the plugin: product constant, not a setting (ADR 0001, ADR 0007).
 *
 * @public
 */
export const APIGEE_EXPLORER_PLUGIN_ID = 'apigee-explorer';

export * from './api';
export * from './config';
export * from './contracts';
export * from './engine';
export * from './model';
export * from './permissions';
export * from './links';
export { APIGEE_ANNOTATIONS } from './annotations';
