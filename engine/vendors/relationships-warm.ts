import { sql } from "kysely";
import type { Partner } from "../../shared/directory.ts";
import type { RelationshipParty } from "../../shared/relationships.ts";
import type { VendorWarmPaths, WarmDraft } from "../../shared/warm-paths.ts";

import {
	activeDates,
	compareWarmPaths,
	lastContactOn,
	type RankablePath,
	type WarmEvidence,
	warmEvidence,
	warmReason,
} from "../relationships/next-network-paths.ts";

export const EMPTY_WARM_PATHS: VendorWarmPaths = {
	status: "directory_only",
	routes: [],
	drafts: [],
	credits: [],
};

type Connector = RelationshipParty & {
	offered: boolean;
	worked_on: string | null;
	contact_on: string | null;
};
export type WarmVendorEvidence = {
	name: string;
	actor: Partner;
	eligible: boolean;
	profile: WarmEvidence;
	connectors: Connector[];
	status: "in_network" | "introduced" | "selected" | "worked";
	introduced: boolean;
	credits: VendorWarmPaths["credits"];
};

export function warmVendorEvidence(vendor: string, actor: string) {
	return sql<WarmVendorEvidence>`(
		with current_vendor as (
			select p.name, pr.disposition, p.id,
				not exists (select from blocked where party_id = p.id) as eligible
			from party p join party_role pr on pr.party_id = p.id and pr.role = 'vendor'
			where p.id = ${vendor}
		), connectors as (
			select l.party_id, l.kind = 'can_introduce' as offered
			from party_link l where l.other_party_id = ${vendor} and ${activeDates}
			union all
			select l.other_party_id, false
			from party_link l where l.kind = 'knows' and l.party_id = ${vendor} and ${activeDates}
		), shared_work as (
			select peer.party_id, max(state.closed_on) as worked_on
			from deal_party peer join deal d on d.id = peer.deal_id and d.owner_user_id = ${actor}
			join deal_state state on state.deal_id = d.id and state.outcome = 'won'
			where peer.role <> 'client' and peer.party_id in (select party_id from connectors)
			group by peer.party_id
		), eligible_connectors as (
			select p.id as party_id, p.name, peer.offered, w.worked_on,
				${lastContactOn(sql.ref("p.id"))} as contact_on
			from (select party_id, bool_or(offered) as offered from connectors group by party_id) peer
			join party p on p.id = peer.party_id and btrim(p.name) <> '' and p.id <> ${actor}
			left join shared_work w on w.party_id = p.id
			where not exists (select from blocked where party_id = p.id)
		), first_maker as (
			select distinct on (i.deal_id)
				case when i.made_by = 'vendor' then i.vendor_id
					when i.made_by = 'team' then i.introduced_by_user_id else i.introduced_party_id end as maker_id,
				case when i.made_by = 'vendor' then v.name
					when i.made_by = 'client' then p.name
					when u.is_account_partner and u.slug = 'joe' then 'Joe'
					when u.is_account_partner and u.slug = 'dell' then 'Dell' end as maker
			from introduction i join vendor_deal d on d.id = i.deal_id
			join current_vendor v on v.id = i.vendor_id
			join party p on p.id = i.introduced_party_id
			left join app_user u on u.id = i.introduced_by_user_id
			where i.confirmed and d.outcome in ('won', 'lost') and (i.made_by = 'vendor' or d.selected)
			order by i.deal_id, i.introduced_on nulls last, i.created_at, i.id
		), progress as (
			select case when exists (select from vendor_deal where selected and outcome = 'won') then 'worked'
				when exists (select from vendor_deal where selected) then 'selected'
				when exists (select from intro) then 'introduced'
				else 'in_network' end as status
		)
		select jsonb_build_object('name', v.name, 'eligible', v.eligible,
			'actor', (select slug from app_user where id = ${actor}),
			'profile', ${warmEvidence(sql.ref("v.id"), sql.ref("v.disposition"))},
			'status', progress.status, 'introduced', exists (select from intro),
			'connectors', case when v.eligible and progress.status = 'in_network' then
				coalesce((select jsonb_agg(to_jsonb(c)) from eligible_connectors c), '[]') else '[]'::jsonb end,
			'credits', coalesce((select jsonb_agg(to_jsonb(c) - 'maker_id' order by c.maker, c.maker_id)
				from (select maker_id, maker, count(*) as outcomes from first_maker
					where maker is not null group by maker_id, maker) c), '[]'))
		from current_vendor v cross join progress
	)`;
}

const signOff: Record<Partner, string> = { joe: "Joe", dell: "Dell" };

export function vendorWarmPaths(read: WarmVendorEvidence): VendorWarmPaths {
	const { status, credits } = read;
	if (!read.eligible) return { status, credits, routes: [], drafts: [] };
	const name = signOff[read.actor];
	const signed = (kind: WarmDraft["kind"], body: string): WarmDraft => ({
		kind,
		text: `${body}\n\nThanks,\n${name}`,
	});
	if (status !== "in_network") {
		return {
			status,
			credits,
			routes: [],
			drafts: [
				...(read.introduced
					? [
							signed(
								"thank_you",
								"Hi, thanks for making the introduction. I appreciate you connecting us.",
							),
						]
					: []),
				signed(
					"follow_up",
					`Hi, I wanted to follow up with ${read.name}. Would you have time for a quick call?`,
				),
			],
		};
	}
	const routes = read.connectors
		.map((connector) => {
			const path: RankablePath = {
				id: connector.party_id,
				evidence: read.profile,
				offered: connector.offered,
				contactOn: connector.contact_on ?? read.profile.contact_on,
				workedOn: connector.worked_on,
			};
			const connection = connector.offered
				? `${connector.name} offered an introduction.`
				: `${connector.name} knows ${read.name}.`;
			return {
				path,
				route: {
					id: path.id,
					via: [{ party_id: connector.party_id, name: connector.name }],
					reason: warmReason(connection, path),
					drafts: [
						signed(
							"permission",
							`Hi ${connector.name}, would you be comfortable introducing me to ${read.name}?`,
						),
						signed(
							"intro",
							`Hi, I'm ${name}. I'm reaching out through ${connector.name} to get to know the team at ${read.name}. Would you be open to a short call?`,
						),
					],
				},
			};
		})
		.sort((a, b) => compareWarmPaths(a.path, b.path))
		.map(({ route }) => route);
	return {
		status: routes.length ? "proposed" : status,
		routes,
		credits,
		drafts: routes.length
			? []
			: [
					signed(
						"cold",
						`Hi, I'm ${name}. I'd like to learn more about ${read.name}. Would you be open to a short call?`,
					),
				],
	};
}
