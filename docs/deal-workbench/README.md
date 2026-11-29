# Deals and the deal page

This drawing covers 26 approved ideas for Deals and its shared controls. It specifies the work left on the two pinned mains. The owner still needs to approve the drawing and answer the questions that affect implementation.

The Deals board and List use the same deal population and save rules. The deal page uses the same record on Overview, Plan, Activity, Tours, and Documents. The app owns device preferences, draft inputs, and navigation. The engine owns shared records, history, access checks, and saves. A draft for an outgoing email goes through Ask Doc and the approved send flow.

| Page                              | What it covers                                                                   |
| --------------------------------- | -------------------------------------------------------------------------------- |
| [Flows](flows.md)                 | Screen steps, inputs, results, state, and access boundaries                      |
| [Current state](current-state.md) | Pinned mains, source inventory, mounted routes, and keep or drop recommendations |
| [Slices](slices.md)               | File scope, dependencies, and acceptance for every remaining unit                |
| [Lanes](lanes.md)                 | Exclusive write ownership and integration order                                  |
| [Questions](questions.md)         | Decisions the owner needs to make, with costs and recommendations                |
| [Decisions](decisions.md)         | Approved source choices that the drawing carries forward                         |
| [Glossary](glossary.md)           | Terms used in this drawing                                                       |
| [Verification](verification.md)   | Fixtures and read-back across the engine and app                                 |

## Scope

The source is the November 29, 2026 ready queue, **After** only. It selects Deal documents, Deals app, Shared record controls, Deal workflow, Deal Plan, Change history, Shared date controls, Date reminders, and Deals spec. The After section has no Deals spec row. The Client portal access fact, redline comparison, general Doc skills, standing jobs, follow-up drafts, and live channel have their own assignments. This batch consumes their contracts where a slice names a dependency. It also consumes the page-aware panel decision referenced in the shared-record units. [Drawing issue](https://github.com/DoctorCRE/doctorcre-engine/issues/1629)

The [Deals screen](../screens/deals.md) and the [directory](../screens/clients.md), [Leads](../screens/leads.md), [Vendors](../screens/vendors.md), [Home](../screens/home-inbox.md), and [Calendar](../screens/calendar.md) screens remain the present-tense references until the corresponding slices ship. The [design principles](../design-principles.md) govern desktop and phone fit, hover, focus, and scrolling. [System](../system.md)
