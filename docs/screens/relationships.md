# Relationships

Relationships shows who knows whom: vendors, clients, leads, deals and contacts, and the links between them. A partner uses it to find a warm path to someone, see who sends deals, and open the record behind a name.

## What a partner sees and does

**Relationships** in the quick switcher opens **Deal team**. **Open full map** on a client or deal record opens Deal team there. On a vendor or lead record it opens the earlier page.

### Deal team

Deal team answers one question for each service a deal needs: who should the client meet next, or has the client already settled it? A deal and one service make one seat.

The list groups seats by where the client stands and shows the exact count of each group. Each seat names the deal, the service, the market, the due date and the partner who owns it. A seat without a place reads **market unknown**. Search finds a person, firm or deal, and the list narrows by service and by partner.

A seat opens with one sentence that says what to do, then the reason, any limit and the facts behind it. **Record the client's answer**, **Record names offered** and **Record the client's choice** each open a short form. An action that cannot run yet says why. Recording sends nothing to anyone.

**Who can be offered** shows three names first and always gives the full count of people, known firms and people whose firm is uncertain. Two names at one firm say so. **Check first** lists people who cannot be offered until the missing facts are on record. **Leave out** beside a name, or **Who else?** for several people or a whole firm, compares again at once. Back and reload keep the names left out, a shared link does not, and one tap restores each. Nothing about a comparison is saved.

Choosing a fact shows where it came from: the sentence, date, source, partner and any record that disagrees. A date nobody recorded reads **Date unknown**, and a suggested fact counts for nothing until a partner confirms it.

A wide window shows the list, the seat and the evidence side by side. A narrower one shows the list or the seat and opens evidence in a dialog. A phone stacks each seat, uses bottom sheets and scrolls the page. Escape closes only the top sheet and returns to the button that opened it. Back restores the seat, search, filters, names left out, scroll position and focus.

A person who is both a client and a vendor chooses which one to open. A link whose person, deal, role or service don't go together says so and offers **All seats**.

- **Read-only:** search, filters and comparisons work. Every change is off and says why.
- **Before the Engine has Deal team:** the page reads **Relationships is updating** with **Retry**. Introductions and Referrals still open.
- **A failed refresh:** the seat stays on screen, says it may be out of date and turns changes off until a refresh works.
- **Someone else saved first:** the form keeps what the partner chose, shows what the seat says now, names a new client and waits for another save. A refresh behind an open form never moves the draft to the new client.
- **A save whose reply was lost:** saving the same choice again repeats the first save, so names are never offered twice.
- **Nothing to show:** an empty list offers one next move and never looks like an error.

### Earlier views

**Introductions** and **Referrals** open the earlier page until their new views ship, and its **Deal team** link returns. Saved links to Network, Deal Teams, List and Referrals, and links that name a record without the new view, also open the earlier page.

**Network** opens on category tiles on computers and phones. Tiles show counts for Clients, each recorded vendor type, and any other groups in the network. Pick a tile to see the records in that category with their type, location and connection count. Pick a record to center the map on it, or use **Centered on** to find a person by name. **← All categories** returns from the category list or the focused map and clears the chosen record from the address.

The header holds **Network**, **Deal Teams**, **List** and **Referrals**, then the pane toggle. The band holds **Centered on** (**Deal** on Deal Teams), owner scope and **Filter**. Filter narrows the tiles, category lists and other views by name, kind, territory or vertical. The address keeps the view, the chosen record and filters. A link with `?node=` opens the chosen record in Network unless the link names another view. The status line shows when Relationships was last updated and how much the view shows.

**Network** fills the screen without page scroll and maps people. One record sits in the middle, sized to its name, with its count of open deals. The map sits in the middle of a tall window. **Connected from** on the left shows who introduced, referred or links to it. **Connects to** on the right shows who it introduced, referred, knows, works with or can introduce. Each card shows the name, kind and territory, and how the two are linked, including **via** and the introducer's name when available. A vendor reads as its type and city, such as **CPA · City**. An empty side shrinks to **Connected from 0 · None yet** (or **Connects to 0 · None yet**). Lines leave the focused card from separate points through separate gutters and end in an arrowhead where the link has a direction, or a dot where it doesn't. A referral uses a heavier line and an offered introduction uses dashes ending in an arrowhead. The legend names each shape and line.

Each side shows six records first. **Show N more** shows the rest inside that column. Choosing a side card moves it to the middle and adds it to the trail, which appears after the first move. Choosing a name in the trail returns to that record. **Warm paths** sit directly under the map and show up to three people two or three steps away. Each path is a plain row. Each name carries its shape, each arrow is one hop out from the record in the middle, the number of contacts sits at the row's trailing edge, a fork adds its paths, and an offered introduction adds its label.

**Team coverage and referral outcomes** opens below Warm paths and at the end of the current Monday review. It shows where the team needs a lender, counsel or contractor and which introductions partners can follow up on. Help received and help given have separate totals. An outcome without dated evidence reads **unknown**.

**Deal Teams** shows one deal's people in up to three columns. The referrer and the people they brought appear on the left, the deal owner's team in the middle, and the client and the client's own people on the right. **Deal** chooses among deals with people on them, largest team first. The address keeps the choice. A strip shows who referred the client, who owns the deal and its phase. Each card names the person and their kind and territory. Seats show the person's role on the deal and how they joined when a recorded link shows it. Both cards show recorded relationships between people in different columns. Selecting one draws a link to connected people in neighboring columns. Empty columns are omitted.

Choosing a card selects it in the reading pane. The pane shows the record's territory, owner and referral record, any note or next step the address named, then **Introductions on offer** and **Connections**. Each connection is a row that selects that record, so every record on the map can be reached from the keyboard without the map. **Open deal**, **Open client** or **Open vendor** opens the full record page where one exists.

**List** shows every record that matches the filters as one table, grouped by kind with a count, one line each: name, territory, owner and number of connections. **Referrals** shows who has sent deals, with won, lost and open counts and the win rate, then the introductions on offer. Clicking a row selects it into the pane.

On a phone the views sit above the content and List rows read in two lines. Network and Deal Teams stack their columns. Tapping a side card moves it to the middle. Tapping the focused record opens a bottom sheet with the same contents as the pane.

**Review introduction** opens a short form that records a requested introduction. It sends no message. Willingness to introduce stays unconfirmed until the partner hears back.

**Introductions found in email** shows explicit introductions from messages in your mailbox that are filed to a deal. Review who introduced whom, the deal and the exact words before confirming. Confirmation adds the connection to the shared network and keeps the quote in your mailbox.

Keep the chosen record and the last successful result after a failed refresh and offer Retry. A signed-out view clears every record from the page. [Deal team checks](../../app/test/relationships-team-view.browser.ts) · [Spatial regressions](../../app/tests/regressions/relationships-spatial.e2e.ts)
