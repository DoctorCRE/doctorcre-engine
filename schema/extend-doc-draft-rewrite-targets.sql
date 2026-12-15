begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table doc_draft_rewrite
	drop constraint if exists doc_draft_rewrite_target,
	add constraint doc_draft_rewrite_target check ((
		case target->>'kind'
		when 'daily' then
			jsonb_typeof(target->'enrollment_id') = 'string'
			and (target->>'enrollment_id')::uuid is not null
			and jsonb_typeof(target->'preview_fingerprint') = 'string'
			and target->>'preview_fingerprint' ~ '\S'
			and target - array['kind', 'enrollment_id', 'preview_fingerprint'] = '{}'
		when 'local' then
			jsonb_typeof(target->'editor_id') = 'string'
			and (target->>'editor_id')::uuid is not null
			and target - array['kind', 'editor_id'] = '{}'
		else
			target->>'kind' in ('reply', 'doc_email')
			and jsonb_typeof(target->'draft_id') = 'string'
			and (target->>'draft_id')::uuid is not null
			and jsonb_typeof(target->'version') = 'number'
			and (target->>'version')::integer > 0
			and target - array['kind', 'draft_id', 'version'] = '{}'
		end
	) is true) not valid;

commit;

begin;
set local lock_timeout = '1s';
alter table next.doc_draft_rewrite validate constraint doc_draft_rewrite_target;
commit;
