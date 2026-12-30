import { z } from 'zod';
import {
  DEFAULT_PAGE_LIMIT,
  errorResponseSchema,
  driftSummaryResponseSchema,
  driftUnplacedResponseSchema,
  healthResponseSchema,
  inventoryResponseSchema,
  MAX_PAGE_LIMIT,
  proxyResponseSchema,
  refreshAcceptedSchema,
  refreshRunSchema,
  spaceDriftResponseSchema,
  usageResponseSchema,
  spaceMatrixResponseSchema,
  spacesResponseSchema,
  statusResponseSchema,
} from './rest';

// The OpenAPI 3.1 description of the REST API, generated from the Zod contracts (`yarn openapi:generate`) and committed
// in the backend package. Not exported by the package: scripts/openapi.cjs reads this file.

const jsonSchema = (schema: z.ZodType) => {
  const { $schema, ...rest } = z.toJSONSchema(schema, { io: 'output' });
  return rest;
};
const content = (schema: z.ZodType) => ({
  'application/json': { schema: jsonSchema(schema) },
});

const query = (name: string, description: string, schema: object) => ({
  name,
  in: 'query',
  required: false,
  description,
  schema,
});
const organization = query(
  'organization',
  'Apigee organisation. Required when several are configured.',
  { type: 'string' },
);
const paging = [
  query(
    'limit',
    `Page size; a value over ${MAX_PAGE_LIMIT} is clamped to it.`,
    { type: 'integer', minimum: 1, default: DEFAULT_PAGE_LIMIT },
  ),
  query('offset', 'Items to skip.', { type: 'integer', minimum: 0 }),
];
const pathParameter = (name: string, description: string) => ({
  name,
  in: 'path',
  required: true,
  description,
  schema: { type: 'string' },
});

const error = (status: string) => ({
  [status]: { $ref: `#/components/responses/Error${status}` },
});
const unauthenticated = {
  '401': {
    description:
      'No valid credentials: refused by the authentication policy of the backend, in the error format of Backstage.',
  },
};

function operation(
  summary: string,
  schema: z.ZodType,
  parameters: object[] = [],
  errors: string[] = [],
) {
  return {
    get: {
      summary,
      ...(parameters.length ? { parameters } : {}),
      responses: {
        '200': { description: 'OK', content: content(schema) },
        ...unauthenticated,
        ...Object.assign({}, ...['403', ...errors, '500'].map(error)),
      },
    },
  };
}

const refresh = (summary: string, security?: object[]) => ({
  post: {
    summary,
    ...(security ? { security } : {}),
    parameters: [
      {
        ...query('scope', 'What to read again.', {
          type: 'string',
          enum: ['inventory', 'spaces', 'desired-state', 'usage'],
        }),
        required: true,
      },
    ],
    responses: {
      '202': {
        description: 'Asked for. No body is accepted.',
        content: content(refreshAcceptedSchema),
      },
      ...Object.assign({}, ...['400', '401', '403', '429', '500'].map(error)),
    },
  },
});

/** The content of `openapi.json`. */
export function generateOpenApi(): string {
  const errorResponse = (description: string) => ({
    description,
    content: content(errorResponseSchema),
  });
  const document = {
    openapi: '3.1.0',
    info: {
      title: 'Apigee explorer API',
      version: '1',
      description:
        'API over the stored snapshot, served under /api/apigee-explorer. The reading routes need the permission apigee-explorer.read; /v1/health is public; the refresh routes are off unless apigeeExplorer.refresh.enabled and only ask for a reading. No request carries data or writes to Google.',
    },
    paths: {
      '/v1/refresh': refresh(
        'Read a source again now. A signed-in user with the permission apigee-explorer.refresh.',
      ),
      '/v1/refresh/ci': refresh(
        'The same for a CI job, with its own ID token as the Bearer token. Every refusal of the caller is the same 401.',
        [],
      ),
      '/v1/runs/{id}': operation(
        'The run of a refresh.',
        refreshRunSchema,
        [pathParameter('id', 'Run id.')],
        ['404'],
      ),
      '/v1/health': {
        get: {
          summary: 'The plugin is up. Public.',
          security: [],
          responses: {
            '200': {
              description: 'OK',
              content: content(healthResponseSchema),
            },
          },
        },
      },
      '/v1/status': operation(
        'State of the configuration, the storage, the collector and the sources.',
        statusResponseSchema,
      ),
      '/v1/spaces': operation(
        'The Spaces of an organisation.',
        spacesResponseSchema,
        [organization, ...paging],
        ['400', '404'],
      ),
      '/v1/spaces/{id}/matrix': operation(
        'The cross-environment matrix of a Space.',
        spaceMatrixResponseSchema,
        [
          pathParameter('id', 'Space id, compared case-insensitively.'),
          organization,
          ...paging,
        ],
        ['400', '404'],
      ),
      '/v1/spaces/{id}/drift': operation(
        'The differences between the desired state and Apigee for a Space, deviations first.',
        spaceDriftResponseSchema,
        [
          pathParameter('id', 'Space id, compared case-insensitively.'),
          organization,
          ...paging,
        ],
        ['400', '404'],
      ),
      '/v1/drift/unplaced': operation(
        'The differences that belong to no Space, deviations first.',
        driftUnplacedResponseSchema,
        [organization, ...paging],
        ['400', '404'],
      ),
      '/v1/drift/summary': operation(
        'Deviation counts per Space and environment, and why the comparison is impossible when it is.',
        driftSummaryResponseSchema,
        [organization],
        ['400', '404'],
      ),
      '/v1/spaces/{id}/usage': operation(
        'The traffic of the proxies of a Space, per environment, with the period it covers.',
        usageResponseSchema,
        [pathParameter('id', 'Space identifier.'), organization, ...paging],
        ['400', '404'],
      ),
      '/v1/usage/proxies/{name}': operation(
        'The traffic of one proxy, per environment.',
        usageResponseSchema,
        [pathParameter('name', 'Proxy name, exact.'), organization],
        ['400'],
      ),
      '/v1/usage/candidates': operation(
        'The proxies a dormancy rule names in some environment, oldest last call first, with every environment they are in.',
        usageResponseSchema,
        [
          organization,
          query('severity', 'Lowest severity of the rule to list.', {
            type: 'string',
            enum: ['info', 'low', 'medium', 'high'],
          }),
          ...paging,
        ],
        ['400'],
      ),
      '/v1/proxies/{name}': operation(
        'One API proxy. With a desired state configured, a declared proxy that Apigee does not hold answers 200 with `drift` and without `proxy`.',
        proxyResponseSchema,
        [pathParameter('name', 'Proxy name, exact.'), organization],
        ['400', '404'],
      ),
      '/v1/inventory': operation(
        'The proxies and their Spaces, for services only (a user receives 403).',
        inventoryResponseSchema,
        [organization, ...paging],
        ['400', '404'],
      ),
    },
    components: {
      responses: {
        Error400: errorResponse('A parameter is malformed or missing.'),
        Error403: errorResponse(
          'The permission is denied, or the caller is of the wrong kind.',
        ),
        Error404: errorResponse('Unknown organisation, Space or proxy.'),
        Error500: errorResponse('Unexpected error; no detail is given.'),
      },
    },
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}
