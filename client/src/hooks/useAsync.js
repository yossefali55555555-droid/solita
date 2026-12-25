import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cacheVersion, getCached, putCached } from '../services/dataCache.js';

/**
 * Run an async loader and track loading / error / data.
 * `deps` re-run the loader; `reload()` re-runs it manually and gives the new data (nothing when it failed).
 * `cacheKey` (lists only, never the data of a form): show the last answer for this key at once while the new one loads.
 */
export function useAsync(loader, deps = [], { cacheKey } = {}) {
  const [state, setState] = useState(() => ({ data: getCached(cacheKey) ?? null, error: null, loading: true }));
  const loaderRef = useRef(loader);
  const keyRef = useRef(cacheKey);
  useLayoutEffect(() => {
    loaderRef.current = loader;
    keyRef.current = cacheKey;
  });
  const requestId = useRef(0);

  const run = useCallback(async ({ silent = false } = {}) => {
    const id = ++requestId.current;
    const key = keyRef.current;
    const since = cacheVersion();
    if (!silent) setState((s) => ({ data: getCached(key) ?? s.data, loading: true, error: null }));
    try {
      const data = await loaderRef.current();
      putCached(key, data, since);
      if (id === requestId.current) setState({ data, error: null, loading: false });
      return data;
    } catch (error) {
      if (id === requestId.current) setState((s) => ({ ...s, error, loading: false }));
      return undefined;
    }
  }, []);

  useEffect(() => {
    run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { ...state, reload: run };
}

/** Wrap an async action with a pending flag. */
export function useAction(action) {
  const [pending, setPending] = useState(false);
  const actionRef = useRef(action);
  useLayoutEffect(() => {
    actionRef.current = action;
  });
  const execute = useCallback(async (...args) => {
    setPending(true);
    try {
      return await actionRef.current(...args);
    } finally {
      setPending(false);
    }
  }, []);
  return [execute, pending];
}

export function useDebouncedValue(value, delay = 350) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return debounced;
}
