import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { after, before, mock, type TestContext, test } from "node:test";
import { docWorkWeeklyMediaType } from "../shared/doc-work.ts";
import { withPartnerAuth } from "./partner-auth.ts";
import { isArguments } from "./save-door.ts";
import { loadAppWorker } from "./test-app-worker.ts";
import { readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

const appWorker = await loadAppWorker();

const origin = "https://app.example.test";
const secret = randomBytes(32).toString("hex");
const { db, setup, cleanup, readerUrl, writerUrl, save } = doorTest();
const authRole = `screen_auth_${randomUUID().replaceAll("-", "")}`;
const authUrl = new URL(writerUrl);
authUrl.username = authRole;
const partners = { joe: randomUUID(), dell: randomUUID() };
type Partner = keyof typeof partners;
const sessions = new Map<Partner, Headers>();
const fixtureId = (id: number) =>
	`00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
const [
	active,
	held,
	closed,
	client,
	vendor,
	person,
	lead,
	brand,
	draft,
	email,
	note,
	step,
	invoice,
	previous,
	current,
] = [
	fixtureId(1),
	fixtureId(2),
	fixtureId(3),
	fixtureId(4),
	fixtureId(5),
	fixtureId(6),
	fixtureId(7),
	fixtureId(8),
	fixtureId(9),
	fixtureId(10),
	fixtureId(11),
	fixtureId(12),
	fixtureId(13),
	fixtureId(14),
	fixtureId(15),
] as const;
const date = "2026-01-05";
const calendarDay = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
}).format(new Date());
// A Central morning, before the noon meeting and the 5 PM rollover of Today's rail.
const calendarNow = new Date(`${calendarDay}T15:00:00Z`);
const meeting = {
	key: "0123456789abcdef",
	title: "Example lease meeting",
	start: `${calendarDay}T18:00:00Z`,
	end: `${calendarDay}T18:30:00Z`,
};
const captureSession = fixtureId(16);
const candidate = fixtureId(17);
const readSchemas = {
	DEALS_READ_SCHEMA: "next",
	HOME_INBOX_READ_SCHEMA: "next",
	LEADS_READ_SCHEMA: "next",
	DIRECTORY_READ_SCHEMA: "next",
	INVOICES_READ_SCHEMA: "next",
	SEARCH_READ_SCHEMA: "next",
	ACTIVITY_READ_SCHEMA: "next",
	RELATIONSHIPS_READ_SCHEMA: "next",
};
const switches = new Set(["deals-from-engine", "deals-saves-from-engine"]);

function carrSpy() {
	const calls: string[] = [];
	const forbidden = (binding: string) => () => {
		calls.push(binding);
		throw new Error(`Unexpected ${binding} call`);
	};
	return {
		calls,
		bindings: {
			CARR: { fetch: forbidden("CARR") },
			CARR_READS: { read: forbidden("CARR_READS") },
			CARR_WATCH_SETTINGS: { run: forbidden("CARR_WATCH_SETTINGS") },
			DOC_SKILL_PUSH: { deliver: forbidden("DOC_SKILL_PUSH") },
		},
	};
}

test("the tripwire records and throws on each retired binding", () => {
	const { calls, bindings } = carrSpy();
	for (const [name, binding] of Object.entries(bindings)) {
		const [invoke] = Object.values(binding);
		assert.ok(invoke);
		assert.throws(invoke, { message: `Unexpected ${name} call` });
	}
	assert.deepEqual(calls, Object.keys(bindings));
});

let mountEngine: (bindings: object) => {
	fetch(request: Request): Response | Promise<Response>;
};
let emailLead: string;

const fetchUrl = (input: Parameters<typeof fetch>[0]) =>
	input instanceof Request ? input.url : String(input);

before(async () => {
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "cloudflare:workers")
				return {
					url: "data:text/javascript,export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env } }",
					shortCircuit: true,
				};
			return nextResolve(specifier, context);
		},
	});
	try {
		const { PartnerApp } = await import("./worker-entry.ts");
		mountEngine = (bindings) => {
			const entry: unknown = Reflect.construct(PartnerApp, [
				undefined,
				bindings,
			]);
			assert.ok(entry instanceof PartnerApp);
			return entry;
		};
	} finally {
		hooks.deregister();
	}

	await setup();
	await db.query(await readSchema("partner-auth.sql"));
	const readerRole = new URL(readerUrl).username;
	await db.query(`grant select on public.actor, public.practice_origination_feed, public.practice_origination_event,
		public.party, public.client, public.v_practice_origination_party_address,
		public.v_capture_candidate_queue, public.v_capture_session_status, public.v_deal_room_event, public.v_deal_room_presence
		to ${readerRole};
		grant execute on function public.practice_address_key(text) to ${readerRole};
		insert into public.actor (slug, kind, display_name) values ('joe', 'human', 'Example Partner One'),
			('dell', 'human', 'Example Partner Two');
		insert into public.capture_session
			(id, nonce, device_id, actor_id, mode, started_at, consent_announced_at, session_token_hash, expires_at, state_at)
			select '${captureSession}', 'example-nonce', 'example-device', id, 'meeting', now(), now(), 'example-hash',
				now() + interval '1 hour', now() from public.actor where slug = 'joe';
		insert into public.capture_candidate
			(id, session_id, idempotency_key, batch_hash, item_index, kind, payload, confidence, evidence_quote)
			values ('${candidate}', '${captureSession}', 'example-key', 'example-batch', 0, 'next_step',
				'{"value":"Example captured step"}', 0.9, 'Example follow-up');`);
	await db.query(`create role ${authRole} login in role engine_partner_auth`);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partners.joe}', 'person', 'Example Partner One'),
			('${partners.dell}', 'person', 'Example Partner Two'),
			('${client}', 'company', 'Example Willow Clinic'),
			('${vendor}', 'company', 'Example Surveyors'),
			('${person}', 'person', 'Example Contact'),
			('${lead}', 'company', 'Example Willow Clinic'),
			('${brand}', 'company', 'Example National Clinics');
		insert into app_user (id, slug, is_account_partner) values ('${partners.joe}', 'joe', true), ('${partners.dell}', 'dell', true);
		insert into how_found values ('inbound', 'Inbound'), ('referral', 'Referral');
		insert into role (slug, label, category_of) values
			('client', 'Client', null), ('lead', 'Lead', null), ('national_account', 'National account', null),
			('vendor', 'Vendor', null), ('surveyor', 'Surveyor', 'vendor');
		insert into stage (role, slug, label) values ('lead', 'new', 'New'), ('lead', 'qualified', 'Qualified'), ('lead', 'opportunity', 'Opportunity');
		update party set how_found = 'referral' where id in ('${client}', '${lead}');
		insert into party_role (party_id, role, stage, owner_user_id) values
			('${client}', 'client', null, null), ('${lead}', 'lead', 'new', null),
			('${vendor}', 'vendor', null, '${partners.joe}'), ('${vendor}', 'surveyor', null, null),
			('${brand}', 'national_account', null, null);
		insert into client (party_id) values ('${client}');
		insert into party_company (person_id, company_id) values ('${person}', '${vendor}');
		insert into party_email (party_id, address, label, is_primary) values ('${person}', 'vendor@example.test', 'work', true);
		insert into national_account (party_id) values ('${brand}');
		insert into client_brand (location_id, brand_id, started_on) values ('${client}', '${brand}', '${date}');
		insert into outside_id (source, value, party_id) values
			('old_system_ref', 'C-701', '${client}'), ('old_system_ref', 'V-702', '${vendor}');
		insert into deal_kind values ('lease', 'Lease');
		insert into phase values ('touring', 'Touring'), ('negotiation', 'Negotiation'), ('closed', 'Closed');
		insert into deal (id, name, kind, owner_user_id) values
			('${active}', 'Example Active Lease', 'lease', '${partners.joe}'),
			('${held}', 'Example Held Lease', 'lease', '${partners.dell}'),
			('${closed}', 'Example Closed Lease', 'lease', '${partners.joe}');
		insert into deal_party (deal_id, party_id, role)
			select id, '${client}', 'client' from deal;
		insert into deal_party (deal_id, party_id, role) values ('${active}', '${vendor}', 'vendor');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${active}', '${date}', 'touring'), ('${held}', '${date}', 'touring'), ('${closed}', '${date}', 'closed');
		select set_config('engine.user_id', '${partners.dell}', true);
		update deal set parking_reason = 'client_paused', parking_note = 'Example hold' where id = '${held}';
		select set_config('engine.user_id', '', true);
		insert into commission_tier (user_id, from_deal, partner_user_id, closing_share)
			values ('${partners.joe}', 1, '${partners.dell}', 0.75);
		insert into commission (deal_id, gross) values ('${closed}', 100);
		insert into commission_payment (id, deal_id, amount, invoiced_on, due_on)
			values ('${invoice}', '${closed}', 100, '2026-01-06', '2026-02-06');
		insert into next_step (id, owner_party_id, deal_id, what, due_on)
			values ('${step}', '${partners.joe}', '${active}', 'Check the example lease', '${date}');
		insert into activity (id, kind, happened_at, summary) values
			('${email}', 'email', '${date}', 'Example submitted a plan'),
			('${note}', 'note', '${date}', 'Example lease discussion');
		insert into activity_about (activity_id, party_id) values ('${email}', '${partners.joe}');
		insert into activity_about (activity_id, deal_id) values ('${note}', '${active}');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${email}', 'plan@example.test', 'sender@example.test', 'Example plan', 'Please review.');
		insert into email_mailbox (activity_id, user_id) values ('${email}', '${partners.joe}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body)
			values ('${draft}', '${email}', '${partners.joe}', 'old_system', 'Please review.',
				'Re: Example plan', 'I will review.');
		insert into document_kind values ('other', 'Other');
		insert into document (id, deal_id, name, r2_bucket, r2_key, content_type, sha256, bytes, kind)
			values ('${previous}', '${active}', 'Example plan.txt', 'deal_documents', 'example/v1', 'text/plain', repeat('a', 64), 17, 'other');
		insert into document (id, deal_id, name, r2_bucket, r2_key, content_type, sha256, bytes, kind, version, supersedes_id)
			values ('${current}', '${active}', 'Example plan.txt', 'deal_documents', 'example/v2', 'text/plain', repeat('b', 64), 17, 'other', 2, '${previous}');
		commit;`);

	const fixtureFetch = globalThis.fetch;
	const keys = mock.method(
		globalThis,
		"fetch",
		(input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			assert.match(
				fetchUrl(input),
				/^https:\/\/[a-f0-9-]{36}\.example\.cloudflareaccess\.com\/cdn-cgi\/access\/certs$/,
			);
			return fixtureFetch(input, init);
		},
	);
	const [status, intake] = await save(
		{ job: "mail_capture", for_user: "joe" },
		"leads/email-intake",
		{
			idempotency_key: randomUUID(),
			kind: "lead_source",
			happened_at: `${date}T15:00:00Z`,
			email: {
				message_id: "intake@example.test",
				sender: "notices@example.test",
				recipients: [{ address: "partner@example.test", kind: "to" }],
				subject: "Example intake",
				body: "Example Intake Clinic needs help finding space. Contact hello@clinic.example.test.",
			},
			evidence:
				"Example Intake Clinic needs help finding space. Contact hello@clinic.example.test.",
			prospect: {
				kind: "company",
				name: "Example Intake Clinic",
				email: "hello@clinic.example.test",
			},
		},
	);
	assert.equal(status, 201, JSON.stringify(intake));
	assert.ok(typeof intake.party_id === "string");
	emailLead = intake.party_id;
	const [agendaStatus, agenda] = await save(
		{ job: "mail_capture", for_user: "joe" },
		"calendar/agenda",
		{
			schema: "carr-calendar-agenda.v1",
			observed_at: calendarNow.toISOString(),
			items: [meeting],
			follow_up_reviews: [],
			warnings: [],
		},
		"PUT",
	);
	assert.equal(agendaStatus, 200, JSON.stringify(agenda));
	keys.mock.restore();

	for (const partner of ["joe", "dell"] as const) {
		await db.query(
			`insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			 values ($1, $2, $1, $1 || '@example.test', true, now(), now())`,
			[partner, partners[partner]],
		);
		await db.query(
			`insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
			 values ($1, $1, 'google', $2, now(), now())`,
			[partner, `example-${partner}`],
		);
		const headers = await withPartnerAuth(
			{ connectionString: authUrl.href, appOrigin: origin, secret },
			async ({ auth, resolveSession }) => {
				const session = await (
					await auth.$context
				).internalAdapter.createSession(partner);
				assert.ok(session);
				const signature = createHmac("sha256", secret)
					.update(session.token)
					.digest("base64");
				const proof = new Headers({
					cookie: `__Host-doctorcre_session=${encodeURIComponent(`${session.token}.${signature}`)}`,
					origin,
					"sec-fetch-site": "same-origin",
				});
				const signedIn = await resolveSession({ origin, headers: proof });
				assert.ok(signedIn);
				proof.set("x-carr-csrf", signedIn.csrfToken);
				return proof;
			},
		);
		sessions.set(partner, headers);
	}
});

