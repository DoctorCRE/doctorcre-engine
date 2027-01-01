import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { type RawBuilder, sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	docLinkProtocolVersion,
	docLinkUpdateRequiredReason,
	reportedDocLinkReason,
} from "../shared/doc.ts";
import type { Json } from "./database.d.ts";
import { type DocFolderReport, docFolderReport } from "./doc-file-binding.ts";
import {
	type DocCatalog,
	type DocLiveReady,
	type DocProvider,
	defaultDocChoices,
	docReadiness,
	readDocCatalog,
	readSavedDocChoices,
} from "./doc-models.ts";
import { liveMacPresent, liveMacReadiness, revokeLiveMac } from "./live/mac.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { asText } from "./reader.ts";

export const docLinkReadiness = docReadiness.options;
export type DocLinkReadiness = (typeof docLinkReadiness)[number];
const readinessValue = z.enum(docLinkReadiness);
export const docWorkReadiness = z.strictObject({
	chat: readinessValue.nullable(),
	mail: readinessValue.nullable(),
});
export type DocWorkReadiness = z.infer<typeof docWorkReadiness>;
export type DocWorkKind = keyof DocWorkReadiness;

type DocLinkStatus =
	| DocLinkReadiness
	| "not_set_up"
	| "mac_off"
	| "unavailable";

export const docLinkBackends = ["claude", "codex"] as const;
export type DocLinkBackend = (typeof docLinkBackends)[number];
export type DocReadinessCode =
	| "doc_not_set_up"
	| "doc_mac_off"
	| "doc_signed_out"
	| "doc_unavailable"
	| "doc_plan_limit"
	| "doc_ready";
type DocLinkState = {
	issued_at: string | null;
	protocol_version: number | null;
	recent_claim: boolean;
	status: DocLinkStatus;
	backend: DocLinkBackend | null;
	provider: DocProvider | null;
	resets_at: string | null;
	readiness_code: DocReadinessCode;
	reason: string | null;
};

const recentClaim = sql<boolean>`last_seen_at >= statement_timestamp() - interval '30 seconds'`;
export const docLinkRecentlySeen = sql<boolean>`(${recentClaim}) is true`;

export async function docLinkOnline(
	binding: LiveChannelBinding | undefined,
	credentialHash: string,
	recentlySeen: boolean,
) {
	return (
		recentlySeen ||
		(binding ? await liveMacPresent(binding, credentialHash) : false)
	);
}
type LiveMacGrace = { credentialHash: string } & (
	| { ready: boolean }
	| { readyFor: DocLiveReady }
);

