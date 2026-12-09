begin;

set local search_path = next, pg_temp;

create table post_handoff (
	post_id uuid not null,
	action text not null check (action in ('submit', 'cancel')),
	text_version smallint not null,
	external_id text not null check (external_id ~ '\S'),
	primary key (post_id, action, text_version),
	foreign key (post_id, text_version) references post_text
);

grant select, insert on post_handoff to engine;
grant select on post_handoff to engine_reader;

create or replace function guard_knowledge_revision() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	partner uuid := knowledge_partner();
	copying boolean := new.import_key is not null and knowledge_owner_copy();
	marketing boolean := coalesce(new.import_key like 'marketing:generated:%', false);
	detector_job boolean := marketing and new.import_key like 'marketing:generated:detector:%'
		and current_setting('engine.job', true) is not distinct from 'review_close';
	item knowledge_item;
	latest integer;
begin
	select * into item from knowledge_item where id = new.item_id for update;
	if tg_op = 'UPDATE' and new.vendor_party_id is distinct from old.vendor_party_id
		and new.vendor_party_id = merge_survivor(old.vendor_party_id)
		and (to_jsonb(new) - array['vendor_party_id', 'approver_is_partner', 'search_vector']) =
			(to_jsonb(old) - array['vendor_party_id', 'approver_is_partner', 'search_vector']) then
		return new;
	end if;
	if not found or (item.private_to_user_id is not null and item.private_to_user_id is distinct from partner
		and not copying and not detector_job) then
		raise exception 'Knowledge item unavailable' using errcode = 'no_data_found';
	end if;
	if cardinality(new.gate_on) > 0 and item.kind <> 'company_rule' then
		raise exception 'Only company rules may set gate_on' using errcode = 'check_violation';
	end if;
	perform check_knowledge_measure(item.kind, new);
	if tg_op = 'UPDATE' and new.status in ('approved', 'retired') then
		perform lock_knowledge_scope_markets(new.item_id);
	end if;
	select version into latest from knowledge_revision where item_id = new.item_id order by version desc limit 1;
	if tg_op = 'INSERT' then
		if new.status <> 'draft' or (new.version is not null and new.version <> coalesce(latest, 0) + 1) then
			raise exception 'Knowledge revisions start as the next draft' using errcode = 'check_violation';
		end if;
		if exists (
			select from knowledge_revision where (item_id, version) = (new.item_id, latest)
				and (status = 'proposed' or status = 'draft' and partner is null)
		) then
			raise exception 'Knowledge item already has a pending revision' using errcode = 'unique_violation';
		end if;
		new.version := coalesce(latest, 0) + 1;
		new.approved_by_user_id := null;
		new.approved_at := null;
		return new;
	end if;

	if old.version <> latest then
		raise exception 'Knowledge revision is stale' using errcode = 'no_data_found';
	end if;
	if (new.item_id, new.version, new.import_key) is distinct from (old.item_id, old.version, old.import_key)
		or old.status not in ('draft', 'proposed') then
		raise exception 'Knowledge revision is sealed or stale' using errcode = 'check_violation';
	end if;
	if old.status = 'proposed' and new.status = 'proposed' and partner is not null
		and new.import_key like 'marketing:generated:edit:%' and starts_with(new.notes, old.notes || E'\n\n')
		and to_jsonb(new) - array['notes', 'search_vector', 'approver_is_partner'] =
			to_jsonb(old) - array['notes', 'search_vector', 'approver_is_partner'] then
		return new;
	end if;
	if marketing and old.status = 'draft' and new.status = 'proposed' and (partner is not null or detector_job) then
		return new;
	end if;
	if old.status = 'proposed' and (new.title, new.notes, new.measure, new.unit, new.amount, new.upper_amount, new.denominator,
		new.denominator_unit, new.age_band, new.vendor_party_id, new.loan_program, new.expires_on, new.gate_on)
		is distinct from (old.title, old.notes, old.measure, old.unit, old.amount, old.upper_amount,
			old.denominator, old.denominator_unit, old.age_band, old.vendor_party_id, old.loan_program, old.expires_on, old.gate_on) then
		raise exception 'Knowledge proposal content is sealed' using errcode = 'check_violation';
	end if;
	if copying and old.status = 'draft' and new.status = 'reference' then
		return new;
	end if;
	if new.status <> old.status and (partner is null or not (
		old.status = 'draft' and ((item.kind = 'lesson' and new.status = 'reference')
			or (item.kind <> 'lesson' and new.status = 'proposed'))
		or old.status = 'proposed' and (new.status in ('approved', 'declined')
			or (new.status = 'retired' and item.kind <> 'workflow'))
	)) or (old.status = 'proposed' and new.status = 'proposed') then
		raise exception 'Knowledge transition requires an eligible revision and a direct partner'
			using errcode = 'check_violation';
	end if;

	new.approved_by_user_id := case when new.status in ('approved', 'retired') then partner end;
	new.approved_at := case when new.status in ('approved', 'retired') then statement_timestamp() end;
	return new;
