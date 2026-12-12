import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { nextTransaction, setNextReadViewer } from "../next-connection.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import {
	checkMandatoryEmailTemplate,
	draftFromTemplate,
	templateDraftInput,
} from "./draft.ts";
import {
	fillTemplate,
	findUnfilledTemplateSlots,
	parseTemplateFiles,
	pickVariant,
	TemplateFileError,
} from "./template.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const fixtures = fileURLToPath(
	new URL("../fixtures/email-templates", import.meta.url),
);
const loader = fileURLToPath(
	new URL("../../scripts/load-email-templates.ts", import.meta.url),
);
const partner = randomUUID();
const contact = randomUUID();
const lender = randomUUID();
const escrowOne = randomUUID();
const escrowTwo = randomUUID();
const financed = randomUUID();
const undecided = randomUUID();

function load(folder = fixtures) {
	return spawnSync(process.execPath, [loader, folder], {
		encoding: "utf8",
		env: { ...process.env, DATABASE_URL: connectionString },
	});
}

const storedTemplates = async () =>
	(
		await db.query(
			`select v.xmin::text as variant_version, v.financing, v.source_file,
				p.xmin::text as part_version, p.field, p.position, p.kind, p.text, p.label, p.fills_from, p.options
			from email_template_variant v join email_template_part p on p.variant_id = v.id
			order by v.financing, p.field desc, p.position`,
		)
	).rows;

