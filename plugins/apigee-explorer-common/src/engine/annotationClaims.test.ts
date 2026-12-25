import { parseSpaces } from '../contracts';
import {
  checkAnnotationClaims,
  LifecycleExceptionClaim,
} from './annotationClaims';
import { AnnotationSpaceClaim, resolveSpaces } from './spaces';

const file = (() => {
  const parsed = parseSpaces({
    schemaVersion: '1.0',
    spaces: [
      {
        id: 'Payments',
        title: 'Payments',
        owner: 'group:default/team-a',
        proxies: [{ name: 'pay' }],
      },
    ],
  });
  if (!parsed.ok) throw new Error('invalid fixture');
  return parsed.data;
})();

const claim = (space: string, proxy: string, origin: string) => ({
  space,
  proxies: [proxy],
  origin,
});
const exception = (
  proxy: string,
  value: string,
  origin: string,
  space?: string,
): LifecycleExceptionClaim => ({
  proxy,
  exception: value,
  origin,
  ...(space ? { space } : {}),
});

function check(
  annotations: AnnotationSpaceClaim[],
  exceptions: LifecycleExceptionClaim[] = [],
) {
  const resolution = resolveSpaces(file, ['pay', 'stock', 'free'], annotations);
  return {
    resolution,
    report: checkAnnotationClaims(resolution, annotations, exceptions, {
      lifecycleExceptions: true,
    }),
  };
}

describe('checkAnnotationClaims', () => {
  it('applies an exception only in the Space where the proxy is placed', () => {
    const { report } = check(
      [claim('logistics', 'stock', 'component:default/stock')],
      [
        exception('pay', 'seasonal', 'component:default/own', 'payments'),
        exception('pay', 'forever', 'component:default/other', 'logistics'),
        exception('pay', 'forever', 'component:default/nowhere'),
        exception('stock', 'archive', 'component:default/stock', 'logistics'),
        exception('free', 'archive', 'component:default/free', 'logistics'),
      ],
    );

    expect(report.lifecycleExceptions).toEqual([
      { proxy: 'pay', exception: 'seasonal', origin: 'component:default/own' },
      {
        proxy: 'stock',
        exception: 'archive',
        origin: 'component:default/stock',
      },
    ]);
    expect(
      report.ignoredExceptions.map(i => [i.entity, i.proxy, i.reason]),
    ).toEqual([
      ['component:default/free', 'free', 'outside-space'],
      ['component:default/nowhere', 'pay', 'outside-space'],
      ['component:default/other', 'pay', 'outside-space'],
    ]);
  });

  it('applies none when two differ inside the Space', () => {
    const { report } = check(
      [],
      [
        exception('pay', 'seasonal', 'component:default/a', 'payments'),
        exception('pay', 'archive', 'component:default/b', 'payments'),
        exception('pay', 'seasonal', 'component:default/c', 'payments'),
      ],
    );

    expect(report.lifecycleExceptions).toEqual([]);
    expect(report.ignoredExceptions).toEqual([
      {
        proxy: 'pay',
        entity: 'component:default/b',
        reason: 'conflicting',
        other: 'component:default/a',
      },
    ]);
  });

  it('applies none to a proxy two Spaces claim', () => {
    const { report, resolution } = check(
      [
        claim('one', 'stock', 'component:default/a'),
        claim('two', 'stock', 'component:default/b'),
      ],
      [exception('stock', 'seasonal', 'component:default/a', 'one')],
    );

    expect(resolution.conflicts.map(c => c.proxy)).toEqual(['stock']);
    expect(report.lifecycleExceptions).toEqual([]);
  });

  it('says which claims spaces.json overrides', () => {
    const { report } = check([
      claim('logistics', 'pay', 'component:default/x'),
      claim('payments', 'pay', 'component:default/y'),
    ]);

    expect(report.overridden).toEqual([
      {
        proxy: 'pay',
        space: 'Payments',
        claimedSpaces: ['logistics'],
        entities: ['component:default/x'],
      },
    ]);
  });

  it('says which entities put a proxy in a Space that spaces.json declares, and keeps them on the placement', () => {
    const { report, resolution } = check([
      claim('payments', 'stock', 'component:team-b/x'),
      claim('logistics', 'free', 'component:default/y'),
    ]);

    expect(report.joined).toEqual([
      {
        proxy: 'stock',
        space: 'Payments',
        entities: ['component:team-b/x'],
      },
    ]);
    expect(
      resolution.bySpace.find(s => s.id === 'Payments')!.proxies,
    ).toContainEqual({
      name: 'stock',
      source: 'annotation',
      entities: ['component:team-b/x'],
    });
  });
});

/** The array elements walked by `run`: spreads and loops over arrays, whatever the time they take. */
function walked(run: () => void): number {
  const original = Array.prototype[Symbol.iterator];
  let elements = 0;
  // Counting what is walked means wrapping the iterator, for the length of one call.
  // eslint-disable-next-line no-extend-native
  Array.prototype[Symbol.iterator] = function counted(this: unknown[]) {
    elements += this.length;
    return original.call(this) as ReturnType<typeof original>;
  };
  try {
    run();
  } finally {
    // Counting what is walked means wrapping the iterator, for the length of one call.
    // eslint-disable-next-line no-extend-native
    Array.prototype[Symbol.iterator] = original;
  }
  return elements;
}

describe('the setting that accepts exceptions of annotations', () => {
  const claims = [
    exception('pay', 'seasonal', 'component:default/own', 'payments'),
    exception('pay', 'forever', 'component:default/other', 'logistics'),
  ];
  const resolution = resolveSpaces(file, ['pay'], []);

  it.each([[undefined], [{}], [{ lifecycleExceptions: false }]])(
    'is off unless asked for (%p): every claim is reported, none applies',
    options => {
      const report = checkAnnotationClaims(resolution, [], claims, options);

      expect(report.lifecycleExceptions).toEqual([]);
      expect(report.ignoredExceptions).toEqual([
        {
          proxy: 'pay',
          entity: 'component:default/other',
          reason: 'not-accepted',
        },
        {
          proxy: 'pay',
          entity: 'component:default/own',
          reason: 'not-accepted',
        },
      ]);
    },
  );
});

describe('the work done on many claims', () => {
  const COUNT = 8_000;
  const annotations = Array.from({ length: COUNT }, (_, i) =>
    claim(i % 2 ? 'payments' : 'logistics', 'pay', `component:default/c${i}`),
  );
  const exceptions = Array.from({ length: COUNT }, (_, i) =>
    exception('pay', 'seasonal', `component:default/c${i}`, 'payments'),
  );

  it('grows with their number, not with its square', () => {
    const elements = walked(() => {
      const resolution = resolveSpaces(file, ['pay'], annotations);
      checkAnnotationClaims(resolution, annotations, exceptions, {
        lifecycleExceptions: true,
      });
    });

    expect(elements).toBeLessThan(40 * COUNT);
  });
});
