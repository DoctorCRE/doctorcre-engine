# next.deal_mail_change

## Columns

| Name         | Type                     | Default           | Nullable | Children | Parents                                               | Comment |
| ------------ | ------------------------ | ----------------- | -------- | -------- | ----------------------------------------------------- | ------- |
| activity_id  | uuid                     |                   | false    |          | [next.email](next.email.md)                           |         |
| created_at   | timestamp with time zone | now()             | false    |          |                                                       |         |
| deal_id      | uuid                     |                   | false    |          | [next.deal](next.deal.md) [next.offer](next.offer.md) |         |
| decided_at   | timestamp with time zone |                   | true     |          |                                                       |         |
| decided_by   | uuid                     |                   | true     |          | [next.app_user](next.app_user.md)                     |         |
| decision     | text                     |                   | false    |          |                                                       |         |
| evidence     | text                     |                   | false    |          |                                                       |         |
| id           | uuid                     | gen_random_uuid() | false    |          |                                                       |         |
| kind         | text                     |                   | false    |          |                                                       |         |
| offer_id     | uuid                     |                   | true     |          | [next.offer](next.offer.md)                           |         |
| original     | jsonb                    |                   | true     |          |                                                       |         |
| report       | jsonb                    |                   | false    |          |                                                       |         |
| report_hash  | text                     |                   | false    |          |                                                       |         |
| tour_plan_id | uuid                     |                   | true     |          | [next.tour_plan](next.tour_plan.md)                   |         |

## Viewpoints

| Name                          | Definition                                                                  |
| ----------------------------- | --------------------------------------------------------------------------- |
| [Offers](viewpoint-offers.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                      | Type        | Definition                                                                                                                                                                                                                         |
| --------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| deal_mail_change_activity_id_fkey                         | FOREIGN KEY | FOREIGN KEY (activity_id) REFERENCES email(activity_id)                                                                                                                                                                            |
| deal_mail_change_activity_id_not_null                     | n           | NOT NULL activity_id                                                                                                                                                                                                               |
| deal_mail_change_check                                    | CHECK       | CHECK ((num_nonnulls(decided_at, decided_by) =<br />CASE<br />    WHEN (decision = ANY (ARRAY['pending'::text, 'filed'::text, 'duplicate'::text])) THEN 0<br />    ELSE 2<br />END))                                               |
| deal_mail_change_check1                                   | CHECK       | CHECK (<br />CASE<br />    WHEN (kind = 'offer'::text) THEN ((tour_plan_id IS NULL) AND (decision <> ALL (ARRAY['replace'::text, 'separate'::text])))<br />    ELSE ((offer_id IS NULL) AND (decision <> 'round'::text))<br />END) |
| deal_mail_change_check2                                   | CHECK       | CHECK ((num_nonnulls(offer_id, tour_plan_id) =<br />CASE<br />    WHEN (decision = ANY (ARRAY['pending'::text, 'dismiss'::text])) THEN 0<br />    ELSE 1<br />END))                                                                |
| deal_mail_change_created_at_not_null                      | n           | NOT NULL created_at                                                                                                                                                                                                                |
| deal_mail_change_deal_id_activity_id_kind_report_hash_key | UNIQUE      | UNIQUE (deal_id, activity_id, kind, report_hash)                                                                                                                                                                                   |
| deal_mail_change_deal_id_fkey                             | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                                                                                                                                                                                          |
| deal_mail_change_deal_id_not_null                         | n           | NOT NULL deal_id                                                                                                                                                                                                                   |
| deal_mail_change_decided_by_fkey                          | FOREIGN KEY | FOREIGN KEY (decided_by) REFERENCES app_user(id)                                                                                                                                                                                   |
| deal_mail_change_decision_check                           | CHECK       | CHECK ((decision = ANY (ARRAY['pending'::text, 'filed'::text, 'duplicate'::text, 'dismiss'::text, 'round'::text, 'replace'::text, 'separate'::text])))                                                                             |
| deal_mail_change_decision_not_null                        | n           | NOT NULL decision                                                                                                                                                                                                                  |
| deal_mail_change_evidence_check                           | CHECK       | CHECK (((length(evidence) >= 10) AND (length(evidence) <= 2000)))                                                                                                                                                                  |
| deal_mail_change_evidence_not_null                        | n           | NOT NULL evidence                                                                                                                                                                                                                  |
| deal_mail_change_id_not_null                              | n           | NOT NULL id                                                                                                                                                                                                                        |
| deal_mail_change_kind_check                               | CHECK       | CHECK ((kind = ANY (ARRAY['offer'::text, 'tour'::text])))                                                                                                                                                                          |
| deal_mail_change_kind_not_null                            | n           | NOT NULL kind                                                                                                                                                                                                                      |
| deal_mail_change_offer_id_deal_id_fkey                    | FOREIGN KEY | FOREIGN KEY (offer_id, deal_id) REFERENCES offer(id, deal_id)                                                                                                                                                                      |
| deal_mail_change_original_check                           | CHECK       | CHECK ((jsonb_typeof(original) = 'object'::text))                                                                                                                                                                                  |
| deal_mail_change_pkey                                     | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                                                                                   |
| deal_mail_change_report_check                             | CHECK       | CHECK ((jsonb_typeof(report) = 'object'::text))                                                                                                                                                                                    |
| deal_mail_change_report_hash_check                        | CHECK       | CHECK ((report_hash ~ '^[0-9a-f]{64}$'::text))                                                                                                                                                                                     |
| deal_mail_change_report_hash_not_null                     | n           | NOT NULL report_hash                                                                                                                                                                                                               |
| deal_mail_change_report_not_null                          | n           | NOT NULL report                                                                                                                                                                                                                    |
| deal_mail_change_tour_plan_id_fkey                        | FOREIGN KEY | FOREIGN KEY (tour_plan_id) REFERENCES tour_plan(id)                                                                                                                                                                                |

## Indexes

| Name                                                      | Definition                                                                                                                                                   |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| deal_mail_change_deal_id_activity_id_kind_report_hash_key | CREATE UNIQUE INDEX deal_mail_change_deal_id_activity_id_kind_report_hash_key ON next.deal_mail_change USING btree (deal_id, activity_id, kind, report_hash) |
| deal_mail_change_pending                                  | CREATE INDEX deal_mail_change_pending ON next.deal_mail_change USING btree (deal_id, created_at) WHERE (decision = 'pending'::text)                          |
| deal_mail_change_pkey                                     | CREATE UNIQUE INDEX deal_mail_change_pkey ON next.deal_mail_change USING btree (id)                                                                          |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
