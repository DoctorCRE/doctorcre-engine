import { leadSaveBody } from "./engine-wire.ts";

export type JsonObject = Record<string, unknown>;
// A tools/call request body, read without trusting its shape.
export type ToolCall = { id: unknown; name: unknown; arguments: unknown };
export type SaveCall = ToolCall & { name: string; arguments: JsonObject };
export type EngineSave = { path: string; body: JsonObject };

export type AnswerOptions = {
  body?: unknown;
  rawClientError?: boolean;
  uncertainServerError?: boolean;
  mapReceipt?: (receipt: JsonObject) => JsonObject;
};

type McpSaveReplies = {
  json: (body: unknown, status?: number) => Response;
  mcpReply: (call: ToolCall, response: Response, text: string, isError: boolean) => Response;
  saveRefusal: (call: ToolCall, error: string, hint: string) => Response;
  unavailable: () => Response;
};

export type McpSaveRoutes<Env> = McpSaveReplies & {
  nextDealSave: (verb: string, args: JsonObject) => EngineSave | null;
  sendEngineSave: (request: Request, env: Env, path: string, body: JsonObject) => Promise<Response | null>;
  engineAnswer: (
    request: Request,
    env: Env,
    call: SaveCall,
    save: { path: string },
    options?: AnswerOptions,
  ) => Promise<Response>;
};

export const isString = (value: unknown): value is string => typeof value === "string";
export const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export const isVersion = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
export const isUuid = (value: unknown): value is string =>
  isString(value) && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

export const isCalendarAnswer = (verb: string, args: unknown) =>
  verb === "answer-board-question" && isObject(args) && args.board_id === "calendar-agenda";

// A missing verb misses every lookup below, as an unknown one does.
export function effectiveMcpVerb({ name, arguments: supplied }: ToolCall) {
  const wrapped = name === "call-verb";
  const verb = wrapped ? (isObject(supplied) ? supplied.verb : undefined) : name;
  let args: unknown = wrapped ? (isObject(supplied) ? supplied.args : undefined) : supplied;
  if (wrapped && isString(args)) {
    try {
      args = JSON.parse(args);
    } catch {
      args = null;
    }
  }
  return { verb: isString(verb) ? verb : "", args };
}

// New-schema receipts are separate from the legacy tool receipts.
const CUTOVER_SAVES = new Set([
  "patch-deal-field",
  "update-deal",
  "set-next-step",
  "complete-deal-item",
  "record-deal-item",
  "add-deal-note",
  "new-deal",
  "set-market-agent",
  "add-critical-date",
  "remove-deal-participant",
  "confirm-critical-date",
  "resolve-critical-date",
  "instruct-deal-item",
  "revert-deal-field",
  "resolve-conflict",
  "undo-invoice-close",
  "undo-automatic-phase-move",
  "create-national-account",
  "set-national-account-owner",
  "create-national-market-deal",
]);

const LEGACY_HOME_MARKS = new Set(["snooze-home-inbox", "settle-home-inbox", "unsettle-home-inbox"]);
const HOME_WRITES = new Map([
  ["end-engine-home-step", ["next-steps", "end"]],
  ["reopen-engine-home-step", ["next-steps", "reopen"]],
  ["decide-engine-home-proposal", ["proposals", "decision"]],
  ["edit-engine-home-draft", ["reply-drafts", "edit"]],
  ["dismiss-engine-home-draft", ["reply-drafts", "dismissal"]],
  ["submit-engine-home-draft", ["reply-drafts", "submission"]],
  ["retry-engine-home-draft", ["reply-drafts", "retry"]],
]);

