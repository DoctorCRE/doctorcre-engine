# Flows

Every step has a stable ID. "Prospect" means the person who fills in the form; "partner" means a signed-in DoctorCRE partner. Times are UTC instants unless a step says Central time; a "month" is Central (`America/Chicago`), as on the Paid ads tab. Wire shapes are in [contracts](contracts.md) and saved fields in [schema](schema.md). Every Engine module named here is new at the pin unless [keep or drop](keep-or-drop.md) says otherwise.

![Overview](views/01-overview.svg)

Shared state:

| State             | Where                                                       | Written by         | Read by                |
| ----------------- | ----------------------------------------------------------- | ------------------ | ---------------------- |
| Offers            | `next.inquiry_offer` (new)                                  | reviewed SQL (D-9) | MI-1, MI-4, MI-6, MI-8 |
| Offer link        | `next.tracked_link.offer` (new column)                      | MI-1               | MI-2, MI-4, MI-6, MI-9 |
| Click             | `next.link_click` (exists)                                  | MI-2, unchanged    | MI-9                   |
| Inquiry           | `next.marketing_inquiry` (new), insert only                 | MI-6               | MI-8, MI-9, MI-10      |
| Seen mark         | `next.marketing_inquiry_seen` (new), insert only            | MI-10              | MI-8, MI-10            |
| Prospect and lead | `party`, `party_email`, `party_phone`, `party_role` (exist) | MI-6               | Leads board            |
| Lead attribution  | `next.marketing_attribution` (exists)                       | MI-6               | Scorecard, Paid ads    |
| Form cookie       | `__Host-inquiry_form`, sealed, 30 minutes                   | MI-4, MI-5         | MI-5                   |

## MI-1 An offer link is minted

