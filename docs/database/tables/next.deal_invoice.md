# next.deal_invoice

## Columns

| Name        | Type                     | Default           | Nullable | Children | Parents                                                                         | Comment |
| ----------- | ------------------------ | ----------------- | -------- | -------- | ------------------------------------------------------------------------------- | ------- |
| deal_id     | uuid                     |                   | false    |          | [next.commission_payment](next.commission_payment.md) [next.deal](next.deal.md) |         |
| id          | uuid                     | gen_random_uuid() | false    |          |                                                                                 |         |
| invoiced_on | date                     |                   | false    |          |                                                                                 |         |
| payment_id  | uuid                     |                   | true     |          | [next.commission_payment](next.commission_payment.md)                           |         |
| recorded_at | timestamp with time zone | now()             | false    |          |                                                                                 |         |
| source_kind | text                     |                   | false    |          |                                                                                 |         |
| source_ref  | text                     |                   | false    |          |                                                                                 |         |

## Viewpoints

| Name                              | Definition                                                                  |
| --------------------------------- | --------------------------------------------------------------------------- |
| [Invoices](viewpoint-invoices.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                    | Type        | Definition                                                                                                                                                                                  |
| --------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| deal_invoice_deal_id_fkey               | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                                                                                                                                                   |
| deal_invoice_deal_id_not_null           | n           | NOT NULL deal_id                                                                                                                                                                            |
| deal_invoice_id_not_null                | n           | NOT NULL id                                                                                                                                                                                 |
| deal_invoice_invoiced_on_not_null       | n           | NOT NULL invoiced_on                                                                                                                                                                        |
| deal_invoice_payment_day                | TRIGGER     | CREATE CONSTRAINT TRIGGER deal_invoice_payment_day AFTER INSERT OR UPDATE ON next.deal_invoice DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_deal_invoice_payment_day() |
| deal_invoice_payment_id_deal_id_fkey    | FOREIGN KEY | FOREIGN KEY (payment_id, deal_id) REFERENCES commission_payment(id, deal_id)                                                                                                                |
| deal_invoice_payment_id_key             | UNIQUE      | UNIQUE (payment_id)                                                                                                                                                                         |
| deal_invoice_pkey                       | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                                            |
| deal_invoice_recorded_at_not_null       | n           | NOT NULL recorded_at                                                                                                                                                                        |
| deal_invoice_source_kind_check          | CHECK       | CHECK ((source_kind = ANY (ARRAY['imported'::text, 'installment'::text])))                                                                                                                  |
| deal_invoice_source_kind_not_null       | n           | NOT NULL source_kind                                                                                                                                                                        |
| deal_invoice_source_kind_source_ref_key | UNIQUE      | UNIQUE (source_kind, source_ref)                                                                                                                                                            |
| deal_invoice_source_ref_check           | CHECK       | CHECK ((source_ref ~ '\S'::text))                                                                                                                                                           |
| deal_invoice_source_ref_not_null        | n           | NOT NULL source_ref                                                                                                                                                                         |

## Indexes

| Name                                    | Definition                                                                                                             |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| deal_invoice_deal_day                   | CREATE INDEX deal_invoice_deal_day ON next.deal_invoice USING btree (deal_id, invoiced_on)                             |
| deal_invoice_payment_id_key             | CREATE UNIQUE INDEX deal_invoice_payment_id_key ON next.deal_invoice USING btree (payment_id)                          |
| deal_invoice_pkey                       | CREATE UNIQUE INDEX deal_invoice_pkey ON next.deal_invoice USING btree (id)                                            |
| deal_invoice_source_kind_source_ref_key | CREATE UNIQUE INDEX deal_invoice_source_kind_source_ref_key ON next.deal_invoice USING btree (source_kind, source_ref) |

## Triggers

| Name                     | Definition                                                                                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| deal_invoice_payment_day | CREATE CONSTRAINT TRIGGER deal_invoice_payment_day AFTER INSERT OR UPDATE ON next.deal_invoice DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_deal_invoice_payment_day() |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
