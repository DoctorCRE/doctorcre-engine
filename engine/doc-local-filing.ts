import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { sql, type Transaction } from "kysely";
import type { z } from "zod";
import { Refusal } from "./answer.ts";
import { documentDisposition } from "./attachments.ts";
import type { JsonObject } from "./database.d.ts";
import {
	type DocExactFile,
	type DocFilingCommand,
	type DocFilingTask,
	type DocLocalFailure,
	type DocLocalOutcome,
	type DocLocalTarget,
	docFileBytes,
	type docFilingStart,
	docFolderReport,
	docInlineBytes,
	type docInlineFile,
} from "./doc-file-binding.ts";
import {
	documentTemplateArtifact,
	templateMime,
} from "./doc-file-templates.ts";
import { docLinkOnline, docLinkRecentlySeen } from "./doc-link.ts";
import {
	type DocSkillBindings,
	readDocSkillBytes,
} from "./doc-skill-results.ts";
import { recordDocTurnChange, recordDocWorkReady } from "./live/doc-notices.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { SaveRefusal } from "./save.ts";

type Tx = Transaction<DB>;
type FilingTransaction = <T>(run: (tx: Tx) => Promise<T>) => Promise<T>;
type Inline = z.infer<typeof docInlineFile>;
type Filing = {
	id: string;
	owner_user_id: string;
	turn_id: string;
	link_id: string;
	claim_id: string;
	current: boolean;
	mode: "local_only" | "both";
	file: DocExactFile;
	inline_bytes: Inline | null;
	requested_path: string;
	target: DocLocalTarget | null;
	approval_id: string | null;
	deal_receipt: JsonObject | null;
	execution_id: string | null;
	outcome: DocLocalOutcome | { reason: "blocked_by_deal" } | null;
};
const json = (data: unknown) => sql`${JSON.stringify(data)}::jsonb`;
const expiry = sql`clock_timestamp() + interval '5 minutes'`;
const liveWindow = sql<boolean>`t.claim_until > clock_timestamp() + interval '15 seconds'
	and t.claim_state @> '{"prompt_released":true}'::jsonb
	and not (t.claim_state @> '{"cancel_requested":true}'::jsonb)`;
const grantTable = sql<{
	installed: boolean;
}>`select to_regclass('next.doc_grant') is not null as installed`;

function fail(status: 404 | 409 | 503, error: Refusal["error"]): never {
	throw new SaveRefusal(new Refusal(status, error));
}

async function link(tx: Tx) {
	const {
		rows: [row],
	} = await sql<{
		id: string;
		local_folder: unknown;
		credential_hash: string;
		recently_seen: boolean;
	}>`
		select id, local_folder, credential_hash, ${docLinkRecentlySeen} as recently_seen
		from doc_link where owner_user_id = ${ACTING_USER}
	`.execute(tx);
	return (
		row && { ...row, folder: docFolderReport.safeParse(row.local_folder).data }
	);
}

async function getFiling(tx: Tx, id: string, lock = false) {
	return (
		await sql<Filing & { deal_already_confirmed: boolean }>`
		select o.*, o.expires_at > clock_timestamp() as current,
			o.mode = 'both' and o.deal_receipt is null and exists (
				select from doc_turn t where t.id = o.turn_id and t.confirmation_key is not null
			) as deal_already_confirmed
		from doc_local_filing o where o.id = ${id} and o.owner_user_id = ${ACTING_USER}
		${lock ? sql`for update` : sql``}`.execute(tx)
	).rows[0];
}

async function staleClaim(tx: Tx, filing: Filing, lock = false) {
	if (!filing.current) return true;
	return !(
		await sql`select 1 from doc_turn t where t.id = ${filing.turn_id}
		and ((not ${Boolean(filing.inline_bytes)} and t.state = 'answered') or
		(t.state = 'working' and t.claim_id = ${filing.claim_id} and ${liveWindow}))
		${lock && filing.inline_bytes ? sql`for update` : sql``}`.execute(tx)
	).rows.length;
}

