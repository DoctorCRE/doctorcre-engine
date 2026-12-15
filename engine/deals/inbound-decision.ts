import { type Selectable, sql, type Transaction } from "kysely";
import type {
	DealDecisions,
	DealDraft,
	DecisionReview,
	InboundDecision,
	UndoDecisionNote,
} from "../../shared/doc-deal-decisions.ts";
import {
	FILE_TERM_FIELDS,
	type FileTermField,
	pageStatesQuote,
	quoteStatesAmount,
} from "../../shared/offer-reconciliation.ts";
import {
	decisionNote,
	deleteGeneratedNotes,
	lockGeneratedNotes,
} from "../activity/handled-notes.ts";
import { lockEmail } from "../activity/next-record.ts";
import { Refusal } from "../answer.ts";
import {
	type PrepareDealEmail,
	readDealDigest,
	type ValidateDealSource,
} from "../doc-deal-contract.ts";
import type { ReviewedMessage } from "../doc-deal-mail.ts";
import { lockDocQueue } from "../doc-queue.ts";
import { saveDocNote } from "../doc-record-save.ts";
import { lockReplyReviewConversation } from "../home-email-thread.ts";
import { beforeEmailHistory } from "../leads/email-history.ts";
import type { DB } from "../next-database.d.ts";
import { lockDraftConversation, storeReplyDraft } from "../reply-drafts.ts";
import { SaveRefusal } from "../save.ts";
import { inboundOffers, reviewMailChanges } from "./auto-offer-tour.ts";
import { hasCallCapture, seedInboundCalls } from "./call-capture.ts";
import type { FieldValue } from "./lease-candidate.ts";
import { inboundDocument } from "./lease-intake.ts";
import {
	comparisonRound,
	inboundMail,
	inboundRollout,
} from "./mail-comparison.ts";
import { readRepresentation } from "./representation.ts";

type Tx = Transaction<DB>;
type Binding = Selectable<DB["doc_deal_decision"]> & { deal_name: string };
type Key = Pick<Binding, "activity_id" | "deal_id">;
type DraftEffect = Extract<
	InboundDecision["effects"][number],
	{ kind: "draft" }
>;
type Contact = { party_id: string; address: string };
type Mail = {
	link_change_id: string;
	subject: string;
	sender: string;
	authored: string | null;
	body: string;
	conversation_id: string | null;
};
type FileEvidence = {
	document_id: string;
	kind: string;
	pages: string[] | null;
};
const fields: Record<FileTermField, [string, string]> = {
	rent_per_sf_yr: ["Rent", "$/sf/year"],
	nnn_per_sf_yr: ["NNN", "$/sf/year"],
	ti_per_sf: ["TI", "$/sf"],
	term_months: ["Term", "months"],
	free_rent_months: ["Free rent", "months"],
	escalation_pct: ["Annual increase", "%"],
};
const dealHref = (id: string) => `/deals?deal=${id}`;
function stale(): never {
	throw new SaveRefusal(new Refusal(409, "version_conflict"));
}
function missing(): never {
	throw new SaveRefusal(new Refusal(404, "not_found"));
}

function bindings(tx: Tx, owner: string) {
	return tx
		.selectFrom("doc_deal_decision as b")
		.innerJoin("deal as d", "d.id", "b.deal_id")
		.selectAll("b")
		.select("d.name as deal_name")
		.where("b.owner_user_id", "=", owner)
		.where("d.owner_user_id", "=", owner)
		.where(
			sql<boolean>`b.source_session_id is not null or exists(select from email_mailbox m where m.activity_id=b.activity_id and m.user_id=b.owner_user_id)`,
		);
}