after(async () => {
	await db.query(`rollback; drop role if exists ${authRole}`);
	await cleanup();
});

const files = new Map([
	["example/v1", "Example version 1"],
	["example/v2", "Example version 2"],
]);

type Command = {
	path: string;
	body?: object;
	partner?: Partner;
	accept?: string;
};

function screen(t: TestContext) {
	const { calls, bindings } = carrSpy();
	t.mock.method(globalThis, "fetch", (input: Parameters<typeof fetch>[0]) => {
		const url = fetchUrl(input);
		calls.push(url);
		throw new Error(`Unexpected outbound fetch to ${url}`);
	});
	const engine = mountEngine({
		...bindings,
		...readSchemas,
		DATABASE: { connectionString: readerUrl },
		DATABASE_WRITER: { connectionString: writerUrl },
		PARTNER_AUTH_DATABASE: { connectionString: authUrl.href },
		PARTNER_AUTH_SECRET: secret,
		PARTNER_APP_ORIGIN: origin,
		DEAL_DOCUMENTS: {
			get: async (key: string) =>
				files.has(key) ? new Response(files.get(key)) : null,
		},
	});
	const send = async (
		{ path, body, partner = "joe", accept }: Command,
		outage = false,
	) => {
		const headers = new Headers(sessions.get(partner));
		if (body) headers.set("content-type", "application/json");
		if (accept) headers.set("accept", accept);
		const request = new Request(
			origin + path,
			body
				? { headers, method: "POST", body: JSON.stringify(body) }
				: { headers },
		);
		const env = {
			...bindings,
			GIT_SHA: "0".repeat(40),
			APP_ENV: "staging",
			PARTNER_SIGN_IN: "engine",
			ENGINE: {
				fetch: () =>
					assert.fail("Partner traffic must use the named Engine entrypoint"),
			},
			PARTNER_APP: outage
				? {
						fetch: () => {
							throw new Error("Example network failure");
						},
					}
				: engine,
			ENGINE_ROUTING: {
				get: async (key: string) => (switches.has(key) ? "on" : null),
			},
		};
		try {
			return await appWorker.fetch(request, env);
		} finally {
			assert.deepEqual(calls, [], path);
		}
	};
	return send;
}

