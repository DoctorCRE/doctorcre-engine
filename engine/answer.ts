import type { Context } from "hono";
import { routePath } from "hono/route";
import { type Expression, sql, type Transaction } from "kysely";
import { failureKind, sqlState } from "./failure.ts";
import { nextPartnerRead } from "./next-connection.ts";
import type { DB as NextDB } from "./next-database.d.ts";
import { type DatabaseEnv, type Reader, readSnapshot } from "./reader.ts";
import { getServerTimingStore, suppressServerTiming } from "./server-timing.ts";

// The hints are the old system's public ones, so a refusal body is exactly
// the error payload it returned.
const HINTS = {
	locked: "The owner has locked this action choice.",
	action_link_unavailable: "This link is no longer available.",
	phase_not_eligible:
		"The quote does not support a move from the current phase.",
	already_client: "Choose Add deal for this client.",
	already_vendor: "Open the existing vendor to change it.",
	already_promoted: "This directory firm is already in your vendors.",
	already_linked: "Open the existing link to change it.",
	sender_known: "Open the contact that already has this address.",
	already_decided: "This suggestion has already been decided.",
	user_decides: "A partner must decide this suggestion directly.",
	length_required: "Supply the file length.",
	too_large: "Use a smaller file.",
	sha256_mismatch: "Use the hash of the uploaded bytes.",
	unsupported_file: "Use a supported file type.",
	invalid_workbook: "Ask Doc to create a complete Excel workbook.",
	email_not_stored: "Store the email before attaching its file.",
	file_not_uploaded: "Upload the file before attaching it.",
	link_conflict: "Use the deal binding a partner reviewed.",
	object_mismatch: "Upload the matching file before attaching it.",
	pdf_text_missing:
		"Save the PDF page text before sending structured readings.",
	extraction_attempted: "Review the existing structured readings.",
	document_not_lease: "Choose a lease document.",
	document_not_executed:
		"Choose a lease signed by both parties with an execution date.",
	property_unresolved: "Choose a deal property and suites on that property.",
	already_filed: "Open the existing filing for this file.",
	predecessor_not_found: "Choose a document on this deal to replace.",
	predecessor_kind_differs: "Choose a document of the same kind to replace.",
	predecessor_replaced:
		"Refresh the deal and choose the current document to replace.",
	not_mailbox_owner: "Use the mailbox owner identity.",
	draft_changed: "Read the draft again before recording delivery.",
	batch_preview_changed: "Review the refreshed outreach drafts.",
	already_sent: "This draft already has a sent message.",
	unauthenticated: "The authenticated actor could not be resolved.",
	account_name_exists:
		"Choose an existing company or confirm a separate company.",
	already_national_account: "This company is already a national account.",
	party_exists: "Choose an existing record or confirm a separate one.",
	not_a_deal: "Choose a deal record, not a client or lead.",
	not_a_prospect: "This person or company is outside the Prospects lane.",
	account_changed: "Reload Leads under the current account before saving.",
	unknown_stage: "Choose a stage from the Leads board.",
	lead_not_claimable: "Choose an unclaimed lead that is not archived.",
	lead_not_linkable: "Choose an eligible lead without a client link.",
	client_not_found: "Choose the exact existing client to link.",
	client_not_suggested: "Refresh the lead and choose a suggested client.",
	visit_snapshot_quota:
		"Wait for an earlier visit snapshot to expire before loading another.",
	not_found: "The requested record was not found.",
	portal_deal_not_found: "Choose a deal with a current client.",
	portal_slug_taken: "Choose a different website name.",
	portal_password_differs:
		"This website is already set up with a different password.",
	portal_deal_already_registered: "This deal already has a client website.",
	home_item_not_found: "Choose a card from your Home inbox.",
	invalid_snooze_time: "Choose a future snooze time.",
	managed_transport_unavailable:
		"Outlook delivery is unavailable for this mailbox. Your reply is still saved.",
	pick_another_send_time:
		"Choose another future send time. That local time may be skipped or repeated when the clocks change.",
	reply_attachment_unavailable:
		"Choose an available file from this mailbox or a shared record.",
	needs_disambiguation:
		"Choose an exact record reference from the candidates before retrying.",
	value_not_in_declared_vocabulary:
		"Use a value from the field's documented vocabulary.",
	unhandled_verb_failure:
		"The operation failed. Quote the correlation_id when reporting it.",
	invalid_field_value:
		"Check the named fields against the tool's documented input.",
	database_refused_the_statement:
		"The operation could not be completed. Quote the correlation_id when reporting it.",
	missing_required:
		"Supply the named required fields from the tool's documented input.",
	unregistered_operation_fields: "Remove fields outside the documented input.",
	caller_authority_field_forbidden: "Remove caller-supplied authority fields.",
	invalid_boolean: "Supply a boolean value for the named fields.",
	invalid_number: "Supply a numeric value for the named fields.",
	tool_call_markup_in_value: "Remove tool-call markup from the named fields.",
	database_unavailable:
		"The operation failed. Quote the correlation_id when reporting it.",
	missing_idempotency_key: "Supply a fresh idempotency_key for this operation.",
	invalid_idempotency_key:
		"Supply a UUID as idempotency_key and reuse it only for the same action.",
	key_reuse: "Use a fresh idempotency_key for changed arguments.",
	turn_in_progress: "Wait for Doc to finish the current question.",
	turn_superseded: "Reopen the chat and retry only its latest question.",
	no_proposal: "Choose a Doc reply with a save proposal.",
	target_changed: "Open the record again or ask Doc for a fresh proposal.",
	guidance_changed: "Ask Doc for a fresh proposal using the current guidance.",
	doc_approval_unavailable: "Doc approvals are temporarily unavailable.",
	doc_approval_decided: "This Doc action has already been decided.",
	doc_approval_expired: "Doc lost this turn; ask again",
	already_confirmed: "Open the saved result from this proposal.",
	email_summary_result_conflict:
		"The source and generator version already have a different summary result.",
	version_conflict: "Re-read the record and ask the human before retrying.",
	context_mismatch: "Choose a role this person or company holds.",
	view_unavailable: "This Relationships view is not available yet.",
	names_already_offered:
		"Names were already offered for this service. Record what the client said instead.",
	returning_needs_earlier_deal:
		"This client has no earlier deal. Choose another origin.",
	invalid_introduction_citation:
		"Cite a confirmed introduction from this source to this client on this deal.",
	provider_ineligible: "Choose a provider who can be offered on this deal.",
	ask_already_open: "Record the answer to the open ask first.",
	permission_ended:
		"This permission was used, withdrawn or has run out. Ask again before using the name.",
	revision_read_only:
		"This generated marketing lesson cannot be edited or retired.",
	hidden_rows: "This revision has source or scope rows outside your access.",
	knowledge_source_unavailable: "Use a source you can access.",
	knowledge_concept_links_unavailable:
		"Remove concept enforcement links from this card.",
	lesson_supersession_unavailable: "Remove predecessor items from this lesson.",
	loss_lesson_private: "Save a lesson about a lost deal as private.",
	deal_outcome_open: "Win, lose or park the deal before saving its lesson.",
	playbook_unavailable: "Open a deal with an approved workflow.",
	preview_changed: "Prepare a new preview before releasing this copy.",
	no_material_change:
		"Nothing the client sees changed since the last approved update.",
	deal_not_found: "Choose an existing deal.",
	invalid_amount: "Enter a positive amount with up to two decimal places.",
	payments_exceed_gross: "The installments would exceed the recorded gross.",
	invoice_date_in_future: "Use today or an earlier invoice date.",
	due_date_before_invoice: "Choose a due date on or after the invoice date.",
	invoice_not_found: "Choose an invoice with a commission payment.",
	invoice_not_unpaid: "Choose an invoiced payment that is still unpaid.",
	invoice_already_paid:
		"This invoice cannot be undone because its payment was marked paid.",
	receipt_needs_review: "Review this receipt before recording the payment.",
	receipt_target_changed:
		"Read the receipt's current payment match before applying it again.",
	receipt_not_applied: "Choose a receipt that is still applied.",
	receipt_superseded:
		"This receipt cannot be undone because the installment changed since. Edit the installment instead.",
	installment_has_invoice_email:
		"This installment has an invoice email. Undo the invoice before removing it.",
	payment_date_out_of_range: "Use a date from the invoice date through today.",
	invalid_range: "Use a `to` on or after `from`, at most 42 days in all.",
	old_system_required:
		"The engine does not finish this save. Send it to the old system unchanged.",
	actor_not_provisioned: "The authenticated actor is not provisioned.",
	invalid_json: "Send the arguments as one JSON object.",
	introduction_already_recorded:
		"Open the vendor on the deal to see who brought them in.",
	unknown_job: "Name a job the engine knows in the Engine-Job header.",
	step_ended: "The step was ended elsewhere; count it as closed.",
	agenda_too_large: "Trim the agenda to at most 262144 JSON characters.",
	agenda_superseded: "Drop this older agenda observation.",
	review_not_found: "Choose a review in your current agenda.",
	step_open: "The step is already open.",
	no_open_step: "You have no open next step on this record.",
	old_role_not_found: "No copied party matches this old role ID and kind.",
	automatic_resolution_changed: "Refresh Home before undoing this completion.",
	open_step_exists: "This owner already has an open next step on this record.",
	about_nothing:
		"The email matches no record and names none, so nothing was stored.",
	message_id_invalid:
		"Send the Message-ID without angle brackets or surrounding spaces.",
	location_not_in_account: "Choose a location in this national account.",
	location_name_exists:
		"Choose the existing location in this national account.",
	deal_name_exists: "Open the existing deal or use a different deal name.",
	unknown_owner: "Owner is one of joe, dell or claude.",
	field_required:
		"Supply the required field using the documented operation shape.",
	AUTHORIZATION_REFUSED: "This operation requires partner authority.",
	vendor_meetings_query_invalid:
		"Check the vendor meeting filters and restart paging if the query changed.",
	vendor_meetings_unavailable:
		"Vendor meetings are temporarily unavailable. Quote the correlation_id when reporting it.",
};

