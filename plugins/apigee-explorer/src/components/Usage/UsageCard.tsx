/** On the card of an entity: what the traffic says of one proxy, environment by environment. */
import { Button, Text } from '@backstage/ui';
import type { UsageResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { say, summary } from './usageModel';
import { NOTHING } from './words';

export function UsageCard(props: {
  name: string;
  /** Absent when it could not be read. */
  answer?: UsageResponse;
  onRetry: () => void;
}) {
  const { name, answer, onRetry } = props;
  if (!answer) {
    return (
      <div>
        <Text as="p">The traffic of this proxy could not be read.</Text>
        <Button size="small" variant="secondary" onPress={onRetry}>
          Retry the traffic of {name}
        </Button>
      </div>
    );
  }
  if (answer.status !== 'ok') {
    return NOTHING[answer.status] ? (
      <Text as="p">{NOTHING[answer.status]}</Text>
    ) : null;
  }
  const proxy = answer.proxies.find(p => p.name === name);
  if (!proxy) return null;
  return (
    <>
      {summary(proxy) ? <Text as="p">{summary(proxy)}</Text> : null}
      {proxy.environments.some(e => e.reason === 'exceptions-not-read')
        ? answer.silencedBy.map(x => (
            <Text as="p" key={x.reason} style={{ overflowWrap: 'anywhere' }}>
              {x.reason}
            </Text>
          ))
        : null}
      <ul aria-label={`Traffic of ${name}`}>
        {proxy.environments.map(verdict => (
          <li key={verdict.environment}>
            <Text>
              {verdict.environment}: {say(verdict, answer.rules)}
            </Text>
          </li>
        ))}
      </ul>
    </>
  );
}
