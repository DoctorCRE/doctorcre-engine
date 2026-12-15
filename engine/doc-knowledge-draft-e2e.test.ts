import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import pg from "pg";
import type { JsonObject } from "./database.d.ts";
import { dispatchDocBackup } from "./doc-backup.ts";
import { docLinkOwnerTransaction, issueDocLink } from "./doc-link.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import { withPartnerAuth } from "./partner-auth.ts";
import { sortedHash } from "./save.ts";
import { approveOnSharedMail, copyTest, readSchema } from "./test-copy.ts";
import { seedDocTestPartners } from "./test-doc-mcp.ts";
import worker, { partnerApp } from "./worker.ts";

const origin = "https://app.example.test";
const topic = "renewal_review";
const concept = "renewal_posture";
const question = "What guidance applies to the renewal notice?";
const searchInput = { topic, concept, kinds: ["company_rule"] };
const draftEdits = {
	revision: { title: "Confirm the lease renewal notice window", notes: null },
	gate_on: [],
};
const approvalEdits = {
	revision: { title: "Confirm the renewal notice window before outreach" },
};
const lessonEdits = { supersedes_item_ids: [] };
const answer = (
	proposal: unknown,
	sources: string[] = [],
	text = "Please review the renewal guidance.",
) => ({ kind: "answer", text, sources, proposal });
type Partner = "a" | "b";
type Turn = {
	id: string;
	state: string;
	answer: { proposal: unknown; text: string } | null;
	confirmation: unknown;
};
type Chat = { conversation_id: string; turn: Turn };
type Claim = {
	claim_id: string;
	turn: { id: string; context: unknown };
	run_with?: { provider: string };
};
type Result = {
	kind: "knowledge_draft";
	action: "save_draft" | "approve_live";
	status: "draft" | "approved" | "reference";
	item_id: string;
	version: number;
	href: string;
};
type Receipt = { result: Result };
type Card = Pick<Result, "item_id" | "version" | "kind"> & {
	evidence_label: string;
};
type Revision = Card & {
	status: string;
	title: string;
	notes: string | null;
	gate_on: string[];
	topics: { topic: string }[];
	scopes: { concept: string }[];
	sources: { id: string; locator: string }[];
	supersedes: string[];
};
type Items = { items: Revision[]; unavailable_ids: string[] };
type ToolResult = { isError?: boolean; content: { text: string }[] };

const chat = (id: string) => `/doc/conversations/${id}`;
const confirmation = (id: string) => `/doc/turns/${id}/confirmation`;
const request = (action: Result["action"], edits?: JsonObject) => ({
	idempotency_key: randomUUID(),
	action,
	...(edits && { edits }),
});
async function status(response: Response | Promise<Response>, code: number) {
	const res = await response;
	assert.equal(res.status, code, await res.clone().text());
	return res;
}
async function json<T>(response: Response | Promise<Response>, code = 200) {
	return (await status(response, code)).json<T>();
}
function exactResult(
	receipt: Receipt,
	action: Result["action"],
	saved: Result["status"],
) {
	const { item_id, version } = receipt.result;
	assert.match(item_id, /^[a-f0-9-]{36}$/);
	assert.ok(Number.isInteger(version) && version > 0);
	assert.deepEqual(receipt, {
		result: {
			kind: "knowledge_draft",
			item_id,
			version,
			action,
			status: saved,
			href: `/knowledge?item=${item_id}&version=${version}`,
		},
	});
	return receipt.result;
}

