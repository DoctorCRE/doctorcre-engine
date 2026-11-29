-- Run after copy-leads-clients.sql in one owner transaction with the new schema on search_path.
select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '', true);
alter table activity disable trigger stamp_change;
alter table activity_about disable trigger stamp_change;

create temp table merged_client_note on commit drop as
with recursive source_note as (
 select id, merged_into, updated_at, coalesce(updated_by, created_by) as author_id, copy_note_text(notes) as summary
 from public.client where merged_into is not null and notes ~ '\S'
), chain as (
 select id as source_id, merged_into as target_id, array[id] as path from source_note
 union all
 select c.source_id, n.merged_into, c.path || n.id
 from chain c join public.client n on n.id = c.target_id where not n.id = any(c.path)
)
select s.id as source_id, survivor.id as survivor_id, profile.party_id, party_map.party_id as mapped_party_id,
 md5('old_system:client:' || s.id || ':notes')::uuid as activity_id,
 s.updated_at as happened_at, s.author_id, s.summary, attribution.*
from source_note s
left join chain c on c.source_id = s.id and c.target_id is null
left join public.client survivor on survivor.id = c.path[cardinality(c.path)]
left join outside_id client_map on client_map.source = 'old_system' and client_map.value = survivor.id::text
left join outside_id party_map on party_map.source = 'old_system' and party_map.value = survivor.party_id::text
left join client profile on profile.party_id = client_map.party_id
cross join lateral copy_attribution('client', s.id, s.author_id) attribution;

do $$
declare refused record;
begin
 for refused in
  select n.source_id, case
   when n.party_id is not null and n.mapped_party_id is not null and n.party_id <> n.mapped_party_id
    then 'ambiguous destination'
   when n.party_id is null or n.mapped_party_id is null then 'missing destination'
   when a.id is not null and (a.kind <> 'note' or not exists (
    select from activity_about l where l.activity_id = a.id and l.party_id = n.party_id
   )) then 'existing activity points elsewhere'
  end as reason
  from merged_client_note n left join activity a on a.id = n.activity_id
 loop
  if refused.reason is not null then
   raise exception 'Merged client note %: %', refused.source_id, refused.reason;
  end if;
 end loop;
end $$;

with distinct_note as (
 select distinct on (n.party_id, n.summary, n.happened_at, n.author_id) n.*
 from merged_client_note n
 order by n.party_id, n.summary, n.happened_at, n.author_id, n.source_id
), added as (
 insert into activity (id, kind, happened_at, summary, changed_at, changed_by_user_id, changed_by_job, changed_for_user_id)
 select n.activity_id, 'note', n.happened_at, n.summary, n.happened_at, n.changed_by_user_id, n.changed_by_job, n.changed_for_user_id
 from distinct_note n
 where not exists (select from activity a where a.id = n.activity_id)
  and not exists (
   select from activity_about l join activity a on a.id = l.activity_id
   left join public.client survivor on survivor.id = n.survivor_id
    and a.id = md5('old_system:client:' || survivor.id || ':notes')::uuid
   where l.party_id = n.party_id and a.kind = 'note'
    and a.summary = n.summary and a.happened_at = n.happened_at
    and coalesce(survivor.updated_by, survivor.created_by, a.changed_by_user_id) = n.author_id
    and (a.changed_by_user_id, a.changed_by_job, a.changed_for_user_id)
     is not distinct from (n.changed_by_user_id, n.changed_by_job, n.changed_for_user_id)
    and not exists (select from merged_client_note other where other.activity_id = a.id)
  )
 returning id
), linked as (
 insert into activity_about (activity_id, party_id, created_at, changed_at, changed_by_user_id, changed_by_job, changed_for_user_id)
 select a.id, n.party_id, n.happened_at, n.happened_at, n.changed_by_user_id, n.changed_by_job, n.changed_for_user_id
 from added a join distinct_note n on n.activity_id = a.id
 returning activity_id
)
select count(*) as notes_added from linked;

alter table activity_about enable trigger stamp_change;
alter table activity enable trigger stamp_change;