export async function reconcileInbound(tx: Tx, owner: string) {
	await sql`insert into doc_deal_decision(owner_user_id,activity_id,deal_id,source_session_id)
 select owner_user_id,activity_id,deal_id,null from (${inboundMail}) f where owner_user_id=${owner}
 and not exists(select from doc_deal_decision b where b.activity_id=f.activity_id and b.deal_id=f.deal_id)
 and (exists(select from deal_mail_change c where c.activity_id=f.activity_id and c.deal_id=f.deal_id
  and c.kind='offer' and c.decision<>'dismiss' and c.created_at>=${inboundRollout}::timestamptz)
 or exists(select from email_document ed join document_extraction x on x.document_id=ed.document_id
 join document_extraction_projection p on p.extraction_id=x.id
 where ed.email_activity_id=f.activity_id and x.deal_id=f.deal_id and x.created_at>=${inboundRollout}::timestamptz
 and not exists(select from document d where d.supersedes_id=x.document_id)
 and exists(select from jsonb_array_elements(p.grounded->'readings') term where term->>'field'='document_type'
 and term->>'value' in ('lease','amendment','commencement_letter')))) on conflict do nothing`.execute(
		tx,
	);
	if (await hasCallCapture(tx))
		await seedInboundCalls(
			sql`r.changed_at>=${inboundRollout}::timestamptz and s.owner_user_id=${owner}
 and not exists(select from doc_deal_decision b where b.activity_id=s.activity_id and b.deal_id=d.id)`,
		).execute(tx);
	return bindings(tx, owner)
		.clearSelect()
		.select(["b.activity_id", "b.deal_id"])
		.where(sql<boolean>`b.basis_hash is null or
 (b.source_session_id is null and (b.reply_id is null or b.client_turn_id is null))`)
		.orderBy("b.activity_id")
		.orderBy("b.deal_id")
		.execute();
}

async function lockSource(tx: Tx, owner: string, key: Key, undo = false) {
	const { activity_id, deal_id } = key;
	const origin = await bindings(tx, owner)
		.clearSelect()
		.select("b.source_session_id")
		.where("b.activity_id", "=", activity_id)
		.where("b.deal_id", "=", deal_id)
		.executeTakeFirst();
	if (!origin) return;
	const session = origin.source_session_id;
	if (session) {
		if (undo || !(await hasCallCapture(tx))) return;
		await sql`select from call_capture_session where source_session_id=${session} and owner_user_id=${owner} for update`.execute(
			tx,
		);
		await sql`select from call_capture_effect where source_session_id=${session} and deal_id=${deal_id} order by effect_key for update`.execute(
			tx,
		);
	} else {
		if (!undo) await lockDocQueue(tx, owner);
		const mail = await tx
			.selectFrom("email")
			.select("message_id")
			.where("activity_id", "=", activity_id)
			.executeTakeFirst();
		if (!mail) return;
		await lockEmail(tx, mail.message_id ?? activity_id);
		if (!undo) {
			await lockDraftConversation(tx, { activity_id, owner_user_id: owner });
			await lockReplyReviewConversation(tx, activity_id);
		}
	}
	const deal = await tx
		.selectFrom("deal")
		.select("id")
		.where("id", "=", deal_id)
		.where("owner_user_id", "=", owner)
		.forUpdate()
		.executeTakeFirst();
	if (!deal) return;
	if (!undo && !session) {
		const live = await mailOf(tx, owner, key);
		if (!live) return;
		await sql`select lock_doc_deal_sources(${deal_id},${activity_id},
 array(select property_id from deal_property where deal_id=${deal_id}),
 array(select party_id from deal_party where deal_id=${deal_id}))`.execute(tx);
		await sql`select from document d join email_document m on m.document_id=d.id where d.deal_id=${deal_id}
 and m.email_activity_id=${activity_id} order by d.id for update of d`.execute(
			tx,
		);
		await sql`select from offer where deal_id=${deal_id} order by id for update`.execute(
			tx,
		);
	}
	const row = await bindings(tx, owner)
		.where("b.activity_id", "=", activity_id)
		.where("b.deal_id", "=", deal_id)
		.forUpdate("b")
		.executeTakeFirst();
	if (row?.note_change_id) {
		const note = await decisionNote(tx, row.note_change_id, deal_id);
		if (note) await lockGeneratedNotes(tx, [note.activity_id]);
	}
	return row;
}

async function mailOf(tx: Tx, owner: string, { activity_id, deal_id }: Key) {
	const { rows } =
		await sql<Mail>`select * from (${inboundMail}) f where f.activity_id=${activity_id}
 and f.deal_id=${deal_id} and f.owner_user_id=${owner}`.execute(tx);
	return rows[0];
}

async function documents(tx: Tx, { activity_id, deal_id }: Key) {
	const { rows } = await sql<FileEvidence>`select d.id document_id,d.kind,
 (select x.pages from document_extraction x where x.document_id=d.id and x.method='pdf_text'
 order by x.extracted_at desc,x.id desc limit 1) pages
 from email_document m join document d on d.id=m.document_id where m.email_activity_id=${activity_id}
 and d.deal_id=${deal_id} and not exists(select from document n where n.supersedes_id=d.id) order by d.id`.execute(
		tx,
	);
	return rows;
}

