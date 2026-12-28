// The Apigee explorer in an application on the LEGACY frontend system, for `packages/app`. An application on the new
// frontend system needs none of this (HOW_TO_INTEGRATE.md, "The screens").
//
// Also needed, once: `import '@backstage/ui/css/styles.css';`, and for the page of the plugin a route
// `<Route path="/apigee-explorer" element={<ApigeeExplorerPage />} />` with an item of your own sidebar.
import { EntityLayout, EntitySwitch } from '@backstage/plugin-catalog';
import {
  EntityApigeeExplorerCard,
  EntityApigeeExplorerContent,
  isApigeeProxyAvailable,
  isApigeeSpaceAvailable,
} from '@gcp-backstage/backstage-plugin-apigee-explorer';

// In your `System` page, among the routes of its `EntityLayout`.
export const apigeeSpaceRoute = (
  <EntityLayout.Route path="/apigee" title="Apigee" if={isApigeeSpaceAvailable}>
    <EntityApigeeExplorerContent />
  </EntityLayout.Route>
);

// In the overview of your `Component`, `API` and `Resource` pages.
export const apigeeProxyCard = (
  <EntitySwitch>
    <EntitySwitch.Case if={isApigeeProxyAvailable}>
      <EntityApigeeExplorerCard />
    </EntitySwitch.Case>
  </EntitySwitch>
);
