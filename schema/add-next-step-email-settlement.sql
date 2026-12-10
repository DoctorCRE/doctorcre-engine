begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;
-- An email settles a partner's open step only from their own mailbox, from around the step's start on, quoting its proof.
create or replace function settle_next_step_by_email(step_id uuid, email_id uuid, outcome text, quote text, reason text)
returns void
language plpgsql security definer set search_path = next, pg_temp as $$
declare
	acting uuid := nullif(current_setting('engine.user_id', true), '')::uuid;
	began timestamptz;
	sent_at timestamptz;
	settled next_step%rowtype;
	successor_id uuid;
	next_due date;
begin
	select created_at into began from next_step
	where id = step_id and owner_party_id = acting and status = 'open' for update;
	if not found then
		raise exception 'only the partner''s own open step is settled by email'
			using errcode = 'check_violation', constraint = 'next_step_settled_open';
	end if;
	select a.happened_at into sent_at from email e
	join activity a on a.id = e.activity_id
	join email_mailbox m on m.activity_id = e.activity_id and m.user_id = acting
	where e.activity_id = email_id
		and char_length(btrim(quote)) >= 10 and (strpos(e.subject, quote) > 0 or strpos(e.body, quote) > 0);
	if not found then
		raise exception 'the settling email is in the partner''s mailbox and quotes its proof'
			using errcode = 'check_violation', constraint = 'next_step_settling_email_quoted';
	end if;
	if sent_at < began - interval '1 hour' then
		raise exception 'the settling email comes after the step began'
			using errcode = 'check_violation', constraint = 'next_step_settling_email_after_step';
	end if;
	if outcome not in ('done', 'cancelled') then
		raise exception 'an email marks a step done or cancelled'
			using errcode = 'check_violation', constraint = 'next_step_settled_outcome';
	end if;
	perform from deal d join next_step s on s.deal_id = d.id where s.id = step_id for no key update of d;
	-- One update keeps the email on the same change Home reads to offer an undo.
	update next_step set resolution = outcome, resolution_event_id = email_id, resolution_reason = reason,
		done_at = case when outcome = 'done' then sent_at end,
		resolved_at = case when outcome = 'cancelled' then now() end
	where id = step_id
	returning * into settled;
	if outcome = 'cancelled' or settled.repeat_cadence is null then return; end if;

	next_due := next_step_repeat_due(settled.repeat_anchor_on,
		greatest(settled.due_on, (sent_at at time zone 'America/Chicago')::date), settled.repeat_cadence);
	insert into next_step (created_at, what, owner_party_id, due_on, deal_id, party_id, property_id,
		repeat_cadence, repeat_anchor_on, repeat_predecessor_id)
	values (clock_timestamp(), settled.what, settled.owner_party_id, next_due,
		settled.deal_id, settled.party_id, settled.property_id,
		settled.repeat_cadence, settled.repeat_anchor_on, settled.id)
	returning id into successor_id;
	insert into activity (id, kind, happened_at, summary)
	values (successor_id, 'note', sent_at, 'Next repeating step due ' || to_char(next_due, 'YYYY-MM-DD') || ': ' || settled.what);
	insert into activity_about (activity_id, deal_id, party_id, property_id)
	values (successor_id, settled.deal_id, settled.party_id, settled.property_id);
end $$;

revoke all on function settle_next_step_by_email(uuid, uuid, text, text, text) from public;
grant execute on function settle_next_step_by_email(uuid, uuid, text, text, text) to engine;
commit;
