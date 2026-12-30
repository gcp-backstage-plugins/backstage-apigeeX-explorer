/** The inventory of the backend plugin, asked as this plugin (a plugin-to-plugin token). */
import type {
  AuthService,
  DiscoveryService,
} from '@backstage/backend-plugin-api';
import {
  APIGEE_EXPLORER_PLUGIN_ID,
  InventoryResponse,
  inventoryResponseSchema,
  MAX_PAGE_LIMIT,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';

const TIMEOUT_MS = 60_000;

export type ReadInventory = (
  organization: string,
  offset: number,
) => Promise<InventoryResponse>;

export function inventoryReader(deps: {
  auth: AuthService;
  discovery: DiscoveryService;
  fetch?: typeof fetch;
}): ReadInventory {
  return async (organization, offset) => {
    const { token } = await deps.auth.getPluginRequestToken({
      onBehalfOf: await deps.auth.getOwnServiceCredentials(),
      targetPluginId: APIGEE_EXPLORER_PLUGIN_ID,
    });
    const base = await deps.discovery.getBaseUrl(APIGEE_EXPLORER_PLUGIN_ID);
    const query = new URLSearchParams({
      organization,
      limit: String(MAX_PAGE_LIMIT),
      offset: String(offset),
    });
    const response = await (deps.fetch ?? fetch)(
      `${base}/v1/inventory?${query}`,
      {
        headers: { authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (!response.ok)
      throw new Error(`The inventory answered ${response.status}`);
    return inventoryResponseSchema.parse(await response.json());
  };
}
