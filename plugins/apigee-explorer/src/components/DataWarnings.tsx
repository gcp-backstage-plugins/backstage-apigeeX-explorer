/** Why the data is not to be read as complete and current, in one place. */
import { Alert, Box } from '@backstage/ui';
import type {
  DataStatus,
  Freshness,
  Sources,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { day, minute } from './format';

function warningsOf(
  freshness: Freshness | undefined,
  sources: Sources,
): string[] {
  const lines: string[] = [];
  const file = sources.spaces.status;
  if (file === 'loading') {
    lines.push('spaces.json was not read yet: the Spaces are not known.');
  } else if (file !== 'ok' && file !== 'not-configured') {
    lines.push(
      'spaces.json could not be read or is refused: the Spaces may be missing or out of date.',
    );
  }
  const catalog = sources.annotations.status;
  if (catalog === 'loading') {
    lines.push(
      'The catalog annotations were not read yet: Spaces and proxies may be missing.',
    );
  } else if (catalog === 'unavailable') {
    lines.push(
      'The catalog annotations cannot be read: Spaces and proxies may be missing.',
    );
  } else if (catalog === 'stale') {
    lines.push(
      'The catalog annotations could not be read again: they may be out of date.',
    );
  }
  if (!freshness) return lines;
  const { lastRun, collectedAt } = freshness;
  for (const warning of freshness.warnings) {
    if (warning === 'collector-off') {
      lines.push('The collector is off: this data is not being refreshed.');
    } else if (warning === 'last-run-failed') {
      const why = lastRun
        ? ` (${lastRun.errorClass ?? 'unknown error'}, ${minute(
            lastRun.startedAt,
          )})`
        : '';
      lines.push(
        `The last collection failed${why}: the data shown is from an earlier one.`,
      );
    } else if (warning === 'outdated') {
      lines.push(
        `The data is old${
          collectedAt ? `: collected ${minute(collectedAt)}` : ''
        }.`,
      );
    } else if (warning === 'partial') {
      lines.push(
        'The inventory is partial: proxies or deployments may be missing, and an empty cell reads as unknown.',
      );
    } else if (warning === 'environments-not-checked') {
      lines.push(
        `Not read: ${freshness.notCheckedEnvironments.join(
          ', ',
        )}. Nothing is known about these environments.`,
      );
    }
  }
  for (const stale of freshness.staleEnvironments) {
    lines.push(
      `${stale.environment} was last read ${day(stale.collectedAt)}${
        stale.errorClass ? ` (${stale.errorClass})` : ''
      }: what is shown of it is old.`,
    );
  }
  return lines;
}

/**
 * Why an answer is not to be taken as the whole, current truth; empty when it is. **The one place that decides it**:
 * every part of the screens that would say or suggest that all is well asks here.
 */
export function caveatsOf(answer: {
  status: DataStatus;
  freshness?: Freshness;
  sources: Sources;
}): string[] {
  const lines = warningsOf(answer.freshness, answer.sources);
  if (answer.status !== 'ok') lines.push('The answer is not complete.');
  return lines;
}

export function DataWarnings(props: {
  answer: Parameters<typeof caveatsOf>[0];
}) {
  const lines = caveatsOf(props.answer);
  if (!lines.length) return null;
  return (
    <section aria-label="About this data">
      <Alert
        status="warning"
        icon
        title="Read this before the data"
        description={
          <Box as="ul" m="0" pl="4">
            {lines.map(line => (
              <li key={line}>{line}</li>
            ))}
          </Box>
        }
      />
    </section>
  );
}