const draft = (request: Parameters<typeof draftFromTemplate>[1]) =>
	nextTransaction(connectionString, "read", async (tx) => {
		await setNextReadViewer(tx, partner);
		return draftFromTemplate(tx, request);
	});

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partner}', 'person', 'Example Partner'), ('${contact}', 'person', 'Robin Example'),
			('${lender}', 'company', 'Example Lending Co'), ('${escrowOne}', 'company', 'Example Escrow One'),
			('${escrowTwo}', 'company', 'Example Escrow Two');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'joe', true);
		insert into phase values ('due_diligence', 'Due diligence') on conflict do nothing;
		insert into deal_kind values ('purchase', 'Purchase') on conflict do nothing;
		insert into role (slug, label) values ('client_contact', 'Client contact'), ('lender', 'Lender'),
			('escrow', 'Escrow') on conflict do nothing;
		insert into deal (id, name, kind, owner_user_id) values
			('${financed}', 'Example Oak Purchase', 'purchase', '${partner}'),
			('${undecided}', 'Example Pine Purchase', 'purchase', '${partner}');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${financed}', '2026-10-01', 'due_diligence'), ('${undecided}', '2026-10-01', 'due_diligence');
		with p as (insert into property (address) values ('100 Example Way') returning id)
		insert into deal_property (deal_id, property_id) select '${financed}', id from p;
		insert into deal_party (deal_id, party_id, role) values
			('${financed}', '${contact}', 'client_contact'), ('${financed}', '${lender}', 'lender'),
			('${financed}', '${escrowOne}', 'escrow'), ('${financed}', '${escrowTwo}', 'escrow'),
			('${undecided}', '${contact}', 'client_contact');
		insert into critical_date (deal_id, kind, due_on, source) values
			('${financed}', 'due_diligence', '2027-01-15', 'Example contract'),
			('${financed}', 'phase_effective_date', '2026-10-01', 'Example contract'),
			('${undecided}', 'due_diligence', '2027-02-01', 'Example contract');
		commit;
		begin; select set_config('engine.user_id', '${partner}', true);
		update critical_date set status = 'open' where kind = 'due_diligence' and deal_id = '${financed}';
		commit;`);
});
after(cleanup);

test("a template's FILL and CHOOSE slots load into rows, and loading the same files again changes nothing", async () => {
	const first = load();
	assert.equal(first.status, 0, first.stderr);
	assert.match(first.stdout, /^changed 2\n/);
	assert.match(
		first.stdout,
		/left for the partner 1\n {2}Example Timeline Financed.emltpl: Partner signature\n$/,
	);
	const stored = await storedTemplates();
	const financedRows = stored.filter((row) => row.financing === "financed");
	assert.deepEqual(
		financedRows.map(({ field, kind, text, label, fills_from, options }) => ({
			field,
			kind,
			...(text !== null && { text }),
			...(label !== null && { label, fills_from }),
			...(options !== null && { options }),
		})),
		[
			{ field: "subject", kind: "text", text: "Example timeline – financed" },
			{ field: "body", kind: "text", text: "Hi " },
			{
				field: "body",
				kind: "fill",
				label: "Client first name",
				fills_from: "party.client_contact.first_name",
			},
			{ field: "body", kind: "text", text: ",\n\nExample text for " },
			{
				field: "body",
				kind: "fill",
				label: "Property address",
				fills_from: "deal.property_address",
			},
			{ field: "body", kind: "text", text: ". The study window ends " },
			{
				field: "body",
				kind: "fill",
				label: "Due Diligence Period end date",
				fills_from: "date.due_diligence",
			},
			{ field: "body", kind: "text", text: ".\nYour lender is " },
			{
				field: "body",
				kind: "fill",
				label: "Lender",
				fills_from: "party.lender.name",
			},
			{ field: "body", kind: "text", text: " and escrow is with " },
			{
				field: "body",
				kind: "fill",
				label: "Escrow agent",
				fills_from: "party.escrow.name",
			},
			{ field: "body", kind: "text", text: ".\nWe will send " },
			{
				field: "body",
				kind: "choose",
				options: ["the survey", "the survey and the title commitment"],
			},
			{ field: "body", kind: "text", text: " next.\n\n" },
			{
				field: "body",
				kind: "fill",
				label: "Partner signature",
				fills_from: null,
			},
		],
	);
	assert.equal(
		financedRows[0]?.source_file,
		"Example Timeline Financed.emltpl",
	);

	const again = load();
	assert.equal(again.status, 0, again.stderr);
	assert.match(again.stdout, /^changed 0\n/);
	assert.deepEqual(await storedTemplates(), stored);

	const edited = await mkdtemp(join(tmpdir(), "email-templates-"));
	await cp(fixtures, edited, { recursive: true });
	const cash = join(edited, "Example Timeline Cash.txt");
	await writeFile(cash, `${await readFile(cash, "utf8")}See you soon.\n`);
	const reloaded = load(edited);
	assert.equal(reloaded.status, 0, reloaded.stderr);
	assert.match(
		reloaded.stdout,
		/^changed 1\n {2}Example Timeline Cash.emltpl\n/,
	);
	const after = await storedTemplates();
	assert.deepEqual(
		after.filter((row) => row.financing === "financed"),
		financedRows,
	);
	assert.match(
		after.filter((row) => row.financing === "cash").at(-1)?.text,
		/See you soon\.$/,
	);
	assert.equal(load().status, 0);
});

test("a file with a broken slot is refused and nothing from its folder is stored", async () => {
	const before = await storedTemplates();
	const broken = await mkdtemp(join(tmpdir(), "email-templates-"));
	await cp(fixtures, broken, { recursive: true });
	await writeFile(
		join(broken, "Example Timeline Cash.txt"),
		"key: due_diligence_timeline\nvariant: financing=cash\n---\nHi [[CHOOSE: only one]]\n",
	);
	const result = load(broken);
	assert.equal(result.status, 1);
	assert.equal(
		result.stderr,
		'Example Timeline Cash.emltpl: Bad choice "[[CHOOSE: only one]]"\n',
	);
	assert.deepEqual(await storedTemplates(), before);
});

test("a folder with two files for the same template variant is refused and stores nothing", async () => {
	const before = await storedTemplates();
	const duplicate = await mkdtemp(join(tmpdir(), "email-templates-"));
	await cp(fixtures, duplicate, { recursive: true });
	await writeFile(
		join(duplicate, "Example Timeline Cash Copy.emltpl"),
		await readFile(join(fixtures, "Example Timeline Cash.emltpl"), "utf8"),
	);
	await writeFile(
		join(duplicate, "Example Timeline Cash Copy.txt"),
		"key: due_diligence_timeline\nvariant: financing=cash, property_type=building\n---\nDuplicate wording.\n",
	);
	const financedTxt = join(duplicate, "Example Timeline Financed.txt");
	await writeFile(
		financedTxt,
		`${await readFile(financedTxt, "utf8")}\nShould not be stored.\n`,
	);
	const result = load(duplicate);
	assert.equal(result.status, 1);
	assert.equal(
		result.stderr,
		"Duplicate variant for due_diligence_timeline in Example Timeline Cash Copy.emltpl and Example Timeline Cash.emltpl\n",
	);
	assert.deepEqual(await storedTemplates(), before);
});

test("the database refuses a choice with one option, a nameless fill and a second copy of a variant", async () => {
	const { rows } = await db.query<{ id: string }>(
		"select id from email_template_variant where financing = 'cash'",
	);
	const variant = rows[0]?.id;
	await assert.rejects(
		db.query(
			`insert into email_template_part (variant_id, field, position, kind, options)
			values ($1, 'body', 900, 'choose', '{only}')`,
			[variant],
		),
		{ code: "23514", constraint: "email_template_part_shape" },
	);
	await assert.rejects(
		db.query(
			`insert into email_template_part (variant_id, field, position, kind, fills_from)
			values ($1, 'body', 901, 'fill', 'deal.name')`,
			[variant],
		),
		{ code: "23514", constraint: "email_template_part_shape" },
	);
	await assert.rejects(
		db.query(
			`insert into email_template_variant (template_key, property_type, financing, source_file)
			values ('due_diligence_timeline', 'building', 'cash', 'Copy.emltpl')`,
		),
		{ code: "23505", constraint: "email_template_variant_once" },
	);
	await assert.rejects(
		db.query(
			`insert into email_template_variant (template_key, source_file)
			values ('not_a_company_template', 'Example.emltpl')`,
		),
		{ code: "23503" },
	);
});

test("applying the template migration again restores a seeded trigger that drifted and leaves matching triggers untouched", async () => {
	const migration = await readSchema("add-email-templates.sql");
	const triggers = async () =>
		(
			await db.query(
				"select template_key, deal_kind, xmin::text as version from email_template_trigger order by template_key",
			)
		).rows;
	await db.query(
		"update email_template_trigger set deal_kind = null where template_key = 'lease_execution'",
	);
	await db.query(migration);
	const restored = await triggers();
	assert.equal(
		restored.find((row) => row.template_key === "lease_execution")?.deal_kind,
		"lease",
	);
	await db.query(migration);
	assert.deepEqual(await triggers(), restored);
});

test("a financed deal in due diligence drafts the financed wording, fills what its records know and lists the rest", async () => {
	assert.deepEqual(await draft({ deal: financed }), {
		status: "drafted",
		template: { key: "due_diligence_timeline", name: "Due diligence timeline" },
		variant: {
			property_type: "building",
			financing: "financed",
			space: null,
			tone: null,
		},
		recipients: ["client"],
		copies: ["deal_partner"],
		subject: "Example timeline – financed",
		body: [
			"Hi Robin,",
			"",
			"Example text for 100 Example Way. The study window ends January 15, 2027.",
			"Your lender is Example Lending Co and escrow is with [[FILL: Escrow agent]].",
			"We will send [[CHOOSE: the survey | the survey and the title commitment]] next.",
			"",
			"[[FILL: Partner signature]]",
		].join("\n"),
		unfilled: [
			{ kind: "fill", field: "body", label: "Escrow agent" },
			{
				kind: "choose",
				field: "body",
				options: ["the survey", "the survey and the title commitment"],
			},
			{ kind: "fill", field: "body", label: "Partner signature" },
		],
	});
});

test("a deal whose records cannot say cash or financed is asked, and the partner's answer picks the cash wording", async () => {
	assert.deepEqual(await draft({ deal: undecided }), {
		status: "choose_variant",
		template: { key: "due_diligence_timeline", name: "Due diligence timeline" },
		questions: [{ axis: "financing", options: ["cash", "financed"] }],
	});
	const cash = await draft({ deal: undecided, answers: { financing: "cash" } });
	assert.equal(cash?.status, "drafted");
	assert.partialDeepStrictEqual(cash, {
		variant: { financing: "cash" },
		subject: "Example cash timeline for Example Pine Purchase",
		body: "Hi Robin,\n\nExample cash text. The study window ends [[FILL: Due Diligence Period end date]].",
		unfilled: [
			{ kind: "fill", field: "body", label: "Due Diligence Period end date" },
		],
	});
	assert.partialDeepStrictEqual(
		await draft({ deal: financed, answers: { financing: "cash" } }),
		{ variant: { financing: "financed" } },
	);
});

test("a named template overrides phase, while closing picks closing documents unless lease execution is requested by event", async () => {
	assert.deepEqual(
		await draft({ deal: financed, template_key: "testimonial_request" }),
		{
			status: "not_loaded",
			template: { key: "testimonial_request", name: "Testimonial request" },
		},
	);
	const lease = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into phase values ('closing', 'Closing') on conflict do nothing;
		insert into deal_kind values ('lease', 'Lease') on conflict do nothing;
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${undecided}', '2026-11-01', 'closing');
		insert into deal (id, name, kind, owner_user_id) values ('${lease}', 'Example Maple Lease', 'lease', '${partner}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${lease}', '2026-11-01', 'closing');
		commit;`);
	assert.deepEqual(await draft({ deal: undecided }), {
		status: "not_loaded",
		template: { key: "closing_documents", name: "Closing documents" },
	});
	assert.deepEqual(await draft({ deal: lease }), {
		status: "not_loaded",
		template: { key: "closing_documents", name: "Closing documents" },
	});
	assert.deepEqual(
		await draft({ deal: lease, event: "attorney_clears_lease" }),
		{
			status: "not_loaded",
			template: { key: "lease_execution", name: "Lease execution" },
		},
	);
	assert.equal(await draft({ deal: randomUUID() }), null);
});

