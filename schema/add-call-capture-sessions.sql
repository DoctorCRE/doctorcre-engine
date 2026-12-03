begin;
set local lock_timeout = '5s';
set local search_path = next, pg_temp;

create table if not exists call_capture_session (
	source_session_id uuid primary key,
	owner_user_id uuid not null references app_user,
	claim_hash text not null check (claim_hash ~ '^[a-f0-9]{64}$'),
	scope_hash text not null check (scope_hash ~ '^[a-f0-9]{64}$'),
	started_at timestamptz not null check (isfinite(started_at)),
	transfer_hash text check (transfer_hash ~ '^[a-f0-9]{64}$'),
	candidates_hash text check (candidates_hash ~ '^[a-f0-9]{64}$'),
	report_hash text check (report_hash ~ '^[a-f0-9]{64}$'),
	activity_id uuid unique references activity,
	filed_deal_ids uuid[],
	check ((transfer_hash is null) = (candidates_hash is null)),
	check ((report_hash is null) = (activity_id is null)),
	check ((report_hash is null) = (filed_deal_ids is null)),
	check (report_hash is null or transfer_hash is not null)
);

create table if not exists call_capture_deal (
	source_session_id uuid not null references call_capture_session,
	deal_id uuid not null,
	primary key (source_session_id, deal_id)
);

create table if not exists call_capture_recipient (
	source_session_id uuid not null,
	deal_id uuid not null,
	party_id uuid not null,
	email text not null,
	primary key (source_session_id, deal_id, party_id),
	foreign key (source_session_id, deal_id) references call_capture_deal
);

create table if not exists call_capture_effect (
	source_session_id uuid not null,
	effect_key text not null check (effect_key ~ '^[a-zA-Z0-9_:-]{1,100}$'),
	deal_id uuid not null,
	kind text not null check (kind in ('log_call', 'next_step', 'phase_move', 'email_draft')),
	payload jsonb not null check (jsonb_typeof(payload) = 'object'),
	recipient_party_id uuid,
	content_hash text check (content_hash ~ '^[a-f0-9]{64}$'),
	draft_decision text check (draft_decision in ('approved', 'dismissed')),
	proposal_id uuid references proposal,
	applied jsonb check (jsonb_typeof(applied) = 'object'),
	refusal text,
	undone_at timestamptz,
	check (undone_at is null or applied is not null),
	primary key (source_session_id, effect_key),
	foreign key (source_session_id, deal_id) references call_capture_deal,
	foreign key (source_session_id, deal_id, recipient_party_id) references call_capture_recipient,
	check ((kind = 'email_draft') = (recipient_party_id is not null)),
	check ((kind = 'email_draft') = (content_hash is not null)),
	check (kind = 'email_draft' or draft_decision is null),
	check (kind <> 'email_draft' or num_nonnulls(proposal_id, applied) = 0),
	check (num_nonnulls(proposal_id, applied, refusal) <= 1)
);

create or replace function keep_call_capture_batch_hashes() returns trigger
language plpgsql as $$
begin
	if old.transfer_hash is not null and
		(new.transfer_hash, new.candidates_hash) is distinct from (old.transfer_hash, old.candidates_hash) then
		raise check_violation using constraint = 'call_capture_batch_hashes_immutable',
			message = 'a call capture batch can only be set once';
	end if;
	return new;
end $$;

create or replace trigger call_capture_batch_hashes_immutable
	before update of transfer_hash, candidates_hash on call_capture_session
	for each row execute function keep_call_capture_batch_hashes();

grant select, insert on call_capture_session, call_capture_deal, call_capture_recipient, call_capture_effect to engine;
grant update (transfer_hash, candidates_hash, report_hash, activity_id, filed_deal_ids) on call_capture_session to engine;
grant update (proposal_id, applied, refusal, draft_decision, undone_at) on call_capture_effect to engine;

commit;
