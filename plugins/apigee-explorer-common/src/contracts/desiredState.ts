import { z } from 'zod';
import { DESIRED_STATE_COMPARED_RESOURCES, FLOW_HOOK_POINTS } from './compared';
import { reportDuplicates } from './duplicates';
import {
  httpUrl,
  schemaReferenceField,
  schemaVersionField,
  text,
} from './fields';
import {
  ContractParseResult,
  ContractReadOptions,
  readContractDocument,
} from './read';

// Wording of the compared attributes (ADR 0004 section 5, operator decision `drift.policy`). One sentence, so that
// every attribute of the published schema says how it is compared and what an omission means.
const EXACT =
  'Compared by exact match with the value observed in Apigee (case-sensitive, no trimming, no default-value equivalence).';
const OPTIONAL =
  'Optional: when omitted it is not managed (not compared, never a deviation).';
const compared = (what: string) => `${what} ${EXACT} ${OPTIONAL}`;
const comparedList = (what: string) =>
  `${what} Compared element by element, order included, by exact match with the value observed in Apigee. ${OPTIONAL}`;

const unorderedList = (what: string) =>
  `${what} Compared by exact match with the value observed in Apigee, order ignored. ${OPTIONAL}`;

function keyValueMaps(scope: string) {
  return z
    .array(
      z.strictObject({
        name: text(
          `Name of the key value map. Compared by presence only: entries and values are never read.`,
        ),
      }),
    )
    .meta({
      description: `Key value maps of ${scope}, by name. Optional: when the array is omitted none of its items is compared, but a map observed in Apigee and absent from the document is still reported as unmanaged unless excluded in the plugin configuration.`,
    });
}

const productField = (what: string) => compared(`${what}`);

const comparedSet = (what: string) =>
  `${what} Compared as a set: the order and a repeated name mean nothing; each name by exact match. ${OPTIONAL}`;

const apiProductSchema = z.strictObject({
  name: text(
    'Internal name of the API product (`ApiProduct.name`, not the display name), listed once. Compared by presence.',
  ),
  displayName: z
    .string()
    .min(1)
    .meta({ description: productField('Display name (`displayName`).') })
    .optional(),
  approvalType: z
    .string()
    .min(1)
    .meta({
      description: productField(
        'How API keys are approved (`approvalType`), as Apigee spells it, for example `auto` or `manual`.',
      ),
    })
    .optional(),
  environments: z
    .array(z.string().min(1))
    .meta({
      description: comparedSet(
        'Environments the product is bound to (`environments`).',
      ),
    })
    .optional(),
  proxies: z
    .array(z.string().min(1))
    .meta({
      description: comparedSet(
        'API proxies the product is bound to (`proxies`). The proxies named in operation groups are not this field and are not compared.',
      ),
    })
    .optional(),
  quota: z
    .strictObject({
      limit: z
        .string()
        .min(1)
        .meta({
          description: productField(
            'Requests allowed per app and interval (`quota`), a string as Apigee types it.',
          ),
        })
        .optional(),
      interval: z
        .string()
        .min(1)
        .meta({
          description: productField(
            'Number of time units of the quota interval (`quotaInterval`), a string.',
          ),
        })
        .optional(),
      timeUnit: z
        .string()
        .min(1)
        .meta({
          description: productField(
            'Time unit of the quota interval (`quotaTimeUnit`): `minute`, `hour`, `day` or `month`.',
          ),
        })
        .optional(),
    })
    .meta({
      description:
        'Quota set on the product itself. Quotas of operation groups are not compared.',
    })
    .optional(),
});

