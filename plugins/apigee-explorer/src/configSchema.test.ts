/** The frontend is given the link templates, and no other setting of the plugin (ADR 0007 §1). */
import { loadConfigSchema } from '@backstage/config-loader';

jest.setTimeout(60_000);

it('lets the link templates reach the browser, and nothing else', async () => {
  const schema = await loadConfigSchema({
    dependencies: [],
    packagePaths: [
      `${__dirname}/../package.json`,
      `${__dirname}/../../apigee-explorer-backend/package.json`,
    ],
  });
  const [{ data }] = schema.process(
    [
      {
        context: 'test',
        data: {
          apigeeExplorer: {
            organizations: [{ name: 'my-org', environments: ['env-a'] }],
            links: { Traffic: 'https://example.com/{proxy}' },
          },
        },
      },
    ],
    // The settings Backstage itself requires are not the matter here.
    { visibility: ['frontend'], ignoreSchemaErrors: true },
  );
  expect(data).toEqual({
    apigeeExplorer: { links: { Traffic: 'https://example.com/{proxy}' } },
  });
});
