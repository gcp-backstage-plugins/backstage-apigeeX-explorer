# @gcp-backstage/backstage-plugin-apigee-explorer

Frontend plugin of the Apigee explorer (new frontend system). Empty scaffold: it registers the plugin and nothing else yet.

Package layout and import boundaries: [ADR 0001](../../docs/adr/0001-architecture-and-package-layout.md). Not published yet.

## Install

**New frontend system**: add the package to your app; with `app.packages: all` nothing else is needed, otherwise add its
default export to the `features` of `createApp`. It gives a tab on a `System` annotated
`apigee.googleapis.com/space` and a card on an `API`, `Component` or `Resource` annotated
`apigee.googleapis.com/proxy-name`.

**Legacy frontend system**:

```tsx
import {
  EntityApigeeExplorerCard,
  EntityApigeeExplorerContent,
  isApigeeExplorerAvailable,
} from '@gcp-backstage/backstage-plugin-apigee-explorer';

// <EntityLayout.Route path="/apigee" title="Apigee" if={isApigeeExplorerAvailable}><EntityApigeeExplorerContent /></EntityLayout.Route>
// <EntitySwitch><EntitySwitch.Case if={isApigeeExplorerAvailable}><EntityApigeeExplorerCard /></EntitySwitch.Case></EntitySwitch>
```

The screens are built with [`@backstage/ui`](https://ui.backstage.io): the application imports its style sheet once
(`import '@backstage/ui/css/styles.css';`), as a new application already does.