test("negotiation selects the stage template and only uses an event template on request or when the stage has none", async () => {
	const deal = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into phase values ('negotiation', 'Negotiation'), ('research', 'Research') on conflict do nothing;
		insert into deal_kind values ('lease', 'Lease') on conflict do nothing;
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example Elm Lease', 'lease', '${partner}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', '2026-11-01', 'negotiation');
		commit;`);
	assert.partialDeepStrictEqual(await draft({ deal_id: deal }), {
		template: { key: "rfp_loi" },
	});
	assert.partialDeepStrictEqual(
		await draft({ deal_id: deal, event: "landlord_asks_for_financials" }),
		{
			template: { key: "financials" },
		},
	);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', '2026-11-02', 'research');
		commit;`);
	assert.partialDeepStrictEqual(await draft({ deal_id: deal }), {
		template: { key: "agency_follow_up" },
	});
	assert.deepEqual(
		await draft({ deal_id: deal, event: "landlord_asks_for_financials" }),
		{
			status: "no_template",
			phase: "research",
		},
	);
});

test("vendor QuickParts bind a party before deal assignment and apply only valid choices and custom blocks", async () => {
	const vendor = randomUUID();
	const variant = randomUUID();
	const company = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${vendor}', 'person', 'Morgan Example'), ('${company}', 'company', 'Example Studio');
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into role (slug, label, category_of) values ('architect', 'Architect', 'vendor') on conflict do nothing;
		insert into party_role (party_id, role) values
			('${vendor}', 'vendor'), ('${vendor}', 'architect'), ('${company}', 'vendor');
		insert into party_email (party_id, address, label, is_primary) values
			('${vendor}', 'morgan@example.test', 'work', true);
		insert into party_company (person_id, company_id) values ('${vendor}', '${company}');
		insert into email_template_variant (id, template_key, source_file)
			values ('${variant}', 'vendor_meeting_request', 'Example Meeting.emltpl');
		insert into email_template_part (variant_id, field, position, kind, text, label, fills_from, options) values
			('${variant}', 'subject', 0, 'choose', null, null, null, '{Talk,Meet}'),
			('${variant}', 'subject', 1, 'text', ' with ', null, null, null),
			('${variant}', 'subject', 2, 'fill', null, 'Vendor name', 'party.vendor.name', null),
			('${variant}', 'body', 0, 'text', 'Hi ', null, null, null),
			('${variant}', 'body', 1, 'fill', null, 'First name', 'party.vendor.first_name', null),
			('${variant}', 'body', 2, 'text', E',\\n\\nCould we meet ', null, null, null),
			('${variant}', 'body', 3, 'choose', null, null, null, '{Monday,Tuesday}'),
			('${variant}', 'body', 4, 'text', E'?\\n\\nI have ', null, null, null),
			('${variant}', 'body', 5, 'fill', null, 'Vendor email', 'party.vendor.email', null),
			('${variant}', 'body', 6, 'text', E'. Architect: ', null, null, null),
			('${variant}', 'body', 7, 'fill', null, 'Architect name', 'party.architect.name', null),
			('${variant}', 'body', 8, 'text', E'.\\n\\nThanks,\\nExample Partner', null, null, null);
		commit;`);
	const input = templateDraftInput.parse({
		event: "partner_asks_to_meet_vendor",
		vendor_party_id: vendor.toUpperCase(),
		resolved_choices: [
			{ index: 0, chosen: "Meet" },
			{ field: "body", chosen: "Tuesday" },
		],
		custom_blocks: {
			after_opening: "I saw your example work.",
			before_signoff: "Let me know what works.",
			ps: "Bring [[FILL:  Example plans ]].",
		},
	});
	assert.partialDeepStrictEqual(await draft(input), {
		status: "drafted",
		subject: "Meet with Morgan Example",
		body: [
			"Hi Morgan,",
			"I saw your example work.",
			"Could we meet Tuesday?",
			"I have morgan@example.test. Architect: Morgan Example.",
			"Let me know what works.",
			"Thanks,\nExample Partner",
			"P.S. Bring [[FILL:  Example plans ]].",
		].join("\n\n"),
		unfilled: [{ kind: "fill", field: "body", label: "Example plans" }],
	});
	assert.partialDeepStrictEqual(await draft({ ...input, deal: financed }), {
		status: "drafted",
		subject: "Meet with Morgan Example",
	});
	assert.deepEqual(
		await draft({
			...input,
			resolved_choices: [{ index: 1, chosen: "Wednesday" }],
		}),
		{
			status: 422,
			error: "invalid_template_choice",
		},
	);
	assert.deepEqual(
		await draft({ ...input, custom_blocks: { ps: "[[CHOOSE: Monday" } }),
		{
			status: 422,
			error: "invalid_field_value",
		},
	);
	assert.equal(await draft({ ...input, vendor_party_id: contact }), null);
	const firm = await draft({ ...input, vendor_party_id: company });
	assert.equal(firm?.status, "drafted");
	assert.equal(firm.subject, "Meet with Example Studio");
	assert.match(firm.body, /I have morgan@example\.test\./);
});

test("the mandatory-template check requires loaded stage and concept wording and reports undecided axes", async () => {
	assert.equal(load().status, 0);
	const deal = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example Birch Purchase', 'purchase', '${partner}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', '2026-11-01', 'due_diligence');
		insert into knowledge_concept_link (concept, email_template_key, enforcement) values
			('cash_deal_cya', 'due_diligence_timeline', 'mandatory_template'),
			('cash_deal_cya', 'closing_documents', 'mandatory_template');
		commit;`);
	const content = { subject: "Example subject", body: "Example body" };
	const target = { kind: "deal", id: deal } as const;
	const requireTemplate = (
		request: Omit<
			Parameters<typeof checkMandatoryEmailTemplate>[1],
			"content" | "target"
		>,
	) =>
		nextTransaction(connectionString, "read", async (tx) => {
			await setNextReadViewer(tx, partner);
			return checkMandatoryEmailTemplate(tx, { target, content, ...request });
		});
	const timeline = {
		status: 422,
		template_key: "due_diligence_timeline",
		template_name: "Due diligence timeline",
	};
	assert.deepEqual(
		await requireTemplate({ kind: "new_email", deal_id: financed }),
		{
			...timeline,
			error: "template_required",
		},
	);
	assert.equal(
		await requireTemplate({ kind: "reply_draft", deal_id: financed }),
		null,
	);
	assert.deepEqual(
		await requireTemplate({ kind: "reply_draft", deal_id: deal }),
		{
			...timeline,
			error: "template_required",
		},
	);
	assert.deepEqual(
		await requireTemplate({
			kind: "requirement_email",
			deal_id: deal,
			template_drafts: {
				due_diligence_timeline: {
					target,
					template_key: timeline.template_key,
					template_name: timeline.template_name,
					status: "choose_variant",
					unresolved_axes: ["financing"],
				},
			},
		}),
		{
			...timeline,
			error: "template_variant_undecided",
			unresolved_axes: ["financing"],
		},
	);
	assert.equal(
		await requireTemplate({
			kind: "reply_draft",
			concepts: ["cash_deal_cya"],
			template_drafts: {
				due_diligence_timeline: {
					target,
					template_key: timeline.template_key,
					template_name: timeline.template_name,
					status: "drafted",
					content,
				},
			},
		}),
		null,
	);
	assert.equal(await requireTemplate({ kind: "new_email" }), null);
});

