# Lanes

At most three builders run at once, one per lane. Lanes have disjoint write sets; no file appears in two lanes. Every lane starts from base `91fd7088fa5f157e09692da113f066a6188da409` after the drawing is approved.

| Lane            | Slices in order | Exclusive files                                                                                                                                          |
| --------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `engine-queue`  | E1              | `engine/marketing/queue.ts`, `engine/marketing/queue.test.ts`                                                                                            |
| `engine-studio` | E2              | `engine/marketing/templates.ts`, `engine/marketing/templates.test.ts`, `engine/marketing/brain.ts`, `engine/marketing/brain.test.ts`, `engine/worker.ts` |
| `app-screen`    | A1 → A2 → A3    | Every App file in [slices](slices.md), `app/test/marketing.browser.ts`, `app/css/marketing.css`, `docs/screens/marketing.md`                             |

## Serialized files inside `app-screen`

| File                            | Touched by, in order | Rule                                                                                                                                |
| ------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `app/src/ui/marketing.tsx`      | A1, A2, A3           | A1 owns view resolution, the switcher, syncs and the tab list with all five tabs; A2 and A3 only wire their tab bodies and schemas. |
| `app/css/marketing.css`         | A1, A2, A3           | Each slice appends one labelled block; no slice edits another's block.                                                              |
| `app/test/marketing.browser.ts` | A1, A2, A3           | Each slice adds its own `test(...)` cases and fixtures; shared fixtures change only additively.                                     |
| `docs/screens/marketing.md`     | A1, A2, A3           | Each slice updates the section it changes.                                                                                          |

## Start and integration order

1. Start all three lanes on the base.
2. Merge `engine-queue` (E1) and `engine-studio` (E2) into the integration branch as they finish; they touch no common file.
3. Merge `app-screen` after A3.
4. On the integrated head: `npm run check`, the source probe, the replay fixture, and the contract assertions in [verification](verification.md).

The batch plans one independent review and one fix round. After three review rounds on one family of finding, stop and question the premise.
