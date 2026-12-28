/**
 * A System for each Space of `spaces.json` and a Resource for each proxy of it (ADR 0005 §3), one provider for each
 * organisation so that none removes the entities of another. It replaces what it emitted only with a whole, complete
 * and consistent read of the inventory: otherwise nothing is applied and the entities stay.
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

type Space = InventoryResponse['spaces'][number];
type Proxy = InventoryResponse['proxies'][number];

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
    let inventory: { spaces: Space[]; proxies: Proxy[] } | string;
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
    await this.connection.applyMutation({
      type: 'full',
      entities: this.entities(inventory.spaces, inventory.proxies).map(
        entity => ({ entity, locationKey: this.getProviderName() }),
      ),
    });
  }

  /** Every page of one state of the data, or why it cannot be used. */
  private async wholeInventory() {
    const { organization, read } = this.options;
    const spaces = new Map<string, Space>();
    const proxies: Proxy[] = [];
    let revision: string | undefined;
    for (;;) {
      const page = await read(organization, proxies.length);
      if (page.status !== 'ok') return `the inventory is "${page.status}"`;
      if (page.freshness?.coverage !== 'complete') {
        return 'the inventory is not complete, a proxy may be missing';
      }
      if (proxies.length && page.revision !== revision) {
        return 'the data changed while it was read';
      }
      revision = page.revision;
      for (const space of page.spaces) spaces.set(space.id, space);
      proxies.push(...page.proxies);
      if (proxies.length >= page.page.total) {
        return { spaces: [...spaces.values()], proxies };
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
      if (!placed || !named('Resource', proxy.name)) continue;
      out.push(
        entity('Resource', proxy.name, {}, APIGEE_ANNOTATIONS.proxyName, {
          type: 'apigee-api-proxy',
          ...placed,
        }),
      );
    }
    if (skipped.length) {
      const more = skipped.length - LISTED;
      logger.warn(
        `Catalog entities of "${organization}": not emitted: ${skipped
          .slice(0, LISTED)
          .join(', ')}${more > 0 ? ` and ${more} more` : ''}`,
      );
    }
    return out;
  }
}