end $$;

create or replace function check_knowledge_revision() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	item_kind text;
	prior_date date;
begin
	select kind into item_kind from knowledge_item where id = new.item_id;
	if cardinality(new.gate_on) > 0 and item_kind <> 'company_rule' then
		raise exception 'Only company rules may set gate_on' using errcode = 'check_violation';
	end if;
	if (item_kind in ('doctrine', 'playbook', 'lesson', 'company_rule', 'procedure', 'rubric')
		or new.status = 'retired') and new.notes is null then
		raise exception 'Knowledge revision needs notes' using errcode = 'check_violation';
	end if;
	if item_kind = 'company_rule' and new.status in ('proposed', 'approved') and not exists (
		select from knowledge_scope where (item_id, version) = (new.item_id, new.version)
	) then
		raise exception 'Company rule needs a scope' using errcode = 'check_violation';
	end if;
	if new.status in ('approved', 'retired') then
		if item_kind = 'lesson' and not coalesce(new.import_key like 'marketing:generated:%', false) then
			raise exception 'Knowledge kind cannot be approved' using errcode = 'check_violation';
		end if;
		if not exists (select from knowledge_revision_topic where (item_id, version) = (new.item_id, new.version)) then
			raise exception 'Knowledge revision needs a topic' using errcode = 'check_violation';
		end if;
		if new.last_checked_on > (new.approved_at at time zone 'America/Chicago')::date
			or not exists (select from knowledge_source where (item_id, version) = (new.item_id, new.version))
			or exists (select from knowledge_source where (item_id, version) = (new.item_id, new.version)
				and observed_on > new.last_checked_on) then
			raise exception 'Knowledge revision needs a source checked by approval' using errcode = 'check_violation';
		end if;
		if new.status = 'approved' then
			perform check_knowledge_scope_approval(new.item_id, new.version, new.measure, item_kind);
		end if;
		if item_kind = 'market_observation' then
			perform check_observation_counties(new.item_id);
		end if;
		select max(effective_on) into prior_date from knowledge_revision
		where item_id = new.item_id and version < new.version and status in ('approved', 'retired');
		if new.effective_on < prior_date or (new.status = 'retired' and prior_date is null) then
			raise exception 'Knowledge effective dates must follow the revision chain' using errcode = 'check_violation';
		end if;
	end if;
	return null;
end $$;

create or replace function guard_knowledge_child() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	item knowledge_item;
	parent_id uuid;
	parent_version integer;
	retained_client uuid;
