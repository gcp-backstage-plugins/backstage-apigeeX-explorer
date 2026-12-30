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
  /** `data` was read for the data of the Space as it was before: it is being read again, or could not be. */
  former?: boolean;
};

export function useSpaceUsage(
  spaceId: string,
  organization?: string,
  /** The revision of the data of the Space: when it changes, the traffic is read again. */
  revision?: string,
) {
  const api = useApi(apigeeExplorerApiRef);
  const [attempt, setAttempt] = useState(0);
  const subject = `${spaceId}\n${organization}\n${attempt}`;
  const key = `${subject}\n${revision}`;
  const [result, setResult] = useState<
    SpaceUsage & { key?: string; subject?: string }
  >({ phase: 'unknown' });
  useEffect(() => {
    let current = true;
    const set = (next: SpaceUsage) => {
      if (!current) return;
      setResult(last => {
        // What was shown of the same Space stays until the whole of the new reading is there.
        const shown = last.subject === subject ? last.data : undefined;
        const whole = next.phase === 'done' || next.phase === 'off';
        return shown && !whole && (last.former || last.key !== key)
          ? {
              ...last,
              key,
              phase: next.phase === 'error' ? 'error' : 'done',
              error: next.error,
              former: true,
            }
          : { ...next, key, subject };
      });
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
  }, [api, spaceId, organization, subject, key]);
  let fresh: SpaceUsage = { phase: 'unknown' };
  if (result.key === key) fresh = result;
  else if (result.subject === subject && result.data) {
    fresh = { phase: 'done', data: result.data, former: true };
  }
  return {
    ...fresh,
    reload: useCallback(() => setAttempt(n => n + 1), []),
  };
}