async function rig(t: TestContext) {
	const fixture = copyTest();
	const { db, connectionString } = fixture;
	t.after(fixture.cleanup);
	await fixture.setup();
	const binding = { connectionString };
	const secret = randomBytes(32).toString("hex");
	const actors = { a: randomUUID(), b: randomUUID() };
	const predecessor = randomUUID();
	const deal = randomUUID();
	const aMail = randomUUID();
	const bMail = randomUUID();
	const sharedMail = randomUUID();
	const document = randomUUID();
	const sessions = new Map<
		Partner,
		{ Cookie: string; "x-carr-csrf": string }
	>();
	const credentials = new Map<Partner, string>();
	const env = { DATABASE: binding, DATABASE_WRITER: binding };
	const appEnv = {
		...env,
		PARTNER_AUTH_DATABASE: binding,
		PARTNER_APP_ORIGIN: origin,
		PARTNER_AUTH_SECRET: secret,
	};
	await seedDocTestPartners(db, actors.a, actors.b);
	const accountSlug = async (actor: Partner) => {
		const {
			rows: [account],
		} = await db.query<{ slug: string }>(
			"select slug from app_user where id = $1 and is_account_partner",
			[actors[actor]],
		);
		assert.ok(account);
		return account.slug;
	};
	const jobOwnerSlug = await accountSlug("a");
	await db.query(`
		begin; set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Renewal', '${actors.a}');
		insert into knowledge_topic (slug, label) values ('renewal_review', 'Renewal review');
		insert into knowledge_concept (slug, label, definition, kind)
			values ('renewal_posture', 'Renewal posture', 'Synthetic renewal guidance.', 'posture')
			on conflict (slug) do nothing;
		insert into activity (id, kind, happened_at) values
			('${aMail}', 'email', now()), ('${bMail}', 'email', now()), ('${sharedMail}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
			select id, id || '@example.test', 'sender@example.test', 'Example renewal', 'Synthetic private evidence.'
			from activity where id in ('${aMail}', '${bMail}', '${sharedMail}');
		insert into activity_about (activity_id, party_id) values
			('${aMail}', '${actors.a}'), ('${bMail}', '${actors.b}'),
			('${sharedMail}', '${actors.a}'), ('${sharedMail}', '${actors.b}');
		insert into email_mailbox (activity_id, user_id) values
			('${aMail}', '${actors.a}'), ('${bMail}', '${actors.b}'),
			('${sharedMail}', '${actors.a}'), ('${sharedMail}', '${actors.b}');
		insert into document (id, name, r2_key) values ('${document}', 'Example training note', 'synthetic-training');
		insert into email_document (email_activity_id, document_id) values ('${sharedMail}', '${document}');
		insert into reply_draft (email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${aMail}', '${actors.a}', 'old_system', 'Example reply', 'Example draft.', 'Synthetic private evidence.');
		commit;`);
	await db.query(await readSchema("partner-auth.sql"));
	for (const actor of ["a", "b"] as const) {
		const authId = `fixture-partner-${actor}`;
		await db.query(
			`insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			values ($1, $2, 'Example Partner', $1 || '@example.test', true, now(), now())`,
			[authId, actors[actor]],
		);
		await db.query(
			`insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
			values ($1, $1, 'google', $1, now(), now())`,
			[authId],
		);
		const session = await withPartnerAuth(
			{ appOrigin: origin, connectionString, secret },
			async ({ auth }) =>
				(await auth.$context).internalAdapter.createSession(authId),
		);
		const {
			rows: [saved],
		} = await db.query<{ csrfToken: string }>(
			'select "csrfToken" from doctorcre_auth.session where id = $1',
			[session.id],
		);
		assert.ok(saved);
		const signature = createHmac("sha256", secret)
			.update(session.token)
			.digest("base64");
		sessions.set(actor, {
			Cookie: `__Host-doctorcre_session=${encodeURIComponent(`${session.token}.${signature}`)}`,
			"x-carr-csrf": saved.csrfToken,
		});
		const { credential } = await docLinkOwnerTransaction(
			connectionString,
			actors[actor],
			(tx) => issueDocLink(tx, actors[actor]),
		);
		credentials.set(actor, credential);
	}
	async function browser(
		path: string,
		body?: object | string,
		slug: Partner | "invalid" | "job" | null = "a",
		writer = true,
	) {
		return partnerApp.request(
			`${origin}/api/engine${path}`,
			{
				method: body === undefined ? "GET" : "POST",
				headers: {
					...(slug === "a" || slug === "b"
						? sessions.get(slug)
						: slug === "invalid"
							? { Cookie: "__Host-doctorcre_session=invalid" }
							: slug === "job"
								? {
										"Engine-Job": "workflow_knowledge_draft",
										"Engine-For-User": jobOwnerSlug,
									}
								: {}),
					Origin: origin,
					"Sec-Fetch-Site": "same-origin",
					"Content-Type": "application/json",
				},
				...(body !== undefined && {
					body: typeof body === "string" ? body : JSON.stringify(body),
				}),
			},
			{ ...appEnv, DATABASE_WRITER: writer ? binding : undefined },
		);
	}
	function mac(
		path: string,
		slug: Partner,
		body?: object,
		headers?: Record<string, string>,
	) {
		const credential = credentials.get(slug);
		assert.ok(credential);
		return worker.request(
			`/api/engine/doc/${path}`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Content-Type": "application/json",
					"Doc-Link-Readiness": "ready",
					"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
					...headers,
				},
				...(body && { body: JSON.stringify(body) }),
			},
			env,
		);
	}
	async function store(query: string, parameters: unknown[] = []) {
		return (await db.query(query, parameters)).rows;
	}
	async function seedVersion(
		id: string,
		options: {
			title?: string;
			days?: number;
			parent?: string;
			activity?: string;
			document?: string;
			lesson?: boolean;
			expires?: boolean;
		} = {},
	) {
		await db.query("begin");
		try {
			await db.query("select set_config('engine.user_id', $1, true)", [
				actors.a,
			]);
			const kind = options.lesson
				? "lesson"
				: options.expires
					? "lender_term"
					: "company_rule";
			await db.query(
				"insert into knowledge_item (id, kind) values ($1, $2) on conflict do nothing",
				[id, kind],
			);
			const title = options.title ?? "Check renewal notices";
			const {
				rows: [revision],
			} = options.expires
				? await db.query<{ version: number }>(
						`
					insert into knowledge_revision (item_id, title, notes, measure, unit, amount, expires_on, vendor_party_id, loan_program)
					values ($1, $2, 'Review the synthetic renewal window.', 'loan_amount', 'usd', 100,
						knowledge_business_day(), $3, 'Example financing') returning version`,
						[id, title, lender],
					)
				: await db.query<{ version: number }>(
						`
					insert into knowledge_revision (item_id, title, notes)
					values ($1, $2, 'Review the synthetic renewal window.') returning version`,
						[id, title],
					);
			assert.ok(revision);
			const { version } = revision;
			await db.query(
				"insert into knowledge_scope (item_id, version, concept) values ($1, $2, $3)",
				[id, version, concept],
			);
			await db.query(
				"insert into knowledge_revision_topic (item_id, version, topic) values ($1, $2, $3)",
				[id, version, topic],
			);
			await db.query(
				`
				insert into knowledge_source (item_id, version, locator, observed_on, activity_id, document_id)
				values ($1, $2, $3, knowledge_business_day() - 2, $4, $5)`,
				[
					id,
					version,
					options.activity || options.document
						? null
						: "Synthetic renewal guide",
					options.activity ?? null,
					options.document ?? null,
				],
			);
			if (options.parent)
				await db.query(
					"insert into knowledge_supersession (item_id, version, supersedes_item_id) values ($1, $2, $3)",
					[id, version, options.parent],
				);
			if (options.lesson) {
				await db.query(
					"select decide_knowledge_revision($1, $2, 'draft', 'reference')",
					[id, version],
				);
			} else {
				await db.query(
					"select decide_knowledge_revision($1, $2, 'draft', 'proposed')",
					[id, version],
				);
				await db.query(
					`select decide_knowledge_revision($1, $2, 'proposed', 'approved',
					knowledge_business_day() - $3::int, knowledge_business_day() - $3::int)`,
					[id, version, options.days ?? 1],
				);
			}
			await db.query("commit");
		} catch (error) {
			await db.query("rollback");
			throw error;
		}
	}
	const lender = randomUUID();
	await db.query(`
		begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${lender}', 'company', 'Example Lender');
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into party_role (party_id, role) values ('${lender}', 'vendor');
		insert into vendor_loan_program (party_id, loan_program) values ('${lender}', 'Example financing');
		commit;`);
	await seedVersion(predecessor);
	const [{ day }] = await store("select knowledge_business_day()::text as day");
	const rule = {
		kind: "knowledge_draft",
		knowledge_kind: "company_rule",
		revision: {
			title: "Confirm the renewal notice window",
			notes: "Check the training note.",
		},
		scopes: [{ concept }],
		topics: [topic],
		sources: [{ locator: "Training note, page 2" }],
		gate_on: ["advisory"],
		supersedes_item_ids: [predecessor],
	};
	const lesson = {
		kind: "knowledge_draft",
		knowledge_kind: "lesson",
		revision: {
			title: "Renewal notice lessons",
			notes: "Review the training lesson.",
		},
		scopes: [{ concept }],
		topics: [topic],
		sources: [{ locator: "Training note, page 2" }],
	};
	const ask = (
		slug: Partner,
		question: string,
		options: {
			key?: string;
			conversation_id?: string;
			context?: object;
			optIn?: boolean;
			replay?: boolean;
		} = {},
	) =>
		json<Chat>(
			browser(
				`/doc/turns${options.optIn === false ? "" : "?knowledge_draft=1"}`,
				{
					question,
					idempotency_key: options.key ?? randomUUID(),
					...(options.context && { context: options.context }),
					...(options.conversation_id && {
						conversation_id: options.conversation_id,
					}),
				},
				slug,
			),
			options.replay ? 200 : 202,
		);
	const claim = async (slug: Partner, turn: Turn) => {
		const result = await json<Claim>(mac("link/claim", slug));
		assert.equal(result.turn.id, turn.id);
		return result;
	};
	const rpc = (
		slug: Partner,
		claim: Claim,
		method: string,
		params: object = {},
	) =>
		json<{ result: ToolResult }>(
			mac(
				"mcp",
				slug,
				{
					jsonrpc: "2.0",
					id: 7,
					method,
					params,
				},
				{
					Accept: "application/json, text/event-stream",
					"Doc-Claim-Id": claim.claim_id,
				},
			),
		);
	async function tool<T>(
		slug: Partner,
		claim: Claim,
		name: string,
		args: object,
		error = false,
	) {
		const { result } = await rpc(slug, claim, "tools/call", {
			name,
			arguments: args,
		});
		assert.equal(Boolean(result.isError), error, JSON.stringify(result));
		const text = result.content[0]?.text;
		assert.ok(text);
		return (error && !text.startsWith("{") ? text : JSON.parse(text)) as T;
	}
	const finish = (slug: Partner, claim: Claim, payload: object) =>
		mac("link/result", slug, {
			claim_id: claim.claim_id,
			kind: "answered",
			answer: payload,
			...(claim.run_with && { provider: claim.run_with.provider }),
		});
	const pending = async (
		slug: Partner,
		proposal: object = rule,
		options: {
			conversation_id?: string;
			sources?: string[];
			text?: string;
			key?: string;
		} = {},
	) => {
		const opened = await ask(
			slug,
			"Capture the renewal guidance as shared Knowledge.",
			options,
		);
		const claimed = await claim(slug, opened.turn);
		assert.deepEqual(
			await tool(slug, claimed, "propose_save", proposal),
			proposal,
		);
		await status(
			finish(slug, claimed, answer(proposal, options.sources, options.text)),
			204,
		);
		return opened;
	};
	const history = (slug: Partner, opened: Chat, compatible = true) =>
		json<{ turns: Turn[] }>(
			browser(
				`${chat(opened.conversation_id)}${compatible ? "?knowledge_draft=1" : ""}`,
				undefined,
				slug,
			),
		);
	const inspect = async ({ turn }: Chat) => {
		const [saved] = await store(
			"select state, answer, context, confirmation_key, claim_state, share_sources from doc_turn where id = $1",
			[turn.id],
		);
		assert.ok(saved);
		return saved;
	};
	const confirm = (slug: Partner, opened: Chat, payload: object) =>
		json<Receipt>(browser(confirmation(opened.turn.id), payload, slug));
	const snapshot = () =>
		store(`
		select 'items' as name, coalesce(jsonb_agg(to_jsonb(t) order by id), '[]') as rows from knowledge_item t
		union all select 'revisions', coalesce(jsonb_agg(to_jsonb(t) order by item_id, version), '[]') from knowledge_revision t
		union all select 'scopes', coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), '[]') from knowledge_scope t
		union all select 'topics', coalesce(jsonb_agg(to_jsonb(t) order by item_id, version, topic), '[]') from knowledge_revision_topic t
		union all select 'sources', coalesce(jsonb_agg(to_jsonb(t) order by id), '[]') from knowledge_source t
		union all select 'links', coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), '[]') from knowledge_concept_link t
		union all select 'edges', coalesce(jsonb_agg(to_jsonb(t) order by item_id, version, supersedes_item_id), '[]') from knowledge_supersession t
		union all select 'receipts', coalesce(jsonb_agg(to_jsonb(t) order by idempotency_key), '[]') from save_receipt t
		union all select 'confirmed', coalesce(jsonb_agg(jsonb_build_array(id, confirmation_key) order by id), '[]')
			from doc_turn where confirmation_key is not null`);
	async function refused(
		response: Response | Promise<Response>,
		code: number,
		error: string,
	) {
		const body = await json<{
			error: string;
			correlation_id: string;
			hint: string;
			fields?: string[];
		}>(response, code);
		assert.equal(body.error, error);
		assert.match(body.correlation_id, /^[a-f0-9-]{36}$/);
		assert.ok(body.hint);
		return body;
	}
	async function unchanged(
		before: Awaited<ReturnType<typeof snapshot>>,
		opened?: Chat,
		proposal?: object,
	) {
		assert.deepEqual(await snapshot(), before);
		if (opened) {
			const saved = await inspect(opened);
			assert.equal(saved.confirmation_key, null);
			if (proposal) assert.deepEqual(saved.answer.proposal, proposal);
		}
	}
	const read = (slug: Partner, result: Result) =>
		json<{ revision: Revision }>(
			browser(
				`/knowledge/${result.item_id}/${result.version}`,
				undefined,
				slug,
			),
		);
	const search = async (
		slug: Partner,
		claimed: Claim,
		params: object = searchInput,
	) => {
		assert.deepEqual(
			await store("select knowledge_business_day()::text as day"),
			[{ day }],
		);
		return (
			await tool<{ cards: Card[] }>(slug, claimed, "search_knowledge", params)
		).cards;
	};
	const reader = async (slug: Partner = "a") =>
		claim(slug, (await ask(slug, question)).turn);
	const fullRead = (slug: Partner, claimed: Claim, item_id: string) =>
		tool<Items>(slug, claimed, "read_knowledge_items", { item_ids: [item_id] });
	const access = (activity: string | null, sourceDocument: string | null) =>
		store(
			`
		select knowledge_source_accessible_to($1, $3, $4, null) as a,
			knowledge_source_accessible_to($2, $3, $4, null) as b`,
			[actors.a, actors.b, activity, sourceDocument],
		);
	return {
		db,
		env,
		connectionString,
		actors,
		accountSlug,
		predecessor,
		deal,
		aMail,
		bMail,
		sharedMail,
		document,
		day,
		rule,
		lesson,
		store,
		seedVersion,
		browser,
		mac,
		ask,
		claim,
		tool,
		finish,
		pending,
		history,
		inspect,
		confirm,
		snapshot,
		refused,
		unchanged,
		read,
		search,
		reader,
		fullRead,
		access,
	};
}

