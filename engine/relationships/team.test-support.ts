import type { TestContext } from "node:test";
import type { Transaction } from "kysely";
import type { Service } from "../../shared/relationships-core.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { doorTest } from "../test-door.ts";

export const id = (n: number) =>
	`43500000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const [joe, dell, client, market, deal, otherDeal, noClientDeal, tran] =
	[id(1), id(2), id(3), id(4), id(6), id(7), id(8), id(9)] as const;
const territory = id(5);
export const [avery, blake, casey, drew, emery, finley] = [
	id(11),
	id(12),
	id(13),
	id(14),
	id(15),
	id(16),
] as const;
export const [f1, f2] = [id(21), id(22)] as const;
const f3 = id(23);
export const lender = { deal_id: deal, service: "lender" } satisfies {
	deal_id: string;
	service: Service;
};
export const exclusions = { people: [], firms: [] };
export const centralDay = "(now() at time zone 'America/Chicago')::date";

export async function teamScenario(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const seed = (statement: string) => door.db.query(statement);
	await seed(`
		set engine.job = 'old_system';
		insert into party (id,kind,name) values
			('${joe}','person','Example Joe'), ('${dell}','person','Example Dell'),
			('${client}','company','Example Practice'), ('${tran}','person','Example Tran'),
			('${avery}','person','Avery'), ('${blake}','person','Blake'), ('${casey}','person','Casey'),
			('${drew}','person','Drew'), ('${emery}','person','Emery'), ('${finley}','person','Finley'),
			('${f1}','company','First Firm'), ('${f2}','company','Second Firm'), ('${f3}','company','Third Firm');
		insert into app_user (id,slug,is_account_partner) values ('${joe}','joe',true), ('${dell}','dell',true);
		reset engine.job;
		set engine.user_id = '${joe}';
		insert into role (slug,label) values ('client','Client'), ('vendor','Vendor');
		insert into role (slug,label,category_of) values ('lender','Lender','vendor'), ('attorney','Attorney','vendor');
		insert into how_found (slug,label) values ('example','Example');
		update party set how_found='example';
		insert into party_role (party_id,role) values ('${client}','client'), ('${tran}','client');
		insert into party_role (party_id,role) select id,'vendor' from party
			where id in ('${avery}','${blake}','${casey}','${drew}','${emery}','${finley}','${tran}');
		insert into party_role (party_id,role) select id,'lender' from party
			where id in ('${avery}','${blake}','${casey}','${drew}','${emery}','${finley}','${tran}');
		insert into client (party_id) values ('${client}'), ('${tran}');
		insert into party_company (person_id,company_id,started_on,ended_on) values
			('${avery}','${f1}',null,null), ('${blake}','${f1}',null,null),
			('${blake}','${f2}',${centralDay}-365,${centralDay}), ('${casey}','${f2}',null,null),
			('${drew}','${f1}',${centralDay}+1,null), ('${emery}','${f1}',null,null),
			('${emery}','${f2}',null,null), ('${finley}','${f3}',null,null);
		insert into do_not_contact (party_id,reason) values ('${f3}','Example firm hold');
		insert into market (id,name) values ('${market}','Example Market');
		insert into territory (id,name) values ('${territory}','Example Territory');
		insert into territory_piece (territory_id,market_id) values ('${territory}','${market}');
		insert into party_territory (party_id,territory_id)
			select party_id,'${territory}' from party_role where role='lender';
		insert into party_territory_review (party_territory_id,has_office,source)
			select id,true,'Synthetic review' from party_territory;
		insert into deal_kind (slug,label) values ('purchase','Purchase'), ('lease','Lease'), ('other','Other');
		insert into phase (slug,label) select phase,phase from unnest(array['research','Research','legal','closed','pending','negotiation','due_diligence','site_selection','closing']) phase;
		select seed_knowledge_workflows();
		insert into todo (key,completion_mode) values ('introduce_lenders','evidence');
		insert into playbook_step (workflow_id,version,todo_key,phase,position,label,common)
			select id,1,'introduce_lenders','research',99,'Meet a local lender',true from workflow where deal_kind='purchase';
		select decide_knowledge_revision(id,1,'draft','proposed',null,null) from workflow;
		select decide_knowledge_revision(id,1,'proposed','approved','2000-01-01','2000-01-01') from workflow;
		insert into deal (id,name,kind,owner_user_id,market_id) values
			('${deal}','Example Purchase','purchase','${joe}','${market}'),
			('${otherDeal}','Example Second Purchase','purchase','${dell}',null),
			('${noClientDeal}','Example Unassigned Purchase','purchase','${dell}','${market}');
		insert into deal_party (deal_id,party_id,role) values ('${deal}','${tran}','client'), ('${otherDeal}','${client}','client');
		insert into deal_phase_change (deal_id,phase,happened_at)
			select id,'research','2025-01-01' from deal;
		insert into deal_plan_date (deal_id,todo,target_on) values
			('${deal}','financing_prework','2026-12-30'), ('${deal}','introduce_lenders','2027-01-05');
	`);
	const read = <T>(work: (db: Transaction<DB>) => Promise<T>) =>
		nextPartnerRead(door.readerUrl, "joe", work);
	return { ...door, seed, read };
}