const tlsSchema = z
  .strictObject({
    enabled: z
      .boolean()
      .meta({
        description: compared('Whether TLS is enabled (`sSLInfo.enabled`).'),
      })
      .optional(),
    clientAuthEnabled: z
      .boolean()
      .meta({
        description: compared(
          'Whether two-way TLS is enabled (`sSLInfo.clientAuthEnabled`).',
        ),
      })
      .optional(),
    ignoreValidationErrors: z
      .boolean()
      .meta({
        description: compared(
          'Whether TLS certificate errors are ignored (`sSLInfo.ignoreValidationErrors`).',
        ),
      })
      .optional(),
    enforce: z
      .boolean()
      .meta({
        description: compared(
          'Whether TLS is strictly enforced (`sSLInfo.enforce`).',
        ),
      })
      .optional(),
    protocols: z
      .array(z.string().min(1))
      .meta({
        description: unorderedList(
          'TLS versions to use (`sSLInfo.protocols`).',
        ),
      })
      .optional(),
    ciphers: z
      .array(z.string().min(1))
      .meta({
        description: comparedList('Cipher suites to use (`sSLInfo.ciphers`).'),
      })
      .optional(),
    keyStore: z
      .string()
      .min(1)
      .meta({
        description: compared(
          'Resource id of the keystore the target server refers to (`sSLInfo.keyStore`). An identifier, never key material.',
        ),
      })
      .optional(),
    keyAlias: z
      .string()
      .min(1)
      .meta({
        description: compared(
          'Resource id of the alias holding the private key and certificate (`sSLInfo.keyAlias`). An identifier, never key material.',
        ),
      })
      .optional(),
    trustStore: z
      .string()
      .min(1)
      .meta({
        description: compared(
          'Resource id of the truststore the target server refers to (`sSLInfo.trustStore`). An identifier, never key material.',
        ),
      })
      .optional(),
    commonName: z
      .strictObject({
        value: z
          .string()
          .min(1)
          .meta({
            description: compared(
              'Expected common name of the certificate (`sSLInfo.commonName.value`).',
            ),
          })
          .optional(),
        wildcardMatch: z
          .boolean()
          .meta({
            description: compared(
              'Whether the certificate is matched as a wildcard certificate (`sSLInfo.commonName.wildcardMatch`).',
            ),
          })
          .optional(),
      })
      .meta({
        description:
          'Expected common name of the certificate (`sSLInfo.commonName`).',
      })
      .optional(),
  })
  .meta({
    description:
      'TLS configuration of the target server (`sSLInfo`). Optional: every attribute below is declared only if your IaC manages it.',
  });

const targetServerSchema = z.strictObject({
  name: text('Name (resource id) of the target server. Compared by presence.'),
  host: z
    .string()
    .min(1)
    .meta({
      description: compared(
        'Host name the target server connects to (`host`).',
      ),
    })
    .optional(),
  port: z
    .number()
    .int()
    .min(1)
    .max(65535)
    .meta({
      description: compared(
        'Port the target server connects to (`port`), 1 to 65535.',
      ),
    })
    .optional(),
  enabled: z
    .boolean()
    .meta({
      description: compared(
        'Whether the target server is enabled (`isEnabled`).',
      ),
    })
    .optional(),
  protocol: z
    .string()
    .min(1)
    .meta({
      description: compared(
        'Protocol of the target server (`protocol`), as Apigee spells it, for example `HTTP`, `HTTP2` or `GRPC`.',
      ),
    })
    .optional(),
  tls: tlsSchema.optional(),
});

const flowHookSchema = z.strictObject({
  point: z.enum(FLOW_HOOK_POINTS).meta({
    description:
      'Flow hook point (`flowHookPoint`), one of the four points of the platform. Compared by presence of a shared flow attached to it.',
  }),
  sharedFlow: z
    .string()
    .min(1)
    .meta({
      description: compared(
        'Name of the shared flow attached to the hook point (`sharedFlow`). A hook declared without `sharedFlow` is declared with its attachment not managed (nothing is compared); a hook point with nothing attached in Apigee is never reported.',
      ),
    })
    .optional(),
});

const serviceAccount = (what: string) =>
  z
    .string()
    .min(1)
    .meta({
      description: `Since schema 1.1. Service account the deployment of ${what} runs as (\`Deployment.serviceAccount\`): the bare e-mail or \`projects/-/serviceAccounts/<email>\`, the same account either way. Compared by exact match of the e-mail once that exact prefix is removed (case-sensitive, no trimming); a resource name that names a project is a difference. Optional: when omitted it is not managed (not compared, never a deviation). A declared account that Apigee does not report is shown as unknown, never as in sync.`,
    })
    .optional();