type Rig = Awaited<ReturnType<typeof rig>>;

async function waitForLock(
	db: pg.Client,
	type: string,
	minimum = 1,
	blocker: number | null = null,
) {
	const deadline = AbortSignal.timeout(5_000);
	while (!deadline.aborted) {
		const { rows } = await db.query<{ pid: number }>(
			`
			select pid from pg_locks
			where locktype = $1 and not granted
				and coalesce($2, pg_backend_pid()) = any(pg_blocking_pids(pid))`,
			[type, blocker],
		);
		if (rows.length >= minimum) return rows.map(({ pid }) => pid);
	}
	assert.fail(`Expected ${minimum} blocked ${type} lock(s)`);
}

async function installTransitionProbe(r: Rig) {
	await r.db.query(`
		create table draft_probe (
			position bigint generated always as identity, item_id uuid, version int,
			old_status text, status text, txid xid8, actor uuid, role text, job text,
			business_day date, approval_day date, checked_day date, statement_approved bool,
			topics int, scopes int, sources int, edges int
		);
		grant insert on draft_probe to engine;
		create function observe_draft() returns trigger language plpgsql as $$
		begin
			if new.title = 'Confirm the renewal notice window before outreach' and new.status = 'proposed' then
				perform pg_advisory_xact_lock(1824, 23);
			end if;
			insert into draft_probe (item_id, version, old_status, status, txid, actor, role, job,
				business_day, approval_day, checked_day, statement_approved, topics, scopes, sources, edges)
			values (new.item_id, new.version, old.status, new.status, pg_current_xact_id(),
				knowledge_partner(), current_user, nullif(current_setting('engine.job', true), ''),
				knowledge_business_day(), new.effective_on, new.last_checked_on,
				new.approved_at = statement_timestamp(),
				(select count(*) from knowledge_revision_topic where (item_id, version) = (new.item_id, new.version)),
				(select count(*) from knowledge_scope where (item_id, version) = (new.item_id, new.version)),
				(select count(*) from knowledge_source where (item_id, version) = (new.item_id, new.version)),
				(select count(*) from knowledge_supersession where (item_id, version) = (new.item_id, new.version)));
			return null;
		end $$;
		create trigger observe_draft after insert or update on knowledge_revision
			for each row execute function observe_draft();
	`);
}
async function transitions(
	r: Rig,
	saved: Result,
	slug: Partner,
	statuses: string[],
) {
	const rows = await r.store(
		`select status, old_status, txid::text, actor, role, job,
		business_day::text, approval_day::text, checked_day::text, statement_approved, topics, scopes, sources, edges
		from draft_probe where (item_id, version) = ($1, $2) order by position`,
		[saved.item_id, saved.version],
	);
	assert.deepEqual(
		rows.map(({ status }) => status),
		statuses,
	);
	assert.deepEqual(
		rows.map(({ old_status }) => old_status),
		[null, ...statuses.slice(0, -1)],
	);
	assert.equal(new Set(rows.map(({ txid }) => txid)).size, 1);
	for (const row of rows) {
		assert.partialDeepStrictEqual(row, {
			actor: r.actors[slug],
			role: "engine",
			job: null,
			business_day: r.day,
			approval_day: row.status === "approved" ? r.day : null,
			checked_day: row.status === "approved" ? r.day : null,
			statement_approved: row.status === "approved" ? true : null,
		});
		if (row.old_status) {
			assert.partialDeepStrictEqual(row, {
				topics: 1,
				scopes: 1,
				sources: 1,
				edges: saved.status === "reference" ? 0 : 1,
			});
		}
	}
}
async function receiptState(
	r: Rig,
	opened: Chat,
	slug: Partner,
	saved: Receipt,
	payload: ReturnType<typeof request>,
) {
	const { idempotency_key, ...args } = payload;
	assert.equal((await r.inspect(opened)).confirmation_key, idempotency_key);
	const rows = await r.store(
		`select verb, knowledge_item_id, knowledge_user_id, request_hash, answer
		from save_receipt where idempotency_key = $1`,
		[idempotency_key],
	);
	const verb = "doc-confirmation";
	assert.deepEqual(rows, [
		{
			verb,
			knowledge_item_id: null,
			knowledge_user_id: r.actors[slug],
			request_hash: sortedHash({
				verb,
				stamp: { user: await r.accountSlug(slug) },
				args: { ...args, turn_id: opened.turn.id },
			}),
			answer: saved,
		},
	]);
}
async function storedGraph(
	r: Rig,
	saved: Result,
	slug: Partner,
	title: string,
	notes: string | null,
	gates: string[],
	parent: boolean,
) {
	const kind = saved.status === "reference" ? "lesson" : "company_rule";
	const rows = await r.store(
		`
		select i.kind, i.private_to_user_id, i.changed_by_user_id as item_actor,
			r.status, r.title, r.notes, r.gate_on, r.changed_by_user_id, r.changed_by_job,
			r.effective_on::text, r.last_checked_on::text, r.approved_by_user_id, r.approved_at is not null as approved,
			(select jsonb_agg(jsonb_build_object('id', s.id, 'concept', s.concept)) from knowledge_scope s
			 where (s.item_id, s.version) = (r.item_id, r.version)) as scopes,
			array(select t.topic from knowledge_revision_topic t where (t.item_id, t.version) = (r.item_id, r.version)) as topics,
			(select jsonb_agg(to_jsonb(s)) from knowledge_source s where (s.item_id, s.version) = (r.item_id, r.version)) as sources,
			array(select e.supersedes_item_id from knowledge_supersession e where (e.item_id, e.version) = (r.item_id, r.version)) as edges,
			(select count(*)::int from knowledge_concept_link where knowledge_item_id = i.id) as links
		from knowledge_item i join knowledge_revision r on r.item_id = i.id where i.id = $1
	`,
		[saved.item_id],
	);
	const approved = saved.status === "approved";
	assert.equal(rows.length, 1);
	const [graph] = rows;
	assert.ok(graph);
	assert.partialDeepStrictEqual(graph, {
		kind,
		private_to_user_id: null,
		item_actor: r.actors[slug],
		status: saved.status,
		title,
		notes,
		gate_on: gates,
		changed_by_user_id: r.actors[slug],
		changed_by_job: null,
		effective_on: approved ? r.day : null,
		last_checked_on: approved ? r.day : null,
		approved_by_user_id: approved ? r.actors[slug] : null,
		approved,
		topics: [topic],
		edges: parent ? [r.predecessor] : [],
		links: 0,
	});
	assert.equal(graph.scopes.length, 1);
	assert.equal(graph.scopes[0].concept, concept);
	assert.equal(graph.sources.length, 1);
	assert.match(graph.sources[0].id, /^[a-f0-9-]{36}$/);
	assert.partialDeepStrictEqual(graph.sources[0], {
		item_id: saved.item_id,
		version: saved.version,
		locator: "Training note, page 2",
		activity_id: null,
		document_id: null,
		deal_id: null,
		observed_on: null,
	});
	return { source: graph.sources[0].id, scope: graph.scopes[0].id };
}
async function shared(r: Rig, opened: Chat) {
	const path = `${chat(opened.conversation_id)}/shares`;
	const recipient_user_id = r.actors.b;
	const preview = await json<{ review_token: string }>(
		r.browser(`${path}/preview`, { recipient_user_id }),
	);
	const { share_id } = await json<{ share_id: string }>(
		r.browser(path, {
			recipient_user_id,
			review_token: preview.review_token,
		}),
		201,
	);
	const response = await json<{ turns: Turn[]; withheld_turn_count: number }>(
		r.browser(`/doc/shares/${share_id}`, undefined, "b"),
	);
	for (const turn of response.turns) {
		assert.equal(turn.answer?.proposal, null);
		assert.equal(Object.hasOwn(turn, "confirmation"), false);
	}
	return response;
}

