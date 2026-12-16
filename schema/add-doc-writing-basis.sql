begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table next.doc_draft_rewrite
  add column if not exists writing jsonb,
  drop constraint if exists doc_writing_shape,
  add constraint doc_writing_shape check (writing is null or (
    jsonb_typeof(writing) = 'object' and jsonb_typeof(writing->'basis') = 'string'
    and writing->>'basis' ~ '^[0-9a-f]{64}$'
    and writing - array['basis','scope'] = '{}'::jsonb
    and case writing->>'scope'
      when 'saved' then target->>'kind' in ('reply','doc_email')
      when 'proposal' then target->>'kind' = 'local'
      when 'local' then target->>'kind' = 'local'
      else false end
  ) is true) not valid,
  drop constraint if exists doc_draft_rewrite_result,
  add constraint doc_draft_rewrite_result check (
    (state = 'answered') = (result is not null) and (result is null or (
      (jsonb_typeof(result->'subject') = 'string' and jsonb_typeof(result->'body') = 'string'
       and result - array['subject','body'] = '{}'::jsonb)
      or (writing is not null and result - 'need' = '{}'::jsonb
          and result->>'need' in ('time','amount','recipient','commitment','context'))
    ) is true)
  ) not valid;

commit;

begin;
set local lock_timeout = '1s';
alter table next.doc_draft_rewrite
  validate constraint doc_writing_shape,
  validate constraint doc_draft_rewrite_result;
commit;
