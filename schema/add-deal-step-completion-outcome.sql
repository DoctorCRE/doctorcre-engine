-- Apply after the deal next-step kinds and Own Claude proposals migrations.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- Keep this section in sync with next.sql.
alter table next_step add column if not exists completion_outcome text;

do $$ begin
	if not exists (
		select from pg_constraint where conrelid = 'next_step'::regclass and conname = 'next_step_completion_outcome'
	) then
		alter table next_step add constraint next_step_completion_outcome check (
			completion_outcome is null or (status = 'done' and completion_outcome ~ '\S'
				and char_length(completion_outcome) <= 4000));
	end if;
end $$;

grant update (completion_outcome) on next_step to engine;

create or replace function complete_next_step(step_id uuid, completed_at timestamptz, reason text, outcome text) returns void
language plpgsql as $$
declare
	completed next_step%rowtype;
	successor_id uuid;
	next_due date;
begin
	perform from deal d join next_step s on s.deal_id = d.id where s.id = step_id for no key update of d;
	update next_step set resolution = 'done', done_at = completed_at, resolution_reason = reason,
		completion_outcome = outcome
	where id = step_id and status = 'open'
	returning * into completed;
	if not found then
		raise exception 'the occurrence has already ended'
			using errcode = 'check_violation', constraint = 'next_step_completion_open';
	end if;
	if completed.repeat_cadence is null then return; end if;

	next_due := next_step_repeat_due(completed.repeat_anchor_on,
		greatest(completed.due_on, (completed_at at time zone 'America/Chicago')::date), completed.repeat_cadence);
	insert into next_step (created_at, what, owner_party_id, due_on, deal_id, party_id, property_id,
		repeat_cadence, repeat_anchor_on, repeat_predecessor_id)
	values (clock_timestamp(), completed.what, completed.owner_party_id, next_due,
		completed.deal_id, completed.party_id, completed.property_id,
		completed.repeat_cadence, completed.repeat_anchor_on, completed.id)
	returning id into successor_id;

	insert into activity (id, kind, happened_at, summary)
	values (successor_id, 'note', completed_at, 'Next repeating step due ' || to_char(next_due, 'YYYY-MM-DD') || ': ' || completed.what);
	insert into activity_about (activity_id, deal_id, party_id, property_id)
	values (successor_id, completed.deal_id, completed.party_id, completed.property_id);
end $$;

revoke all on function complete_next_step(uuid, timestamptz, text, text) from public;
grant execute on function complete_next_step(uuid, timestamptz, text, text) to engine;

create or replace function complete_next_step(step_id uuid, completed_at timestamptz, reason text) returns void
language sql as $$
	select complete_next_step(step_id, completed_at, reason, null);
$$;

-- Decide under the same grant row lock as revocation, without granting auth table access.
create or replace function lock_claude_decision_grant(wanted_grant uuid, owner_id uuid, app_origin text, audience text)
returns timestamptz
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
	deadline timestamptz;
begin
	select case when g.revoked_at is null and 'mcp:propose' = any(g.scopes) then g.expires_at end into deadline
	from doctorcre_auth.claude_grant g
	join doctorcre_auth.partner p on p.app_user_id = g.partner_id
	where g.id = wanted_grant and g.partner_id = owner_id
		and g.partner_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and g.issuer = app_origin and g.resource = audience
	for update of g;
	return deadline;
end $$;
revoke all on function lock_claude_decision_grant(uuid, uuid, text, text) from public;
grant execute on function lock_claude_decision_grant(uuid, uuid, text, text) to engine;

commit;
