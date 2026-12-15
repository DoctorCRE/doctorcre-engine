begin;
set local lock_timeout = '5s';
set local search_path = next, pg_temp;

create or replace function supersede_filing() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	acting_job text := nullif(current_setting('engine.job', true), '');
	acting_user uuid := nullif(current_setting('engine.user_id', true), '');
	answered boolean := new.kind = 'file_to_deal' and exists (select from activity_about filed
			where filed.activity_id = new.activity_id and filed.deal_id = new.deal_id)
		or new.kind = 'possible_new_deal' and coalesce(new.filing_scope, 'deal') = 'deal' and exists (
			select from activity_about filed where filed.activity_id = new.activity_id
				and filed.deal_id is not null and filed.created_at >= new.created_at);
begin
	if new.kind not in ('file_to_deal', 'possible_new_deal')
		or (tg_op = 'UPDATE' and old.status <> 'pending') or (tg_op = 'INSERT' and not answered) then
		raise exception 'only a pending filing can be superseded'
			using errcode = 'check_violation', constraint = 'proposal_final';
	end if;
	if tg_op = 'UPDATE' and pg_trigger_depth() = 2 and acting_job is null
		and current_setting('engine.attention_holder_settlement', true) is distinct from 'on'
		and new.kind = 'file_to_deal' and not answered and old.proposed_by_job = 'mail_capture'
		and old.ball_user_id = knowledge_partner() and proposal_partner_can_route(old, acting_user)
		and exists (
			select from activity_about f join change c on c.table_name = 'activity_about' and c.action = 'insert'
				and c.record = jsonb_build_object('activity_id', f.activity_id, 'deal_id', f.deal_id,
					'party_id', null, 'property_id', null, 'created_at', f.created_at)
			where f.activity_id = new.activity_id and f.deal_id <> new.deal_id
				and c.changed_by_user_id = acting_user and c.saved_in = pg_current_xact_id()
		) then
		new.decided_by_user_id := acting_user;
		new.superseded_reason := 'Filed to deal';
	elsif tg_op = 'UPDATE' and acting_job is null and acting_user is not null and exists (
		select from proposal p where p.activity_id = new.activity_id
			and p.kind in ('file_to_deal', 'possible_new_deal') and p.status in ('accepted', 'dismissed')
			and p.decided_by_user_id = acting_user
	) then
		new.decided_by_user_id := acting_user;
		new.superseded_reason := 'Filing decided';
	elsif tg_op = 'UPDATE' and acting_job = 'mail_capture'
		and exists (select from lead_email_source where activity_id = new.activity_id) then
		new.superseded_reason := 'Moved to Leads';
	elsif answered then
		new.decided_by_user_id := case when acting_job is null then acting_user end;
		new.superseded_reason := 'Filed to deal';
	else
		raise exception 'the email needs a filing decision or a lead link'
			using errcode = 'check_violation', constraint = 'proposal_filing_supersede';
	end if;
	new.decided_at := clock_timestamp();
	return new;
end $$;

create or replace function settle_filed_requests() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	actor uuid := knowledge_partner();
begin
	if pg_trigger_depth() > 1 and nullif(current_setting('engine.job', true), '') is null then return null; end if;
	if actor is not null and exists (
		select from email e where e.activity_id = new.activity_id
			and not exists (select from party_email pe join app_user u on u.id = pe.party_id
				where pe.address = e.sender and u.is_account_partner)
			and not exists (select from activity_about a where a.activity_id = e.activity_id and a.deal_id <> new.deal_id)
	) then
		update proposal p set status = 'superseded'
		where p.activity_id = new.activity_id and p.status = 'pending' and p.kind = 'file_to_deal'
			and p.deal_id <> new.deal_id and p.proposed_by_job = 'mail_capture'
			and p.ball_user_id = actor and proposal_partner_can_route(p, actor);
	end if;
	update proposal p set status = 'superseded'
	where p.activity_id = new.activity_id and p.status = 'pending'
		and (p.kind = 'file_to_deal' and p.deal_id = new.deal_id
			or p.kind = 'possible_new_deal' and coalesce(p.filing_scope, 'deal') = 'deal'
				and p.created_at <= new.created_at);
	return null;
end $$;

create table if not exists doc_deal_decision (
	owner_user_id uuid not null references app_user,
	activity_id uuid not null references activity,
	deal_id uuid not null references deal,
	source_session_id uuid,
	basis_hash text check (basis_hash ~ '^[0-9a-f]{64}$'),
	note_change_id bigint references change,
	reply_id uuid unique,
	client_turn_id uuid unique,
	primary key (owner_user_id, activity_id, deal_id),
	unique (activity_id, deal_id),
	unique (source_session_id, deal_id),
	foreign key (reply_id, owner_user_id) references reply_draft (id, owner_user_id),
	foreign key (client_turn_id, owner_user_id) references doc_email_draft (id, owner_user_id),
	check (basis_hash is not null or num_nonnulls(reply_id, client_turn_id) = 0),
	check (source_session_id is null or num_nonnulls(reply_id, note_change_id) = 0)
);