export function docLinkState(
	owner: string | RawBuilder<string>,
	kind: DocWorkKind = "chat",
	grace?: LiveMacGrace,
) {
	const updateRequired = sql`${kind}::text = 'chat' and doc_link.readiness is null
		and readiness_by_kind ->> 'chat' = 'signed_out'`;
	const present =
		grace && "ready" in grace
			? sql<boolean>`case when doc_link.credential_hash = ${grace.credentialHash}
			then ${grace.ready}::boolean or ${kind}::text = 'mail' or exists (
				select from doc_link_provider report
				where report.owner_user_id = doc_link.owner_user_id and report.readiness = 'ready'
					and report.provider <> coalesce(backend, 'claude')
					and report.provider in (coalesce(choice.first_provider, 'claude'), choice.second_provider)
			) else (${recentClaim}) is true end`
			: sql<boolean>`(${recentClaim}) is true`;
	const reportedWork =
		grace && "readyFor" in grace
			? sql`when doc_link.credential_hash = ${grace.credentialHash}
				and (${updateRequired}) is not true then
			case when (${kind}::text = 'mail' and 'mail' = any(${grace.readyFor}::text[]))
				or (${kind}::text = 'chat' and (
					coalesce(choice.first_provider, 'claude') = any(${grace.readyFor}::text[])
					or choice.second_provider = any(${grace.readyFor}::text[])
				)) then 'ready' else 'mac_off' end`
			: sql``;
	return sql<DocLinkState>`(select link.*, case status
		when 'not_set_up' then 'doc_not_set_up'
		when 'mac_off' then 'doc_mac_off'
		when 'signed_out' then 'doc_signed_out'
		when 'unavailable' then 'doc_unavailable'
		when 'plan_limited' then 'doc_plan_limit'
		when 'ready' then 'doc_ready'
	end as readiness_code from (
	select ${asText(sql.ref("issued_at"))} as issued_at, backend, protocol_version,
		(${recentClaim}) is true as recent_claim,
		coalesce(selected.provider, backend) as provider,
		to_jsonb(selected.resets_at) #>> '{}' as resets_at,
		case when ${recentClaim} then
			case when ${updateRequired} then ${docLinkUpdateRequiredReason}
				when selected.readiness = 'unavailable' then selected.unavailable_reason end
		end as reason,
		case
			when doc_link.owner_user_id is null then 'not_set_up'
			${reportedWork}
			when not (${present}) then 'mac_off'
			when ${updateRequired} then 'unavailable'
			when selected.provider is not null then selected.readiness
			when readiness_by_kind is not null then coalesce(readiness_by_kind ->> ${kind}::text, 'mac_off')
			else coalesce(doc_link.readiness, 'ready')
		end as status
		from (select ${owner}::uuid as id) partner
		left join doc_link on doc_link.owner_user_id = partner.id
		left join doc_model_choice choice on choice.owner_user_id = partner.id and ${kind}::text = 'chat'
		left join lateral (
			select picks.provider,
				case when report.provider is null then 'signed_out'
					else coalesce(report.readiness, 'unavailable') end as readiness,
				report.resets_at, report.unavailable_reason
			from (values (coalesce(choice.first_provider, 'claude'), 1), (choice.second_provider, 2)) picks(provider, position)
			left join doc_link_provider report on report.owner_user_id = partner.id and report.provider = picks.provider
			where ${kind}::text = 'chat' and picks.provider is not null and (${updateRequired}) is not true
				and exists (select from doc_link_provider where owner_user_id = partner.id)
			order by case report.readiness when 'ready' then 0 when 'plan_limited' then 1 else 2 end,
				report.resets_at nulls last, picks.position
			limit 1
		) selected on true) link)`;
}

export async function readLiveMacGrace(
	tx: Transaction<DB>,
	owner: string,
	binding: LiveChannelBinding,
): Promise<LiveMacGrace | undefined> {
	const link = await tx
		.selectFrom("doc_link")
		.select("credential_hash")
		.where("owner_user_id", "=", owner)
		.executeTakeFirst();
	if (!link) return;
	const report = await liveMacReadiness(binding, link.credential_hash).catch(
		() => undefined,
	);
	if (report?.ready)
		return { credentialHash: link.credential_hash, readyFor: report.ready };
	if (report?.readiness)
		return {
			credentialHash: link.credential_hash,
			ready: report.readiness === "ready",
		};
}

const presenceDue = sql<boolean>`last_seen_at is null or last_seen_at <= clock_timestamp() - interval '15 seconds'`;

function credentialHash(credential: string) {
	return createHash("sha256").update(credential).digest("hex");
}

function stampOwner(tx: Transaction<DB>, owner: string) {
	return sql`select set_config('engine.user_id', ${owner}, true)`.execute(tx);
}

export function docLinkOwnerTransaction<T>(
	connection: string,
	owner: string,
	run: (tx: Transaction<DB>) => Promise<T>,
) {
	return nextTransaction(connection, "save", async (tx) => {
		await stampOwner(tx, owner);
		return run(tx);
	});
}

export function readDocPartners(connection: string) {
	return nextTransaction(connection, "job", async (tx) => {
		const { rows } = await sql<{
			partners: { id: string; slug: string }[] | null;
		}>`
			select jsonb_agg(jsonb_build_object('id', id, 'slug', slug) order by slug) as partners
			from app_user where is_account_partner`.execute(tx);
		return rows[0]?.partners ?? [];
	});
}

