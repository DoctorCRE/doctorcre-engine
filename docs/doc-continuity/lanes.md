# Build lanes and integration

Gate 1 ends with owner approval of the exact drawing SHA and keep-or-drop table. This package has no build assignments. The coordinator files slice issues, pins the starting head and dependencies, and checks that each checkout includes the approved drawing.

The proposed cap is three builders. The [slice table](slices.md) owns the file assignments.

| Wave        | Lanes                                 | Start condition                                                                                                                              |
| ----------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 0           | Storage                               | Approved drawing and the reviewed #1818 schema prerequisite                                                                                  |
| 1           | Claim projection and settlement       | Storage complete and reviewed #1819 live source and read-pool interfaces available                                                           |
| 2           | Gate 0, Mac invocation, Worker backup | Claim result and dispatch interfaces pinned. Gate 0 begins after #1820. Mac and backup use the pinned refusal shape.                         |
| Integration | Coordinator                           | Merge the lane heads in dependency order, build generated types from the final schema, and run the full check and paired synthetic scenario. |

## Shared files

- Batch 2A storage edits to `schema/next.sql`, generated types and docs, and the source trigger wait for the reviewed #1818 schema. Preserve its knowledge visibility rules and dual-read source capture.
- Batch 2A claim edits to `engine/doc-queue.ts` and Gate 0 edits to `engine/doc-tools.ts`, `engine/doc-tool-session.ts`, and `engine/doc-prompt.ts` build on #1819 and #1820. Keep their read pools, budget exceptions, and validation paths.
- Batch 2A Mac and Worker runner edits build on the #1820 structured correction path. Extend that path for Gate 0 and keep one shared correction budget. The current pin is `"3"` and the #1817 drawing calls for `"4"`. Use a new version after the actual producer boundary. Preserve the existing compatibility path for older Links during rollout so they receive the legacy fresh claim shape and cannot resume.
- If a needed #1817 change is still in flight, use the reviewed producer prerequisite commit per Time Warp and retest against landed main before integration. Record the exact dependency commit in the lane brief. The Gate 1 probe remains pinned to `9a51a442` and its absence rows do not describe the integrated head.

After integration, a fresh Trace Writer and Trace Checker reconcile the expected trace before the run. Gate 3 brings one integrated synthetic run, independent review, and a checked fix round before the owner authorizes merge.
