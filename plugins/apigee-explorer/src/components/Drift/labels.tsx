/** How a difference is said: always a word and an icon, never a colour alone. */
import { Alert, Flex, Text } from '@backstage/ui';
import type { SpaceDriftResponse } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';

export type Finding = SpaceDriftResponse['findings'][number];
export type Kind = Finding['kind'];
export type ReportDeviation = SpaceDriftResponse['deviations'][number];

export const KIND_LABEL: Record<Kind, string> = {
  changed: 'Changed',
  missing: 'Missing',
  unmanaged: 'Not declared',
  unknown: 'Not checked',
  excluded: 'Excluded',
  'in-sync': 'In sync',
};

export const isDeviation = (kind: Kind) =>
  kind === 'changed' || kind === 'missing' || kind === 'unmanaged';

export const TYPE_LABEL: Record<Finding['resourceType'], string> = {
  proxy: 'API proxy',
  sharedFlow: 'shared flow',
  targetServer: 'target server',
  flowHook: 'flow hook',
  keyValueMap: 'key value map',
  apiProduct: 'API product',
};

/** Why an item could not be compared, or a deviation of the whole report. */
export const CAUSE: Record<ReportDeviation | 'attribute-not-observed', string> =
  {
    'desired-state-stale':
      'The desired state is too old: nothing is compared with it.',
    'desired-state-invalid':
      'The desired state cannot be used: nothing is compared.',
    'desired-state-absent':
      'The desired state cannot be read: nothing is compared.',
    'inventory-incomplete':
      'The inventory is incomplete: part of the comparison cannot be made.',
    'attribute-not-observed':
      'Apigee does not report an attribute that is declared.',
  };

/** The cause in a few words, for a badge of the matrix. */
const SHORT_CAUSE: Record<string, string> = {
  'desired-state-stale': 'desired state too old',
  'desired-state-invalid': 'desired state not usable',
  'desired-state-absent': 'no desired state read',
  'inventory-incomplete': 'inventory incomplete',
  'attribute-not-observed': 'attribute not reported',
};

export const notCheckedText = (reason?: string) =>
  reason
    ? `${KIND_LABEL.unknown}: ${SHORT_CAUSE[reason] ?? reason}`
    : KIND_LABEL.unknown;

/** The desired state is not one to compare with: there is no count to give. */
export const notCompared = (answer: { deviations: ReportDeviation[] }) =>
  answer.deviations.some(d => d.startsWith('desired-state-'));

export const causeOf = (reason: string) =>
  CAUSE[reason as keyof typeof CAUSE] ?? reason;

/** Why the API does not say "all clear", one sentence per code. */
export const REASON_TEXT: Record<
  SpaceDriftResponse['reasons'][number],
  string
> = {
  'not-configured': 'No desired state is configured.',
  'not-ok': 'The inventory or a source of the Spaces is not available.',
  'drift-unavailable': 'The differences are not available.',
  'nothing-compared': 'Nothing was checked yet.',
  'evaluation-failed': 'The last comparison failed.',
  outdated: 'What is shown is older than the data.',
  'desired-not-current': 'The desired state is not current.',
  'desired-not-read-again': 'The desired state could not be read again.',
  'spaces-not-current':
    'spaces.json could not be read again: a proxy may be in another Space.',
  'annotations-not-current':
    'The catalog annotations could not be read again: a proxy may be in another Space.',
  'configuration-invalid': 'The configuration of the plugin has errors.',
  'report-deviation': 'The comparison as a whole has a deviation.',
  'environment-not-checked': 'An environment was not checked.',
  'no-freshness': 'The age of the inventory is not known.',
  'inventory-partial': 'The inventory is partial.',
  'inventory-not-current': 'The inventory is old or its last read failed.',
  'collector-off': 'The collector is off: the inventory is not refreshed.',
  'products-partial': 'The API products were not all read.',
  'products-not-compared': 'API products are declared and not checked.',
  deviations: 'Something here deviates.',
  'unknown-items': 'Something here was not checked.',
  'shared-deviations': 'Something this Space shares deviates.',
  'shared-unknown-items': 'Something this Space shares was not checked.',
};

export const WARNING_TEXT: Record<
  SpaceDriftResponse['warnings'][number],
  string
> = {
  'api-products-not-compared':
    'Declared API products are not compared: the switch is off.',
  'operation-groups-not-compared':
    'Some products bind proxies through operation groups: operation groups are not compared.',
};

const PATHS: Record<Kind, string> = {
  changed: 'M12 2 23 21H1L12 2Zm-1 7v6h2V9h-2Zm0 8v2h2v-2h-2Z',
  missing: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm-6 9h12v2H6v-2Z',
  unmanaged:
    'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm-1 5h2v4h4v2h-4v4h-2v-4H7v-2h4V7Z',
  unknown:
    'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm-1 14h2v2h-2v-2Zm1-10a4 4 0 0 1 1 7.9V15h-2v-3h1a2 2 0 1 0-2-2H8a4 4 0 0 1 4-4Z',
  excluded: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm6 8v4H6v-4h12Z',
  'in-sync':
    'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm-2 14-4-4 1.4-1.4L10 13.2l6.6-6.6L18 8l-8 8Z',
};

// Red for the mark only: the words are in the colour of the text, which can be read in both themes.
const RED = '#d0312d';

export function DriftBadge(props: {
  kind: Kind;
  /** Instead of the word of the kind. */
  text?: string;
  title?: string;
}) {
  const red = isDeviation(props.kind);
  return (
    <Flex
      gap="1"
      align="center"
      title={props.title}
      style={{
        border: `${red ? 2 : 1}px solid ${red ? RED : 'var(--bui-border-2)'}`,
        borderRadius: 4,
        padding: '0 4px',
        width: 'fit-content',
      }}
    >
      <svg
        viewBox="0 0 24 24"
        width="1em"
        height="1em"
        fill={red ? RED : 'currentColor'}
        aria-hidden="true"
        style={{ flex: 'none' }}
      >
        <path d={PATHS[props.kind]} />
      </svg>
      <Text weight={red ? 'bold' : 'regular'}>
        {props.text ?? KIND_LABEL[props.kind]}
      </Text>
    </Flex>
  );
}

/** The deviations of the whole report, at the top. */
export function DriftBanner(props: { deviations: ReportDeviation[] }) {
  if (!props.deviations.length) return null;
  return (
    <div role="alert">
      <Alert
        status="danger"
        icon
        title="The comparison with the desired state is not reliable"
        description={props.deviations.map(d => CAUSE[d]).join(' ')}
      />
    </div>
  );
}