test("an agency follow-up names the agreement on file and a replacement agreement invalidates the pending draft", async () => {
	const deal = randomUUID();
	const variant = randomUUID();
	const sent = randomUUID();
	const replacement = randomUUID();
	const signed = randomUUID();
	const file = (
		id: string,
		kind: string,
		version: number,
		supersedes?: string,
	) =>
		`insert into document (id, deal_id, name, r2_bucket, r2_key, content_type, sha256, bytes, kind, version, supersedes_id)
			values ('${id}', '${deal}', 'Example ${id}.pdf', 'deal_documents', 'example/${id}', 'application/pdf',
				repeat('a', 64), 10, '${kind}', ${version}, ${supersedes ? `'${supersedes}'` : "null"});`;
	await db.query(`begin; set local engine.job = 'old_system';
		insert into phase values ('research', 'Research') on conflict do nothing;
		insert into deal_kind values ('lease', 'Lease') on conflict do nothing;
		insert into document_kind values ('representation_agreement', 'Representation agreement'),
			('signed_representation_agreement', 'Signed representation agreement') on conflict do nothing;
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example Fir Lease', 'lease', '${partner}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', '2026-11-01', 'research');
		insert into email_template_variant (id, template_key, source_file)
			values ('${variant}', 'agency_follow_up', 'Example Agency.emltpl');
		insert into email_template_part (variant_id, field, position, kind, text) values
			('${variant}', 'subject', 0, 'text', 'Example agency follow-up'),
			('${variant}', 'body', 0, 'text', 'Please return the example agreement.');
		${file(sent, "representation_agreement", 1)}
		commit;`);
	const content = {
		subject: "Example agency follow-up",
		body: "Please return the example agreement.",
	};
	const drafted = await draft({ deal_id: deal });
	assert.partialDeepStrictEqual(drafted, {
		status: "drafted",
		template: { key: "agency_follow_up" },
		agreement: { status: "sent", sent: { document_id: sent, version: 1 } },
		...content,
	});
	const recorded = (agreement_id: string | null, target = deal) => ({
		agency_follow_up: {
			target: { kind: "deal", id: target } as const,
			template_key: "agency_follow_up",
			template_name: "Agency agreement follow-up",
			status: "drafted" as const,
			content,
			agreement_id,
		},
	});
	const check = (agreement_id: string | null, target = deal) =>
		nextTransaction(connectionString, "read", async (tx) => {
			await setNextReadViewer(tx, partner);
			return checkMandatoryEmailTemplate(tx, {
				kind: "new_email",
				target: { kind: "deal", id: deal },
				content,
				deal_id: deal,
				template_drafts: recorded(agreement_id, target),
			});
		});
	assert.equal(await check(sent), null);
	await db.query(`begin; set local engine.job = 'old_system';
		${file(replacement, "representation_agreement", 2, sent)} commit;`);
	assert.deepEqual(await check(sent), {
		status: 422,
		template_key: "agency_follow_up",
		template_name: "Agency agreement follow-up",
		error: "template_scope_replaced",
	});
	assert.equal(await check(replacement), null);
	assert.equal(await check(null), null);
	assert.equal(await check(sent, randomUUID()), null);
	await db.query(`begin; set local engine.job = 'old_system';
		${file(signed, "signed_representation_agreement", 1)} commit;`);
	assert.partialDeepStrictEqual(await check(replacement), {
		error: "template_scope_replaced",
	});
	assert.partialDeepStrictEqual(await draft({ deal_id: deal }), {
		agreement: { status: "executed", signed: { document_id: signed } },
	});
});

