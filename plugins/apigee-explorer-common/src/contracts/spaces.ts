import { z } from 'zod';
import {
  entityRef,
  ENTITY_NAME_PATTERN,
  schemaReferenceField,
  schemaVersionField,
  text,
} from './fields';
import { reportDuplicates } from './duplicates';
import { NAME_PATTERN_MAX_LENGTH, namePatternRegex } from './namePattern';
import {
  ContractParseResult,
  ContractReadOptions,
  readContractDocument,
} from './read';

/**
 * The syntax of `proxyPatterns` as the regular expression of the JSON Schema: the shared name-pattern syntax without
 * the bare `*` (a Space cannot claim every proxy).
 *
 * @public
 */
export const SPACE_PATTERN_REGEX = namePatternRegex();

const spaceProxySchema = z.strictObject({
  name: text(
    'Name of the API proxy, as in Apigee. The same name can be listed in several Spaces: the resolver reports that as a conflict, the document stays valid.',
  ),
  lifecycleException: text(
    'Class of dormancy exception of this proxy, an opaque name defined in the plugin configuration (`apigeeExplorer.dormancy.exceptions`). It can only make a verdict less severe.',
  ).optional(),
});

const spaceSchema = z.strictObject({
  id: z
    .string()
    .regex(ENTITY_NAME_PATTERN, {
      error:
        'must be 1 to 63 characters, starting and ending with a letter or digit, with "-", "_" and "." inside (it becomes the name of a catalog entity)',
    })
    .meta({
      description:
        'Identifier of the Space, unique in the document and compared case-insensitively, as catalog names are. It is the name of the catalog `System` (1 to 63 characters, starting and ending with a letter or digit, with "-", "_" and "." inside) and the value of the annotation `apigee.googleapis.com/space`.',
    }),
  title: text('Display name of the Space.'),
  description: text('Optional text shown with the Space.').optional(),
  owner: entityRef(
    'Catalog entity reference of the owning team, for example `group:default/team-a`. A bare name such as `team-a` is read as `group:default/team-a`.',
  ),
  domain: entityRef(
    'Optional catalog entity reference of the domain above the Space, for example `domain:default/domain-a`. A bare name is read as `domain:default/<name>`.',
  ).optional(),
  proxies: z
    .array(spaceProxySchema)
    .meta({
      description:
        'API proxies that belong to this Space by name. An explicit name wins over `proxyPatterns`.',
    })
    .optional(),
  proxyPatterns: z
    .array(
      z
        .string()
        .meta({
          description:
            'Pattern matched against the whole proxy name, case-sensitive. `*` matches any run of characters, including none; every other character is literal, and a pattern without `*` is an exact name. Allowed: visible ASCII characters only (a restriction of this plugin) except `? [ ] { } ( ) ! \\ | ^ $ +`; at most 4 `*`, never two in a row, and at least one other character; at most 128 characters.',
        })
        .max(NAME_PATTERN_MAX_LENGTH, {
          error: `must be at most ${NAME_PATTERN_MAX_LENGTH} characters`,
        })
        .regex(SPACE_PATTERN_REGEX, {
          error:
            'is not a valid proxy pattern: visible ASCII only, no ? [ ] { } ( ) ! \\ | ^ $ +, `*` is the only wildcard (at most 4, never two in a row, not alone)',
        }),
    )
    .meta({
      description:
        'Patterns that add proxies to this Space (`*` is the only wildcard, see each pattern). A proxy matched by the patterns of two Spaces, or named in two Spaces, is reported as a conflict by the resolver and assigned to neither.',
    })
    .optional(),
  allowedEnvironments: z
    .array(
      z.string().min(1, { error: 'must not be empty' }).meta({
        description:
          'Name of an Apigee environment, as in Apigee (case-sensitive).',
      }),
    )
    .min(1, {
      error: 'must not be empty: leave the property out for no restriction',
    })
    .superRefine((names, ctx) => {
      names.forEach((name, index) => {
        const first = names.indexOf(name);
        if (first === index) return;
        ctx.addIssue({
          code: 'custom',
          path: [index],
          message: `duplicate environment name: also at position ${first}`,
        });
      });
    })
    .meta({
      description:
        'Since schema 1.1. Environments the API proxies of this Space may be deployed in: each deployment of one of them in another environment is reported. Optional: without it there is no restriction. Not evaluated for a proxy in a conflict between Spaces.',
      // Zod emits no `uniqueItems` of its own; the refinement above is its reader-side twin.
      uniqueItems: true,
    })
    .optional(),
});

/**
 * Zod contract of `spaces.json` (ADR 0002, ADR 0005): the source of the committed `spaces.schema.json`.
 *
 * @public
 */
export const spacesSchema = z
  .strictObject({
    $schema: schemaReferenceField,
    schemaVersion: schemaVersionField,
    spaces: z.array(spaceSchema).meta({
      description:
        'The Spaces: groups of API proxies, each with an owner. A Space is a logical group defined by the adopter, independent of the native Spaces of Apigee.',
    }),
    extensions: z
      .record(z.string(), z.unknown())
      .meta({
        description:
          'Free-form object for data specific to your organisation. The plugin never reads it. It is the only place where unknown properties are accepted.',
      })
      .optional(),
  })
  .superRefine((doc, ctx) => {
    // Cross-field rule of ADR 0002 section 7: not expressible in JSON Schema. Case-insensitive, as the names of
    // catalog entities are: two ids that differ only in case would be the same System.
    reportDuplicates(ctx, doc.spaces, ['spaces'], 'id', 'Space id', id =>
      id.toLowerCase(),
    );
  })
  .meta({
    title: 'Apigee Explorer spaces',
    description:
      'The Spaces file of the Apigee Explorer plugin: which API proxies belong to which Space (domain or team), and who owns it. Unknown properties are rejected, so that a typo fails in your CI. Not expressible in JSON Schema, enforced by the reader and the validation CLI: Space ids are unique in the document, compared case-insensitively. A proxy named in two Spaces is not an error here: the resolver reports a conflict.',
  });

/**
 * A `spaces.json` document, as read.
 *
 * @public
 */
export type SpacesDocument = z.infer<typeof spacesSchema>;

/**
 * One Space of a {@link SpacesDocument}.
 *
 * @public
 */
export type SpaceDefinition = SpacesDocument['spaces'][number];

/**
 * Reads `spaces.json` from its text or from an already parsed value: typed data with warnings, or located errors.
 * A newer minor of major 1 is read with its unknown properties ignored (one warning each); an unsupported or
 * missing `schemaVersion`, a document over the size bound or that is not JSON is refused, nothing is loaded.
 *
 * @public
 */
export function parseSpaces(
  input: unknown,
  options?: ContractReadOptions,
): ContractParseResult<SpacesDocument> {
  return readContractDocument(spacesSchema, input, options);
}