const DEAL_CREATE_REFUSALS = new Map<unknown, string>([
  ["deal_party_party_id_fkey", "Choose an existing client."],
  ["deal_party_client_is_a_client", "Choose an existing client."],
  ["deal_market_id_fkey", "Choose an existing market."],
  ["deal_renewal_names_lease", "Choose an existing lease to renew."],
  ["deal_renews_lease_id_fkey", "Choose an existing lease to renew."],
  ["deal_name_exists", "A deal with this name already exists."],
  ["not_a_prospect", "This person or company is no longer a prospect."],
  ["lead_or_client_how_found", "Record how you found this person or company before using them as a client."],
  [
    "location_not_in_account",
    "This location is no longer in the account. Reopen Add market deal to choose a location.",
  ],
  ["location_name_exists", "Choose the existing location with that name."],
]);

const refusalRule = (body: JsonObject) => (body.error === "database_refused_the_statement" ? body.rule : body.error);

function dealPeopleAndDateHint(name: string, body: JsonObject) {
  const rule = refusalRule(body);
  switch (rule) {
    case "deal_party_pkey":
      return "This person or company already has that role on the deal.";
    case "deal_party_party_id_fkey":
      return "Choose an existing person or company.";
    case "deal_party_role_fkey":
      return "Choose a role for this person or company.";
    case "critical_date_status_moves":
      return "This date cannot be marked that way.";
    case "invalid_field_value":
    case "missing_required":
      if (name === "add-critical-date") return "Enter a valid date and where it came from.";
      if (name === "resolve-critical-date") return "Choose how to mark this date and enter a reason.";
      break;
    case "not_found":
      if (name === "remove-deal-participant") return "That person or company is no longer in that role on the deal.";
      if (name.endsWith("-critical-date") && name !== "add-critical-date") return "That date is no longer on the deal.";
      break;
    case "version_conflict":
      if (name === "confirm-critical-date" || name === "resolve-critical-date")
        return "Reload the deal to see the current state of this date.";
      return "Reload the deal before saving again.";
  }
  return null;
}

type CutoverRequest = {
  name: string;
  args: JsonObject;
  marketDeal: boolean;
  creating: boolean;
  accountSave: boolean;
  undoesPhase: boolean;
};

function cutoverRequest({ name, arguments: args }: SaveCall): CutoverRequest {
  const marketDeal = name === "create-national-market-deal";
  return {
    name,
    args,
    marketDeal,
    creating: name === "new-deal" || marketDeal,
    accountSave: name === "create-national-account" || name === "set-national-account-owner",
    undoesPhase: name === "undo-automatic-phase-move",
  };
}

function staleCutoverRefusal(
  call: SaveCall,
  cutover: CutoverRequest,
  fromNext: boolean,
  saveRefusal: McpSaveReplies["saveRefusal"],
) {
  const { name, args, creating, accountSave, undoesPhase } = cutover;
  if (undoesPhase && !fromNext) return saveRefusal(call, "version_conflict", "Reload Deals before using Undo.");
  if (creating && !fromNext) return saveRefusal(call, "reload_deals", "Reload Deals before adding a deal.");
  if (accountSave && !fromNext) return saveRefusal(call, "reload_deals", "Reload Deals before saving the account.");
  if (name === "complete-deal-item" && !isVersion(args.base_version))
    return saveRefusal(call, "version_conflict", "Reload the item before marking it done.");
  return null;
}

function accountRefusalHint(name: string, args: JsonObject, body: JsonObject) {
  if (body.error === "version_conflict") return "This account changed. Reload Deals before saving the owner.";
  if (body.error === "already_national_account") return "This company is already a national account.";
  if (body.error === "not_found")
    return args.company_id
      ? "That company is no longer available. Choose another company or edit the account details."
      : "This account is no longer available.";
  return name === "set-national-account-owner"
    ? "Choose Joe or Dell as the owner."
    : "Check the company name and choose Joe or Dell as the owner.";
}

