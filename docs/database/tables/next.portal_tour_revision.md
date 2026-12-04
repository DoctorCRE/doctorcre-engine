# next.portal_tour_revision

## Columns

| Name          | Type                     | Default               | Nullable | Children                                                  | Parents                             | Comment |
| ------------- | ------------------------ | --------------------- | -------- | --------------------------------------------------------- | ----------------------------------- | ------- |
| id            | uuid                     | gen_random_uuid()     | false    | [next.portal_tour_response](next.portal_tour_response.md) |                                     |         |
| itinerary     | jsonb                    |                       | false    |                                                           |                                     |         |
| plan_revision | integer                  |                       | false    |                                                           |                                     |         |
| published_at  | timestamp with time zone | statement_timestamp() | false    |                                                           |                                     |         |
| tour_plan_id  | uuid                     |                       | false    |                                                           | [next.tour_plan](next.tour_plan.md) |         |

## Viewpoints

| Name                                        | Definition                                      |
| ------------------------------------------- | ----------------------------------------------- |
| [Client portal](viewpoint-client-portal.md) | Enrollment, shared records and client activity. |

## Constraints

| Name                                                | Type        | Definition                                                                                                                                 |
| --------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| portal_tour_revision_id_not_null                    | n           | NOT NULL id                                                                                                                                |
| portal_tour_revision_itinerary_check                | CHECK       | CHECK (((jsonb_typeof(itinerary) = 'object'::text) AND (NOT (jsonb_typeof((itinerary -> 'stops'::text)) IS DISTINCT FROM 'array'::text)))) |
| portal_tour_revision_itinerary_not_null             | n           | NOT NULL itinerary                                                                                                                         |
| portal_tour_revision_pkey                           | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                           |
| portal_tour_revision_plan_revision_check            | CHECK       | CHECK ((plan_revision > 0))                                                                                                                |
| portal_tour_revision_plan_revision_not_null         | n           | NOT NULL plan_revision                                                                                                                     |
| portal_tour_revision_published_at_not_null          | n           | NOT NULL published_at                                                                                                                      |
| portal_tour_revision_tour_plan_id_fkey              | FOREIGN KEY | FOREIGN KEY (tour_plan_id) REFERENCES tour_plan(id)                                                                                        |
| portal_tour_revision_tour_plan_id_not_null          | n           | NOT NULL tour_plan_id                                                                                                                      |
| portal_tour_revision_tour_plan_id_plan_revision_key | UNIQUE      | UNIQUE (tour_plan_id, plan_revision)                                                                                                       |

## Indexes

| Name                                                | Definition                                                                                                                                     |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| portal_tour_revision_pkey                           | CREATE UNIQUE INDEX portal_tour_revision_pkey ON next.portal_tour_revision USING btree (id)                                                    |
| portal_tour_revision_tour_plan_id_plan_revision_key | CREATE UNIQUE INDEX portal_tour_revision_tour_plan_id_plan_revision_key ON next.portal_tour_revision USING btree (tour_plan_id, plan_revision) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
