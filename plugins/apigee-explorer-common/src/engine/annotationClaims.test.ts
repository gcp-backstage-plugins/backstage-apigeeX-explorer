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
    report: checkAnnotationClaims(resolution, annotations, exceptions),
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
