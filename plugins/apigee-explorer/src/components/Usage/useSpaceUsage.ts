/** The traffic of a Space, page by page: the first proxies show while the others are read. */
import { useApi } from '@backstage/core-plugin-api';
import type { UsageResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { useCallback, useEffect, useState } from 'react';
import { ApigeeApiError, apigeeExplorerApiRef } from '../../api';

export const BATCH = 200;
const ATTEMPTS = 3;

export type SpaceUsage = {
  /** `off`: usage is not switched on, and nothing is shown. */
  phase: 'unknown' | 'off' | 'reading' | 'partial' | 'done' | 'error';
  data?: UsageResponse;
  error?: unknown;
};

export function useSpaceUsage(spaceId: string, organization?: string) {
  const api = useApi(apigeeExplorerApiRef);
  const [attempt, setAttempt] = useState(0);
  const key = `${spaceId}\n${organization}\n${attempt}`;
  const [result, setResult] = useState<SpaceUsage & { key?: string }>({
    phase: 'unknown',
  });
  useEffect(() => {
    let current = true;
    const set = (next: SpaceUsage) => {
      if (current) setResult({ ...next, key });
    };
    const read = async () => {
      const status = await api.getStatus();
      if (!status.usage?.enabled) return set({ phase: 'off' });
      set({ phase: 'reading' });
      for (let tries = 0; tries < ATTEMPTS && current; tries++) {
        const proxies: UsageResponse['proxies'] = [];
        const names = new Set<string>();
        const silenced = new Map<string, UsageResponse['silencedBy'][number]>();
        let total: number | undefined;
        while (current) {
          const next = await api.getSpaceUsage(spaceId, {
            organization,
            limit: BATCH,
            offset: proxies.length,
          });
          // A list that moves under the pages gives a proxy twice, or never: read again.
          const moved =
            (total !== undefined && next.page.total !== total) ||
            next.proxies.some(p => names.has(p.name)) ||
            (!next.proxies.length && proxies.length < next.page.total);
          if (moved) break;
          total = next.page.total;
          for (const proxy of next.proxies) names.add(proxy.name);
          proxies.push(...next.proxies);
          for (const s of next.silencedBy) {
            silenced.set(`${s.environment}\n${s.reason}`, s);
          }
          const done = proxies.length >= total;
          set({
            phase: done ? 'done' : 'partial',
            data: {
              ...next,
              proxies: [...proxies],
              silencedBy: [...silenced.values()],
              page: { ...next.page, offset: 0 },
            },
          });
          if (done) return undefined;
        }
      }
      throw new ApigeeApiError(
        'CHANGING',
        'The data changed while it was read: retry',
      );
    };
    read().catch(error => set({ phase: 'error', error }));
    return () => {
      current = false;
    };
  }, [api, spaceId, organization, key]);
  const fresh: SpaceUsage =
    result.key === key ? result : { phase: 'unknown' as const };
  return {
    ...fresh,
    reload: useCallback(() => setAttempt(n => n + 1), []),
  };
}