function question(
	card: InboundDecision,
	text: string,
	audience?: "broker" | "client",
) {
	card.questions.push({
		text,
		href: dealHref(card.deal_id),
		...(audience && { audience }),
	});
}

function supports(field: FileTermField, quote: string, value: number) {
	if (!quoteStatesAmount(quote, value)) return false;
	if (fields[field][1] !== "$/sf/year") return true;
	return [
		...quote.matchAll(
			/\$?([\d,]+(?:\.\d+)?)\s*(?:\/|per\s+)?\s*(?:sf|psf|square foot|sq\.? ft\.?)\s*(?:\/|per\s+)?\s*(?:year|yr|annum|annually)\b/gi,
		),
	].some((m) => Number(m[1]?.replaceAll(",", "")) === value);
}

type Report = Awaited<ReturnType<typeof inboundOffers>>[number]["report"];
function emailReading(
	card: InboundDecision,
	report: Report,
	key: FileTermField,
	previous: string | null,
	grounded: boolean,
) {
	const stated = report[key];
	if (stated === undefined) return;
	const { property_id, evidence } = report;
	const [field, unit] = fields[key];
	const valid = grounded && supports(key, evidence, stated);
	card.comparisons.push({
		field,
		property_id,
		proposed: valid ? String(stated) : null,
		unit: valid ? unit : null,
		previous: valid ? previous : null,
		page: null,
		document_id: null,
		quote: grounded ? evidence : null,
	});
	if (!valid)
		question(card, `Verify the amount and unit for ${field} in the email.`);
}

function attachmentReading(
	card: InboundDecision,
	report: Report,
	key: FileTermField,
	previous: string | null,
	files: FileEvidence[],
) {
	const file = report.attachment_terms?.find((t) => t.field === key);
	if (!file) return;
	const [field, unit] = fields[key];
	const page = files.find((f) => f.document_id === file.document_id)?.pages?.[
		file.page - 1
	];
	if (
		page &&
		pageStatesQuote(page, file.quote) &&
		supports(key, file.quote, file.value)
	) {
		card.comparisons.push({
			field,
			unit,
			previous,
			property_id: report.property_id,
			proposed: String(file.value),
			quote: file.quote,
			document_id: file.document_id,
			page: file.page,
		});
	} else if (
		!files.some((f) => f.kind === "offer" && f.document_id !== file.document_id)
	)
		question(card, "Verify the current offer page.");
}

async function offerEvidence(
	tx: Tx,
	row: Binding,
	mail: Mail,
	files: FileEvidence[],
	card: InboundDecision,
) {
	const offers = await inboundOffers(tx, row.deal_id, row.activity_id);
	for (const { report, row: item } of offers) {
		const { evidence } = report;
		const prior = await comparisonRound(
			tx,
			report,
			item.happened_at,
			item.offer_id,
		);
		if (item.offer_id && item.round && item.change_id)
			card.effects.push({
				kind: "offer",
				id: item.offer_id,
				round: item.round,
				change_id: item.change_id,
			});
		if (item.decision === "pending") {
			const change = (await reviewMailChanges(tx, row.deal_id)).changes.find(
				(c) => c.id === item.id,
			);
			if (change) {
				card.effects.push({
					kind: "mail_change",
					id: item.id,
					version: change.version,
				});
				card.covered.push({
					kind: "mail_change",
					id: item.id,
					version: change.version,
				});
			}
			question(card, "Review the offer and choose which terms apply.");
		}
		const grounded = (mail.authored ?? beforeEmailHistory(mail.body)).includes(
			evidence,
		);
		for (const key of FILE_TERM_FIELDS) {
			const value = prior?.[key];
			const previous = value == null ? null : String(value);
			emailReading(card, report, key, previous, grounded);
			attachmentReading(card, report, key, previous, files);
		}
	}
	return offers;
}

function citedValues(term: FieldValue) {
	switch (term.status) {
		case "found":
			return [term];
		case "contradictory":
			return term.values;
		case "missing":
			return [];
	}
}

