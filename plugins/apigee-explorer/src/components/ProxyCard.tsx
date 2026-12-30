/** The card of an entity that names API proxies: where each is deployed, its links, and what differs. */
import { useApi } from '@backstage/core-plugin-api';
import {
  Card,
  CardBody,
  CardHeader,
  Flex,
  Skeleton,
  Text,
} from '@backstage/ui';
import type { ProxyResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { useCallback } from 'react';
import { ApigeeApiError, apigeeExplorerApiRef } from '../api';
import { ActionLinks, Owner, useLinkTemplates } from './ActionLinks';
import { DemoNotice } from './DemoNotice';
import { CardDrift } from './Drift/CardDrift';
import { LoadError } from './LoadError';
import { UsageCard } from './Usage/UsageCard';
import { useLoad } from './useLoad';

const noDrift = (status: string) =>
  status === 'ok'
    ? 'No desired state is configured: not checked.'
    : 'Not checked: the inventory is not available.';

/** Where the proxy is deployed, environment by environment, with the links about it. */
function Deployments(props: {
  organization?: string;
  proxy: NonNullable<ProxyResponse['proxy']>;
}) {
  const templates = useLinkTemplates();
  const { organization } = props;
  const { name, row, spaceOwner } = props.proxy;
  const linked = row.kind === 'proxy';
  return (
    <Flex direction="column" gap="1">
      {spaceOwner ? <Owner owner={spaceOwner} /> : null}
      {linked ? (
        <ActionLinks
          templates={templates.proxy}
          values={{ organization, proxy: name }}
          about={name}
        />
      ) : null}
      {row.cells.map(cell => (
        <Flex key={cell.environment} gap="3" style={{ flexWrap: 'wrap' }}>
          <Text>
            {cell.environment}: {deployedText(cell)}
          </Text>
          {linked && cell.status === 'deployed'
            ? cell.revisions.map(r => (
                <ActionLinks
                  key={r.revision}
                  templates={templates.deployment}
                  values={{
                    organization,
                    proxy: name,
                    environment: cell.environment,
                    revision: r.revision,
                  }}
                  about={`${name} in ${cell.environment}${
                    cell.revisions.length > 1 ? `, revision ${r.revision}` : ''
                  }`}
                />
              ))
            : null}
        </Flex>
      ))}
    </Flex>
  );
}

function deployedText(
  cell: NonNullable<ProxyResponse['proxy']>['row']['cells'][number],
) {
  if (cell.status === 'absent') return 'not deployed';
  if (cell.status === 'deployed') {
    return cell.revisions.map(r => `revision ${r.revision}`).join(', ');
  }
  return cell.reason === 'environment-not-collected'
    ? 'not read'
    : 'unknown, the inventory is partial';
}

export function ProxyCard(props: {
  proxyNames: string[];
  organization?: string;
}) {
  const api = useApi(apigeeExplorerApiRef);
  const { proxyNames, organization } = props;
  const names = proxyNames.join('\n');
  const read = useCallback(async () => {
    const status = await api.getStatus();
    const reading = status.usage?.enabled ?? false;
    return Promise.all(
      names.split('\n').map(async name => {
        // Beside the rest: a traffic that cannot be read hides nothing else.
        const usage = reading
          ? await api
              .getProxyUsage(name, { organization })
              // Said on the card, never taken for "off".
              .catch(() => 'failed' as const)
          : undefined;
        return api.getProxy(name, { organization }).then(
          answer => ({
            name,
            organization: answer.organization,
            proxy: answer.proxy,
            usage,
            drift: answer.drift,
            // Why there is no comparison to show: never silent, which would read as "matches".
            why: answer.drift ? undefined : noDrift(answer.status),
          }),
          error => ({
            name,
            organization: undefined,
            proxy: undefined,
            usage,
            drift: undefined,
            why:
              error instanceof ApigeeApiError && error.status === 404
                ? 'Not in the inventory of Apigee: not checked against the desired state.'
                : 'Whether it differs from the desired state could not be read.',
          }),
        );
      }),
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
          <DemoNotice />
          {loading ? <Skeleton width="100%" height={24} /> : null}
          {error ? <LoadError error={error} onRetry={reload} /> : null}
          {data?.some(
            p =>
              p.usage !== 'failed' &&
              p.usage?.proxies.some(
                x => x.name === p.name && x.unusedIn.length,
              ),
          ) ? (
            <Text as="p">
              Check before you decide anything about a proxy said unused.
            </Text>
          ) : null}
          <ul>
            {proxyNames.map(name => {
              const proxy = data?.find(p => p.name === name);
              return (
                <li key={name} style={{ overflowWrap: 'anywhere' }}>
                  <Text>{name}</Text>
                  {proxy?.proxy ? (
                    <Deployments
                      organization={proxy.organization}
                      proxy={proxy.proxy}
                    />
                  ) : null}
                  {proxy?.drift ? <CardDrift drift={proxy.drift} /> : null}
                  {proxy?.usage ? (
                    <UsageCard
                      name={name}
                      answer={
                        proxy.usage === 'failed' ? undefined : proxy.usage
                      }
                      onRetry={reload}
                    />
                  ) : null}
                  {proxy?.why ? (
                    <div>
                      <Text>{proxy.why}</Text>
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
