/**
 * The links of the adopter's templates, and the owner. Without a template there is no link; nothing is linked that the
 * configuration did not shape.
 */
import { parseEntityRef } from '@backstage/catalog-model';
import { configApiRef, useApi, useRouteRef } from '@backstage/core-plugin-api';
import { entityRouteRef } from '@backstage/plugin-catalog-react';
import { Flex, Link, Text } from '@backstage/ui';
import {
  buildLinks,
  LinkValues,
  perDeployment,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { useMemo } from 'react';

export interface LinkTemplates {
  proxy: Record<string, string>;
  deployment: Record<string, string>;
}

/** The templates of `apigeeExplorer.links`, by what they need. */
export function useLinkTemplates(): LinkTemplates {
  const config = useApi(configApiRef);
  return useMemo(() => {
    const all = Object.entries(
      (config.getOptional('apigeeExplorer.links') ?? {}) as object,
    ).filter((e): e is [string, string] => typeof e[1] === 'string');
    return {
      proxy: Object.fromEntries(all.filter(([, t]) => !perDeployment(t))),
      deployment: Object.fromEntries(all.filter(([, t]) => perDeployment(t))),
    };
  }, [config]);
}

export function ActionLinks(props: {
  templates: Record<string, string>;
  values: LinkValues;
  /** What the links are about, for their accessible names. */
  about: string;
}) {
  const links = buildLinks(props.templates, props.values);
  if (!links.length) return null;
  return (
    <Flex gap="3" style={{ flexWrap: 'wrap' }}>
      {links.map(link => (
        <Link
          key={link.name}
          href={link.href}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`${link.name}: ${props.about}`}
          style={{ textDecoration: 'underline', overflowWrap: 'anywhere' }}
        >
          {link.name}
        </Link>
      ))}
    </Flex>
  );
}

const PART = /^[A-Za-z0-9_.-]+$/;

const useCatalogRoute = () => useRouteRef(entityRouteRef);

/** A route reference throws in an application that does not mount its target. */
function useMounted<T>(useRoute: () => T): T | undefined {
  try {
    return useRoute();
  } catch {
    return undefined;
  }
}

/** The page of the entity in the catalog, when the reference reads as one and the application has such pages. */
export function Owner({ owner }: { owner: string }) {
  const route = useMounted(useCatalogRoute);
  let href: string | undefined;
  try {
    const ref = parseEntityRef(owner, {
      defaultKind: 'group',
      defaultNamespace: 'default',
    });
    const parts = [ref.namespace, ref.kind.toLowerCase(), ref.name];
    if (parts.every(p => PART.test(p) && p !== '.' && p !== '..')) {
      href = route?.({
        namespace: parts[0],
        kind: parts[1],
        name: parts[2],
      });
    }
  } catch {
    href = undefined;
  }
  return (
    <Text style={{ overflowWrap: 'anywhere' }}>
      Owner{' '}
      {href ? (
        <Link href={href} style={{ textDecoration: 'underline' }}>
          {owner}
        </Link>
      ) : (
        owner
      )}
    </Text>
  );
}
