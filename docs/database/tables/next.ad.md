# next.ad

## Columns

| Name                 | Type                     | Default           | Nullable | Children                                                                                                                                                                                                                                              | Parents                           | Comment |
| -------------------- | ------------------------ | ----------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------- |
| created_at           | timestamp with time zone | now()             | false    |                                                                                                                                                                                                                                                       |                                   |         |
| created_by_user_id   | uuid                     |                   | false    |                                                                                                                                                                                                                                                       | [next.app_user](next.app_user.md) |         |
| final_at             | timestamp with time zone |                   | true     |                                                                                                                                                                                                                                                       |                                   |         |
| id                   | uuid                     | gen_random_uuid() | false    | [next.ad_approval](next.ad_approval.md) [next.ad_control](next.ad_control.md) [next.ad_handoff](next.ad_handoff.md) [next.ad_spend_reading](next.ad_spend_reading.md) [next.ad_version](next.ad_version.md) [next.tracked_link](next.tracked_link.md) |                                   |         |
| launch_claimed_at    | timestamp with time zone |                   | true     |                                                                                                                                                                                                                                                       |                                   |         |
| launch_claimed_until | timestamp with time zone |                   | true     |                                                                                                                                                                                                                                                       |                                   |         |
| name                 | text                     |                   | false    |                                                                                                                                                                                                                                                       |                                   |         |
| post_id              | uuid                     |                   | false    | [next.ad_version](next.ad_version.md) [next.tracked_link](next.tracked_link.md)                                                                                                                                                                       | [next.post](next.post.md)         |         |
| post_platform        | text                     | 'facebook'::text  | false    |                                                                                                                                                                                                                                                       | [next.post](next.post.md)         |         |
| reason               | text                     |                   | true     |                                                                                                                                                                                                                                                       |                                   |         |
| status               | text                     | 'draft'::text     | false    |                                                                                                                                                                                                                                                       |                                   |         |

## Viewpoints

| Name                              | Definition                                           |
| --------------------------------- | ---------------------------------------------------- |
| [Paid ads](viewpoint-paid-ads.md) | Ad versions, approvals, delivery controls and spend. |

## Constraints

| Name                           | Type        | Definition                                                                                                                                                                            |
| ------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ad_approved_has_approval       | TRIGGER     | CREATE CONSTRAINT TRIGGER ad_approved_has_approval AFTER INSERT OR UPDATE OF status ON next.ad DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ad_approved_has_approval() |
| ad_created_at_not_null         | n           | NOT NULL created_at                                                                                                                                                                   |
| ad_created_by_user_id_fkey     | FOREIGN KEY | FOREIGN KEY (created_by_user_id) REFERENCES app_user(id)                                                                                                                              |
| ad_created_by_user_id_not_null | n           | NOT NULL created_by_user_id                                                                                                                                                           |
| ad_final_at                    | CHECK       | CHECK (((status = ANY (ARRAY['stopped'::text, 'ended'::text, 'failed'::text, 'discarded'::text])) = (final_at IS NOT NULL)))                                                          |
| ad_id_not_null                 | n           | NOT NULL id                                                                                                                                                                           |
| ad_id_post_id_key              | UNIQUE      | UNIQUE (id, post_id)                                                                                                                                                                  |
| ad_name_check                  | CHECK       | CHECK (((name ~ '\S'::text) AND (length(name) <= 80)))                                                                                                                                |
| ad_name_not_null               | n           | NOT NULL name                                                                                                                                                                         |
| ad_pkey                        | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                                      |
| ad_post_id_not_null            | n           | NOT NULL post_id                                                                                                                                                                      |
| ad_post_platform_check         | CHECK       | CHECK ((post_platform = 'facebook'::text))                                                                                                                                            |
| ad_post_platform_not_null      | n           | NOT NULL post_platform                                                                                                                                                                |
| ad_promotes_facebook_post      | FOREIGN KEY | FOREIGN KEY (post_id, post_platform) REFERENCES post(id, platform)                                                                                                                    |
| ad_reason_check                | CHECK       | CHECK ((reason ~ '\S'::text))                                                                                                                                                         |
| ad_status_check                | CHECK       | CHECK ((status = ANY (ARRAY['draft'::text, 'approved'::text, 'launching'::text, 'live'::text, 'paused'::text, 'stopped'::text, 'ended'::text, 'failed'::text, 'discarded'::text])))   |
| ad_status_not_null             | n           | NOT NULL status                                                                                                                                                                       |
| ad_stopped_or_failed_says_why  | CHECK       | CHECK (((status = ANY (ARRAY['stopped'::text, 'failed'::text])) = (reason IS NOT NULL)))                                                                                              |

## Indexes

| Name              | Definition                                                                 |
| ----------------- | -------------------------------------------------------------------------- |
| ad_id_post_id_key | CREATE UNIQUE INDEX ad_id_post_id_key ON next.ad USING btree (id, post_id) |
| ad_pkey           | CREATE UNIQUE INDEX ad_pkey ON next.ad USING btree (id)                    |

## Triggers

| Name                     | Definition                                                                                                                                                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ad_approved_has_approval | CREATE CONSTRAINT TRIGGER ad_approved_has_approval AFTER INSERT OR UPDATE OF status ON next.ad DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ad_approved_has_approval()                            |
| ad_final                 | CREATE TRIGGER ad_final BEFORE DELETE OR UPDATE ON next.ad FOR EACH ROW WHEN ((old.status = ANY (ARRAY['stopped'::text, 'ended'::text, 'failed'::text, 'discarded'::text]))) EXECUTE FUNCTION ad_never_changes() |
| ad_status_moves          | CREATE TRIGGER ad_status_moves BEFORE INSERT OR UPDATE OF status ON next.ad FOR EACH ROW EXECUTE FUNCTION ad_status_moves()                                                                                      |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
