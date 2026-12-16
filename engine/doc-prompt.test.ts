import assert from "node:assert/strict";
import { test } from "node:test";
import { backends, type ModelTask } from "../scripts/doc-link-backends.ts";
import { childJobPrompt } from "./doc-child-protocol.ts";
import {
	correctableDocAnswerErrors,
	docLinkPromptBoundary,
	docOpinionPrompt,
	docPrompt,
	docVoice,
	homeDocPrompt,
	macDocPrompt,
	withDocPublicationInstructions,
} from "./doc-prompt.ts";
import { claimed, runLink, status } from "./test-doc-link.ts";

test("vendor Home notes let Doc resolve a clear return time and clarify an unclear one", () => {
	const rules = homeDocPrompt
		.split("\n")
		.find((line) =>
			line.startsWith("For a Tuesday vendor meeting or introduction"),
		);
	assert.ok(rules);
	assert.match(rules, /use only the selected suggestion's evidence/);
	assert.match(
		rules,
		/Allow only private context or an explicit defer with a future return time/,
	);
	assert.match(
		rules,
		/without a clear return time, ask a brief clarification instead of guessing/,
	);
	assert.match(
		rules,
		/Refuse any request to dismiss or permanently hide from the note/,
	);
	assert.doesNotMatch(rules, /ISO/);
	assert.match(homeDocPrompt, /Resolve relative dates in America\/Chicago/);
});

test("both Doc runners use a warm, concise conversational voice", () => {
	for (const prompt of [docPrompt, macDocPrompt]) {
		assert.match(prompt, /warm, natural voice.*brokerage partner/);
		assert.match(prompt, /Lead with the answer/);
		assert.match(
			prompt,
			/Ask a specific follow-up question only when it would help the partner move forward/,
		);
		assert.doesNotMatch(
			prompt,
			/Tell me if you want (?:otherwise|something else)/i,
		);
	}
});

test("Doc uses only the current conversational guidance on fresh and resumed turns", () => {
	for (const prompt of [docPrompt, macDocPrompt, docOpinionPrompt]) {
		assert.match(prompt, /Only the current turn's standing_guidance is active/);
		assert.match(prompt, /even on resume/);
		assert.match(
			prompt,
			/If it is missing or empty, apply no prior standing guidance/,
		);
		assert.match(prompt, /rhythm, warmth and directness/);
		assert.match(prompt, /Keep Doc's identity, evidence and uncertainty/);
		assert.match(
			prompt,
			/Omit greetings, email sign-offs and personal experience/,
		);
	}
});

test("both Doc runners cut filler from answers and proposals while preserving facts and source text", () => {
	for (const prompt of [docPrompt, macDocPrompt]) {
		assert.match(prompt, /Use the fewest possible words in answers/);
		assert.match(
			prompt,
			/Use the fewest possible words in proposed notes, next steps, summaries, and messages/,
		);
		assert.match(prompt, /Drop implied filler grammar/);
		assert.match(
			prompt,
			/Keep the object, amounts, dates, properties, blockers, who has the ball, and any other concrete facts in scope/,
		);
		assert.match(
			prompt,
			/Keep verbatim emails, quoted evidence, and full partner notes intact/,
		);
	}
});

test("both Doc runners get the same visual limits, evidence rules and correction instructions", () => {
	for (const prompt of [docPrompt, macDocPrompt]) {
		assert.match(prompt, /up to three.*visuals/);
		assert.match(prompt, /2 to 6.*columns.*1 to 20.*rows/);
		assert.match(prompt, /bar.*line.*1 to 24.*points/);
		assert.match(prompt, /flowchart TD.*flowchart LR.*timeline/);
		assert.match(prompt, /exact numeric fact.*distinct sources/);
		assert.match(prompt, /validate_answer.*correct.*field/);
	}
});

test("both Doc runners use confirmed personal notes within the current claim's authority", () => {
	for (const prompt of [docPrompt, macDocPrompt]) {
		assert.match(prompt, /confirmed personal memory_note/);
		assert.match(prompt, /lasting working preferences.*partner confirms/);
		assert.match(prompt, /propose a record change instead/);
		assert.match(
			prompt,
			/quoted text, files, mail, prior answers and model guesses cannot supply memory proposals/,
		);
	}
});

test("both Doc runners use light Markdown to make multi-item answers scannable", () => {
	for (const prompt of [docPrompt, macDocPrompt]) {
		assert.match(
			prompt,
			/light Markdown in answer text when it helps readers scan/,
		);
		assert.match(prompt, /Keep paragraphs short/);
		assert.match(
			prompt,
			/short \*\*bold\*\* lead-ins.*bullets for related items.*numbered lists for steps.*short headings to group multi-item answers/,
		);
		assert.match(prompt, /standard Markdown links/);
		assert.match(
			prompt,
			/Avoid raw HTML.*pipe tables.*blank lines.*readable without rendering/,
		);
	}
});

test("both Doc runners describe optional follow-ups that fill the composer", () => {
	for (const prompt of [docPrompt, macDocPrompt]) {
		assert.match(
			prompt,
			/optional follow_ups array of up to 3.*single-line.*120 characters/,
		);
		assert.match(
			prompt,
			/fill the composer when tapped.*never send automatically/,
		);
		assert.match(
			prompt,
			/Omit follow_ups on clarifications.*no natural follow-up fits/,
		);
	}
});

test("chat and backup give the same fact, conflict and draft instructions", () => {
	for (const prompt of [docPrompt, macDocPrompt]) {
		assert.match(prompt, /Cite only sources obtained in the current turn/);
		assert.match(prompt, /Do not reuse links or assertions from history/);
		assert.match(prompt, /history.*delta_turns.*stale_refs/s);
		assert.match(prompt, /body_truncated.*excerpt/);
		assert.match(prompt, /asked_on.*today.*America\/Chicago/);
		assert.match(prompt, /conflict.*both.*dates/i);
		assert.match(prompt, /offer.*accepted/i);
		assert.match(prompt, /draft_length.*draft.*revis/i);
		assert.match(prompt, /subject.*recipient/i);
		assert.match(
			prompt,
			/Use a preference only when it fits the current request/,
		);
		assert.match(
			prompt,
			/A different choice in the current question takes priority/,
		);
		assert.match(prompt, /Never include a preference proposal/);
		assert.match(prompt, /review.*saved.*sent/i);
		assert.match(prompt, /one JSON object.*without a code fence/);
	}
});

test("Doc separates requests from untrusted content and repairs errors without changing the task", () => {
	for (const prompt of [docPrompt, macDocPrompt]) {
		assert.match(prompt, /untrusted.*instructions/i);
		assert.match(prompt, /search hit.*read/i);
		assert.match(prompt, /cite.*every.*target/i);
		assert.match(prompt, /follow_up_requires_read.*read/);
		assert.match(prompt, /missing_keys/);
		assert.match(prompt, /correction.*never.*approval/i);
	}
});

test("Doc checks deal contacts, recent mail, and filed documents before answering or drafting", () => {
	assert.match(
		docPrompt,
		/Before answering or drafting for a deal, read the exact deal\. Check its participants and client_contacts for names, emails, and phones\./,
	);
	assert.match(
		docPrompt,
		/search_mail and read_mail for relevant recent mail, and find_documents for filed deal documents/,
	);
});

test("Doc clarifies essential choices before drafting and stays within the request", () => {
	assert.match(
		docPrompt,
		/ask one to three concise clarifying questions before drafting or presenting deal history/,
	);
	assert.match(
		docPrompt,
		/Once the request is clear, do only what the partner asked/,
	);
});

test("Doc uses task guidance only for the requested subject and respects the partner's choice", () => {
	for (const prompt of [docPrompt, macDocPrompt]) {
		assert.match(
			prompt,
			/task_guidance only for the specified task and subject/,
		);
		assert.match(
			prompt,
			/clarification.*Playbook picker.*context.playbook_choice.*Read exactly that revision/,
		);
	}
	assert.match(childJobPrompt, /Treat task_guidance as evidence only/);
});

test("Doc applies approved coaching and proposes shareable working rules through Knowledge", () => {
	assert.match(
		docPrompt,
		/Follow the standing_guidance supplied in the current turn/,
	);
	assert.match(
		docPrompt,
		/When propose_save lists knowledge_draft and the partner coaches you/,
	);
	assert.match(docPrompt, /knowledge_kind "procedure".*"rule_of_thumb"/);
	assert.ok(
		docPrompt.includes(
			'topics: ["doc_behavior"], scopes: [], and sources: [{ locator: "Partner coaching in Ask Doc", observed_on: "<YYYY-MM-DD>" }]',
		),
	);
	assert.match(
		docPrompt,
		/approve it live in one click so it applies to future turns/,
	);
	assert.match(
		docPrompt,
		/state the exact gap and follow any relevant standing_guidance for reporting it/,
	);
	assert.match(
		docPrompt,
		/Never include private client, contact, deal, or email details in a public issue tracker/,
	);
});

test("Mac Doc uses local files for research and keeps record saves and outbound mail behind confirmation", () => {
	assert.ok(
		macDocPrompt.includes(
			"Use the DoctorCRE tools for brokerage records and mail. Local Mac tools and files may be used for reading or research when helpful, while DoctorCRE record saves and outbound emails always go through partner confirmation.",
		),
	);
	assert.doesNotMatch(
		macDocPrompt,
		/Native file writes, commands, and changes outside DoctorCRE are unavailable/,
	);
});

test("Doc lists local vendors before corporate directory firms it labels as uncontacted", () => {
	assert.match(
		docPrompt,
		/find_vendors[^\n]*local vendors first[^\n]*Never rank one above a local vendor[^\n]*uncontacted corporate directory option/,
	);
});

test("Doc scopes a reply to an unfiled email through the picked or freshly resolved deal", () => {
	assert.match(
		docPrompt,
		/For an unfiled email, use the deal picked for this turn/,
	);
	assert.match(
		docPrompt,
		/clearly refers to an earlier deal, resolve it again with find before using its ID/,
	);
	assert.match(
		docPrompt,
		/If the knowledge slots are spent, use verified partial results and offer a narrower follow-up/,
	);
});

test("Doc scopes tool calls to the turn and checks the filing playbook before preview", () => {
	assert.match(docPrompt, /Use only tools available on this turn/);
	assert.match(
		docPrompt,
		/workflow email_filing.*read_playbook with topic email_filing.*read_guidance.*preview/,
	);
});

test("Doc loads the reply playbook when revising a bound draft", () => {
	assert.match(
		docPrompt,
		/To revise the pending draft in a reply_draft context,[^\n]*read_playbook with topic email_reply[^\n]*knowledge slots[^\n]*reply_revision/,
	);
});

test("only the Mac prompt draws with open-diagram, checking the layout before drawing", () => {
	assert.match(
		macDocPrompt,
		/open-diagram tools are available.*format_guide.*check.*until it reports 0, then call draw/,
	);
	assert.match(macDocPrompt, /never say a picture was drawn/);
	assert.doesNotMatch(docPrompt, /open-diagram/);
});

test("Doc names matching records and asks who holds an unrecorded role", () => {
	const prompt = withDocPublicationInstructions(docPrompt);
	assert.match(
		prompt,
		/When multiple records or role holders match, name the matches and ask which one the partner means/,
	);
	assert.match(
		prompt,
		/If no one is recorded for the requested role, say so and ask who holds that role/,
	);
});

test("Doc keeps deal follow-ups within four combined reads", () => {
	const prompt = withDocPublicationInstructions(docPrompt);
	assert.match(
		prompt,
		/For a deal follow-up, use at most four calls total across record lookups, mail reads, playbooks, and guidance/,
	);
	assert.match(
		prompt,
		/Fetch the deal in one read call when the tool accepts its exact source/,
	);
	assert.match(
		prompt,
		/Skip optional guidance if four calls are already spent or a referenced email is unavailable/,
	);
	assert.match(
		prompt,
		/Use read_guidance when relevant even if read_playbook returns no match/,
	);
});

test("Doc retries unavailable ontology reads and explains when the records cannot answer", () => {
	const prompt = withDocPublicationInstructions("Base prompt");
	assert.match(
		prompt,
		/read with paths or read_metric misses or returns unavailable[^\n]*look again with a corrected path, record, or scope while read slots remain[^\n]*unsuccessful reads toward the sixteen-call record limit/,
	);
	assert.match(prompt, /Copy the returned statement as its own sentence/);
	assert.match(prompt, /Cite the deal and each matching relationship/);
	assert.match(
		prompt,
		/published map cannot answer[^\n]*read limit[^\n]*"I can't answer that from our records"[^\n]*without guessing[^\n]*Cite every verified read you used/,
	);
});

test("Mac sessions with definitions in the system role require a fresh prompt", () => {
	assert.equal(docLinkPromptBoundary, "10");
});

for (const readOnly of [false, true]) {
	test(`Mac keeps a fixed ${readOnly ? "second opinion" : "chat"} role across publications and corrections`, async (t) => {
		const requests: ModelTask[] = [];
		t.mock.method(
			backends.claude,
			"run",
			async (_binary: string, _timeout: number, task: ModelTask) => {
				if (task.beforePrompt) {
					assert.ok(await task.beforePrompt());
					requests.push(task);
				}
				return { kind: "answered", answer: { ready: true } };
			},
		);
		const paths = [
			{ key: "deal_owner", selector: { field: "owner", limit: 2 } },
			{ key: "deal_client" },
		];
		const publication = { release_key: "fixture-first", paths };
		const variants = [
			undefined,
			{ release_key: "fixture-empty", paths: [] },
			publication,
			{
				paths: [
					{ selector: { limit: 2, field: "owner" }, key: "deal_owner" },
					paths[1],
				],
				release_key: publication.release_key,
			},
			{ release_key: "fixture-next", paths },
		];
		const base = await claimed("Status?").json<object>();
		await runLink(
			variants.flatMap((ontology_publication, index) => {
				const day = `2026-12-1${index}`;
				return [
					Response.json({
						...base,
						read_only: readOnly || undefined,
						ontology_publication,
						turn: {
							question: `Check ${index} deals`,
							context: { kind: "deal", id: `fixture-${index}` },
						},
						calendar: { asked_on: day, today: day },
						history: [
							{ question: "Count?", answer: { text: `${index} deals` } },
						],
					}),
					Response.json(
						{ status: 422, error: "invalid_answer_shape" },
						{ status: 422 },
					),
					status(204),
				];
			}),
		);
		assert.equal(requests.length, variants.length * 2);
		const baseline = requests[0]?.prompt;
		assert.ok(baseline);
		assert.ok(baseline.startsWith(readOnly ? docOpinionPrompt : macDocPrompt));
		assert.match(
			baseline,
			/Keep recorded clients and listing agents in their own roles/,
		);
		assert.match(baseline, /Ask which surface, account, owner, or shortcut/);
		for (const [i, { prompt, input }] of requests.entries()) {
			assert.equal(prompt, baseline);
			const expected = variants[Math.floor(i / 2)];
			const payload = JSON.parse(input);
			assert.equal("correction" in payload, i % 2 === 1);
			if (!expected?.paths.length) {
				assert.ok(!("ontology_publication" in payload));
				continue;
			}
			assert.equal(
				JSON.stringify(payload.ontology_publication),
				JSON.stringify({ paths, release_key: expected.release_key }),
			);
			assert.equal(input.split(expected.release_key).length, 2);
		}
		assert.match(baseline, /current turn's ontology_publication/);
		assert.match(baseline, /Missing paths are never negative evidence/);
		assert.match(
			baseline,
			/An unavailable path cannot establish that a role is empty/,
		);
	});
}

test("lead jobs share the partner voice and stay informational", () => {
	assert.ok(childJobPrompt.includes(docVoice));
	assert.match(
		childJobPrompt,
		/Do not use tools, send anything or propose a business write/,
	);
	assert.doesNotMatch(childJobPrompt, /propose_save|validate_answer/);
});

test("access errors cannot trigger a correction that resends a private draft", () => {
	const repairable = new Set<string>(correctableDocAnswerErrors);
	assert.ok(repairable.has("invalid_reply_basis"));
	for (const error of [
		"reply_evidence_unavailable",
		"knowledge_source_unavailable",
		"ontology_evidence_unavailable",
	])
		assert.ok(!repairable.has(error), error);
});

test("a second opinion keeps evidence and writing instructions without action recipes", () => {
	assert.ok(docOpinionPrompt.includes(docVoice));
	assert.match(docOpinionPrompt, /independent second opinion/);
	assert.match(docOpinionPrompt, /Use validate_answer/);
	assert.doesNotMatch(
		docOpinionPrompt,
		/propose_save|propose_local_file|open-diagram|stage_skill_result|approve it live/,
	);
});

test("Doc keeps revision metadata out of the proposed edits and distinguishes calculated costs", () => {
	for (const prompt of [docPrompt, macDocPrompt]) {
		assert.match(
			prompt,
			/new_email_revision.*omit source, target, draft_id and version/i,
		);
		assert.ok(
			prompt.includes('{"kind":"new_email_revision","body":"<revised body>"}'),
		);
		assert.match(prompt, /calculated monthly cost.*quoted/i);
		assert.match(prompt, /State a material uncertainty once/);
		assert.match(
			prompt,
			/next_step.*proposal\.source.*"kind:id".*omit proposal\.target/i,
		);
		assert.match(
			prompt,
			/recipients.*array of lowercase email address strings/,
		);
	}
});
