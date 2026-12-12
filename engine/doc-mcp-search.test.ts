import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import {
	claim,
	cleanup,
	db,
	deal,
	dealWithoutRoles,
	foreignMail,
	issue,
	mail,
	other,
	owner,
	send,
	setup,
	tool,
} from "./test-doc-mcp.ts";

const joeRoof = randomUUID();
const dellRoof = randomUUID();
const lease = randomUUID();
const priorLease = randomUUID();
const survey = randomUUID();
const attachment = randomUUID();
const extraction = randomUUID();
const scan = randomUUID();

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values
			('${joeRoof}', 'email', '2026-03-02T16:00Z'), ('${dellRoof}', 'email', '2026-03-03T16:00Z');
		insert into email (activity_id, message_id, sender, sender_name, subject, body) values
			('${joeRoof}', 'roof-joe@example.test', 'inspector@example.test', 'Sample Inspector',
				'Roof inspection', 'The roof inspection is Friday at the Example Cedar site.'),
			('${dellRoof}', 'roof-dell@example.test', 'inspector@example.test', 'Sample Inspector',
				'Roof quote', 'Private roof quote for Dell.');
		insert into activity_about (activity_id, deal_id) values
			('${joeRoof}', '${deal}'), ('${dellRoof}', '${dealWithoutRoles}');
		insert into email_mailbox (activity_id, user_id) values ('${joeRoof}', '${owner}'), ('${dellRoof}', '${other}');
		insert into document_kind values ('loi', 'LOI'), ('survey', 'Market survey') on conflict do nothing;
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind) values
			('${priorLease}', '${deal}', 'Example lease draft.pdf', 'sample/search-lease-v1', 'application/pdf', repeat('1', 64), 100, 'loi'),
			('${survey}', '${dealWithoutRoles}', 'Example area survey.xlsx', 'sample/search-survey', 'application/vnd.ms-excel', repeat('3', 64), 300, 'survey');
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind, version, supersedes_id) values
			('${lease}', '${deal}', 'Example lease draft v2.pdf', 'sample/search-lease-v2', 'application/pdf', repeat('2', 64), 200, 'loi', 2, '${priorLease}');
		insert into document (id, name, r2_key, content_type) values
			('${attachment}', 'Example lease attachment.pdf', 'sample/search-attachment', 'application/pdf');
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind) values
			('${scan}', '${deal}', 'Signed scan.pdf', 'sample/search-scan', 'application/pdf', repeat('4', 64), 400, 'loi');
		update document set created_at = '2026-03-01' where id in ('${survey}', '${scan}');
		insert into document_extraction
			(id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values ('${extraction}', '${lease}', '${deal}', '2026-03-04', 'text_layer', 'v1', 'page-text.v1', 'produced', array['Example lease terms']),
			('${randomUUID()}', '${scan}', '${deal}', '2026-03-04', 'text_layer', 'v1', 'page-text.v1', 'no_text', array['   ']);
		commit;`);
});
after(cleanup);

test("Doc searches only the signed-in partner's own mailbox and reads a found email", async () => {
	const joe = send((await issue(owner)).credential, await claim(owner));
	assert.equal(await tool(joe, "read_mail", { activity_id: joeRoof }), null);
	const subjects = async (filters: object) =>
		(await tool(joe, "search_mail", filters)).map(
			({ subject }: { subject: string }) => subject,
		);
	assert.deepEqual(await subjects({ query: "roof" }), ["Roof inspection"]);
	assert.deepEqual(await subjects({ query: "is friday" }), ["Roof inspection"]);
	assert.deepEqual(await subjects({ sender: "inspector" }), [
		"Roof inspection",
	]);
	assert.deepEqual(await subjects({ deal_id: deal }), [
		"Roof inspection",
		"Tour confirmation",
	]);
	const [found] = await tool(joe, "search_mail", {
		sender: "Sample Inspector",
	});
	assert.deepEqual(found, {
		ref: { kind: "email", id: joeRoof },
		label: "Roof inspection",
		href: "",
		source: `email:${joeRoof}`,
		activity_id: joeRoof,
		subject: "Roof inspection",
		sender: "inspector@example.test",
		sender_name: "Sample Inspector",
		happened_at: "2026-03-02T16:00:00.000Z",
		snippet: "The roof inspection is Friday at the Example Cedar site.",
		deal_id: deal,
		deal_name: "Example Cedar Lease",
	});
	assert.partialDeepStrictEqual(
		await tool(joe, "read_mail", { activity_id: joeRoof }),
		{
			source: `email:${joeRoof}`,
			body: "The roof inspection is Friday at the Example Cedar site.",
			deal_id: deal,
		},
	);
	assert.equal(await tool(joe, "read_mail", { activity_id: dellRoof }), null);
	assert.equal(
		await tool(joe, "read_mail", { activity_id: foreignMail }),
		null,
	);
	assert.equal(
		(
			await tool(joe, "validate_answer", {
				kind: "answer",
				text: "The roof inspection is Friday.",
				sources: [`email:${joeRoof}`],
			})
		).sources[0].ref.id,
		joeRoof,
	);
	await tool(joe, "search_mail", {}, true);

	const dell = send((await issue(other)).credential, await claim(other));
	const dellFound = await tool(dell, "search_mail", { query: "roof" });
	assert.deepEqual(
		dellFound.map(({ activity_id }: { activity_id: string }) => activity_id),
		[dellRoof],
	);
	assert.equal(await tool(dell, "read_mail", { activity_id: joeRoof }), null);
	assert.ok(
		!(await tool(dell, "search_mail", { deal_id: deal })).some(
			({ activity_id }: { activity_id: string }) =>
				activity_id === joeRoof || activity_id === mail,
		),
	);
});

test("Doc finds current deal files across deals and reads a found file's text", async () => {
	const request = send((await issue(owner)).credential, await claim(owner));
	assert.equal(
		await tool(request, "read_document_text", {
			document_id: lease,
			extraction_id: extraction,
		}),
		null,
	);
	const names = async (filters: object) =>
		(await tool(request, "find_documents", filters)).map(
			({ name }: { name: string }) => name,
		);
	assert.deepEqual(await names({ query: "example" }), [
		"Example lease draft v2.pdf",
		"Example area survey.xlsx",
	]);
	assert.deepEqual(await names({ kind: "market survey" }), [
		"Example area survey.xlsx",
	]);
	assert.deepEqual(await names({ deal_id: dealWithoutRoles }), [
		"Example area survey.xlsx",
	]);
	const [found] = await tool(request, "find_documents", {
		query: "lease",
		kind: "loi",
	});
	assert.deepEqual(found, {
		ref: { kind: "document", id: lease },
		label: "Example lease draft v2.pdf",
		href: `/deals?deal=${deal}&document=${lease}&extraction=${extraction}&page=1`,
		source: `document:${lease}`,
		id: lease,
		name: "Example lease draft v2.pdf",
		kind: "loi",
		content_type: "application/pdf",
		bytes: 200,
		deal_id: deal,
		deal_name: "Example Cedar Lease",
		created_at: found.created_at,
		extraction_id: extraction,
		text_review: "readable",
	});
	const reviews = async (filters: object) =>
		(await tool(request, "find_documents", filters)).map(
			({ name, extraction_id, text_review }: Record<string, unknown>) => ({
				name,
				extraction_id,
				text_review,
			}),
		);
	assert.deepEqual(await reviews({ query: "scan" }), [
		{
			name: "Signed scan.pdf",
			extraction_id: null,
			text_review: "needs_ocr_or_transcription",
		},
	]);
	assert.deepEqual(await reviews({ deal_id: dealWithoutRoles }), [
		{
			name: "Example area survey.xlsx",
			extraction_id: null,
			text_review: null,
		},
	]);
	assert.deepEqual(
		await tool(request, "read_document_text", {
			document_id: lease,
			extraction_id: extraction,
		}),
		{
			document_id: lease,
			content_hash: "2".repeat(64),
			extraction_id: extraction,
			pages: ["Example lease terms"],
		},
	);
	assert.deepEqual(
		await tool(request, "read_document_text", {
			document_id: survey,
			extraction_id: null,
		}),
		{
			document_id: survey,
			content_hash: "3".repeat(64),
			extraction_id: null,
			pages: [],
		},
	);
	for (const document_id of [priorLease, attachment])
		assert.equal(
			await tool(request, "read_document_text", {
				document_id,
				extraction_id: null,
			}),
			null,
		);
	assert.deepEqual(
		(
			await tool(request, "validate_answer", {
				kind: "answer",
				text: "The lease draft is on Example Cedar Lease.",
				sources: [`document:${lease}`],
			})
		).sources,
		[
			{
				ref: { kind: "document", id: lease },
				label: "Example lease draft v2.pdf",
				href: found.href,
			},
		],
	);
});

test("Doc can spend sixteen record reads in one turn and no more", async () => {
	const request = send((await issue(owner)).credential, await claim(owner));
	for (let read = 0; read < 16; read++)
		await tool(request, "find", { query: deal, kind: "deal" });
	assert.match(
		await tool(request, "find", { query: deal, kind: "deal" }, true),
		/Doc read limit exceeded/,
	);
});

test("Doc proposes a one-off deal email attaching a file it found this turn", async () => {
	const request = send((await issue(owner)).credential, await claim(owner));
	const { result } = await (await request("tools/list")).json<{
		result: {
			tools: { name: string; inputSchema: { properties: object } }[];
		};
	}>();
	const schema = result.tools.find(({ name }) => name === "propose_save");
	assert.ok(schema && "target" in schema.inputSchema.properties);
	assert.ok("document_ids" in schema.inputSchema.properties);

	const [found] = await tool(request, "find", { query: deal, kind: "deal" });
	const { source } = found;
	await tool(request, "read", { source });
	await tool(request, "find_documents", { query: "lease", kind: "loi" });
	const email = {
		kind: "new_email",
		recipients: ["buyer@example.test"],
		subject: "Example lease",
		body: "Attached is the lease.",
	};
	for (const [args, document_ids] of [
		[{ ...email, target: source, document_ids: [lease] }, [lease]],
		[{ ...email, source, document_ids: [lease] }, [lease]],
		[{ ...email, target: source }, undefined],
	] as const) {
		const proposal = await tool(request, "propose_save", args);
		assert.partialDeepStrictEqual(proposal, {
			...email,
			target: { ref: { kind: "deal", id: deal } },
		});
		assert.deepEqual(proposal.document_ids, document_ids);
		const answer = {
			kind: "answer",
			text: "Drafted the email.",
			sources: [source],
			proposal,
		};
		assert.deepEqual(
			(await tool(request, "validate_answer", answer)).proposal,
			proposal,
		);
	}
	assert.equal(
		await tool(
			request,
			"propose_save",
			{ kind: "note", source, text: "Example note", document_ids: [lease] },
			true,
		),
		"Invalid save proposal",
	);
});
