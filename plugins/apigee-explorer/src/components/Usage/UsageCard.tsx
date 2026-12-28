/** On the card of an entity: what the traffic says of one proxy, environment by environment. */
import { Text } from '@backstage/ui';
import type { UsageResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { say, summary } from './usageModel';

export function UsageCard(props: { name: string; answer: UsageResponse }) {
  const proxy = props.answer.proxies.find(p => p.name === props.name);
  if (!proxy) return null;
  return (
    <>
      {summary(proxy) ? <Text as="p">{summary(proxy)}</Text> : null}
      <ul aria-label={`Traffic of ${props.name}`}>
        {proxy.environments.map(verdict => (
          <li key={verdict.environment}>
            <Text>
              {verdict.environment}: {say(verdict, props.answer.rules)}
            </Text>
          </li>
        ))}
      </ul>
    </>
  );
}
