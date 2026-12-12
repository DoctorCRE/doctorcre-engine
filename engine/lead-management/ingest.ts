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
		where ${enabledOnly ? sql`enabled` : sql`true`} order by id limit 100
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
			...(input.match_only && prior && !prior.match_only ? prior : input),
			source_key,
			signals: [...(prior?.signals ?? []), ...input.signals],
		});
	}
	return [...normalized.values()].map(({ signals, ...row }) => {
		const { email, phone } = classifyCandidate(
			row,
			new Date(batch.finished_at),
		);
		const field = candidateFields(row.source_row);
		const npi = field("npi");
		const rawAddress = field(
			"street_address",
			"practice_address",
			"property_address",
			"address",
		);
		const address =
			rawAddress && rawAddress.toLowerCase() !== email
				? rawAddress.toLowerCase()
				: null;
		const normalizedPhone = contactPhone(phone);
		const phoneDigits = normalizedPhone?.replace(/\D/g, "") || null;
		return {
			...row,
			signals,
			email,
			phone: normalizedPhone,
			phone_digits: phoneDigits,
			address,
			npi,
		};
	});
}

const inputRows = (rows: ReturnType<typeof captureRows>) => sql`
	jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
	as i(source_key text, source_row jsonb, name text, qualification text,
		estimated_lease_on date, lease_estimate_source text, email text, phone text,
		phone_digits text, address text, npi text, match_only boolean, signals jsonb)`;

const existingAddress = sql`lower(btrim(coalesce(
	c.source_row->>'street_address',
	c.source_row->>'practice_address',
	c.source_row->>'property_address',
	c.source_row->>'address',
	''
)))`;

const existingPhoneDigits = sql`regexp_replace(coalesce(
	c.source_row->>'phone',
	c.source_row->>'contact_phone',
	c.source_row->>'tenant_phone',
	c.source_row#>>'{pool,phone}',
	''
), '\\D', '', 'g')`;

const candidateMatch = (sourceId: string) => sql`
	select target.id as existing_id, exact.id is not distinct from target.id as same_source
	from (values ((
		select c.id from candidate c
		where c.source = ${sourceId} and c.source_key = i.source_key limit 1
	))) exact(id)
	cross join lateral (values (coalesce(exact.id, (
		select c.id from candidate c
		where coalesce(c.source_row->>'npi', c.source_row#>>'{pool,npi}') = i.npi
		order by c.created_at asc, c.id asc limit 1
	), (
		select c.id from candidate c where c.source <> ${sourceId}
			and lower(btrim(c.name)) = lower(btrim(i.name))
			and (
				(i.address is not null and i.address <> '' and ${existingAddress} = i.address)
				or (i.estimated_lease_on is not null and c.estimated_lease_on = i.estimated_lease_on)
				or (i.phone_digits is not null and length(i.phone_digits) >= 10
					and right(${existingPhoneDigits}, 10) = right(i.phone_digits, 10))
			)
		order by c.created_at asc, c.id asc limit 1
	)))) target(id)
	where target.id is not null
	limit 1`;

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
	const rows = captureRows(batch);
	const prior = (
		await sql<Run>`
		select ${runColumns} from lead_radar_run where run_key = ${batch.run_key} limit 1
	`.execute(tx)
	).rows[0];
	if (prior) {
		const { request_sha256, ...receipt } = prior;
		if (request_sha256 !== requestHash)
			throw new LeadManagementError(409, "run_conflict");
		const {
			rows: [unmatched],
		} = await sql<{ items_unmatched: number }>`
			select count(*)::int as items_unmatched from ${inputRows(rows)}
			where i.match_only and not exists (${candidateMatch(batch.source_id)})
		`.execute(tx);
		return {
			...receipt,
			items_unmatched: unmatched?.items_unmatched ?? 0,
			replayed: true,
		};
	}

	const source =
		await sql`select id from lead_radar_source where id = ${batch.source_id} and enabled limit 1`.execute(
			tx,
		);
	if (!source.rows.length) throw new LeadManagementError(422, "unknown_source");
	await sql`select pg_advisory_xact_lock(hashtextextended(${`lead radar source ${batch.source_id}`}, 0))`.execute(
		tx,
	);
	const counts = (
		await sql<
			Omit<Run, "run_id" | "request_sha256"> & { items_unmatched: number }
		>`
		with facts as (
			select i.*, match.match_reason as reason, dup.existing_id, dup.same_source
			from ${inputRows(rows)}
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
			left join lateral (${candidateMatch(batch.source_id)}) dup on true
		), inserted as (
			insert into candidate (source, source_key, source_row, name, qualification,
				estimated_lease_on, lease_estimate_source, status, reason)
			select ${batch.source_id}, source_key, source_row, name, qualification,
				estimated_lease_on, lease_estimate_source, case when reason is null then 'unreviewed' else 'suppressed' end, reason
			from facts where existing_id is null and match_only is not true order by source_key
			on conflict (source, source_key) do nothing
			returning id, source_key
		), updated as (
			update candidate c set
				source_row = case when f.same_source then f.source_row else c.source_row || jsonb_strip_nulls(f.source_row) end,
				name = case when f.same_source then f.name else c.name end,
				qualification = case when f.same_source then f.qualification else c.qualification end,
				estimated_lease_on = coalesce(f.estimated_lease_on, c.estimated_lease_on),
				lease_estimate_source = coalesce(f.lease_estimate_source, c.lease_estimate_source),
				status = case when f.reason is null then 'unreviewed' else 'suppressed' end,
				reason = f.reason
			from facts f where c.id = f.existing_id and c.status = 'unreviewed' and f.match_only is not true
			returning c.id
		), signalled as (
			insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url, payload)
			select coalesce(f.existing_id, n.id), ${batch.source_id}, s.signal_kind, s.signal_date, s.summary, s.source_url, s.payload
			from facts f left join inserted n on n.source_key = f.source_key
			cross join lateral jsonb_to_recordset(f.signals)
				as s(signal_kind text, signal_date date, summary text, source_url text, payload jsonb)
			where coalesce(f.existing_id, n.id) is not null
			on conflict do nothing
			returning 1
		)
		select (select count(*)::int from inserted) as items_new,
			(select count(*)::int from updated) as items_updated,
			(select count(*)::int from signalled) as signals_added,
			(select count(*)::int from facts where match_only and existing_id is null) as items_unmatched
	`.execute(tx)
	).rows[0];
	const receipt = (
		await sql<Run>`
		insert into lead_radar_run (run_key, source_id, request_sha256, started_at, finished_at,
			items_new, items_updated, signals_added)
		values (${batch.run_key}, ${batch.source_id}, ${requestHash}, ${batch.started_at}, ${batch.finished_at},
			${counts?.items_new ?? 0}, ${counts?.items_updated ?? 0}, ${counts?.signals_added ?? 0})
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
	return {
		...result,
		items_unmatched: counts?.items_unmatched ?? 0,
		replayed: false,
	};
}

const emailCheck = z
	.strictObject({
		email: z
			.string()
			.trim()
			.toLowerCase()
			.min(1)
			.max(320)
			.refine((value) => !/[\s\0]/.test(value)),
		status: emailCheckStatusSchema,
		provider: z.string().trim().min(1),
		checked_at: z.iso.datetime({ offset: true }),
		mx_host: z.string().nullable().optional(),
		reason: z.string().nullable().optional(),
	})
	.refine(
		({ email, status }) =>
			status === "invalid" || z.email().safeParse(email).success,
	);
export const emailChecksSchema = z.strictObject({
	checks: z.array(emailCheck).max(LEAD_RADAR_BATCH_LIMIT),
});