function dealChangeRefusalHint(name: string, body: JsonObject) {
  const invalidClosingDate =
    name === "update-deal" &&
    body.error === "invalid_field_value" &&
    Array.isArray(body.fields) &&
    body.fields.length === 1 &&
    body.fields[0] === "phase";
  if (invalidClosingDate) return "Choose a closing date between the day the deal reached its current phase and today.";
  if (name === "set-market-agent" || name === "remove-deal-participant" || name.endsWith("-critical-date"))
    return dealPeopleAndDateHint(name, body) ?? "Review the deal and try saving again.";
  if (
    ["undo-invoice-close", "undo-automatic-phase-move"].includes(name) &&
    typeof body.hint === "string" &&
    body.hint.trim()
  )
    return body.hint;
  if (body.error === "version_conflict" && name === "complete-deal-item")
    return "This item changed while it was open. Reload it before marking it done.";
  if (body.error === "version_conflict")
    return name === "set-next-step"
      ? "The next step changed. Review it before saving again."
      : "This deal changed. Reload the deal before saving.";
  if (body.error === "invoice_already_paid") return "The invoice has been paid, so the close cannot be undone.";
  if (body.error === "step_ended") return "This step was already closed. Reload the deal to see its current steps.";
  return "The change could not be saved. Review the deal and try again.";
}

function cutoverRefusalHint({ name, args, marketDeal, creating, accountSave }: CutoverRequest, body: JsonObject) {
  if (accountSave) return accountRefusalHint(name, args, body);
  const badMarketAgent =
    marketDeal &&
    body.error === "invalid_field_value" &&
    Array.isArray(body.fields) &&
    body.fields.includes("market_agent_id");
  if (badMarketAgent) return "Choose an existing person as the market agent.";
  if (marketDeal && body.error === "not_found") return "This national account is no longer available.";
  if (creating) return DEAL_CREATE_REFUSALS.get(refusalRule(body)) ?? "Check the deal details and try again.";
  return dealChangeRefusalHint(name, body);
}

function cutoverRefusal(
  call: SaveCall,
  cutover: CutoverRequest,
  response: Response,
  body: JsonObject,
  { mcpReply, saveRefusal }: Pick<McpSaveReplies, "mcpReply" | "saveRefusal">,
) {
  const { name, args, creating, undoesPhase } = cutover;
  if (
    undoesPhase &&
    body.error === "version_conflict" &&
    body.hint === "Undo would return this deal to Closed deals or Lost deals."
  ) {
    return saveRefusal(call, "undo_returns_to_ended_deals", body.hint);
  }
  if (
    name === "create-national-account" &&
    body.error === "account_name_exists" &&
    !args.force_new &&
    !args.company_id
  ) {
    return mcpReply(
      call,
      response,
      JSON.stringify({
        needs_confirm: true,
        candidates: body.candidates,
        hint: "This name is already on file. Choose a company below or confirm that you want to add a separate company.",
      }),
      false,
    );
  }
  if (name === "undo-invoice-close" && body.rule === "invoice_email_undo_current") body.error = "version_conflict";
  if (creating && args.seen_lease_version_id && body.error === "version_conflict")
    return saveRefusal(call, "version_conflict", "The lease or renewal changed. Refresh Renewals in Clients.");
  return mcpReply(call, response, JSON.stringify({ ...body, hint: cutoverRefusalHint(cutover, body) }), true);
}

function accountSaved(name: string, args: JsonObject, body: JsonObject) {
  return (
    isUuid(body.account_client_id) &&
    body.owner === args.owner &&
    (name === "create-national-account"
      ? !args.company_id || body.account_client_id === args.company_id
      : body.account_client_id === args.account_client_id)
  );
}

function criticalDateSaved(name: string, args: JsonObject, body: JsonObject) {
  return (
    isUuid(body.critical_date_id) &&
    (name === "add-critical-date" || body.critical_date_id === args.critical_date_id) &&
    body.status === (name === "resolve-critical-date" ? args.resolution : "open")
  );
}