begin
	if tg_table_name = 'playbook_step' then
		parent_id := case when tg_op = 'INSERT' then new.workflow_id else old.workflow_id end;
	else
		parent_id := case when tg_op = 'INSERT' then new.item_id else old.item_id end;
	end if;
	parent_version := case when tg_op = 'INSERT' then new.version else old.version end;

	if tg_table_name = 'knowledge_supersession' and tg_op <> 'DELETE' then
		perform from knowledge_item where id in (parent_id, new.supersedes_item_id) order by id for update;
	end if;
	select * into item from knowledge_item where id = parent_id for update;
	if not found then
		raise exception 'Knowledge draft unavailable' using errcode = 'no_data_found';
	end if;
	if tg_table_name = 'knowledge_scope' and tg_op <> 'INSERT' then
		retained_client := merge_survivor(old.client_party_id);
		if retained_client is not null and (tg_op = 'DELETE' or (
			new.client_party_id = retained_client
			and to_jsonb(new) - array['client_party_id', 'client_role'] = to_jsonb(old) - array['client_party_id', 'client_role']
		)) then
			return case when tg_op = 'DELETE' then old else new end;
		end if;
	end if;
	if not exists (
		select from knowledge_revision where (item_id, version) = (parent_id, parent_version)
		and (status = 'draft'
			or status = 'proposed' and import_key like 'marketing:generated:edit:%'
				and tg_table_name = 'knowledge_source' and tg_op = 'INSERT')
		and version = (select max(r.version) from knowledge_revision r where r.item_id = parent_id)
		and (item.private_to_user_id is null or item.private_to_user_id = knowledge_partner()
			or import_key is not null and knowledge_owner_copy()
			or import_key like 'marketing:generated:detector:%'
				and current_setting('engine.job', true) is not distinct from 'review_close')
	) then
		raise exception 'Knowledge draft unavailable' using errcode = 'no_data_found';
	end if;
	if tg_op = 'UPDATE' then
		if tg_table_name = 'playbook_step' then
			if new.workflow_id <> parent_id then
				raise exception 'Knowledge step stays on its workflow' using errcode = 'check_violation';
			end if;
		elsif new.item_id <> parent_id then
			raise exception 'Knowledge child stays on its item' using errcode = 'check_violation';
		end if;
		if new.version <> parent_version then
			raise exception 'Knowledge child stays on its version' using errcode = 'check_violation';
		end if;
	end if;
	return case when tg_op = 'DELETE' then old else new end;
end $$;

create function propose_marketing_lesson(owner_id uuid, lesson_key text, lesson_title text, lesson_notes text, locators text[])
returns void language plpgsql security definer as $$
declare
	partner uuid := knowledge_partner();
	item_key text := 'marketing:generated:' || lesson_key || ':' || coalesce(owner_id::text, 'shared');
	item uuid;
	prior knowledge_revision;
	proposal integer;
begin
	if lesson_key = 'edit' then
		if partner is null or owner_id is distinct from partner or cardinality(locators) <> 1
			or not exists (
				select from post_review r
				where r.outcome = 'edited' and r.changed_by_user_id = partner
					and locators[1] = 'post:' || r.post_id || '/v' || r.text_version
			) then
			raise exception 'Marketing edit lesson requires its partner review' using errcode = 'insufficient_privilege';
		end if;
	elsif lesson_key ~ '^detector:[0-9]{4}-[0-9]{2}-[0-9]{2}:[a-f0-9]{64}$' then
		if current_setting('engine.job', true) is distinct from 'review_close' or cardinality(locators) < 2 then
			raise exception 'Marketing detector lesson requires the weekly sweep' using errcode = 'insufficient_privilege';
		end if;
	else
		raise exception 'Unknown marketing lesson key' using errcode = 'invalid_parameter_value';
	end if;

	perform pg_advisory_xact_lock(hashtextextended(item_key, 0));
	select item_id into item from knowledge_revision where import_key = item_key || ':1';
	if item is not null then
		if lesson_key <> 'edit' or exists (
			select from knowledge_source where item_id = item and locator = any(locators)
		) then
			return;
		end if;
		select * into prior from knowledge_revision where item_id = item order by version desc limit 1 for update;
	else
		insert into knowledge_item (kind, private_to_user_id) values ('lesson', owner_id) returning id into item;
	end if;

	if prior.status = 'proposed' then
		update knowledge_revision set notes = notes || E'\n\n' || lesson_notes
		where (item_id, version) = (item, prior.version);
		proposal := prior.version;
	else
		proposal := coalesce(prior.version, 0) + 1;
		insert into knowledge_revision (item_id, version, title, notes, import_key)
		values (item, proposal, lesson_title, lesson_notes, item_key || ':' || proposal);
		insert into knowledge_revision_topic (item_id, version, topic)
		values (item, proposal, case when owner_id is null then 'marketing_learning' else 'marketing_voice' end);
	end if;
	insert into knowledge_source (item_id, version, locator)
	select item, proposal, locator from unnest(locators) source(locator);
	if prior.status is distinct from 'proposed' then
		update knowledge_revision set status = 'proposed' where (item_id, version) = (item, proposal);
	end if;
end $$;

do $$ begin
	execute format(
		'alter function propose_marketing_lesson(uuid,text,text,text,text[]) set search_path = pg_catalog, %I, pg_temp',
		current_schema()
	);
end $$;
revoke execute on function propose_marketing_lesson(uuid,text,text,text,text[]) from public;
grant execute on function propose_marketing_lesson(uuid,text,text,text,text[]) to engine;

commit;
