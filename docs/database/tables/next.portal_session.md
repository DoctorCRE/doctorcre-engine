# next.portal_session

## Columns

| Name                | Type                     | Default               | Nullable | Children | Parents                                       | Comment |
| ------------------- | ------------------------ | --------------------- | -------- | -------- | --------------------------------------------- | ------- |
| created_at          | timestamp with time zone | statement_timestamp() | false    |          |                                               |         |
| deal_id             | uuid                     |                       | true     |          | [next.deal](next.deal.md)                     |         |
| digest              | text                     |                       | false    |          |                                               |         |
| email_id            | uuid                     |                       | true     |          | [next.party_email](next.party_email.md)       |         |
| expires_at          | timestamp with time zone |                       | false    |          |                                               |         |
| kind                | text                     |                       | false    |          |                                               |         |
| last_seen_at        | timestamp with time zone | statement_timestamp() | false    |          |                                               |         |
| partner_session_ref | text                     |                       | true     |          |                                               |         |
| partner_user_id     | uuid                     |                       | true     |          | [next.app_user](next.app_user.md)             |         |
| party_id            | uuid                     |                       | false    |          | [next.portal_contact](next.portal_contact.md) |         |
| revoked_at          | timestamp with time zone |                       | true     |          |                                               |         |

## Viewpoints

| Name                                        | Definition                                      |
| ------------------------------------------- | ----------------------------------------------- |
| [Client portal](viewpoint-client-portal.md) | Enrollment, shared records and client activity. |

## Constraints

| Name                                 | Type        | Definition                                                                                                                                                                                                                                                                     |
| ------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| portal_session_check                 | CHECK       | CHECK (<br />CASE<br />    WHEN (kind = 'client'::text) THEN ((email_id IS NOT NULL) AND (num_nonnulls(deal_id, partner_user_id, partner_session_ref) = 0))<br />    ELSE ((email_id IS NULL) AND (num_nonnulls(deal_id, partner_user_id, partner_session_ref) = 3))<br />END) |
| portal_session_check1                | CHECK       | CHECK (((expires_at > created_at) AND (expires_at <= (created_at +<br />CASE<br />    WHEN (kind = 'client'::text) THEN '168:00:00'::interval<br />    ELSE '01:00:00'::interval<br />END))))                                                                                  |
| portal_session_check2                | CHECK       | CHECK ((last_seen_at >= created_at))                                                                                                                                                                                                                                           |
| portal_session_created_at_not_null   | n           | NOT NULL created_at                                                                                                                                                                                                                                                            |
| portal_session_deal_id_fkey          | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                                                                                                                                                                                                                                      |
| portal_session_digest_check          | CHECK       | CHECK ((digest ~ '^[0-9a-f]{64}$'::text))                                                                                                                                                                                                                                      |
| portal_session_digest_not_null       | n           | NOT NULL digest                                                                                                                                                                                                                                                                |
| portal_session_email_id_fkey         | FOREIGN KEY | FOREIGN KEY (email_id) REFERENCES party_email(id) ON DELETE CASCADE                                                                                                                                                                                                            |
| portal_session_expires_at_not_null   | n           | NOT NULL expires_at                                                                                                                                                                                                                                                            |
| portal_session_kind_check            | CHECK       | CHECK ((kind = ANY (ARRAY['client'::text, 'preview'::text])))                                                                                                                                                                                                                  |
| portal_session_kind_not_null         | n           | NOT NULL kind                                                                                                                                                                                                                                                                  |
| portal_session_last_seen_at_not_null | n           | NOT NULL last_seen_at                                                                                                                                                                                                                                                          |
| portal_session_partner_user_id_fkey  | FOREIGN KEY | FOREIGN KEY (partner_user_id) REFERENCES app_user(id)                                                                                                                                                                                                                          |
| portal_session_party_id_fkey         | FOREIGN KEY | FOREIGN KEY (party_id) REFERENCES portal_contact(party_id) ON DELETE CASCADE                                                                                                                                                                                                   |
| portal_session_party_id_not_null     | n           | NOT NULL party_id                                                                                                                                                                                                                                                              |
| portal_session_pkey                  | PRIMARY KEY | PRIMARY KEY (digest)                                                                                                                                                                                                                                                           |

## Indexes

| Name                   | Definition                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| portal_session_contact | CREATE INDEX portal_session_contact ON next.portal_session USING btree (party_id) WHERE (revoked_at IS NULL)                                           |
| portal_session_partner | CREATE INDEX portal_session_partner ON next.portal_session USING btree (partner_session_ref) WHERE ((kind = 'preview'::text) AND (revoked_at IS NULL)) |
| portal_session_pkey    | CREATE UNIQUE INDEX portal_session_pkey ON next.portal_session USING btree (digest)                                                                    |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
