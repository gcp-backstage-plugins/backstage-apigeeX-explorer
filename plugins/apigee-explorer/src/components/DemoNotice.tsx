/** In demo mode, said on every screen: nothing shown is real. */
import { useApi } from '@backstage/core-plugin-api';
import { Alert } from '@backstage/ui';
import { useCallback } from 'react';
import { apigeeExplorerApiRef } from '../api';
import { useLoad } from './useLoad';

export function DemoNotice() {
  const api = useApi(apigeeExplorerApiRef);
  const read = useCallback(() => api.getStatus(), [api]);
  // Nothing to say when the status cannot be read: the screen says so itself.
  const status = useLoad(read).data;
  if (status?.demoProblem) {
    return (
      <Alert
        role="alert"
        status="warning"
        icon
        title="The demo is not available: nothing is shown"
        description={status.demoProblem}
      />
    );
  }
  return status?.demo ? (
    <Alert
      role="note"
      status="warning"
      icon
      title="Demo: invented data"
      description="Every organisation, proxy, call and figure here is made up to show the plugin. Nothing was read from Google Cloud."
    />
  ) : null;
}