test("Knowledge draft trace R01–R41 commits three exact revisions through Doc and reloads their receipts", async (t) => {
	const r = await rig(t);
	await installTransitionProbe(r);
	const key = randomUUID();
	const capture = "Capture the renewal guidance as shared Knowledge.";
	const baseline = await r.snapshot();
	const dTurn = await r.ask("a", capture, { key });
	const claim = await r.claim("a", dTurn.turn);
	assert.deepEqual(claim.turn.context, { knowledge_draft: true });
	const prepared = await r.tool("a", claim, "propose_save", r.rule);
	assert.deepEqual(prepared, r.rule);
	await r.unchanged(baseline);
	assert.deepEqual(
		await r.tool("a", claim, "validate_answer", answer(prepared)),
		answer(prepared),
	);
	await status(r.finish("a", claim, answer(prepared)), 204);
	await r.unchanged(baseline, dTurn, r.rule);
	const pendingDraft = (await r.history("a", dTurn)).turns[0];
	assert.deepEqual(pendingDraft?.answer?.proposal, r.rule);
	assert.equal(pendingDraft?.confirmation, null);

	const saveDraft = request("save_draft", draftEdits);
	const unauthorized = { error: "unauthorized", state: "sign_in_required" };
	assert.deepEqual(
		await json(r.browser(confirmation(dTurn.turn.id), saveDraft, "job"), 401),
		unauthorized,
	);
	await r.refused(
		r.browser(confirmation(dTurn.turn.id), saveDraft, "b"),
		404,
		"not_found",
	);
	await r.refused(
		r.browser(
			confirmation(dTurn.turn.id),
			request("save_draft", {
				...draftEdits,
				concept_links: [{ concept, enforcement: "mandatory_read" }],
			}),
		),
		422,
		"knowledge_concept_links_unavailable",
	);
	assert.deepEqual(await r.access(r.aMail, null), [{ a: true, b: false }]);
	await r.refused(
		r.browser(
			confirmation(dTurn.turn.id),
			request("save_draft", {
				...draftEdits,
				sources: [{ activity_id: r.aMail }, ...r.rule.sources],
			}),
		),
		422,
		"knowledge_source_unavailable",
	);
	assert.deepEqual(await r.access(r.aMail, null), [{ a: true, b: false }]);
	assert.ok(
		(
			await r.refused(
				r.browser(
					confirmation(dTurn.turn.id),
					request("save_draft", {
						...draftEdits,
						sources: [],
					}),
				),
				400,
				"invalid_field_value",
			)
		).fields?.includes("edits"),
	);
	await r.unchanged(baseline, dTurn, r.rule);

	const dReceipt = await r.confirm("a", dTurn, saveDraft);
	const d = exactResult(dReceipt, "save_draft", "draft");
	await receiptState(r, dTurn, "a", dReceipt, saveDraft);
	const dGraph = await storedGraph(
		r,
		d,
		"a",
		draftEdits.revision.title,
		null,
		[],
		true,
	);
	await transitions(r, d, "a", ["draft"]);
	const { revision: review } = await r.read("a", d);
	assert.partialDeepStrictEqual(review, {
		item_id: d.item_id,
		version: d.version,
		title: draftEdits.revision.title,
		status: "draft",
		notes: null,
		topics: [{ topic }],
		gate_on: [],
		supersedes: [r.predecessor],
		scopes: [{ concept, id: dGraph.scope }],
		sources: [{ id: dGraph.source, locator: r.rule.sources[0]?.locator }],
	});
	const draftReader = await r.reader();
	assert.deepEqual(
		(await r.search("a", draftReader)).map(({ item_id, version }) => [
			item_id,
			version,
		]),
		[[r.predecessor, 1]],
	);
	assert.deepEqual(await r.fullRead("a", draftReader, d.item_id), {
		items: [],
		unavailable_ids: [d.item_id],
	});
	await status(r.finish("a", draftReader, answer(null)), 204);

	const afterDraft = await r.snapshot();
	await r.db.query("begin");
	try {
		await r.db.query("select id from doc_turn where id = $1 for update", [
			dTurn.turn.id,
		]);
		assert.deepEqual(await r.confirm("a", dTurn, saveDraft), {
			...dReceipt,
			replayed: true,
		});
	} finally {
		await r.db.query("rollback");
	}
	await r.unchanged(afterDraft);

	const replacement = { ...r.rule, concept_links: [] };
	const rTurn = await r.pending("b", replacement);
	await r.unchanged(afterDraft, rTurn, replacement);
	assert.equal((await r.history("b", rTurn)).turns[0]?.confirmation, null);
	await r.refused(
		r.browser(
			confirmation(rTurn.turn.id),
			request("approve_live", {
				...approvalEdits,
				topics: [],
			}),
			"b",
		),
		422,
		"database_refused_the_statement",
	);
	await r.unchanged(afterDraft, rTurn, replacement);
	await r.refused(
		r.browser(
			confirmation(rTurn.turn.id),
			request("approve_live", {
				revision: { notes: null },
			}),
			"b",
		),
		422,
		"database_refused_the_statement",
	);
	await r.unchanged(afterDraft, rTurn, replacement);
	assert.deepEqual(
		await r.store("select item_id from live_knowledge_revision($1)", [
			r.predecessor,
		]),
		[{ item_id: r.predecessor }],
	);

	const approve = request("approve_live", approvalEdits);
	await r.db.query("select pg_advisory_lock(1824, 23)");
	const committing = r.confirm("b", rTurn, approve);
	try {
		await waitForLock(r.db, "advisory");
		assert.deepEqual(await r.snapshot(), afterDraft);
		assert.equal((await r.inspect(rTurn)).confirmation_key, null);
	} finally {
		await r.db.query("select pg_advisory_unlock(1824, 23)");
	}
	const rReceipt = await committing;
	const live = exactResult(rReceipt, "approve_live", "approved");
	await receiptState(r, rTurn, "b", rReceipt, approve);
	const rGraph = await storedGraph(
		r,
		live,
		"b",
		approvalEdits.revision.title,
		r.rule.revision.notes,
		["advisory"],
		true,
	);
	await transitions(r, live, "b", ["draft", "proposed", "approved"]);

	const liveReader = await r.reader();
	const liveCards = await r.search("a", liveReader);
	assert.deepEqual(
		liveCards.map(({ item_id, version }) => [item_id, version]),
		[[live.item_id, live.version]],
	);
	assert.partialDeepStrictEqual(liveCards[0], { concepts: [concept] });
	const full = await r.fullRead("a", liveReader, live.item_id);
	assert.deepEqual(full.unavailable_ids, []);
	assert.partialDeepStrictEqual(full.items, [
		{
			item_id: live.item_id,
			version: live.version,
			title: approvalEdits.revision.title,
			sources: [{ id: rGraph.source }],
			supersedes: [r.predecessor],
		},
	]);
	assert.partialDeepStrictEqual((await r.read("a", live)).revision.scopes, [
		{ id: rGraph.scope, concept },
	]);
	const evidence = `knowledge:${live.item_id}:${live.version}`;
	const [{ claim_state }] = await r.store(
		"select claim_state from doc_turn where claim_id = $1",
		[liveReader.claim_id],
	);
	assert.partialDeepStrictEqual(claim_state.sources[evidence], {
		ref: { kind: "knowledge", id: live.item_id },
		version: live.version,
	});
	await status(r.finish("a", liveReader, answer(null, [evidence])), 204);
	const [{ answer: cited }] = await r.store(
		"select answer from doc_turn where id = $1",
		[liveReader.turn.id],
	);
	assert.partialDeepStrictEqual(cited.sources, [
		{ ref: { kind: "knowledge", id: live.item_id }, version: live.version },
	]);

	const afterLive = await r.snapshot();
	assert.deepEqual(await r.confirm("b", rTurn, approve), {
		...rReceipt,
		replayed: true,
	});
	await r.unchanged(afterLive);
	const lTurn = await r.pending("a", r.lesson);
	await r.unchanged(afterLive, lTurn, r.lesson);
	assert.equal((await r.history("a", lTurn)).turns[0]?.confirmation, null);
	await r.refused(
		r.browser(
			confirmation(lTurn.turn.id),
			request("approve_live", {
				supersedes_item_ids: [r.predecessor],
			}),
		),
		422,
		"lesson_supersession_unavailable",
	);
	await r.unchanged(afterLive, lTurn, r.lesson);
	const approveLesson = request("approve_live", lessonEdits);
	const lReceipt = await r.confirm("a", lTurn, approveLesson);
	const lesson = exactResult(lReceipt, "approve_live", "reference");
	await receiptState(r, lTurn, "a", lReceipt, approveLesson);
	await storedGraph(
		r,
		lesson,
		"a",
		r.lesson.revision.title,
		r.lesson.revision.notes,
		[],
		false,
	);
	await transitions(r, lesson, "a", ["draft", "reference"]);
	const final = await r.snapshot();
	const lessonReader = await r.reader();
	const historical = await r.search("a", lessonReader, {
		topic,
		concept,
		include_lessons: true,
	});
	assert.partialDeepStrictEqual(
		historical.find(({ item_id }) => item_id === lesson.item_id),
		{
			item_id: lesson.item_id,
			version: lesson.version,
			kind: "lesson",
			precedence_tier: "historical_lesson",
		},
	);
	assert.deepEqual(
		(await r.search("a", lessonReader)).map(({ item_id }) => item_id),
		[live.item_id],
	);
	const historyView = await shared(r, dTurn);
	assert.deepEqual(
		historyView.turns.map(({ id }) => id),
		[dTurn.turn.id],
	);
	assert.equal(historyView.withheld_turn_count, 0);
	for (const [slug, turn, proposal, receipt] of [
		["a", dTurn, r.rule, dReceipt],
		["b", rTurn, replacement, rReceipt],
		["a", lTurn, r.lesson, lReceipt],
	] as const) {
		const stored = (await r.history(slug, turn)).turns[0];
		assert.deepEqual(stored?.answer?.proposal, proposal);
		assert.deepEqual(stored?.confirmation, receipt.result);
	}
	await r.unchanged(final);
	assert.deepEqual(
		await r.store(
			`select count(*)::int as count from save_receipt where verb = 'doc-confirmation'`,
		),
		[{ count: 3 }],
	);
	assert.deepEqual(
		await r.store(
			`select status, count(*)::int as count from knowledge_revision group by status order by status`,
		),
		[
			{ status: "approved", count: 2 },
			{ status: "draft", count: 1 },
			{ status: "reference", count: 1 },
		],
	);
});