async function grant(tx: Tx, filing: Filing, lock = false) {
	if (!filing.approval_id) return undefined;
	return (
		await sql<{ decision: string | null; revoked: boolean; granted: boolean }>`
		select a.decision, g.revoked_at is not null as revoked, g.id is not null as granted
		from doc_approval_request a left join doc_grant g using (id)
		where a.id = ${filing.approval_id} and a.claim_id = ${filing.claim_id}
		${lock ? sql`for update of a` : sql``}`.execute(tx)
	).rows[0];
}

function notify(tx: Tx, turn: string, work = false) {
	recordDocTurnChange(tx, turn);
	if (work) recordDocWorkReady(tx, turn);
}

function verifiedBytes(
	filing: Filing,
	bytes: Uint8Array<ArrayBuffer> | undefined,
) {
	if (!bytes) return;
	const { sha256, byte_count } = docFileBytes(bytes);
	if (sha256 === filing.file.sha256 && byte_count === filing.file.byte_count)
		return bytes;
}

async function exactBytes(
	env: DocSkillBindings,
	filing: Filing,
	dealDigest?: () => Promise<string | null | undefined>,
) {
	if (filing.inline_bytes)
		return verifiedBytes(filing, docInlineBytes(filing.inline_bytes));
	const [staged] = await Promise.allSettled([
		readDocSkillBytes(env, filing.turn_id, filing.file.sha256),
	]);
	if (staged.status === "fulfilled")
		return verifiedBytes(filing, staged.value.bytes);
	const sha256 = await dealDigest?.();
	if (sha256 !== filing.file.sha256) return;
	const object = await env.DEAL_DOCUMENTS?.get(`sha256/${sha256}`);
	if (object)
		return verifiedBytes(
			filing,
			Buffer.from(await new Response(object.body).arrayBuffer()),
		);
}

async function insertFiling(
	tx: Tx,
	input: {
		turn: string;
		linkId: string;
		claim: string;
		mode: Filing["mode"];
		file: DocExactFile;
		path: string;
		inline?: Inline;
	},
) {
	const {
		rows: [row],
	} = await sql<{ id: string }>`insert into doc_local_filing
		(owner_user_id, turn_id, link_id, claim_id, expires_at, mode, file, inline_bytes, requested_path)
		values (${ACTING_USER}, ${input.turn}, ${input.linkId}, ${input.claim}, ${expiry}, ${input.mode},
		${json(input.file)}, ${input.inline ? json(input.inline) : null}, ${input.path}) returning id`.execute(
		tx,
	);
	if (!row) throw new Error("Missing filing operation");
	notify(tx, input.turn, true);
	return row.id;
}

async function checkTemplateFiling(
	tx: Tx,
	env: DocSkillBindings & { LIVE_CHANNEL?: LiveChannelBinding },
	turn: string,
	input: z.infer<typeof docFilingStart>,
	previous?: { linkId: string; rootRevision: string },
) {
	if (!(await grantTable.execute(tx)).rows[0]?.installed)
		fail(503, "doc_approval_unavailable");
	const {
		rows: [source],
	} = await sql<{
		answer: { artifact?: unknown; proposal?: unknown };
		confirmation_key: string | null;
	}>`
		select answer, confirmation_key from doc_turn where id = ${turn} and owner_user_id = ${ACTING_USER}
		and state = 'answered' for update`.execute(tx);
	if (!source) fail(404, "not_found");
	const file = documentTemplateArtifact.safeParse(
		source.answer?.proposal ?? source.answer?.artifact,
	).data;
	if (!file || file.sha256 !== input.sha256) fail(409, "target_changed");
	if (input.mode === "both" && source.confirmation_key)
		fail(409, "already_confirmed");
	const mac = await link(tx);
	if (
		mac?.folder?.status !== "ready" ||
		!(await docLinkOnline(
			env.LIVE_CHANNEL,
			mac.credential_hash,
			mac.recently_seen,
		))
	)
		fail(409, "doc_approval_unavailable");
	if (
		previous &&
		(previous.linkId !== mac.id ||
			previous.rootRevision !== mac.folder.root_revision)
	)
		fail(409, "target_changed");
	const existing = (
		await sql<Filing>`select *, expires_at > clock_timestamp() as current
		from doc_local_filing where turn_id = ${turn} and link_id = ${mac.id} and mode = ${input.mode}
		and inline_bytes is null and file ->> 'sha256' = ${input.sha256}
		order by expires_at desc limit 1 for update`.execute(tx)
	).rows[0];
	if (existing) {
		const decision = await grant(tx, existing);
		if (
			existing.requested_path !== input.path ||
			!existing.current ||
			(existing.outcome &&
				(!("reason" in existing.outcome) ||
					existing.outcome.reason !== "blocked_by_deal")) ||
			decision?.revoked ||
			decision?.decision === "deny"
		)
			await retryDocLocalFiling(tx, existing.id, env.LIVE_CHANNEL, input.path);
		return { operation_id: existing.id };
	}
	return { file, linkId: mac.id, rootRevision: mac.folder.root_revision };
}