// The Engine receipt names the record the save asked for.
function cutoverSaved(
  { name, args, creating, accountSave, undoesPhase }: CutoverRequest,
  save: EngineSave,
  body: JsonObject,
) {
  if (accountSave) return accountSaved(name, args, body);
  if (creating) return isUuid(body.deal_id) && isVersion(body.change_id);
  if (undoesPhase) return body.deal_id === args.deal && isString(body.phase) && isString(body.phase_changed_at);
  if (name === "undo-invoice-close") return body.invoice_id === args.invoice_id && body.status === "undone";
  if (save.path.endsWith("/changes")) return body.deal_id === args.deal;
  if (save.body.party_id)
    return body.deal_id === args.deal && body.party_id === save.body.party_id && body.role === save.body.role;
  if (name.endsWith("-critical-date")) return criticalDateSaved(name, args, body);
  if (save.path.endsWith("/activities")) return isUuid(body.activity_id);
  return isUuid(body.next_step_id);
}

async function cutoverSave<Env>(request: Request, env: Env, call: SaveCall, routes: McpSaveRoutes<Env>) {
  const { nextDealSave, saveRefusal, sendEngineSave, mcpReply, unavailable } = routes;
  const cutover = cutoverRequest(call);
  const { name, args } = cutover;
  const fromNext =
    cutover.creating || cutover.accountSave ? args.next_deal_save === true : isVersion(args.seen_change_id);
  const stale = staleCutoverRefusal(call, cutover, fromNext, saveRefusal);
  if (stale) return stale;
  const save = nextDealSave(name, args);
  if (!save)
    return saveRefusal(
      call,
      "deal_save_unavailable",
      name === "set-market-agent" && fromNext
        ? "Choose an existing person as the market agent."
        : "This change is temporarily unavailable.",
    );
  if (!fromNext) return saveRefusal(call, "version_conflict", "Reload the deal before saving.");
  const response = await sendEngineSave(request, env, save.path, save.body);
  if (!response || response.status >= 500) return unavailable();
  if ([401, 403, 429].includes(response.status)) return response;
  const body: unknown = await response.json().catch(() => null);
  if (!isObject(body)) return unavailable();
  if (!response.ok) return cutoverRefusal(call, cutover, response, body, routes);
  if (!cutoverSaved(cutover, save, body) || body.error) return unavailable();
  return mcpReply(call, response, JSON.stringify({ ...body, ok: true }), false);
}

const LEAD_ACTIONS = new Map<string, Parameters<typeof leadSaveBody>[0]>([
  ["claim-lead", "claim"],
  ["acknowledge-lead-email", "acknowledge_email"],
  ["update-lead", "stage"],
  ["link-lead-client", "link"],
]);

async function routeLeadSave<Env>(
  request: Request,
  env: Env,
  call: SaveCall,
  action: Parameters<typeof leadSaveBody>[0],
  { engineAnswer, saveRefusal }: Pick<McpSaveRoutes<Env>, "engineAnswer" | "saveRefusal">,
) {
  const { lead_id, ...args } = call.arguments;
  const body = leadSaveBody(action, args);
  if (!isUuid(lead_id) || !body) return saveRefusal(call, "invalid_arguments", "Reload Leads.");
  return engineAnswer(
    request,
    env,
    call,
    { path: `/api/engine/leads/${lead_id}/changes` },
    { body, uncertainServerError: true },
  );
}

const DEAL_EMAIL_REFUSALS = new Map<unknown, string>([
  [
    "open_step_exists",
    "You already have an open step on this deal. Finish or change it first, or dismiss this suggestion.",
  ],
  ["database_refused_the_statement", "This email can’t be filed on this deal. Dismiss this suggestion."],
  ["invalid_field_value", "Check the suggestion and any changes you made, or dismiss it."],
  ["version_conflict", "This deal has moved since the suggestion. Dismiss it."],
  ["already_decided", "This suggestion is already gone. Reload the deal to see what remains."],
  ["not_found", "This suggestion is already gone. Reload the deal to see what remains."],
]);

const isSaveCall = (call: ToolCall): call is SaveCall => isString(call.name) && isObject(call.arguments);

