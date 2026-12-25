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
 * Every permission of the plugin, as registered with the permissions registry.
 *
 * @public
 */
export const apigeeExplorerPermissions: BasicPermission[] = [
  apigeeExplorerReadPermission,
];
