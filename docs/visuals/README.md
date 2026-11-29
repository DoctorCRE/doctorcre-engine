# Visuals and app shortcuts

Drawing for [#1637](https://github.com/DoctorCRE/doctorcre-engine/issues/1637). The first outcome is a Plan that can draw the existing waterfall on real deals. The timeline reads and renderer shipped. The coordinator's November 29 read-back found no deal whose kind matched even one duration row. The first slice corrects kinds where the records support a correction. It leaves unproven kinds open for review.

| Unit  | Outcome                                                                                 |
| ----- | --------------------------------------------------------------------------------------- |
| V-01  | Put the right inputs behind the Plan waterfall and explain when a forecast cannot draw. |
| V-02  | Show when a client brought a vendor to a deal on the vendor's card.                     |
| V-03  | Let Doc draw a sourced table, chart or diagram where it helps explain the answer.       |
| G08   | Add from the page you are on with **+** or **N**.                                       |
| G21   | See your signed-in devices and sign out of one.                                         |
| T3-33 | Find words in all of a deal's earlier emails, notes and calls.                          |
| G20   | See when the other partner has the same deal open.                                      |
| G12   | Act on several leads or vendors and see what saved.                                     |

G22-rest is already built. The five agreed page chords and slash search are in the current shortcut registry.

## Read the drawing

- [Current state](current-state.md) records what main contains, the production evidence, and adjacent batch ownership.
- [Pictures](pictures.md) show the existing waterfall and the proposed states at computer and phone widths.
- [Flows](flows.md) names the reads, writes, and exits for each unit.
- [Slices](slices.md) gives acceptance and the [lane plan](lanes.md) assigns files.
- [Verification](verification.md) gives the source projection, synthetic trace and expectations.
- [Owner decisions](questions.md) lists the product choices that still need a ruling.

The November 25 timeline design used Joe's waterfall frame for vertical steps, a shared time scale, phase spans, diamonds and visible dependencies. The app already implements that grammar with its own controls and tokens. The November 29 continuation keeps it and repairs its inputs. The [Deal Workbench](https://github.com/DoctorCRE/doctorcre-engine/pull/1635), [Doc skills](https://github.com/DoctorCRE/doctorcre-engine/pull/1633), and [Home, mail and Calendar](https://github.com/DoctorCRE/doctorcre-engine/pull/1636) keep the work they already draw.

## Settled design decisions

- **Deal kind** is the kind stored on the deal. **Deal reason** describes why it started, such as renewal. The timing lookup uses the exact kind. Keep the [repo glossary](../glossary.md) and the existing workflow as the sources for names and order.
- **Recorded** dates come from a saved fact. **Expected** dates are computed from that workflow, adjustable lengths and saved targets. Keep the approved [deal-plan rules](../new-database.md#deal-plan) and the decision in [the decision log](../decisions.md).
- Keep the shipped waterfall and the date list below 1280 px. The projection and screenshots isolate the duration mismatch with the same renderer and synthetic dates. A missing kind or duration gets an explanation in the existing layout.
- The approved vendor diagram is the grouped tree. Client-made introductions have their own branch because they already have a separate saved attribution. Counts for partner-made introductions keep their original meaning.
