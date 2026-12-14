# next.deal_state

## Description

<details>
<summary><strong>Table Definition</strong></summary>

```sql
CREATE VIEW deal_state AS (
 WITH history AS (
         SELECT pc.*::deal_phase_change AS event,
            pc.deal_id,
            pc.phase,
            pc.happened_at,
            ((pc.source_event_id IS NOT NULL) OR (NOT (pc.changed_by_job IS DISTINCT FROM 'old_system'::text))) AS imported,
            lead(pc.phase) OVER (PARTITION BY pc.deal_id ORDER BY pc.happened_at DESC) AS prior_phase
           FROM deal_phase_change pc
        ), phases AS (
         SELECT history.deal_id,
            array_agg(history.event ORDER BY history.happened_at DESC) AS events,
            max(history.happened_at) FILTER (WHERE ((history.phase = 'closed'::text) AND (history.phase IS DISTINCT FROM history.prior_phase))) AS last_closed_at,
            max(history.happened_at) FILTER (WHERE (history.phase <> ALL (ARRAY['closed'::text, 'invoiced'::text]))) AS last_open_or_lost_at,
            max(history.happened_at) FILTER (WHERE (history.phase IS DISTINCT FROM history.prior_phase)) AS entered_at,
            max(history.happened_at) FILTER (WHERE ((history.phase IS DISTINCT FROM history.prior_phase) AND history.imported)) AS imported_entry_at,
            (count(*) = 1) AS only_event
           FROM history
          GROUP BY history.deal_id
        )
 SELECT d.id AS deal_id,
    state.phase,
    state.outcome,
    state.closed_on,
    invoice.invoiced_on,
        CASE
            WHEN (state.outcome = 'lost'::text) THEN 'lost'::text
            WHEN ((state.outcome IS NULL) AND (state.closed_on IS NULL) AND (invoice.invoiced_on IS NULL) AND ((state.phase IS NULL) OR (state.phase <> ALL (ARRAY['closed'::text, 'invoiced'::text, 'dead'::text])))) THEN 'open'::text
            ELSE 'closed_won'::text
        END AS cohort,
    (d.parking_reason IS NOT NULL) AS parked,
        CASE
            WHEN (basis."overlay" OR (latest.source_event_id IS NOT NULL) OR (latest.changed_by_job = 'old_system'::text)) THEN 'imported'::text
            ELSE 'native'::text
        END AS phase_source,
        CASE
            WHEN (NOT basis.seeded) THEN ((
            CASE
                WHEN basis."overlay" THEN imported.phase_at
                ELSE p.entered_at
            END AT TIME ZONE 'America/Chicago'::text))::date
            ELSE NULL::date
        END AS phase_entered_on,
        CASE
            WHEN basis.seeded THEN 'seeded_unknown'::text
            WHEN (basis."overlay" OR (p.entered_at = p.imported_entry_at)) THEN 'imported_history'::text
            ELSE 'recorded_move'::text
        END AS phase_entry_basis,
    p.events AS phase_events
   FROM ((((((deal d
     LEFT JOIN phases p ON ((p.deal_id = d.id)))
     LEFT JOIN deal_invoiced invoice ON ((invoice.deal_id = d.id)))
     LEFT JOIN imported_deal_board imported ON ((imported.deal_id = d.id)))
     CROSS JOIN LATERAL ( SELECT p.events[1].phase AS phase,
            p.events[1].happened_at AS happened_at,
            p.events[1].changed_at AS changed_at,
            p.events[1].changed_by_job AS changed_by_job,
            p.events[1].source_event_id AS source_event_id) latest)
     CROSS JOIN LATERAL ( SELECT ((imported.phase IS NOT NULL) AND (NOT (imported.phase_at IS DISTINCT FROM latest.happened_at))) AS "overlay",
            ((latest.happened_at IS NULL) OR (p.only_event AND (NOT (latest.changed_by_job IS DISTINCT FROM 'old_system'::text)) AND (latest.happened_at = latest.changed_at) AND (latest.source_event_id IS NULL))) AS seeded) basis)
     CROSS JOIN LATERAL ( SELECT
                CASE
                    WHEN basis."overlay" THEN imported.phase
                    ELSE latest.phase
                END AS phase,
                CASE
                    WHEN basis."overlay" THEN imported.outcome
                    WHEN (latest.phase = 'dead'::text) THEN 'lost'::text
                    WHEN ((latest.phase = ANY (ARRAY['closed'::text, 'invoiced'::text])) AND (p.last_closed_at IS NOT NULL)) THEN 'won'::text
                    ELSE NULL::text
                END AS outcome,
                CASE
                    WHEN basis."overlay" THEN imported.closed_on
                    WHEN ((latest.phase = 'closed'::text) AND (imported.phase = 'closed'::text) AND (imported.phase_at >= p.last_closed_at) AND (imported.outcome IS DISTINCT FROM 'lost'::text)) THEN imported.closed_on
                    WHEN ((latest.phase = ANY (ARRAY['closed'::text, 'invoiced'::text])) AND (imported.phase = 'invoiced'::text) AND (imported.closed_on IS NOT NULL) AND (imported.outcome IS DISTINCT FROM 'lost'::text) AND (COALESCE(p.last_open_or_lost_at, '-infinity'::timestamp with time zone) <= imported.phase_at)) THEN imported.closed_on
                    WHEN (latest.phase = 'dead'::text) THEN ((latest.happened_at AT TIME ZONE 'America/Chicago'::text))::date
                    WHEN (latest.phase = ANY (ARRAY['closed'::text, 'invoiced'::text])) THEN ((p.last_closed_at AT TIME ZONE 'America/Chicago'::text))::date
                    ELSE NULL::date
                END AS closed_on) state)
)
```