const api = (path: string) => `/api/engine/${path}`;
const rpc = (name: string, args: object = {}): Command => ({
	path: "/mcp",
	body: {
		jsonrpc: "2.0",
		id: "synthetic",
		method: "tools/call",
		params: { name, arguments: args },
	},
});

function record(value: unknown) {
	assert.ok(isArguments(value), JSON.stringify(value));
	return value;
}

function rows(value: unknown) {
	assert.ok(Array.isArray(value), JSON.stringify(value));
	return value.map(record);
}

async function result(
	send: ReturnType<typeof screen>,
	command: Command,
	status = 200,
) {
	const response = await send(command);
	const body = await response.text();
	assert.equal(response.status, status, `${command.path}: ${body}`);
	return JSON.parse(body) as unknown;
}

async function rpcResult(
	send: ReturnType<typeof screen>,
	command: Command,
	error = false,
) {
	const reply = record(await result(send, command));
	assert.equal(reply.id, "synthetic");
	const envelope = record(reply.result);
	assert.equal(Boolean(envelope.isError), error, JSON.stringify(envelope));
	const text = rows(envelope.content)[0]?.text;
	assert.ok(typeof text === "string");
	return record(JSON.parse(text));
}

const scenarios = [
	{
		group: "Deals, Prospects and National Accounts",
		outage: rpc("deal-room-board", { workspace: "team" }),
		invalid: { path: "/pipeline/changes?cursor=bad-cursor" },
		invalidError: "invalid_cursor",
		closed: rpc("review-deal"),
		closedError: "old_save_closed",
	},
	{
		group: "Leads and Charts",
		outage: rpc("quiet-follow-ups"),
		invalid: { path: api("reasons-to-reach-out?limit=0") },
		invalidError: "unhandled_verb_failure",
		closed: rpc("approve-lead-draft"),
		closedError: "old_save_closed",
	},
	{
		group: "Home, Calendar, mail and invoices",
		outage: { path: api("home/today") },
		invalid: { path: api("home/today?owner=unknown") },
		invalidError: "unknown_owner",
		closed: rpc("answer-board-question", {
			board_id: "calendar-agenda",
			question_id: "example",
		}),
		closedError: "home_routing_changed",
	},
	{
		group: "Directory and Search",
		outage: { path: "/api/v1/business/vendors?contract=vendor-directory.v1" },
		invalid: { path: api("find?query=") },
		invalidError: "missing_required",
		closed: rpc("merge-vendor-rows"),
		closedError: "old_save_closed",
	},
	{
		group: "Doc and filed documents",
		outage: { path: api("doc/conversations") },
		invalid: {
			path: api("doc/turns"),
			body: { idempotency_key: randomUUID(), question: " " },
		},
		invalidError: "invalid_field_value",
		closed: rpc("resolve-fact-review"),
		closedError: "old_save_closed",
	},
];

