export function refreshWhileVisible(
  refresh: (signal: AbortSignal) => Promise<void> | Promise<"stop" | undefined>,
  {
    immediate = true,
    resumeImmediately = immediate,
    delay = () => 5000,
  }: { immediate?: boolean; resumeImmediately?: boolean; delay?: (visibleMs: number) => number } = {},
) {
  let controller: AbortController | undefined;
  let timer: number | undefined;

  function stop() {
    window.clearTimeout(timer);
    controller?.abort();
    controller = undefined;
  }

  function syncVisibility(readNow: boolean) {
    if (document.visibilityState !== "visible") {
      stop();
      return;
    }
    if (controller) return;
    controller = new AbortController();
    const { signal } = controller;
    const visibleSince = performance.now();
    async function read() {
      if (signal.aborted || document.visibilityState !== "visible") return;
      const result = await refresh(signal);
      if (!signal.aborted && result !== "stop") schedule();
    }
    function schedule() {
      // eslint-disable-next-line no-restricted-syntax -- One pending timeout per visible view, cleared on hide or unmount.
      timer = window.setTimeout(read, delay(performance.now() - visibleSince));
    }
    if (readNow) void read();
    else schedule();
  }

  const onVisibility = () => syncVisibility(resumeImmediately);
  // eslint-disable-next-line no-restricted-syntax -- Visible view owns one read at a time, aborted on hide or unmount.
  document.addEventListener("visibilitychange", onVisibility);
  syncVisibility(immediate);
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    stop();
  };
}
