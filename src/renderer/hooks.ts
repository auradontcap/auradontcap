import { useCallback, useEffect, useRef, useState } from 'react';
import type { MetricsSample } from '../shared/types';
import { call, on } from './api';


export function useSamples(id: string): { samples: MetricsSample[]; last: MetricsSample | null } {
  const [samples, setSamples] = useState<MetricsSample[]>([]);
  useEffect(() => {
    let alive = true;
    void call<MetricsSample[]>('mon:history')
      .then((h) => alive && setSamples(h))
      .catch(() => undefined);
    const off = on<MetricsSample>('mon:sample', (s) => setSamples((prev) => [...prev.slice(-299), s]));
    void call('mon:subscribe', { id }).catch(() => undefined);
    return () => {
      alive = false;
      off();
      void call('mon:unsubscribe', { id }).catch(() => undefined);
    };
  }, [id]);
  return { samples, last: samples[samples.length - 1] ?? null };
}

export interface Async<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}


export function useCall<T>(channel: string, payload?: unknown, deps: unknown[] = []): Async<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const payloadRef = useRef(payload);
  payloadRef.current = payload;
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    call<T>(channel, payloadRef.current)
      .then((d) => {
        if (alive) {
          setData(d);
          setError(null);
        }
      })
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    
  }, [channel, tick, ...deps]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload };
}
