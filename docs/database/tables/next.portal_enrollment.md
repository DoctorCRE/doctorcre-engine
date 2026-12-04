# next.portal_enrollment

## Columns

| Name            | Type                     | Default               | Nullable | Children | Parents                                                                             | Comment |
| --------------- | ------------------------ | --------------------- | -------- | -------- | ----------------------------------------------------------------------------------- | ------- |
| deal_id         | uuid                     |                       | false    |          | [next.deal_party](next.deal_party.md)                                               |         |
| deal_party_role | text                     |                       | false    |          | [next.deal_party](next.deal_party.md)                                               |         |
| enrolled_at     | timestamp with time zone | statement_timestamp() | false    |          |                                                                                     |         |
| enrolled_by     | uuid                     |                       | false    |          | [next.app_user](next.app_user.md)                                                   |         |
| id              | uuid                     | gen_random_uuid()     | false    |          |                                                                                     |         |
| party_id        | uuid                     |                       | false    |          | [next.deal_party](next.deal_party.md) [next.portal_contact](next.portal_contact.md) |         |
| revoked_at      | timestamp with time zone |                       | true     |          |                                                                                     |         |

## Viewpoints

| Name                                        | Definition                                      |
| ------------------------------------------- | ----------------------------------------------- |
| [Client portal](viewpoint-client-portal.md) | Enrollment, shared records and client activity. |

## Constraints

| Name                                                    | Type        | Definition                                                                                                        |
| ------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------- |
| portal_enrollment_deal_id_not_null                      | n           | NOT NULL deal_id                                                                                                  |
| portal_enrollment_deal_id_party_id_deal_party_role_fkey | FOREIGN KEY | FOREIGN KEY (deal_id, party_id, deal_party_role) REFERENCES deal_party(deal_id, party_id, role) ON DELETE CASCADE |
| portal_enrollment_deal_party_role_check                 | CHECK       | CHECK ((deal_party_role = ANY (ARRAY['client'::text, 'client_contact'::text])))                                   |
| portal_enrollment_deal_party_role_not_null              | n           | NOT NULL deal_party_role                                                                                          |
| portal_enrollment_enrolled_at_not_null                  | n           | NOT NULL enrolled_at                                                                                              |
| portal_enrollment_enrolled_by_fkey                      | FOREIGN KEY | FOREIGN KEY (enrolled_by) REFERENCES app_user(id)                                                                 |
| portal_enrollment_enrolled_by_not_null                  | n           | NOT NULL enrolled_by                                                                                              |
| portal_enrollment_id_not_null                           | n           | NOT NULL id                                                                                                       |
| portal_enrollment_party_id_fkey                         | FOREIGN KEY | FOREIGN KEY (party_id) REFERENCES portal_contact(party_id) ON DELETE CASCADE                                      |
| portal_enrollment_party_id_not_null                     | n           | NOT NULL party_id                                                                                                 |
| portal_enrollment_pkey                                  | PRIMARY KEY | PRIMARY KEY (id)                                                                                                  |

## Indexes

| Name                   | Definition                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| portal_enrollment_live | CREATE UNIQUE INDEX portal_enrollment_live ON next.portal_enrollment USING btree (party_id, deal_id) WHERE (revoked_at IS NULL) |
| portal_enrollment_pkey | CREATE UNIQUE INDEX portal_enrollment_pkey ON next.portal_enrollment USING btree (id)                                           |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
