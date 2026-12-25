/** The differences of a Space, deviations first and open: nothing of them is behind an action. */
import { Checkbox, Flex, Text } from '@backstage/ui';
import type { SpaceDriftResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { useState } from 'react';
import { minute } from '../format';
import { entriesOf } from './DriftItem';
import { DriftEntries, PAGE, Pager } from './DriftList';
import {
  DriftBanner,
  isDeviation,
  notCompared,
  REASON_TEXT,
  WARNING_TEXT,
} from './labels';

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
      ? 'Not checked: no deviation can be counted.'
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
    lines.push(`Not checked: ${answer.notCheckedEnvironments.join(', ')}.`);
  }
  return lines;
}

/**
 * The deviations of each environment. One that was not checked never shows a count of zero: not read, old, or with an
 * item that could not be compared.
 */
function countsByEnvironment(answer: SpaceDriftResponse): string[] {
  const unread = new Set([
    ...answer.notCheckedEnvironments,
    ...(answer.freshness?.notCheckedEnvironments ?? []),
    ...(answer.freshness?.staleEnvironments.map(e => e.environment) ?? []),
    ...(answer.freshness?.failedEnvironments.map(e => e.environment) ?? []),
  ]);
  const incomplete = answer.deviations.includes('inventory-incomplete');
  const environments = new Set([
    ...answer.findings.map(f => f.environment),
    ...unread,
  ]);
  return [...environments].map(environment => {
    const here = answer.findings.filter(f => f.environment === environment);
    const n = here.filter(f => isDeviation(f.kind)).length;
    const name = environment ?? 'organisation';
    if (environment !== null && unread.has(environment)) {
      return `${name}: ${n ? `${n}, not all checked` : 'not checked'}`;
    }
    if (here.some(f => f.kind === 'unknown')) {
      const compared = here.some(f => f.kind !== 'unknown');
      if (n) return `${name}: ${n}, others not checked`;
      return `${name}: ${compared ? 'not all checked' : 'not checked'}`;
    }
    if (!n && incomplete) return `${name}: not all checked`;
    return `${name}: ${n}`;
  });
}

export function DriftPanel({ answer }: { answer: SpaceDriftResponse }) {
  const [onlyDeviations, setOnlyDeviations] = useState(false);
  const [first, setFirst] = useState(0);
  const environments = countsByEnvironment(answer);
  // In sync is what the matrix shows: the list holds what asks for a look.
  const listed = entriesOf(
    answer.findings.filter(f =>
      onlyDeviations ? isDeviation(f.kind) : f.kind !== 'in-sync',
    ),
  );
  const shown = listed.slice(first, first + PAGE);
  const shared = shown.filter(e => e.shared);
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
            {environments.map(line => (
              <Text key={line}>{line}</Text>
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
        <DriftEntries entries={shown.filter(e => !e.shared)} />
        {shared.length ? (
          <Text as="h4" weight="bold">
            Shared with other Spaces
          </Text>
        ) : null}
        <DriftEntries entries={shared} />
        <Pager first={first} total={listed.length} onFirst={setFirst} />
      </Flex>
    </section>
  );
}
