import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import {
	claim,
	cleanup,
	db,
	issue,
	owner,
	send,
	setup,
	tool,
} from "./test-doc-mcp.ts";

const avoided = randomUUID();
const core = randomUUID();
const directoryFirm = randomUUID();
const otherFirm = randomUUID();
const coreContact = randomUUID();
const formerContact = randomUUID();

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

	const answer = await tool(request, "validate_answer", {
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
			await tool(request, "validate_answer", {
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