export class Refusal {
	readonly status: 400 | 403 | 404 | 409 | 411 | 422 | 429 | 500 | 501 | 503;
	readonly error: keyof typeof HINTS;
	readonly extra: Record<string, unknown>;
	constructor(
		status: Refusal["status"],
		error: Refusal["error"],
		extra: Record<string, unknown> = {},
	) {
		this.status = status;
		this.error = error;
		this.extra = extra;
	}
}

export function logFailure(
	c: Context,
	refusal: {
		readonly status: Refusal["status"];
		readonly error: string;
		readonly extra?: { readonly verb?: unknown };
	},
	correlation_id: string,
	kind?: string,
) {
	const { error, status, extra } = refusal;
	const verb = extra?.verb;
	const route = routePath(c);
	console.warn(
		JSON.stringify({
			event: "engine_failure",
			correlation_id,
			status,
			error,
			method: c.req.method,
			path: !route || route === "*" || route === "/*" ? "unmatched" : route,
			verb: typeof verb === "string" ? verb : undefined,
			kind,
		}),
	);
}

export function refuse(
	c: Context,
	refusal: Refusal,
	correlation_id?: string,
	{ kind }: { kind?: string } = {},
) {
	const id = correlation_id ?? crypto.randomUUID();
	const body = {
		error: refusal.error,
		...(refusal.error === "action_link_unavailable"
			? {}
			: { correlation_id: id }),
		hint: HINTS[refusal.error],
		...refusal.extra,
	};
	if (refusal.status >= 500) {
		body.correlation_id = id;
		logFailure(c, refusal, id, kind);
	}
	return c.json(body, refusal.status);
}

