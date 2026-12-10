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
	if outcome = 'done' then
		perform complete_next_step(step_id, sent_at, reason);
	elsif outcome = 'cancelled' then
		update next_step set resolution = 'cancelled', resolution_reason = reason, resolved_at = now() where id = step_id;
	else
		raise exception 'an email marks a step done or cancelled'
			using errcode = 'check_violation', constraint = 'next_step_settled_outcome';
	end if;
	update next_step set resolution_event_id = email_id where id = step_id;
end $$;

revoke all on function settle_next_step_by_email(uuid, uuid, text, text, text) from public;
grant execute on function settle_next_step_by_email(uuid, uuid, text, text, text) to engine;
commit;