function documentReadings(
	card: InboundDecision,
	document_id: string,
	pages: string[],
	read: NonNullable<Awaited<ReturnType<typeof inboundDocument>>>,
	lease: boolean,
) {
	const { target, saved, candidate } = read;
	const property_id = target.status === "resolved" ? target.property_id : null;
	for (const key of [
		"rent_per_sf_yr",
		"nnn_per_sf_yr",
		"term_months",
	] as const) {
		const term = candidate.terms[key];
		const [field, unit] = fields[key];
		for (const reading of citedValues(term)) {
			const ref = reading.citations[0];
			const quote = ref && pages[ref.page]?.slice(ref.start, ref.end);
			if (!ref || !quote) {
				question(card, "Verify the file page.");
				continue;
			}

			const match = card.comparisons.find(
				(c) => c.field === field && c.property_id === property_id,
			);
			const previous =
				lease && saved?.property_id === property_id
					? saved.terms[key]
					: (match?.previous ?? null);
			const proposed = String(Number(reading.value));
			if (
				!card.comparisons.some(
					(c) =>
						c.field === field &&
						c.document_id === document_id &&
						c.proposed === proposed,
				)
			)
				card.comparisons.push({
					field,
					previous,
					proposed,
					unit,
					property_id,
					page: ref.page + 1,
					quote,
					document_id,
				});
		}
	}
}

async function fileEvidence(tx: Tx, file: FileEvidence, card: InboundDecision) {
	const { document_id, pages } = file;
	const read = await inboundDocument(tx, {
		document_id,
		deal_id: card.deal_id,
	});
	if (!read || !pages) {
		if (["lease", "offer", "loi", "amendment"].includes(file.kind))
			question(card, "Check the new file before using its terms.");
		return false;
	}
	const { candidate, coverage, extraction_id, base_version_id, saved } = read;
	const lease = ["lease", "amendment", "commencement_letter"].includes(
		candidate.document_type,
	);
	if (!lease && candidate.document_type !== "loi" && file.kind !== "offer")
		return false;
	const href = `${dealHref(card.deal_id)}&tab=documents&document=${document_id}`;
	card.evidence.push({
		label: `${lease ? (candidate.executed ? "Executed lease" : "Proposed lease") : "Offer"} · ${coverage} coverage`,
		href,
	});
	if (lease) {
		card.effects.push({
			kind: "lease",
			extraction_id,
			base_version_id,
			base_version: saved?.version ?? null,
		});
		if (saved?.document_id !== document_id)
			question(
				card,
				candidate.executed
					? "Review the signed lease before saving a version."
					: "Verify execution of the proposed lease.",
			);
	}
	documentReadings(card, document_id, pages, read, lease);
	return lease;
}

async function contacts(tx: Tx, deal: string, sender: string) {
	const { rows } = await sql<Contact & { broker: boolean }>`
 select distinct p.party_id,e.address,p.role in ('listing_agent','landlord_rep') broker
 from deal_party p join party_email e on e.party_id=p.party_id
 where p.deal_id=${deal} and case when p.role in ('listing_agent','landlord_rep') then e.address=${sender}
 else p.role in ('client','client_contact') and e.label='work' end
 and not exists(select from party_email other where other.address=e.address and other.party_id<>p.party_id)
 `.execute(tx);
	const brokers = rows.filter((c) => c.broker);
	const clients = rows.filter((c) => !c.broker && c.address !== sender);
	return {
		broker: brokers.length === 1 ? brokers[0] : undefined,
		client: clients.length === 1 ? clients[0] : undefined,
	};
}

function resolvedReading(
	group: InboundDecision["comparisons"],
	offers: Awaited<ReturnType<typeof inboundOffers>>,
) {
	const first = group[0];
	const key = FILE_TERM_FIELDS.find((k) => fields[k][0] === first?.field);
	if (!key || !first) return;
	for (const { report, row } of offers.toReversed()) {
		if (row.decision !== "round" || report.property_id !== first.property_id)
			continue;
		const term = report.attachment_terms?.find((t) => t.field === key);
		if (!term || report[key] === undefined || term.value === report[key])
			continue;
		const email = group.find(
			(c) => !c.document_id && c.proposed === String(report[key]),
		);
		const file = group.find(
			(c) =>
				c.document_id === term.document_id && c.proposed === String(term.value),
		);
		if (!email || !file) continue;
		const chosen = row.filed_terms?.[key];
		if (chosen === term.value) return file;
		if (chosen === report[key]) return email;
	}
}

