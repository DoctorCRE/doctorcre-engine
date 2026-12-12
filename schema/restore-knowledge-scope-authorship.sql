begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

lock table knowledge_scope in access exclusive mode;

do $$
declare
	existing text;
begin
	select pg_get_constraintdef(oid) into existing from pg_constraint
	where conrelid = 'knowledge_scope'::regclass
		and conname = 'knowledge_scope_changed_by_a_user_or_a_job';

	if not found then
		alter table knowledge_scope add constraint knowledge_scope_changed_by_a_user_or_a_job check (
			num_nonnulls(changed_by_user_id, changed_by_job) = 1
			and (changed_by_job is not null or changed_for_user_id is null)
		);
	elsif regexp_replace(existing, ' NOT VALID$', '') is distinct from
		'CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND '
		|| '((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL))))' then
		raise exception 'unexpected scope authorship constraint';
	else
		alter table knowledge_scope validate constraint knowledge_scope_changed_by_a_user_or_a_job;
	end if;
end $$;

commit;
