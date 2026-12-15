import { type RawBuilder, sql } from "kysely";
import { sharedActivity } from "../prospect-eligibility.ts";

export type WarmEvidence = {
	coverage: string | null;
	specialty: string | null;
	disposition: "parked" | "avoid" | null;
	contact_on: string | null;
};

export const activeDates = sql`(started_on is null or started_on <= current_date)
	and (ended_on is null or ended_on > current_date)`;

export const lastContactOn = (
	party: RawBuilder<unknown>,
	scope: "all" | "shared" = "all",
) =>
	sql`(select max(a.happened_at)::date from activity_about aa join activity a on a.id = aa.activity_id
		where aa.party_id = ${party} and a.kind in ('email', 'call', 'meeting') and a.happened_at <= now()
			${scope === "shared" ? sql`and ${sharedActivity(sql.ref("a.id"), sql.ref("a.kind"))}` : sql``})`;

export function warmEvidence(
	party: RawBuilder<unknown>,
	disposition: RawBuilder<unknown>,
	scope: "all" | "shared" = "all",
) {
	return sql<WarmEvidence>`jsonb_build_object(
		'coverage', (select t.name from party_territory pt join territory t on t.id = pt.territory_id
			where pt.party_id = ${party} and ${activeDates} order by t.name limit 1),
		'specialty', coalesce(
			(select vertical from vendor_vertical where party_id = ${party} order by vertical limit 1),
			(select s.label from party_specialty ps join specialty s on s.slug = ps.specialty
				where ps.person_id = ${party} order by s.label limit 1),
			(select r.label from party_role pr join role r on r.slug = pr.role
				where pr.party_id = ${party} and r.category_of = 'vendor' order by r.label limit 1)),
		'disposition', ${disposition},
		'contact_on', ${lastContactOn(party, scope)})`;
}

export type RankablePath = {
	id: string;
	evidence: WarmEvidence | undefined;
	offered: boolean;
	contactOn: string | null;
	workedOn: string | null;
};

export function compareWarmPaths(a: RankablePath, b: RankablePath) {
	return (
		Number(b.offered) - Number(a.offered) ||
		Number(Boolean(b.evidence?.coverage)) -
			Number(Boolean(a.evidence?.coverage)) ||
		Number(Boolean(b.evidence?.specialty)) -
			Number(Boolean(a.evidence?.specialty)) ||
		Number(a.evidence?.disposition === "parked") -
			Number(b.evidence?.disposition === "parked") ||
		(b.contactOn ?? "").localeCompare(a.contactOn ?? "") ||
		(b.workedOn ?? "").localeCompare(a.workedOn ?? "") ||
		a.id.localeCompare(b.id)
	);
}

export function warmReason(connection: string, path: RankablePath) {
	const { evidence, contactOn, workedOn } = path;
	return [
		connection,
		evidence?.coverage && `Serves ${evidence.coverage}.`,
		evidence?.specialty && `Specializes in ${evidence.specialty}.`,
		evidence?.disposition === "parked" && "Parked by a partner.",
		contactOn && `Last contact ${contactOn}.`,
		workedOn && `Shared work recorded ${workedOn}.`,
	]
		.filter(Boolean)
		.join(" ");
}
