/**
 * The page of the plugin, the target of its navigation entry: the Spaces of an organisation and the one chosen. The
 * choice is in the address, so that it can be shared.
 */
import { useApi } from '@backstage/core-plugin-api';
import {
  Box,
  Button,
  Flex,
  Skeleton,
  Text,
  VisuallyHidden,
} from '@backstage/ui';
import type { SpacesResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ApigeeExplorerApi, apigeeExplorerApiRef } from '../api';
import { LoadError } from './LoadError';
import { OrganizationChoice, organizationsOf } from './OrganizationChoice';
import { SpaceView } from './SpaceView';
import { StatusNotice } from './StatusNotice';
import { useLoad } from './useLoad';

async function allSpaces(
  api: ApigeeExplorerApi,
  organization: string | undefined,
): Promise<SpacesResponse> {
  const first = await api.listSpaces({ organization, limit: 1000 });
  const spaces = [...first.spaces];
  while (spaces.length < first.page.total) {
    const next = await api.listSpaces({
      organization,
      limit: 1000,
      offset: spaces.length,
    });
    if (!next.spaces.length) break;
    spaces.push(...next.spaces);
  }
  return { ...first, spaces };
}

export function ExplorerPage() {
  const api = useApi(apigeeExplorerApiRef);
  const [params, setParams] = useSearchParams();
  const organization = params.get('organization') ?? undefined;
  const space = params.get('space') ?? undefined;
  const [organizations, setOrganizations] = useState<string[]>();
  const read = useCallback(
    () =>
      allSpaces(api, organization).catch(error => {
        setOrganizations(known => organizationsOf(error) ?? known);
        throw error;
      }),
    [api, organization],
  );
  const { loading, data, error, reload } = useLoad(read);
  return (
    <Box p="4">
      <Flex direction="column" gap="3">
        <Text as="h1" variant="title-medium" weight="bold">
          Apigee explorer
        </Text>
        {organizations ? (
          <OrganizationChoice
            organizations={organizations}
            current={organization}
            onChoose={name => setParams({ organization: name })}
          />
        ) : null}
        {loading ? (
          <div role="status">
            <VisuallyHidden>Loading the Spaces</VisuallyHidden>
            <Skeleton width="100%" height={48} />
          </div>
        ) : null}
        {error && !(organizationsOf(error) && !organization) ? (
          <LoadError error={error} onRetry={reload} />
        ) : null}
        {data && data.status !== 'ok' ? (
          <StatusNotice
            status={data.status}
            withData={data.spaces.length > 0}
          />
        ) : null}
        {data?.spaces.length ? (
          <nav aria-label="Spaces">
            <Flex gap="2" style={{ flexWrap: 'wrap' }}>
              {data.spaces.map(s => (
                <Button
                  key={s.id}
                  size="small"
                  variant={s.id === space ? 'primary' : 'secondary'}
                  aria-current={s.id === space ? 'true' : undefined}
                  onPress={() =>
                    setParams({
                      ...(organization ? { organization } : {}),
                      space: s.id,
                    })
                  }
                >
                  {s.title ?? s.id} · {s.proxyCount}{' '}
                  {s.proxyCount === 1 ? 'proxy' : 'proxies'}
                </Button>
              ))}
            </Flex>
          </nav>
        ) : null}
      </Flex>
      {space ? (
        <Box mt="3" mx="-4">
          <SpaceView
            key={`${organization}/${space}`}
            spaceId={space}
            organization={organization}
          />
        </Box>
      ) : null}
    </Box>
  );
}
