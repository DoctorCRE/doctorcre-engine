import { dealsSaveToEngine, resolveDealroomBoot } from "./boot-mode.ts";
import type { CallModeClient, CallModeController } from "./call-mode.ts";
import { CALL_MODE_STATES, CALL_MODE_URL, requestCompanion } from "./post-call-client.ts";
import { privateSession } from "./private-session.ts";

type CallControl = {
  hidden: boolean;
  disabled?: boolean;
  textContent: string | null;
  onclick?: (() => void) | null;
  focus?: () => void;
};

type CallModeRoot =
  | Document
  | {
      getElementById(id: string): CallControl | null;
      defaultView?: Document["defaultView"];
      body?: HTMLElement | null;
      activeElement?: Element | null;
      createElement?: Document["createElement"];
    };

type DealSummary = { id: string; name?: string | undefined };

export type GlobalCallModeOpenOptions = {
  session?: string | undefined;
  signal?: AbortSignal | undefined;
  [key: string]: unknown;
};

export type GlobalCallModeHandle = {
  checkEligibility(): Promise<boolean>;
  handleClick(target: EventTarget | null): Promise<boolean>;
  dispose(): void;
  open(options?: GlobalCallModeOpenOptions): Promise<boolean>;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const isDealSummary = (value: unknown): value is DealSummary => isRecord(value) && typeof value.id === "string";

const isDocument = (root: CallModeRoot): root is Document => "documentElement" in root && "createElement" in root;

const mounted = new WeakMap<object, GlobalCallModeHandle>();
const DIALOG =
  '<dialog id="callModeDialog" class="dialog call-mode-dialog" aria-labelledby="callModeTitle">\n    <article>\n      <header>\n        <div><p class="eyebrow">Calls</p><h2 id="callModeTitle">Call Mode</h2></div>\n        <button type="button" class="icon-button" id="callModeClose" aria-label="Close Call Mode">×</button>\n      </header>\n      <div class="call-mode-stage" id="callModeStage">\n        <div class="recording-orb" aria-hidden="true">●</div>\n        <p class="call-mode-state" id="callModeState">Ready to record</p>\n        <time class="call-mode-timer" id="callModeTimer" aria-live="polite">Ready</time>\n        \n        <p class="call-mode-speakers" id="callModeSpeakers" hidden></p>\n      </div>\n      <div class="call-mode-actions">\n        <label class="call-mode-consent" id="callModeConsentRow">\n          <input type="checkbox" id="callModeConsent">\n          <span>Everyone on this call agreed to recording and a recap.</span>\n        </label>\n        <div class="call-mode-starts" id="callModeStarts">\n          <button type="button" class="primary" data-call-mode-start="weekly_deal_call">Start weekly deal call</button>\n          <button type="button" class="secondary" data-call-mode-start="other_call">Start another call</button>\n        </div>\n        <button type="button" class="danger" id="callModeStop" hidden>Stop and process</button>\n        \n      </div>\n      <p class="call-mode-permission" id="callModePermission" hidden></p>\n      <section class="post-call" id="postCallPanel" aria-labelledby="postCallTitle" hidden>\n        <header class="post-call-heading">\n          <div><p class="eyebrow">Weekly call follow-through</p><h3 id="postCallTitle">Post-call report</h3></div>\n          <button type="button" class="text-button post-call-refresh" id="postCallRefresh" aria-label="Refresh" title="Refresh"><svg class="app-shell-icon app-refresh-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg></button>\n        </header>\n        <div class="post-call-status" id="postCallStatus" role="status" aria-live="polite"></div>\n        <div class="call-outcomes" id="postCallOutcomes" hidden></div><div class="post-call-report" id="postCallReport"></div>\n      </section>\n      <footer class="call-mode-footer"><a href="http://127.0.0.1:4682/" target="_blank" rel="noopener" id="callModeStandalone">Open standalone local controller</a></footer>\n    </article>\n  </dialog>';

/**
 * The optional recorder is contacted only after a partner asks to connect.
 * The dialog and controller are built when a partner first opens Call Mode.
 */
export async function mountGlobalCallMode(root: CallModeRoot = document): Promise<GlobalCallModeHandle> {
  const existing = mounted.get(root);
  if (existing) return existing;
  const boot = resolveDealroomBoot(globalThis.location);
  const $ = (id: string) => root.getElementById(id);
  let built: Promise<{ load(options: GlobalCallModeOpenOptions): Promise<string | null> } | null> | undefined;
  let call: CallModeController | undefined;
  let client: (CallModeClient & { getBoard(options: { workspace: string }): Promise<unknown> }) | undefined;
  let probing: Promise<boolean> | null | undefined;
  const lifetime = new AbortController();
  const { signal } = lifetime;

  const show = (state: "unknown" | "checking" | "available" | "unavailable"): boolean => {
    const button = $("callModeButton");
    const availability = $("callModeAvailability");
    const retry = $("callModeRetry");
    if (!button || !availability || !retry) return false;
    const eligible = state === "available";
    button.hidden = !eligible;
    availability.hidden = eligible;
    availability.textContent = state === "unknown" ? "Not connected" : state === "checking" ? "Checking…" : "Offline";
    retry.hidden = eligible;
    if ("disabled" in retry) retry.disabled = state === "checking";
    return true;
  };

  const probe = (): Promise<boolean> => {
    if (signal.aborted) return Promise.resolve(false);
    if (!probing) {
      probing = (async () => {
        show("checking");
        try {
          const payload = await requestCompanion(
            `${CALL_MODE_URL}/api/state`,
            { method: "GET", targetAddressSpace: "loopback" },
            { timeoutMs: 1200 },
          );
          if (signal.aborted) return false;
          if (typeof payload.state !== "string" || !CALL_MODE_STATES.includes(payload.state)) {
            throw new Error("Unrecognised recorder state");
          }
          if (!show("available")) return false;
          // A call in progress needs the toolbar timer, so only then is the controller built early.
          if (payload.state === "recording") {
            await build();
            return signal.aborted || !call ? false : await call.checkEligibility();
          }
          return true;
        } catch {
          if (!signal.aborted) show("unavailable");
          return false;
        } finally {
          probing = null;
        }
      })();
    }
    return probing;
  };

  const build = () => {
    if (!built) {
      built = (async () => {
        const [{ createCallMode }, { createClient }, { createPostCallClient }] = await Promise.all([
          import("./call-mode.ts"),
          import("./client.ts"),
          import("./post-call-review-client.ts"),
        ]);
        if (signal.aborted || !$("callModeButton") || !isDocument(root)) return null;
        const host = root.createElement("div");
        host.innerHTML = DIALOG;
        root.body.append(host);
        let deals: DealSummary[] = [];
        let contextError: string | null = null;
        const controller = createCallMode({
          root,
          client: () => client,
          postCallClient: createPostCallClient(),
          agendaDeals: () => {
            if (contextError) throw new Error(contextError);
            return deals;
          },
          scope: () => ({ workspace_kind: "all" }),
          dealName: (id) => deals.find((deal) => deal.id === id)?.name,
          toast: (message) => {
            const node = $("callModePermission");
            if (!node) return;
            node.hidden = false;
            node.textContent = message;
          },
          onConfirmed: () => {},
        });
        call = controller;
        host.addEventListener("click", (event) => controller.handleClick(event.target));
        const stopButton = $("callModeStop");
        if (stopButton) stopButton.onclick = () => controller.stop();
        const refreshButton = $("postCallRefresh");
        if (refreshButton) refreshButton.onclick = () => controller.refreshPostCall();
        return {
          async load(options: GlobalCallModeOpenOptions): Promise<string | null> {
            const engineSaves = dealsSaveToEngine(root);
            if (engineSaves && !privateSession()?.engineSignIn) return null;
            // createClient returns LiveClient | FixtureClient; both satisfy CallClient at runtime.
            client ||= (await createClient(boot.mode, { ...boot.options })) as NonNullable<typeof client>;
            if (engineSaves || options.session) return null;
            try {
              const board = await client.getBoard({ workspace: "all" });
              if (!isRecord(board) || !Array.isArray(board.deals)) throw new Error("Invalid board");
              deals = board.deals.filter(isDealSummary);
              contextError = null;
            } catch {
              deals = [];
              contextError = "Weekly call context unavailable. Reopen Call Mode to retry loading deals.";
            }
            return contextError;
          },
        };
      })();
    }
    return built;
  };

  let opening = false;
  const mountedCall: GlobalCallModeHandle = {
    checkEligibility: () => (signal.aborted ? Promise.resolve(false) : call ? call.checkEligibility() : probe()),
    async handleClick(target) {
      if (signal.aborted) return false;
      if (call) return Boolean(await call.handleClick(target));
      const retry =
        target && typeof target === "object" && "closest" in target && typeof target.closest === "function"
          ? target.closest("#callModeRetry")
          : null;
      if (!retry) return false;
      const hadFocus = root.activeElement === retry;
      if ((await probe()) && hadFocus && (root.activeElement === retry || root.activeElement === root.body)) {
        $("callModeButton")?.focus?.();
      }
      return true;
    },
    dispose() {
      lifetime.abort();
      root.defaultView?.removeEventListener("doctorcre-session-invalidated", mountedCall.dispose);
      call?.dispose?.();
    },
    async open(options = {}) {
      if (signal.aborted || opening || options.signal?.aborted) return false;
      opening = true;
      try {
        const context = await build();
        if (signal.aborted || !context || !call) return false;
        const eligible = await call.checkEligibility();
        if (signal.aborted || !eligible || options.signal?.aborted) return false;
        const contextError = await context.load(options);
        if (signal.aborted || options.signal?.aborted) return false;
        const opened = await call.open({
          ...options,
          signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
        });
        if (signal.aborted) return false;
        if (contextError) {
          const notice = $("callModePermission");
          if (notice) {
            notice.hidden = false;
            notice.textContent = contextError;
          }
        }
        return opened;
      } finally {
        opening = false;
      }
    },
  };
  mounted.set(root, mountedCall);
  root.defaultView?.addEventListener("doctorcre-session-invalidated", mountedCall.dispose, { once: true });
  show("unknown");
  return mountedCall;
}