create table if not exists doc_debrief_draft (
	owner_user_id uuid not null,
	debrief_id uuid not null,
	line_id text not null check (line_id ~ '\S'),
	stop_ids text[] not null check (cardinality(stop_ids) > 0 and array_position(stop_ids, null) is null),
	recipient_party_id uuid not null references party,
	recipient email_address not null,
	subject text not null check (subject ~ '\S' and char_length(subject) <= 998),
	body text not null check (body ~ '\S'),
	draft_turn_id uuid unique,
	primary key (debrief_id, line_id),
	foreign key (debrief_id, owner_user_id) references doc_turn (id, owner_user_id),
	foreign key (draft_turn_id, owner_user_id) references doc_email_draft (id, owner_user_id)
);

create table if not exists doc_nudge_draft (
	owner_user_id uuid not null references app_user,
	deal_id uuid not null references deal,
	target text not null check (target = 'stalled:' || deal_id or
		target ~ ('^deadline:' || deal_id || ':[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')),
	basis_hash text not null check (basis_hash ~ '^[0-9a-f]{64}$'),
	draft_turn_id uuid not null unique,
	primary key (owner_user_id, deal_id, target, basis_hash),
	foreign key (draft_turn_id, owner_user_id) references doc_email_draft (id, owner_user_id)
);

alter table doc_deal_decision enable row level security;
alter table doc_debrief_draft enable row level security;
alter table doc_nudge_draft enable row level security;
drop policy if exists doc_deal_decision_owner on doc_deal_decision;
create policy doc_deal_decision_owner on doc_deal_decision to engine
	using (owner_user_id = knowledge_partner()) with check (owner_user_id = knowledge_partner());
drop policy if exists doc_deal_decision_capture on doc_deal_decision;
create policy doc_deal_decision_capture on doc_deal_decision for insert to engine
	with check (current_setting('engine.job', true) in ('mail_capture', 'call_capture'));
drop policy if exists doc_debrief_draft_owner on doc_debrief_draft;
create policy doc_debrief_draft_owner on doc_debrief_draft to engine
	using (owner_user_id = knowledge_partner()) with check (owner_user_id = knowledge_partner());
drop policy if exists doc_nudge_draft_owner on doc_nudge_draft;
create policy doc_nudge_draft_owner on doc_nudge_draft to engine
	using (owner_user_id = knowledge_partner()) with check (owner_user_id = knowledge_partner());

revoke all on doc_deal_decision, doc_debrief_draft, doc_nudge_draft from public, engine_reader;
grant select on doc_deal_decision, doc_debrief_draft, doc_nudge_draft to engine;
grant insert (owner_user_id, activity_id, deal_id, source_session_id),
	update (basis_hash, client_turn_id, note_change_id, reply_id) on doc_deal_decision to engine;
grant insert (owner_user_id, debrief_id, line_id, stop_ids, recipient_party_id, recipient, subject, body),
	update (draft_turn_id) on doc_debrief_draft to engine;
grant insert (owner_user_id, deal_id, target, basis_hash, draft_turn_id) on doc_nudge_draft to engine;

create or replace function check_doc_decision_source() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	job text := nullif(current_setting('engine.job', true), '');
	eligible boolean;
begin
	if not exists (select from next.activity_about a join next.deal d on d.id = a.deal_id
		join next.app_user u on u.id = d.owner_user_id and u.is_account_partner
		where a.activity_id = new.activity_id and a.deal_id = new.deal_id and u.id = new.owner_user_id)
		or (job is null and next.knowledge_partner() is distinct from new.owner_user_id) then
		raise check_violation using constraint = 'doc_decision_owner';
	end if;
	if new.source_session_id is null and (job is null or job = 'mail_capture') then
		select exists (
			select from next.email e join next.email_mailbox m using (activity_id)
			where e.activity_id = new.activity_id and m.user_id = new.owner_user_id
				and not exists (select from next.party_email pe join next.app_user u on u.id = pe.party_id
					where pe.address = e.sender and u.is_account_partner)
				and (job = 'mail_capture' or exists (
					select from next.deal_mail_change c where c.activity_id = e.activity_id
						and c.deal_id = new.deal_id and c.kind = 'offer' and c.decision <> 'dismiss'
				) or exists (
					select from next.email_document ed join next.document_extraction x on x.document_id = ed.document_id
					join next.document_extraction_projection p on p.extraction_id = x.id
					where ed.email_activity_id = e.activity_id and x.deal_id = new.deal_id
						and not exists (select from next.document d where d.supersedes_id = x.document_id)
				))
		) into eligible;
	elsif new.source_session_id is not null and (job is null or job = 'call_capture'
		and nullif(current_setting('engine.user_id', true), '')::uuid = new.owner_user_id)
		and to_regclass('next.call_capture_session') is not null then
		execute 'select exists (
			select from next.call_capture_session s join next.call_capture_deal d using (source_session_id)
			join next.activity a on a.id = s.activity_id and a.kind = ''call'' and a.call_owner_user_id = s.owner_user_id
			where s.source_session_id = $1 and s.owner_user_id = $2 and s.activity_id = $3
				and d.deal_id = $4 and $4 = any(s.filed_deal_ids) and s.report_hash is not null
		)' into eligible using new.source_session_id, new.owner_user_id, new.activity_id, new.deal_id;
	end if;
	if eligible is not true then raise check_violation using constraint = 'doc_decision_source'; end if;
	return new;
