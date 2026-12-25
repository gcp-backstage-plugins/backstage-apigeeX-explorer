/** The environments the Space may deploy in (#125). "Not checked" and "partial" are never shown as fine. */
import { Alert, Box } from '@backstage/ui';
import type { SpaceMatrixResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { caveatsOf } from './DataWarnings';

const SHOWN = 10;

export function Restriction(props: { answer: SpaceMatrixResponse }) {
  const { answer } = props;
  const restriction = answer.environmentRestriction;
  if (!restriction) return null;
  const {
    allowedEnvironments: allowed,
    findings,
    findingCount,
    notCheckedEnvironments,
    notCheckedProxies,
    warnings,
    coverage,
  } = restriction;

  const reasons: string[] = [];
  if (notCheckedEnvironments.length) {
    reasons.push(`Not checked: ${notCheckedEnvironments.join(', ')}.`);
  }
  for (const { proxy } of notCheckedProxies.slice(0, SHOWN)) {
    reasons.push(`${proxy}: not checked: conflict between Spaces.`);
  }
  for (const warning of warnings) {
    const name = allowed[Number(warning.path.split('/').pop())];
    reasons.push(
      `"${name}" is not an environment the collection knows: check its spelling.`,
    );
  }
  if (caveatsOf(answer).length) {
    reasons.push('The data is not complete or not current (see above).');
  }
  if (coverage === 'partial' && !reasons.length) {
    reasons.push('The inventory is partial.');
  }

  let title: string;
  if (findingCount) {
    title = `${findingCount} deployment${
      findingCount > 1 ? 's' : ''
    } outside the allowed environments`;
  } else if (reasons.length) {
    title = 'No deployment outside found, but not everything was checked';
  } else {
    title = `No deployment outside the allowed environments (${allowed.join(
      ', ',
    )}): everything was checked.`;
  }

  return (
    <section aria-label="Allowed environments">
      <Alert
        status={findingCount || reasons.length ? 'warning' : 'success'}
        icon
        title={title}
        description={
          findingCount || reasons.length ? (
            <>
              {findingCount ? (
                <>
                  <div>Allowed: {allowed.join(', ')}.</div>
                  <Box as="ul" m="0" pl="4">
                    {findings.slice(0, SHOWN).map(f => (
                      <li key={`${f.proxy}/${f.environment}`}>
                        {f.proxy} in {f.environment} (revision{' '}
                        {f.revisions.join(', ')})
                      </li>
                    ))}
                    {findingCount > SHOWN ? (
                      <li>
                        and {findingCount - SHOWN} more: use the filter "Outside
                        allowed environments".
                      </li>
                    ) : null}
                  </Box>
                </>
              ) : null}
              {reasons.length ? (
                <>
                  <div>Not everything was checked:</div>
                  <Box as="ul" m="0" pl="4">
                    {reasons.map(reason => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </Box>
                </>
              ) : null}
            </>
          ) : undefined
        }
      />
    </section>
  );
}