function compareReadings(
	card: InboundDecision,
	offers: Awaited<ReturnType<typeof inboundOffers>>,
) {
	const groups = Map.groupBy(card.comparisons, (c) =>
		[c.property_id, c.field, c.unit].join(":"),
	);
	card.comparisons = [];
	for (const group of groups.values()) {
		const readings = Map.groupBy(group, (c) => c.proposed);
		const selected = readings.size === 2 && resolvedReading(group, offers);
		if (selected) {
			card.comparisons.push(selected);
			continue;
		}
		for (const same of readings.values()) {
			const cited = same.find((c) => c.page !== null) ?? same[0];
			if (cited) card.comparisons.push(cited);
		}
		if (readings.size > 1)
			question(
				card,
				`Which ${group[0]?.field.toLowerCase()} applies? Compare the readings.`,
			);
	}
}

async function mailDecision(tx: Tx, row: Binding, card: InboundDecision) {
	const mail = await mailOf(tx, row.owner_user_id, row);
	if (!mail) return;
	card.effects.push({ kind: "filing", change_id: mail.link_change_id });
	card.evidence.push({
		label: "Email",
		href: `/doc-chats?email=${row.activity_id}`,
	});
	const files = await documents(tx, row);
	const offers = await offerEvidence(tx, row, mail, files, card);
	let lease = false;
	for (const file of files)
		if (await fileEvidence(tx, file, card)) lease = true;
	if (!offers.length && !lease && !row.basis_hash) return;
	compareReadings(card, offers);
	if (!card.comparisons.length)
		question(card, "Verify the proposed terms and their source.");
	const ready = !card.questions.length;
	const { broker, client } = await contacts(tx, row.deal_id, mail.sender);
	const represented =
		(await readRepresentation(tx, row.deal_id)).outreach === "clear";
	if (!broker) question(card, "Verify the inbound broker’s address.", "broker");
	else if (!represented)
		question(
			card,
			"Confirm representation before replying to the broker.",
			"broker",
		);
	if (!client)
		question(card, "Choose a verified client work address.", "client");
	return {
		mail,
		ready,
		broker: represented ? broker : undefined,
		client,
		represented,
	};
}

async function callDecision(
	tx: Tx,
	row: Binding,
	card: InboundDecision,
	session: string,
) {
	if (!(await hasCallCapture(tx))) return false;
	const { rows } = await sql<{
		effect_key: string | null;
		kind: string;
		proposal_id: string | null;
		status: string | null;
		version: string;
		draft_decision: string | null;
		undone: boolean;
	}>`
 select e.effect_key,e.kind,e.proposal_id,p.status,e.draft_decision,e.undone_at is not null undone,
 (select max(id)::text from change where table_name='proposal' and record=jsonb_build_object('id',p.id)) version
 from call_capture_session s join call_capture_deal f using(source_session_id)
 left join call_capture_effect e using(source_session_id,deal_id) left join proposal p on p.id=e.proposal_id
 where s.source_session_id=${session} and s.activity_id=${row.activity_id} and s.owner_user_id=${row.owner_user_id}
 and f.deal_id=${row.deal_id} and f.deal_id=any(s.filed_deal_ids) and s.report_hash is not null
 order by e.effect_key`.execute(tx);
	const href = `${dealHref(row.deal_id)}&tab=activity&activity=${row.activity_id}`;
	card.evidence.push({ label: "Filed call report", href });
	for (const effect of rows) {
		if (!effect.effect_key || effect.undone) continue;
		card.effects.push({
			kind: "call_effect",
			source_session_id: session,
			effect_key: effect.effect_key,
		});
		if (effect.proposal_id && effect.status === "pending") {
			card.covered.push({
				kind: "proposal",
				id: effect.proposal_id,
				version: effect.version,
			});
			card.questions.push({ text: "Review the proposed call update.", href });
		}
		if (effect.kind === "email_draft" && !effect.draft_decision)
			card.questions.push({
				text: "Review the call draft and its recipient.",
				href,
			});
	}
	return rows.length > 0;
}

async function projection(tx: Tx, row: Binding) {
	const { deal_id, activity_id, basis_hash, source_session_id } = row;
	if (source_session_id && !(await hasCallCapture(tx))) return;
	const digest = await readDealDigest(tx, {
		kind: "inbound",
		deal_id,
		activity_id,
	});
	if (!digest) return;
	const card: InboundDecision = {
		kind: "inbound",
		key: `inbound:${activity_id}:${deal_id}`,
		deal_id,
		deal_name: row.deal_name,
		digest,
		basis_hash,
		source: source_session_id
			? { kind: "call", activity_id, source_session_id }
			: { kind: "email", activity_id },
		reason: source_session_id
			? "Review the filed call"
			: "Review proposed terms",
		evidence: [],
		questions: [],
		effects: [],
		covered: [],
		comparisons: [],
	};
	if (source_session_id)
		return (await callDecision(tx, row, card, source_session_id))
			? { card, mail: undefined }
			: undefined;
	const mail = await mailDecision(tx, row, card);
	return mail && { card, mail };
}

