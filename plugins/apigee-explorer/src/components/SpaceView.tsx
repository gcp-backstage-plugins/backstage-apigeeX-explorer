/** One Space: the Space tab of a `System`, and the Space chosen on the page of the plugin. */
import { useApi } from '@backstage/core-plugin-api';
import { Box, Flex, Skeleton, Text, VisuallyHidden } from '@backstage/ui';
import { useCallback, useState } from 'react';
import { apigeeExplorerApiRef } from '../api';
import { LoadError } from './LoadError';
import { OrganizationChoice, organizationsOf } from './OrganizationChoice';
import { StatusNotice } from './StatusNotice';
import { useLoad } from './useLoad';

export function SpaceView(props: { spaceId: string; organization?: string }) {
  const { spaceId } = props;
  const api = useApi(apigeeExplorerApiRef);
  const [chosen, setChosen] = useState<string>();
  const [organizations, setOrganizations] = useState<string[]>();
  const organization = props.organization ?? chosen;
  const read = useCallback(
    () =>
      api.getSpaceMatrix(spaceId, { organization }).catch(error => {
        setOrganizations(known => organizationsOf(error) ?? known);
        throw error;
      }),
    [api, spaceId, organization],
  );
  const { loading, data, error, reload } = useLoad(read);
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
        {data && data.status !== 'ok' ? (
          <StatusNotice status={data.status} />
        ) : null}
        {data?.status === 'ok' && data.space ? (
          <Text as="h2" variant="title-small" weight="bold">
            {data.space.title ?? data.space.id}
          </Text>
        ) : null}
      </Flex>
    </Box>
  );
}
