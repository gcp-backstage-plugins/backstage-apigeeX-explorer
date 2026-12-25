import { Alert } from '@backstage/ui';
import type { DataStatus } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';

const SENTENCES: Record<Exclude<DataStatus, 'ok'>, [string, string]> = {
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

/** Why an answer carries no data. */
export function StatusNotice(props: { status: Exclude<DataStatus, 'ok'> }) {
  const [title, description] = SENTENCES[props.status];
  return (
    <Alert
      role="status"
      status={props.status === 'unavailable' ? 'warning' : 'info'}
      icon
      title={title}
      description={description}
    />
  );
}