export async function startDocTemplateFiling(
	transact: FilingTransaction,
	env: DocSkillBindings & { LIVE_CHANNEL?: LiveChannelBinding },
	turn: string,
	input: z.infer<typeof docFilingStart>,
) {
	const initial = await transact((tx) =>
		checkTemplateFiling(tx, env, turn, input),
	);
	if ("operation_id" in initial) return initial;
	const [stored] = await Promise.allSettled([
		readDocSkillBytes(env, turn, input.sha256),
	]);
	return transact(async (tx) => {
		const current = await checkTemplateFiling(tx, env, turn, input, initial);
		if ("operation_id" in current) return current;
		if (stored.status === "rejected") throw stored.reason;
		const { file, linkId } = current;
		const id = await insertFiling(tx, {
			turn,
			linkId,
			claim: randomUUID(),
			mode: input.mode,
			path: input.path,
			file: {
				name: file.name,
				format: file.format,
				mime_type: templateMime[file.format],
				...docFileBytes(stored.value.bytes),
			},
		});
		return { operation_id: id };
	});
}

export async function docLocalToolReady(tx: Tx) {
	return (
		(await link(tx))?.folder?.status === "ready" &&
		(await grantTable.execute(tx)).rows[0]?.installed
	);
}

export async function startDocInlineFiling(
	tx: Tx,
	claim: string,
	path: string,
	inline: Inline,
) {
	if (!(await grantTable.execute(tx)).rows[0]?.installed) return;
	const mac = await link(tx);
	if (mac?.folder?.status !== "ready") return;
	const turn = (
		await sql<{
			id: string;
		}>`select t.id from doc_turn t where t.claim_id = ${claim}
		and t.owner_user_id = ${ACTING_USER} and t.state = 'working' and ${liveWindow} for update`.execute(
			tx,
		)
	).rows[0];
	if (!turn) return;
	const name = posix.basename(path);
	if (!name || name.length > 255) return;
	const extension = posix.extname(name).slice(1).toLowerCase();
	const format = extension || (inline.text === undefined ? "binary" : "text");
	const mime_type =
		format === "docx" || format === "xlsx"
			? templateMime[format]
			: inline.text === undefined
				? "application/octet-stream"
				: "text/plain; charset=utf-8";
	const id = await insertFiling(tx, {
		turn: turn.id,
		linkId: mac.id,
		claim,
		mode: "local_only",
		path,
		inline,
		file: {
			name,
			format,
			mime_type,
			sha256: inline.sha256,
			byte_count: inline.byte_count,
		},
	});
	return { id };
}

export async function claimDocLocalFiling(
	tx: Tx,
	claimId?: string,
): Promise<DocFilingTask | undefined> {
	if (!(await grantTable.execute(tx)).rows[0]?.installed) return;
	const mac = await link(tx);
	if (!mac) return;
	const { rows } =
		await sql<Filing>`select o.*, o.expires_at > clock_timestamp() as current
		from doc_local_filing o left join doc_grant g on g.id = o.approval_id
		left join doc_approval_request a on a.id = o.approval_id
		where o.link_id = ${mac.id} and o.owner_user_id = ${ACTING_USER}
		${claimId ? sql`and o.claim_id = ${claimId}` : sql``}
		and (o.outcome is null or o.outcome ->> 'reason' = 'receipt_pending')
		and (o.execution_id is not null or (o.expires_at > clock_timestamp()
		and (o.target is null or (${Boolean(claimId)} and a.decision is null) or (g.id is not null and g.revoked_at is null and (o.mode = 'local_only' or o.deal_receipt is not null)))))
		order by (o.execution_id is not null), o.expires_at`.execute(tx);
	for (const row of rows) {
		const ids = { operation_id: row.id, claim_id: row.claim_id };
		if (row.target && row.execution_id)
			return {
				kind: "local_filing",
				...ids,
				target: row.target,
				file: row.file,
				execution_id: row.execution_id,
			};
		if (await staleClaim(tx, row)) continue;
		if (!row.target)
			return {
				kind: "probe",
				...ids,
				link_id: row.link_id,
				path: row.requested_path,
			};
		if (claimId && !(await grant(tx, row))?.granted)
			return { kind: "waiting_approval", ...ids };
		return { kind: "local_filing", ...ids, target: row.target, file: row.file };
	}
}

