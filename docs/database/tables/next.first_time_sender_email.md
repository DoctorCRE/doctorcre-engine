# next.first_time_sender_email

## Columns

| Name               | Type                     | Default     | Nullable | Extra Definition                | Children | Parents                           | Comment |
| ------------------ | ------------------------ | ----------- | -------- | ------------------------------- | -------- | --------------------------------- | ------- |
| is_account_partner | boolean                  |             | false    | GENERATED ALWAYS AS true STORED |          | [next.app_user](next.app_user.md) |         |
| mailbox_user_id    | uuid                     |             | false    |                                 |          | [next.app_user](next.app_user.md) |         |
| message_id         | text                     |             | false    |                                 |          |                                   |         |
| preview            | text                     |             | false    |                                 |          |                                   |         |
| received_at        | timestamp with time zone |             | false    |                                 |          |                                   |         |
| recorded_at        | timestamp with time zone | now()       | false    |                                 |          |                                   |         |
| sender             | text                     |             | false    |                                 |          |                                   |         |
| sender_name        | text                     |             | true     |                                 |          |                                   |         |
| state              | text                     | 'new'::text | false    |                                 |          |                                   |         |
| subject            | text                     |             | false    |                                 |          |                                   |         |

## Viewpoints

| Name                        | Definition                                                                  |
| --------------------------- | --------------------------------------------------------------------------- |
| [Email](viewpoint-email.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                            | Type        | Definition                                                                                    |
| --------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------- |
| first_time_sender_email_is_account_partner_not_null             | n           | NOT NULL is_account_partner                                                                   |
| first_time_sender_email_mailbox_user_id_is_account_partner_fkey | FOREIGN KEY | FOREIGN KEY (mailbox_user_id, is_account_partner) REFERENCES app_user(id, is_account_partner) |
| first_time_sender_email_mailbox_user_id_not_null                | n           | NOT NULL mailbox_user_id                                                                      |
| first_time_sender_email_message_id_check                        | CHECK       | CHECK ((message_id ~ '\S'::text))                                                             |
| first_time_sender_email_message_id_not_null                     | n           | NOT NULL message_id                                                                           |
| first_time_sender_email_pkey                                    | PRIMARY KEY | PRIMARY KEY (mailbox_user_id, message_id)                                                     |
| first_time_sender_email_preview_check                           | CHECK       | CHECK ((char_length(preview) <= 280))                                                         |
| first_time_sender_email_preview_not_null                        | n           | NOT NULL preview                                                                              |
| first_time_sender_email_received_at_not_null                    | n           | NOT NULL received_at                                                                          |
| first_time_sender_email_recorded_at_not_null                    | n           | NOT NULL recorded_at                                                                          |
| first_time_sender_email_sender_check                            | CHECK       | CHECK (((sender = lower(btrim(sender))) AND (sender ~~ '%_@_%'::text)))                       |
| first_time_sender_email_sender_not_null                         | n           | NOT NULL sender                                                                               |
| first_time_sender_email_state_check                             | CHECK       | CHECK ((state = ANY (ARRAY['new'::text, 'kept'::text, 'not_ours'::text])))                    |
| first_time_sender_email_state_not_null                          | n           | NOT NULL state                                                                                |
| first_time_sender_email_subject_not_null                        | n           | NOT NULL subject                                                                              |

## Indexes

| Name                             | Definition                                                                                                                 |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| first_time_sender_email_pkey     | CREATE UNIQUE INDEX first_time_sender_email_pkey ON next.first_time_sender_email USING btree (mailbox_user_id, message_id) |
| first_time_sender_email_recorded | CREATE INDEX first_time_sender_email_recorded ON next.first_time_sender_email USING btree (mailbox_user_id, recorded_at)   |
| first_time_sender_email_sender   | CREATE INDEX first_time_sender_email_sender ON next.first_time_sender_email USING btree (mailbox_user_id, sender)          |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
