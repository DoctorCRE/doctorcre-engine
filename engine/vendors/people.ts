import { sql } from "kysely";

export const nextVendorContacts = sql`(select p.id, p.name, p.city, (select jsonb_build_object('id', co.id, 'name', co.name)
		from party_company pc join party co on co.id = pc.company_id
		where pc.person_id = p.id and pc.ended_on is null
		order by pc.started_on desc nulls last, pc.created_at desc, pc.id desc limit 1) as company
	where p.kind = 'person'
	union all
	select distinct cp.id, cp.name, cp.city, jsonb_build_object('id', p.id, 'name', p.name)
	from party_company pc join party cp on cp.id = pc.person_id
	where p.kind = 'company' and pc.company_id = p.id and pc.ended_on is null)`;
