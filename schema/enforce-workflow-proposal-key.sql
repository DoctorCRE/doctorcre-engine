begin;
set local search_path = next, pg_temp;
set local engine.job = 'old_system';
set local engine.user_id = '';

lock table proposal in share row exclusive mode;

create temporary table if not exists workflow_proposal_key_review (
	proposal_id uuid primary key,
	todo_key text not null
) on commit preserve rows;

with labels as (
	select label, min(todo_key) as todo_key
	from workflow_baseline() group by label having count(distinct todo_key) = 1
), matches as (
	select p.id, coalesce(review.todo_key, labels.todo_key) as todo_key
	from proposal p
	left join workflow_proposal_key_review review on review.proposal_id = p.id
	left join labels on labels.label = p.what
	where p.kind = 'workflow_step' and p.todo_key is null
)
update proposal p set todo_key = m.todo_key
from matches m where p.id = m.id and m.todo_key is not null;

select p.id as unresolved_proposal_id
from proposal p where kind = 'workflow_step' and todo_key is null
order by id;

do $$ begin
	if exists (select from proposal where kind = 'workflow_step' and todo_key is null) then
		raise exception 'Workflow proposals need a reviewed to-do key before enforcement'
			using errcode = 'check_violation';
	end if;
end $$;

insert into deal_todo_progress (deal_id, todo_key, settled)
select distinct deal_id, todo_key, true from proposal
where kind = 'workflow_step' and status in ('accepted', 'dismissed')
on conflict (deal_id, todo_key) do update set settled = true where not deal_todo_progress.settled;

do $$ begin
	if not exists (select from pg_constraint where conrelid = 'proposal'::regclass
		and conname = 'workflow_proposal_requires_key') then
		alter table proposal add constraint workflow_proposal_requires_key
			check (kind <> 'workflow_step' or todo_key is not null);
	end if;
end $$;

commit;
