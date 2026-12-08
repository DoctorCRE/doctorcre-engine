# next.territory_radar_delivery

## Columns

| Name               | Type                     | Default | Nullable | Extra Definition                | Children | Parents                                                           | Comment |
| ------------------ | ------------------------ | ------- | -------- | ------------------------------- | -------- | ----------------------------------------------------------------- | ------- |
| attempts           | smallint                 |         | false    |                                 |          |                                                                   |         |
| claimed_at         | timestamp with time zone |         | false    |                                 |          |                                                                   |         |
| failure_kind       | text                     |         | true     |                                 |          |                                                                   |         |
| is_account_partner | boolean                  |         | false    | GENERATED ALWAYS AS true STORED |          | [next.app_user](next.app_user.md)                                 |         |
| sent_at            | timestamp with time zone |         | true     |                                 |          |                                                                   |         |
| snapshot_id        | uuid                     |         | false    |                                 |          | [next.territory_radar_snapshot](next.territory_radar_snapshot.md) |         |
| status             | text                     |         | false    |                                 |          |                                                                   |         |
| user_id            | uuid                     |         | false    |                                 |          | [next.app_user](next.app_user.md)                                 |         |

## Viewpoints

| Name                                            | Definition                                                             |
| ----------------------------------------------- | ---------------------------------------------------------------------- |
| [Territory Radar](viewpoint-territory-radar.md) | Public development signals, weekly snapshots and partner watch states. |

## Constraints

| Name                                                     | Type        | Definition                                                                            |
| -------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------- |
| territory_radar_delivery_attempts_check                  | CHECK       | CHECK (((attempts >= 1) AND (attempts <= 3)))                                         |
| territory_radar_delivery_attempts_not_null               | n           | NOT NULL attempts                                                                     |
| territory_radar_delivery_claimed_at_not_null             | n           | NOT NULL claimed_at                                                                   |
| territory_radar_delivery_failure_evidence                | CHECK       | CHECK (((status = 'failed'::text) = (failure_kind IS NOT NULL)))                      |
| territory_radar_delivery_is_account_partner_not_null     | n           | NOT NULL is_account_partner                                                           |
| territory_radar_delivery_pkey                            | PRIMARY KEY | PRIMARY KEY (snapshot_id, user_id)                                                    |
| territory_radar_delivery_sent_evidence                   | CHECK       | CHECK (((status = 'sent'::text) = (sent_at IS NOT NULL)))                             |
| territory_radar_delivery_snapshot_id_fkey                | FOREIGN KEY | FOREIGN KEY (snapshot_id) REFERENCES territory_radar_snapshot(id)                     |
| territory_radar_delivery_snapshot_id_not_null            | n           | NOT NULL snapshot_id                                                                  |
| territory_radar_delivery_status_check                    | CHECK       | CHECK ((status = ANY (ARRAY['sending'::text, 'sent'::text, 'failed'::text])))         |
| territory_radar_delivery_status_not_null                 | n           | NOT NULL status                                                                       |
| territory_radar_delivery_user_id_is_account_partner_fkey | FOREIGN KEY | FOREIGN KEY (user_id, is_account_partner) REFERENCES app_user(id, is_account_partner) |
| territory_radar_delivery_user_id_not_null                | n           | NOT NULL user_id                                                                      |

## Indexes

| Name                          | Definition                                                                                                            |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| territory_radar_delivery_pkey | CREATE UNIQUE INDEX territory_radar_delivery_pkey ON next.territory_radar_delivery USING btree (snapshot_id, user_id) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