for (const scenario of scenarios) {
	test(`${scenario.group} rejects malformed input and old writes, and reports Engine outages`, async (t) => {
		const send = screen(t);
		assert.equal(
			record(await result(send, scenario.invalid, 400)).error,
			scenario.invalidError,
		);
		assert.equal(
			(await rpcResult(send, scenario.closed, true)).error,
			scenario.closedError,
		);
		const response = await send(scenario.outage, true);
		assert.equal(response.status, 503);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), { error: "engine_unavailable" });
	});
}

test("Deals preserves both partners' active and held records and deal-save receipts", async (t) => {
	const send = screen(t);
	for (const partner of ["joe", "dell"] as const) {
		const board = await rpcResult(send, {
			...rpc("deal-room-board", { workspace: "all" }),
			partner,
		});
		assert.partialDeepStrictEqual(board, {
			board_from_engine: true,
			actor: partner,
			engine_prospects: true,
			next_deal_saves: true,
			deals: [
				{ id: active, owner: "joe", operating_state: "active" },
				{ id: held, owner: "dell", operating_state: "parked" },
			],
		});
	}
	const detail = () => rpcResult(send, rpc("get-deal-room", { deal: active }));
	const opened = await detail();
	assert.partialDeepStrictEqual(opened, {
		deal_id: active,
		name: "Example Active Lease",
		next_deal_saves: true,
	});
	assert.partialDeepStrictEqual(
		await rpcResult(
			send,
			rpc("search-parties-v1", { query: "Example Contact" }),
		),
		{
			parties: [{ id: person, display_name: "Example Contact" }],
		},
	);
	const queue = await rpcResult(send, rpc("capture-queue"));
	assert.partialDeepStrictEqual(queue.candidates, [
		{ id: candidate, session_id: captureSession, kind: "next_step" },
	]);
	const feed = await result(send, { path: "/pipeline/changes" });
	assert.partialDeepStrictEqual(feed, {
		cursor: "",
		events: [],
		capture_sessions: [
			{ session_id: captureSession, device_id: "example-device" },
		],
	});

	const move = {
		deal: active,
		field: "phase",
		value: "negotiation",
		phase_from: "touring",
		seen_change_id: opened.seen,
		idempotency_key: randomUUID(),
	};
	const moved = await rpcResult(send, rpc("patch-deal-field", move));
	assert.partialDeepStrictEqual(moved, { deal_id: active });
	assert.deepEqual(await rpcResult(send, rpc("patch-deal-field", move)), {
		...moved,
		replayed: true,
	});
	assert.equal(
		(
			await rpcResult(
				send,
				rpc("patch-deal-field", { ...move, idempotency_key: randomUUID() }),
				true,
			)
		).error,
		"version_conflict",
	);
	assert.equal((await detail()).phase, "negotiation");

	const history = record(
		await result(send, { path: api(`deals/${active}/field-history/phase`) }),
	);
	assert.partialDeepStrictEqual(rows(history.changes)[0], {
		prior_phase: "touring",
		phase: "negotiation",
	});
});

