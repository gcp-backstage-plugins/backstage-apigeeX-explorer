/** The tab and the card on a catalog entity, the same in both frontend systems. */
import {
  MissingAnnotationEmptyState,
  useEntity,
} from '@backstage/plugin-catalog-react';
import { APIGEE_ANNOTATIONS } from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { organizationOf, proxyNamesOf, spaceOf } from '../entity';
import { ProxyCard } from './ProxyCard';
import { SpaceView } from './SpaceView';

export function EntitySpaceContent() {
  const { entity } = useEntity();
  const spaceId = spaceOf(entity);
  if (!spaceId) {
    return (
      <MissingAnnotationEmptyState annotation={APIGEE_ANNOTATIONS.space} />
    );
  }
  const organization = organizationOf(entity);
  return (
    // Another entity, another view: nothing of the previous one is kept.
    <SpaceView
      key={`${organization}/${spaceId}`}
      spaceId={spaceId}
      organization={organization}
    />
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
