/**
 * Version of the two public documents this release writes and fully understands (ADR 0002 section 6).
 *
 * @public
 */
export const SCHEMA_VERSION = '1.1';

/**
 * Major version of the documents the reader supports. A document of another major is refused, nothing is loaded.
 *
 * @public
 */
export const SUPPORTED_SCHEMA_MAJOR = 1;

/**
 * Highest minor of {@link SUPPORTED_SCHEMA_MAJOR} this release knows. A higher minor is read with its unknown
 * properties ignored and reported as warnings (ADR 0002 section 5).
 *
 * @public
 */
export const SUPPORTED_SCHEMA_MINOR = 1;

/**
 * Default size bound of a document read as text: 10 MB (ADR 0002, issue #10). Product constant, not a setting.
 *
 * @public
 */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

/** Source of the `schemaVersion` pattern published in the schemas: this major, any minor, no leading zero. */
export const SCHEMA_VERSION_PATTERN = new RegExp(
  `^${SUPPORTED_SCHEMA_MAJOR}\\.(0|[1-9][0-9]*)$`,
);

/** Shape of any `schemaVersion`, to tell "another major" from "not a version" in the reader. */
export const ANY_SCHEMA_VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