end $$;

create or replace trigger check_doc_decision_source before insert on doc_deal_decision
	for each row execute function check_doc_decision_source();

create or replace function keep_doc_decision_links() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if tg_table_name = 'doc_deal_decision' then
		if (old.reply_id is not null and new.reply_id is distinct from old.reply_id)
			or (old.client_turn_id is not null and new.client_turn_id is distinct from old.client_turn_id)
			or (old.note_change_id is not null and new.note_change_id is distinct from old.note_change_id) then
			raise check_violation using constraint = 'doc_decision_origin';
		end if;
		if old.reply_id is null and new.reply_id is not null and not exists (
			select from next.reply_draft r where r.id = new.reply_id and r.owner_user_id = new.owner_user_id
				and r.email_activity_id = new.activity_id
		) then raise check_violation using constraint = 'doc_decision_reply'; end if;
		if old.client_turn_id is null and new.client_turn_id is not null and not exists (
			select from next.doc_email_draft d where d.id = new.client_turn_id and d.owner_user_id = new.owner_user_id
				and d.target_kind = 'deal' and d.target_id = new.deal_id
		) then raise check_violation using constraint = 'doc_decision_client'; end if;
		if old.note_change_id is null and new.note_change_id is not null and not exists (
			select from next.change c join next.activity_about a on a.activity_id = (c.record->>'id')::uuid
			join next.change l on l.table_name = 'activity_about' and l.action = 'insert'
				and l.new_value @> jsonb_build_object('activity_id', a.activity_id, 'deal_id', a.deal_id, 'created_at', a.created_at)
			where c.id = new.note_change_id and c.table_name = 'activity' and c.action = 'insert'
				and c.new_value->>'kind' = 'note' and a.deal_id = new.deal_id
				and c.saved_in = pg_current_xact_id() and l.saved_in = c.saved_in
				and c.changed_by_job = 'mail_capture' and c.changed_for_user_id = new.owner_user_id
				and l.changed_by_job = c.changed_by_job and l.changed_for_user_id = c.changed_for_user_id
		) then raise check_violation using constraint = 'doc_decision_note'; end if;
	elsif tg_table_name = 'doc_debrief_draft' then
		if old.draft_turn_id is not null and old.draft_turn_id is distinct from new.draft_turn_id then
			raise check_violation using constraint = 'doc_debrief_origin';
		end if;
		if old.draft_turn_id is null and new.draft_turn_id is not null and not exists (
			select from next.doc_turn t join next.save_receipt r on r.idempotency_key = t.confirmation_key
			join next.doc_email_draft d on d.id = new.draft_turn_id and d.owner_user_id = t.owner_user_id
			where t.id = new.debrief_id and t.owner_user_id = new.owner_user_id and t.state = 'answered'
				and t.answer #>> '{proposal,kind}' = 'debrief'
				and r.knowledge_user_id = t.owner_user_id and r.answer #>> '{result,kind}' = 'debrief'
				and r.answer #> '{result,draft_line_ids}' ? new.line_id
				and d.target_kind = 'deal' and d.target_id::text = r.answer #>> '{result,deal_id}'
				and d.recipients = array[new.recipient] and d.subject = new.subject and d.body = new.body
		) then raise check_violation using constraint = 'doc_debrief_draft_origin'; end if;
	elsif tg_table_name = 'doc_nudge_draft' then
		if not exists (
			select from next.doc_email_draft d join next.deal a on a.id = d.target_id and a.owner_user_id = d.owner_user_id
			where d.id = new.draft_turn_id and d.owner_user_id = new.owner_user_id
				and d.target_kind = 'deal' and d.target_id = new.deal_id
				and (new.target = 'stalled:' || a.id or exists (
					select from next.critical_date c where c.deal_id = a.id and new.target = 'deadline:' || a.id || ':' || c.id))
		) then raise check_violation using constraint = 'doc_nudge_origin'; end if;
	end if;
	return new;
