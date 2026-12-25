/** The differences of a Space, deviations first and open: nothing of them is behind an action. */
import { Button, Checkbox, Flex, Link, Text } from '@backstage/ui';
import type { SpaceDriftResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { useState } from 'react';
import { minute } from '../format';
import {
  causeOf,
  DriftBadge,
  DriftBanner,
  Finding,
  isDeviation,
  KIND_LABEL,
  REASON_TEXT,
  TYPE_LABEL,
  WARNING_TEXT,
} from './labels';

const PAGE = 50;

const value = (v: unknown) => (v === undefined ? 'nothing' : JSON.stringify(v));

const where = (f: Finding) =>
  f.environment === null ? 'the organisation' : f.environment;

function Item({ finding }: { finding: Finding }) {
  const name = `${KIND_LABEL[finding.kind]}: ${
    TYPE_LABEL[finding.resourceType]
  } ${finding.name} in ${where(finding)}`;
  return (
    <li
      aria-label={name}
      style={{
        borderBottom: '1px solid var(--bui-border-2)',
        padding: '8px 0',
        overflowWrap: 'anywhere',
      }}
    >
      <Flex gap="2" align="center" style={{ flexWrap: 'wrap' }}>
        <DriftBadge kind={finding.kind} />
        <Text weight="bold">{finding.name}</Text>
        <Text color="secondary">
          {TYPE_LABEL[finding.resourceType]} · {where(finding)}
        </Text>
        {finding.sourceUrl && /^https?:\/\//i.test(finding.sourceUrl) ? (
          <Link href={finding.sourceUrl} target="_blank" rel="noreferrer">
            IaC source
          </Link>
        ) : null}
      </Flex>
      {finding.attributes.map(a => (
        <div key={a.attribute}>
          <Text>
            {a.attribute}: declared {value(a.expected)}, observed{' '}
            {value(a.actual)}
            {a.hint ? ` (${a.hint})` : ''}
          </Text>
        </div>
      ))}
      {finding.reason ? (
        <div>
          <Text>
            {finding.kind === 'excluded' ? 'Excluded: ' : ''}
            {causeOf(finding.reason)}
          </Text>
        </div>
      ) : null}
      {finding.unobserved?.length ? (
        <div>
          <Text>Declared, not reported: {finding.unobserved.join(', ')}</Text>
        </div>
      ) : null}
      {finding.hint ? (
        <div>
          <Text>{finding.hint}</Text>
        </div>
      ) : null}
      {finding.notCompared?.length ? (
        <div>
          <Text color="secondary">Operation groups are not compared.</Text>
        </div>
      ) : null}
      {isDeviation(finding.kind) && finding.notDeclared.length ? (
        <div>
          <Text color="secondary">
            Not declared, so not compared: {finding.notDeclared.join(', ')}
          </Text>
        </div>
      ) : null}
    </li>
  );
}

/** The desired state is not one to compare with: there is no count to give. */
const notCompared = (answer: SpaceDriftResponse) =>
  answer.deviations.some(d => d.startsWith('desired-state-'));

/** What is said of the comparison as a whole. "Matches" only when the API says all is clear. */
function summaryOf(answer: SpaceDriftResponse): string[] {
  const { counts, sharedCounts, desired, evaluation } = answer;
  if (answer.status === 'unavailable') {
    return ['The differences are not available: nothing can be concluded.'];
  }
  if (!counts || !sharedCounts) {
    return ['Nothing was compared yet: no difference can be concluded.'];
  }
  const lines = [
    notCompared(answer)
      ? 'Nothing is compared: no deviation can be counted.'
      : `Deviations: ${counts.deviations} in this Space, ${sharedCounts.deviations} in what it shares.`,
  ];
  if (notCompared(answer)) {
    // Said above.
  } else if (answer.allClear) {
    lines.push('Everything compared matches what is declared.');
  } else if (!counts.deviations && !sharedCounts.deviations) {
    lines.push('No deviation found, but the comparison is not complete.');
  }
  if (desired?.generatedAt) {
    lines.push(`Desired state of ${minute(desired.generatedAt)}.`);
  }
  if (desired?.status === 'loaded' && desired.lastRead !== 'ok') {
    lines.push(
      'The desired state could not be read again: an earlier one is compared.',
    );
  }
  if (evaluation?.failedAt) {
    lines.push(
      `The last evaluation failed (${minute(
        evaluation.failedAt,
      )}): the differences shown are older.`,
    );
  }
  if (answer.notCheckedEnvironments.length) {
    lines.push(`Not compared: ${answer.notCheckedEnvironments.join(', ')}.`);
  }
  return lines;
}

export function DriftPanel({ answer }: { answer: SpaceDriftResponse }) {
  const [onlyDeviations, setOnlyDeviations] = useState(false);
  const [first, setFirst] = useState(0);
  const environments = [
    ...new Set(answer.findings.map(f => f.environment)),
  ].map(environment => ({
    environment,
    deviations: answer.findings.filter(
      f => f.environment === environment && isDeviation(f.kind),
    ).length,
  }));
  // In sync is what the matrix shows: the list holds what asks for a look.
  const listed = answer.findings.filter(f =>
    onlyDeviations ? isDeviation(f.kind) : f.kind !== 'in-sync',
  );
  const shown = listed.slice(first, first + PAGE);
  return (
    <section aria-label="Drift">
      <Flex direction="column" gap="2">
        <Text as="h3" variant="title-x-small" weight="bold">
          Differences with the desired state
        </Text>
        <DriftBanner deviations={answer.deviations} />
        {summaryOf(answer).map(line => (
          <Text as="p" key={line}>
            {line}
          </Text>
        ))}
        {answer.reasons.length ? (
          <div>
            <Text weight="bold">Why this is not all clear</Text>
            <ul>
              {answer.reasons.map(reason => (
                <li key={reason}>
                  <Text>{REASON_TEXT[reason]}</Text>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {answer.warnings.map(warning => (
          <Text as="p" key={warning}>
            {WARNING_TEXT[warning]}
          </Text>
        ))}
        {environments.length && !notCompared(answer) ? (
          <Flex gap="3" style={{ flexWrap: 'wrap' }}>
            <Text weight="bold">Deviations by environment</Text>
            {environments.map(e => (
              <Text key={e.environment ?? ''}>
                {e.environment ?? 'organisation'}: {e.deviations}
              </Text>
            ))}
          </Flex>
        ) : null}
        <Checkbox
          isSelected={onlyDeviations}
          onChange={selected => {
            setOnlyDeviations(selected);
            setFirst(0);
          }}
        >
          Only deviations
        </Checkbox>
        {shown.length ? (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {shown.map(f => (
              <Item
                key={`${f.kind}/${f.resourceType}/${f.scope}/${f.environment}/${f.name}`}
                finding={f}
              />
            ))}
          </ul>
        ) : null}
        {listed.length > PAGE ? (
          <Flex gap="2" align="center" style={{ flexWrap: 'wrap' }}>
            <Button
              size="small"
              variant="secondary"
              isDisabled={first === 0}
              onPress={() => setFirst(first - PAGE)}
            >
              Previous differences
            </Button>
            <Button
              size="small"
              variant="secondary"
              isDisabled={first + PAGE >= listed.length}
              onPress={() => setFirst(first + PAGE)}
            >
              Next differences
            </Button>
            <Text>{`${first + 1}–${first + shown.length} of ${
              listed.length
            }`}</Text>
          </Flex>
        ) : null}
      </Flex>
    </section>
  );
}
