# Schema

The base inquiry migration is `schema/add-marketing-inquiries.sql`. Apply `schema/add-marketing-inquiry-views.sql` and `schema/add-marketing-inquiry-timing-buckets.sql` after the inquiry table exists. Fresh schemas include these changes in `schema/next.sql`. Constraint names are part of the contract: routes map them to refusals and tests assert them. Every table, column and constraint below is new at the [pin](keep-or-drop.md) unless it says otherwise.

## Job

```sql
insert into job (slug, label) values ('marketing_inquiry', 'Marketing inquiries');
```

MI-6 sets `engine.job = 'marketing_inquiry'` and no `engine.user_id`, so every stamped row it writes (`party`, `party_email`, `party_phone`, `party_role`) names the job, as the email lead promotion names its user.

## inquiry_offer

The offers a link can lead to. Reviewed data: rows change only through reviewed SQL, never from the App (D-9).

```sql
create table inquiry_offer (
	slug text primary key check (slug ~ '^[a-z][a-z_]{2,39}$'),
	label text not null unique check (label ~ '^\S(.*\S)?$' and length(label) <= 60),
	-- The one or two sentences the page shows under the label.
	ask text not null check (ask ~ '^\S(.*\S)?$' and length(ask) <= 400),
	active boolean not null default true
);
```

Seed rows (labels final, `ask` wording is the owner's to change in review, Q5). The last three come from `schema/add-marketing-inquiry-offers.sql`, which keeps any offer already present:

| `slug`                 | `label`                               | `ask`                                                                                                                   |
| ---------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `lease_timeline_audit` | `Lease timeline audit`                | `Tell us about your lease and we'll map every date that matters before your renewal window closes.`                     |
| `lease_math_review`    | `Lease math review`                   | `Send us the basics and we'll check the rent, escalations and pass-throughs in your current lease.`                     |
| `own_vs_lease_model`   | `Own-versus-lease model`              | `Tell us about your practice and we'll model what owning would cost against renewing your lease.`                       |
| `site_benchmark`       | `Site benchmark`                      | `Tell us where your practice is and we'll compare your site and rent with nearby options and growing corridors.`        |
| `fl_rent_tax`          | `Florida rent tax check`              | `Send us your recent rent and CAM invoices and we'll check that the repealed Florida rent tax is gone from every line.` |
| `lease_checklist`      | `Healthcare lease and site checklist` | `Tell us where to send it and we'll email the pre-signing lease and site checklist for healthcare practices.`           |

An inactive offer keeps its links and inquiries; its page answers `404` (MI-4).

## tracked_link

```sql
alter table tracked_link add column offer text references inquiry_offer,
	add constraint tracked_link_offer_page
		check (offer is null or destination ~ ('^https://[^/[:space:]]+/inquire/' || code || '$')),
	add constraint tracked_link_code_offer unique (code, offer);
```

`tracked_link_offer_page` makes an offer link's redirect land on its own inquiry page, so the code reaches the page by construction and `/go/:code` stays unchanged (D-2). `tracked_link_code_offer` exists for the foreign key below. No grant of update: links are written once.

## marketing_inquiry

One row per accepted submission. Insert only, except that a party merge repoints `party_id`.

```sql
create table marketing_inquiry (
	-- Issued when the page served the form, so a repeated submit of that form is the same row (D-5).
	id uuid primary key,
	received_at timestamptz not null default now(),
	link_code text not null,
	post_id uuid not null,
	offer text not null,
	name text not null check (name ~ '^\S(.*\S)?$' and length(name) <= 120),
	email email_address,
	phone phone_number,
	practice_name text check (practice_name ~ '^\S(.*\S)?$' and length(practice_name) <= 120),
	city text check (city ~ '^\S(.*\S)?$' and length(city) <= 80),
	timing text check (timing in ('within_12_months', 'twelve_to_24_months', 'twenty_four_to_48_months',
		'over_48_months', 'not_sure', 'one_to_three_years', 'over_three_years')),
	note text check (note ~ '\S' and length(note) <= 2000),
	outcome text not null check (outcome in ('new_lead', 'known_contact', 'needs_review')),
	party_id uuid references party,
	constraint marketing_inquiry_reachable check (num_nonnulls(email, phone) >= 1),
	constraint marketing_inquiry_outcome_names_party check ((outcome = 'needs_review') = (party_id is null)),
	constraint marketing_inquiry_link_for_post foreign key (link_code, post_id) references tracked_link (code, post_id),
	constraint marketing_inquiry_link_for_offer foreign key (link_code, offer) references tracked_link (code, offer)
);

create index marketing_inquiry_party_time on marketing_inquiry (party_id, received_at) where party_id is not null;
create index marketing_inquiry_link_time on marketing_inquiry (link_code, received_at);
```

Triggers:

- **`marketing_inquiry_never_changes`** (before update or delete): refuses every delete, and every update except one that changes only `party_id` from a party in `merged_party` to its `survivor_id` while `engine.merge` names that merge, as `candidate_promotion_stays` allows. `merge_party` already moves every foreign key to `party` from the catalog (`schema/next.sql:4233`), so it needs no edit.
- **`marketing_inquiry_new_lead_attributed`** (deferred constraint trigger, after insert): an `outcome = 'new_lead'` row needs, at commit, its party to have `how_found = 'marketing_post'`, a `lead` role at stage `new` with no owner, and a `marketing_attribution` row with `how = 'tracked_link'` and this row's `link_code` and `post_id`. A `known_contact` row needs its party to exist and is refused if this transaction inserted that party. This is the database form of MI-6's one-transaction rule.

## marketing_inquiry_seen

Partners mark an inquiry seen; the inquiry row itself never changes.

```sql
create table marketing_inquiry_seen (
	inquiry_id uuid primary key references marketing_inquiry,
	seen_by_user_id uuid not null references app_user,
	seen_at timestamptz not null default now()
);
```

## Grants

To `engine`: select on `inquiry_offer`; select and insert on `marketing_inquiry` and `marketing_inquiry_seen`; update (`party_id`) on `marketing_inquiry` (for the merge only, held by the trigger). To `engine_reader`: select on all three. No delete anywhere. Rows added to `party`, `party_email`, `party_phone`, `party_role` and `marketing_attribution` use grants that exist at the pin.

## Inquiry page views

Successful inquiry form and hub GETs append a view. The hub has no tracked-link code. Partners use the human counts in the monthly Scorecard. Older inquiries can have an empty practice type and default to no quarterly brief consent.

## What is never stored

The visitor's IP address, user agent, Turnstile token and form nonce. The rate limit uses a keyed digest of the IP that lives only in the request (D-8).
