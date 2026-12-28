/** The drift of one proxy on its card: a line per environment that asks for a look, and the IaC source. */
import { Flex, Link, Text } from '@backstage/ui';
import type { ProxyResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import {
  DriftBadge,
  DriftBanner,
  isDeviation,
  KIND_LABEL,
  REASON_TEXT,
} from './labels';

export function CardDrift(props: {
  drift: NonNullable<ProxyResponse['drift']>;
}) {
  const { drift } = props;
  const lines = drift.findings.filter(
    f => isDeviation(f.kind) || f.kind === 'unknown',
  );
  const sources = [
    ...new Set(
      drift.findings
        .filter(f => isDeviation(f.kind) && f.sourceUrl)
        .map(f => f.sourceUrl!)
        .filter(url => /^https?:\/\//i.test(url)),
    ),
  ];
  // What the lines above say already is not said twice.
  const explained = drift.reasons.filter(
    r => r !== 'deviations' && r !== 'unknown-items',
  );
  return (
    <Flex direction="column" gap="1">
      <DriftBanner deviations={drift.deviations} />
      {lines.map(f => (
        <DriftBadge
          key={`${f.resourceType}/${f.environment}/${f.name}`}
          kind={f.kind}
          text={`${f.environment ?? 'organisation'}: ${KIND_LABEL[f.kind]}`}
        />
      ))}
      {drift.allClear ? <Text>Matches the desired state.</Text> : null}
      {!drift.allClear && !lines.length && !explained.length ? (
        <Text>Not checked.</Text>
      ) : null}
      {explained.map(reason => (
        <Text key={reason}>{REASON_TEXT[reason]}</Text>
      ))}
      {sources.map(url => (
        <Link key={url} href={url} target="_blank" rel="noreferrer">
          IaC source
        </Link>
      ))}
    </Flex>
  );
}
