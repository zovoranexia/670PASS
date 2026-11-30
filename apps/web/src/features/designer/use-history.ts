import { useCallback, useRef, useState } from 'react';

const LIMIT = 100;
const COALESCE_MS = 700;

/**
 * Undo / redo over an immutable value. Rapid consecutive updates sharing a `coalesce` key (typing in
 * a field, dragging a slider, nudging with arrow keys) collapse into one history step.
 */
export function useHistory<T>(initial: T | (() => T)) {
  const [present, setPresent] = useState<T>(initial);
  const past = useRef<T[]>([]);
  const future = useRef<T[]>([]);
  const lastKey = useRef<{ key: string; at: number } | null>(null);
  const [, bump] = useState(0);
  const presentRef = useRef(present);
  presentRef.current = present;

  const update = useCallback((fn: (current: T) => T, options: { coalesce?: string } = {}) => {
    const current = presentRef.current;
    const next = fn(current);
    if (Object.is(next, current)) return;
    const now = Date.now();
    const sameRun =
      options.coalesce &&
      lastKey.current?.key === options.coalesce &&
      now - lastKey.current.at < COALESCE_MS;
    if (!sameRun) {
      past.current.push(current);
      if (past.current.length > LIMIT) past.current.shift();
    }
    lastKey.current = options.coalesce ? { key: options.coalesce, at: now } : null;
    future.current = [];
    presentRef.current = next;
    setPresent(next);
    bump((n) => n + 1);
  }, []);

  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (prev === undefined) return;
    future.current.push(presentRef.current);
    lastKey.current = null;
    presentRef.current = prev;
    setPresent(prev);
    bump((n) => n + 1);
  }, []);

  const redo = useCallback(() => {
    const next = future.current.pop();
    if (next === undefined) return;
    past.current.push(presentRef.current);
    lastKey.current = null;
    presentRef.current = next;
    setPresent(next);
    bump((n) => n + 1);
  }, []);

  /** Replace the value and clear history (after loading / saving). */
  const reset = useCallback((value: T) => {
    past.current = [];
    future.current = [];
    lastKey.current = null;
    presentRef.current = value;
    setPresent(value);
    bump((n) => n + 1);
  }, []);

  return {
    state: present,
    update,
    undo,
    redo,
    reset,
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
  };
}