async function draftsOf(tx: Tx, row: Binding) {
	const effects: DraftEffect[] = [];
	const { rows } = await sql<{
		id: string;
		version: number;
		state: DraftEffect["state"];
		client: boolean;
	}>`
 select d.id,d.version,d.client,case
 when d.status='sent' or r.outcome in ('confirmed_sent','sent') then 'sent'
 when r.dispatched_at is not null and r.outcome='pending' then 'uncertain'
 when d.status='failed' or r.failed_at is not null then 'failed'
 when d.status='approved' or r.outcome='pending' then 'approved'
 else 'review' end state
 from (select id,revision as version,false as client,status from reply_draft
 where id=${row.reply_id} and owner_user_id=${row.owner_user_id} and email_activity_id=${row.activity_id} and status<>'dismissed'
 union all select id,version,true,case when approval_id is null then 'pending' else 'approved' end
 from doc_email_draft where id=${row.client_turn_id} and owner_user_id=${row.owner_user_id} and target_id=${row.deal_id}) d
 left join lateral (select * from reply_draft_release x where coalesce(x.home_draft_id,x.doc_email_draft_id)=d.id
 and x.cancelled_at is null order by x.approved_revision desc limit 1) r on true order by d.client`.execute(
		tx,
	);
	for (const d of rows) {
		effects.push({
			kind: "draft",
			audience: d.client ? "client" : "broker",
			state: d.state,
			draft: d.client
				? { kind: "doc_email", turn_id: d.id, version: d.version }
				: { kind: "reply", id: d.id, revision: d.version },
		});
	}
	return effects;
}

function showDraft(
	result: DealDecisions,
	card: InboundDecision | undefined,
	effect: DraftEffect,
) {
	const { draft, state } = effect;
	const obsolete =
		!card ||
		card.basis_hash !== card.digest ||
		card.questions.some((q) => !q.audience || q.audience === effect.audience);
	if (obsolete && state !== "sent" && state !== "uncertain") {
		result.withdrawn.push(draft);
		if (state === "review") effect.state = "changed";
	}
	if (!card) return;
	card.effects.push(effect);
	if (state === "review" || state === "failed")
		card.covered.push(
			draft.kind === "reply"
				? { kind: "reply", id: draft.id, version: draft.revision }
				: { kind: "doc_email", id: draft.turn_id, version: draft.version },
		);
}

async function showNote(
	tx: Tx,
	row: Binding,
	result: DealDecisions,
	card: InboundDecision | undefined,
) {
	const { note_change_id, activity_id, deal_id } = row;
	if (note_change_id) {
		const note = await decisionNote(tx, note_change_id, deal_id);
		if (note?.state === "applied") {
			const effect = {
				kind: "note" as const,
				activity_id: note.activity_id,
				change_id: note_change_id,
			};
			result.handled.push({ activity_id, deal_id, effect });
			card?.effects.push(effect);
		}
	}
}

export async function readInboundDecisions(tx: Tx, owner: string) {
	const result: {
		decisions: InboundDecision[];
		withdrawn: DealDraft[];
		handled: DealDecisions["handled"];
	} = { decisions: [], withdrawn: [], handled: [] };
	const rows = await bindings(tx, owner)
		.orderBy("b.activity_id")
		.orderBy("b.deal_id")
		.execute();
	for (const row of rows) {
		const projected = await projection(tx, row);
		const card = projected?.card;
		await showNote(tx, row, result, card);
		const drafts = await draftsOf(tx, row);
		for (const draft of drafts) showDraft(result, card, draft);
		if (!card) continue;
		if (projected.mail?.ready) {
			if (!row.client_turn_id && projected.mail.client)
				question(
					card,
					"Review the client update in Doc, including any required template.",
					"client",
				);
			if (!row.reply_id && projected.mail.broker)
				question(
					card,
					"Check the existing broker conversation in Doc.",
					"broker",
				);
		}
		if (
			card.questions.length ||
			!row.basis_hash ||
			card.effects.some(
				(e) =>
					e.kind === "call_effect" ||
					(e.kind === "draft" &&
						e.state !== "sent" &&
						(e.state !== "approved" || card.basis_hash !== card.digest)),
			)
		)
			result.decisions.push(card);
	}
	return result;
}

