import {
  coreServices,
  createServiceFactory,
} from '@backstage/backend-plugin-api';
import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import path from 'path';
import { apigeeExplorerPlugin } from '../plugin';

const EXAMPLES = path.resolve(__dirname, '../../../../schemas/examples/valid');

async function until(assertion: () => void) {
  const end = Date.now() + 5_000;
  for (;;) {
    try {
      assertion();
      return;
    } catch (error) {
      if (Date.now() > end) throw error;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
}

const lines = (mock: jest.Mock) => mock.mock.calls.map(c => String(c[0]));

async function start(apigeeExplorer: object, extra: any[] = []) {
  const logger = mockServices.logger.mock();
  await startTestBackend({
    features: [
      apigeeExplorerPlugin,
      logger.factory,
      mockServices.rootConfig.factory({
        data: {
          apigeeExplorer: {
            organizations: [{ name: 'demo-org', environments: ['env-a'] }],
            ...apigeeExplorer,
          },
        },
      }),
      ...extra,
    ],
  });
  return logger;
}

describe('the spaces source in the started plugin', () => {
  it('loads the example spaces.json on the scheduled refresh', async () => {
    const logger = await start({
      sources: { baseDir: EXAMPLES, spaces: { path: 'spaces.full.json' } },
    });

    await until(() =>
      expect(lines(logger.info as jest.Mock)).toContainEqual(
        expect.stringMatching(/Spaces source: loaded [1-9][0-9]* Space/),
      ),
    );
    // The test database is not PostgreSQL: only the inventory collector says so.
    expect(lines(logger.error as jest.Mock).join('\n')).not.toContain(
      'Spaces source',
    );
  });

  it('reads a URL through the URL reader service and never logs the URL', async () => {
    const readUrl = jest.fn(async () => {
      throw new Error(
        'Unable to read https://files.example.com/s.json?sig=s3cr3t',
      );
    });
    const logger = await start(
      {
        sources: {
          spaces: { url: 'https://files.example.com/s.json?sig=s3cr3t' },
        },
        allowedFetchHosts: ['files.example.com'],
      },
      [
        createServiceFactory({
          service: coreServices.urlReader,
          deps: {},
          factory: () => ({ readUrl, readTree: jest.fn(), search: jest.fn() }),
        }),
      ],
    );

    await until(() =>
      expect(lines(logger.warn as jest.Mock)).toContainEqual(
        expect.stringContaining('Spaces source: stale (Error)'),
      ),
    );
    expect(readUrl).toHaveBeenCalledTimes(1);
    const all = [logger.info, logger.warn, logger.error, logger.debug]
      .flatMap(m => (m as jest.Mock).mock.calls)
      .map(c => JSON.stringify(c))
      .join('\n');
    expect(all).not.toContain('s3cr3t');
  });

  it('schedules nothing without a spaces source', async () => {
    const logger = await start({});

    await new Promise(resolve => setTimeout(resolve, 100));
    expect(lines(logger.info as jest.Mock).join('\n')).not.toContain(
      'Spaces source',
    );
  });
});