test("R04 refuses a Knowledge write on a real second-opinion claim", async (t) => {
	const r = await rig(t);
	const first = { provider: "claude", model: "example-first", effort: "high" };
	const second = { provider: "codex", model: "example-second", effort: "low" };
	const report = {
		providers: [first, second].map(({ provider, model, effort }) => ({
			provider,
			readiness: "ready",
			resets_at: null,
			models: [{ id: model, label: model, efforts: [effort] }],
		})),
	};
	const poll = () =>
		json<Claim>(
			r.mac("link/claim", "a", report, { "Doc-Link-Backend": "claude" }),
		);
	const initial = await r.ask(
		"a",
		"Capture the renewal guidance as shared Knowledge.",
	);
	const start = await poll();
	assert.equal(start.turn.id, initial.turn.id);
	await status(r.finish("a", start, answer(r.rule)), 204);
	const opinion = await json<Chat>(
		r.browser(`/doc/turns/${initial.turn.id}/second-opinion`, {
			idempotency_key: randomUUID(),
			model: second,
		}),
		202,
	);
	const claim = await poll();
	assert.equal(claim.turn.id, opinion.turn.id);
	assert.equal(
		Object.hasOwn(claim.turn.context ?? {}, "knowledge_draft"),
		false,
	);
	const old = await r.snapshot();
	assert.equal(
		await (await status(r.finish("a", claim, answer(r.rule)), 422)).text(),
		"",
	);
	await r.unchanged(old, opinion);
	assert.equal((await r.inspect(opinion)).answer, null);
	await status(r.finish("a", claim, answer(null)), 204);
});

test("R09 checks model provenance and rechecks a shared document after mailbox revocation", async (t) => {
	const r = await rig(t);
	assert.deepEqual(await r.access(null, r.document), [{ a: true, b: true }]);
	const guide = randomUUID();
	await r.seedVersion(guide, {
		title: "Synthetic source record",
		document: r.document,
	});
	const proposal = { ...r.rule, sources: [{ document_id: r.document }] };
	const baseline = await r.snapshot();
	const opened = await r.ask(
		"a",
		"Capture shared knowledge from the training record.",
	);
	const claim = await r.claim("a", opened.turn);
	const error = await r.tool("a", claim, "propose_save", proposal, true);
	assert.partialDeepStrictEqual(error, {
		error: "knowledge_source_unavailable",
	});
	const item = (await r.fullRead("a", claim, guide)).items[0];
	assert.ok(item);
	assert.partialDeepStrictEqual(item.sources, [{ document_id: r.document }]);
	assert.deepEqual(
		await r.tool("a", claim, "propose_save", proposal),
		proposal,
	);
	await status(
		r.finish("a", claim, answer(proposal, [`knowledge:${guide}:1`])),
		204,
	);
	await r.unchanged(baseline, opened, proposal);
	await r.db.query(`begin; set local engine.job = 'old_system';
		delete from email_mailbox where (activity_id, user_id) = ('${r.sharedMail}', '${r.actors.a}');
		commit;`);
	assert.deepEqual(await r.access(null, r.document), [{ a: false, b: true }]);
	await r.refused(
		r.browser(confirmation(opened.turn.id), request("save_draft")),
		422,
		"knowledge_source_unavailable",
	);
	await r.unchanged(baseline, opened, proposal);
	await r.confirm(
		"a",
		opened,
		request("save_draft", { sources: r.rule.sources }),
	);
});