</details>

## Columns

| Name              | Type                | Default | Nullable | Children | Parents | Comment |
| ----------------- | ------------------- | ------- | -------- | -------- | ------- | ------- |
| closed_on         | date                |         | true     |          |         |         |
| cohort            | text                |         | true     |          |         |         |
| deal_id           | uuid                |         | true     |          |         |         |
| invoiced_on       | date                |         | true     |          |         |         |
| outcome           | text                |         | true     |          |         |         |
| parked            | boolean             |         | true     |          |         |         |
| phase             | text                |         | true     |          |         |         |
| phase_entered_on  | date                |         | true     |          |         |         |
| phase_entry_basis | text                |         | true     |          |         |         |
| phase_events      | deal_phase_change[] |         | true     |          |         |         |
| phase_source      | text                |         | true     |          |         |         |

## Referenced Tables

| Name                                                    | Columns | Comment | Type       |
| ------------------------------------------------------- | ------- | ------- | ---------- |
| ['old_system'::text]('old_system'::text.md)             | 0       |         |            |
| [next.deal_phase_change](next.deal_phase_change.md)     | 12      |         | BASE TABLE |
| [history.prior_phase](history.prior_phase.md)           | 0       |         |            |
| [next.deal](next.deal.md)                               | 20      |         | BASE TABLE |
| [phases](phases.md)                                     | 0       |         |            |
| [next.deal_invoiced](next.deal_invoiced.md)             | 2       |         | VIEW       |
| [next.imported_deal_board](next.imported_deal_board.md) | 11      |         | BASE TABLE |
| [LATERAL](LATERAL.md)                                   | 0       |         |            |
| [latest.happened_at](latest.happened_at.md)             | 0       |         |            |
| ['lost'::text]('lost'::text.md)                         | 0       |         |            |

## Viewpoints

| Name                        | Definition                                                                  |
| --------------------------- | --------------------------------------------------------------------------- |
| [Deals](viewpoint-deals.md) | Tables in this area and their foreign keys, including links to other areas. |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
