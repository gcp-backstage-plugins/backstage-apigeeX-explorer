import { act, renderHook } from '@testing-library/react';
import { useLoad } from './useLoad';

describe('useLoad', () => {
  it('never takes the answer of an earlier request for the current one', async () => {
    let late!: (value: string) => void;
    const first = () =>
      new Promise<string>(resolve => {
        late = resolve;
      });
    const second = async () => 'second';
    const hook = renderHook(({ read }) => useLoad<string>(read), {
      initialProps: { read: first },
    });
    await act(async () => hook.rerender({ read: second }));
    await act(async () => late('first'));
    expect(hook.result.current.data).toBe('second');
    expect(hook.result.current.loading).toBe(false);
  });
});
