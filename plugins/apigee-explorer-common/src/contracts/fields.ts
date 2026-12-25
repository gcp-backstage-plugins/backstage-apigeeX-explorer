import { z } from 'zod';
import {
  SCHEMA_VERSION,
  SCHEMA_VERSION_PATTERN,
  SUPPORTED_SCHEMA_MAJOR,
} from './version';

// Building blocks shared by the two documents. Only JSON-representable Zod types are used (ADR 0002 section 1): the
// JSON Schema is generated from these, so every pattern is a regular expression without flags.

// Entity name: 1 to 63 characters, starts and ends with an alphanumeric, `-`, `_` and `.` inside. Namespace: a DNS
// label, alphanumerics separated by one or more `-`, 1 to 63 characters. Both from @backstage/catalog-model 1.10.3
// (KubernetesValidatorFunctions.isValidObjectName and isValidNamespace, which calls
// CommonValidatorFunctions.isValidDnsLabel, `dist/validation/`), the release in use. The namespace is accepted in
// either case: Backstage lower-cases a reference when it stores it. Both are backtracking-bounded by the 63 limit.
const NAME = '[A-Za-z0-9](?:[-A-Za-z0-9_.]*[A-Za-z0-9])?';
const NAMESPACE = '[A-Za-z0-9]+(?:-+[A-Za-z0-9]+)*';

/** Pattern of an entity name: the `id` of a Space becomes the `metadata.name` of its `System` (ADR 0005). */
export const ENTITY_NAME_PATTERN = new RegExp(`^(?=[^/]{1,63}$)${NAME}$`);

/**
 * Pattern of an entity reference, `[<kind>:][<namespace>/]<name>`, with the name and the namespace of at most 63
 * characters (https://backstage.io/docs/features/software-catalog/references/). A bare name is accepted: the
 * provider completes it with the kind of the field and the namespace `default` (ADR 0005 section 3).
 */
export const ENTITY_REF_PATTERN = new RegExp(
  `^(?:[A-Za-z][A-Za-z0-9]*:)?(?:(?=[^/]{1,63}/)${NAMESPACE}/)?(?=[^/]{1,63}$)${NAME}$`,
);

/**
 * Pattern of a link to the IaC declaration: http or https only, since the UI renders it as a link. The host is spelled
 * out instead of "anything up to the first `/`": a DNS name (labels of letters, digits and inner hyphens, RFC 1123
 * §2.1), which also covers an IPv4 address; then an optional port from 0 to 65535; then an optional path, query or
 * fragment without whitespace. No credentials (`@`), no empty or port-only host. IPv6 literals are not accepted: the
 * link points to a source-control host, and a regular expression cannot validate IPv6 syntax without approximating
 * it. An internationalised host is written in its ASCII (punycode) form. A pattern, so that the generated JSON Schema says
 * the same.
 */
export const HTTP_URL_PATTERN = new RegExp(
  '^https?://' +
    '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*' +
    '(?::(?:[0-9]{1,4}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?' +
    '(?:[/?#]\\S*)?$',
);

/** The `schemaVersion` property, shared by both documents. */
export const schemaVersionField = z
  .string()
  .regex(SCHEMA_VERSION_PATTERN, {
    error: `must be a "${SUPPORTED_SCHEMA_MAJOR}.<minor>" version such as "${SCHEMA_VERSION}"`,
  })
  .meta({
    description: `Version of this document format, "<major>.<minor>", starting at "${SUPPORTED_SCHEMA_MAJOR}.0"; this release writes "${SCHEMA_VERSION}". Minor: additive changes only. Major: anything a valid older document could fail on. This schema accepts major ${SUPPORTED_SCHEMA_MAJOR}.`,
  });

/** The optional `$schema` property of a document: editors use it to find the JSON Schema; the reader ignores it. */
export const schemaReferenceField = z
  .string()
  .meta({
    description:
      'Optional address of the JSON Schema of this document, for editors. The plugin never reads it: `schemaVersion` alone decides how the document is read.',
  })
  .optional();

/** A non-empty string with its description (the JSON Schema `description` is mandatory on every property). */
export function text(description: string) {
  return z
    .string()
    .min(1, { error: 'must not be empty' })
    .meta({ description });
}

/** An entity reference with its description. */
export function entityRef(description: string) {
  return z
    .string()
    .regex(ENTITY_REF_PATTERN, {
      error:
        'must be an entity reference "[<kind>:][<namespace>/]<name>", the name of at most 63 characters (letters and digits, "-", "_" and "." inside) and the namespace of at most 63 characters (letters and digits, separated by "-")',
    })
    .meta({ description });
}

/** A link to the IaC declaration, http or https. */
export function httpUrl(description: string) {
  return z
    .string()
    .max(2048)
    .regex(HTTP_URL_PATTERN, {
      error: 'must be an http or https URL with a host',
    })
    .meta({ description });
}
