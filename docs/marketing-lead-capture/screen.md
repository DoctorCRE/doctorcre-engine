# Screens

What partners and prospects see. The build adds **Leads from marketing** to the [Leads brief](../screens/leads.md) and an inquiry line to the [Marketing Scorecard brief](../screens/marketing.md#scorecard). The [blueprint](blueprint.html) has previews of each. The screen holds no matching or attribution rule; it shows what the Engine returns.

## Inquiry page (public)

Served on the dedicated `go` host (`MARKETING_INQUIRY_ORIGIN`). One column, the offer label as the heading and its one-sentence ask under it. Fields in this order, each with a visible label: **Your name**, **Email**, **Phone**, **Practice name**, **City**, **When does your lease end?** (Within 12 months, 1–3 years, More than 3 years, Not sure), **Anything we should know?**. A line under Email and Phone says "Email or phone — whichever you prefer." The Turnstile widget sits above **Send**. A short consent line sits under the button (wording is Q5).

On a phone the whole form fits a scroll of the page with no sideways scroll; inputs are at least 16 pixels so iOS does not zoom. Errors appear in place under each field and in a summary at the top that takes focus. After sending, the thanks page says "Thanks. Your advisor will be in touch." and nothing else that the prospect typed. When `MARKETING_INQUIRY_DISCLOSURE` is set, the form and thanks pages end with that brokerage disclosure line; DoctorCRE is software, not a brokerage, so the pages never name it as one.

Error pages never name the database, Turnstile or the reason a submission matched. Every accepted submission gets the same thanks page.

## Leads board

A new marketing lead appears in **New**, unclaimed, as any new lead does. Its card adds:

- A source chip with the offer label, for example **Lease timeline audit**, and **Paid** or **Organic** after it.
- A **New inquiry** marker, styled as **New from email** is today, until a partner marks the inquiry seen.

An existing lead that sends another inquiry (`known_contact`) gets the same marker on its own card; no second card appears. The count, filters and stage lanes are the pin's.

## Lead drawer

An **Inquiries** section above recent evidence lists each inquiry, newest first: received time (Central), offer label, Paid or Organic with the post or ad name, then practice name, city, lease timing and note as the prospect wrote them. Email and phone appear in the drawer's existing contact block; for a `known_contact` the inquiry's email or phone is shown under the inquiry when it differs from the saved one, so the partner can add it with the pin's contact tools. **Mark seen** sits on each unseen inquiry.

## Inquiries pane

Leads' toolbar gains **Inquiries** with the unseen count, hidden at zero. It opens a pane in the same place as an open lead. Each row shows name, offer, received time and outcome in plain words:

| Outcome         | Shown as                                   | Actions                             |
| --------------- | ------------------------------------------ | ----------------------------------- |
| `new_lead`      | "New lead"                                 | Open lead, Mark seen                |
| `known_contact` | "From <record name>, already in DoctorCRE" | Open record, Mark seen              |
| `needs_review`  | "Matches more than one record"             | Open each matched record, Mark seen |

For `needs_review` the row lists each matched record with "same email" or "same phone".

## Marketing Scorecard

**Paid ads this month** keeps its rows; leads and cost per lead now move on their own when a prospect sends an offer form from an ad. Under the paid and organic totals a line reads "Inquiries: 4 new leads, 1 already known, 0 to review", split paid and organic. **Last week** keeps its attributions count, which now includes inquiry leads.

## Open screen decisions

- Whether **Mark seen** also happens on claim (Q5 note; the drawing keeps them separate so a claim never hides an unread inquiry).
