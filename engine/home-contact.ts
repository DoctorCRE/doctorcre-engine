import { type RawBuilder, sql } from "kysely";
import type { HomeContact } from "../shared/home.ts";

export function homeContact(
	party: RawBuilder<unknown>,
	today: RawBuilder<unknown>,
) {
	return sql<HomeContact | null>`case when ${party} is not null then (
		select jsonb_build_object(
			'name', btrim(person.name), 'kind', person.kind, 'email', email.address,
			'company', nullif(btrim(firm.name), ''),
			'title', nullif(btrim(firm.title), ''),
			'vertical', coalesce(
				(select v.vertical from vendor_vertical v where v.party_id in (person.id, firm.id)
					order by (v.party_id = person.id) desc, v.vertical limit 1),
				(select min(s.label) from party_specialty ps join specialty s on s.slug = ps.specialty
					where ps.person_id = person.id)),
			'location', nullif(concat_ws(', ', coalesce(person.city, firm.city), county.state), '')
		)
		from party person
		left join party_email email on email.party_id = person.id and email.is_primary
		left join lateral (
			select company.id, company.name, company.city, company.county_fips, pc.title
			from party_company pc join party company on company.id = pc.company_id
			where pc.person_id = person.id and (pc.started_on is null or pc.started_on <= ${today})
				and (pc.ended_on is null or pc.ended_on > ${today})
			order by pc.started_on desc nulls last, pc.created_at desc, pc.id limit 1
		) firm on true
		left join census_county county on county.county_fips =
			case when person.city is null then firm.county_fips else person.county_fips end
		where person.id = ${party} and btrim(person.name) <> ''
			and not exists (select from active_do_not_contact d where d.party_id = person.id)
	) end`;
}
