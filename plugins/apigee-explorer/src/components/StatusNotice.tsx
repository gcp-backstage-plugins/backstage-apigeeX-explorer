import { Alert } from '@backstage/ui';
import type { DataStatus } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';

type NotOk = Exclude<DataStatus, 'ok'>;

const SENTENCES: Record<NotOk, [string, string]> = {
  collecting: [
    'Collecting',
    'The first collection has not finished: there is nothing to show yet.',
  ],
  'not-configured': [
    'Not configured',
    'The Apigee explorer is not configured, or its collector is off and nothing is stored.',
  ],
  'no-spaces': [
    'No Space',
    'No Space is declared: list them in spaces.json, or annotate a System with apigee.googleapis.com/space and name its proxies with apigee.googleapis.com/proxy-name.',
  ],
  unavailable: [
    'Unavailable',
    'The data cannot be read: the database, spaces.json or the catalog is not available. The backend status says which.',
  ],
};

/** An answer that is not `ok` and still holds something. */
const PARTIAL: Partial<Record<NotOk, string>> = {
  collecting:
    'A source was not read yet: what is shown is not complete, and nothing missing from it is a fact.',
  unavailable:
    'A source cannot be read: what is shown is not complete, and nothing missing from it is a fact.',
};

export function StatusNotice(props: { status: NotOk; withData?: boolean }) {
  const [title, empty] = SENTENCES[props.status];
  return (
    <Alert
      role="status"
      status={
        props.status === 'unavailable' || props.withData ? 'warning' : 'info'
      }
      icon
      title={props.withData ? 'Not complete' : title}
      description={(props.withData && PARTIAL[props.status]) || empty}
    />
  );
}