test("slot scanning returns every complete and malformed marker in field order", () => {
	assert.deepEqual(
		findUnfilledTemplateSlots({
			subject: "[[FILL:  Example ]] [[CHOOSE:",
			body: "One [[FILL: incomplete [[CHOOSE: A | B]]\n[[FILL: final]",
		}),
		[
			{ field: "subject", marker: "[[FILL:  Example ]]" },
			{ field: "subject", marker: "[[CHOOSE:" },
			{ field: "body", marker: "[[FILL: incomplete " },
			{ field: "body", marker: "[[CHOOSE: A | B]]" },
			{ field: "body", marker: "[[FILL: final]" },
		],
	);
});

test("phase lookup follows imported_deal_board like boardPhase until a newer phase change supersedes it", async () => {
	const imported = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into phase values ('legal', 'Legal'), ('closing', 'Closing') on conflict do nothing;
		insert into deal (id, name, kind, owner_user_id) values
			('${imported}', 'Example Cedar Purchase', 'purchase', '${partner}');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${imported}', '2026-10-01', 'legal');
		insert into imported_deal_board (deal_id, phase, phase_at) values
			('${imported}', 'due_diligence', '2026-10-01');
		commit;`);
	assert.deepEqual(await draft({ deal: imported }), {
		status: "choose_variant",
		template: { key: "due_diligence_timeline", name: "Due diligence timeline" },
		questions: [{ axis: "financing", options: ["cash", "financed"] }],
	});
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${imported}', '2026-11-01', 'closing');
		commit;`);
	assert.deepEqual(await draft({ deal: imported }), {
		status: "not_loaded",
		template: { key: "closing_documents", name: "Closing documents" },
	});
});

