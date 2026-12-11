# next.marketing_inquiry

## Columns

| Name                | Type                     | Default | Nullable | Children                                                      | Parents                                   | Comment |
| ------------------- | ------------------------ | ------- | -------- | ------------------------------------------------------------- | ----------------------------------------- | ------- |
| brief_opt_in        | boolean                  | false   | false    |                                                               |                                           |         |
| city                | text                     |         | true     |                                                               |                                           |         |
| email               | email_address            |         | true     |                                                               |                                           |         |
| heard_about         | text                     |         | true     |                                                               |                                           |         |
| id                  | uuid                     |         | false    | [next.marketing_inquiry_seen](next.marketing_inquiry_seen.md) |                                           |         |
| link_code           | text                     |         | false    |                                                               | [next.tracked_link](next.tracked_link.md) |         |
| name                | text                     |         | false    |                                                               |                                           |         |
| note                | text                     |         | true     |                                                               |                                           |         |
| offer               | text                     |         | false    |                                                               | [next.tracked_link](next.tracked_link.md) |         |
| outcome             | text                     |         | false    |                                                               |                                           |         |
| party_id            | uuid                     |         | true     |                                                               | [next.party](next.party.md)               |         |
| phone               | phone_number             |         | true     |                                                               |                                           |         |
| post_id             | uuid                     |         | false    |                                                               | [next.tracked_link](next.tracked_link.md) |         |
| practice_name       | text                     |         | true     |                                                               |                                           |         |
| practice_type       | text                     |         | true     |                                                               |                                           |         |
| received_at         | timestamp with time zone | now()   | false    |                                                               |                                           |         |
| sms_consent_version | text                     |         | true     |                                                               |                                           |         |
| sms_opt_in          | boolean                  | false   | false    |                                                               |                                           |         |
| sms_opt_in_at       | timestamp with time zone |         | true     |                                                               |                                           |         |
| sms_opt_in_route    | text                     |         | true     |                                                               |                                           |         |
| timing              | text                     |         | true     |                                                               |                                           |         |

## Viewpoints