const proxySchema = z.strictObject({
  name: text(
    'Name of the API proxy. Compared by presence of a deployment in the environment.',
  ),
  revision: z
    .string()
    .min(1)
    .meta({
      description: compared('Deployed revision of the proxy, for example `3`.'),
    })
    .optional(),
  serviceAccount: serviceAccount('the proxy'),
  sourceUrl: httpUrl(
    'Link to the declaration of this proxy in your IaC repository (http or https), shown as the "IaC source" action link. Informational: never compared.',
  ).optional(),
  keyValueMaps: keyValueMaps('this API proxy').optional(),
});

const sharedFlowSchema = z.strictObject({
  name: text(
    'Name of the shared flow. Compared by presence of a deployment in the environment.',
  ),
  revision: z
    .string()
    .min(1)
    .meta({
      description: compared(
        'Deployed revision of the shared flow, for example `2`.',
      ),
    })
    .optional(),
  serviceAccount: serviceAccount('the shared flow'),
});

const environmentSchema = z.strictObject({
  name: text(
    'Name of the Apigee environment, as in Apigee. Listed once in the document.',
  ),
  proxies: z
    .array(proxySchema)
    .meta({
      description:
        'API proxy deployments of this environment. Optional: when the array is omitted no attribute of any proxy is compared, but a proxy deployed in Apigee and absent from the document is still reported as unmanaged unless excluded in the plugin configuration.',
    })
    .optional(),
  sharedFlows: z
    .array(sharedFlowSchema)
    .meta({
      description:
        'Shared flow deployments of this environment. Optional: when the array is omitted no attribute is compared, but an observed shared flow absent from the document is still reported as unmanaged unless excluded.',
    })
    .optional(),
  targetServers: z
    .array(targetServerSchema)
    .meta({
      description:
        'Target servers of this environment. Optional: when the array is omitted no attribute is compared, but an observed target server absent from the document is still reported as unmanaged unless excluded.',
    })
    .optional(),
  flowHooks: z
    .array(flowHookSchema)
    .meta({
      description:
        'Flow hooks of this environment. Optional: when the array is omitted no hook is compared, and a hook point with a shared flow attached in Apigee is reported as unmanaged unless excluded. A hook point with nothing attached is never reported.',
    })
    .optional(),
  keyValueMaps: keyValueMaps('this environment').optional(),
});

/**
 * Zod contract of `desired-state.json` (ADR 0002 section 8, ADR 0004 section 5): the source of the committed
 * `desired-state.schema.json`.
 *
 * @public
 */