Friday intake and the ad draft accept `{ placeholder, offer }` in place of `{ placeholder, destination }` ([contracts](contracts.md#offer-link-input-mi-1)). In the same transaction that mints the code, the Engine writes `tracked_link (code, post_id, destination, offer[, ad_id])` with `destination = <MARKETING_INQUIRY_ORIGIN>/inquire/<code>`. `tracked_link_offer_page` refuses any other destination. The code rule and the `/go/` URL in the post text or Meta ad are the pin's.

## MI-2 The prospect clicks

`GET /go/<code>` is unchanged: it records `link_click` (with `is_bot` from the user agent) and answers `302` to the destination, which for an offer link is `/inquire/<code>` on the dedicated `go` host (`MARKETING_INQUIRY_ORIGIN`). The code is now in the page's own path (D-2). A prospect who copies the inquiry URL and opens it later is still attributed to that link, as a repeated click would be.

## MI-3 The inquiry host forwards

`app/src/worker.js` checks the request origin alongside `CLIENT_PORTAL_ORIGIN`: when `url.origin === env.MARKETING_INQUIRY_ORIGIN`, it returns `env.MARKETING_INQUIRY.fetch(request)`, passing the original request so `Origin`, `Cookie` and `CF-Connecting-IP` arrive unchanged, as the `ClientPortal` binding receives them today. A missing binding answers `503`. The share host (`app/src/share-host.js`) and `deal_client_website` stay completely untouched.

The inquiry host also serves the privacy notice, public assets and published corridor market pages on `GET` and `HEAD`. The notice uses the public branding bindings. Assets and [corridor pages](contracts.md#get-and-head-corridorsslug) read from `public-inquiry-assets/` in `POST_MEDIA`. These reads open no database transaction.

## MI-4 The inquiry page

`MarketingInquiry.fetch` routes `GET /inquire/:code` and `GET /inquire/:code/thanks` to `engine/marketing/inquiries/page.ts` and `POST /inquire/:code` to `submit.ts`. The GET reads, in one read-only transaction on `DATABASE`, the link and its active offer, then renders the form from a fixed template with every value HTML-escaped ([contracts](contracts.md#get-inquirecode-mi-4)). It issues a fresh `nonce` (16 random bytes, base64url) and `submission_id` (UUID v4) in the sealed form cookie. After a successful form or hub GET, the Worker schedules a page-view count with bot classification. The response does not wait for that write. It is laid out for a 360-pixel phone first: one column, 16-pixel side gutters, 44-pixel touch targets, native `type="email"`, `type="tel"` and `autocomplete` hints.

## MI-5 The prospect submits

The gates run in the order in [contracts](contracts.md#post-inquirecode-mi-5-mi-6), with the cheapest checks before the database, so a flood spends one rate-limit call per request and no Turnstile or database call. `verifyTurnstile` gains an `action` parameter (the portal passes `portal_magic_link`, unchanged); the inquiry passes `marketing_inquiry` and checks `hostname` against `MARKETING_INQUIRY_ORIGIN` and `cdata` against the cookie nonce. A failed challenge or expired form re-renders the form with the prospect's typed values and a new cookie, so nothing they typed is lost. The honeypot answers as success and saves nothing (D-8).

![Submit gates and matching](views/02-submit-and-match.svg)

## MI-6 Record the inquiry

`recordInquiry(writer, input)` in `engine/marketing/inquiries/record.ts` runs one `nextTransaction(…, "save", …)`. No Turnstile, Meta or other network call runs inside it.

1. If a `marketing_inquiry` row has `id = submission_id`, return it: a replay writes nothing (D-5).
2. Read the link with its offer. If it no longer exists or the offer is inactive, return `gone`. (`tracked_link` has no `UPDATE` grant for `engine`; the foreign key on insert still locks the link row automatically.)
3. Validate the fields against that offer. A checklist requires name and email and accepts optional phone, practice type, city, lease timing, self-reported source, and a quarterly brief consent checkbox. Other offers accept email or phone. Return field errors before creating any record. Stamp writes with the marketing inquiry job.
4. Take `pg_advisory_xact_lock(hashtextextended(<value>, 0))` for the canonical email and the canonical phone that are present, in ascending text order. The email key is the same one email lead promotion takes (`schema/next.sql:2108`), so a promotion and an inquiry for one address wait for each other. Then repeat step 1, so a racing submit of the same form replays instead of matching its own twin.
5. Find matches: the distinct `party_id`s with `party_email.address = email` or `party_phone.number = phone` (any extension). Names never match (D-6).
6. By the number of matches:
   - **None → `new_lead`.** Insert `party (kind 'person', name, city, how_found 'marketing_post', how_found_detail <offer label>)`; `party_email (address, label 'work', is_primary true)` when an email was given; `party_phone (number, label 'work', is_primary true)` when a phone was given; `party_role (role 'lead', stage 'new', owner_user_id null)`; `marketing_attribution (party_id, post_id, how 'tracked_link', link_code)`; then the inquiry with `party_id`.
   - **One → `known_contact`.** Insert only the inquiry with that `party_id`. No second party, no role change, no attribution: cost per lead counts new prospects only (D-7, Q3).
   - **Several → `needs_review`.** Insert only the inquiry with `party_id` null. A partner decides in MI-10.
7. Commit. The deferred triggers `lead_or_client_how_found`, `marketing_attribution_party_found_by_post` and `marketing_inquiry_new_lead_attributed` check the whole write at once; any failure rolls back everything.

Outcomes for MI-5: `recorded` and `replayed` answer `303` to the thanks page; `gone` answers the `404` page, invalid fields answer `400` with corrections, a `marketing_inquiry_pkey` violation (two submits of one form racing) is treated as `replayed`; any other error answers the `503` form page. The log line on failure is `Marketing inquiry not saved:` with `failureKind(error)` and, for a database error, the constraint name. It never includes the request body, a name, an email, a phone, an IP address or the cookie.

## MI-7 Thanks

`GET /inquire/:code/thanks` shows the offer label and a thank-you. A configured checklist PDF opens from the thanks page. The advisor follows up by email. When the hub has an active lease timeline audit link, a checklist visitor can open that inquiry from the confirmation page. Pressing back and sending the same form again replays step 1.

## MI-8 Partners see the lead

A `new_lead` appears on the Leads board in **New**, unclaimed, with the offer as its source and a **New inquiry** marker until a partner marks it seen ([screen](screen.md#leads-board)). A `known_contact` that is a lead gets the same marker on its existing card. The drawer lists every inquiry for the party. The board query adds `inquiry` and `new_inquiry` from `marketing_inquiry` and `marketing_inquiry_seen` ([contracts](contracts.md#lead-reads-mi-8)). Claiming is the pin's claim; it does not mark the inquiry seen.

## MI-9 The Scorecard moves

The `new_lead` row's `marketing_attribution` is the same row a partner would type at the pin, so the Scorecard's organic attributions, the Paid ads month's per-ad leads and cost per lead include it on the next read. The month read also shows inquiry outcomes, human inquiry page views and qualified conversations for paid and organic, plus a separate count of human hub-root views ([contracts](contracts.md#scorecard-reads-mi-9)).

## MI-10 Partners review inquiries

Leads gains an **Inquiries** button with the unseen count. It opens a pane listing `GET /api/engine/marketing/inquiries`. A `needs_review` row names the records it matched and why ("email", "phone"); the partner opens either record with the pin's links and settles identity with the pin's tools (add contact, merge). **Mark seen** saves `marketing_inquiry_seen` through `runNextSave`. Nothing in this step creates, merges or attributes a party automatically.

## Access and security boundaries

- The public routes are reachable only through the dedicated `go` host's service binding (`MARKETING_INQUIRY`); `MarketingInquiry` has no route on the Engine's own hostname, so `workers.dev` and preview URLs cannot serve the form.
- The public path holds no session, reads no partner data and writes page views and the rows in MI-6. It cannot read an existing party's details: a prospect learns nothing about whether their email was known, because every accepted submission answers the same thanks page.
- The partner routes use the pin's `partnerApi` session. Any partner can list and mark seen; there is no per-partner scope, as Leads has none.
- Prospect contact details live only in `next` rows and partner responses. They never reach logs, error bodies, `marketing_week`, Studio intake or Meta.