test("KD-01 locks every distinct requested source on fresh and upgraded schemas", async (t) => {
	const r = await rig(t);
	const migration = await readSchema("add-doc-knowledge-draft-source-lock.sql");
	const definition = () =>
		r.store(
			"select pg_get_functiondef('lock_knowledge_draft_sources(jsonb)'::regprocedure)",
		);
	const fresh = await definition();
	await r.db.query("drop function lock_knowledge_draft_sources(jsonb)");
	await r.db.query(migration);
	await r.db.query(migration);
	assert.deepEqual(await definition(), fresh);

	const sources = [
		{ deal_id: r.deal },
		{ activity_id: r.sharedMail },
		{ document_id: r.document },
	];
	await r.db.query("begin; set local role engine");
	try {
		await r.db.query("select set_config('engine.user_id', $1, true)", [
			r.actors.a,
		]);
		const lock = (requested: typeof sources) =>
			r.store("select lock_knowledge_draft_sources($1::jsonb) as locked", [
				JSON.stringify(requested),
			]);
		assert.deepEqual(await lock([...sources, ...sources]), [{ locked: true }]);
		const missing = randomUUID();
		for (const source of [
			{ deal_id: missing },
			{ activity_id: missing },
			{ document_id: missing },
		]) {
			assert.deepEqual(await lock([...sources, source]), [{ locked: false }]);
		}
	} finally {
		await r.db.query("rollback");
	}
});

test("KD-01 rolls back confirmation when the other partner loses source access while it waits", async (t) => {
	const r = await rig(t);
	const opened = await r.pending("a");
	const payload = request("approve_live", {
		sources: [{ document_id: r.document }, { activity_id: r.sharedMail }],
	});
	const baseline = await r.snapshot();
	assert.deepEqual(await r.access(r.sharedMail, r.document), [
		{ a: true, b: true },
	]);

	await r.db.query("begin; set local engine.job = 'old_system'");
	let response: Promise<Response>;
	try {
		await r.db.query("select from document where id = $1 for update", [
			r.document,
		]);
		response = r.browser(confirmation(opened.turn.id), payload);
		await waitForLock(r.db, "transactionid");
		await r.db.query(
			"delete from email_mailbox where activity_id = $1 and user_id = $2",
			[r.sharedMail, r.actors.b],
		);
		await r.db.query("commit");
	} catch (error) {
		await r.db.query("rollback");
		throw error;
	}

	assert.deepEqual(await r.access(r.sharedMail, r.document), [
		{ a: true, b: false },
	]);
	await r.refused(response, 422, "knowledge_source_unavailable");
	await r.unchanged(baseline, opened, r.rule);
});

test("KD-01 mailbox revocation waits for confirmation to commit", async (t) => {
	const r = await rig(t);
	await installTransitionProbe(r);
	const opened = await r.pending("a");
	const payload = request("approve_live", {
		...approvalEdits,
		sources: [{ document_id: r.document }, { activity_id: r.sharedMail }],
	});
	assert.deepEqual(await r.access(r.sharedMail, r.document), [
		{ a: true, b: true },
	]);
	const revoker = new pg.Client({
		connectionString: r.connectionString,
		options: "-c search_path=next -c engine.job=old_system",
	});
	await revoker.connect();
	try {
		const {
			rows: [revokerBackend],
		} = await revoker.query<{ pid: number }>("select pg_backend_pid() as pid");
		assert.ok(revokerBackend);
		await r.db.query("select pg_advisory_lock(1824, 23)");
		const confirming = r.browser(confirmation(opened.turn.id), payload);
		const confirmed = Promise.allSettled([confirming]);
		let revoked: Promise<[PromiseSettledResult<pg.QueryResult>]> | undefined;
		try {
			const [confirmationPid] = await waitForLock(r.db, "advisory");
			assert.ok(confirmationPid);
			revoked = Promise.allSettled([
				revoker.query(
					"delete from email_mailbox where activity_id = $1 and user_id = $2",
					[r.sharedMail, r.actors.b],
				),
			]);
			assert.deepEqual(
				await waitForLock(r.db, "transactionid", 1, confirmationPid),
				[revokerBackend.pid],
			);
		} finally {
			await r.db.query("select pg_advisory_unlock(1824, 23)");
			await Promise.all([confirmed, revoked]);
		}

		const [revocation] = await revoked;
		assert.equal(revocation?.status, "fulfilled");
		assert.equal(revocation.value.rowCount, 1);
		const receipt = await json<Receipt>(confirming);
		exactResult(receipt, "approve_live", "approved");
		await receiptState(r, opened, "a", receipt, payload);
		assert.deepEqual(await r.access(r.sharedMail, r.document), [
			{ a: true, b: false },
		]);
	} finally {
		await revoker.end();
	}
});

for (const control of [
	"noncurrent",
	"expired",
	"inaccessible",
	"reference",
] as const) {
	test(`R29 keeps the predecessor eligible with a ${control} replacement`, async (t) => {
		const r = await rig(t);
		const item = randomUUID();
		switch (control) {
			case "noncurrent":
				await r.seedVersion(item, { days: 2, parent: r.predecessor });
				await r.seedVersion(item);
				assert.deepEqual(
					await r.store(
						"select version from knowledge_supersession where item_id = $1",
						[item],
					),
					[{ version: 1 }],
				);
				break;
			case "expired":
				await r.seedVersion(item, {
					days: 2,
					parent: r.predecessor,
					expires: true,
				});
				assert.deepEqual(
					await r.store(
						"select expires_on = knowledge_business_day() as expired from knowledge_revision where item_id = $1",
						[item],
					),
					[{ expired: true }],
				);
				break;
			case "inaccessible":
				await approveOnSharedMail(r.db, r.bMail, () =>
					r.seedVersion(item, { parent: r.predecessor, activity: r.bMail }),
				);
				assert.deepEqual(await r.access(r.bMail, null), [
					{ a: false, b: true },
				]);
				break;
			case "reference":
				await r.seedVersion(item, { lesson: true });
				break;
		}
		const baseline = await r.snapshot();
		const cards = await r.search(
			"a",
			await r.reader(),
			control === "expired"
				? { ...searchInput, kinds: ["company_rule", "lender_term"] }
				: searchInput,
		);
		const ids = cards.map(({ item_id }) => item_id).sort();
		const expected =
			control === "noncurrent" ? [r.predecessor, item].sort() : [r.predecessor];
		assert.deepEqual(ids, expected);
		if (control === "noncurrent")
			assert.equal(cards.find(({ item_id }) => item_id === item)?.version, 2);
		await r.unchanged(baseline);
	});
}

