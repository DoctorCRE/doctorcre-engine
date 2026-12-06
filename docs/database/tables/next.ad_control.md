# next.ad_control

## Columns

| Name                 | Type                     | Default           | Nullable | Children | Parents                           | Comment |
| -------------------- | ------------------------ | ----------------- | -------- | -------- | --------------------------------- | ------- |
| action               | text                     |                   | false    |          |                                   |         |
| ad_id                | uuid                     |                   | false    |          | [next.ad](next.ad.md)             |         |
| guard_reason         | text                     |                   | true     |          |                                   |         |
| id                   | uuid                     | gen_random_uuid() | false    |          |                                   |         |
| outcome              | text                     | 'pending'::text   | false    |          |                                   |         |
| requested_at         | timestamp with time zone | now()             | false    |          |                                   |         |
| requested_by_user_id | uuid                     |                   | true     |          | [next.app_user](next.app_user.md) |         |
| settled_at           | timestamp with time zone |                   | true     |          |                                   |         |

## Viewpoints

| Name                              | Definition                                           |
| --------------------------------- | ---------------------------------------------------- |
| [Paid ads](viewpoint-paid-ads.md) | Ad versions, approvals, delivery controls and spend. |

## Constraints

| Name                                 | Type        | Definition                                                                                                                       |
| ------------------------------------ | ----------- | -------------------------------------------------------------------------------------------------------------------------------- |
| ad_control_action_check              | CHECK       | CHECK ((action = ANY (ARRAY['pause'::text, 'resume'::text, 'stop'::text])))                                                      |
| ad_control_action_not_null           | n           | NOT NULL action                                                                                                                  |
| ad_control_ad_id_fkey                | FOREIGN KEY | FOREIGN KEY (ad_id) REFERENCES ad(id)                                                                                            |
| ad_control_ad_id_not_null            | n           | NOT NULL ad_id                                                                                                                   |
| ad_control_guard_reason_check        | CHECK       | CHECK ((guard_reason = ANY (ARRAY['lifetime_cap'::text, 'daily_cap'::text, 'monthly_ceiling'::text, 'meta_disapproved'::text]))) |
| ad_control_id_not_null               | n           | NOT NULL id                                                                                                                      |
| ad_control_one_asker                 | CHECK       | CHECK ((num_nonnulls(requested_by_user_id, guard_reason) = 1))                                                                   |
| ad_control_outcome_check             | CHECK       | CHECK ((outcome = ANY (ARRAY['pending'::text, 'applied'::text, 'refused'::text, 'superseded'::text])))                           |
| ad_control_outcome_not_null          | n           | NOT NULL outcome                                                                                                                 |
| ad_control_pkey                      | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                 |
| ad_control_requested_at_not_null     | n           | NOT NULL requested_at                                                                                                            |
| ad_control_requested_by_user_id_fkey | FOREIGN KEY | FOREIGN KEY (requested_by_user_id) REFERENCES app_user(id)                                                                       |
| ad_control_settled                   | CHECK       | CHECK (((outcome = 'pending'::text) = (settled_at IS NULL)))                                                                     |

## Indexes

| Name                   | Definition                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| ad_control_one_pending | CREATE UNIQUE INDEX ad_control_one_pending ON next.ad_control USING btree (ad_id) WHERE (outcome = 'pending'::text) |
| ad_control_pkey        | CREATE UNIQUE INDEX ad_control_pkey ON next.ad_control USING btree (id)                                             |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
