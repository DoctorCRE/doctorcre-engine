begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table next_step add column if not exists step_items jsonb not null default '[]';

create or replace function step_items_from_bullets(bullets jsonb, prior_items jsonb) returns jsonb
language sql volatile as $$
	with incoming as (
		select bullet, ord, row_number() over (partition by bullet order by ord) as occurrence
		from jsonb_array_elements(
			case when jsonb_typeof(bullets) = 'array' then bullets else '[]'::jsonb end
		) with ordinality as b(bullet, ord)
	), prior as (
		select item, item->'bullet' as bullet,
			row_number() over (partition by item->'bullet' order by ord) as occurrence
		from jsonb_array_elements(prior_items) with ordinality as previous(item, ord)
	)
	select coalesce(jsonb_agg(coalesce(item, jsonb_build_object(
		'id', gen_random_uuid(), 'bullet', bullet, 'completed_at', null, 'completed_by_user_id', null
	)) order by ord), '[]'::jsonb)
	from incoming left join prior using (bullet, occurrence)
$$;

create or replace function sync_next_step_items() returns trigger
language plpgsql as $$
begin
	if tg_op = 'INSERT' then
		if new.repeat_predecessor_id is not null then
			select item_bullets into new.item_bullets from next_step where id = new.repeat_predecessor_id;
		end if;
		new.step_items := step_items_from_bullets(new.item_bullets, '[]');
	elsif new.step_items is distinct from old.step_items then
		if jsonb_typeof(new.step_items) is distinct from 'array' then
			raise check_violation using constraint = 'next_step_items_shape';
		end if;
		if exists (
			select from jsonb_array_elements(new.step_items) as items(item)
			where not coalesce(pg_input_is_valid(item->>'id', 'uuid'), false)
				or not (item ?& array['bullet', 'completed_at', 'completed_by_user_id'])
				or ((item->>'completed_at' is null) <> (item->>'completed_by_user_id' is null))
				or (item->>'completed_at' is not null and (
					not pg_input_is_valid(item->>'completed_at', 'timestamp with time zone')
					or not pg_input_is_valid(item->>'completed_by_user_id', 'uuid')
				))
		) or exists (
			select from jsonb_array_elements(new.step_items) as items(item)
			group by (item->>'id')::uuid having count(*) > 1
		) then
			raise check_violation using constraint = 'next_step_items_shape';
		end if;
		select coalesce(jsonb_agg(item->'bullet' order by ord), '[]'::jsonb) into new.item_bullets
		from jsonb_array_elements(new.step_items) with ordinality as items(item, ord);
	elsif new.item_bullets is distinct from old.item_bullets then
		new.step_items := step_items_from_bullets(new.item_bullets, old.step_items);
	end if;
	return new;
end $$;

-- Adding item IDs is a backfill, so the original step stamp and version still describe the last save.
alter table next_step disable trigger stamp_change;
alter table next_step disable trigger record_change;
update next_step set step_items = step_items_from_bullets(item_bullets, '[]')
where step_items = '[]' and jsonb_typeof(item_bullets) = 'array' and item_bullets <> '[]';
alter table next_step enable trigger stamp_change;
alter table next_step enable trigger record_change;

create or replace trigger set_next_step_items before insert or update of item_bullets, step_items on next_step
	for each row execute function sync_next_step_items();

revoke execute on function step_items_from_bullets(jsonb, jsonb), sync_next_step_items() from public;
grant execute on function step_items_from_bullets(jsonb, jsonb) to engine;
grant update (step_items) on next_step to engine;

create or replace view next_partner.next_step_items as
	select id, step_items from next_step;
grant select on next_partner.next_step_items to engine, engine_reader;

commit;
