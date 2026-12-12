begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

lock table knowledge_scope in access exclusive mode;

do $$
begin
	if not exists (
		select from pg_constraint
		where conrelid = 'knowledge_scope'::regclass
			and conname = 'knowledge_scope_changed_by_a_user_or_a_job'
	) then
		alter table knowledge_scope add constraint knowledge_scope_changed_by_a_user_or_a_job check (
			num_nonnulls(changed_by_user_id, changed_by_job) = 1
			and (changed_by_job is not null or changed_for_user_id is null)
		);
	end if;
end $$;

commit;
