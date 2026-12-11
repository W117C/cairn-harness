/** Paint the first fragment immediately and group subsequent fragments until the next frame. */
export function createAssistantDeltaBatch<T>({
  activeView, schedule, cancel, commit,
}: {
  activeView: () => string | null;
  schedule: (callback: () => void) => number;
  cancel: (frame: number) => void;
  commit: (view: string, events: readonly T[]) => void;
}) {
  let pending: { view: string; frame: number; events: T[] } | null = null;

  function flush(): void {
    const batch = pending;
    if (batch === null) return;
    pending = null;
    cancel(batch.frame);
    if (batch.events.length > 0 && batch.view === activeView()) commit(batch.view, batch.events);
  }

  return {
    push(event: T): void {
      const view = activeView();
      if (view === null) return;
      if (pending?.view === view) {
        pending.events.push(event);
        return;
      }
      flush();
      pending = { view, frame: schedule(flush), events: [] };
      commit(view, [event]);
    },
    flush,
  };
}
