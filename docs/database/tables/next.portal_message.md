# next.portal_message

## Columns

| Name            | Type                     | Default               | Nullable | Children                                                    | Parents                           | Comment |
| --------------- | ------------------------ | --------------------- | -------- | ----------------------------------------------------------- | --------------------------------- | ------- |
| activity_id     | uuid                     |                       | false    |                                                             | [next.activity](next.activity.md) |         |
| author_party_id | uuid                     |                       | true     |                                                             | [next.party](next.party.md)       |         |
| author_user_id  | uuid                     |                       | true     |                                                             | [next.app_user](next.app_user.md) |         |
| body            | text                     |                       | false    |                                                             |                                   |         |
| deal_id         | uuid                     |                       | false    |                                                             | [next.deal](next.deal.md)         |         |
| id              | uuid                     | gen_random_uuid()     | false    | [next.portal_message_notice](next.portal_message_notice.md) |                                   |         |
| idempotency_key | uuid                     |                       | true     |                                                             |                                   |         |
| sent_at         | timestamp with time zone | statement_timestamp() | false    |                                                             |                                   |         |

## Viewpoints

| Name                                        | Definition                                      |
| ------------------------------------------- | ----------------------------------------------- |
| [Client portal](viewpoint-client-portal.md) | Enrollment, shared records and client activity. |

## Constraints

| Name                                                       | Type        | Definition                                                              |
| ---------------------------------------------------------- | ----------- | ----------------------------------------------------------------------- |
| portal_message_activity_id_fkey                            | FOREIGN KEY | FOREIGN KEY (activity_id) REFERENCES activity(id)                       |
| portal_message_activity_id_key                             | UNIQUE      | UNIQUE (activity_id)                                                    |
| portal_message_activity_id_not_null                        | n           | NOT NULL activity_id                                                    |
| portal_message_author_party_id_fkey                        | FOREIGN KEY | FOREIGN KEY (author_party_id) REFERENCES party(id)                      |
| portal_message_author_user_id_fkey                         | FOREIGN KEY | FOREIGN KEY (author_user_id) REFERENCES app_user(id)                    |
| portal_message_body_check                                  | CHECK       | CHECK ((body ~ '\S'::text))                                             |
| portal_message_body_not_null                               | n           | NOT NULL body                                                           |
| portal_message_check                                       | CHECK       | CHECK ((num_nonnulls(author_party_id, author_user_id) = 1))             |
| portal_message_check1                                      | CHECK       | CHECK (((author_party_id IS NOT NULL) = (idempotency_key IS NOT NULL))) |
| portal_message_deal_id_author_party_id_idempotency_key_key | UNIQUE      | UNIQUE (deal_id, author_party_id, idempotency_key)                      |
| portal_message_deal_id_fkey                                | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                               |
| portal_message_deal_id_not_null                            | n           | NOT NULL deal_id                                                        |
| portal_message_id_not_null                                 | n           | NOT NULL id                                                             |
| portal_message_pkey                                        | PRIMARY KEY | PRIMARY KEY (id)                                                        |
| portal_message_sent_at_not_null                            | n           | NOT NULL sent_at                                                        |

## Indexes

| Name                                                       | Definition                                                                                                                                                    |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| portal_message_activity_id_key                             | CREATE UNIQUE INDEX portal_message_activity_id_key ON next.portal_message USING btree (activity_id)                                                           |
| portal_message_deal_id_author_party_id_idempotency_key_key | CREATE UNIQUE INDEX portal_message_deal_id_author_party_id_idempotency_key_key ON next.portal_message USING btree (deal_id, author_party_id, idempotency_key) |
| portal_message_pkey                                        | CREATE UNIQUE INDEX portal_message_pkey ON next.portal_message USING btree (id)                                                                               |
| portal_message_thread                                      | CREATE INDEX portal_message_thread ON next.portal_message USING btree (deal_id, sent_at, id)                                                                  |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