// The old system echoed back only identifier-shaped field names, at most 20.
const ECHOED_FIELD = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u;

// The old system kept these names for the caller's identity and refused them
// before any other field check.
const RESERVED_FIELDS = new Set([
	"tenant",
	"tenant_id",
	"organization_tenant_id",
	"sponsor",
	"sponsoring_human_id",
	"sponsoring_human_slug",
	"human_slug",
	"identity",
	"actor",
	"runtime_principal",
	"audience",
	"authorization",
	"authorization_class",
	"profile",
	"capability",
	"capabilities",
	"action",
	"actions",
	"action_authority",
	"action_authorities",
	"allowed_actions",
	"write",
	"writes_records",
	"calls_models",
	"call_models",
]);

export function reservedFields(names: readonly string[]) {
	const reserved = names.filter((name) => RESERVED_FIELDS.has(name)).sort();
	if (reserved.length > 0)
		return new Refusal(403, "caller_authority_field_forbidden", {
			fields: reserved.slice(0, 20),
		});
}

export function unregisteredFields(
	names: readonly string[],
	fields: readonly string[],
) {
	const extra = names.filter((name) => !fields.includes(name)).sort();
	if (extra.length > 0)
		return new Refusal(400, "unregistered_operation_fields", {
			fields: extra.filter((name) => ECHOED_FIELD.test(name)).slice(0, 20),
		});
}

