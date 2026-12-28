/** The tab and the card on a catalog entity, the same in both frontend systems. */
import { useRouteRef as useLegacyRouteRef } from '@backstage/core-plugin-api';
import { useRouteRef } from '@backstage/frontend-plugin-api';
import {
  MissingAnnotationEmptyState,
  useEntity,
} from '@backstage/plugin-catalog-react';
import { APIGEE_ANNOTATIONS } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { organizationOf, proxyNamesOf, spaceOf } from '../entity';
import { legacyRootRouteRef, rootRouteRef } from '../routes';
import { DemoNotice } from './DemoNotice';
import { PagePath } from './pagePath';
import { ProxyCard } from './ProxyCard';
import { SpaceView } from './SpaceView';

/**
 * Where the page is mounted: `undefined` when it is mounted nowhere, or the application cannot say. A legacy route
 * reference throws then, and so does the new one outside an application with routing.
 */
function usePagePath(useRoute: () => (() => string) | undefined) {
  try {
    return useRoute()?.();
  } catch {
    return undefined;
  }
}

const useNewRoute = () => useRouteRef(rootRouteRef);
const useLegacyRoute = () => useLegacyRouteRef(legacyRootRouteRef);

/** The tab in the new frontend system. */
export function NewSystemSpaceContent() {
  return (
    <PagePath.Provider value={usePagePath(useNewRoute)}>
      <EntitySpaceContent />
    </PagePath.Provider>
  );
}

export function LegacySpaceContent() {
  return (
    <PagePath.Provider value={usePagePath(useLegacyRoute)}>
      <EntitySpaceContent />
    </PagePath.Provider>
  );
}

function EntitySpaceContent() {
  const { entity } = useEntity();
  const spaceId = spaceOf(entity);
  if (!spaceId) {
    return (
      <MissingAnnotationEmptyState annotation={APIGEE_ANNOTATIONS.space} />
    );
  }
  const organization = organizationOf(entity);
  return (
    <>
      <DemoNotice />
      {/* Another entity, another view: nothing of the previous one is kept. */}
      <SpaceView
        key={`${organization}/${spaceId}`}
        spaceId={spaceId}
        organization={organization}
      />
    </>
  );
}

export function EntityProxyCard() {
  const { entity } = useEntity();
  const names = proxyNamesOf(entity);
  if (!names.length) {
    return (
      <MissingAnnotationEmptyState annotation={APIGEE_ANNOTATIONS.proxyName} />
    );
  }
  return <ProxyCard proxyNames={names} organization={organizationOf(entity)} />;
}