test("Prospects and National Accounts read and save through the partner routes", async (t) => {
	const send = screen(t);
	const prospects = record(
		await result(send, { path: api("prospects?owner=all") }),
	);
	assert.ok(Array.isArray(prospects.prospects));
	const added = record(
		await result(
			send,
			{
				path: api("prospects"),
				body: {
					idempotency_key: randomUUID(),
					name: "Example Prospect",
					kind: "company",
					how_found: "referral",
				},
			},
			201,
		),
	);
	assert.equal(typeof added.party_id, "string");
	assert.match(
		JSON.stringify(
			await result(send, { path: api(`prospects/${added.party_id}`) }),
		),
		/Example Prospect/,
	);
	assert.deepEqual(
		await result(send, { path: api(`national-accounts/${brand}/locations`) }),
		[{ party_id: client, name: "Example Willow Clinic", kind: "company" }],
	);
	const create = rpc("create-national-account", {
		name: "Example New National Account",
		owner: "dell",
		force_new: true,
		next_deal_save: true,
		idempotency_key: randomUUID(),
	});
	const account = await rpcResult(send, create);
	assert.partialDeepStrictEqual(account, { owner: "dell" });
	assert.equal(typeof account.account_client_id, "string");
	assert.deepEqual(await rpcResult(send, create), {
		...account,
		replayed: true,
	});
});