async function decideDealEmail<Env>(
  request: Request,
  env: Env,
  call: SaveCall,
  { sendEngineSave, saveRefusal, mcpReply, unavailable }: McpSaveRoutes<Env>,
) {
  const { proposal_id, decision, idempotency_key, edits } = call.arguments;
  if (
    !isUuid(proposal_id) ||
    !isUuid(idempotency_key) ||
    (decision !== "accept" && decision !== "dismiss") ||
    (edits !== undefined && (decision !== "accept" || !isObject(edits)))
  )
    return saveRefusal(call, "invalid_arguments", "Choose a suggestion to review.");
  const response = await sendEngineSave(request, env, `/api/engine/proposals/${proposal_id}/decision`, {
    decision,
    idempotency_key,
    ...(edits !== undefined && { edits }),
  });
  if (!response || response.status >= 500) return unavailable();
  if ([401, 403, 429].includes(response.status)) return response;
  const body: unknown = await response.json().catch(() => null);
  if (!isObject(body)) return unavailable();
  if (!response.ok) {
    const error = isString(body.error) ? body.error : "suggestion_refused";
    const hint =
      DEAL_EMAIL_REFUSALS.get(error) ??
      "This suggestion could not be saved. Review the linked record or dismiss the suggestion.";
    return mcpReply(call, response, JSON.stringify({ ...body, error, hint }), true);
  }
  if (
    body.error ||
    body.proposal_id !== proposal_id ||
    body.status !== (decision === "accept" ? "accepted" : "dismissed")
  )
    return unavailable();
  return mcpReply(call, response, JSON.stringify({ ...body, ok: true }), false);
}

export async function engineSave<Env>(request: Request, env: Env, call: ToolCall, routes: McpSaveRoutes<Env>) {
  const { saveRefusal, engineAnswer } = routes;
  if (!isObject(call.arguments)) {
    if (isString(call.name) && CUTOVER_SAVES.has(call.name))
      return saveRefusal(call, "invalid_arguments", "Reload the deal before saving.");
    return null;
  }
  if (!isSaveCall(call)) return null;
  const leadAction = LEAD_ACTIONS.get(call.name);
  if (leadAction) return routeLeadSave(request, env, call, leadAction, routes);
  if (call.name === "decide-engine-deal-email") return decideDealEmail(request, env, call, routes);
  if (call.name === "save-engine-home-mark") {
    const { action } = call.arguments;
    if (!isString(action) || !["snooze", "unsnooze", "drop", "done", "undo_done"].includes(action))
      return saveRefusal(call, "invalid_arguments", "Refresh Home and choose an available action.");
    return engineAnswer(request, env, call, { path: "/api/engine/home/marks" });
  }
  const homeSave = HOME_WRITES.get(call.name);
  if (homeSave) {
    const { id, ...body } = call.arguments;
    if (!isUuid(id)) return saveRefusal(call, "not_found", "Refresh Home and try again.");
    const [record, action] = homeSave;
    return engineAnswer(
      request,
      env,
      call,
      { path: `/api/engine/${record}/${id}/${action}` },
      { body, rawClientError: record === "proposals" },
    );
  }
  if (call.name === "record-commission-receipt") {
    return engineAnswer(
      request,
      env,
      call,
      { path: "/api/engine/invoices/mark-paid" },
      {
        mapReceipt: (receipt) => ({ ...receipt, engine_receipt: true }),
      },
    );
  }
  return CUTOVER_SAVES.has(call.name) ? cutoverSave(request, env, call, routes) : null;
}