| Name                                              | Definition                                                                  |
| ------------------------------------------------- | --------------------------------------------------------------------------- |
| [Marketing review](viewpoint-marketing-review.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                    | Type        | Definition                                                                                                                                                                                                                                         |
| --------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| marketing_inquiry_brief_opt_in_not_null | n           | NOT NULL brief_opt_in                                                                                                                                                                                                                              |
| marketing_inquiry_city_check            | CHECK       | CHECK (((city ~ '^\S(.*\S)?$'::text) AND (length(city) <= 80)))                                                                                                                                                                                    |
| marketing_inquiry_id_not_null           | n           | NOT NULL id                                                                                                                                                                                                                                        |
| marketing_inquiry_link_code_not_null    | n           | NOT NULL link_code                                                                                                                                                                                                                                 |
| marketing_inquiry_link_for_offer        | FOREIGN KEY | FOREIGN KEY (link_code, offer) REFERENCES tracked_link(code, offer)                                                                                                                                                                                |
| marketing_inquiry_link_for_post         | FOREIGN KEY | FOREIGN KEY (link_code, post_id) REFERENCES tracked_link(code, post_id)                                                                                                                                                                            |
| marketing_inquiry_name_check            | CHECK       | CHECK (((name ~ '^\S(.*\S)?$'::text) AND (length(name) <= 120)))                                                                                                                                                                                   |
| marketing_inquiry_name_not_null         | n           | NOT NULL name                                                                                                                                                                                                                                      |
| marketing_inquiry_new_lead_attributed   | TRIGGER     | CREATE CONSTRAINT TRIGGER marketing_inquiry_new_lead_attributed AFTER INSERT ON next.marketing_inquiry DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.party_id IS NOT NULL)) EXECUTE FUNCTION marketing_inquiry_new_lead_attributed()       |
| marketing_inquiry_note_check            | CHECK       | CHECK (((note ~ '\S'::text) AND (length(note) <= 2000)))                                                                                                                                                                                           |
| marketing_inquiry_offer_not_null        | n           | NOT NULL offer                                                                                                                                                                                                                                     |
| marketing_inquiry_outcome_check         | CHECK       | CHECK ((outcome = ANY (ARRAY['new_lead'::text, 'known_contact'::text, 'needs_review'::text])))                                                                                                                                                     |
| marketing_inquiry_outcome_names_party   | CHECK       | CHECK (((outcome = 'needs_review'::text) = (party_id IS NULL)))                                                                                                                                                                                    |
| marketing_inquiry_outcome_not_null      | n           | NOT NULL outcome                                                                                                                                                                                                                                   |
| marketing_inquiry_party_id_fkey         | FOREIGN KEY | FOREIGN KEY (party_id) REFERENCES party(id)                                                                                                                                                                                                        |
| marketing_inquiry_pkey                  | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                                                                                                   |
| marketing_inquiry_post_id_not_null      | n           | NOT NULL post_id                                                                                                                                                                                                                                   |
| marketing_inquiry_practice_name_check   | CHECK       | CHECK (((practice_name ~ '^\S(.*\S)?$'::text) AND (length(practice_name) <= 120)))                                                                                                                                                                 |
| marketing_inquiry_practice_type_check   | CHECK       | CHECK ((practice_type = ANY (ARRAY['dental'::text, 'medical'::text, 'veterinary'::text, 'optometry'::text, 'physical_therapy'::text, 'other'::text])))                                                                                             |
| marketing_inquiry_reachable             | CHECK       | CHECK ((num_nonnulls(email, phone) >= 1))                                                                                                                                                                                                          |
| marketing_inquiry_received_at_not_null  | n           | NOT NULL received_at                                                                                                                                                                                                                               |
| marketing_inquiry_sms_consent_complete  | CHECK       | CHECK ((((NOT sms_opt_in) AND (sms_opt_in_at IS NULL) AND (sms_opt_in_route IS NULL) AND (sms_consent_version IS NULL)) OR (sms_opt_in AND (sms_opt_in_at IS NOT NULL) AND (sms_opt_in_route IS NOT NULL) AND (sms_consent_version IS NOT NULL)))) |
| marketing_inquiry_sms_opt_in_not_null   | n           | NOT NULL sms_opt_in                                                                                                                                                                                                                                |
| marketing_inquiry_timing_check          | CHECK       | CHECK ((timing = ANY (ARRAY['within_12_months'::text, 'twelve_to_24_months'::text, 'twenty_four_to_48_months'::text, 'over_48_months'::text, 'not_sure'::text, 'one_to_three_years'::text, 'over_three_years'::text])))                            |

## Indexes

| Name                         | Definition                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| marketing_inquiry_link_time  | CREATE INDEX marketing_inquiry_link_time ON next.marketing_inquiry USING btree (link_code, received_at)                              |
| marketing_inquiry_party_time | CREATE INDEX marketing_inquiry_party_time ON next.marketing_inquiry USING btree (party_id, received_at) WHERE (party_id IS NOT NULL) |
| marketing_inquiry_pkey       | CREATE UNIQUE INDEX marketing_inquiry_pkey ON next.marketing_inquiry USING btree (id)                                                |

## Triggers

| Name                                  | Definition                                                                                                                                                                                                                                   |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| marketing_inquiry_never_changes       | CREATE TRIGGER marketing_inquiry_never_changes BEFORE DELETE OR UPDATE ON next.marketing_inquiry FOR EACH ROW EXECUTE FUNCTION marketing_inquiry_never_changes()                                                                             |
| marketing_inquiry_new_lead_attributed | CREATE CONSTRAINT TRIGGER marketing_inquiry_new_lead_attributed AFTER INSERT ON next.marketing_inquiry DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.party_id IS NOT NULL)) EXECUTE FUNCTION marketing_inquiry_new_lead_attributed() |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