const TOOL_CALL_MARKERS = ["<parameter", "</parameter", "<invoke", "</invoke"];

// The old door refused a value carrying its own closing tag, or a marker
// outside a backtick pair on one line. A close_ field's own tag drops that prefix.
export function hasToolCallMarkup(field: string, value: string) {
	if (value.includes(`</${field.replace(/^close_/, "")}>`)) return true;
	return TOOL_CALL_MARKERS.some((marker) => {
		for (
			let at = value.indexOf(marker);
			at !== -1;
			at = value.indexOf(marker, at + 1)
		) {
			const before = value.lastIndexOf("`", at);
			const after = value.indexOf("`", at);
			if (
				before === -1 ||
				after === -1 ||
				value.slice(before, after).includes("\n")
			)
				return true;
		}
		return false;
	});
}

function objectIn(text: string): Record<string, unknown> | undefined {
	try {
		const parsed: unknown = JSON.parse(text);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: undefined;
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		return undefined;
	}
}

// An object's own field is not named, because the old answer named only the
// documented top-level fields.
function markedFields(field: string, value: string, own?: readonly string[]) {
	const object = own && objectIn(value);
	if (!object) return hasToolCallMarkup(field, value) ? [field] : undefined;
	const marked = own.some((name) => {
		const inner = object[name];
		return typeof inner === "string" && hasToolCallMarkup(name, inner);
	});
	return marked ? [] : undefined;
}

const isNumeric = (value: string) =>
	value.trim() !== "" && Number.isFinite(Number(value));

type Declared = {
	vocabularies?: Readonly<Record<string, readonly string[]>>;
	numbers?: readonly string[];
	// Fields sent as an object's JSON, with that object's own string fields.
	objects?: Readonly<Record<string, readonly string[]>>;
};

// The old input gate in its order: reserved names, then each field's declared
// vocabulary, then names outside the documented input, then field by field in
// the documented order its markup, then its number. A repeated field stands
// for the old input's list, which only a vocabulary or a number refused.
export function checkFields(
	params: URLSearchParams,
	fields: readonly string[],
	{ vocabularies = {}, numbers = [], objects = {} }: Declared = {},
) {
	const names = [...new Set(params.keys())];
	const reserved = reservedFields(names);
	if (reserved) return reserved;
	for (const [field, allowed] of Object.entries(vocabularies)) {
		const [value, ...more] = params.getAll(field);
		if (value !== undefined && (more.length > 0 || !allowed.includes(value)))
			return new Refusal(400, "value_not_in_declared_vocabulary", {
				allowed_values: allowed,
				fields: [field],
			});
	}
	const extra = unregisteredFields(names, fields);
	if (extra) return extra;
	for (const field of fields) {
		const [value, ...more] = params.getAll(field);
		if (value === undefined) continue;
		const marked =
			more.length === 0 && markedFields(field, value, objects[field]);
		if (marked)
			return new Refusal(400, "tool_call_markup_in_value", { fields: marked });
		if (numbers.includes(field) && (more.length > 0 || !isNumeric(value)))
			return new Refusal(400, "invalid_number", { fields: [field] });
	}
}

