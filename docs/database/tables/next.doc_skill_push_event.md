# next.doc_skill_push_event

## Columns

| Name                | Type                     | Default | Nullable | Children | Parents                                 | Comment |
| ------------------- | ------------------------ | ------- | -------- | -------- | --------------------------------------- | ------- |
| event_key           | uuid                     |         | false    |          | [next.home_update](next.home_update.md) |         |
| reserved_at         | timestamp with time zone |         | true     |          |                                         |         |
| sweep_deliver_after | timestamp with time zone |         | true     |          |                                         |         |
| sweep_exempt        | boolean                  | false   | false    |          |                                         |         |
| sweep_window_at     | timestamp with time zone |         | true     |          |                                         |         |
| user_id             | uuid                     |         | false    |          | [next.home_update](next.home_update.md) |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                        | Type        | Definition                                                                                                                                                                                                                                                                           |
| ------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| doc_skill_push_event_event_key_not_null     | n           | NOT NULL event_key                                                                                                                                                                                                                                                                   |
| doc_skill_push_event_pkey                   | PRIMARY KEY | PRIMARY KEY (user_id, event_key)                                                                                                                                                                                                                                                     |
| doc_skill_push_event_sweep_exempt_not_null  | n           | NOT NULL sweep_exempt                                                                                                                                                                                                                                                                |
| doc_skill_push_event_sweep_window           | CHECK       | CHECK ((((sweep_window_at IS NULL) AND (sweep_deliver_after IS NULL)) OR ((NOT sweep_exempt) AND (sweep_window_at IS NOT NULL) AND (sweep_deliver_after IS NOT NULL) AND isfinite(sweep_window_at) AND isfinite(sweep_deliver_after) AND (sweep_deliver_after >= sweep_window_at)))) |
| doc_skill_push_event_user_id_event_key_fkey | FOREIGN KEY | FOREIGN KEY (user_id, event_key) REFERENCES home_update(user_id, event_key) ON DELETE CASCADE                                                                                                                                                                                        |
| doc_skill_push_event_user_id_not_null       | n           | NOT NULL user_id                                                                                                                                                                                                                                                                     |

## Indexes

| Name                               | Definition                                                                                                                                                                                               |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| doc_skill_push_event_pending       | CREATE INDEX doc_skill_push_event_pending ON next.doc_skill_push_event USING btree (user_id, event_key) WHERE (reserved_at IS NULL)                                                                      |
| doc_skill_push_event_pkey          | CREATE UNIQUE INDEX doc_skill_push_event_pkey ON next.doc_skill_push_event USING btree (user_id, event_key)                                                                                              |
| doc_skill_push_event_sweep_pending | CREATE INDEX doc_skill_push_event_sweep_pending ON next.doc_skill_push_event USING btree (user_id, sweep_window_at, sweep_deliver_after) WHERE ((sweep_window_at IS NOT NULL) AND (reserved_at IS NULL)) |

## Triggers

| Name                       | Definition                                                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| keep_doc_push_sweep_window | CREATE TRIGGER keep_doc_push_sweep_window BEFORE UPDATE ON next.doc_skill_push_event FOR EACH ROW EXECUTE FUNCTION keep_doc_push_sweep_window() |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
