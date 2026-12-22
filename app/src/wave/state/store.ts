/**
 * The state store of a wave document (docs/WAVEFORM_V2.md 5.7): one reducer over the common slice plus the digital and analog
 * slots, a subscription list and a selector hook on `useSyncExternalStore`. No library; the state is plain JSON-able data.
 * Ephemeral UI state (hover, drag, popovers, load progress) is not here.
 */
import { useCallback, useRef, useSyncExternalStore } from "react";
import type { WaveAction } from "./actions";
import { initialAnalog, reduceAnalog, type AnalogSliceState } from "./slices/analog";
import { initialMeasure, reduceMeasure, type MeasureState } from "./slices/analog-measure";
import { initialCommon, reduceCommon, type CommonState } from "./slices/common";
import { initialDigital, reduceDigital, type DigitalSliceState } from "./slices/digital";

export interface WaveState extends CommonState {
  digital: DigitalSliceState;
  analog: AnalogSliceState;
  /** W5b: measurements, computed traces and overlaid runs. */
  measure: MeasureState;
}

export function initialState(mode: "digital" | "analog" = "digital"): WaveState {
  return { ...initialCommon(mode), digital: initialDigital(), analog: initialAnalog(), measure: initialMeasure() };
}

/** The reducer: the common slice first, then each slot with the new common state beside it. An unchanged slice keeps its identity. */
export function reduce(state: WaveState, action: WaveAction): WaveState {
  const common = reduceCommon(state, action);
  const digital = reduceDigital(state.digital, action, common);
  const analog = reduceAnalog(state.analog, action, common);
  const measure = reduceMeasure(state.measure, action);
  if (common === state && digital === state.digital && analog === state.analog && measure === state.measure) return state;
  return { ...common, digital, analog, measure };
}

export interface WaveStore {
  getState(): WaveState;
  dispatch(action: WaveAction): void;
  subscribe(listener: () => void): () => void;
}

export function createWaveStore(mode: "digital" | "analog" = "digital"): WaveStore {
  let state = initialState(mode);
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    dispatch(action) {
      const next = reduce(state, action);
      if (next === state) return;
      state = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/**
 * Reads a part of the state. The selector runs once per state object (so two calls on one state return the same value, as
 * `useSyncExternalStore` requires); a selector that returns a part of the state, never a fresh object, re-renders only when
 * that part changes.
 */
export function useWaveSelector<T>(store: WaveStore, selector: (state: WaveState) => T): T {
  const memo = useRef<{ state: WaveState; selector: (state: WaveState) => T; value: T } | null>(null);
  const getSnapshot = useCallback((): T => {
    const state = store.getState();
    const last = memo.current;
    if (last && last.state === state && last.selector === selector) return last.value;
    const value = selector(state);
    memo.current = { state, selector, value: last && Object.is(last.value, value) ? last.value : value };
    return memo.current.value;
  }, [store, selector]);
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}