// The old answer printed these driver Dates with JavaScript's toISOString.
export const isoMillis = (stamp: Expression<unknown>) =>
	sql<string>`to_char(${stamp} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const isKnownPartner = async (db: Reader, slug: string) =>
	(await db
		.selectFrom("actor")
		.select("id")
		.where("slug", "=", slug)
		.executeTakeFirst()) !== undefined;

// The old tools whose reads the engine serves. A failed read's body names one.
export type Verb =
	| "calendar-critical-dates"
	| "capture-queue"
	| "deal-room-board"
	| "find"
	| "find-and-catch-up"
	| "get-call-context"
	| "get-deal-room"
	| "ideal-client-profile"
	| "lead-board"
	| "lead-counts"
	| "list-deal-tours"
	| "list-practice-origination"
	| "quiet-follow-ups"
	| "read-activity-deal-attribution"
	| "read-calendar-meetings-v1"
	| "read-call-outcomes"
	| "read-changes"
	| "read-practice-diagnostics"
	| "read-source-health"
	| "read-doc-scoreboard"
	| "read-client-deals"
	| "read-client-leases"
	| "read-connections"
	| "read-closing-anniversaries"
	| "read-deal-document-text"
	| "read-deal-email-thread"
	| "read-deal-tour"
	| "read-lease-candidate"
	| "read-deal-workflow-playbook"
	| "read-held-invoices"
	| "read-home-card"
	| "read-home-drop-reasons"
	| "read-home-inbox-v5"
	| "read-home-partner-activity"
	| "read-home-inbox-v6"
	| "read-home-mail-priorities-v1"
	| "read-home-today-v1"
	| "read-commission-splits"
	| "read-invoice-tracker"
	| "read-knowledge"
	| "read-market-survey"
	| "read-market-terms"
	| "read-markets"
	| "read-national-account-locations"
	| "read-national-account-rollup"
	| "read-next-step"
	| "read-contact-review"
	| "read-party"
	| "read-party-referrer-suggestion"
	| "read-partner-snapshot"
	| "read-practice-feasibility"
	| "read-proposal"
	| "read-relationships"
	| "read-preferences"
	| "read-prospects"
	| "read-weekly-reviews"
	| "read-open-deals"
	| "read-reply-draft"
	| "read-tour-stop-list"
	| "read-typical-lengths"
	| "read-updates"
	| "read-vendor-email-thread"
	| "read-vendor-meetings"
	| "read-vendor-relationships"
	| "read-vendor-summary"
	| "read-corporate-vendors"
	| "resolve-action-link"
	| "search-parties-v1"
	| "search-properties";

export function answer(
	c: Context<DatabaseEnv>,
	verb: Verb,
	read: (db: Reader) => Promise<unknown>,
) {
	return answerRead(c, verb, (url, partner) =>
		readSnapshot(url, async (db) =>
			(await isKnownPartner(db, partner))
				? read(db)
				: new Refusal(422, "unauthenticated"),
		),
	);
}

export function answerNextRead<E extends DatabaseEnv>(
	c: Context<E>,
	verb: Verb,
	read: (db: Transaction<NextDB>, userId: string) => Promise<unknown>,
	options?: { timing?: boolean },
) {
	return answerRead(
		c,
		verb,
		(url, partner) =>
			nextPartnerRead(url, partner, async (db, userId) =>
				userId ? read(db, userId) : new Refusal(422, "unauthenticated"),
			),
		options,
	);
}

async function answerRead<E extends DatabaseEnv>(
	c: Context<E>,
	verb: Verb,
	read: (url: string, partner: string) => Promise<unknown>,
	{ timing = true } = {},
) {
	if (!timing) suppressServerTiming();
	const failed = (status: 500 | 503, kind: string) => {
		const refusal = new Refusal(status, "unhandled_verb_failure", { verb });
		return refuse(c, refusal, undefined, { kind });
	};
	const database = c.env.DATABASE;
	if (!database) return failed(503, failureKind(undefined));
	const fallbackStart =
		timing && !getServerTimingStore() ? performance.now() : undefined;
	let result: unknown;
	try {
		result = await read(database.connectionString, c.get("partner").slug);
	} catch (error) {
		// The old system turned PostgreSQL's refusal of a malformed id into this
		// public error.
		if (sqlState(error) === "22P02")
			result = new Refusal(400, "database_refused_the_statement");
		else return failed(500, failureKind(error));
	} finally {
		if (fallbackStart !== undefined) {
			const elapsed = performance.now() - fallbackStart;
			c.header(
				"Server-Timing",
				`db;dur=${Math.round(Math.max(0, elapsed) * 10) / 10}`,
			);
		}
	}
	return result instanceof Refusal ? refuse(c, result) : c.json(result);
}

export function optionalWaitUntil(c: Context) {
	try {
		const ctx = c.executionCtx;
		return (work: Promise<unknown>) => ctx.waitUntil(work);
	} catch (error) {
		if (
			!(error instanceof Error) ||
			error.message !== "This context has no ExecutionContext"
		)
			throw error;
		return undefined;
	}
}
