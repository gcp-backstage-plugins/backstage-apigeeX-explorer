/**
 * The card of an entity that names API proxies. It names them and says when the explorer cannot be read; what each
 * proxy runs where comes with LOT-015 (issue #24).
 */
import { useApi } from '@backstage/core-plugin-api';
import {
  Card,
  CardBody,
  CardHeader,
  Flex,
  Skeleton,
  Text,
} from '@backstage/ui';
import { useCallback } from 'react';
import { apigeeExplorerApiRef } from '../api';
import { LoadError } from './LoadError';
import { useLoad } from './useLoad';

export function ProxyCard(props: { proxyNames: string[] }) {
  const api = useApi(apigeeExplorerApiRef);
  const read = useCallback(() => api.getStatus(), [api]);
  const { loading, error, reload } = useLoad(read);
  return (
    <Card>
      <CardHeader>
        <Text as="h2" variant="title-x-small" weight="bold">
          Apigee API proxies
        </Text>
      </CardHeader>
      <CardBody>
        <Flex direction="column" gap="2">
          {loading ? <Skeleton width="100%" height={24} /> : null}
          {error ? <LoadError error={error} onRetry={reload} /> : null}
          <ul>
            {props.proxyNames.map(name => (
              <li key={name} style={{ overflowWrap: 'anywhere' }}>
                <Text>{name}</Text>
              </li>
            ))}
          </ul>
        </Flex>
      </CardBody>
    </Card>
  );
}
