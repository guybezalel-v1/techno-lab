/**
 * A tiny store with the same shape as Zustand's `create`: call it with a selector inside React, or use
 * getState, setState and subscribe outside. To switch to Zustand, change the import and nothing else.
 */
import { useSyncExternalStore } from 'react';

type Listener<T> = (state: T, previous: T) => void;
type Update<T> = Partial<T> | ((state: T) => Partial<T>);

export interface Store<T> {
  <U>(selector: (state: T) => U): U;
  getState: () => T;
  setState: (update: Update<T>) => void;
  subscribe: (listener: Listener<T>) => () => void;
}

export function create<T extends object>(init: (set: (update: Update<T>) => void, get: () => T) => T): Store<T> {
  let state: T;
  const listeners = new Set<Listener<T>>();
  const getState = (): T => state;
  const setState = (update: Update<T>): void => {
    const patch = typeof update === 'function' ? update(state) : update;
    let changed = false;
    for (const k of Object.keys(patch) as (keyof T)[]) if (!Object.is(state[k], patch[k])) changed = true;
    if (!changed) return;
    const previous = state;
    state = { ...state, ...patch };
    for (const l of [...listeners]) l(state, previous);
  };
  const subscribe = (listener: Listener<T>): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  state = init(setState, getState);
  const useStore = <U>(selector: (s: T) => U): U => useSyncExternalStore(subscribe, () => selector(state), () => selector(state));
  return Object.assign(useStore, { getState, setState, subscribe });
}
