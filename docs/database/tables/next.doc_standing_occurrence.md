# next.doc_standing_occurrence

## Columns

| Name                   | Type                     | Default           | Nullable | Children | Parents                                                                                                                               | Comment |
| ---------------------- | ------------------------ | ----------------- | -------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| conversation_id        | uuid                     |                   | true     |          | [next.doc_conversation](next.doc_conversation.md)                                                                                     |         |
| finished_at            | timestamp with time zone |                   | true     |          |                                                                                                                                       |         |
| id                     | uuid                     | gen_random_uuid() | false    |          |                                                                                                                                       |         |
| instruction            | text                     |                   | false    |          |                                                                                                                                       |         |
| job_id                 | uuid                     |                   | false    |          | [next.doc_standing_job](next.doc_standing_job.md)                                                                                     |         |
| job_version            | integer                  |                   | false    |          |                                                                                                                                       |         |
| manual_key             | uuid                     |                   | true     |          |                                                                                                                                       |         |
| owner_user_id          | uuid                     |                   | false    |          | [next.doc_conversation](next.doc_conversation.md) [next.doc_standing_job](next.doc_standing_job.md) [next.doc_turn](next.doc_turn.md) |         |
| queued_at              | timestamp with time zone |                   | false    |          |                                                                                                                                       |         |
| result_conversation_id | uuid                     |                   | true     |          | [next.doc_conversation](next.doc_conversation.md)                                                                                     |         |
| run_order              | bigint                   |                   | false    |          |                                                                                                                                       |         |
| scheduled_for          | timestamp with time zone |                   | true     |          |                                                                                                                                       |         |
| skipped                | integer                  |                   | false    |          |                                                                                                                                       |         |
| turn_id                | uuid                     |                   | true     |          | [next.doc_turn](next.doc_turn.md)                                                                                                     |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                            | Type        | Definition                                                                                                                                              |
| --------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| doc_standing_occurrence_conversation_id_owner_user_id_fkey      | FOREIGN KEY | FOREIGN KEY (conversation_id, owner_user_id) REFERENCES doc_conversation(id, owner_user_id)                                                             |
| doc_standing_occurrence_id_not_null                             | n           | NOT NULL id                                                                                                                                             |
| doc_standing_occurrence_instruction_check                       | CHECK       | CHECK (((instruction ~ '\S'::text) AND (char_length(instruction) <= 4000)))                                                                             |
| doc_standing_occurrence_instruction_not_null                    | n           | NOT NULL instruction                                                                                                                                    |
| doc_standing_occurrence_job_id_manual_key_key                   | UNIQUE      | UNIQUE (job_id, manual_key)                                                                                                                             |
| doc_standing_occurrence_job_id_not_null                         | n           | NOT NULL job_id                                                                                                                                         |
| doc_standing_occurrence_job_id_owner_user_id_fkey               | FOREIGN KEY | FOREIGN KEY (job_id, owner_user_id) REFERENCES doc_standing_job(id, owner_user_id) ON DELETE CASCADE                                                    |
| doc_standing_occurrence_job_id_scheduled_for_key                | UNIQUE      | UNIQUE (job_id, scheduled_for)                                                                                                                          |
| doc_standing_occurrence_job_version_check                       | CHECK       | CHECK ((job_version > 0))                                                                                                                               |
| doc_standing_occurrence_job_version_not_null                    | n           | NOT NULL job_version                                                                                                                                    |
| doc_standing_occurrence_origin                                  | CHECK       | CHECK ((((scheduled_for IS NOT NULL) AND (manual_key IS NULL)) OR ((scheduled_for IS NULL) AND (manual_key IS NOT NULL) AND (skipped = 0))))            |
| doc_standing_occurrence_owner_user_id_not_null                  | n           | NOT NULL owner_user_id                                                                                                                                  |
| doc_standing_occurrence_pkey                                    | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                        |
| doc_standing_occurrence_queued_at_not_null                      | n           | NOT NULL queued_at                                                                                                                                      |
| doc_standing_occurrence_result                                  | CHECK       | CHECK (((result_conversation_id IS NULL) OR ((finished_at IS NOT NULL) AND ((conversation_id IS NULL) OR (result_conversation_id = conversation_id))))) |
| doc_standing_occurrence_result_conversation_id_owner_user__fkey | FOREIGN KEY | FOREIGN KEY (result_conversation_id, owner_user_id) REFERENCES doc_conversation(id, owner_user_id)                                                      |
| doc_standing_occurrence_run_order_not_null                      | n           | NOT NULL run_order                                                                                                                                      |
| doc_standing_occurrence_skipped_check                           | CHECK       | CHECK ((skipped >= 0))                                                                                                                                  |
| doc_standing_occurrence_skipped_not_null                        | n           | NOT NULL skipped                                                                                                                                        |
| doc_standing_occurrence_turn_id_key                             | UNIQUE      | UNIQUE (turn_id)                                                                                                                                        |
| doc_standing_occurrence_turn_id_owner_user_id_fkey              | FOREIGN KEY | FOREIGN KEY (turn_id, owner_user_id) REFERENCES doc_turn(id, owner_user_id) ON DELETE CASCADE                                                           |

## Indexes

| Name                                             | Definition                                                                                                                               |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| doc_standing_occurrence_job_id_manual_key_key    | CREATE UNIQUE INDEX doc_standing_occurrence_job_id_manual_key_key ON next.doc_standing_occurrence USING btree (job_id, manual_key)       |
| doc_standing_occurrence_job_id_scheduled_for_key | CREATE UNIQUE INDEX doc_standing_occurrence_job_id_scheduled_for_key ON next.doc_standing_occurrence USING btree (job_id, scheduled_for) |
| doc_standing_occurrence_latest                   | CREATE INDEX doc_standing_occurrence_latest ON next.doc_standing_occurrence USING btree (job_id, run_order DESC)                         |
| doc_standing_occurrence_one_active               | CREATE UNIQUE INDEX doc_standing_occurrence_one_active ON next.doc_standing_occurrence USING btree (job_id) WHERE (finished_at IS NULL)  |
| doc_standing_occurrence_pkey                     | CREATE UNIQUE INDEX doc_standing_occurrence_pkey ON next.doc_standing_occurrence USING btree (id)                                        |
| doc_standing_occurrence_turn_id_key              | CREATE UNIQUE INDEX doc_standing_occurrence_turn_id_key ON next.doc_standing_occurrence USING btree (turn_id)                            |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
