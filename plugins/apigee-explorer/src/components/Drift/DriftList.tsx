/** A page of differences, with the buttons to the others. */
import { Button, Flex, Text } from '@backstage/ui';
import { DriftItem, Entry } from './DriftItem';

export const PAGE = 50;

const list = { listStyle: 'none', margin: 0, padding: 0 } as const;

const keyOf = ({ finding: f, environments }: Entry) =>
  `${f.kind}/${f.resourceType}/${f.scope}/${environments.join()}/${f.name}`;

export function DriftEntries({ entries }: { entries: Entry[] }) {
  if (!entries.length) return null;
  return (
    <ul style={list}>
      {entries.map(entry => (
        <DriftItem key={keyOf(entry)} entry={entry} />
      ))}
    </ul>
  );
}

export function Pager(props: {
  first: number;
  total: number;
  onFirst: (first: number) => void;
  /** What is paged, on the buttons. */
  what?: string;
}) {
  const { first, total, onFirst, what = 'differences' } = props;
  if (total <= PAGE) return null;
  return (
    <Flex gap="2" align="center" style={{ flexWrap: 'wrap' }}>
      <Button
        size="small"
        variant="secondary"
        isDisabled={first === 0}
        onPress={() => onFirst(first - PAGE)}
      >
        Previous {what}
      </Button>
      <Button
        size="small"
        variant="secondary"
        isDisabled={first + PAGE >= total}
        onPress={() => onFirst(first + PAGE)}
      >
        Next {what}
      </Button>
      <Text>{`${first + 1}–${Math.min(first + PAGE, total)} of ${total}`}</Text>
    </Flex>
  );
}
