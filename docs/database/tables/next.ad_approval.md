# next.ad_approval

## Columns

| Name                | Type                     | Default | Nullable | Extra Definition                | Children | Parents                                                     | Comment |
| ------------------- | ------------------------ | ------- | -------- | ------------------------------- | -------- | ----------------------------------------------------------- | ------- |
| ad_id               | uuid                     |         | false    |                                 |          | [next.ad](next.ad.md) [next.ad_version](next.ad_version.md) |         |
| approved_at         | timestamp with time zone | now()   | false    |                                 |          |                                                             |         |
| approved_by_user_id | uuid                     |         | false    |                                 |          | [next.app_user](next.app_user.md)                           |         |
| by_account_partner  | boolean                  |         | true     | GENERATED ALWAYS AS true STORED |          | [next.app_user](next.app_user.md)                           |         |
| version             | smallint                 |         | false    |                                 |          | [next.ad_version](next.ad_version.md)                       |         |

## Viewpoints

| Name                              | Definition                                           |
| --------------------------------- | ---------------------------------------------------- |
| [Paid ads](viewpoint-paid-ads.md) | Ad versions, approvals, delivery controls and spend. |

## Constraints

| Name                                     | Type        | Definition                                                                                                                                                                     |
| ---------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ad_approval_ad_id_fkey                   | FOREIGN KEY | FOREIGN KEY (ad_id) REFERENCES ad(id)                                                                                                                                          |
| ad_approval_ad_id_not_null               | n           | NOT NULL ad_id                                                                                                                                                                 |
| ad_approval_ad_id_version_fkey           | FOREIGN KEY | FOREIGN KEY (ad_id, version) REFERENCES ad_version(ad_id, version)                                                                                                             |
| ad_approval_approved_at_not_null         | n           | NOT NULL approved_at                                                                                                                                                           |
| ad_approval_approved_by_user_id_not_null | n           | NOT NULL approved_by_user_id                                                                                                                                                   |
| ad_approval_by_account_partner           | FOREIGN KEY | FOREIGN KEY (approved_by_user_id, by_account_partner) REFERENCES app_user(id, is_account_partner)                                                                              |
| ad_approval_pkey                         | PRIMARY KEY | PRIMARY KEY (ad_id)                                                                                                                                                            |
| ad_approval_version_not_null             | n           | NOT NULL version                                                                                                                                                               |
| ad_approval_within_ceiling               | TRIGGER     | CREATE CONSTRAINT TRIGGER ad_approval_within_ceiling AFTER INSERT ON next.ad_approval DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ad_approval_within_ceiling() |
| ad_approved_has_approval                 | TRIGGER     | CREATE CONSTRAINT TRIGGER ad_approved_has_approval AFTER INSERT ON next.ad_approval DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ad_approved_has_approval()     |

## Indexes

| Name             | Definition                                                                   |
| ---------------- | ---------------------------------------------------------------------------- |
| ad_approval_pkey | CREATE UNIQUE INDEX ad_approval_pkey ON next.ad_approval USING btree (ad_id) |

## Triggers

| Name                       | Definition                                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ad_approval_latest_version | CREATE TRIGGER ad_approval_latest_version BEFORE INSERT ON next.ad_approval FOR EACH ROW EXECUTE FUNCTION ad_approval_latest_version()                                         |
| ad_approval_never_changes  | CREATE TRIGGER ad_approval_never_changes BEFORE DELETE OR UPDATE ON next.ad_approval FOR EACH ROW EXECUTE FUNCTION ad_never_changes()                                          |
| ad_approval_starts_ahead   | CREATE TRIGGER ad_approval_starts_ahead BEFORE INSERT ON next.ad_approval FOR EACH ROW EXECUTE FUNCTION ad_approval_starts_ahead()                                             |
| ad_approval_within_ceiling | CREATE CONSTRAINT TRIGGER ad_approval_within_ceiling AFTER INSERT ON next.ad_approval DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ad_approval_within_ceiling() |
| ad_approved_has_approval   | CREATE CONSTRAINT TRIGGER ad_approved_has_approval AFTER INSERT ON next.ad_approval DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ad_approved_has_approval()     |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
