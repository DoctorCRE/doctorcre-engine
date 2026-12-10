begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;
set local engine.job = 'old_system';
set local engine.user_id = '';

insert into knowledge_topic as saved (slug, label) values ('doc_behavior', 'Doc behavior')
on conflict (slug) do update set label = excluded.label
where saved.label is distinct from excluded.label;

commit;
