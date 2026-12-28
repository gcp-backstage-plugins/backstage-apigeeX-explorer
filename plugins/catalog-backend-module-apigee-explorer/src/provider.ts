/**
 * A System for each Space of `spaces.json` and a Resource for each proxy of it (ADR 0005 §3), one provider for each
 * organisation so that none removes the entities of another. One rule: only a complete, recent reading removes an
 * entity, and never most of them at once. Short of that, what was read is added or updated and nothing is removed;
 * without a consistent reading, nothing is applied.
 */
import type { LoggerService } from '@backstage/backend-plugin-api';
import {
  ANNOTATION_LOCATION,
  ANNOTATION_ORIGIN_LOCATION,
  Entity,
  KubernetesValidatorFunctions,
  parseEntityRef,
  stringifyEntityRef,
} from '@backstage/catalog-model';
import type {
  EntityProvider,
  EntityProviderConnection,
} from '@backstage/plugin-catalog-node';
import {
  APIGEE_ANNOTATIONS,
  InventoryResponse,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import type { ReadInventory } from './read';

/** Names listed in one warning at most. */
const LISTED = 20;

/** What says the stored inventory is not of now. */
const NOT_RECENT = [
  'collector-off',
  'last-run-failed',
  'outdated',
  'environments-stale',
];
/** Removals a small set may always lose, as long as they are no more than half. */
const SMALL = 5;

type Space = InventoryResponse['spaces'][number];
type Proxy = InventoryResponse['proxies'][number];

const listed = (names: string[]) => {
  const more = names.length - LISTED;
  return `${names.slice(0, LISTED).join(', ')}${
    more > 0 ? ` and ${more} more` : ''
  }`;
};
const quoted = (names: string[]) => listed(names.map(n => JSON.stringify(n)));

/** Named by a source of the backend, not listed by Apigee and deployed nowhere. */
const unknownToApigee = (proxy: Proxy) =>
  !proxy.listed && !proxy.deployedEnvironments.length;

/** Why what is missing from this reading may not be taken for gone. */
function doubts(page: InventoryResponse, proxies: Proxy[]): string[] {
  const out: string[] = [];
  const fresh = page.freshness;
  if (fresh?.coverage !== 'complete') {
    const environments = [
      ...(fresh?.failedEnvironments ?? []).map(e => e.environment),
      ...(fresh?.notCheckedEnvironments ?? []),
      ...(fresh?.staleEnvironments ?? []).map(e => e.environment),
    ];
    const unlisted = proxies.filter(p => !p.listed).map(p => p.name);
    out.push(
      [
        'the inventory is not complete',
        environments.length
          ? `environments not read: ${listed([...new Set(environments)])}`
          : '',
        unlisted.length
          ? `not listed by Apigee (remove from spaces.json what no longer exists): ${quoted(
              unlisted,
            )}`
          : '',
      ]
        .filter(Boolean)
        .join(', '),
    );
  }
  const old = (fresh?.warnings ?? []).filter(w => NOT_RECENT.includes(w));
  if (old.length) out.push(`the inventory is not recent (${old.join(', ')})`);
  const { spaces, annotations } = page.sources;
  if (spaces.status !== 'ok') out.push(`spaces.json is "${spaces.status}"`);
  if (annotations.status !== 'ok' && annotations.status !== 'off') {
    out.push(`the catalog annotations are "${annotations.status}"`);
  }
  return out;
}

/** A full reference: a short one would be read in the namespace of the organisation. */
function reference(value: string | undefined, kind: string) {
  if (!value) return undefined;
  try {
    const ref = parseEntityRef(value, {
      defaultKind: kind,
      defaultNamespace: 'default',
    });
    const valid =
      KubernetesValidatorFunctions.isValidNamespace(ref.namespace) &&
      KubernetesValidatorFunctions.isValidObjectName(ref.name) &&
      KubernetesValidatorFunctions.isValidObjectName(ref.kind);
    return valid ? stringifyEntityRef(ref) : undefined;
  } catch {
    return undefined;
  }
}

export class ApigeeEntityProvider implements EntityProvider {
  private connection?: EntityProviderConnection;

  constructor(
    private readonly options: {
      organization: string;
      read: ReadInventory;
      emitUnassigned: boolean;
      defaultOwner?: string;
      /** The share of its entities one reading may remove; 100 removes any, the last one included. */
      maxRemovalPercent: number;
      /** The references of the entities the catalog holds from this provider. */
      existing: () => Promise<string[]>;
      logger: LoggerService;
      /** Puts `run` on the scheduler, once the catalog is there to take what it reads. */
      schedule: (run: () => Promise<void>) => Promise<void>;
    },
  ) {}

  getProviderName() {
    return `apigee-explorer:${this.options.organization}`;
  }

  async connect(connection: EntityProviderConnection) {
    this.connection = connection;
    await this.options.schedule(() => this.run());
  }

  async run(): Promise<void> {
    const { organization, logger } = this.options;
    if (!this.connection) return;
    const kept = (why: string) =>
      logger.warn(
        `Catalog entities of "${organization}": ${why}; the previous entities stay`,
      );
    if (!KubernetesValidatorFunctions.isValidNamespace(organization)) {
      kept(
        'the organisation name is not a valid namespace, nothing is emitted',
      );
      return;
    }
    let inventory: Awaited<ReturnType<typeof this.wholeInventory>>;
    try {
      inventory = await this.wholeInventory();
    } catch (error) {
      kept(`the inventory could not be read (${(error as Error)?.message})`);
      return;
    }
    if (typeof inventory === 'string') {
      kept(inventory);
      return;
    }
    await this.apply(
      this.entities(inventory.spaces, inventory.proxies),
      inventory.doubts,
    );
  }

  private async apply(entities: Entity[], inDoubt: string[]) {
    const { organization, logger, maxRemovalPercent } = this.options;
    const connection = this.connection!;
    const deferred = entities.map(entity => ({
      entity,
      locationKey: this.getProviderName(),
    }));
    const onlyAdd = async (why: string) => {
      logger.warn(
        `Catalog entities of "${organization}": ${why}; what was read is added or updated, nothing is removed`,
      );
      if (deferred.length) {
        await connection.applyMutation({
          type: 'delta',
          added: deferred,
          removed: [],
        });
      }
    };
    if (inDoubt.length) return onlyAdd(inDoubt.join('; '));
    if (maxRemovalPercent < 100) {
      let held: string[];
      try {
        held = await this.options.existing();
      } catch (error) {
        return onlyAdd(
          `what the catalog holds could not be read (${
            (error as Error)?.message
          })`,
        );
      }
      const next = new Set(
        entities.map(e => stringifyEntityRef(e).toLowerCase()),
      );
      const gone = held.filter(ref => !next.has(ref.toLowerCase()));
      const ceiling = Math.max(
        Math.floor((held.length * maxRemovalPercent) / 100),
        Math.min(SMALL, Math.floor(held.length / 2)),
      );
      // Nothing read is never a reason to remove, even before the catalog has processed what was last applied.
      if (!entities.length && !held.length) return undefined;
      if (gone.length > ceiling) {
        return onlyAdd(
          `this reading would remove ${gone.length} of ${
            held.length
          } entities (${quoted(
            gone,
          )}), more than apigeeExplorer.catalogProvider.maxRemovalPercent (${maxRemovalPercent}) allows: to remove them on purpose, see the module's README`,
        );
      }
    }
    return connection.applyMutation({ type: 'full', entities: deferred });
  }

  /** Every page of one state of the data, or why it cannot be used. */
  private async wholeInventory() {
    const { organization, read } = this.options;
    const spaces = new Map<string, Space>();
    const proxies: Proxy[] = [];
    let revision: string | undefined;
    let first: InventoryResponse | undefined;
    for (;;) {
      const page = await read(organization, proxies.length);
      if (page.status !== 'ok') return `the inventory is "${page.status}"`;
      if (proxies.length && page.revision !== revision) {
        return 'the data changed while it was read';
      }
      revision = page.revision;
      first ??= page;
      for (const space of page.spaces) spaces.set(space.id, space);
      proxies.push(...page.proxies);
      if (proxies.length >= page.page.total) {
        return {
          spaces: [...spaces.values()],
          proxies,
          doubts: doubts(first, proxies),
        };
      }
      if (!page.proxies.length) return 'a page of the inventory is missing';
    }
  }

  private entities(spaces: Space[], proxies: Proxy[]): Entity[] {
    const { organization, logger } = this.options;
    const location = this.getProviderName();
    const marks = {
      [ANNOTATION_LOCATION]: location,
      [ANNOTATION_ORIGIN_LOCATION]: location,
      [APIGEE_ANNOTATIONS.organization]: organization,
    };
    const skipped: string[] = [];
    // The catalog compares references without regard to case.
    const taken = new Set<string>();
    const named = (kind: string, name: string) => {
      const key = `${kind}:${name.toLowerCase()}`;
      if (
        !KubernetesValidatorFunctions.isValidObjectName(name) ||
        taken.has(key)
      ) {
        skipped.push(`${kind} ${JSON.stringify(name)} (name)`);
        return false;
      }
      taken.add(key);
      return true;
    };
    const entity = (
      kind: 'System' | 'Resource',
      name: string,
      more: { title?: string; description?: string },
      annotation: string,
      spec: Record<string, string>,
    ): Entity => ({
      apiVersion: 'backstage.io/v1alpha1',
      kind,
      metadata: {
        namespace: organization,
        name,
        ...(more.title ? { title: more.title } : {}),
        ...(more.description ? { description: more.description } : {}),
        annotations: { ...marks, [annotation]: name },
      },
      spec,
    });

    const out: Entity[] = [];
    const owners = new Map<string, { owner: string; system: string }>();
    for (const space of spaces) {
      // A Space known from the catalog only has its System there.
      if (!space.declared) continue;
      const owner = reference(space.owner, 'group');
      const domain = reference(space.domain, 'domain');
      if (!owner || (space.domain && !domain)) {
        skipped.push(
          `System ${JSON.stringify(
            space.id,
          )} (owner or domain is no entity reference)`,
        );
        continue;
      }
      if (!named('System', space.id)) continue;
      out.push(
        entity('System', space.id, space, APIGEE_ANNOTATIONS.space, {
          owner,
          ...(domain ? { domain } : {}),
        }),
      );
      owners.set(space.id, {
        owner,
        system: `system:${organization}/${space.id}`,
      });
    }

    const fallback = reference(this.options.defaultOwner, 'group');
    for (const proxy of proxies) {
      let placed: { owner: string; system?: string } | undefined;
      if (proxy.assignment.status === 'assigned') {
        placed = owners.get(proxy.assignment.space);
      } else if (
        proxy.assignment.status === 'unassigned' &&
        this.options.emitUnassigned &&
        fallback
      ) {
        placed = { owner: fallback };
      }
      if (!placed || unknownToApigee(proxy)) continue;
      if (!named('Resource', proxy.name)) continue;
      out.push(
        entity('Resource', proxy.name, {}, APIGEE_ANNOTATIONS.proxyName, {
          type: 'apigee-api-proxy',
          ...placed,
        }),
      );
    }
    if (skipped.length) {
      logger.warn(
        `Catalog entities of "${organization}": not emitted: ${listed(
          skipped,
        )}`,
      );
    }
    const stale = proxies.filter(unknownToApigee).map(p => p.name);
    if (stale.length) {
      logger.warn(
        `Catalog entities of "${organization}": no entity for what Apigee does not list: ${quoted(
          stale,
        )}`,
      );
    }
    return out;
  }
}
