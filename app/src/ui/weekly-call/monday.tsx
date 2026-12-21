import { weeklyUpdateRef } from "../home/doc-work-client.ts";
import { WeeklyEmailReview } from "../home/weekly-email.tsx";
import { type CallPresence, joinWeeklyCall, mountLiveRefresh } from "../live-channel.ts";
import { createWeeklyCallClient, type PartnerSlug, type WeeklyCallSnapshot } from "./client.ts";
import type { WeeklyEmailSlot } from "./coverage.tsx";
import { mountPeerPointers, samplePointer } from "./pointer.ts";
import { type RecorderUiStatus, WeeklyCallRecorder } from "./recorder.tsx";
import type { WeeklyCallPeer } from "./selection.ts";
import {
  mountWeeklyCallWorkspace,
  type WeeklyMondayBridge,
  type WeeklyPresenceSlot,
  type WeeklyRecordingSlot,
} from "./workspace.tsx";

export type WeeklyMondaySession = {
  readonly viewer: PartnerSlug;
  readonly csrfToken: string;
  readonly readOnly: boolean;
  readonly fetch: (path: string, init?: RequestInit) => Promise<Response>;
};

export type WeeklyMondayOptions = {
  readonly weekOf: string;
  readonly session: WeeklyMondaySession;
};

export type MountedWeeklyMonday = {
  bridge(next: WeeklyMondayBridge): void;
  unmount(): void;
};

function emailSlot(session: WeeklyMondaySession): WeeklyEmailSlot {
  return {
    renderCopy({ callId, dealId, copy, onUpdated }) {
      const weekly = weeklyUpdateRef.safeParse({
        ...copy,
        call_id: callId,
        deal_id: dealId,
        skipped: copy.state === "skipped",
      });
      if (!weekly.success) return <p role="status">Doc is still writing this email.</p>;
      return (
        <WeeklyEmailReview
          weekly={weekly.data}
          actor={session.viewer}
          readOnly={session.readOnly}
          request={session.fetch}
          onApproved={onUpdated}
          onSkipped={onUpdated}
        />
      );
    },
  };
}

function isActiveCaptureStatus(status: RecorderUiStatus): boolean {
  return status === "checking" || status === "recording" || status === "uploading";
}

function recordingSlot(
  session: WeeklyMondaySession,
  onStatusChange: (status: RecorderUiStatus) => void,
): WeeklyRecordingSlot {
  return {
    state: "idle",
    renderControls: ({ callId, phase, onInputChanged }) =>
      callId &&
      !session.readOnly && (
        <WeeklyCallRecorder
          callId={callId}
          csrfToken={session.csrfToken}
          callEnded={phase !== "together"}
          uploaderOptions={{ fetchImpl: session.fetch }}
          onSealed={onInputChanged}
          onStatusChange={onStatusChange}
        />
      ),
  };
}

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>) {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

// The Monday page's weekly call: one shared socket for presence and refresh, the recorder and the saved email.
export function mountWeeklyCallMonday(
  host: HTMLElement,
  { weekOf, session }: WeeklyMondayOptions,
  onCallRoster: (dealIds: ReadonlySet<string>) => void,
  onCaptureActive?: (active: boolean) => void,
): MountedWeeklyMonday {
  const doc = host.ownerDocument;
  const pointers = mountPeerPointers(host);
  let call: ReturnType<typeof joinWeeklyCall> | null = null;
  let callId: string | null = null;
  let reportedRoster: ReadonlySet<string> = new Set();
  let reportedCaptureActive = false;

  function reportRoster(next: ReadonlySet<string>) {
    if (sameIds(reportedRoster, next)) return;
    reportedRoster = next;
    onCallRoster(next);
  }

  function reportCaptureActive(next: boolean) {
    if (reportedCaptureActive === next) return;
    reportedCaptureActive = next;
    onCaptureActive?.(next);
  }

  const presence = (peers: readonly WeeklyCallPeer[]): WeeklyPresenceSlot => ({
    peers,
    connected: callId !== null,
    onFocusChange: (dealId, field) => call?.focus(dealId, field),
  });
  const workspace = mountWeeklyCallWorkspace(host, {
    weekOf,
    viewer: session.viewer,
    readOnly: session.readOnly,
    client: createWeeklyCallClient(session.fetch),
    presenceSlot: presence([]),
    recordingSlot: recordingSlot(session, (status) => reportCaptureActive(isActiveCaptureStatus(status))),
    emailSlot: emailSlot(session),
    onSnapshotChange: follow,
  });

  function show({ peers, pointers: spots }: CallPresence) {
    workspace.update({ presenceSlot: presence(peers) });
    pointers.paint(spots);
  }
  function follow(snapshot: WeeklyCallSnapshot | null) {
    reportRoster(new Set(snapshot ? snapshot.roster.filter((deal) => deal.active).map((deal) => deal.id) : []));
    const live = snapshot?.call.ended_at === null ? snapshot.call.id : null;
    if (live === callId) return;
    call?.leave();
    callId = live;
    call = live ? joinWeeklyCall(doc, live, show) : null;
    show({ peers: [], pointers: [] });
  }

  const motion = new AbortController();
  host.addEventListener("pointermove", (event) => call?.move(samplePointer(host, event)), motion);
  host.addEventListener("pointerleave", () => call?.move(null), motion);
  const stopRefresh = mountLiveRefresh(doc, ["weekly-call"], (notice) =>
    workspace.notifyLive(notice ?? { topic: "weekly_call" }),
  );

  return {
    bridge(next) {
      workspace.update({ mondayBridge: next });
    },
    unmount() {
      stopRefresh();
      motion.abort();
      call?.leave();
      pointers.dispose();
      workspace.unmount();
      reportCaptureActive(false);
      reportRoster(new Set());
    },
  };
}
