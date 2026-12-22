import { type InboxItem, object } from "./inbox";

export function fixtureInboxRpc() {
  const make = (
    index: number,
    title: string,
    state: InboxItem["source_state"],
    disposition: "inbox" | "snoozed" = "inbox",
  ): InboxItem => {
    const action_id = `00000000-0000-0000-0000-${String(index).padStart(12, "0")}`;
    return {
      engine_marks: true,
      waiting_version: 0,
      waiting_on: null,
      completed_at: state === "done" ? new Date().toISOString() : null,
      ...(state === "done" && { undo_completion: true as const }),
      context_label: "Demo practice with a long owning deal name",
      due_on: "2026-11-05",
      open_url: "/deals?deal=00000000-0000-0000-0000-000000000001&focus=next-step",
      kind_label: "Task",
      merged_source_ids: [action_id],
      action_id,
      action_version: 7,
      deal_id: "00000000-0000-0000-0000-000000000001",
      item_id: `next_action:${action_id}`,
      title,
      source_type: "next_action",
      source_id: action_id,
      source_version: "7",
      source_state: state,
      activity_at: new Date().toISOString(),
      hold_until: null,
      unseen: state === "done",
      disposition,
      snoozed_until: disposition === "snoozed" ? new Date(Date.now() + 3_600_000).toISOString() : null,
      section:
        disposition !== "inbox" ? disposition : state === "done" ? "done" : state === "working" ? "working" : "inbox",
      base_version: "synthetic:1",
    };
  };
  const items = [
    make(1, "Review the practice tour follow-up", "needs_attention"),
    make(2, "Confirm next steps from the pipeline call", "needs_attention"),
    make(3, "Tour itinerary is ready to review", "done"),
    make(4, "Preparing your market comparison", "working"),
    make(5, "Check in with the demo practice", "needs_attention", "snoozed"),
  ];
  const receipts = new Map<string, unknown>();
  return async (name: string, args: unknown) => {
    if (name === "read-home-inbox-v5")
      return {
        ok: true,
        schema_version: "home-inbox.v5",
        engine_marks: true,
        truncated: false,
        limit: 1000,
        items: structuredClone(items),
        working_collapsed: true,
      };
    if (name === "end-engine-home-step" || name === "reopen-engine-home-step") {
      if (!object(args)) throw Error("Invalid task request");
      const prior = receipts.get(String(args.idempotency_key));
      if (prior) return prior;
      const index = items.findIndex((item) => item.action_id === args.id);
      const item = index >= 0 ? items[index] : undefined;
      if (!item || item.action_version === null || item.action_version !== args.base_version)
        throw Object.assign(Error("This task changed."), { payload: { error: "version_conflict" } });
      const change_id = item.action_version + 1;
      if (name === "end-engine-home-step" && args.resolution === "cancelled") {
        items.splice(index, 1);
        const receipt = { next_step_id: item.action_id, status: "cancelled", change_id };
        receipts.set(String(args.idempotency_key), receipt);
        return receipt;
      }
      const done = name === "end-engine-home-step";
      Object.assign(item, {
        completed_at: done ? new Date().toISOString() : null,
        undo_completion: done ? true : undefined,
        action_version: change_id,
        source_version: String(change_id),
        source_state: done ? "done" : "needs_attention",
        ...(done ? { waiting_on: null, waiting_version: (item.waiting_version || 0) + 1 } : {}),
        section: done ? "done" : item.disposition === "snoozed" ? "snoozed" : "inbox",
        base_version: crypto.randomUUID(),
      });
      const receipt = { next_step_id: item.action_id, status: done ? "done" : "open", change_id };
      receipts.set(String(args.idempotency_key), receipt);
      return receipt;
    }
    if (name === "save-engine-home-mark") {
      if (!object(args)) throw Error("Invalid mark request");
      const prior = receipts.get(String(args.idempotency_key));
      if (prior) return prior;
      const index = items.findIndex((item) => item.item_id === args.item_id);
      const item = index >= 0 ? items[index] : undefined;
      if (!item || item.base_version !== args.base_version)
        throw Object.assign(Error("This card changed."), { payload: { error: "version_conflict" } });
      if (args.action === "drop") {
        items.splice(index, 1);
        const receipt = { ok: true, item_id: item.item_id };
        receipts.set(String(args.idempotency_key), receipt);
        return receipt;
      }
      const previous = {
        disposition: item.disposition === "snoozed" ? "snoozed" : null,
        snoozed_until: item.snoozed_until,
      };
      const snoozed = args.action === "snooze" && typeof args.until === "string";
      const done = args.action === "done";
      const base_version = crypto.randomUUID();
      Object.assign(item, {
        disposition: snoozed ? "snoozed" : "inbox",
        snoozed_until: snoozed ? args.until : null,
        section: snoozed
          ? "snoozed"
          : done || item.source_state === "done"
            ? "done"
            : item.source_state === "working"
              ? "working"
              : "inbox",
        base_version,
      });
      const receipt = { ok: true, item_id: item.item_id, base_version, previous };
      receipts.set(String(args.idempotency_key), receipt);
      return receipt;
    }
    throw Object.assign(Error("Unknown tool"), { payload: { error: "unknown_tool" } });
  };
}
