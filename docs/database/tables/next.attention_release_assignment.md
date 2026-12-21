# next.attention_release_assignment

## Columns

| Name                  | Type                     | Default | Nullable | Extra Definition                | Children | Parents                           | Comment |
| --------------------- | ------------------------ | ------- | -------- | ------------------------------- | -------- | --------------------------------- | ------- |
| is_account_partner    | boolean                  |         | false    | GENERATED ALWAYS AS true STORED |          | [next.app_user](next.app_user.md) |         |
| recipient_id          | uuid                     |         | false    |                                 |          | [next.app_user](next.app_user.md) |         |
| release_at            | timestamp with time zone |         | true     |                                 |          |                                   |         |
| source_id             | uuid                     |         | false    |                                 |          |                                   |         |
| source_kind           | text                     |         | false    |                                 |          |                                   |         |
| tier                  | smallint                 |         | false    |                                 |          |                                   |         |
| unseen_when_immediate | boolean                  | false   | false    |                                 |          |                                   |         |

## Viewpoints

| Name                                            | Definition                                                                  |
| ----------------------------------------------- | --------------------------------------------------------------------------- |
| [Home and calendar](viewpoint-home-calendar.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                            | Type        | Definition                                                                                        |
| --------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------- |
| attention_release_assignment_check                              | CHECK       | CHECK (((release_at IS NULL) OR (isfinite(release_at) AND (source_kind <> 'home_update'::text)))) |
| attention_release_assignment_is_account_partner_not_null        | n           | NOT NULL is_account_partner                                                                       |
| attention_release_assignment_pkey                               | PRIMARY KEY | PRIMARY KEY (recipient_id, source_kind, source_id)                                                |
| attention_release_assignment_recipient_id_is_account_partn_fkey | FOREIGN KEY | FOREIGN KEY (recipient_id, is_account_partner) REFERENCES app_user(id, is_account_partner)        |
| attention_release_assignment_recipient_id_not_null              | n           | NOT NULL recipient_id                                                                             |
| attention_release_assignment_source_id_not_null                 | n           | NOT NULL source_id                                                                                |
| attention_release_assignment_source_kind_check                  | CHECK       | CHECK ((source_kind = ANY (ARRAY['proposal'::text, 'reply_draft'::text, 'home_update'::text])))   |
| attention_release_assignment_source_kind_not_null               | n           | NOT NULL source_kind                                                                              |
| attention_release_assignment_tier_check                         | CHECK       | CHECK ((tier = ANY (ARRAY[1, 2])))                                                                |
| attention_release_assignment_tier_not_null                      | n           | NOT NULL tier                                                                                     |
| attention_release_assignment_unseen_when_immediate_not_null     | n           | NOT NULL unseen_when_immediate                                                                    |

## Indexes

| Name                              | Definition                                                                                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| attention_release_assignment_pkey | CREATE UNIQUE INDEX attention_release_assignment_pkey ON next.attention_release_assignment USING btree (recipient_id, source_kind, source_id)    |
| attention_release_window          | CREATE INDEX attention_release_window ON next.attention_release_assignment USING btree (recipient_id, release_at) WHERE (release_at IS NOT NULL) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
