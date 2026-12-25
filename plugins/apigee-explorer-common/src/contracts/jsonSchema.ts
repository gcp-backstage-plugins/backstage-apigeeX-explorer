import { z } from 'zod';
import { desiredStateSchema } from './desiredState';
import { spacesSchema } from './spaces';
import { SUPPORTED_SCHEMA_MAJOR } from './version';

/**
 * File names of the committed JSON Schemas, in the `schemas/` folder of the repository.
 *
 * @public
 */
export const CONTRACT_SCHEMA_FILES = {
  spaces: 'spaces.schema.json',
  desiredState: 'desired-state.schema.json',
} as const;

// `$id` holds the major version only (ADR 0002 section 6). The URL is an identifier of this project, a product
// constant (ADR 0007); nothing serves the files at that address.
const ID_BASE = `https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/schemas/v${SUPPORTED_SCHEMA_MAJOR}/`;

function generate(schema: z.ZodType, file: string): string {
  // `unrepresentable` stays at its default, 'throw': a Zod construct that JSON Schema cannot express fails the
  // generation (ADR 0002), it is never replaced by `{}`.
  const generated = z.toJSONSchema(schema, {
    target: 'draft-2020-12',
    io: 'input',
  }) as Record<string, unknown>;
  const { $schema, title, description, ...rest } = generated;
  // A fixed key order keeps the committed file readable: identity of the schema first, then its shape.
  return `${JSON.stringify(
    { $schema, $id: `${ID_BASE}${file}`, title, description, ...rest },
    null,
    2,
  )}\n`;
}

/**
 * The public JSON Schemas (draft 2020-12), generated from the Zod contracts: file name to file content. Pure and
 * deterministic; `yarn schemas:generate` writes them to `schemas/`, `yarn schemas:check` fails when the committed
 * files differ.
 *
 * @public
 */
export function generateContractSchemas(): Record<string, string> {
  return {
    [CONTRACT_SCHEMA_FILES.spaces]: generate(
      spacesSchema,
      CONTRACT_SCHEMA_FILES.spaces,
    ),
    [CONTRACT_SCHEMA_FILES.desiredState]: generate(
      desiredStateSchema,
      CONTRACT_SCHEMA_FILES.desiredState,
    ),
  };
}
