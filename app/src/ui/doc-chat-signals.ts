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

const notice = { title: "Answer ready", options: { body: "Ask Doc", tag: "doc-answer-ready" } };

// Phone browsers show notices only from a service worker; its click opens this chat.
async function showWorkerNotice(chat: string) {
  const worker = navigator.serviceWorker;
  if (!worker) return;
  // Ask Doc opened directly may come before Settings ever registered the worker.
  if (!(await worker.getRegistration("/"))) await worker.register("/sw.js", { scope: "/" });
  const registration = await worker.ready;
  await registration.showNotification(notice.title, {
    ...notice.options,
    data: { destination: `/doc-chats?chat=${encodeURIComponent(chat)}` },
  });
}

// A lock screen can show a notice, so it never carries the chat title, the question or the answer.
function showAnswerNotice(chat: string | null, onOpen: () => void) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    const shown = new Notification(notice.title, notice.options);
    shown.onclick = () => {
      window.focus();
      shown.close();
      onOpen();
    };
  } catch (error) {
    // Those browsers refuse the page constructor with a TypeError.
    if (!(error instanceof TypeError)) reportAppFailure("Could not show the answer notice.", error);
    else if (chat)
      showWorkerNotice(chat).catch((failure: unknown) =>
        reportAppFailure("Could not show the answer notice.", failure),
      );
  }
}

/** Counts answers that finish while the tab is hidden in its title and notices; showing the tab clears them. */
export function useAnswerReadySignal(turns: readonly TurnState[], chat: string | null, onOpen: () => void) {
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
    showAnswerNotice(chat, () => open());
  }, [turns, chat]);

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
  let reading: AbortController | undefined;
  let reads = 0;
  function schedule() {
    window.clearTimeout(timer);
    // A hidden read still in flight when the tab shows would land after the live channel's fresher one.
    if (!document.hidden) reading?.abort();
    if (signal.aborted || !document.hidden || reads >= hiddenReads) return;
    // eslint-disable-next-line no-restricted-syntax -- One pending read while hidden, max 90 reads, cleared when shown or on unmount.
    timer = window.setTimeout(tick, hiddenReadMs);
  }
  async function tick() {
    reads += 1;
    const current = new AbortController();
    reading = current;
    await read(AbortSignal.any([signal, current.signal]));
    if (reading === current) reading = undefined;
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
