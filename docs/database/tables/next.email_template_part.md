# next.email_template_part

## Columns

| Name       | Type    | Default | Nullable | Children | Parents                                                       | Comment |
| ---------- | ------- | ------- | -------- | -------- | ------------------------------------------------------------- | ------- |
| field      | text    |         | false    |          |                                                               |         |
| fills_from | text    |         | true     |          |                                                               |         |
| kind       | text    |         | false    |          |                                                               |         |
| label      | text    |         | true     |          |                                                               |         |
| options    | text[]  |         | true     |          |                                                               |         |
| position   | integer |         | false    |          |                                                               |         |
| text       | text    |         | true     |          |                                                               |         |
| variant_id | uuid    |         | false    |          | [next.email_template_variant](next.email_template_variant.md) |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                    | Type        | Definition                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| email_template_part_field_check         | CHECK       | CHECK ((field = ANY (ARRAY['subject'::text, 'body'::text])))                                                                                                                                                                                                                                                                                                                                                                                                                     |
| email_template_part_field_not_null      | n           | NOT NULL field                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| email_template_part_fills_from_check    | CHECK       | CHECK ((fills_from ~ '^(deal\.(name                                                                                                                                                                                                                                                                                                                                                                                                                                              | property_address | partner_name) | party\.[a-z][a-z0-9_]*\.(name | first_name | email) | date\.[a-z][a-z0-9_]*)$'::text)) |
| email_template_part_kind_check          | CHECK       | CHECK ((kind = ANY (ARRAY['text'::text, 'fill'::text, 'choose'::text])))                                                                                                                                                                                                                                                                                                                                                                                                         |
| email_template_part_kind_not_null       | n           | NOT NULL kind                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| email_template_part_pkey                | PRIMARY KEY | PRIMARY KEY (variant_id, field, "position")                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| email_template_part_position_check      | CHECK       | CHECK (("position" >= 0))                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| email_template_part_position_not_null   | n           | NOT NULL "position"                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| email_template_part_shape               | CHECK       | CHECK (COALESCE(<br />CASE kind<br />    WHEN 'text'::text THEN ((text <> ''::text) AND (num_nulls(label, fills_from, options) = 3))<br />    WHEN 'fill'::text THEN ((label ~ '\S'::text) AND (text IS NULL) AND (options IS NULL))<br />    WHEN 'choose'::text THEN ((cardinality(options) >= 2) AND (array_ndims(options) = 1) AND (array_position(options, NULL::text) IS NULL) AND (num_nulls(text, label, fills_from) = 3))<br />    ELSE NULL::boolean<br />END, false)) |
| email_template_part_variant_id_fkey     | FOREIGN KEY | FOREIGN KEY (variant_id) REFERENCES email_template_variant(id) ON DELETE CASCADE                                                                                                                                                                                                                                                                                                                                                                                                 |
| email_template_part_variant_id_not_null | n           | NOT NULL variant_id                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## Indexes

| Name                     | Definition                                                                                                           |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| email_template_part_pkey | CREATE UNIQUE INDEX email_template_part_pkey ON next.email_template_part USING btree (variant_id, field, "position") |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
