# next.lead_opportunity_review

## Description

A partner-reviewed qualification or trial classification of one recorded activity.

## Columns

| Name                      | Type                     | Default               | Nullable | Extra Definition                                                                                                                             | Children | Parents                                               | Comment |
| ------------------------- | ------------------------ | --------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------- | ------- |
| activity_id               | uuid                     |                       | false    |                                                                                                                                              |          |                                                       |         |
| arm                       | text                     |                       | true     |                                                                                                                                              |          |                                                       |         |
| delivered_send_id         | uuid                     |                       | true     | GENERATED ALWAYS AS <br />CASE<br />    WHEN (review_kind = 'trial'::text) THEN activity_id<br />    ELSE NULL::uuid<br />END STORED         |          | [next.lead_outreach_send](next.lead_outreach_send.md) |         |
| evidence_on               | date                     |                       | false    |                                                                                                                                              |          |                                                       |         |
| party_id                  | uuid                     |                       | false    |                                                                                                                                              |          | [next.party](next.party.md)                           |         |
| qualification_activity_id | uuid                     |                       | true     | GENERATED ALWAYS AS <br />CASE<br />    WHEN (review_kind = 'qualification'::text) THEN activity_id<br />    ELSE NULL::uuid<br />END STORED |          | [next.activity](next.activity.md)                     |         |
| reason                    | text                     |                       | true     |                                                                                                                                              |          |                                                       |         |
| review_kind               | text                     |                       | false    |                                                                                                                                              |          |                                                       |         |
| reviewed_at               | timestamp with time zone | statement_timestamp() | false    |                                                                                                                                              |          |                                                       |         |
| reviewer_id               | uuid                     |                       | false    |                                                                                                                                              |          | [next.app_user](next.app_user.md)                     |         |
| reviewer_is_partner       | boolean                  |                       | true     | GENERATED ALWAYS AS true STORED                                                                                                              |          | [next.app_user](next.app_user.md)                     |         |
| timing                    | text                     |                       | true     |                                                                                                                                              |          |                                                       |         |

## Viewpoints

| Name                        | Definition                                                                  |
| --------------------------- | --------------------------------------------------------------------------- |
| [Leads](viewpoint-leads.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                         | Type        | Definition                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| lead_opportunity_review_activity_id_not_null                 | n           | NOT NULL activity_id                                                                                                                                                                                                                                                                                    |
| lead_opportunity_review_arm_check                            | CHECK       | CHECK ((arm = ANY (ARRAY['Consultation'::text, 'Startup budget'::text, 'Own-versus-lease model'::text, 'Lease timeline audit'::text, 'Second-location comparison'::text, 'Handoff checklist'::text, 'Relocation market brief'::text, 'Opening timeline and budget'::text, 'Lease math review'::text]))) |
| lead_opportunity_review_classification                       | CHECK       | CHECK ((((review_kind = 'qualification'::text) AND (reason IS NOT NULL) AND (arm IS NULL) AND (timing IS NULL)) OR ((review_kind = 'trial'::text) AND (reason IS NULL) AND (arm IS NOT NULL) AND (timing IS NOT NULL))))                                                                                |
| lead_opportunity_review_delivered_send_id_fkey               | FOREIGN KEY | FOREIGN KEY (delivered_send_id) REFERENCES lead_outreach_send(id)                                                                                                                                                                                                                                       |
| lead_opportunity_review_evidence_on_check                    | CHECK       | CHECK (isfinite(evidence_on))                                                                                                                                                                                                                                                                           |
| lead_opportunity_review_evidence_on_not_null                 | n           | NOT NULL evidence_on                                                                                                                                                                                                                                                                                    |
| lead_opportunity_review_party_id_fkey                        | FOREIGN KEY | FOREIGN KEY (party_id) REFERENCES party(id)                                                                                                                                                                                                                                                             |
| lead_opportunity_review_party_id_not_null                    | n           | NOT NULL party_id                                                                                                                                                                                                                                                                                       |
| lead_opportunity_review_pkey                                 | PRIMARY KEY | PRIMARY KEY (activity_id, review_kind)                                                                                                                                                                                                                                                                  |
| lead_opportunity_review_qualification_activity_id_fkey       | FOREIGN KEY | FOREIGN KEY (qualification_activity_id) REFERENCES activity(id)                                                                                                                                                                                                                                         |
| lead_opportunity_review_reason_check                         | CHECK       | CHECK ((reason ~ '\S'::text))                                                                                                                                                                                                                                                                           |
| lead_opportunity_review_review_kind_check                    | CHECK       | CHECK ((review_kind = ANY (ARRAY['qualification'::text, 'trial'::text])))                                                                                                                                                                                                                               |
| lead_opportunity_review_review_kind_not_null                 | n           | NOT NULL review_kind                                                                                                                                                                                                                                                                                    |
| lead_opportunity_review_reviewed_at_not_null                 | n           | NOT NULL reviewed_at                                                                                                                                                                                                                                                                                    |
| lead_opportunity_review_reviewer_id_not_null                 | n           | NOT NULL reviewer_id                                                                                                                                                                                                                                                                                    |
| lead_opportunity_review_reviewer_id_reviewer_is_partner_fkey | FOREIGN KEY | FOREIGN KEY (reviewer_id, reviewer_is_partner) REFERENCES app_user(id, is_account_partner)                                                                                                                                                                                                              |
| lead_opportunity_review_timing_check                         | CHECK       | CHECK ((timing = ANY (ARRAY['confirmed'::text, 'possible'::text, 'unknown'::text])))                                                                                                                                                                                                                    |

## Indexes

| Name                          | Definition                                                                                                              |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| lead_opportunity_review_party | CREATE INDEX lead_opportunity_review_party ON next.lead_opportunity_review USING btree (party_id)                       |
| lead_opportunity_review_pkey  | CREATE UNIQUE INDEX lead_opportunity_review_pkey ON next.lead_opportunity_review USING btree (activity_id, review_kind) |

## Triggers

| Name                      | Definition                                                                                                                                                       |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| opportunity_review_source | CREATE TRIGGER opportunity_review_source BEFORE INSERT OR UPDATE ON next.lead_opportunity_review FOR EACH ROW EXECUTE FUNCTION check_opportunity_review_source() |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