test("Leads and Charts read the new workspace and keep claim, stage, link and acknowledgement saves", async (t) => {
	const send = screen(t);
	const open = async (id: string) =>
		record(
			(
				await rpcResult(
					send,
					rpc("lead-board", { workspace: "leads", lead_id: id }),
				)
			).detail,
		);
	const leadBoard = await rpcResult(
		send,
		rpc("lead-board", { workspace: "leads" }),
	);
	assert.ok(rows(leadBoard.leads).some((row) => row.id === lead));
	assert.ok(
		Array.isArray((await rpcResult(send, rpc("quiet-follow-ups"))).proposals),
	);
	assert.equal(
		(await rpcResult(send, rpc("list-practice-origination"))).contract,
		"practice-origination.v1",
	);
	assert.equal(
		(await rpcResult(send, rpc("ideal-client-profile"))).schema_version,
		"ideal-client-profile.v1",
	);

	async function change(id: string, verb: string, fields: object = {}) {
		const command = rpc(verb, {
			lead_id: id,
			base_version: (await open(id)).base_version,
			expected_actor: "joe",
			idempotency_key: randomUUID(),
			...fields,
		});
		assert.equal((await rpcResult(send, command)).ok, true);
	}
	await change(lead, "claim-lead");
	assert.equal((await open(lead)).owner, "joe");
	await change(lead, "update-lead", { fields: { stage: "qualified" } });
	const qualified = await open(lead);
	assert.equal(qualified.stage, "qualified");
	assert.partialDeepStrictEqual(rows(qualified.stage_history)[0], {
		stage: "qualified",
	});
	await change(lead, "link-lead-client", {
		confirmed: true,
		client_id: client,
	});
	assert.partialDeepStrictEqual(await open(lead), {
		linked_client: true,
		client_id: client,
	});

	assert.equal((await open(emailLead)).new_from_email, true);
	await change(emailLead, "acknowledge-lead-email");
	assert.equal((await open(emailLead)).new_from_email, false);
});

test("Home, Calendar and mail read the partner's Today and inbox and persist decisions", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: calendarNow });
	const send = screen(t);
	const read = async (path: string) =>
		record(await result(send, { path: api(path) }));
	const today = await read("home/today?owner=joe");
	assert.partialDeepStrictEqual(today, {
		schema_version: "home-today.v1",
		viewer: "joe",
		owner: "joe",
	});
	assert.match(JSON.stringify(today.reminders), /Check the example lease/);
	assert.match(JSON.stringify(today.meetings), /Example lease meeting/);
	assert.match(
		JSON.stringify(
			await read(`calendar/meetings?from=${calendarDay}&to=${calendarDay}`),
		),
		/Example lease meeting/,
	);
	const inbox = await read("home/inbox?view=dashboard&contract=home-inbox.v6");
	const items = rows(record(inbox.reminders).items);
	const stepCard = items.find(
		({ item_id }) => item_id === `next_action:${step}`,
	);
	assert.ok(stepCard);
	const draftCard = await read(`home/cards/reply_draft:${draft}`);
	assert.equal(draftCard.item_id, `reply_draft:${draft}`);
	assert.equal((await read(`reply-drafts/${draft}`)).body, "I will review.");
	assert.partialDeepStrictEqual(
		await result(send, {
			path: api(`reply-drafts/${draft}/edit`),
			body: {
				idempotency_key: randomUUID(),
				version: 1,
				subject: "Re: Example plan",
				body: "I reviewed it.",
			},
		}),
		{ version: 2 },
	);
	assert.equal((await read(`reply-drafts/${draft}`)).body, "I reviewed it.");
	const marked = record(
		await result(send, {
			path: api("home/marks"),
			body: {
				idempotency_key: randomUUID(),
				action: "snooze",
				item_id: stepCard.item_id,
				base_version: stepCard.base_version,
				until: "2099-01-01T12:00:00Z",
			},
		}),
	);
	assert.match(String(marked.base_version), /:snoozed$/);

	const latest = record(
		rows((await read(`deals/${active}`)).next_actions).find(
			(action) => action.id === step,
		),
	);
	const ended = await result(send, {
		path: api(`next-steps/${step}/end`),
		body: {
			idempotency_key: randomUUID(),
			base_version: latest.change_id,
			resolution: "done",
		},
	});
	assert.partialDeepStrictEqual(ended, { status: "done" });
});