async function existingReply(tx: Tx, row: Binding, mail: Mail) {
	const { rows } = await sql<{ id: string; status: string; exact: boolean }>`
 select d.id,d.status,d.email_activity_id=${row.activity_id} exact from reply_draft d join email e on e.activity_id=d.email_activity_id
 where d.owner_user_id=${row.owner_user_id} and (d.email_activity_id=${row.activity_id}
 or e.conversation_id=${mail.conversation_id} and d.status in ('pending','approved','failed'))
 order by exact desc limit 1`.execute(tx);
	return rows[0];
}

async function prepareReply(tx: Tx, row: Binding, mail: Mail) {
	const existing = await existingReply(tx, row, mail);
	if (existing)
		return existing.exact && existing.status === "pending" ? existing.id : null;
	const evidence = (mail.authored ?? beforeEmailHistory(mail.body)).slice(
		0,
		2000,
	);
	if (!evidence.trim()) return null;
	const subject = /^re:/i.test(mail.subject)
		? mail.subject
		: `Re: ${mail.subject}`;
	const saved = await storeReplyDraft(tx, row, {
		proposed_by_job: "mail_capture",
		evidence,
		subject: subject.slice(0, 998),
		body: "Thanks for sending the proposed terms. I’ll review them and follow up.",
	});
	const verified = await existingReply(tx, row, mail);
	return verified?.exact &&
		verified.id === saved.id &&
		verified.status === "pending"
		? saved.id
		: null;
}

async function recordNote(tx: Tx, row: Binding) {
	const id = await saveDocNote(
		tx,
		{ kind: "deal", id: row.deal_id },
		"Received proposed terms for review.",
		crypto.randomUUID(),
	);
	const change = await tx
		.selectFrom("change")
		.select("id")
		.where("table_name", "=", "activity")
		.where("action", "=", "insert")
		.where(
			sql<boolean>`record=jsonb_build_object('id',${id}::uuid) and saved_in=pg_current_xact_id()`,
		)
		.executeTakeFirstOrThrow();
	return change.id;
}

async function prepareClient(
	tx: Tx,
	row: Binding,
	card: InboundDecision,
	client: Contact,
	prepare: PrepareDealEmail,
) {
	const { deal_id, activity_id, owner_user_id } = row;
	const properties = [...new Set(card.comparisons.map((c) => c.property_id))];
	if (properties.length !== 1 || !properties[0]) return null;
	const property = await tx
		.selectFrom("property as p")
		.innerJoin("deal_property as dp", "dp.property_id", "p.id")
		.select("p.address")
		.where("dp.deal_id", "=", deal_id)
		.where("p.id", "=", properties[0])
		.executeTakeFirst();
	if (!property?.address) return null;
	const terms = [
		...new Set(
			card.comparisons
				.filter((c) => c.proposed !== null && c.unit)
				.map((c) => `${c.field} is ${c.proposed} ${c.unit}.`),
		),
	];
	if (!terms.length) return null;
	const result = await prepare(
		tx,
		{
			kind: "inbound",
			owner_user_id,
			activity_id,
			deal_id,
			digest: card.digest,
		},
		"client",
		{
			recipient_party_id: client.party_id,
			recipient: client.address,
			subject: "Proposed terms for review",
			body: `I received proposed terms for ${property.address}. ${terms.join(" ")} These terms are still under review.`,
		},
	);
	return result.kind === "prepared" ? result.draft.turn_id : null;
}

function updateBinding(tx: Tx, row: Binding) {
	return tx
		.updateTable("doc_deal_decision")
		.where("owner_user_id", "=", row.owner_user_id)
		.where("activity_id", "=", row.activity_id)
		.where("deal_id", "=", row.deal_id);
}

