# next.email_template_trigger

## Columns

| Name         | Type   | Default      | Nullable | Children | Parents                                       | Comment |
| ------------ | ------ | ------------ | -------- | -------- | --------------------------------------------- | ------- |
| copies       | text[] | '{}'::text[] | false    |          |                                               |         |
| deal_kind    | text   |              | true     |          |                                               |         |
| event        | text   |              | true     |          |                                               |         |
| phase        | text   |              | true     |          |                                               |         |
| recipients   | text[] |              | false    |          |                                               |         |
| template_key | text   |              | false    |          | [next.email_template](next.email_template.md) |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                         | Type        | Definition                                                                                                                                                                                                               |
| -------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| email_template_trigger_copies_check          | CHECK       | CHECK ((copies <@ ARRAY['deal_partner'::text]))                                                                                                                                                                          |
| email_template_trigger_copies_not_null       | n           | NOT NULL copies                                                                                                                                                                                                          |
| email_template_trigger_deal_kind_check       | CHECK       | CHECK ((deal_kind = ANY (ARRAY['lease'::text, 'purchase'::text])))                                                                                                                                                       |
| email_template_trigger_event_check           | CHECK       | CHECK ((event ~ '^[a-z][a-z0-9_]*$'::text))                                                                                                                                                                              |
| email_template_trigger_phase_check           | CHECK       | CHECK ((phase = ANY (ARRAY['pending'::text, 'research'::text, 'site_selection'::text, 'negotiation'::text, 'legal'::text, 'due_diligence'::text, 'closing'::text, 'closed'::text])))                                     |
| email_template_trigger_pkey                  | PRIMARY KEY | PRIMARY KEY (template_key)                                                                                                                                                                                               |
| email_template_trigger_recipients_check      | CHECK       | CHECK ((((cardinality(recipients) >= 1) AND (cardinality(recipients) <= 2)) AND (recipients <@ ARRAY['client'::text, 'vendor'::text, 'landlord_or_seller_broker'::text, 'closing_agent'::text, 'event_contact'::text]))) |
| email_template_trigger_recipients_not_null   | n           | NOT NULL recipients                                                                                                                                                                                                      |
| email_template_trigger_template_key_fkey     | FOREIGN KEY | FOREIGN KEY (template_key) REFERENCES email_template(key)                                                                                                                                                                |
| email_template_trigger_template_key_not_null | n           | NOT NULL template_key                                                                                                                                                                                                    |
| email_template_trigger_when                  | CHECK       | CHECK ((num_nonnulls(phase, event) > 0))                                                                                                                                                                                 |

## Indexes

| Name                        | Definition                                                                                                |
| --------------------------- | --------------------------------------------------------------------------------------------------------- |
| email_template_trigger_pkey | CREATE UNIQUE INDEX email_template_trigger_pkey ON next.email_template_trigger USING btree (template_key) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
