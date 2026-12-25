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
import { ApigeeApiError, apigeeExplorerApiRef } from '../api';
import { CardDrift } from './Drift/CardDrift';
import { LoadError } from './LoadError';
import { useLoad } from './useLoad';

export function ProxyCard(props: {
  proxyNames: string[];
  organization?: string;
}) {
  const api = useApi(apigeeExplorerApiRef);
  const { proxyNames, organization } = props;
  const names = proxyNames.join('\n');
  const read = useCallback(async () => {
    await api.getStatus();
    return Promise.all(
      names.split('\n').map(name =>
        api.getProxy(name, { organization }).then(
          answer => ({ name, drift: answer.drift, unread: false }),
          // A proxy the inventory does not hold has nothing to compare; any other failure is said.
          error => ({
            name,
            drift: undefined,
            unread: !(error instanceof ApigeeApiError && error.status === 404),
          }),
        ),
      ),
    );
  }, [api, names, organization]);
  const { loading, data, error, reload } = useLoad(read);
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
            {proxyNames.map(name => {
              const proxy = data?.find(p => p.name === name);
              return (
                <li key={name} style={{ overflowWrap: 'anywhere' }}>
                  <Text>{name}</Text>
                  {proxy?.drift ? <CardDrift drift={proxy.drift} /> : null}
                  {proxy?.unread ? (
                    <div>
                      <Text>
                        Whether it differs from the desired state could not be
                        read.
                      </Text>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Flex>
      </CardBody>
    </Card>
  );
}
