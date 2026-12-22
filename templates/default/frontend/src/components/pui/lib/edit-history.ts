import { createUndoStack, type UndoStackOptions } from "@ui-sdk/core";

// Editors need the current snapshot to save the caret before leaving it.
// The SDK owns history limits, typing groups and invalidation of redo entries.
export function createEditHistory<T>(initial: T, options: UndoStackOptions) {
  const stack = createUndoStack(initial, options);
  let current = initial;
  function go(next: T | undefined) {
    if (next !== undefined) current = next;
    return next;
  }
  return {
    get current() { return current; },
    seal: stack.seal,
    canUndo: stack.canUndo,
    canRedo: stack.canRedo,
    undo: () => go(stack.undo()),
    redo: () => go(stack.redo()),
    record(next: T, group?: string) {
      stack.record(next, { group });
      current = next;
    },
    reset(next: T) {
      stack.reset(next);
      current = next;
    },
  };
}
