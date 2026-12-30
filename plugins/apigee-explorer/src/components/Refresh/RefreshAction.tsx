/**
 * "Refresh now" (#31): asks the backend to read a source again and follows the run to its end. It says only what the
 * backend said: after a lost answer, that it is not known. Nothing is read while the tab is hidden.
 */
import { useApi } from '@backstage/core-plugin-api';
import { Button, Flex, Select, Text } from '@backstage/ui';
import type {
  RefreshRun,
  RefreshScope,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApigeeApiError, apigeeExplorerApiRef } from '../../api';

/** The order they are offered in. */
const ORDER: RefreshScope[] = ['inventory', 'spaces', 'desired-state', 'usage'];

/**
 * Changed by the tests only. `rereadMs`: each instance reads its own copy of the files within 15 seconds of the run
 * (HOW_TO_INTEGRATE.md, "Refresh now"), so data older than the run is read once more after that.
 */
export const refreshTiming = { pollMs: 3000, rereadMs: 15_000 };

/** Whether the page read again holds data at least as recent as the run; `false`: it could not be read. */
export type Reread = 'shown' | 'older' | false;
/** Reads of a run that may fail in a row before it is left as not known. */
const MISSES = 5;

const SCOPES: Record<RefreshScope, { option: string; said: string }> = {
  inventory: { option: 'Apigee inventory', said: 'the Apigee inventory' },
  spaces: { option: 'spaces.json', said: 'spaces.json' },
  'desired-state': { option: 'Desired state', said: 'the desired state' },
  usage: { option: 'Traffic', said: 'the traffic' },
};

interface Followed {
  id: string;
  scope: RefreshScope;
  joined: boolean;
  run?: RefreshRun;
  missed: number;
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'said'; text: string }
  | { kind: 'limited'; seconds?: number; left?: number }
  | ({ kind: 'following' } & Followed)
  | ({ kind: 'unknown'; why: string } & Followed)
  | ({ kind: 'ended'; reloaded?: Reread } & Followed);

/** Why a run failed, in words: never the backend's own code. */
const FAILURES: Record<string, string> = {
  abandoned: 'The reading was given up: it took too long',
  ApigeeAuthError: 'The reading failed: Apigee refused the access',
  stale: 'The reading failed: the file could not be read',
  unavailable: 'The reading failed: the file could not be read',
  'invalid-update': 'The reading failed: the new file is not valid',
  'too-large': 'The reading failed: the new file is too large',
};
const failure = (errorClass = '') =>
  Object.prototype.hasOwnProperty.call(FAILURES, errorClass)
    ? FAILURES[errorClass]
    : 'The reading failed: the backend log says why';

/** "09:05:13 UTC", never earlier than the time given. */
const secondOf = (iso: string) =>
  `${new Date(Math.ceil(Date.parse(iso) / 1000) * 1000)
    .toISOString()
    .slice(11, 19)} UTC`;

function refusal(error: unknown): Phase {
  const status = error instanceof ApigeeApiError ? error.status : undefined;
  const said = (text: string): Phase => ({ kind: 'said', text });
  if (status === 429) {
    const seconds = (error as ApigeeApiError).details?.retryAfterSeconds as
      | number
      | undefined;
    return { kind: 'limited', seconds, left: seconds };
  }
  if (status === 401) {
    return said('Your session has expired: sign in again, then retry.');
  }
  if (status === 403) {
    return said(
      'Not done: you do not have the permission apigee-explorer.refresh, or this source may not be refreshed.',
    );
  }
  if (status === 404) return said('Refresh is not available on this backend.');
  if (status !== undefined && status < 500) {
    return said(`Not done: ${(error as Error).message}`);
  }
  return said(
    'Not known whether the request was received. Asking again is safe: it joins a reading that is waiting.',
  );
}

function sentence(phase: Phase): string {
  switch (phase.kind) {
    case 'idle':
      return '';
    case 'sending':
      return 'Asking the backend.';
    case 'said':
      return phase.text;
    case 'limited':
      return phase.seconds === undefined
        ? 'Not possible yet: try again later.'
        : `Not possible yet: try again in ${phase.seconds} s.`;
    case 'unknown':
      return `Not known how the reading ended: ${phase.why}.`;
    case 'ended': {
      const what = SCOPES[phase.scope].said;
      if (phase.run?.state === 'failed') {
        return `${failure(
          phase.run.errorClass,
        )}. What could not be read stays as the previous data, with its time.`;
      }
      if (phase.reloaded === false) {
        return 'Done, but the page could not read the new data: reload it.';
      }
      if (phase.reloaded === 'shown') {
        return `Done: ${what} was read again, and the page shows it.`;
      }
      return phase.reloaded === 'older'
        ? `Done: ${what} was read again; it may take a few seconds to show here.`
        : `Done: ${what} was read again. Reading the page.`;
    }
    default: {
      const { run } = phase;
      let now = 'Asked: the reading starts shortly.';
      if (run?.state === 'running') {
        now = `Reading ${SCOPES[phase.scope].said}.`;
      } else if (run?.afterCurrent) {
        now = 'A reading is under way: the next one starts after it.';
      } else if (run?.startsAt) {
        now = `Waiting for the minimum interval: not before ${secondOf(
          run.startsAt,
        )}.`;
      }
      const joined = phase.joined
        ? 'A reading was already asked for: this one joins it. '
        : '';
      if (!phase.missed) return `${joined}${now}`;
      const last = run
        ? `last known: ${run.state === 'running' ? 'reading' : 'waiting'}`
        : 'asked';
      return `The backend did not answer; ${last}. Trying again.`;
    }
  }
}

