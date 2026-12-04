# next.portal_contact

## Columns

| Name           | Type                     | Default | Nullable | Children                                                                                                                                                                                                            | Parents                                                             | Comment |
| -------------- | ------------------------ | ------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------- |
| email_id       | uuid                     |         | false    |                                                                                                                                                                                                                     | [next.party_email](next.party_email.md)                             |         |
| mailbox_digest | bytea                    |         | false    |                                                                                                                                                                                                                     |                                                                     |         |
| party_id       | uuid                     |         | false    | [next.portal_enrollment](next.portal_enrollment.md) [next.portal_preview_grant](next.portal_preview_grant.md) [next.portal_session](next.portal_session.md) [next.portal_sign_in_link](next.portal_sign_in_link.md) | [next.party](next.party.md) [next.party_email](next.party_email.md) |         |
| revoked_at     | timestamp with time zone |         | true     |                                                                                                                                                                                                                     |                                                                     |         |

## Viewpoints

| Name                                        | Definition                                      |
| ------------------------------------------- | ----------------------------------------------- |
| [Client portal](viewpoint-client-portal.md) | Enrollment, shared records and client activity. |

## Constraints

| Name                                   | Type        | Definition                                                                              |
| -------------------------------------- | ----------- | --------------------------------------------------------------------------------------- |
| portal_contact_email_id_key            | UNIQUE      | UNIQUE (email_id)                                                                       |
| portal_contact_email_id_not_null       | n           | NOT NULL email_id                                                                       |
| portal_contact_email_id_party_id_fkey  | FOREIGN KEY | FOREIGN KEY (email_id, party_id) REFERENCES party_email(id, party_id) ON DELETE CASCADE |
| portal_contact_mailbox_digest_not_null | n           | NOT NULL mailbox_digest                                                                 |
| portal_contact_party_id_fkey           | FOREIGN KEY | FOREIGN KEY (party_id) REFERENCES party(id)                                             |
| portal_contact_party_id_not_null       | n           | NOT NULL party_id                                                                       |
| portal_contact_pkey                    | PRIMARY KEY | PRIMARY KEY (party_id)                                                                  |

## Indexes

| Name                        | Definition                                                                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| portal_contact_email_id_key | CREATE UNIQUE INDEX portal_contact_email_id_key ON next.portal_contact USING btree (email_id)                                  |
| portal_contact_live_mailbox | CREATE UNIQUE INDEX portal_contact_live_mailbox ON next.portal_contact USING btree (mailbox_digest) WHERE (revoked_at IS NULL) |
| portal_contact_pkey         | CREATE UNIQUE INDEX portal_contact_pkey ON next.portal_contact USING btree (party_id)                                          |

## Triggers

| Name                   | Definition                                                                                                                                                                        |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| portal_contact_mailbox | CREATE TRIGGER portal_contact_mailbox BEFORE INSERT OR UPDATE OF email_id, party_id, mailbox_digest ON next.portal_contact FOR EACH ROW EXECUTE FUNCTION portal_contact_mailbox() |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
