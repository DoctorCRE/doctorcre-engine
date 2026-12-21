# Relationships

Relationships shows who knows whom: vendors, clients, leads, deals and contacts, and the links between them. A partner uses it to find a warm path to someone, see who sends deals, and open the record behind a name.

## What a partner sees and does

Open **Relationships** from the quick switcher. **Open full map** on a client or vendor record centers the map on that party.

**Network** opens on category tiles on computers and phones. Tiles show counts for Clients, each recorded vendor type, and any other groups in the network. Pick a tile to see the records in that category with their type, location and connection count. Pick a record to center the map on it, or use **Centered on** to find a person by name. **← All categories** returns from the category list or the focused map and clears the chosen record from the address.

The header holds **Network**, **Deal Teams**, **List** and **Referrals**, then the pane toggle. The band holds **Centered on** (**Deal** on Deal Teams), owner scope and **Filter**. Filter narrows the tiles, category lists and other views by name, kind, territory or vertical. The address keeps the view, the chosen record and filters. A link with `?node=` opens the chosen record in Network unless the link names another view. The status line shows when Relationships was last updated and how much the view shows.

**Network** fills the screen without page scroll and maps people. One record sits in the middle, sized to its name, with its count of open deals. The map sits in the middle of a tall window. **Connected from** on the left shows who introduced, referred or links to it. **Connects to** on the right shows who it introduced, referred, knows, works with or can introduce. Each card shows the name, kind and territory, and how the two are linked, including **via** and the introducer's name when available. A vendor reads as its type and city, such as **CPA · City**. An empty side shrinks to **Connected from 0 · None yet** (or **Connects to 0 · None yet**). Lines leave the focused card from separate points through separate gutters and end in an arrowhead where the link has a direction, or a dot where it doesn't. A referral uses a heavier line and an offered introduction uses dashes ending in an arrowhead. The legend names each shape and line.

Each side shows six records first. **Show N more** shows the rest inside that column. Choosing a side card moves it to the middle and adds it to the trail, which appears after the first move. Choosing a name in the trail returns to that record. **Warm paths** sit directly under the map and show up to three people two or three steps away. Each path is a plain row. Each name carries its shape, each arrow is one hop out from the record in the middle, the number of contacts sits at the row's trailing edge, a fork adds its paths, and an offered introduction adds its label.

**Team coverage and referral outcomes** opens below Warm paths and at the end of the current Monday review. It shows where the team needs a lender, counsel or contractor and which introductions partners can follow up on. Help received and help given have separate totals. An outcome without dated evidence reads **unknown**. Small groups stay private.

**Deal Teams** shows one deal's people in up to three columns. The referrer and the people they brought appear on the left, the deal owner's team in the middle, and the client and the client's own people on the right. **Deal** chooses among deals with people on them, largest team first. The address keeps the choice. A strip shows who referred the client, who owns the deal and its phase. Each card names the person and their kind and territory. Seats show the person's role on the deal and how they joined when a recorded link shows it. Both cards show recorded relationships between people in different columns. Selecting one draws a link to connected people in neighboring columns. Empty columns are omitted.

Choosing a card selects it in the reading pane. The pane shows the record's territory, owner and referral record, any note or next step the address named, then **Introductions on offer** and **Connections**. Each connection is a row that selects that record, so every record on the map can be reached from the keyboard without the map. **Open deal**, **Open client** or **Open vendor** opens the full record page where one exists.

**List** shows every record that matches the filters as one table, grouped by kind with a count, one line each: name, territory, owner and number of connections. **Referrals** shows who has sent deals, with won, lost and open counts and the win rate, then the introductions on offer. Clicking a row selects it into the pane.

On a phone the views sit above the content and List rows read in two lines. Network and Deal Teams stack their columns. Tapping a side card moves it to the middle. Tapping the focused record opens a bottom sheet with the same contents as the pane.

**Review introduction** opens a short form that records a requested introduction. It sends no message. Willingness to introduce stays unconfirmed until the partner hears back.

**Introductions found in email** shows explicit introductions from messages in your mailbox that are filed to a deal. Review who introduced whom, the deal and the exact words before confirming. Confirmation adds the connection to the shared network and keeps the quote in your mailbox.

Keep the chosen record and the last successful result after a failed refresh and offer Retry. A signed-out view clears every record from the page. [Spatial regressions](../../app/tests/regressions/relationships-spatial.e2e.ts)