test("party.<role>.first_name skips honorifics and trailing suffixes and leaves ambiguous names unfilled", () => {
	const parts = [
		{ field: "body" as const, kind: "text" as const, text: "Hi " },
		{
			field: "body" as const,
			kind: "fill" as const,
			label: "Client first name",
			fills_from: "party.client_contact.first_name",
		},
		{ field: "body" as const, kind: "text" as const, text: "," },
	];
	const fillFor = (name: string) =>
		fillTemplate(parts, {
			name: "Example Deal",
			property_address: null,
			partner_name: null,
			parties: [{ role: "client_contact", kind: "person", name, email: null }],
			confirmed_dates: [],
		});
	for (const [name, expected] of [
		["Dr. Robin Example", "Robin"],
		["Dr Robin Example", "Robin"],
		["  Mr. Robin Example  ", "Robin"],
		["Mrs. Robin Example", "Robin"],
		["Ms. Robin Example", "Robin"],
		["Mx. Robin Example", "Robin"],
		["Dr. Robin Example, DDS", "Robin"],
		["Dr. Robin Example, D.D.S., MS", "Robin"],
		["Dr. Robin Example, Jr.", "Robin"],
		["Dr. Robin Example (Example Clinic)", "Robin"],
		["Dr. Linh Do", "Linh"],
	] as const) {
		assert.deepEqual(fillFor(name), {
			subject: "",
			body: `Hi ${expected},`,
			unfilled: [],
		});
	}
	for (const name of [
		"Dr. Example",
		"Dr. Example, DDS",
		"Dr. Example Jr.",
		"Dr. Example (Example Clinic)",
		"Ms. Example",
		"Example, DDS",
		"Dr.",
		"   ",
		"Dr. R. Example",
		"Example, Robin",
	]) {
		assert.deepEqual(fillFor(name), {
			subject: "",
			body: "Hi [[FILL: Client first name]],",
			unfilled: [{ kind: "fill", field: "body", label: "Client first name" }],
		});
	}
});

