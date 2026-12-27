# Search

Search finds people, companies, deals and deal-filed emails by name, property address, phone number, stored email or domain, or email subject. Matched deals rank exact name matches first, then open deals before closed or lost deals, then most recent activity. Keep one result per identity. A person's result names their current company and carries their matched deals and the role-less company they work at, so in All those records leave the Deals and Companies groups; their chips still count them, and any chosen filter shows each record in its own group. A matched role-less practice keeps its own result while it has a deal no person carries, so that deal is not hidden under someone else. Distinct people who share a name keep separate results with disambiguating company or city where known. A related deal links to its own page, and a deal-filed email opens that message in the deal's activity tab.

The quick switcher opens immediately with Recent destinations, Pages and Actions without bulk fetches. Use Pages to find sidebar and account menu destinations, Relationships or Territory Radar. As a partner types, it queries ranked server-side search (`/api/engine/find`, `search.v1`) with debouncing and stale-response cancellation to find Deals, Contacts, Files and Emails by name, property address, phone number, email or domain, or subject; it no longer fetches Home inbox tasks.

<a name="L11"></a>

Scope and saved views apply to the current results. Show the count of visible records and the vocabulary partners already see on their screens. An action result shows the instruction and its record without repeating the name when the instruction already gives it.

## Layout

The header says Search. The band below it holds the search field and Search, a filter and count for each kind with matches, and the result count at the right. Recent searches sit under the band. **Save search** opens the saved searches at the foot of the page. To save one, enter a search and give it a name. Reset appears when saved searches exist.

Results are grouped by kind under quiet headings that stay in view while the list scrolls. Each result shows its name. Details and links to deals appear below the name when available. Straight hairlines separate rows. Hover, selection or keyboard focus hides the hairlines around that row, and selection or keyboard focus draws a rounded ring.

Clicking a result opens its facts and linked deals in the reading pane on the right. Ask Doc sits beneath them. A question opens beside Search for review, linked to the selected deal, lead or client when available. For other matches the question includes the name. Each result keeps its own unsent question while Search stays open. Open, Enter on a result or a double click opens the record on its own screen. Close or Escape closes the pane.

On a computer the page fills the screen and never scrolls; the results and the pane each scroll themselves. On a computer the field gives up width before the pills do. A matched word in a name is set heavier, never underlined. On a phone the page scrolls, the pills take their own row under the field and slide to the screen's edge, where a › shows while more pills sit past it, and a tapped result opens in a sheet from the bottom with Open and Close. Long names and deals wrap rather than being cut off, and every field, button, pill and result is at least 44px tall on a touch screen.
