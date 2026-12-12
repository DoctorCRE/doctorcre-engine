# Screens

What partners and prospects see. The build adds **Leads from marketing** to the [Leads brief](../screens/leads.md) and an inquiry line to the [Marketing Scorecard brief](../screens/marketing.md#scorecard). The [blueprint](blueprint.html) has previews of each. The screen holds no matching or attribution rule; it shows what the Engine returns.

## Brokerage header (public)

When `MARKETING_INQUIRY_BROKERAGE` is set, the brokerage name heads the hub, inquiry forms, thanks pages and privacy notice. It is bold and larger than the page heading. A configured advisor appears underneath with optional credentials and a rounded 56-pixel portrait. The optional direct contact line sits in the same header. [Public page metadata](contracts.md#public-page-metadata) uses the same brokerage name.

## Resource hub (public)

`GET /` on the `go` host is the bio link page. Under the heading "How we can help", the configured positioning sentence appears above one tappable card per offer listed in `MARKETING_HUB_LINKS` in that order. Each card shows the offer label above its ask and links to the inquiry page. The footer links to the privacy notice and shows the brokerage disclosure when configured. The six live offers are Lease timeline audit, Lease math review, Own-versus-lease model, Site benchmark, Florida rent tax check, and Healthcare lease and site checklist. With no active configured offer the hub answers "This page isn't available."

With a hosted checklist PDF configured, the checklist card invites visitors to enter their name and email and download the PDF immediately. Below the cards, **For healthcare CPAs, attorneys, lenders & practice advisors** introduces client-ready reviews. It uses the configured partner note or neutral copy and shows **Request a lease math review** and **Request a site benchmark** when those offers are available. It also links to the advisor contact line when displayed.

## Corridor market pages (public)

Public links under `/corridors/<slug>` open the published market page on the inquiry host. The site serves the [static HTML page](contracts.md#get-and-head-corridorsslug) as uploaded.

## Inquiry page (public)

Served on the dedicated `go` host (`MARKETING_INQUIRY_ORIGIN`). The form uses one column with the offer label as its heading and the offer's ask below it. The advisory forms show these fields in order.

1. **Your name (required)**
2. **Email (optional)**
3. **Phone (optional)**
4. **Practice name (optional)**
5. **Practice type (optional)**
6. **City (optional)**
7. **When does your lease end? (optional)** with choices Within 12 months, 12–24 months, 24–48 months, More than 48 months, and Not sure.
8. **Anything we should know? (optional)**
9. **Where did you first see or hear about us? (optional)** (`heard_about`)
10. The `sms_opt_in` checkbox starts unchecked. Its label reads "I agree to receive text messages about this inquiry at the phone number I provide. Reply STOP to opt out. (optional)"

The checklist requires name and email. When configured, a preview of the first page appears above the form. **Add practice details (optional)** reveals phone, practice type, city, lease timing and where the visitor first heard about the brokerage. The section opens automatically on refill if it contains a value or error. The quarterly brief checkbox starts unchecked and stays visible when practice details are collapsed.

The advisory hint below Email and Phone reads "Enter at least one contact method." The Turnstile widget follows the fields. When `MARKETING_INQUIRY_DISCLOSURE` is set, the brokerage disclosure appears prominently directly above **Send**. The general contact consent line sits below **Send** or **Get the checklist**, beside **Privacy notice**.

On a phone the form scrolls vertically. Input text is at least 16 pixels to prevent iOS from zooming. Errors appear below the affected fields and in a summary at the top that takes focus. The checklist thanks page offers **Download the checklist (PDF)** when the hosted HTTPS link is configured. The link opens in a new tab and the page tells the visitor an advisor will follow up by email. When the hub has an active audit link, the checklist confirmation invites visitors whose leases end within 18 months to request an audit and have their lease end and renewal notice dates handy. Thanks pages also offer **Read Before your 15-minute call (PDF)** when configured. They show the brokerage disclosure when configured and omit submitted values.

Error pages never name the database, Turnstile or the reason a submission matched. Every accepted submission gets the same thanks page for its offer.

## Privacy notice

The notice at `/privacy` shares the inquiry pages' brokerage header and disclosure. It explains what the details submitted on the site are used for and points to the advisor contact line when configured so visitors can request deletion or opt out.

## Leads board

A new marketing lead appears in **New**, unclaimed, as any new lead does. Its card adds:

- A source chip with the offer label, for example **Lease timeline audit**, and **Paid** or **Organic** after it.
- A **New inquiry** marker, styled as **New from email** is today, until a partner marks the inquiry seen.

An existing lead that sends another inquiry (`known_contact`) gets the same marker on its own card; no second card appears. The count, filters and stage lanes are the pin's.

## Lead drawer

An **Inquiries** section above recent evidence lists each inquiry, newest first: received time (Central), offer label, Paid or Organic with the post or ad name, then practice name, city, lease timing and note as the prospect wrote them. Both this section and the **Inquiries** pane show the practice type and **How they found us** when provided. **Quarterly brief** and **Text messages** each show **Opted in** when the prospect gave that consent. Email and phone appear in the drawer's existing contact block; for a `known_contact` the inquiry's email or phone is shown under the inquiry when it differs from the saved one, so the partner can add it with the pin's contact tools. **Mark seen** sits on each unseen inquiry.

## Inquiries pane

Leads' toolbar gains **Inquiries** with the open request count, hidden at zero. It opens a pane in the same place as an open lead. Each row shows name, offer, received time and outcome in plain words:

| Outcome         | Shown as                                   | Actions                             |
| --------------- | ------------------------------------------ | ----------------------------------- |
| `new_lead`      | "New lead"                                 | Open lead, Mark seen                |
| `known_contact` | "From <record name>, already in DoctorCRE" | Open record, Mark seen              |
| `needs_review`  | "Matches more than one record"             | Open each matched record, Mark seen |

The [response controls](../screens/leads.md#leads-from-marketing) show ownership, timing and review progress. Marking a request seen leaves the response pending.

For `needs_review` the row lists each matched record with "same email" or "same phone".

## Marketing Scorecard

**Paid ads this month** keeps its rows; leads and cost per lead now move on their own when a prospect sends an offer form from an ad. Under the paid and organic totals a line reads "Inquiries: 4 new leads, 1 already known, 0 to review", split paid and organic. **Last week** keeps its attributions count, which now includes inquiry leads.

## Open screen decisions

- Whether **Mark seen** also happens on claim (Q5 note; the drawing keeps them separate so a claim never hides an unread inquiry).
