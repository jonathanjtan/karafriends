import { useState } from "react";
import { useLocation } from "react-router";

const remembered = new Map<string, unknown>();

// useState that is still there on coming "back" to the same history entry.
export default function useHistoryState<T>(
  name: string,
  initial: T,
): [T, (value: T) => void] {
  const slot = `${useLocation().key}:${name}`;
  const [value, setValue] = useState<T>(() =>
    remembered.has(slot) ? (remembered.get(slot) as T) : initial,
  );

  return [
    value,
    (next: T) => {
      remembered.set(slot, next);
      setValue(next);
    },
  ];
}
