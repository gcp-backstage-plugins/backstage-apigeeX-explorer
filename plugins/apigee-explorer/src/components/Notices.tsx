/** Conflicts, proxies in no Space, and the annotations that do not count. */
import { Box, Flex, Text } from '@backstage/ui';
import type { SpaceMatrixResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import type { LoadedSpace } from './loadSpace';

const SHOWN = 10;

const some = (items: string[], total = items.length) =>
  `${items.slice(0, SHOWN).join(', ')}${
    total > SHOWN ? ` and ${total - SHOWN} more` : ''
  }`;

const IGNORED = {
  'not-accepted': 'exceptions set by annotation are off',
  'outside-space': 'the proxy is not in the Space of the entity',
  conflicting: 'two entities ask for different classes',
};

function List(props: { title: string; lines: string[] }) {
  if (!props.lines.length) return null;
  return (
    <details>
      <summary>
        {props.title} ({props.lines.length})
      </summary>
      <Box as="ul" m="0" pl="4">
        {props.lines.slice(0, 100).map(line => (
          <li key={line} style={{ overflowWrap: 'anywhere' }}>
            {line}
          </li>
        ))}
      </Box>
    </details>
  );
}

const exception = (e: LoadedSpace['ignored'][number]): string =>
  `${e.proxy}: ${e.entity}, ${IGNORED[e.reason]}`;

/** The proxies in no Space, and the exceptions that do not count for them or for a proxy in a conflict. */
export function OutsideSpaces(props: {
  unassigned: LoadedSpace['unassigned'];
  ignored: LoadedSpace['ignored'];
}) {
  const { unassigned, ignored } = props;
  return (
    <>
      {unassigned?.count ? (
        <Text as="p">
          {unassigned.count} {unassigned.count > 1 ? 'proxies' : 'proxy'} of the
          organisation {unassigned.count > 1 ? 'are' : 'is'} in no Space:{' '}
          {some(unassigned.names, unassigned.count)}.
        </Text>
      ) : null}
      {!unassigned ? (
        <Text as="p">
          The proxies in no Space are not known: they could not be read, or a
          source of the Spaces was not.
        </Text>
      ) : null}
      <List
        title="Ignored lifecycle exceptions of proxies in no Space or in a conflict"
        lines={ignored.map(exception)}
      />
    </>
  );
}

export function Notices(props: {
  answer: SpaceMatrixResponse;
  unassigned: LoadedSpace['unassigned'];
  ignored: LoadedSpace['ignored'];
}) {
  const { answer, unassigned, ignored } = props;
  const conflicts = answer.conflicts.map(
    c => `${c.proxy} (${c.spaces.join(', ')})`,
  );
  return (
    <Flex direction="column" gap="2" style={{ overflowWrap: 'anywhere' }}>
      {conflicts.length ? (
        <Text as="p">
          Claimed by several Spaces, so in none: {some(conflicts)}.
        </Text>
      ) : null}
      <OutsideSpaces unassigned={unassigned} ignored={ignored} />
      <List
        title="Catalog annotations that spaces.json overrides"
        lines={(answer.overrides?.overridden ?? []).map(
          o =>
            `${o.proxy} is in ${o.space}; ${o.entities.join(
              ', ',
            )} say ${o.claimedSpaces.join(', ')}`,
        )}
      />
      <List
        title="Proxies an annotation adds to a Space of spaces.json"
        lines={(answer.overrides?.joined ?? []).map(
          j => `${j.proxy} in ${j.space}: ${j.entities.join(', ')}`,
        )}
      />
      <List
        title="Ignored lifecycle exceptions"
        lines={(answer.overrides?.ignoredExceptions ?? []).map(exception)}
      />
    </Flex>
  );
}
