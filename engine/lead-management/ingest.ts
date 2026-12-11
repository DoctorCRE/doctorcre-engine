import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	emailCheckStatusSchema,
	LEAD_RADAR_BATCH_LIMIT,
	type LeadRadarIngest,
} from "../../shared/lead-management.ts";
import type { DB } from "../next-database.d.ts";
import {
	candidateFields,
	classifyCandidate,
	contactPhone,
} from "./classify.ts";

export class LeadManagementError extends Error {
	readonly status: 400 | 404 | 409 | 422;
	readonly code: string;

	constructor(status: LeadManagementError["status"], code: string) {
		super(code);
		this.status = status;
		this.code = code;
	}
}

export const LEAD_RADAR_TERRITORY = {
	zip_prefixes: ["323", "324", "325", "363", "364", "365", "366"],
	counties: {
		FL: [
			"Escambia",
			"Santa Rosa",
			"Okaloosa",
			"Walton",
			"Bay",
			"Holmes",
			"Washington",
			"Jackson",
			"Calhoun",
			"Gulf",
			"Franklin",
			"Liberty",
			"Gadsden",
			"Leon",
			"Wakulla",
			"Jefferson",
		],
		AL: [
			"Mobile",
			"Baldwin",
			"Escambia",
			"Covington",
			"Geneva",
			"Houston",
			"Dale",
			"Henry",
			"Coffee",
			"Conecuh",
			"Monroe",
			"Washington",
		],
	},
};

export function radarSources(tx: Transaction<DB>, enabledOnly: boolean) {
	return sql<{
		id: string;
		name: string;
		adapter: string;
		enabled: boolean;
		cadence: string;
		last_run_id: string | null;
		last_status: string | null;
		last_ok_at: string | null;
		items_last_run: number;
	}>`
		select id, name, adapter, enabled, cadence, last_run_id, last_status,
			last_ok_at, items_last_run from lead_radar_source
		where ${enabledOnly ? sql`enabled` : sql`true`} order by id
	`
		.execute(tx)
		.then(({ rows }) => rows);
}

const runColumns = sql`id as run_id, request_sha256, items_new, items_updated, signals_added`;
type Run = {
	run_id: string;
	request_sha256: string;
	items_new: number;
	items_updated: number;
	signals_added: number;
};

function captureRows(batch: LeadRadarIngest) {
	const normalized = new Map<string, LeadRadarIngest["items"][number]>();
	for (const input of batch.items) {
		const source_key = input.source_key.trim();
		const prior = normalized.get(source_key);
		normalized.set(source_key, {
			...input,
			source_key,
			signals: [...(prior?.signals ?? []), ...input.signals],
		});
	}
	return [...normalized.values()].map(({ signals, ...row }) => {
		const { email, phone } = classifyCandidate(
			row,
			new Date(batch.finished_at),
		);
		const npi = candidateFields(row.source_row)("npi");
		return { ...row, signals, email, phone: contactPhone(phone), npi };
	});
}

const inputRows = (rows: ReturnType<typeof captureRows>) => sql`
	jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
	as i(source_key text, source_row jsonb, name text, qualification text,
		estimated_lease_on date, lease_estimate_source text, email text, phone text, npi text, signals jsonb)`;