const DEAL_PAGE_HINT = "Open the deal page to work from the current record.";
const HOME_HINT = "Open Home to review the current work.";
const RETIRED_HOME_READS = new Set(["today-triage", "calendar-meeting-prep", "list-email-thread-filings"]);
const TOUR_HINT = "Open Tours on the deal page to view existing tours.";
const MONDAY_HINT = "Open Monday review from Deals.";
const PROSPECTS_HINT = "Open Prospects on the Deals board.";
const DOCUMENTS_HINT = "Open Documents on the deal page.";
const FROZEN_TOOLS = new Map([
  ["start-deal-review", MONDAY_HINT],
  ["review-deal", MONDAY_HINT],
  ["end-deal-review", MONDAY_HINT],
  ["complete-one-action", HOME_HINT],
  ["reopen-one-action", HOME_HINT],
  ["resolve-candidate", HOME_HINT],
  ["resolve-post-call-candidate", HOME_HINT],
  ["review-call-outcome", HOME_HINT],
  ["undo-call-change", HOME_HINT],
  ["snooze-email-proposal", HOME_HINT],
  ["handle-email-proposal", HOME_HINT],
  ["confirm-email-filing", HOME_HINT],
  ["confirm-email-next-step", HOME_HINT],
  ["confirm-email-deal-progress", HOME_HINT],
  ["dismiss-email-proposal", HOME_HINT],
  ["edit-email-draft", HOME_HINT],
  ["submit-email-draft", HOME_HINT],
  ["undo-email-thread-filing", HOME_HINT],
  ["set-notification-preference", "Open Home to see current updates."],
  ["log-activity", DEAL_PAGE_HINT],
  ["set-lead", DEAL_PAGE_HINT],
  ["add-deal-participant", DEAL_PAGE_HINT],
  ["register-client-portal", "Open Client website on the deal page."],
  ["append-tour-selection-cart-version", TOUR_HINT],
  ["save-deal-space-search-v1", DEAL_PAGE_HINT],
  ["run-deal-space-search-v1", DEAL_PAGE_HINT],
  ["record-human-fact", DOCUMENTS_HINT],
  ["set-client-publication", DOCUMENTS_HINT],
  ["resolve-fact-review", DOCUMENTS_HINT],
  ["start-deal-deliverable", DOCUMENTS_HINT],
  ["finalize-deal-deliverable", DOCUMENTS_HINT],
  ["abandon-deal-deliverable", DOCUMENTS_HINT],
  ["set-deal-deliverable-visibility", DOCUMENTS_HINT],
  ["set-prospect-engagement-status", PROSPECTS_HINT],
  ["claim-lead", PROSPECTS_HINT],
  ["approve-lead-draft", HOME_HINT],
  ["update-lead", PROSPECTS_HINT],
  ["link-lead-client", PROSPECTS_HINT],
  ["new-lead", PROSPECTS_HINT],
  ["update-vendor", "Open Vendors to see the current records."],
  ["merge-vendor-rows", "Open Vendors to see the current records."],
  ["record-commission-receipt", "Open Invoices to mark an invoice paid."],
]);

const PARTY_TOOLS = new Map([
  ["new-client", "Open Clients and choose New client."],
  ["add-party", "Open Clients or Vendors and choose New client or New vendor."],
  ["link-parties", "Open the client or vendor and choose Link to someone."],
  ["update-party-contact", "Open the client or vendor and choose Edit."],
  ["new-vendor", "Open Vendors and choose New vendor."],
]);

export function closedRequest(call: ToolCall, { saveRefusal, json }: Pick<McpSaveReplies, "saveRefusal" | "json">) {
  const { verb, args } = effectiveMcpVerb(call);
  if (RETIRED_HOME_READS.has(verb)) return saveRefusal(call, "home_routing_changed", HOME_HINT);
  const calendarAnswer =
    isCalendarAnswer(verb, args) ||
    (verb === "log-activity" && isObject(args) && args.kind === "meeting" && Object.hasOwn(args, "calendar_event_key"));
  if (calendarAnswer)
    return saveRefusal(call, "home_routing_changed", "Refresh Home and answer the question in Today.");
  if (verb === "review-deal-update" || LEGACY_HOME_MARKS.has(verb))
    return saveRefusal(call, "home_routing_changed", "Refresh Home and try again.");
  const hint = PARTY_TOOLS.get(verb) ?? FROZEN_TOOLS.get(verb) ?? (CUTOVER_SAVES.has(verb) ? DEAL_PAGE_HINT : null);
  return hint ? saveRefusal(call, "old_save_closed", hint) : json({ error: "not_available_yet" }, 404);
}
