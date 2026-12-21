# next.call_capture_session

## Columns

| Name              | Type                     | Default | Nullable | Children                                            | Parents                           | Comment |
| ----------------- | ------------------------ | ------- | -------- | --------------------------------------------------- | --------------------------------- | ------- |
| activity_id       | uuid                     |         | true     |                                                     | [next.activity](next.activity.md) |         |
| candidates_hash   | text                     |         | true     |                                                     |                                   |         |
| claim_hash        | text                     |         | false    |                                                     |                                   |         |
| filed_deal_ids    | uuid[]                   |         | true     |                                                     |                                   |         |
| owner_user_id     | uuid                     |         | false    |                                                     | [next.app_user](next.app_user.md) |         |
| report_hash       | text                     |         | true     |                                                     |                                   |         |
| scope_hash        | text                     |         | false    |                                                     |                                   |         |
| source_session_id | uuid                     |         | false    | [next.call_capture_deal](next.call_capture_deal.md) |                                   |         |
| started_at        | timestamp with time zone |         | false    |                                                     |                                   |         |
| transfer_hash     | text                     |         | true     |                                                     |                                   |         |

## Viewpoints

| Name                              | Definition                                                                  |
| --------------------------------- | --------------------------------------------------------------------------- |
| [Activity](viewpoint-activity.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                            | Type        | Definition                                                     |
| ----------------------------------------------- | ----------- | -------------------------------------------------------------- |
| call_capture_session_activity_id_fkey           | FOREIGN KEY | FOREIGN KEY (activity_id) REFERENCES activity(id)              |
| call_capture_session_activity_id_key            | UNIQUE      | UNIQUE (activity_id)                                           |
| call_capture_session_candidates_hash_check      | CHECK       | CHECK ((candidates_hash ~ '^[a-f0-9]{64}$'::text))             |
| call_capture_session_check                      | CHECK       | CHECK (((transfer_hash IS NULL) = (candidates_hash IS NULL)))  |
| call_capture_session_check1                     | CHECK       | CHECK (((report_hash IS NULL) = (activity_id IS NULL)))        |
| call_capture_session_check2                     | CHECK       | CHECK (((report_hash IS NULL) = (filed_deal_ids IS NULL)))     |
| call_capture_session_check3                     | CHECK       | CHECK (((report_hash IS NULL) OR (transfer_hash IS NOT NULL))) |
| call_capture_session_claim_hash_check           | CHECK       | CHECK ((claim_hash ~ '^[a-f0-9]{64}$'::text))                  |
| call_capture_session_claim_hash_not_null        | n           | NOT NULL claim_hash                                            |
| call_capture_session_owner_user_id_fkey         | FOREIGN KEY | FOREIGN KEY (owner_user_id) REFERENCES app_user(id)            |
| call_capture_session_owner_user_id_not_null     | n           | NOT NULL owner_user_id                                         |
| call_capture_session_pkey                       | PRIMARY KEY | PRIMARY KEY (source_session_id)                                |
| call_capture_session_report_hash_check          | CHECK       | CHECK ((report_hash ~ '^[a-f0-9]{64}$'::text))                 |
| call_capture_session_scope_hash_check           | CHECK       | CHECK ((scope_hash ~ '^[a-f0-9]{64}$'::text))                  |
| call_capture_session_scope_hash_not_null        | n           | NOT NULL scope_hash                                            |
| call_capture_session_source_session_id_not_null | n           | NOT NULL source_session_id                                     |
| call_capture_session_started_at_check           | CHECK       | CHECK (isfinite(started_at))                                   |
| call_capture_session_started_at_not_null        | n           | NOT NULL started_at                                            |
| call_capture_session_transfer_hash_check        | CHECK       | CHECK ((transfer_hash ~ '^[a-f0-9]{64}$'::text))               |

## Indexes

| Name                                 | Definition                                                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| call_capture_session_activity_id_key | CREATE UNIQUE INDEX call_capture_session_activity_id_key ON next.call_capture_session USING btree (activity_id) |
| call_capture_session_pkey            | CREATE UNIQUE INDEX call_capture_session_pkey ON next.call_capture_session USING btree (source_session_id)      |

## Triggers

| Name                                | Definition                                                                                                                                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| call_capture_batch_hashes_immutable | CREATE TRIGGER call_capture_batch_hashes_immutable BEFORE UPDATE OF transfer_hash, candidates_hash ON next.call_capture_session FOR EACH ROW EXECUTE FUNCTION keep_call_capture_batch_hashes() |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
