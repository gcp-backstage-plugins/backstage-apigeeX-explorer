/** What an entity says about Apigee (ADR 0005 §2), and where the screens of the plugin are offered. */
import type { Entity } from '@backstage/catalog-model';
import { APIGEE_ANNOTATIONS as A } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';

const isKind = (entity: Entity, ...kinds: string[]) =>
  kinds.includes(entity.kind.toLowerCase());

export const spaceOf = (entity: Entity) =>
  entity.metadata.annotations?.[A.space]?.trim() || undefined;

export const organizationOf = (entity: Entity) =>
  entity.metadata.annotations?.[A.organization]?.trim() || undefined;

export const proxyNamesOf = (entity: Entity) => [
  ...new Set(
    (entity.metadata.annotations?.[A.proxyName] ?? '')
      .split(',')
      .map(name => name.trim())
      .filter(Boolean),
  ),
];

/** A `System` that stands for a Space. */
export const isSpaceEntity = (entity: Entity) =>
  isKind(entity, 'system') && spaceOf(entity) !== undefined;

/** An entity that names API proxies, other than the `System` of a Space. */
export const isProxyEntity = (entity: Entity) =>
  isKind(entity, 'api', 'component', 'resource') &&
  proxyNamesOf(entity).length > 0;

/**
 * Whether the plugin has something to show on this entity (legacy frontend system).
 *
 * @public
 */
export const isApigeeExplorerAvailable = (entity: Entity) =>
  isSpaceEntity(entity) || isProxyEntity(entity);
