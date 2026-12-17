-- Let deal quick notes back next_step and phase_move proposals (#3650). Run as the owner: psql -X -v ON_ERROR_STOP=1 -f schema/widen-note-proposal-kinds.sql
begin;
set local search_path = next, pg_temp;

alter table proposal drop constraint if exists proposal_activity_kind_check,
	add constraint proposal_activity_kind_check check (
		activity_kind in ('email', 'call', 'meeting')
		or (activity_kind = 'note' and kind in ('next_step_done', 'next_step', 'phase_move'))
	) not valid;
alter table proposal validate constraint proposal_activity_kind_check;

alter table proposal drop constraint if exists proposal_stated_phase,
	add constraint proposal_stated_phase check (case when phase_stated then
		kind = 'phase_move' and activity_kind in ('call', 'meeting', 'note') else phase_on is null end) not valid;
alter table proposal validate constraint proposal_stated_phase;

commit;