test("R42 projects create, historical edit and reload for old and opted-in owners", async (t) => {
	const r = await rig(t);
	const question = "Capture the renewal guidance as shared Knowledge.";
	const key = randomUUID();
	const opened = await r.pending("a", r.rule, { key });
	const confirmed = await r.confirm("a", opened, request("save_draft"));
	const baseline = await r.snapshot();
	const verifyProjection = (
		legacy: Turn | undefined,
		compatible: Turn | undefined,
	) => {
		assert.ok(legacy?.answer && compatible?.answer);
		assert.equal(legacy.answer.proposal, null);
		assert.equal(legacy.confirmation, null);
		assert.deepEqual(legacy.answer.text, compatible.answer.text);
		assert.deepEqual(compatible.answer.proposal, r.rule);
		assert.deepEqual(compatible.confirmation, confirmed.result);
	};
	verifyProjection(
		(await r.ask("a", question, { key, optIn: false, replay: true })).turn,
		(await r.ask("a", question, { key, replay: true })).turn,
	);
	verifyProjection(
		(await r.history("a", opened, false)).turns[0],
		(await r.history("a", opened)).turns[0],
	);
	assert.deepEqual((await r.inspect(opened)).answer.proposal, r.rule);
	await r.unchanged(baseline);
	const legacy = await r.ask("a", "Add a synthetic deal note.", {
		optIn: false,
	});
	const legacyClaim = await r.claim("a", legacy.turn);
	assert.equal(legacyClaim.turn.context, null);
	await r.tool("a", legacyClaim, "propose_save", r.rule, true);
	assert.equal(
		await (
			await status(r.finish("a", legacyClaim, answer(r.rule)), 422)
		).text(),
		"",
	);
	await r.tool("a", legacyClaim, "find", { query: r.deal, kind: "deal" });
	const legacyProposal = {
		kind: "note",
		source: `deal:${r.deal}`,
		text: "Example renewal note.",
	};
	await status(
		r.finish("a", legacyClaim, answer(legacyProposal, [legacyProposal.source])),
		204,
	);
	const oldCard = (await r.history("a", legacy, false)).turns[0];
	assert.partialDeepStrictEqual(oldCard?.answer?.proposal, {
		kind: "note",
		text: legacyProposal.text,
	});
	assert.deepEqual(oldCard, (await r.history("a", legacy)).turns[0]);

	const edit = `${chat(opened.conversation_id)}/turns/${opened.turn.id}/edit`;
	const correction = { question, idempotency_key: randomUUID() };
	const edited = await json<Chat>(
		r.browser(`${edit}?knowledge_draft=1`, correction),
		202,
	);
	assert.deepEqual((await r.inspect(edited)).context, {
		knowledge_draft: true,
	});
	await status(
		r.finish("a", await r.claim("a", edited.turn), answer(r.rule)),
		204,
	);
	const editReceipt = await r.confirm("a", edited, request("save_draft"));
	const olderEdit = await json<Chat>(r.browser(edit, correction));
	const compatibleEdit = await json<Chat>(
		r.browser(`${edit}?knowledge_draft=1`, correction),
	);
	assert.equal(olderEdit.turn.answer?.proposal, null);
	assert.equal(olderEdit.turn.confirmation, null);
	assert.deepEqual(compatibleEdit.turn.answer?.proposal, r.rule);
	assert.deepEqual(compatibleEdit.turn.confirmation, editReceipt.result);
	const oldNewEdit = await json<Chat>(
		r.browser(edit, { ...correction, idempotency_key: randomUUID() }),
		202,
	);
	assert.equal((await r.inspect(oldNewEdit)).context, null);
});

test("R43 refuses changed action, edit or turn under the same committed key", async (t) => {
	const r = await rig(t);
	const first = await r.pending("b");
	const second = await r.pending("b");
	const approval = request("approve_live", approvalEdits);
	const receipt = await r.confirm("b", first, approval);
	const before = await r.snapshot();
	for (const [turn, payload] of [
		[first, { ...approval, action: "save_draft" }],
		[first, { ...approval, edits: { revision: { title: "Changed example" } } }],
		[second, approval],
	] as const) {
		await r.refused(
			r.browser(confirmation(turn.turn.id), payload, "b"),
			409,
			"key_reuse",
		);
		await r.unchanged(before, second, r.rule);
	}
	assert.deepEqual(
		(await r.history("b", first)).turns[0]?.confirmation,
		receipt.result,
	);
});

test("R44 competing actions produce one committed revision and receipt", async (t) => {
	const r = await rig(t);
	const opened = await r.pending("a");
	const attempts = [request("save_draft"), request("approve_live")];
	await r.db.query("begin");
	let requests: Promise<Response>[] = [];
	try {
		await r.db.query("select id from doc_turn where id = $1 for update", [
			opened.turn.id,
		]);
		requests = attempts.map((payload) =>
			r.browser(confirmation(opened.turn.id), payload),
		);
		await waitForLock(r.db, "transactionid");
		assert.equal((await r.inspect(opened)).confirmation_key, null);
	} finally {
		await r.db.query("rollback");
	}
	const responses = await Promise.all(requests);
	assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
	for (const [index, response] of responses.entries()) {
		const attempt = attempts[index];
		assert.ok(attempt);
		if (response.status === 409) {
			await r.refused(response, 409, "already_confirmed");
			continue;
		}
		const status = attempt.action === "save_draft" ? "draft" : "approved";
		const receipt = await json<Receipt>(response);
		const saved = exactResult(receipt, attempt.action, status);
		await receiptState(r, opened, "a", receipt, attempt);
		await storedGraph(
			r,
			saved,
			"a",
			r.rule.revision.title,
			r.rule.revision.notes,
			["advisory"],
			true,
		);
	}
	assert.deepEqual(
		await r.store(
			`select (select count(*)::int from save_receipt) as receipts,
		(select count(*)::int from knowledge_item where id <> $1) as items`,
			[r.predecessor],
		),
		[{ items: 1, receipts: 1 }],
	);
});

test("R45 reviewed share withholds the private evidence turn and later otherwise-safe card", async (t) => {
	const r = await rig(t);
	const prefix = await r.ask("a", "A shareable opening.");
	await status(
		r.finish("a", await r.claim("a", prefix.turn), answer(null)),
		204,
	);
	const { conversation_id } = prefix;
	const unsafe = await r.ask("a", "Review a private source.", {
		conversation_id,
	});
	const claim = await r.claim("a", unsafe.turn);
	const source = `email:${r.aMail}`;
	await r.tool("a", claim, "read_mail", { activity_id: r.aMail });
	assert.deepEqual(await r.access(r.aMail, null), [{ a: true, b: false }]);
	assert.partialDeepStrictEqual(
		await r.tool(
			"a",
			claim,
			"propose_save",
			{
				...r.rule,
				sources: [{ activity_id: r.aMail }, ...r.rule.sources],
			},
			true,
		),
		{ error: "knowledge_source_unavailable", status: 422 },
	);
	await status(
		r.finish(
			"a",
			claim,
			answer(r.rule, [source], "Synthetic private first suffix."),
		),
		204,
	);
	await r.confirm("a", unsafe, request("save_draft"));
	const later = await r.pending("a", r.lesson, {
		conversation_id,
		text: "Synthetic private later suffix.",
	});
	await r.confirm("a", later, request("approve_live"));
	const before = await r.snapshot();
	const saved = [await r.inspect(unsafe), await r.inspect(later)];
	assert.deepEqual(saved[0]?.share_sources, [{ kind: "email", id: r.aMail }]);
	assert.deepEqual(saved[1]?.share_sources, []);
	const sharedView = await shared(r, prefix);
	assert.deepEqual(
		sharedView.turns.map(({ id }) => id),
		[prefix.turn.id],
	);
	assert.equal(sharedView.withheld_turn_count, 2);
	assert.ok(!JSON.stringify(sharedView).includes("private"));
	assert.deepEqual([await r.inspect(unsafe), await r.inspect(later)], saved);
	await r.unchanged(before);
});

test("R46–R50 reject malformed requests, identity, missing and unknown fields, and wrong proposals without writes", async (t) => {
	const r = await rig(t);
	const opened = await r.pending("a");
	const path = confirmation(opened.turn.id);
	const valid = request("save_draft");
	const baseline = await r.snapshot();
	await r.refused(r.browser(path, "{"), 400, "invalid_json");
	await r.refused(
		r.browser(confirmation("not-a-uuid"), valid),
		404,
		"not_found",
	);
	for (const actor of [null, "invalid"] as const) {
		assert.deepEqual(await json(r.browser(path, valid, actor), 401), {
			error: "unauthorized",
			state: "sign_in_required",
		});
	}
	const missing = await r.refused(
		r.browser(path, { idempotency_key: randomUUID() }),
		400,
		"missing_required",
	);
	assert.deepEqual(missing.fields, ["action"]);
	for (const [body, field] of [
		[{ ...request("save_draft"), action: "publish", edits: {} }, "action"],
		[{ ...request("save_draft"), extra: true }, "extra"],
		[request("save_draft", { extra: true }), "edits"],
		[request("save_draft", { revision: { status: "approved" } }), "edits"],
		[request("save_draft", { revision: { title: null } }), "edits"],
	] as const) {
		const violation = await r.refused(
			r.browser(path, body),
			400,
			"invalid_field_value",
		);
		assert.deepEqual(violation.fields, [field]);
		await r.unchanged(baseline, opened, r.rule);
	}
	const noProposal = await r.ask("a", "Answer a synthetic question.");
	await status(
		r.finish("a", await r.claim("a", noProposal.turn), answer(null)),
		204,
	);
	const old = await r.ask("a", "Add one synthetic note.");
	const claim = await r.claim("a", old.turn);
	await r.tool("a", claim, "find", { query: r.deal, kind: "deal" });
	const source = `deal:${r.deal}`;
	await status(
		r.finish(
			"a",
			claim,
			answer({ kind: "note", source, text: "Example note." }, [source]),
		),
		204,
	);
	for (const { turn } of [noProposal, old]) {
		await r.refused(
			r.browser(confirmation(turn.id), request("save_draft")),
			409,
			"no_proposal",
		);
	}
	await r.unchanged(baseline, opened, r.rule);
	await r.confirm("a", opened, request("save_draft"));
});

