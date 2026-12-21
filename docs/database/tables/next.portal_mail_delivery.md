# next.portal_mail_delivery

## Columns

| Name           | Type                     | Default               | Nullable | Children                                                  | Parents                                                   | Comment |
| -------------- | ------------------------ | --------------------- | -------- | --------------------------------------------------------- | --------------------------------------------------------- | ------- |
| attempted_at   | timestamp with time zone | statement_timestamp() | false    |                                                           |                                                           |         |
| created_at     | timestamp with time zone | statement_timestamp() | false    |                                                           |                                                           |         |
| deal_id        | uuid                     |                       | true     |                                                           | [next.deal](next.deal.md)                                 |         |
| email_address  | text                     |                       | false    |                                                           |                                                           |         |
| error_code     | text                     |                       | true     |                                                           |                                                           |         |
| error_detail   | text                     |                       | true     |                                                           |                                                           |         |
| id             | uuid                     | gen_random_uuid()     | false    | [next.portal_mail_delivery](next.portal_mail_delivery.md) |                                                           |         |
| kind           | text                     |                       | false    |                                                           |                                                           |         |
| party_id       | uuid                     |                       | false    |                                                           | [next.party](next.party.md)                               |         |
| retry_of       | uuid                     |                       | true     |                                                           | [next.portal_mail_delivery](next.portal_mail_delivery.md) |         |
| sender_user_id | uuid                     |                       | true     |                                                           | [next.app_user](next.app_user.md)                         |         |
| sent_at        | timestamp with time zone |                       | true     |                                                           |                                                           |         |
| status         | text                     | 'pending'::text       | false    |                                                           |                                                           |         |
| subject_ref    | uuid                     |                       | true     |                                                           |                                                           |         |

## Viewpoints

| Name                                        | Definition                                      |
| ------------------------------------------- | ----------------------------------------------- |
| [Client portal](viewpoint-client-portal.md) | Enrollment, shared records and client activity. |

## Constraints

| Name                                        | Type        | Definition                                                                                                                                                                                              |
| ------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| portal_mail_delivery_attempted_at_not_null  | n           | NOT NULL attempted_at                                                                                                                                                                                   |
| portal_mail_delivery_check                  | CHECK       | CHECK (<br />CASE<br />    WHEN (kind = 'sign_in'::text) THEN (num_nonnulls(deal_id, subject_ref, sender_user_id) = 0)<br />    ELSE (num_nonnulls(deal_id, subject_ref, sender_user_id) = 3)<br />END) |
| portal_mail_delivery_check1                 | CHECK       | CHECK (((retry_of IS NULL) OR (kind <> ALL (ARRAY['invite'::text, 'sign_in'::text]))))                                                                                                                  |
| portal_mail_delivery_check2                 | CHECK       | CHECK (((status = 'sent'::text) = (sent_at IS NOT NULL)))                                                                                                                                               |
| portal_mail_delivery_check3                 | CHECK       | CHECK (<br />CASE<br />    WHEN (status = 'failed'::text) THEN (error_code IS NOT NULL)<br />    ELSE (num_nonnulls(error_code, error_detail) = 0)<br />END)                                            |
| portal_mail_delivery_created_at_not_null    | n           | NOT NULL created_at                                                                                                                                                                                     |
| portal_mail_delivery_deal_id_fkey           | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                                                                                                                                                               |
| portal_mail_delivery_email_address_check    | CHECK       | CHECK ((btrim(email_address) <> ''::text))                                                                                                                                                              |
| portal_mail_delivery_email_address_not_null | n           | NOT NULL email_address                                                                                                                                                                                  |
| portal_mail_delivery_error_detail_check     | CHECK       | CHECK ((char_length(error_detail) <= 200))                                                                                                                                                              |
| portal_mail_delivery_id_not_null            | n           | NOT NULL id                                                                                                                                                                                             |
| portal_mail_delivery_kind_check             | CHECK       | CHECK ((kind = ANY (ARRAY['invite'::text, 'sign_in'::text, 'message'::text, 'website'::text, 'tour'::text, 'file_request'::text, 'file_reupload'::text])))                                              |
| portal_mail_delivery_kind_not_null          | n           | NOT NULL kind                                                                                                                                                                                           |
| portal_mail_delivery_party_id_fkey          | FOREIGN KEY | FOREIGN KEY (party_id) REFERENCES party(id)                                                                                                                                                             |
| portal_mail_delivery_party_id_not_null      | n           | NOT NULL party_id                                                                                                                                                                                       |
| portal_mail_delivery_pkey                   | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                                                        |
| portal_mail_delivery_retry_of_fkey          | FOREIGN KEY | FOREIGN KEY (retry_of) REFERENCES portal_mail_delivery(id)                                                                                                                                              |
| portal_mail_delivery_retry_of_key           | UNIQUE      | UNIQUE (retry_of)                                                                                                                                                                                       |
| portal_mail_delivery_sender_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (sender_user_id) REFERENCES app_user(id)                                                                                                                                                    |
| portal_mail_delivery_status_check           | CHECK       | CHECK ((status = ANY (ARRAY['pending'::text, 'sent'::text, 'failed'::text])))                                                                                                                           |
| portal_mail_delivery_status_not_null        | n           | NOT NULL status                                                                                                                                                                                         |

## Indexes

| Name                                | Definition                                                                                                                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| portal_mail_delivery_contact        | CREATE INDEX portal_mail_delivery_contact ON next.portal_mail_delivery USING btree (party_id, deal_id, attempted_at DESC, id DESC)                                                        |
| portal_mail_delivery_invite_pending | CREATE UNIQUE INDEX portal_mail_delivery_invite_pending ON next.portal_mail_delivery USING btree (deal_id, party_id) WHERE ((kind = 'invite'::text) AND (status = 'pending'::text))       |
| portal_mail_delivery_pkey           | CREATE UNIQUE INDEX portal_mail_delivery_pkey ON next.portal_mail_delivery USING btree (id)                                                                                               |
| portal_mail_delivery_retry_of_key   | CREATE UNIQUE INDEX portal_mail_delivery_retry_of_key ON next.portal_mail_delivery USING btree (retry_of)                                                                                 |
| portal_mail_delivery_subject        | CREATE UNIQUE INDEX portal_mail_delivery_subject ON next.portal_mail_delivery USING btree (deal_id, party_id, kind, subject_ref) WHERE ((retry_of IS NULL) AND (subject_ref IS NOT NULL)) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