test("Home boot answers each first Home read as that read's own route does, for each partner", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: calendarNow });
	const send = screen(t);
	const baseReads = [
		"home/inbox?view=dashboard&contract=home-inbox.v6",
		"doc/work/ranked",
		"doc/work/ready",
		"doc/work",
		"doc/work/pause-offers",
		"home/held-steps",
		"doc/deal-decisions",
		"doc/watches?view=decisions",
		"home/today",
		`calendar/meetings?from=${calendarDay}&to=${calendarDay}`,
		"deals/home-context",
		"calendar/critical-dates",
		"doc/handled?view=updates",
		"home/first-time-senders",
		"lead-management/outreach/daily-batch",
	].map(api);
	const previousDay = (day: string) => {
		const date = new Date(`${day}T00:00:00Z`);
		date.setUTCDate(date.getUTCDate() - 1);
		return date.toISOString().slice(0, 10);
	};
	const boots = new Map<Partner, Record<string, unknown>>();
	for (const partner of ["joe", "dell"] as const) {
		const boot = record(
			await result(send, { path: api("home/boot"), partner }),
		);
		const todayHandled = record(boot[api("doc/handled?view=updates")]);
		const emptyToday =
			Array.isArray(todayHandled.items) &&
			todayHandled.items.length === 0 &&
			!(
				Array.isArray(todayHandled.home_notes) && todayHandled.home_notes.length
			);
		const firstReads = [
			...baseReads,
			...(emptyToday && typeof todayHandled.day === "string"
				? [api(`doc/handled?view=updates&day=${previousDay(todayHandled.day)}`)]
				: []),
		];
		assert.deepEqual(Object.keys(boot).sort(), [...firstReads].sort());
		for (const path of firstReads)
			assert.deepEqual(
				boot[path],
				await result(send, {
					path,
					partner,
					...(path.startsWith(api("doc/work")) && {
						accept: docWorkWeeklyMediaType,
					}),
				}),
				`${partner} ${path}`,
			);
		boots.set(partner, boot);
	}
	const dashboard = (partner: Partner) =>
		JSON.stringify(boots.get(partner)?.[baseReads[0] ?? ""]);
	assert.ok(dashboard("joe").includes(`reply_draft:${draft}`));
	assert.ok(!dashboard("dell").includes(`reply_draft:${draft}`));
});

test("Invoices keeps the chronology and shows one paid receipt after replay", async (t) => {
	const send = screen(t);
	const tracker = async () => {
		const row = rows(
			(await rpcResult(send, rpc("read-invoice-tracker"))).entries,
		).find(({ commission_id }) => commission_id === invoice);
		assert.ok(row);
		return row;
	};
	const before = await tracker();
	assert.partialDeepStrictEqual(before, {
		deal_id: closed,
		status: "invoiced",
		commission_invoiced_on: "2026-01-06",
		due_on: "2026-02-06",
		received_on: null,
	});
	const version = before.base_version;
	assert.ok(typeof version === "number");
	const paid = rpc("record-commission-receipt", {
		commission_id: invoice,
		base_version: version,
		received_on: "2026-01-20",
		idempotency_key: randomUUID(),
	});
	const receipt = await rpcResult(send, paid);
	assert.partialDeepStrictEqual(receipt, {
		ok: true,
		id: invoice,
		received_on: "2026-01-20",
		engine_receipt: true,
	});
	assert.ok(
		typeof receipt.base_version === "number" && receipt.base_version > version,
	);
	assert.deepEqual(await rpcResult(send, paid), { ...receipt, replayed: true });
	assert.partialDeepStrictEqual(await tracker(), {
		status: "received",
		commission_invoiced_on: before.commission_invoiced_on,
		due_on: before.due_on,
		received_on: "2026-01-20",
		base_version: receipt.base_version,
	});
});