test("R51–R52 real SQL decision and writer faults roll back and leave a retryable card", async (t) => {
	const r = await rig(t);
	const stale = await r.pending("a");
	const absentWriter = await r.pending("a");
	const failedWriter = await r.pending("a");
	const baseline = await r.snapshot();
	await r.db.query(`
		create function force_stale_decision() returns trigger language plpgsql as $$
		begin return null; end $$;
		create trigger force_stale_decision before update on knowledge_revision
			for each row execute function force_stale_decision();
	`);
	await r.refused(
		r.browser(confirmation(stale.turn.id), request("approve_live")),
		409,
		"version_conflict",
	);
	await r.unchanged(baseline, stale, r.rule);
	await r.db.query("drop trigger force_stale_decision on knowledge_revision");
	const missing = request("approve_live");
	await r.refused(
		r.browser(confirmation(absentWriter.turn.id), missing, "a", false),
		503,
		"database_unavailable",
	);
	await r.unchanged(baseline, absentWriter, r.rule);
	await r.db.query(`
		create function fail_draft_writer() returns trigger language plpgsql as $$
		begin raise exception 'Synthetic writer failure' using errcode = 'XX000'; end $$;
		create trigger fail_draft_writer before insert on knowledge_revision
			for each row execute function fail_draft_writer();
	`);
	const failed = request("approve_live");
	await r.refused(
		r.browser(confirmation(failedWriter.turn.id), failed),
		503,
		"database_unavailable",
	);
	await r.unchanged(baseline, failedWriter, r.rule);
	await r.db.query("drop trigger fail_draft_writer on knowledge_revision");
	for (const [turn, payload] of [
		[stale, request("approve_live")],
		[absentWriter, missing],
		[failedWriter, failed],
	] as const) {
		const receipt = await r.confirm("a", turn, payload);
		await receiptState(r, turn, "a", receipt, payload);
	}
	assert.deepEqual(
		await r.store("select count(*)::int as count from save_receipt"),
		[{ count: 3 }],
	);
});

async function hosted(
	r: Rig,
	t: TestContext,
	opened: Chat,
	payload: object,
	{ read, correction }: { read?: string; correction?: object } = {},
) {
	await r.db.query(
		"update doc_turn set requeued_at = statement_timestamp() - interval '3 minutes' where id = $1",
		[opened.turn.id],
	);
	const message = (content: object[], stop_reason = "end_turn") =>
		Response.json({
			type: "message",
			role: "assistant",
			stop_reason,
			content,
			usage: { output_tokens: 10 },
		});
	const fetch = t.mock.method(
		globalThis,
		"fetch",
		async (url: string, init: RequestInit) => {
			assert.equal(new URL(url).hostname, "api.anthropic.com");
			assert.equal(typeof init.body, "string");
			const input = JSON.parse(String(init.body));
			assert.equal(
				JSON.parse(input.messages[0].content).turn.id,
				opened.turn.id,
			);
			if (correction && fetch.mock.callCount() > 0)
				assert.deepEqual(JSON.parse(input.messages[0].content).correction, {
					...correction,
					answer: payload,
				});
			if (read && input.messages.length === 1)
				return message(
					[
						{
							type: "tool_use",
							id: "fixture-read",
							name: "read",
							input: { source: read },
						},
					],
					"tool_use",
				);
			if (read)
				assert.match(JSON.stringify(input.messages.at(-1)), /fixture-read/);
			return message([{ type: "text", text: JSON.stringify(payload) }]);
		},
	);
	try {
		await dispatchDocBackup({
			...r.env,
			DOC_BACKUP: "true",
			DOC_BACKUP_API_KEY: "fixture-key",
			DOC_BACKUP_MODEL: "fixture-model",
		});
		assert.equal(fetch.mock.callCount(), read || correction ? 2 : 1);
	} finally {
		fetch.mock.restore();
	}
}

test("R02 and R53 use shared Mac and hosted answer validation and enforce the skill allowlist", async (t) => {
	const r = await rig(t);
	const baseline = await r.snapshot();
	const good = await r.ask("a", "Capture a shareable rule.");
	await hosted(r, t, good, answer(r.rule));
	assert.partialDeepStrictEqual(await r.inspect(good), {
		state: "answered",
		answer: answer(r.rule),
		confirmation_key: null,
	});
	const invalid = { ...r.rule, sources: [] };
	const macInvalid = await r.ask("a", "Capture a shareable rule.");
	const claimed = await r.claim("a", macInvalid.turn);
	const correction = {
		error: "invalid_answer_shape",
		fields: ["proposal.sources"],
	};
	assert.deepEqual(
		await (await status(r.finish("a", claimed, answer(invalid)), 422)).json(),
		{ status: 422, ...correction },
	);
	assert.equal((await r.inspect(macInvalid)).answer, null);
	await status(r.finish("a", claimed, answer(r.rule)), 204);
	const hostedInvalid = await r.ask("a", "Capture a shareable rule.");
	await hosted(r, t, hostedInvalid, answer(invalid), { correction });
	assert.partialDeepStrictEqual(await r.inspect(hostedInvalid), {
		state: "failed",
		answer: null,
		confirmation_key: null,
	});
	const skillPath = `/doc/skill-sessions/deal/${r.deal}/requirement_email`;
	const { conversation_id } = await json<{ conversation_id: string }>(
		r.browser(skillPath, { idempotency_key: randomUUID() }),
	);
	const {
		turns: [skillTurn],
	} = await json<{ turns: Turn[] }>(r.browser(chat(conversation_id)));
	assert.ok(skillTurn);
	const skillClaim = await r.claim("a", skillTurn);
	const source = `deal:${r.deal}`;
	await r.tool("a", skillClaim, "read", { source });
	const skillAnswer = answer(r.rule, [source]);
	assert.equal(
		await (await status(r.finish("a", skillClaim, skillAnswer), 422)).text(),
		"",
	);
	await status(r.finish("a", skillClaim, answer(null, [source])), 204);
	const optedInSkill = await r.ask("a", "Draft an example requirement email.", {
		conversation_id,
	});
	assert.equal(
		Object.hasOwn((await r.inspect(optedInSkill)).context, "knowledge_draft"),
		false,
	);
	await hosted(r, t, optedInSkill, skillAnswer, { read: source });
	assert.partialDeepStrictEqual(await r.inspect(optedInSkill), {
		state: "failed",
		answer: null,
		confirmation_key: null,
	});
	await r.unchanged(baseline);
});

test("a sourced opportunity case saves as a Knowledge draft for review", async (t) => {
	const {
		opportunityDatabase,
		seedOpportunityOutcomes,
		weeklyFixture: f,
	} = await import("./opportunities/fixture.ts");
	const { opportunityLessonCase } = await import("./opportunities/outcomes.ts");
	const { opportunityLessonDraft, saveKnowledgeDraftConfirmation } =
		await import("./doc-knowledge-draft.ts");
	const { nextTransaction } = await import("./next-connection.ts");
	const { stampNextSave } = await import("./next-save.ts");
	const database = await opportunityDatabase(t);
	await seedOpportunityOutcomes(database);
	const result = await nextTransaction(
		database.connectionString,
		"save",
		async (tx) => {
			await stampNextSave(tx, { user: "avery" });
			const lesson = await opportunityLessonCase(
				tx,
				f.soundDeal,
				"2026-01-01",
				"2026-12-15",
			);
			assert.ok(lesson);
			const draft = opportunityLessonDraft(
				lesson.item,
				lesson.origin,
				lesson.trial,
			);
			assert.match(draft.revision.notes, /2 replies from 2 deliveries/);
			return saveKnowledgeDraftConfirmation(tx, draft, "save_draft", undefined);
		},
	);
	assert.equal(result.status, "draft");
	const { rows } = await database.db.query(
		"select deal_id from knowledge_source where item_id = $1",
		[result.item_id],
	);
	assert.deepEqual(rows, [{ deal_id: f.soundDeal }]);
});
