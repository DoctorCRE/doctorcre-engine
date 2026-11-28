# Follow a client to a deal and its knowledge

This example is made up. A dentist is a client with a lease deal at one property in the fictional Pinehaven metro. The lines show how to find related records; the column named on each line belongs to the table named in that label. Some links are optional, so an actual record may not have every branch shown.

```mermaid
flowchart TD
    P["Dentist: person (party)"] -->|"party_role.party_id"| R["Client role (party_role)"]
    R -->|"client_vertical.party_id, role"| V["Practice record (client_vertical)"]
    R -->|"deal_party.party_id, client_role"| DP["Client on deal (deal_party)"]
    DP -->|"deal_party.deal_id"| D["Lease deal (deal)"]
    D -->|"deal_property.deal_id"| DP2["Deal property (deal_property)"]
    DP2 -->|"deal_property.property_id"| B["Property"]
    D -->|"deal.market_id"| M["Pinehaven market (market)"]
    B -->|"property.county_fips = market_county.county_fips"| MC["Market county (market_county)"]
    MC -->|"market_county.market_id"| M
    B -->|"property_territory.property_id"| PT["Property territory view"]
    PT -->|"property_territory.territory_id = territory_piece.territory_id"| TP["Market territory piece"]
    TP -->|"territory_piece.market_id"| M
    M -->|"deal.market_id"| OD["Other deals in market"]
    OD -->|"deal_party.deal_id"| OP["Deal participants (deal_party)"]
    OP -->|"deal_party.party_id"| PARTY["Listing agents and other parties"]
    MC -->|"market_county.county_fips = property.county_fips"| MP["Properties in market"]
    MP -->|"offer.property_id"| OF["Offer round and rent"]
    M -.->|"knowledge_scope.market_id"| MS["Market observation scope"]
    MS -.->|"knowledge_scope.item_id, version"| OBS["Market observation revision"]
    DP2 -->|"lease.deal_id, property_id"| L["Lease"]
    D -->|"document.deal_id"| DOC["Document"]
    D -->|"activity_about.deal_id"| AA["Activity link (activity_about)"]
    AA -->|"activity_about.activity_id"| A["Activity"]
    V -.->|"client_vertical.practice_type = knowledge_scope.practice_type"| S["Applicable scope (knowledge_scope)"]
    R -.->|"party_role.practice_stage = knowledge_scope.practice_stage"| S
    D -.->|"deal.kind = knowledge_scope.deal_kind"| S
    D -.->|"deal.kind = workflow.deal_kind"| W["Deal workflow"]
    W -.->|"playbook_step.workflow_id"| PS["Ordered step (playbook_step)"]
    PS -.->|"playbook_step.workflow_id, version"| WR["Workflow revision (knowledge_revision)"]
    PS -.->|"playbook_step.todo_key = todo.key"| T["To-do (todo)"]
    D -.->|"deal_todo_progress.deal_id"| PR["Deal progress (deal_todo_progress)"]
    T -.->|"deal_todo_progress.todo_key"| PR
    S -.->|"knowledge_scope.item_id, version"| KR["Knowledge revision: playbook or guidance"]
    KR -.->|"knowledge_revision.item_id"| KI["Knowledge item"]
    KR -.->|"knowledge_source.item_id, version"| KS["Source (knowledge_source)"]
    KS -.->|"knowledge_source.deal_id"| D
    KS -.->|"knowledge_source.document_id"| DOC
    KS -.->|"knowledge_source.activity_id"| A
```

The county match establishes the property’s market. The territory path shows the market piece used by the view, alongside any other pieces in the territory. A deal can name its market before a property is chosen. Market rents come from offer rounds at properties in that market, whether or not those deals name the market. The participant role identifies the part each party played; not every deal has a listing agent.

Solid lines are built. Dotted lines are drawn in [#1520](https://github.com/DoctorCRE/doctorcre-engine/pull/1520), not built yet. A matching value is a selection, not a direct foreign key between the two records. Workflow selection also considers renewal and fallback rules. A scope can have several selectors; all named selectors on a row must match. General guidance can have no scope. Missing traits do not match named selectors. See [what people and jobs read](../knowledge/reads.md#open-the-deal-workflow).

| Hop                                                                                                                                 | Status and source                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Person to client role and practice record                                                                                           | Built. [People](tables/viewpoint-people.md) and [clients](tables/viewpoint-clients.md).                                                                                                                         |
| Client role to deal through deal party                                                                                              | Built. [Deals](tables/viewpoint-deals.md).                                                                                                                                                                      |
| Deal to property, lease, document and activity                                                                                      | Built. [Property](tables/viewpoint-property.md), [leases](tables/viewpoint-leases.md), [deals](tables/viewpoint-deals.md) and [activity](tables/viewpoint-activity.md).                                         |
| Deal to market; property to market by county and territory                                                                          | Built. [Markets and territories](../new-database.md#markets-and-territories) and [territory view](../../schema/next.sql).                                                                                       |
| Market to other deals and their participants                                                                                        | Built. [Deals](tables/viewpoint-deals.md).                                                                                                                                                                      |
| Property in market to offer rounds and their rents                                                                                  | Built. [Rents and expenses](../new-database.md#markets-and-territories) and [offer](tables/next.offer.md).                                                                                                      |
| Market to scoped market observations                                                                                                | Drawn in #1520, not built yet. [Practice traits and knowledge](../knowledge/tables.md#practice-traits-and-knowledge).                                                                                           |
| Practice counts by vertical and demographic measures; knowledge scoped to a town inside a market; an everything-about-a-market read | Not designed yet, [issue #1529](https://github.com/DoctorCRE/doctorcre-engine/issues/1529).                                                                                                                     |
| Practice type, practice stage and deal kind to scope; deal kind to workflow                                                         | Drawn in #1520, not built yet. [Practice traits and knowledge](../knowledge/tables.md#practice-traits-and-knowledge) and [workflows](../knowledge/tables.md#workflows-and-progress).                            |
| Workflow to steps and to-dos; deal and to-do to progress                                                                            | Drawn in #1520, not built yet. [Workflows and progress](../knowledge/tables.md#workflows-and-progress). Today's checklist already uses deal evidence, but these tables are proposed.                            |
| Scope to revision and item; revision to sources and cited records                                                                   | Drawn in #1520, not built yet. [Practice traits and knowledge](../knowledge/tables.md#practice-traits-and-knowledge). A source cites exactly one locator or record, so the three source lines are alternatives. |