export async function ingestLeadRadar(
	tx: Transaction<DB>,
	batch: LeadRadarIngest,
	requestHash: string,
) {
	if (Date.parse(batch.finished_at) < Date.parse(batch.started_at))
		throw new LeadManagementError(400, "invalid_batch");
	await sql`select pg_advisory_xact_lock(hashtextextended(${`lead radar ${batch.run_key}`}, 0))`.execute(
		tx,
	);
	const prior = (
		await sql<Run>`
		select ${runColumns} from lead_radar_run where run_key = ${batch.run_key}
	`.execute(tx)
	).rows[0];
	if (prior) {
		const { request_sha256, ...receipt } = prior;
		if (request_sha256 !== requestHash)
			throw new LeadManagementError(409, "run_conflict");
		return { ...receipt, replayed: true };
	}

	const source =
		await sql`select id from lead_radar_source where id = ${batch.source_id} and enabled`.execute(
			tx,
		);
	if (!source.rows.length) throw new LeadManagementError(422, "unknown_source");
	await sql`select pg_advisory_xact_lock(hashtextextended(${`lead radar source ${batch.source_id}`}, 0))`.execute(
		tx,
	);
	const rows = captureRows(batch);
	const counts = (
		await sql<Pick<Run, "items_new" | "items_updated">>`
		with facts as (
			select i.*, match.match_reason as reason from ${inputRows(rows)}
			cross join lateral (
				with matched as (
					select party_id from party_email where address = i.email
					union select party_id from party_phone where number = i.phone
					union select id from party where npi = case when pg_input_is_valid(i.npi, 'npi') then i.npi::npi end
				)
				select case
					when exists (select from matched join active_do_not_contact d on d.party_id = matched.party_id) then 'do_not_contact'
					when exists (select from matched) then 'existing_party'
				end as match_reason
			) match
		), inserted as (
			insert into candidate (source, source_key, source_row, name, qualification,
				estimated_lease_on, lease_estimate_source, status, reason)
			select ${batch.source_id}, source_key, source_row, name, qualification,
				estimated_lease_on, lease_estimate_source, case when reason is null then 'unreviewed' else 'suppressed' end, reason
			from facts order by source_key
			on conflict (source, source_key) do nothing
			returning source_key
		), updated as (
			update candidate c set source_row = f.source_row, name = f.name, qualification = f.qualification,
				estimated_lease_on = f.estimated_lease_on, lease_estimate_source = f.lease_estimate_source,
				status = case when f.reason is null then 'unreviewed' else 'suppressed' end, reason = f.reason
			from facts f where c.source = ${batch.source_id} and c.source_key = f.source_key and c.status = 'unreviewed'
			and not exists (select from inserted i where i.source_key = f.source_key)
			returning c.id
		)
		select (select count(*)::int from inserted) as items_new,
			(select count(*)::int from updated) as items_updated
	`.execute(tx)
	).rows[0];
	const signals = await sql`
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url, payload)
		select c.id, c.source, s.signal_kind, s.signal_date, s.summary, s.source_url, s.payload
		from ${inputRows(rows)} join candidate c on c.source = ${batch.source_id} and c.source_key = i.source_key
		cross join lateral jsonb_to_recordset(i.signals)
			as s(signal_kind text, signal_date date, summary text, source_url text, payload jsonb)
		on conflict do nothing
	`.execute(tx);
	const receipt = (
		await sql<Run>`
		insert into lead_radar_run (run_key, source_id, request_sha256, started_at, finished_at,
			items_new, items_updated, signals_added)
		values (${batch.run_key}, ${batch.source_id}, ${requestHash}, ${batch.started_at}, ${batch.finished_at},
			${counts?.items_new ?? 0}, ${counts?.items_updated ?? 0}, ${Number(signals.numAffectedRows ?? 0)})
		on conflict (run_key) do nothing
		returning ${runColumns}
	`.execute(tx)
	).rows[0];
	if (!receipt) throw new Error("Lead radar run insert returned no row");
	const { request_sha256: _hash, ...result } = receipt;
	await sql`update lead_radar_source set last_run_id = ${receipt.run_id}, last_status = 'ok',
		last_ok_at = ${batch.finished_at}, items_last_run = ${rows.length}
		where id = ${batch.source_id} and (last_ok_at is null or last_ok_at <= ${batch.finished_at})`.execute(
		tx,
	);
	return { ...result, replayed: false };
}

const emailCheck = z.strictObject({
	email: z.string().trim().toLowerCase().pipe(z.email()),
	status: emailCheckStatusSchema,
	provider: z.string().trim().min(1),
	checked_at: z.iso.datetime(),
	mx_host: z.string().nullable().optional(),
	reason: z.string().nullable().optional(),
});
export const emailChecksSchema = z.strictObject({
	checks: z.array(emailCheck).max(LEAD_RADAR_BATCH_LIMIT),
});

export async function saveEmailChecks(
	tx: Transaction<DB>,
	{ checks }: z.infer<typeof emailChecksSchema>,
) {
	const result = await sql`
		insert into candidate_email_check (email, status, provider, checked_at, mx_host, reason)
		select distinct on (email) email, status, provider, checked_at, mx_host, reason
		from jsonb_to_recordset(${JSON.stringify(checks)}::jsonb)
			as c(email text, status text, provider text, checked_at timestamptz, mx_host text, reason text)
		order by email, checked_at desc, status, provider, mx_host, reason
		on conflict (email) do update set status = excluded.status, provider = excluded.provider,
			checked_at = excluded.checked_at, mx_host = excluded.mx_host, reason = excluded.reason
		where candidate_email_check.checked_at <= excluded.checked_at
	`.execute(tx);
	return { updated: Number(result.numAffectedRows ?? 0) };
}
