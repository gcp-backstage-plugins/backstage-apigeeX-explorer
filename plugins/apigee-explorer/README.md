# @gcp-backstage/backstage-plugin-apigee-explorer

Frontend plugin of the Apigee explorer: a page with a navigation entry, the Space tab (the cross-environment matrix) on a
`System`, and a card that names the proxies of an entity. What the screens show and need:
[HOW_TO_INTEGRATE.md › The screens](../../HOW_TO_INTEGRATE.md#the-screens). Data comes from the read API of the backend
only; `src/testData.ts` builds the answers of the tests with the engines of `-common`.

Package layout and import boundaries: [ADR 0001](../../docs/adr/0001-architecture-and-package-layout.md). Not published yet.

## Install

**New frontend system**: add the package to your app; with `app.packages: all` nothing else is needed, otherwise add its
default export to the `features` of `createApp`. It gives a tab on a `System` annotated
`apigee.googleapis.com/space` and a card on an `API`, `Component` or `Resource` annotated
`apigee.googleapis.com/proxy-name`.

**Legacy frontend system**: copy [`templates/frontend-wiring-legacy.tsx`](../../templates/frontend-wiring-legacy.tsx).
The tab goes on the `System` with `isApigeeSpaceAvailable`, the card on the `Component`, `API` and `Resource` pages with
`isApigeeProxyAvailable`: one condition each.

The screens are built with `@backstage/ui`: the application imports its style sheet once
(`import '@backstage/ui/css/styles.css';`), as a new application already does.
