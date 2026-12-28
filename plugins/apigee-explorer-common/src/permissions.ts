import {
  BasicPermission,
  createPermission,
} from '@backstage/plugin-permission-common';

/**
 * Reading what the plugin knows: the status, the Spaces, the matrix, a proxy and the inventory. Checked by the backend
 * on every data route.
 *
 * @public
 */
export const apigeeExplorerReadPermission: BasicPermission = createPermission({
  name: 'apigee-explorer.read',
  attributes: { action: 'read' },
});

/**
 * Asking the backend to read its sources again (#30). Distinct from reading: it spends API quota. Checked for signed-in
 * users; a CI job is let in by its own token instead.
 *
 * @public
 */
export const apigeeExplorerRefreshPermission: BasicPermission =
  createPermission({
    name: 'apigee-explorer.refresh',
    attributes: { action: 'update' },
  });

/**
 * Every permission of the plugin, as registered with the permissions registry.
 *
 * @public
 */
export const apigeeExplorerPermissions: BasicPermission[] = [
  apigeeExplorerReadPermission,
  apigeeExplorerRefreshPermission,
];