test("pickVariant asks about undecided axes without earlier generic fallbacks hiding them", () => {
	const buildingCash = {
		id: "building-cash",
		property_type: "building" as const,
		financing: "cash" as const,
		space: null,
		tone: null,
	};
	const anyFinanced = {
		id: "any-financed",
		property_type: null,
		financing: "financed" as const,
		space: null,
		tone: null,
	};
	assert.deepEqual(pickVariant([buildingCash, anyFinanced], {}), {
		kind: "ask",
		questions: [{ axis: "financing", options: ["cash", "financed"] }],
	});

	const buildingOnly = {
		id: "building-only",
		property_type: "building" as const,
		financing: null,
		space: null,
		tone: null,
	};
	assert.deepEqual(pickVariant([buildingOnly, anyFinanced], {}), {
		kind: "ambiguous",
	});

	const generic = {
		id: "generic",
		property_type: null,
		financing: null,
		space: null,
		tone: null,
	};
	assert.deepEqual(pickVariant([buildingOnly, generic], {}), {
		kind: "picked",
		variant: generic,
	});
});

test("malformed '=' fill annotations are rejected instead of stored as unsourced labels", () => {
	for (const slot of [
		"[[FILL: Due date = ]]",
		"[[FILL: Due date = date.due_diligence typo]]",
		"[[FILL: = deal.name]]",
	]) {
		assert.throws(
			() =>
				parseTemplateFiles({
					name: "Example Bad Fill.emltpl",
					emltpl: "Subject: Example\r\n\r\nBody.\r\n",
					annotated: `key: due_diligence_timeline\n---\n${slot}\n`,
				}),
			TemplateFileError,
		);
	}
});

test("RFC 2047 subject decoding keeps space before plain text and folds whitespace between encoded words", () => {
	const single = parseTemplateFiles({
		name: "Example Subject.emltpl",
		emltpl:
			"From: Example Partner <partner@example.com>\r\n" +
			"Subject: =?utf-8?Q?Example_=E2=80=93?= Building Purchase\r\n" +
			"\r\nBody.\r\n",
		annotated: "key: due_diligence_timeline\n---\nHi.\n",
	});
	assert.deepEqual(
		single.parts.filter((part) => part.field === "subject"),
		[{ field: "subject", kind: "text", text: "Example – Building Purchase" }],
	);

	const adjacent = parseTemplateFiles({
		name: "Example Folded Subject.emltpl",
		emltpl:
			"From: Example Partner <partner@example.com>\r\n" +
			"Subject: =?utf-8?Q?Example_?=\r\n" +
			" =?utf-8?Q?=E2=80=93?= Building Purchase\r\n" +
			"\r\nBody.\r\n",
		annotated: "key: due_diligence_timeline\n---\nHi.\n",
	});
	assert.deepEqual(
		adjacent.parts.filter((part) => part.field === "subject"),
		[{ field: "subject", kind: "text", text: "Example – Building Purchase" }],
	);
});
