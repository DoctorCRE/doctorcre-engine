import { useEffect, useEffectEvent, useRef } from "react";
import { reportAppFailure } from "./failure-report.ts";

type TurnState = { id: string; state: string };

const pendingStates = new Set(["queued", "working", "waiting"]);
const hiddenReadMs = 20_000;
const hiddenReads = 90;

/** Asks once, from the partner's own send, whether Doc may say when an answer is ready. */
export function askToNotifyAnswers() {
  if (!("Notification" in window) || Notification.permission !== "default") return;
  void Notification.requestPermission().catch((error: unknown) =>
    reportAppFailure("Could not ask to show answer notices.", error),
  );
}

// A lock screen can show a notice, so it never carries the chat title, the question or the answer.
function showAnswerNotice(onOpen: () => void) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    const notice = new Notification("Answer ready", { body: "Ask Doc", tag: "doc-answer-ready" });
    notice.onclick = () => {
      window.focus();
      notice.close();
      onOpen();
    };
  } catch (error) {
    // Phone browsers show notices only from a service worker and refuse the page constructor with a TypeError.
    if (!(error instanceof TypeError)) reportAppFailure("Could not show the answer notice.", error);
  }
}

/** Counts answers that finish while the tab is hidden in its title and notices; showing the tab clears them. */
export function useAnswerReadySignal(turns: readonly TurnState[], onOpen: () => void) {
  const pending = useRef(new Set<string>());
  const unseen = useRef(0);
  const title = useRef("");
  const open = useEffectEvent(onOpen);

  useEffect(() => {
    const finished = turns.filter(({ id, state }) => state === "answered" && pending.current.has(id)).length;
    pending.current = new Set(turns.filter(({ state }) => pendingStates.has(state)).map(({ id }) => id));
    if (!finished || !document.hidden) return;
    if (!unseen.current) title.current = document.title;
    unseen.current += finished;
    document.title = `(${unseen.current}) ${title.current}`;
    showAnswerNotice(() => open());
  }, [turns]);

  useEffect(() => {
    function seen() {
      if (document.hidden || !unseen.current) return;
      unseen.current = 0;
      document.title = title.current;
    }
    // eslint-disable-next-line no-restricted-syntax -- One listener owned by Ask Doc, removed on unmount.
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, []);
}

/** The live channel pauses in a hidden tab, so a running answer is read on a slow timer until the tab shows again. */
export function watchHiddenAnswer(read: (signal: AbortSignal) => Promise<unknown>) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let timer: number | undefined;
  let reads = 0;
  function schedule() {
    window.clearTimeout(timer);
    if (signal.aborted || !document.hidden || reads >= hiddenReads) return;
    // eslint-disable-next-line no-restricted-syntax -- One pending read while hidden, max 90 reads, cleared when shown or on unmount.
    timer = window.setTimeout(tick, hiddenReadMs);
  }
  async function tick() {
    reads += 1;
    await read(signal);
    schedule();
  }
  // eslint-disable-next-line no-restricted-syntax -- One listener per running answer, removed when it settles or on unmount.
  document.addEventListener("visibilitychange", schedule, { signal });
  schedule();
  return () => {
    lifetime.abort();
    window.clearTimeout(timer);
  };
}