end $$;

create or replace trigger keep_doc_decision_links before update on doc_deal_decision
	for each row execute function keep_doc_decision_links();
create or replace trigger keep_doc_decision_links before update on doc_debrief_draft
	for each row execute function keep_doc_decision_links();
create or replace trigger keep_doc_decision_links before insert on doc_nudge_draft
	for each row execute function keep_doc_decision_links();
revoke execute on function check_doc_decision_source(), keep_doc_decision_links(),
	settle_filed_requests(), supersede_filing() from public;

create or replace function lock_debrief_ask(turn uuid) returns boolean
language sql security definer set search_path = pg_catalog, next, pg_temp as $$
	select exists (
		select from next.doc_turn t join next.save_receipt r on r.idempotency_key = t.confirmation_key
		join next.partner_ask a on a.id::text = r.answer #>> '{result,ask_id}'
		where t.id = turn and t.owner_user_id = next.knowledge_partner() and t.state = 'answered'
			and t.answer #>> '{proposal,kind}' = 'debrief'
			and r.knowledge_user_id = t.owner_user_id and r.answer #>> '{result,kind}' = 'debrief'
			and a.author_id = t.owner_user_id and a.recipient_id::text = r.answer #>> '{result,recipient_id}'
			and a.note_id::text = r.answer #>> '{result,note_id}' and a.deal_id::text = r.answer #>> '{result,deal_id}'
			and a.resolved_at is null and a.reply_id is null and a.result_step_id is null
		for update of a
	)
$$;

