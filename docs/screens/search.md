# Search

- [ ] Before a search, the page shows the search box and its Search button. Typing searches after a short pause. Search or Enter submits immediately. Clearing the box clears the results.
- [ ] Search finds people, companies and deals by name. A full email address or domain finds the people and companies with that stored address. A bare domain also finds records with that exact name.
- [ ] Each person or company appears once, with its roles, city when recorded and the names of linked deals not already listed under Deals. People or companies with the same name each get their own result.
- [ ] Each result's name opens its record. Deals open their deal page. Clients and vendors open their directory record. Leads on the Leads board open their drawer. Other people and companies open their record in Relationships. Each linked deal name opens its deal page.
- [ ] Cmd+K on a Mac, or Ctrl+K elsewhere, opens search from any page. Its results open the same way: leads open their drawer on Leads, clients and vendors open their directory record, other people and companies open Relationships.
- [ ] The quick switcher lists each party once by ID. People with the same name show their city or current company when recorded.
- [ ] The quick switcher shows what to do and the record it is about. If the instruction names the record, the switcher shows that name once. Legacy Enrich tasks and cancelled tasks stay out.
- [ ] The result count covers the visible records. Deal phases and owners use the words shown on Deals. Deal matches and linked deals show their reference when available. Other labels use partner-facing names and terms.
- [ ] After a search, Scope narrows the visible results. Saved views can save, open, rename or reset searches on this device.

## Reads

| Entry          | Read                                                  | What it supplies                                                                                                                        |
| -------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Search page    | `GET /find` with `x-doctorcre-search: search.v1`      | Matching people, companies, deals, linked deals, and deal files.                                                                        |
| Quick switcher | `GET /relationships?contract=relationship-network.v1` | Party IDs and destinations. The new schema includes the party's `city` and most recently started current `company_name`, when recorded. |
| Quick switcher | Deals board and Home inbox                            | Task destinations. Both reads exclude cancelled steps.                                                                                  |

Deal matches and linked deals in `search.v1` can include `ref` for display. It uses the deal's copied reference when available and the canonical deal ID otherwise. Links open the deal by `id`.

On the new database, the signed-in Search read returns up to 15 filed deal documents in `files`. It matches part or all of the stored filename, ignoring case. Each result gives the filename and document ID as `name` and `id`, plus `deal_id` and `deal_name` for the deal page. Both partners can find files on either partner's deals.