test("Directory and Search keep typed links, shared relationships and activity", async (t) => {
	const send = screen(t);
	for (const [kind, id, ref] of [
		["clients", client, "C-701"],
		["vendors", vendor, "V-702"],
	] as const) {
		const path = `/api/v1/business/${kind}`;
		const list = record(
			await result(send, { path: `${path}?contract=vendor-directory.v1` }),
		);
		assert.partialDeepStrictEqual(list, { total: 1, rows: [{ id, ref }] });
		const uuid = record(
			await result(send, {
				path: `${path}/${id}?contract=vendor-directory.v2`,
			}),
		);
		const old = record(
			await result(send, {
				path: `${path}/${ref}?contract=vendor-directory.v2`,
			}),
		);
		assert.partialDeepStrictEqual(uuid.record, { id, ref });
		assert.deepEqual(old.record, uuid.record);
	}
	assert.ok(await result(send, { path: "/api/v1/business/vendors/summary" }));
	assert.partialDeepStrictEqual(
		await result(send, {
			path: "/api/v1/business/relationships?contract=relationship-network.v1",
		}),
		{
			can_request_introductions: false,
		},
	);
	assert.match(
		JSON.stringify(
			await rpcResult(send, rpc("find", { query: "Example Surveyors" })),
		),
		/Example Surveyors/,
	);
	assert.match(
		JSON.stringify(
			await rpcResult(
				send,
				rpc("find-and-catch-up", {
					query: "Example Willow Clinic",
					ref: "C-701",
				}),
			),
		),
		/Example lease discussion/,
	);
	assert.ok(
		Array.isArray((await rpcResult(send, rpc("read-vendor-meetings"))).items),
	);
});

test("Doc keeps private conversations private and the viewer opens the requested document version", async (t) => {
	const send = screen(t);
	const question = "Example private screen test";
	const asked = record(
		await result(
			send,
			{
				path: api("doc/turns"),
				body: { question, idempotency_key: randomUUID() },
			},
			202,
		),
	);
	const turn = record(asked.turn);
	const chat = api(`doc/conversations/${asked.conversation_id}`);
	assert.partialDeepStrictEqual(await result(send, { path: chat }), {
		turns: [{ id: turn.id, question }],
	});
	assert.equal((await send({ path: chat, partner: "dell" })).status, 404);
	const ownChats = record(
		await result(send, { path: api("doc/conversations") }),
	);
	const otherChats = record(
		await result(send, { path: api("doc/conversations"), partner: "dell" }),
	);
	assert.partialDeepStrictEqual(ownChats, {
		conversations: [{ id: asked.conversation_id }],
	});
	assert.deepEqual(otherChats.conversations, []);
	const shares = record(await result(send, { path: `${chat}/shares` }));
	assert.deepEqual(shares.shares, []);

	await db.query(
		`update doc_turn set state = 'working', claim_id = gen_random_uuid(),
		claim_until = now() + interval '1 minute', claim_state = '{"reads":0,"sources":{}}' where id = $1`,
		[turn.id],
	);
	const answer = {
		kind: "answer",
		text: "Example approved answer",
		sources: [],
		proposal: null,
	};
	await db.query(
		`update doc_turn set state = 'answered', claim_id = null, claim_until = null,
		claim_state = null, answer = $2, continuity_sources_complete = true where id = $1`,
		[turn.id, answer],
	);
	const recipient = { recipient_user_id: partners.dell };
	const preview = record(
		await result(send, { path: `${chat}/shares/preview`, body: recipient }),
	);
	const shared = record(
		await result(
			send,
			{
				path: `${chat}/shares`,
				body: {
					...recipient,
					review_token: preview.review_token,
				},
			},
			201,
		),
	);
	const received = await result(send, {
		path: api(`doc/shares/${shared.share_id}`),
		partner: "dell",
	});
	assert.partialDeepStrictEqual(received, {
		turns: [{ id: turn.id, question, answer }],
	});
	assert.equal((await send({ path: chat, partner: "dell" })).status, 404);

	const documents = record(
		await result(send, { path: api(`deals/${active}`) }),
	).documents;
	assert.partialDeepStrictEqual(documents, [{ id: current, version: 2 }]);
	assert.deepEqual(
		record(await result(send, { path: api(`deals/${held}`) })).documents,
		[],
	);
	for (const [id, text] of [
		[previous, "Example version 1"],
		[current, "Example version 2"],
	] as const) {
		const opened = await send({ path: api(`documents/${id}`) });
		assert.equal(opened.status, 200);
		assert.equal(opened.headers.get("cache-control"), "no-store");
		assert.equal(await opened.text(), text);
	}
	assert.equal(
		(await send({ path: api(`deals/${held}/documents/${current}/text`) }))
			.status,
		404,
	);
});
