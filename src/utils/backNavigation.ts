import { useEffect, useRef } from 'react';

export type BackHandler = () => boolean | void;

interface RegistryEntry {
  id: number;
  priority: number;
  handler: BackHandler;
}

let nextId = 1;
const registry: RegistryEntry[] = [];

/**
 * Registers a hardware back-button handler with a priority (higher runs first).
 * Return an unregister function to clean up on unmount or close.
 * Returning `false` from a handler passes control down to lower-priority handlers.
 */
export function registerBackHandler(priority: number, handler: BackHandler): () => void {
  const id = nextId++;
  registry.push({ id, priority, handler });
  return () => {
    const idx = registry.findIndex((entry) => entry.id === id);
    if (idx !== -1) registry.splice(idx, 1);
  };
}

/**
 * Dispatches a back action across registered handlers from highest to lowest priority
 * (LIFO tie-breaker for equal priority). Returns true if handled.
 */
export function dispatchBackNavigation(): boolean {
  const ordered = [...registry].sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return b.id - a.id;
  });

  for (const entry of ordered) {
    try {
      const result = entry.handler();
      if (result !== false) {
        return true;
      }
    } catch {
      // Never let a faulty handler break back navigation
    }
  }
  return false;
}

/**
 * React hook wrapping registerBackHandler with a stable ref so handlers
 * never re-register on every render.
 */
export function useBackHandler(active: boolean, priority: number, handler: BackHandler): void {
  const handlerRef = useRef<BackHandler>(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!active) return;
    return registerBackHandler(priority, () => handlerRef.current());
  }, [active, priority]);
}
