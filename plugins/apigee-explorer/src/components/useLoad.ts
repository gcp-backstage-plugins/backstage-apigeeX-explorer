import { useCallback, useEffect, useState } from 'react';

/**
 * Reads on mount, when `read` changes and on `reload`. What is returned always belongs to the current `read`: while its
 * answer is awaited there is none, so that nothing old is shown under a new request.
 */
export function useLoad<T>(read: () => Promise<T>) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    read: () => Promise<T>;
    attempt: number;
    data?: T;
    error?: unknown;
  }>();
  useEffect(() => {
    let current = true;
    read().then(
      data => current && setResult({ read, attempt, data }),
      error => current && setResult({ read, attempt, error }),
    );
    return () => {
      current = false;
    };
  }, [read, attempt]);
  // Read again with what is shown kept in place, so that nothing on it is lost; `undefined` when it cannot be read.
  const refresh = useCallback(
    () =>
      read().then(
        data => {
          setResult(last =>
            last?.read === read ? { ...last, data, error: undefined } : last,
          );
          return data;
        },
        () => undefined,
      ),
    [read],
  );
  const fresh = result?.read === read && result.attempt === attempt;
  return {
    loading: !fresh,
    data: fresh ? result.data : undefined,
    error: fresh ? result.error : undefined,
    reload: useCallback(() => setAttempt(n => n + 1), []),
    refresh,
  };
}