create or replace function doc_note_has_other_ask(note uuid, expected uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	select not (
		exists (select from next.doc_deal_decision d join next.change c on c.id = d.note_change_id
			where d.owner_user_id = next.knowledge_partner() and c.record->>'id' = note::text and expected is null)
		or exists (select from next.doc_turn t join next.save_receipt r on r.idempotency_key = t.confirmation_key
			where t.owner_user_id = next.knowledge_partner() and r.knowledge_user_id = t.owner_user_id
				and r.answer #>> '{result,kind}' = 'debrief' and r.answer #>> '{result,note_id}' = note::text
				and (expected is null or r.answer #>> '{result,ask_id}' = expected::text))
	) or exists (select from next.partner_ask a where a.note_id = note and a.id is distinct from expected)
$$;

create or replace function lock_doc_deal_sources(deal uuid, activity uuid, properties uuid[], parties uuid[]) returns void
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	actor uuid := next.knowledge_partner();
begin
	if not exists (select from next.deal d where d.id = $1 and d.owner_user_id = actor) then
		raise check_violation using constraint = 'doc_source_owner';
	end if;
	if activity is not null then
		perform from next.activity_about a where a.deal_id = $1 and a.activity_id = $2 for share;
		if not found then raise check_violation using constraint = 'doc_source_link'; end if;
		perform from next.email_mailbox m where m.activity_id = $2 and m.user_id = actor for share;
		if not found then raise check_violation using constraint = 'doc_source_mailbox'; end if;
	end if;
	perform from next.deal_property p where p.deal_id = $1 and p.property_id = any(properties)
		order by p.deal_id, p.property_id for share;
	perform from next.deal_party p where p.deal_id = $1 and p.party_id = any(parties)
		order by p.deal_id, p.party_id, p.role for share;
	if exists (select unnest(properties) except select property_id from next.deal_property where deal_id = $1)
		or exists (select unnest(parties) except select party_id from next.deal_party where deal_id = $1) then
		raise check_violation using constraint = 'doc_source_relationship';
	end if;
end $$;

create or replace function doc_nudge_controls(deal uuid, target text, instant timestamptz, draft uuid, digest text, recipient text)
returns table(paused boolean, ended boolean, snoozed boolean, doc_only boolean, disposition text, matches boolean)
language sql stable security definer set search_path = pg_catalog, next, pg_temp as $$
	with source as (
		select d.owner_user_id as owner, m.activity_id, e.conversation_id
		from next.deal d join next.app_user u on u.id = d.owner_user_id and u.is_account_partner
		left join next.email_mailbox m on m.user_id = u.id and $2 = 'thread:' || m.activity_id
			and exists (select from next.activity_about a where a.deal_id = d.id and a.activity_id = m.activity_id)
		left join next.email e on e.activity_id = m.activity_id
		where d.id = $1 and (u.id = next.knowledge_partner()
			or current_setting('engine.job', true) in ('attention_alerts', 'follow_up_draft')
			or current_setting('engine.job', true) = 'mail_capture'
				and u.id = nullif(current_setting('engine.user_id', true), '')::uuid)
			and (m.activity_id is not null or $2 = 'stalled:' || d.id or exists (
				select from next.critical_date c where c.deal_id = d.id and $2 = 'deadline:' || d.id || ':' || c.id))
	), bound as (
		select j.id from next.reply_draft r join next.doc_judgment_job j
			on j.owner_user_id = r.owner_user_id and j.activity_id = r.email_activity_id
		where r.id = draft and digest is null and recipient is null
			and j.kind = 'follow_up_draft' and j.state = 'answered' and j.result->>'draft_id' = draft::text
			and j.follow_up_deal_id = $1 and $2 = 'thread:' || j.activity_id
			and (j.result ? 'digest' or j.result ? 'recipient')
			and (j.owner_user_id = next.knowledge_partner() or exists (select from source where owner = j.owner_user_id)
				or current_setting('engine.job', true) = 'mail_capture'
					and j.owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid)
	), watches as (
		select distinct on (w.target) w.target, w.paused, w.ended, w.snoozed_until, w.doc_only, w.settings
		from source s join next.doc_watch w on w.owner_user_id = s.owner
		where w.target = $2 or exists (
			select from next.email e join next.email_mailbox m using (activity_id)
			where e.conversation_id = s.conversation_id and m.user_id = s.owner and w.target = 'thread:' || e.activity_id)
		order by w.target, w.ended, w.checked_at desc nulls last, w.id desc
	)
	select coalesce(bool_or(w.paused), false), coalesce(bool_or(w.ended), false),
		coalesce(bool_or(w.snoozed_until > instant or (w.target like 'thread:%' and (w.settings->>'due')::timestamptz > instant)), false),
		coalesce(bool_or(w.doc_only), false),
		case when j.id is null then 'absent' when j.state <> 'answered' then j.state
			when j.result->>'draft_id' is not null then 'drafted'
			when j.result->>'merged_step_id' is not null then 'merged'
			when j.result->>'hold_until' is not null then 'held' else 'none' end,
		(j.state = 'answered' and j.result->>'draft_id' = draft::text and j.result->>'digest' = digest
			and j.result->>'recipient' = recipient) is true or exists (select from bound where id = j.id)
	from source s left join watches w on true
	left join next.doc_judgment_job j on j.owner_user_id = s.owner and j.activity_id = s.activity_id
		and j.follow_up_deal_id = $1 and j.kind = 'follow_up_draft'
	group by j.id
	union all
	select false, false, false, false, 'drafted', true from bound where not exists (select from source)
$$;

-- The producer and release predicate share the same ordered, nullable text tuples.
-- array_to_json emits compact JSON. jsonb::text would change the bytes sortedHash sees.
create or replace function doc_deal_evidence(deal uuid, activity uuid, target text, recipient text) returns json
language plpgsql stable security invoker set search_path = pg_catalog, next, pg_temp as $$
declare
	facts json[];
	calls json[];
begin
	select array[
		array_to_json(array['deal', d.id::text, d.owner_user_id::text, $3, $4]),
		array_to_json(array['version', (select max(id)::text from next.change where table_name = 'deal'
			and record = jsonb_build_object('id', d.id))])
	] into facts from next.deal d where d.id = $1;
	if facts is null then return null; end if;
	if $2 is not null then
		select facts || array_to_json(array['source', a.activity_id::text, c.id::text, e.sender::text,
			encode(sha256(convert_to(coalesce(e.authored, e.body), 'UTF8')), 'hex')])
		into facts from next.activity_about a join next.change c on c.table_name = 'activity_about'
			and c.action = 'insert' and c.record = jsonb_build_object('activity_id', a.activity_id,
				'deal_id', a.deal_id, 'party_id', null, 'property_id', null, 'created_at', a.created_at)
		left join next.email e on e.activity_id = a.activity_id
		where a.deal_id = $1 and a.activity_id = $2 order by c.id desc limit 1;
		if facts is null then return null; end if;
	end if;
	if $3 is null then
		facts := facts || array(
			select array_to_json(array['file', d.id::text, d.version::text, d.sha256, pdf.id::text, p.extraction_id::text])
			from next.email_document m join next.document d on d.id = m.document_id
			left join lateral (
				select x.id from next.document_extraction x where x.document_id = d.id and x.method = 'pdf_text'
				order by x.extracted_at desc, x.id desc limit 1
			) pdf on true
			left join next.document_extraction_projection p on p.source_id = pdf.id
			where m.email_activity_id = $2 and d.deal_id = $1
				and not exists (select from next.document n where n.supersedes_id = d.id)
			order by d.id, p.extraction_id
		) || array(
			select array_to_json(array['report', m.id::text, m.report_hash, m.decision, m.offer_id::text])
			from next.deal_mail_change m where m.deal_id = $1 and m.activity_id = $2 and m.kind = 'offer'
			order by m.id
		) || array(
			select array_to_json(array['offer', o.property_id::text, o.id::text, o.round::text, o.answers_round::text,
				(select max(id)::text from next.change where table_name = 'offer' and record = jsonb_build_object('id', o.id))])
			from next.offer o where o.deal_id = $1 order by o.property_id, o.round, o.id
		) || array_to_json(array['lease'] || coalesce((
			select array[l.id::text, v.id::text, v.version::text, l.property_id::text]
			from next.lease l left join next.current_lease v on v.lease_id = l.id where l.deal_id = $1
		), array[null, null, null, null]::text[]));
		if exists (select from next.activity a where a.id = $2 and a.kind = 'call') then
			if to_regclass('next.call_capture_session') is null then return null; end if;
			execute $call$
				select array_agg(array_to_json(array['call', s.source_session_id::text, s.report_hash,
					e.effect_key, e.kind, e.draft_decision, e.content_hash, e.refusal, e.proposal_id::text,
					p.status, (e.applied is not null)::text, (e.undone_at is not null)::text]) order by e.effect_key collate "C")
				from next.call_capture_session s join next.call_capture_deal d using (source_session_id)
				left join next.call_capture_effect e using (source_session_id, deal_id)
				left join next.proposal p on p.id = e.proposal_id
				where s.activity_id = $2 and d.deal_id = $1 and d.deal_id = any(s.filed_deal_ids)
			$call$ into calls using $1, $2;
			if calls is null then return null; end if;
			facts := facts || calls;
		end if;
	elsif $3 like 'debrief:%' then
		facts := facts || array(
			select array_to_json(array['tour', t.id::text, t.revision::text, s.position::text, s.property_id::text,
				b.party_id::text, b.kind, pe.address::text, dp.role,
				(select max(id)::text from next.change where table_name = 'property' and record = jsonb_build_object('id', s.property_id))])
			from next.tour_plan t join next.tour_stop s on s.tour_plan_id = t.id
			left join next.building_ownership b on b.property_id = s.property_id and b.kind in ('listing_agent','landlord_rep')
				and (b.started_on is null or b.started_on <= t.planned_on) and (b.ended_on is null or b.ended_on >= t.planned_on)
			left join next.party_email pe on pe.party_id = b.party_id and pe.label = 'work'
			left join next.deal_party dp on dp.deal_id = t.deal_id and dp.party_id = b.party_id
			where t.deal_id = $1 and $3 = 'debrief:' || t.id and t.cancelled_at is null and t.completed_activity_id is null
			order by s.position, b.id, pe.is_primary desc, pe.address, dp.role
		);
	else
		facts := facts || array(
			select array_to_json(array['recipient', dp.party_id::text, dp.role, pe.address::text, pe.is_primary::text])
			from next.deal_party dp join next.party_email pe on pe.party_id = dp.party_id
			where dp.deal_id = $1 and dp.role in ('listing_agent','landlord_rep')
			order by dp.party_id, dp.role, pe.address
		) || array(
			select array_to_json(array['date', c.id::text, c.status, to_char(c.due_on, 'YYYY-MM-DD'),
				(select max(id)::text from next.change where table_name = 'critical_date' and record = jsonb_build_object('id', c.id))])
			from next.critical_date c where c.deal_id = $1 and c.status in ('open','proposed')
				and ($3 not like 'deadline:%' or $3 = 'deadline:' || $1 || ':' || c.id)
			order by c.id
		) || array(
			select array_to_json(array['file', d.id::text, d.sha256]) from next.document d
			where d.deal_id = $1 order by d.created_at desc, d.id desc limit 1
		) || array(
			select array_to_json(array['thread', a.id::text]) from next.email e
			join next.email_mailbox m using (activity_id) join next.deal d on d.id = $1 and d.owner_user_id = m.user_id
			join next.activity a on a.id = e.activity_id
			where e.conversation_id = (select conversation_id from next.email where activity_id = $2)
				and e.subject !~* '^\s*(automatic reply|auto[- ]?(reply|response)|autoreply|out of (the )?office|ooo\M|away from (the |my )?office)'
				and left(coalesce(e.authored, e.body), 2000) !~* '\m(i am|i''m|i’m) currently (out of (the )?office|away from (the |my )?(office|desk)|on (vacation|leave|pto))|this is an auto(mated|matic)[- ]?(reply|response|message)'
			order by a.happened_at desc, a.id desc limit 1
		);
		if $3 = 'stalled:' || $1 then
			facts := facts || array_to_json(array['stalled',
				(select max(c.id)::text from next.change c where c.table_name in ('next_step','activity_about','deal_phase_change')
					and (c.record->>'deal_id' = $1::text or c.new_value->>'deal_id' = $1::text
						or c.old_value->>'deal_id' = $1::text)),
				(select a.id::text from next.activity a join next.activity_about l on l.activity_id = a.id
					where l.deal_id = $1 order by a.happened_at desc, a.id desc limit 1),
				(select extract(epoch from max(greatest(created_at, done_at)))::text from next.next_step where deal_id = $1),
				(select extract(epoch from max(happened_at))::text from next.deal_phase_change where deal_id = $1)]);
		end if;
	end if;
	return array_to_json(facts);
end $$;

create or replace function doc_release_matches(copy_id uuid, revision integer, manifest_hash text, claim uuid) returns boolean
language plpgsql stable security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	r next.reply_draft_release;
	frozen_to text;
	wanted uuid;
	source_id uuid;
	basis text;
	target text;
	facts json;
	mail_nudge boolean := false;
begin
	select * into r from next.reply_draft_release x where x.draft_id = copy_id and x.approved_revision = revision
		and x.manifest_sha256 = manifest_hash and x.claim_token = claim and x.outcome = 'pending'
		and x.cancelled_at is null and x.dispatched_at is null and x.review_required_at is null
		and current_setting('engine.job', true) = 'mail_capture'
		and x.mailbox_user_id = nullif(current_setting('engine.user_id', true), '')::uuid;
	if not found then return false; end if;
	frozen_to := r.manifest->>'to';
	select d.deal_id, d.activity_id, d.basis_hash into wanted, source_id, basis
	from next.doc_deal_decision d where d.owner_user_id = r.mailbox_user_id
		and (d.reply_id = r.home_draft_id or d.client_turn_id = r.doc_email_draft_id);
	if found then
		if not exists (
			select from next.email e join next.email_mailbox m using (activity_id)
			where e.activity_id = source_id and m.user_id = r.mailbox_user_id
				and (r.home_draft_id is null or e.sender = frozen_to)
				and not exists (select from next.party_email p join next.app_user u on u.id = p.party_id
					where p.address = e.sender and u.is_account_partner)
		) or exists (select from next.activity_about a where a.activity_id = source_id and a.deal_id <> wanted)
			or exists (select from next.proposal p where p.activity_id = source_id and p.status = 'pending'
				and (p.kind = 'file_to_deal' or p.kind = 'possible_new_deal' and coalesce(p.filing_scope,'deal') <> 'vendor'))
			or exists (select from next.deal_mail_change c where c.activity_id = source_id and c.deal_id = wanted
				and c.kind = 'offer' and c.decision = 'pending')
			or not exists (
				select from next.deal_party p join next.party_email e on e.party_id = p.party_id
				where p.deal_id = wanted and e.address = frozen_to and case when r.home_draft_id is null
					then p.role in ('client','client_contact') else p.role in ('listing_agent','landlord_rep') end
			) then return false; end if;
	elsif r.doc_email_draft_id is not null then
		select n.deal_id, n.target, n.basis_hash into wanted, target, basis from next.doc_nudge_draft n
		where n.owner_user_id = r.mailbox_user_id and n.draft_turn_id = r.doc_email_draft_id;
		if not found then
			if not exists (select from next.doc_debrief_draft b where b.owner_user_id = r.mailbox_user_id
				and b.draft_turn_id = r.doc_email_draft_id) then return true; end if;
			select t.deal_id, 'debrief:' || t.id, s.answer #>> '{undo,post_hash}' into wanted, target, basis
			from next.doc_debrief_draft b join next.doc_turn d on d.id = b.debrief_id and d.owner_user_id = b.owner_user_id
			join next.save_receipt s on s.idempotency_key = d.confirmation_key and s.knowledge_user_id = b.owner_user_id
			join next.tour_plan t on t.id::text = s.answer #>> '{result,tour_id}'
				and t.revision::text = s.answer #>> '{result,tour_revision}' and t.deal_id::text = s.answer #>> '{result,deal_id}'
			where b.owner_user_id = r.mailbox_user_id and b.draft_turn_id = r.doc_email_draft_id
				and b.recipient = frozen_to and t.cancelled_at is null and t.completed_activity_id is null
				and s.answer #>> '{result,kind}' = 'debrief' and s.answer #> '{result,draft_line_ids}' ? b.line_id
				and b.recipient = (select pe.address from next.party_email pe where pe.party_id = b.recipient_party_id
					and pe.label = 'work' order by pe.is_primary desc, pe.address limit 1)
				and exists (select from next.deal_party dp where dp.deal_id = t.deal_id and dp.party_id = b.recipient_party_id)
				and exists (select from next.tour_stop stop join next.building_ownership bo using (property_id)
					where stop.tour_plan_id = t.id and bo.party_id = b.recipient_party_id
						and bo.kind in ('listing_agent','landlord_rep')
						and (bo.started_on is null or bo.started_on <= t.planned_on)
						and (bo.ended_on is null or bo.ended_on >= t.planned_on));
			if not found then return false; end if;
		end if;
	else
		select j.follow_up_deal_id, j.activity_id, j.result->>'digest' into wanted, source_id, basis
		from next.doc_judgment_job j join next.reply_draft d on d.email_activity_id = j.activity_id
			and d.owner_user_id = j.owner_user_id
		where j.kind = 'follow_up_draft' and j.owner_user_id = r.mailbox_user_id and d.id = copy_id
			and (j.result ? 'digest' or j.result ? 'recipient');
		-- Older jobs and independent replies have no decision evidence.
		if not found then return true; end if;
		target := 'thread:' || source_id;
		mail_nudge := true;
	end if;
	if not exists (
		select from next.deal d join next.app_user u on u.id = d.owner_user_id and u.is_account_partner
		join next.deal_state s on s.deal_id = d.id where d.id = wanted and u.id = r.mailbox_user_id
			and s.cohort = 'open' and not s.parked
	) then return false; end if;
	if mail_nudge or target like 'stalled:%' or target like 'deadline:%' then
		if not exists (
			select from next.doc_nudge_controls(wanted, target, statement_timestamp(), copy_id, basis, frozen_to) c
			where not c.paused and not c.ended and not c.snoozed and (not mail_nudge or c.matches)
		) or exists (
			select from next.user_preference p
			cross join lateral (select statement_timestamp() at time zone p.time_zone as local_now) clock
			where p.user_id = r.mailbox_user_id and case
				when p.quiet_from < p.quiet_until and local_now::time >= p.quiet_from and local_now::time < p.quiet_until
					then (local_now::date + p.quiet_until) at time zone p.time_zone
				when p.quiet_from > p.quiet_until and local_now::time >= p.quiet_from
					then (local_now::date + 1 + p.quiet_until) at time zone p.time_zone
				when p.quiet_from > p.quiet_until and local_now::time < p.quiet_until
					then (local_now::date + p.quiet_until) at time zone p.time_zone
			end > statement_timestamp()
		) then return false; end if;
		if mail_nudge then
			if not exists (
				select from next.email e join next.party_email sender on sender.address = e.sender
				where e.activity_id = source_id and sender.party_id = r.mailbox_user_id and e.conversation_id is not null
					and not exists (select from next.email other join next.reply_draft d on d.email_activity_id = other.activity_id
						where other.conversation_id = e.conversation_id and d.owner_user_id = r.mailbox_user_id
							and d.id <> copy_id and d.status in ('pending','approved','failed'))
			) or not exists (
				select from next.email_recipient a left join next.party_email pe on pe.address = a.address
				left join next.deal_party dp on dp.deal_id = wanted and dp.party_id = pe.party_id
				where a.activity_id = source_id and a.kind = 'to'
					and not exists (select from next.app_user u where u.id = pe.party_id and u.is_account_partner)
				having count(*) = 1 and min(a.address::text) = frozen_to and min(dp.role) in ('listing_agent','landlord_rep')
			) then return false; end if;
		elsif not exists (
			select from next.deal_party dp join next.party_email pe on pe.party_id = dp.party_id and pe.label = 'work'
			where dp.deal_id = wanted and dp.role in ('listing_agent','landlord_rep')
			having count(distinct dp.party_id) = 1 and count(distinct pe.address) = 1 and min(pe.address::text) = frozen_to
		) or exists (
			select from next.doc_email_draft other
			where other.owner_user_id = r.mailbox_user_id and other.id <> r.doc_email_draft_id
				and other.target_kind = 'deal' and other.target_id = wanted and other.approval_id is null
				and frozen_to = any(other.recipients)
				and not exists (select from next.doc_nudge_draft b where b.draft_turn_id = other.id)
		) or (target like 'deadline:%' and not exists (select from next.critical_date c where c.deal_id = wanted
			and c.status = 'open' and target = 'deadline:' || wanted || ':' || c.id)) then return false;
		end if;
	end if;
	facts := next.doc_deal_evidence(wanted, source_id, target,
		case when target like 'debrief:%' or target is null then null else frozen_to end);
	return (basis = encode(sha256(convert_to('{"facts":' || facts::text || '}', 'UTF8')), 'hex')) is true;
end $$;

revoke execute on function lock_debrief_ask(uuid), doc_note_has_other_ask(uuid,uuid),
	doc_nudge_controls(uuid,text,timestamptz,uuid,text,text), lock_doc_deal_sources(uuid,uuid,uuid[],uuid[]),
	doc_deal_evidence(uuid,uuid,text,text), doc_release_matches(uuid,integer,text,uuid) from public;
grant execute on function lock_debrief_ask(uuid), doc_note_has_other_ask(uuid,uuid),
	doc_nudge_controls(uuid,text,timestamptz,uuid,text,text), lock_doc_deal_sources(uuid,uuid,uuid[],uuid[]),
	doc_deal_evidence(uuid,uuid,text,text), doc_release_matches(uuid,integer,text,uuid) to engine;

commit;
