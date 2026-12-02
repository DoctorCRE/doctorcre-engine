# Knowledge draft decisions

## Prior owner ruling

**D-BK-10, 2026-12-01.** “Reserve in-chat `propose_save(kind: "knowledge_draft")` offering both **Save draft for review** and **Approve live now** for immediate v2 ([#1824](https://github.com/DoctorCRE/doctorcre-engine/issues/1824), `BK-18`); do not build it in `#1817`.” [Brokerage knowledge decision log](../brokerage-knowledge/decisions.md)

## Settled scope from the design brief

| Flow           | Scope                                                                                                                                                                                                             |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `KD-1`, `KD-2` | Ask Doc proposes a `knowledge_draft` and the partner confirms through one of two explicit actions.                                                                                                                |
| `KD-3`, `KD-8` | The existing Doc confirmation route carries the explicit action, idempotency key, and edit overrides.                                                                                                             |
| `KD-4`, `KD-5` | Reuse the partner Knowledge draft writer and existing schema. Save for review leaves the revision in `draft` and outside Doc retrieval.                                                                           |
| `KD-6`, `KD-7` | Approve in the same transaction under the confirming partner's `app_user` ID. Knowledge becomes `approved`, or `reference` for a lesson. Retrieval follows the committed revision and current supersession rules. |
| `KD-2`, `KD-8` | Pair with `doctorcre-app` and preserve an Engine-first release order.                                                                                                                                             |

Gate 1 approval is pending. The wire shapes and compatibility projection are recommendations in this drawing. Owner decisions about the pinned schema boundaries remain in [Questions](questions.md).