export async function processInboundDecision(
	tx: Tx,
	owner: string,
	key: Key,
	prepare: PrepareDealEmail,
) {
	const row = await lockSource(tx, owner, key);
	if (!row) return;
	const current = await projection(tx, row);
	if (!current || (row.basis_hash && current.card.digest !== row.basis_hash))
		return;
	const { card, mail } = current;
	let { note_change_id, reply_id, client_turn_id } = row;
	if (mail) {
		const {
			rows: [stamp],
		} = await sql<{
			job: string | null;
		}>`select current_setting('engine.job',true) job`.execute(tx);
		await sql`select set_config('engine.job','mail_capture',true)`.execute(tx);
		note_change_id ??= await recordNote(tx, row);
		if (mail.ready && mail.broker)
			reply_id ??= await prepareReply(tx, row, mail.mail);
		await sql`select set_config('engine.job',${stamp?.job ?? ""},true)`.execute(
			tx,
		);
		if (mail.ready && mail.client)
			client_turn_id ??= await prepareClient(
				tx,
				row,
				card,
				mail.client,
				prepare,
			);
	}
	if (
		!row.basis_hash ||
		note_change_id !== row.note_change_id ||
		reply_id !== row.reply_id ||
		client_turn_id !== row.client_turn_id
	)
		await updateBinding(tx, row)
			.set({
				basis_hash: card.digest,
				note_change_id,
				reply_id,
				client_turn_id,
			})
			.execute();
}

export const validateInboundSource: ValidateDealSource = async (
	tx,
	source,
	draft,
	phase,
) => {
	const changed = { kind: "refused", reason: "source_changed" } as const;
	if (source.kind !== "inbound") return changed;
	const row = await bindings(tx, source.owner_user_id)
		.where("b.activity_id", "=", source.activity_id)
		.where("b.deal_id", "=", source.deal_id)
		.executeTakeFirst();
	if (
		!row ||
		row.source_session_id ||
		(row.basis_hash && row.basis_hash !== source.digest)
	)
		return changed;
	const pointer = draft.kind === "reply" ? row.reply_id : row.client_turn_id;
	if (
		pointer !== (draft.kind === "reply" ? draft.id : draft.turn_id) &&
		!(phase === "edit" && !pointer)
	)
		return changed;
	const result = await projection(tx, row);
	if (!result?.mail?.ready || result.card.digest !== source.digest)
		return changed;
	const audience = draft.kind === "reply" ? "broker" : "client";
	if (audience === "broker" && !result.mail.represented)
		return { kind: "refused", reason: "representation_required" };
	const contact = result.mail[audience];
	return contact
		? { kind: "current", audience, recipient: contact.address }
		: { kind: "refused", reason: "recipient_unavailable" };
};

export async function reviewInboundDecision(
	tx: Tx,
	owner: string,
	activity_id: string,
	input: DecisionReview,
	edit: (tx: Tx, line: ReviewedMessage) => Promise<void>,
) {
	const row = await lockSource(tx, owner, {
		activity_id,
		deal_id: input.deal_id,
	});
	if (!row) missing();
	const current = await projection(tx, row);
	if (
		!current?.mail?.ready ||
		row.basis_hash !== input.previous_hash ||
		current.card.digest !== input.current_hash ||
		current.card.questions.length
	)
		stale();
	const drafts = (await draftsOf(tx, row)).filter(
		(d) => d.state !== "sent" && d.state !== "uncertain",
	);
	const submitted = new Map(input.drafts.map((line) => [line.audience, line]));
	if (submitted.size !== input.drafts.length) stale();
	for (const { draft, audience, state } of drafts) {
		const line = submitted.get(audience);
		if (!line && (state === "approved" || state === "failed")) {
			await edit(tx, { draft, audience });
			continue;
		}
		submitted.delete(audience);
		if (
			!line ||
			!(draft.kind === "reply"
				? line.draft.kind === "reply" &&
					draft.id === line.draft.id &&
					draft.revision === line.draft.revision
				: line.draft.kind === "doc_email" &&
					draft.turn_id === line.draft.turn_id &&
					draft.version === line.draft.version)
		)
			stale();
		await edit(tx, line);
	}
	if (submitted.size) stale();
	await updateBinding(tx, row)
		.set({ basis_hash: input.current_hash })
		.execute();
	return { status: "reviewed", deal_id: input.deal_id, activity_id };
}

export async function undoInboundDecisionNote(
	tx: Tx,
	owner: string,
	activity_id: string,
	input: UndoDecisionNote,
) {
	const { deal_id, change_id } = input;
	const row = await lockSource(tx, owner, { activity_id, deal_id }, true);
	if (!row) missing();
	if (row.note_change_id !== change_id) stale();
	const note = await decisionNote(tx, change_id, deal_id);
	if (!note || note.state === "changed") stale();
	if (note.state === "applied")
		await deleteGeneratedNotes(tx, [note.activity_id]);
	return { status: "undone", activity_id, deal_id, change_id };
}
