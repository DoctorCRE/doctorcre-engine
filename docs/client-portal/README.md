# Client portal

Time-Warp drawing for [#2084](https://github.com/DoctorCRE/doctorcre-engine/issues/2084): clients can sign into their own portal to track deals, documents, tours and messages. The pinned base is `beee0fdb5483b2fec52ddc4cdeb60ab0e474bdec` from `origin/main`.

- One passwordless portal at `client.doctorcre.com`, served by the existing App Worker and a new named `ClientPortal` Engine entrypoint, with its own database login and FORCE row-level security.
- Clients see only what a partner explicitly shared on deals they are enrolled in. Partners open any client's portal in one click as a read-only broker preview.
- Deal progress and next step, requested uploads and shared files, shortlisted properties with reactions, whole-tour RSVP, Doc-built deal websites and a client message thread that lands in Deal Activity and Home.

| Page                              | Contents                                                                                                                                                                         |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Standalone drawing](index.html)  | Five interactive diagrams with pan, zoom and Fit, three plain-English cards under each, and Progress Board theme sync. Mermaid sources and rendered SVGs are in [views](views/). |
| [Flows](flows.md)                 | Every step with a stable ID: inputs, outputs, saved fields, refusals and trust boundaries.                                                                                       |
| [Current state](current-state.md) | Keep-or-drop table, mounted entry points, the pinned source probe runner and negative controls.                                                                                  |
| [Slices](slices.md)               | CP1–CP8 with exclusive file ownership and acceptance checks.                                                                                                                     |
| [Lanes](lanes.md)                 | Dependency order, parallel lanes, the ownership map and the file-lease checklist.                                                                                                |
| [Verification](verification.md)   | Hermetic RLS, sign-in, preview, upload, tour and message checks, phone journeys, staging mail and the synthetic walkthrough.                                                     |
| [Questions](questions.md)         | The eight owner questions, all resolved 2026-12-03, and one open scanner choice.                                                                                                 |
| [Decisions](decisions.md)         | Owner rulings, coordinator engine conventions and implementation choices settled here.                                                                                           |
| [Glossary](glossary.md)           | Portal terms and the table and binding names they map to.                                                                                                                        |

## Diagrams

| Diagram                               | Source                                                 | Overlaps | Connector crossings of nodes or labels | Crossings between connectors |
| ------------------------------------- | ------------------------------------------------------ | -------: | -------------------------------------: | ---------------------------: |
| Who can see what                      | [01](views/01-system-and-trust-boundaries.mmd)         |        0 |                                      0 |                            0 |
| Client sign-in and broker preview     | [02](views/02-client-sign-in-and-partner-preview.mmd)  |        0 |                                      0 |                            0 |
| Deal home and sharing                 | [03](views/03-deal-home-and-sharing-controls.mmd)      |        0 |                                      0 |                            0 |
| Files, properties, tours and websites | [04](views/04-documents-shortlist-tours-websites.mmd)  |        0 |                                      0 |                            0 |
| Messages and alerts                   | [05](views/05-messages-activity-and-notifications.mmd) |        0 |                                      0 |                            0 |

The diagrams were rendered with `@mermaid-js/mermaid-cli@11.4.2` using ELK, SVG text labels and the Foreman Mermaid configuration. Foreman's `render.mjs` reported `SVG overlap check passed for 5 diagrams.` A separate pass sampled every connector path and found no connector crossing another (10, 12, 7, 16 and 10 connectors). Each SVG then had its `<title>` added and Mermaid's `role` attribute and `!important` flags removed.

## Gate 1 Proof

| Field                      | State                                                                                                       |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Drawing branch             | `2084-client-portal-drawing`                                                                                |
| `approved_drawing_sha`     | Pending owner approval of the committed drawing.                                                            |
| `human_approval_ref`       | Pending. Product direction and the eight defaults were approved 2026-12-03 (see [decisions](decisions.md)). |
| `projection_passed`        | Yes. 47 of 47 pinned source probes passed.                                                                  |
| `negative_controls_3_of_3` | Yes. Inverted expectation, missing fence and dropped row each produced the expected failure and exit 1.     |
| `keep_or_drop_approved`    | Pending.                                                                                                    |
| Execution runner           | Pending the owner's choice.                                                                                 |

```text
PASS beee0fdb5483b2fec52ddc4cdeb60ab0e474bdec: 47/47 source probes
inverted (exit 1)
FAIL ENTRY-PORTAL: expected present, found absent
missing-fence (exit 1)
FAIL probe fence: expected one closed text fence
dropped-row (exit 1)
FAIL ordered probe IDs
```

Reproduce from the repository root with the script at the end of [current-state.md](current-state.md#negative-controls).

## Checks on this packet

- Biome 2.6.8 `ci docs/client-portal` exited 0 with zero errors.
- The App's private-name corpus scan over `docs/client-portal`, plus contact, address and credential pattern checks, found zero private names, contact details, addresses, live IDs, deal titles, vendor names or secrets. Every example name, email, address, amount and file is made up.
- Gate 1 covers the drawing and the pinned source inventory. Behavioral checks, staging mail delivery and the synthetic walkthrough belong to the build and are listed in [verification.md](verification.md).