async function closeCurrentDocLink(
	tx: Transaction<DB>,
	owner: string,
	binding: LiveChannelBinding | undefined,
) {
	// The row lock orders upgrades. The owner lock also orders the first issuance, when no row exists.
	await sql`select pg_advisory_xact_lock(hashtextextended('doc link ' || ${owner}::uuid::text, 0))`.execute(
		tx,
	);
	if (!binding) return;
	const link = await tx
		.selectFrom("doc_link")
		.select("credential_hash")
		.where("owner_user_id", "=", owner)
		.forUpdate()
		.executeTakeFirst();
	if (link) await revokeLiveMac(binding, link.credential_hash);
}

export async function issueDocLink(
	tx: Transaction<DB>,
	owner: string,
	binding?: LiveChannelBinding,
) {
	await closeCurrentDocLink(tx, owner, binding);
	const credential = randomBytes(32).toString("base64url");
	const hash = credentialHash(credential);
	await tx
		.insertInto("doc_link")
		.values({ owner_user_id: owner, credential_hash: hash })
		.onConflict((conflict) =>
			conflict.column("owner_user_id").doUpdateSet({
				id: sql`gen_random_uuid()`,
				credential_hash: hash,
				issued_at: sql`now()`,
				last_seen_at: null,
				readiness: null,
				readiness_by_kind: null,
				backend: null,
				protocol_version: null,
				local_folder: null,
			}),
		)
		.execute();
	await tx
		.deleteFrom("doc_link_provider")
		.where("owner_user_id", "=", owner)
		.execute();
	return { credential };
}

// A saved ready needs the open socket's support. A saved sign-in or plan problem stays visible.
function withoutStaleReady<T extends DocCatalog[number]>(
	report: T,
	ready: DocLiveReady = [],
): T {
	const last = (value: DocLinkReadiness | null, work: DocLiveReady[number]) =>
		value === "ready" && !ready.includes(work) ? null : value;
	return {
		...report,
		readiness: last(report.readiness, report.provider),
		mail_readiness: last(report.mail_readiness, "mail"),
	};
}

const liveReadinessCodes = {
	ready: "doc_ready",
	signed_out: "doc_signed_out",
	plan_limited: "doc_plan_limit",
} satisfies Record<DocLinkReadiness, DocReadinessCode>;

export async function docLinkPresence(
	tx: Transaction<DB>,
	owner: string,
	settings?: { liveChannel: LiveChannelBinding | undefined },
) {
	const { reason, recent_claim, protocol_version, ...link } = await tx
		.selectFrom(docLinkState(owner).as("link"))
		.selectAll()
		.executeTakeFirstOrThrow();
	const binding = settings?.liveChannel;
	const current =
		binding && link.status === "mac_off" && !recent_claim
			? await tx
					.selectFrom("doc_link")
					.select("credential_hash")
					.where("owner_user_id", "=", owner)
					.executeTakeFirst()
			: undefined;
	const live =
		binding &&
		current &&
		(await liveMacReadiness(binding, current.credential_hash));
	const liveStatus = live?.ready?.some((work) => work !== "mail")
		? "ready"
		: (live?.readiness ?? "ready");
	const online =
		link.status === "mac_off" && settings && (recent_claim || live)
			? liveStatus
			: undefined;
	const status = online ?? link.status;
	const connected = status !== "not_set_up" && status !== "mac_off";
	const catalog = await readDocCatalog(tx, owner);
	const providers =
		connected && !live
			? catalog
			: catalog.map((report) => withoutStaleReady(report, live?.ready));
	const publicReason = settings ? reportedDocLinkReason(reason) : reason;
	const folderLink =
		settings &&
		(await tx
			.selectFrom("doc_link")
			.select(["id", "local_folder"])
			.where("owner_user_id", "=", owner)
			.executeTakeFirst());
	const folder = docFolderReport.safeParse(folderLink?.local_folder).data;
	return {
		...link,
		status,
		readiness_code: online ? liveReadinessCodes[online] : link.readiness_code,
		...(publicReason && { reason: publicReason }),
		connected,
		...(settings &&
			link.issued_at && {
				protocol: {
					installed: protocol_version,
					expected: docLinkProtocolVersion,
				},
			}),
		...(folderLink &&
			folder && {
				local_folder: {
					link_id: folderLink.id,
					canonical_root: folder.canonical_root,
					status: folder.status,
				},
			}),
		providers:
			reason === docLinkUpdateRequiredReason
				? providers.map((provider) => ({
						...provider,
						readiness: null,
						resets_at: null,
					}))
				: providers,
		choice: (await readSavedDocChoices(tx, owner)) ?? defaultDocChoices,
	};
}