export const desiredStateSchema = z
  .strictObject({
    $schema: schemaReferenceField,
    schemaVersion: schemaVersionField,
    generatedAt: z.iso
      .datetime({
        offset: true,
        error: 'must be an RFC 3339 timestamp such as "2026-01-15T03:00:00Z"',
      })
      .meta({
        description:
          'When your export produced this document, an RFC 3339 timestamp. The plugin reports the document as stale when it is older than the configured maximum age.',
      }),
    generator: text(
      'Name of the tool or job that produced this document, for traceability. Free text.',
    ),
    organization: text(
      'Name of the Apigee organization this document describes.',
    ),
    source: z
      .strictObject({
        repository: text(
          'Repository the desired state comes from, as a URL or an identifier.',
        ).optional(),
        revision: text(
          'Revision of the repository the export was made from.',
        ).optional(),
      })
      .meta({
        description:
          'Where the desired state comes from. Informational: never compared.',
      })
      .optional(),
    coverage: z
      .strictObject({
        environments: z
          .array(text('Environment name.'))
          .meta({ description: 'Environments your export says it covers.' })
          .optional(),
        resourceTypes: z
          .array(
            z.enum(
              Object.keys(DESIRED_STATE_COMPARED_RESOURCES) as [
                string,
                ...string[],
              ],
            ),
          )
          .meta({
            description:
              'Kinds of resources your export says it covers: proxy, sharedFlow, targetServer, flowHook, keyValueMap, apiProduct (since schema 1.1).',
          })
          .optional(),
      })
      .meta({
        description:
          'What your export job says it covers. It is informational only: it is displayed, and it never suppresses a drift finding.',
      })
      .optional(),
    keyValueMaps: keyValueMaps('the organization').optional(),
    apiProducts: z
      .array(apiProductSchema)
      .meta({
        description:
          'Since schema 1.1. API products of the organization. Compared only when the plugin configuration sets `apigeeExplorer.drift.compareApiProducts` (off by default); a product observed in Apigee and not listed here is then reported as unmanaged unless excluded.',
      })
      .optional(),
    environments: z.array(environmentSchema).meta({
      description:
        'The environments the document describes, each listed once. Declare what your IaC manages and nothing it cannot back.',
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
    // Cross-field rules of ADR 0002 section 7: not expressible in JSON Schema. Names are compared exactly, as
    // Apigee's are case sensitive; the same name in two environments is fine, in one array it is not.
    reportDuplicates(
      ctx,
      doc.environments,
      ['environments'],
      'name',
      'environment name',
    );
    reportDuplicates(
      ctx,
      doc.keyValueMaps,
      ['keyValueMaps'],
      'name',
      'key value map name',
    );
    reportDuplicates(
      ctx,
      doc.apiProducts,
      ['apiProducts'],
      'name',
      'API product name',
    );
    if (!Array.isArray(doc.environments)) return;
    doc.environments.forEach((env, e) => {
      if (typeof env !== 'object' || env === null) return;
      const at = ['environments', e];
      reportDuplicates(
        ctx,
        env.proxies,
        [...at, 'proxies'],
        'name',
        'proxy name',
      );
      if (Array.isArray(env.proxies)) {
        env.proxies.forEach((proxy, p) =>
          reportDuplicates(
            ctx,
            proxy?.keyValueMaps,
            [...at, 'proxies', p, 'keyValueMaps'],
            'name',
            'key value map name',
          ),
        );
      }
      reportDuplicates(
        ctx,
        env.sharedFlows,
        [...at, 'sharedFlows'],
        'name',
        'shared flow name',
      );
      reportDuplicates(
        ctx,
        env.targetServers,
        [...at, 'targetServers'],
        'name',
        'target server name',
      );
      reportDuplicates(
        ctx,
        env.flowHooks,
        [...at, 'flowHooks'],
        'point',
        'flow hook point',
      );
      reportDuplicates(
        ctx,
        env.keyValueMaps,
        [...at, 'keyValueMaps'],
        'name',
        'key value map name',
      );
    });
  })
  .meta({
    title: 'Apigee Explorer desired state',
    description:
      'The desired state of an Apigee X organization, as your IaC intends it, exported by your CI. The plugin compares it with what runs in Apigee, by exact match, and reports every gap as drift. Required: the document header, the organization, the environment names and the identity of each resource. Every other attribute and every array is optional, and an omitted attribute is not managed: it is not compared and is never a deviation. A resource observed in Apigee and absent from the document is still reported as unmanaged (a deviation) unless the plugin configuration excludes it. Unknown properties are rejected, so that a typo fails in your CI. Not expressible in JSON Schema, enforced by the reader and the validation CLI: an environment is listed once, and within one environment each proxy name, shared flow name, target server name, key value map name (per scope) and flow hook point is listed once, compared exactly, and an API product name is listed once in the organization.',
  });

/**
 * A `desired-state.json` document, as read.
 *
 * @public
 */
export type DesiredStateDocument = z.infer<typeof desiredStateSchema>;

/**
 * Reads `desired-state.json` from its text or from an already parsed value: typed data with warnings, or located
 * errors. Same envelope as {@link parseSpaces}.
 *
 * @public
 */
export function parseDesiredState(
  input: unknown,
  options?: ContractReadOptions,
): ContractParseResult<DesiredStateDocument> {
  return readContractDocument(desiredStateSchema, input, options, path => {
    // Closed enums a newer minor may extend (ADR 0002 section 6): a coverage resource type is dropped, a flow hook
    // whose point is unknown is dropped with it, since a hook is identified by its point.
    if (
      path[0] === 'coverage' &&
      path[1] === 'resourceTypes' &&
      path.length === 3
    )
      return path;
    if (
      path[0] === 'environments' &&
      path[2] === 'flowHooks' &&
      path[4] === 'point' &&
      path.length === 5
    )
      return path.slice(0, 4);
    return undefined;
  });
}