type FilingMac = NonNullable<Awaited<ReturnType<typeof link>>>;

function validTarget(target: DocLocalTarget, mac: FilingMac) {
	const folder = mac.folder;
	return (
		folder?.status === "ready" &&
		target.link_id === mac.id &&
		target.root_revision === folder.root_revision &&
		target.root_identity.device === folder.root_identity.device &&
		target.root_identity.inode === folder.root_identity.inode &&
		posix.join(folder.canonical_root, target.relative_path) ===
			target.canonical_target
	);
}

async function setOutcome(tx: Tx, filing: Filing, outcome: DocLocalOutcome) {
	await sql`update doc_local_filing set outcome = ${json(outcome)} where id = ${filing.id}`.execute(
		tx,
	);
	notify(tx, filing.turn_id);
}

function docFilingDownload(bytes: Uint8Array<ArrayBuffer>, file: DocExactFile) {
	return new Response(bytes, {
		headers: {
			"Cache-Control": "private, no-store",
			"Content-Type": file.mime_type,
			"Content-Disposition": documentDisposition(file.name),
			"X-Content-Type-Options": "nosniff",
		},
	});
}

function filingCommandResponse(status: 204 | 404) {
	return new Response(null, {
		status,
		headers: { "Cache-Control": "no-store" },
	});
}

async function recordLocalFilingResult(
	tx: Tx,
	filing: Filing,
	command: Extract<DocFilingCommand, { kind: "local_result" }>,
) {
	if (filing.execution_id !== command.execution_id || !filing.target) return;
	const result = command.outcome;
	if ("receipt" in result) {
		const receipt = result.receipt;
		if (
			receipt.operation_id !== filing.id ||
			receipt.link_id !== filing.link_id ||
			receipt.relative_path !== filing.target.relative_path ||
			receipt.sha256 !== filing.file.sha256 ||
			receipt.byte_count !== filing.file.byte_count
		)
			return;
	}
	if (
		!filing.outcome ||
		("reason" in filing.outcome &&
			(filing.outcome.reason === "receipt_pending" || "receipt" in result))
	)
		await setOutcome(tx, filing, result);
	return filingCommandResponse(204);
}

async function recordFilingProbe(
	tx: Tx,
	filing: Filing,
	mac: FilingMac,
	command: Extract<DocFilingCommand, { kind: "probe_result" }>,
) {
	if (filing.target || filing.outcome) return;
	if ("reason" in command.result) {
		await setOutcome(tx, filing, command.result);
		return filingCommandResponse(204);
	}
	if (!validTarget(command.result, mac)) return;
	const {
		rows: [approval],
	} = await sql<{ id: string }>`insert into doc_approval_request
		(owner_user_id, turn_id, claim_id, capability, target, limits)
		values (${ACTING_USER}, ${filing.turn_id}, ${filing.claim_id}, 'file_write', ${command.result.canonical_target},
		'One exact file in the selected local folder for this filing operation.')
		on conflict (turn_id, claim_id) where decision is null do nothing returning id`.execute(
		tx,
	);
	if (!approval) return;
	await sql`update doc_local_filing set target = ${json(command.result)}, approval_id = ${approval.id}
		where id = ${filing.id}`.execute(tx);
	notify(tx, filing.turn_id);
	return filingCommandResponse(204);
}