const visible = () => document.visibilityState !== 'hidden';

export function RefreshAction(props: {
  scopes: RefreshScope[];
  /** Reads the page again, in place, and says whether it shows what this run read. */
  onDone: (run: RefreshRun) => Promise<Reread>;
}) {
  const api = useApi(apigeeExplorerApiRef);
  const scopes = ORDER.filter(s => props.scopes.includes(s));
  const [scope, setScope] = useState<RefreshScope>(scopes[0]);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const mounted = useRef(true);
  const action = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const followed = phase.kind === 'following' ? phase.id : undefined;
  // One read of the run after the other, none while the tab is hidden.
  useEffect(() => {
    if (!followed) return undefined;
    let over = false;
    let reading = false;
    let timer: ReturnType<typeof setTimeout>;
    const later = (ms: number) => {
      clearTimeout(timer);
      // A timer that fires in a hidden tab reads nothing: `poll` looks.
      if (!over) timer = setTimeout(poll, ms);
    };
    async function poll() {
      if (reading || !visible()) return;
      reading = true;
      try {
        const run = await api.getRefreshRun(followed!);
        const final = run.state === 'succeeded' || run.state === 'failed';
        if (!over) {
          setPhase(p =>
            p.kind === 'following'
              ? { ...p, run, missed: 0, kind: final ? 'ended' : 'following' }
              : p,
          );
        }
      } catch (error) {
        const status =
          error instanceof ApigeeApiError ? error.status : undefined;
        if (!over) {
          setPhase(p => {
            if (p.kind !== 'following') return p;
            const unknown = (why: string): Phase => ({
              ...p,
              kind: 'unknown',
              why,
            });
            if (status === 404) return unknown('it is no longer kept');
            if (status === 401) return unknown('your session has expired');
            if (status === 403) return unknown('you may no longer read it');
            return p.missed + 1 >= MISSES
              ? unknown('the backend did not answer')
              : { ...p, missed: p.missed + 1 };
          });
        }
      } finally {
        reading = false;
        later(refreshTiming.pollMs);
      }
    }
    const changed = () => (visible() ? later(0) : clearTimeout(timer));
    document.addEventListener('visibilitychange', changed);
    later(0);
    return () => {
      over = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', changed);
    };
  }, [api, followed]);

  // At the end the page is read again, and once more later if what it got is older than the run.
  const ended = phase.kind === 'ended' ? phase.id : undefined;
  const endedRun = phase.kind === 'ended' ? phase.run : undefined;
  const { onDone } = props;
  const reload = useRef(onDone);
  reload.current = onDone;
  const done = useRef(endedRun);
  done.current = endedRun;
  useEffect(() => {
    if (!ended) return undefined;
    let timer: ReturnType<typeof setTimeout>;
    let over = false;
    const read = async (again: boolean) => {
      const reloaded = await reload.current(done.current!);
      if (over || !mounted.current) return;
      setPhase(p =>
        p.kind === 'ended' && p.id === ended ? { ...p, reloaded } : p,
      );
      if (again && reloaded === 'older') {
        timer = setTimeout(read, refreshTiming.rereadMs, false);
      }
    };
    read(true);
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [ended]);

  const left = phase.kind === 'limited' ? phase.left : undefined;
  useEffect(() => {
    if (left === undefined) return undefined;
    const timer = setTimeout(
      () =>
        setPhase(p =>
          p.kind === 'limited' && left > 1
            ? { ...p, left: left - 1 }
            : { kind: 'idle' },
        ),
      1000,
    );
    return () => clearTimeout(timer);
  }, [left]);

  const busy =
    phase.kind === 'sending' ||
    phase.kind === 'following' ||
    left !== undefined;
  const ask = useCallback(async () => {
    if (busy) return;
    setPhase({ kind: 'sending' });
    try {
      const { runId, coalesced } = await api.requestRefresh(scope);
      if (mounted.current) {
        setPhase({
          kind: 'following',
          id: runId,
          scope,
          joined: coalesced,
          missed: 0,
        });
      }
    } catch (error) {
      if (mounted.current) setPhase(refusal(error));
    }
  }, [api, scope, busy]);

  return (
    <section aria-label="Refresh">
      <Flex direction="column" gap="2">
        <Text as="p" color="secondary">
          Asks the backend to read a source again now:{' '}
          {scopes.map(s => SCOPES[s].said).join(', ')}. Nothing is written to
          Apigee.
        </Text>
        <Flex gap="2" align="end" style={{ flexWrap: 'wrap' }}>
          <Select
            style={{ flex: '0 1 14rem', minWidth: 0 }}
            label="What to read again"
            value={scope}
            onChange={key => setScope(key as RefreshScope)}
            options={scopes.map(s => ({
              id: s,
              label: SCOPES[s].option,
            }))}
          />
          {/* Kept focusable while it cannot act: a disabled button would lose the focus. */}
          <Button
            ref={action}
            variant="secondary"
            aria-disabled={busy}
            onPress={ask}
          >
            {left === undefined ? 'Refresh now' : `Refresh now (in ${left} s)`}
          </Button>
          {phase.kind === 'unknown' ? (
            <Button
              variant="secondary"
              onPress={() => {
                // This button goes: the focus stays on the action beside it.
                action.current?.focus();
                setPhase({ ...phase, kind: 'following', missed: 0 });
              }}
            >
              Check again
            </Button>
          ) : null}
        </Flex>
        <div role="status" aria-label="Refresh">
          <Text>{sentence(phase)}</Text>
        </div>
      </Flex>
    </section>
  );
}