export async function revokeDocLink(
	tx: Transaction<DB>,
	owner: string,
	binding?: LiveChannelBinding,
) {
	await closeCurrentDocLink(tx, owner, binding);
	await tx.deleteFrom("doc_link").where("owner_user_id", "=", owner).execute();
}

export function withDocLink<T>(
	connection: string,
	credential: string,
	run: (tx: Transaction<DB>, owner: string, linkId: string) => Promise<T>,
) {
	const hash = credentialHash(credential);
	return nextTransaction(connection, "save", async (tx) => {
		// The credential policy reads the hash and an unset owner. The CTE row sets the hash
		// before the correlated lookup runs, and the lookup runs before its result stamps the owner.
		const {
			rows: [link],
		} = await sql<{ owner: string }>`
			with link_hash as materialized (
				select set_config('engine.doc_link_hash', ${hash}, true) as value
			)
			select set_config('engine.user_id', (
				select owner_user_id::text from doc_link where credential_hash = link_hash.value
			), true) as owner
			from link_hash`.execute(tx);
		const owner = link?.owner;
		if (!owner) return null;

		// Re-read under the row lock in case the credential changed after lookup.
		const current = await tx
			.selectFrom("doc_link")
			.select("credential_hash")
			.where("owner_user_id", "=", owner)
			.forUpdate()
			.executeTakeFirst();
		if (
			!current ||
			!timingSafeEqual(
				Buffer.from(current.credential_hash, "hex"),
				Buffer.from(hash, "hex"),
			)
		)
			return null;

		return run(tx, owner, hash);
	});
}

export async function recordDocPoll(
	tx: Transaction<DB>,
	owner: string,
	readiness?: Partial<DocWorkReadiness>,
	backend?: DocLinkBackend,
	updateRequired = false,
	protocolVersion?: number,
	folder?: DocFolderReport | null,
) {
	// A backend-only Codex poll reports a failed startup. Headerless legacy polls still refresh presence.
	const unavailable = backend === "codex" && readiness === undefined;
	const nextReadiness = unavailable
		? null
		: readiness
			? sql<Json>`coalesce(readiness_by_kind, jsonb_build_object(
				'chat', coalesce(readiness, 'ready'), 'mail', coalesce(readiness, 'ready')
			)) || ${JSON.stringify(readiness)}::jsonb`
			: sql<Json | null>`readiness_by_kind`;
	// A null legacy scalar with a signed-out chat record marks a Mac that needs an update.
	const chatReadiness =
		unavailable || updateRequired
			? null
			: readiness?.chat === undefined
				? sql<DocLinkReadiness | null>`readiness`
				: readiness.chat;
	const presenceChanged = unavailable
		? sql<boolean>`last_seen_at is not null`
		: presenceDue;
	const nextBackend = sql<DocLinkBackend | null>`coalesce(${backend ?? null}, backend)`;
	const nextProtocol = sql<
		number | null
	>`coalesce(${protocolVersion ?? null}, protocol_version)`;
	const nextFolder = folder ? JSON.stringify(folder) : null;
	await tx
		.updateTable("doc_link")
		.set({
			last_seen_at: unavailable
				? null
				: sql`case when ${presenceDue} then clock_timestamp() else last_seen_at end`,
			readiness: chatReadiness,
			readiness_by_kind: nextReadiness,
			backend: nextBackend,
			protocol_version: nextProtocol,
			...(folder !== undefined && { local_folder: sql`${nextFolder}::jsonb` }),
		})
		.where("owner_user_id", "=", owner)
		.where(
			sql<boolean>`(${presenceChanged} or readiness_by_kind is distinct from ${nextReadiness}
				or readiness is distinct from ${chatReadiness}
				or backend is distinct from ${nextBackend}
				or protocol_version is distinct from ${nextProtocol}
				or (${folder !== undefined} and local_folder is distinct from ${nextFolder}::jsonb))`,
		)
		.execute();
}
