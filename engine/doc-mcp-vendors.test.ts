import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import {
	claim,
	cleanup,
	db,
	issue,
	other,
	owner,
	send,
	setup,
	tool,
	validateAnswer,
} from "./test-doc-mcp.ts";

const avoided = randomUUID();
const core = randomUUID();
const directoryFirm = randomUUID();
const otherFirm = randomUUID();
const coreContact = randomUUID();
const formerContact = randomUUID();
const heldFirm = randomUUID();
const guardedFirm = randomUUID();
const heldContact = randomUUID();
const blankContact = randomUUID();
const eligibleContact = randomUUID();
const vendorNote = randomUUID();
const dellMail = randomUUID();

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label, category_of) values ('vendor', 'Vendor', null), ('lender', 'Lender', 'vendor');
		insert into party (id, kind, name) values
			('${avoided}', 'company', 'Example Aspen Lending'), ('${core}', 'company', 'Example Zinnia Lending');
		insert into party_role (party_id, role, relationship_level, disposition, disposition_reason) values
			('${avoided}', 'vendor', null, 'avoid', 'Example ruling'), ('${core}', 'vendor', 3, null, null);
		insert into party_role (party_id, role) values ('${avoided}', 'lender'), ('${core}', 'lender');
		insert into party (id, kind, name) values
			('${coreContact}', 'person', 'Example Wren Banker'), ('${formerContact}', 'person', 'Example Finch Banker');
		insert into party_company (person_id, company_id, started_on, ended_on) values
			('${coreContact}', '${core}', '2025-01-01', null), ('${formerContact}', '${core}', '2020-01-01', '2024-01-01');
		insert into party_email (party_id, address, label, is_primary) values
			('${coreContact}', 'wren@example.test', 'work', true), ('${formerContact}', 'finch@example.test', 'work', true);
		insert into party_phone (party_id, number, extension, label, is_primary) values
			('${core}', '+14055550100', '12', 'work', true), ('${coreContact}', '+14055550111', null, 'mobile', true),
			('${formerContact}', '+14055550199', null, 'work', true);
		insert into party (id, kind, name) values
			('${heldFirm}', 'company', 'Example Hazel Lending'), ('${guardedFirm}', 'company', 'Example Ivy Lending'),
			('${heldContact}', 'person', 'Example Heron Banker'), ('${blankContact}', 'person', ' '),
			('${eligibleContact}', 'person', 'Example Ibis Banker');
		insert into party_role (party_id, role, relationship_level) values
			('${heldFirm}', 'vendor', 3), ('${guardedFirm}', 'vendor', 3);
		insert into party_company (person_id, company_id) values
			('${heldContact}', '${guardedFirm}'), ('${blankContact}', '${guardedFirm}'), ('${eligibleContact}', '${guardedFirm}');
		insert into party_email (party_id, address, label, is_primary, created_at) values
			('${heldFirm}', 'hazel@example.test', 'work', true, '2025-01-01'),
			('${heldContact}', 'heron@example.test', 'work', true, '2025-01-01'),
			('${blankContact}', 'blank@example.test', 'work', true, '2025-01-02'),
			('${eligibleContact}', 'ibis@example.test', 'work', true, '2025-01-03');
		insert into party_phone (party_id, number, label, is_primary) values
			('${heldFirm}', '+14055550122', 'work', true), ('${heldContact}', '+14055550133', 'work', true);
		insert into do_not_contact (party_id, reason) values
			('${heldFirm}', 'Example firm asked us to stop'), ('${heldContact}', 'Example banker asked us to stop');
		insert into activity (id, kind, happened_at, summary) values
			('${vendorNote}', 'note', '2026-01-02', 'Example shared lender note.'),
			('${dellMail}', 'email', '2026-01-03', 'Example private lender mail summary.');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${dellMail}', 'lender-dell@example.test', 'lender@example.test', 'Example lender terms', 'Private.');
		insert into email_mailbox (activity_id, user_id) values ('${dellMail}', '${other}');
		insert into activity_about (activity_id, party_id) values ('${vendorNote}', '${core}'), ('${dellMail}', '${core}');
		set local engine.job = 'corporate_directory';
		insert into corporate_vendor (id, slug, name, mvp, verticals, geography, profile) values
			('${directoryFirm}', 'aardvark-capital', 'Example Aardvark Capital', true, '{dental}', '{Nationwide}', 'Example practice loans'),
			('${otherFirm}', 'beacon-capital', 'Example Beacon Capital', false, '{medical}', '{TX}', null);
		insert into corporate_vendor_category (corporate_vendor_id, category) values
			('${directoryFirm}', 'lender'), ('${otherFirm}', 'lender');
		commit;`);
});
after(cleanup);

test("Doc lists every local vendor before any corporate directory firm and labels the firms", async () => {
	const { credential } = await issue(owner);
	const request = send(credential, await claim(owner));
	const found = await tool(request, "find_vendors", { category: "lender" });
	assert.deepEqual(
		found.map(
			({ network, label, source, relationship }: Record<string, string>) => ({
				network,
				label,
				source,
				relationship,
			}),
		),
		[
			{
				network: "local",
				label: "Example Zinnia Lending",
				source: `vendor:${core}`,
				relationship: "core",
			},
			{
				network: "local",
				label: "Example Aspen Lending",
				source: `vendor:${avoided}`,
				relationship: "avoid",
			},
			{
				network: "corporate_directory",
				label: "Example Aardvark Capital (corporate directory)",
				source: `corporate_vendor:${directoryFirm}`,
				relationship: undefined,
			},
			{
				network: "corporate_directory",
				label: "Example Beacon Capital (corporate directory)",
				source: `corporate_vendor:${otherFirm}`,
				relationship: undefined,
			},
		] as unknown,
	);
	assert.equal(found[2].href, `/vendors?corporate=${directoryFirm}`);
	assert.equal(found[2].profile, "Example practice loans");
	assert.equal(found[2].promoted_vendor, null);

	const narrowed = await tool(request, "find_vendors", {
		vertical: "dental",
		geography: "OK",
	});
	assert.deepEqual(
		narrowed.map(({ source }: { source: string }) => source),
		[`corporate_vendor:${directoryFirm}`],
	);
	for (const category of ["vendor", "client"])
		assert.deepEqual(
			(await tool(request, "find_vendors", { category })).filter(
				({ network }: { network: string }) => network === "local",
			),
			[],
			category,
		);

	const answer = await validateAnswer(request, {
		kind: "answer",
		text: "Example Zinnia Lending is your core lender. Example Aardvark Capital is an uncontacted corporate directory option.",
		sources: [`vendor:${core}`, `corporate_vendor:${directoryFirm}`],
	});
	assert.deepEqual(answer.sources, [
		{
			ref: { kind: "vendor", id: core },
			label: "Example Zinnia Lending",
			href: `/vendors?record=${core}`,
		},
		{
			ref: { kind: "corporate_vendor", id: directoryFirm },
			label: "Example Aardvark Capital (corporate directory)",
			href: `/vendors?corporate=${directoryFirm}`,
		},
	]);
	await tool(
		request,
		"propose_save",
		{
			kind: "note",
			source: `corporate_vendor:${directoryFirm}`,
			text: "Example note",
		},
		true,
	);
});

test("Doc gets a local vendor's email and phone and reads its outreach facts from a general chat", async () => {
	const { credential } = await issue(owner);
	const request = send(credential, await claim(owner));
	const source = `vendor:${core}`;
	assert.equal(await tool(request, "read", { source }), null);
	const found = await tool(request, "find_vendors", { query: "Zinnia" });
	assert.partialDeepStrictEqual(found, [
		{
			network: "local",
			source,
			email: "wren@example.test",
			phone: "+14055550100 x12",
		},
	]);
	assert.partialDeepStrictEqual(await tool(request, "read", { source }), {
		source,
		label: "Example Zinnia Lending",
		readiness: "ready",
		eligible_contacts: [
			{
				contact_id: coreContact,
				name: "Example Wren Banker",
				email: "wren@example.test",
			},
		],
	});
	assert.equal(
		await tool(request, "read", { source: `vendor:${avoided}` }),
		null,
	);
	assert.equal(
		await tool(request, "read", {
			source: `corporate_vendor:${directoryFirm}`,
		}),
		null,
	);
	assert.deepEqual(
		(
			await validateAnswer(request, {
				kind: "answer",
				text: "Example Wren Banker is the contact at Example Zinnia Lending.",
				sources: [source],
			})
		).sources,
		[
			{
				ref: { kind: "vendor", id: core },
				label: "Example Zinnia Lending",
				href: `/vendors?record=${core}`,
			},
		],
	);
});

test("Doc gives no address or number for a held firm and skips held or unnamed colleagues", async () => {
	const request = send((await issue(owner)).credential, await claim(owner));
	const contact = async (query: string) => {
		const [{ email, phone }] = await tool(request, "find_vendors", { query });
		return { email, phone };
	};
	assert.deepEqual(await contact("Hazel"), { email: null, phone: null });
	assert.deepEqual(await contact("Ivy"), {
		email: "ibis@example.test",
		phone: null,
	});
});

test("Doc reads a vendor's shared history without the other partner's private mail", async () => {
	const { credential } = await issue(owner);
	const id = await claim(owner);
	await db.query(
		`update doc_turn set share_sources = '[]', claim_state = claim_state || jsonb_build_object('continuity', $2::jsonb)
		where claim_id = $1`,
		[
			id,
			JSON.stringify({
				working_state: null,
				required_refs: [],
				stale_refs: [],
				inherited: [],
				evidence: { observed: [], verified: [], covered_reads: 0 },
			}),
		],
	);
	const request = send(credential, id);
	const source = `vendor:${core}`;
	await tool(request, "find_vendors", { query: "Zinnia" });
	const read = await tool(request, "read", { source });
	assert.deepEqual(read.activity, [
		{
			kind: "note",
			happened_at: "2026-01-02 00:00:00+00",
			summary: "Example shared lender note.",
		},
	]);
	const {
		rows: [turn],
	} = await db.query<{ evidence: string }>(
		"select claim_state -> 'continuity' ->> 'evidence' as evidence from doc_turn where claim_id = $1",
		[id],
	);
	assert.ok(turn);
	assert.ok(turn.evidence.includes(vendorNote));
	assert.ok(!turn.evidence.includes(dellMail));
	const noteAnswer = await validateAnswer(request, {
		kind: "answer",
		text: "Example Zinnia Lending has a shared lender note.",
		sources: [source],
	});
	assert.ok(noteAnswer.sources[0] && "ref" in noteAnswer.sources[0]);
	assert.equal(noteAnswer.sources[0].ref.id, core);
});
