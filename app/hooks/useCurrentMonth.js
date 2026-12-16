import { useSyncExternalStore } from "react";

function monthStart() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
}

function subscribe(update) {
  let timer;
  function schedule() {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    // A full month can exceed the maximum setTimeout delay.
    timer = window.setTimeout(() => {
      update();
      schedule();
    }, Math.min(next - now, 2_147_483_647));
  }
  schedule();
  return () => window.clearTimeout(timer);
}

// The pre-rendered page may be served a month or more after it was built.
export default function useCurrentMonth() {
  const stamp = useSyncExternalStore(subscribe, monthStart, () => null);
  return stamp === null ? null : new Date(stamp);
}