async function applyDocFilingCommand(
	tx: Tx,
	command: DocFilingCommand,
	checked?: { filing: Filing; bytes: Uint8Array<ArrayBuffer> | undefined },
) {
	const mac = await link(tx);
	const filing = await getFiling(tx, command.operation_id, true);
	if (
		!mac ||
		!filing ||
		mac.id !== filing.link_id ||
		command.claim_id !== filing.claim_id
	)
		return;
	if (command.kind === "local_result")
		return recordLocalFilingResult(tx, filing, command);
	if (await staleClaim(tx, filing, command.kind === "authorize_local")) return;
	if (command.kind === "probe_result")
		return recordFilingProbe(tx, filing, mac, command);
	const approved = await grant(tx, filing, command.kind === "authorize_local");
	if (
		!approved?.granted ||
		approved.revoked ||
		!filing.target ||
		!validTarget(filing.target, mac) ||
		(filing.mode === "both" && !filing.deal_receipt) ||
		filing.outcome ||
		filing.execution_id
	)
		return;
	if (command.kind === "artifact_unavailable") {
		await setOutcome(tx, filing, { reason: "artifact_unavailable" });
		return filingCommandResponse(204);
	}
	// Lock the grant so revocation and issuance have a single order.
	if (
		command.kind === "authorize_local" &&
		!(
			await sql`select 1 from doc_grant where id = ${filing.approval_id} and revoked_at is null for update`.execute(
				tx,
			)
		).rows.length
	)
		return;
	if (!filing.inline_bytes && !checked) return filing;
	const bytes = filing.inline_bytes
		? verifiedBytes(filing, docInlineBytes(filing.inline_bytes))
		: checked?.filing.id === filing.id &&
				checked.filing.approval_id === filing.approval_id
			? checked.bytes
			: undefined;
	if (!bytes) return;
	if (command.kind === "local_bytes")
		return docFilingDownload(bytes, filing.file);
	const execution_id = randomUUID();
	await sql`update doc_local_filing set execution_id = ${execution_id} where id = ${filing.id}`.execute(
		tx,
	);
	notify(tx, filing.turn_id);
	return Response.json(
		{ execution_id },
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function runDocFilingCommand(
	transact: <T extends object>(
		run: (tx: Tx) => Promise<T>,
	) => Promise<T | Response>,
	env: DocSkillBindings,
	command: DocFilingCommand,
) {
	const filing = await transact(
		async (tx) =>
			(await applyDocFilingCommand(tx, command)) ?? filingCommandResponse(404),
	);
	if (filing instanceof Response) return filing;
	const bytes = await exactBytes(env, filing);
	return transact(async (tx) => {
		const result = await applyDocFilingCommand(tx, command, { filing, bytes });
		return result instanceof Response ? result : filingCommandResponse(404);
	});
}

type DealFilingApproval = { turn: string; sha256: string; deal: JsonObject };

async function localFilingForDecision(
	tx: Tx,
	approvalId: string,
	decision: "approve" | "deny",
	both?: DealFilingApproval,
	lock = false,
) {
	const {
		rows: [row],
	} = await sql<Filing>`select *, expires_at > clock_timestamp() as current
		from doc_local_filing where approval_id = ${approvalId} and owner_user_id = ${ACTING_USER}
		${lock ? sql`for update` : sql``}`.execute(tx);
	if (!row) return;
	if (!row.target || (await staleClaim(tx, row)))
		fail(409, "doc_approval_expired");
	const mac = await link(tx);
	if (!mac || !validTarget(row.target, mac)) fail(409, "target_changed");
	if (
		both
			? row.mode !== "both" ||
				row.turn_id !== both.turn ||
				row.file.sha256 !== both.sha256 ||
				row.deal_receipt !== null
			: decision === "approve" && row.mode === "both" && !row.deal_receipt
	)
		fail(409, "target_changed");
	return row;
}

export async function prepareLocalFilingApproval(
	transact: (
		load: (tx: Tx) => Promise<Filing | undefined>,
	) => Promise<Filing | undefined>,
	env: DocSkillBindings,
	approvalId: string,
) {
	const row = await transact(async (tx) => {
		const filing = await localFilingForDecision(
			tx,
			approvalId,
			"approve",
		).catch((error: unknown) => {
			if (!(error instanceof SaveRefusal)) throw error;
			return undefined;
		});
		if (
			filing &&
			!filing.inline_bytes &&
			(await grant(tx, filing))?.decision === null
		)
			return filing;
	});
	if (row && (await exactBytes(env, row))) return { operation_id: row.id };
}

export async function decideLocalFiling(
	tx: Tx,
	approvalId: string,
	decision: "approve" | "deny",
	prepared?: DealFilingApproval | { operation_id: string },
) {
	const both = prepared && "deal" in prepared ? prepared : undefined;
	const row = await localFilingForDecision(
		tx,
		approvalId,
		decision,
		both,
		true,
	);
	if (!row) return;
	const saved = await sql`update doc_approval_request set decision = ${decision}
		where id = ${approvalId} and claim_id = ${row.claim_id} and decision is null returning id`.execute(
		tx,
	);
	if (!saved.rows.length) fail(409, "doc_approval_decided");
	if (decision === "approve" && !both) {
		const exact = row.inline_bytes
			? verifiedBytes(row, docInlineBytes(row.inline_bytes))
			: prepared &&
				"operation_id" in prepared &&
				prepared.operation_id === row.id;
		if (!exact) fail(409, "target_changed");
	}
	if (decision === "approve")
		await sql`insert into doc_grant (id, owner_user_id) values (${approvalId}, ${ACTING_USER})`.execute(
			tx,
		);
	if (both)
		await sql`update doc_local_filing set deal_receipt = ${json(both.deal)}, outcome = null where id = ${row.id}`.execute(
			tx,
		);
	notify(tx, row.turn_id, decision === "approve");
	return { id: approvalId, decision, operation_id: row.id };
}

export async function recordDocDealRefusal(
	tx: Tx,
	input: { turn: string; approval: string },
) {
	// The approval identifies the filing even when the submitted digest was refused.
	const result =
		await sql`update doc_local_filing o set outcome = '{"reason":"blocked_by_deal"}'::jsonb
		where o.owner_user_id = ${ACTING_USER} and o.turn_id = ${input.turn}
		and o.approval_id = ${input.approval}
		and o.mode = 'both' and o.deal_receipt is null and o.outcome is null
		and exists (select from doc_approval_request a where a.id = o.approval_id and a.decision is null)`.execute(
			tx,
		);
	if (result.numAffectedRows) notify(tx, input.turn);
}

export async function readDocLocalStatus(
	tx: Tx,
	id: string,
	binding?: LiveChannelBinding,
) {
	const row = await getFiling(tx, id);
	if (!row) fail(404, "not_found");
	const approval = await grant(tx, row);
	const mac = await link(tx);
	const pending = (reason: string) => ({ state: "pending", reason });
	const pendingOnMac = async (reason: string) =>
		pending(
			mac &&
				(await docLinkOnline(binding, mac.credential_hash, mac.recently_seen))
				? reason
				: "mac_offline",
		);
	const failed = (reason: DocLocalFailure | "already_confirmed") => ({
		state: "failed",
		reason,
	});
	const outcome: Filing["outcome"] | { reason: "already_confirmed" } =
		row.deal_already_confirmed && approval?.decision !== "deny"
			? { reason: "already_confirmed" }
			: row.outcome;
	const local =
		outcome && "receipt" in outcome
			? { state: "saved", receipt: outcome.receipt }
			: outcome
				? outcome.reason === "receipt_pending"
					? pending(outcome.reason)
					: outcome.reason === "blocked_by_deal"
						? approval?.decision === "deny"
							? { state: "denied" }
							: (await staleClaim(tx, row))
								? failed("claim_superseded")
								: { state: "blocked_by_deal" }
						: failed(outcome.reason)
				: row.execution_id
					? pending("receipt_pending")
					: approval?.decision === "deny"
						? { state: "denied" }
						: approval?.revoked
							? failed("grant_revoked")
							: (await staleClaim(tx, row))
								? failed("claim_superseded")
								: !mac || mac.id !== row.link_id
									? failed("claim_superseded")
									: !row.target
										? await pendingOnMac("resolving_target")
										: !validTarget(row.target, mac)
											? failed("root_changed")
											: !approval?.decision
												? { state: "review" }
												: await pendingOnMac("work_in_progress");
	return {
		operation_id: row.id,
		mode: row.mode,
		file: row.file,
		local,
		deal: row.deal_receipt,
		approval_id: row.approval_id,
		target: row.target,
		folder: mac?.folder?.canonical_root,
		download_href: `/api/engine/doc/local-filing/${row.id}/download`,
	};
}

export async function retryDocLocalFiling(
	tx: Tx,
	id: string,
	binding?: LiveChannelBinding,
	path?: string,
) {
	const row = await getFiling(tx, id, true);
	if (!row) fail(404, "not_found");
	if (
		(row.outcome && "receipt" in row.outcome) ||
		(row.execution_id &&
			(!row.outcome || row.outcome.reason === "receipt_pending"))
	)
		return readDocLocalStatus(tx, id, binding);
	const approval = await grant(tx, row);
	const mac = await link(tx);
	if (
		!mac?.folder ||
		mac.id !== row.link_id ||
		mac.folder.status !== "ready" ||
		!(await docLinkOnline(binding, mac.credential_hash, mac.recently_seen))
	)
		return readDocLocalStatus(tx, id, binding);
	if (row.mode === "both" && !row.deal_receipt && path === undefined)
		return readDocLocalStatus(tx, id, binding);
	const stale = await staleClaim(tx, row);
	if (
		!path &&
		row.target &&
		validTarget(row.target, mac) &&
		approval?.granted &&
		!approval.revoked &&
		!stale
	) {
		await sql`update doc_local_filing set outcome = null, execution_id = null where id = ${id}`.execute(
			tx,
		);
	} else {
		const claim = row.inline_bytes
			? (
					await sql<{ claim_id: string }>`select t.claim_id from doc_turn t
				where t.id = ${row.turn_id} and t.state = 'working' and ${liveWindow} for update`.execute(
						tx,
					)
				).rows[0]?.claim_id
			: randomUUID();
		if (!claim) return readDocLocalStatus(tx, id, binding);
		if (row.inline_bytes && approval?.decision === null)
			await sql`update doc_approval_request set decision = 'deny' where id = ${row.approval_id} and decision is null`.execute(
				tx,
			);
		await sql`update doc_local_filing set claim_id = ${claim}, expires_at = ${expiry},
			requested_path = ${path ?? row.requested_path}, target = null, approval_id = null, outcome = null, execution_id = null
			where id = ${id}`.execute(tx);
	}
	notify(tx, row.turn_id, true);
	return readDocLocalStatus(tx, id, binding);
}

export async function downloadDocLocalFiling(
	transact: FilingTransaction,
	env: DocSkillBindings,
	id: string,
) {
	const row = await transact((tx) => getFiling(tx, id));
	if (!row) fail(404, "not_found");
	const bytes = await exactBytes(env, row, async () => {
		const document = row.deal_receipt?.document_id;
		if (typeof document !== "string") return;
		return transact(async (tx) => {
			const current = await getFiling(tx, id);
			if (current?.deal_receipt?.document_id !== document) return;
			const record = await tx
				.selectFrom("document")
				.select("sha256")
				.where("id", "=", document)
				.executeTakeFirst();
			return record?.sha256;
		});
	});
	if (!bytes) fail(404, "not_found");
	return docFilingDownload(bytes, row.file);
}

export async function readDocLocalFilingIds(tx: Tx, turns: string[]) {
	const installed = (
		await sql<{
			ready: boolean;
		}>`select to_regclass('next.doc_local_filing') is not null as ready`.execute(
			tx,
		)
	).rows[0]?.ready;
	if (!installed) return new Map<string, string>();
	const { rows } = await sql<{
		turn_id: string;
		id: string;
	}>`select distinct on (turn_id) turn_id, id
		from doc_local_filing where turn_id = any(${turns}::uuid[]) and owner_user_id = ${ACTING_USER}
		order by turn_id, (deal_receipt is not null) desc, expires_at desc, id`.execute(
		tx,
	);
	return new Map(rows.map(({ turn_id, id }) => [turn_id, id]));
}
