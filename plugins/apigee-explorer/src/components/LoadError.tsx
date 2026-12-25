import { Alert, Button } from '@backstage/ui';
import { ApigeeApiError } from '../api';

function sentence(error: unknown, notFound: string): string {
  if (!(error instanceof ApigeeApiError)) {
    return 'Something went wrong in this page.';
  }
  if (error.status === 401) {
    return 'Your session has expired: sign in again, then retry.';
  }
  if (error.status === 403) {
    return 'You do not have access to the Apigee explorer (permission apigee-explorer.read).';
  }
  if (error.status === 404) {
    return error.message === 'Unknown organisation'
      ? 'This organisation is not configured: check apigee.googleapis.com/organization of the entity, or the address.'
      : notFound;
  }
  if (error.code === 'NETWORK') return 'The backend could not be reached.';
  return `The data could not be loaded (${error.code}): ${error.message}`;
}

/** A read that failed: what it means, and a retry. */
export function LoadError(props: {
  error: unknown;
  /** What a 404 means here. */
  notFound?: string;
  onRetry: () => void;
}) {
  const forbidden =
    props.error instanceof ApigeeApiError && props.error.status === 403;
  return (
    <Alert
      role="alert"
      status={forbidden ? 'warning' : 'danger'}
      icon
      title={sentence(props.error, props.notFound ?? 'Not found.')}
      customActions={
        <Button size="small" variant="secondary" onPress={props.onRetry}>
          Retry
        </Button>
      }
    />
  );
}
