begin;

alter table next.activity
	drop constraint if exists activity_kind_check,
	add constraint activity_kind_check check (kind in ('email', 'call', 'meeting', 'note', 'mail')) not valid;

commit;

alter table next.activity validate constraint activity_kind_check;
