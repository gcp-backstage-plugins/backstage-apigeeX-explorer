/** One Space: the Space tab of a `System`, and the Space chosen on the page of the plugin. */
import { useApi } from '@backstage/core-plugin-api';
import { Box, Flex, Skeleton, VisuallyHidden } from '@backstage/ui';
import { useCallback, useEffect, useState } from 'react';
import type { RefreshRun } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { apigeeExplorerApiRef } from '../api';
import { LoadError } from './LoadError';
import { loadSpace } from './loadSpace';
import { OrganizationChoice, organizationsOf } from './OrganizationChoice';
import { RefreshAction, type Reread } from './Refresh/RefreshAction';
import { SpaceMatrix } from './SpaceMatrix';
import { StatusNotice } from './StatusNotice';
import { useLoad } from './useLoad';

export function SpaceView(props: {
  spaceId: string;
  organization?: string;
  /** Told the data the Space was read on. */
  onRevision?: (revision: string | undefined) => void;
}) {
  const { spaceId, onRevision } = props;
  const api = useApi(apigeeExplorerApiRef);
  const [chosen, setChosen] = useState<string>();
  const [organizations, setOrganizations] = useState<string[]>();
  const organization = props.organization ?? chosen;
  const read = useCallback(
    () =>
      loadSpace(api, spaceId, organization).catch(error => {
        setOrganizations(known => organizationsOf(error) ?? known);
        throw error;
      }),
    [api, spaceId, organization],
  );
  const { loading, data, error, reload, refresh } = useLoad(read);
  // Whether this user may ask for a refresh; without an answer, it is not offered.
  const readStatus = useCallback(() => api.getStatus(), [api]);
  const offered = useLoad(readStatus).data?.refresh;
  // Read the page again and say whether it holds what the run read: another instance may answer with older data.
  const reread = useCallback(
    async (run: RefreshRun): Promise<Reread> => {
      const page = await refresh();
      if (!page) return false;
      let readAt: string | undefined;
      if (run.scope === 'inventory') {
        readAt = page.answer.freshness?.collectedAt;
      } else if (run.scope === 'spaces') {
        readAt = page.answer.sources.spaces.fetchedAt;
      } else if (run.scope === 'desired-state') {
        readAt = await api
          .getSpaceDrift(spaceId, {
            organization: page.answer.organization,
            limit: 1,
          })
          .then(
            d => d.desired?.fetchedAt,
            () => undefined,
          );
      }
      return readAt &&
        run.startedAt &&
        Date.parse(readAt) >= Date.parse(run.startedAt)
        ? 'shown'
        : 'older';
    },
    [api, spaceId, refresh],
  );
  const answer = data?.answer;
  const revision = answer?.revision;
  useEffect(() => onRevision?.(revision), [onRevision, revision]);
  const shown = Boolean(answer?.matrix && answer.space);
  return (
    <Box p="4">
      <Flex direction="column" gap="3">
        {organizations && !props.organization ? (
          <OrganizationChoice
            organizations={organizations}
            current={chosen}
            onChoose={setChosen}
          />
        ) : null}
        {offered?.scopes.length ? (
          <RefreshAction scopes={offered.scopes} onDone={reread} />
        ) : null}
        {loading ? (
          <div role="status">
            <VisuallyHidden>Loading the Space</VisuallyHidden>
            <Skeleton width="100%" height={120} />
          </div>
        ) : null}
        {error && !(organizationsOf(error) && !organization) ? (
          <LoadError
            error={error}
            notFound={`No Space "${spaceId}": check the annotation apigee.googleapis.com/space of the entity and spaces.json.`}
            onRetry={reload}
          />
        ) : null}
        {answer && answer.status !== 'ok' ? (
          <StatusNotice status={answer.status} withData={shown} />
        ) : null}
        {shown ? <SpaceMatrix loaded={data!} /> : null}
      </Flex>
    </Box>
  );
}
