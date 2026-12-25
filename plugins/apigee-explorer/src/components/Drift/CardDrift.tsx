/** The drift of one proxy on its card: a line per environment that asks for a look, and the IaC source. */
import { Flex, Link } from '@backstage/ui';
import type { ProxyResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { DriftBadge, DriftBanner, isDeviation, KIND_LABEL } from './labels';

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
      {sources.map(url => (
        <Link key={url} href={url} target="_blank" rel="noreferrer">
          IaC source
        </Link>
      ))}
    </Flex>
  );
}
