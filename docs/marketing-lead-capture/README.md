# Marketing lead capture: inquiries from marketing links become attributed leads

This is the Gate 1 drawing for [#2326](https://github.com/DoctorCRE/doctorcre-engine/issues/2326), Phase 2C of the marketing engine. It is reconciled against Engine `1d9429f6811411e7821f101710a000811f2facff`, which already includes Phase 2B paid ads ([#2312](https://github.com/DoctorCRE/doctorcre-engine/pull/2312)).

Open [the blueprint](blueprint.html) for the owner-facing diagrams and previews of the inquiry page, the Leads card and the Scorecard line. The pages below are the engineering contract.

| Page                            | What it covers                                                                               |
| ------------------------------- | -------------------------------------------------------------------------------------------- |
| [Flows](flows.md)               | Steps `MI-1`..`MI-10`: the click, the page, the gates, the one-transaction record, the reads |
| [Schema](schema.md)             | New tables, columns, constraints, triggers and grants                                        |
| [Contracts](contracts.md)       | Bindings, secrets, routes, status codes and wire shapes                                      |
| [Screens](screen.md)            | The public inquiry page, Leads board and drawer, Inquiries pane, Scorecard line              |
| [Keep or drop](keep-or-drop.md) | What the build keeps at the pin, and the executable source probe                             |
| [Verification](verification.md) | Probe record, negative controls, replay table, before-dispatch and after-deploy checks       |
| [Views](views/)                 | Diagrams used here and in the blueprint                                                      |

## Outcome in plain words

A practice owner taps a link in a DoctorCRE post or paid ad, lands on a short DoctorCRE page for the offer (a lease timeline audit, a lease math review or an own-versus-lease model), and sends their name and an email or phone. In that moment DoctorCRE records them as a new, unclaimed lead found by that post or ad. The lead shows up on the Leads board marked **New inquiry**, and the Marketing Scorecard counts it, so cost per lead for that ad moves without anyone typing in where the lead came from. Someone already in DoctorCRE who sends the form is not added twice; their record shows the new inquiry instead.

## Scope

1. **Offer links.** A post or ad link can point to an offer instead of an outside page. Its redirect lands on that offer's inquiry page with the link's code in the path, so attribution survives the redirect without changing `/go/`.
2. **Hosted inquiry page.** A first-party, phone-first form on the dedicated `go` host (`go.doctorcre.com` in production, `go-staging.doctorcre.com` in staging), served by the Engine.
3. **Protected submit.** Origin check, a per-IP rate limit, a sealed form nonce and Cloudflare Turnstile run before the database. A repeated submit of one form writes nothing.
4. **One transaction.** The prospect's party, contact details, unclaimed lead and tracked-link attribution, or an inquiry on an existing record, commit together or not at all.
5. **Partner view.** A **New inquiry** marker on the Leads card, an Inquiries section in the drawer, an Inquiries pane for review, and inquiry counts on the Scorecard.

## Non-goals

- Meta Lead Ads instant forms (Q2: a separate Phase 2D).
- Posting a form from the brokerage website or any other outside site (Q1).
- Automatic merging or name matching. Partners settle unclear identity with the existing tools.
- Emailing or texting the prospect, notifying partners by push, or assigning an owner. A new lead is unclaimed.
- Editing offers from the App. Offers are reviewed data.
- Changing `/go/`, the manual attribution route, cost per lead's formula, or Phase 2B's caps and controls.

## Decisions this drawing makes

| ID  | Decision                                                                                                                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-1 | An accepted inquiry from someone new becomes a lead at once, as the issue asks; it does not wait as a candidate.                                                                                                                                  |
| D-2 | An offer link's destination is its own inquiry page (`tracked_link_offer_page`), so the code arrives in the page's path and the redirect is unchanged.                                                                                            |
| D-3 | The page is served by a new `MarketingInquiry` Engine entrypoint behind the dedicated `go` host (`MARKETING_INQUIRY_ORIGIN`), a sibling of `ClientPortal`. It has no route on the Engine's own hostname and shares no paths with client websites. |
| D-4 | The submit copies the portal sign-in gate order with its own rate limit, Turnstile widget and form secret, so neither flow's limits or keys affect the other.                                                                                     |
| D-5 | The form's `submission_id`, issued when the page is served, is the inquiry's primary key. Double taps, refreshes and races write one row.                                                                                                         |
| D-6 | Matching is exact on the canonical email or phone only. Names never match.                                                                                                                                                                        |
| D-7 | An inquiry from a known contact adds no lead and no attribution, so cost per lead counts new prospects only.                                                                                                                                      |
| D-8 | No IP address, user agent, token or cookie is stored; prospect details never reach logs or error bodies. A filled honeypot answers as success and saves nothing.                                                                                  |
| D-9 | Offers are reviewed SQL rows (`inquiry_offer`), like Phase 2B's monthly ceiling.                                                                                                                                                                  |

## Owner-approved decisions (Gate 1 signed off 2026-12-07)

All five decisions were approved by the owner with Q1 updated to a dedicated `go` subdomain (`go.doctorcre.com` / `go-staging.doctorcre.com`) instead of `share.doctorcre.com`:

- **Q1 · Where the form lives (Approved — dedicated `go` subdomain):** First-party DoctorCRE page at `<MARKETING_INQUIRY_ORIGIN>/inquire/<code>` (`https://go.doctorcre.com/inquire/<code>` in production, `https://go-staging.doctorcre.com/inquire/<code>` in staging), routed by Cloudflare Custom Domain directly to `MARKETING_INQUIRY`. Eliminates all coupling with `share.doctorcre.com` and drops any `deal_client_website` slug reservation.
- **Q2 · Meta instant forms (Approved):** Separate Phase 2D.
- **Q3 · Who counts as the same person (Approved):** Exact canonical email or phone only, never name. One match records `known_contact` without adding a lead or attribution; two or more records hold as `needs_review`.
- **Q4 · Bot and spam protection (Approved):** Dedicated Turnstile widget for the `go` host, 5 submits/min per IP digest (`INQUIRY_SUBMIT_LIMIT`), 30-minute signed form cookie, and hidden honeypot field.
- **Q5 · What the form asks and says (Approved):** Three core offers; name + email or phone required; practice, city, lease timing, and note optional; consent line `"By sending this you agree that DoctorCRE may contact you about your request."`

## System boundaries

- **Engine Worker and `next` database.** One migration (`schema/add-marketing-inquiries.sql`), one entrypoint (`MarketingInquiry`), one partner router (`marketingInquiries`), one origin var (`MARKETING_INQUIRY_ORIGIN`), one rate-limit binding (`INQUIRY_SUBMIT_LIMIT`) and three secrets.
- **App Worker.** Dedicated `go` custom domain (`go.doctorcre.com` / `go-staging.doctorcre.com`), one service binding (`MARKETING_INQUIRY`), and one host branch in `app/src/worker.js`. One Leads pane, one card marker, one drawer section and one Scorecard line.
- **Cloudflare Turnstile.** Reached only from the submit, outside any database transaction, with a 5-second timeout.

All examples in this folder are made up. Partners appear as `partner_a` and `partner_b`, prospects and practices as `Dr. Example Prospect`, `Oak Dental`, `Pine Family Dental` and `Cedar Smiles` in `Harbor City`, hosts end in `example.test`, and phone numbers are in the reserved `555-01xx` range.
