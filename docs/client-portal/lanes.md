# Build order and ownership

One parent batch, one integration branch and one pull request for #2084. The Gate 1 designer owns only this drawing. The coordinator records approval and the chosen runner before opening any lane.

## Dependency order

```text
CP1 database boundary
  └─ CP2 host, sign-in, sessions and stubs
       ├─ Lane B: CP3 preview ─ CP4 sharing and home ─ CP8 messages
       ├─ Lane C: CP5 documents ─ CP6 shortlist and tours
       └─ Lane D: CP7 websites and cutover
```

1. **Lane A · Foundation (serial).** CP1, then CP2 on the same lane. CP1 lands every table, role, policy and definer function the later slices use, so later lanes never edit `schema/client-portal.sql`. CP2 creates the portal host, sign-in and every _stub_ file in [slices.md](slices.md), wired once into the routers, the App host dispatch and the partner deal tab.
2. **Lanes B, C and D (parallel).** Each starts from the completed CP2 commit. Each slice writes only its own files. Lane B runs CP3, CP4, CP8 in that order because CP3 owns the tab buttons, CP4 the release controls the others display, and CP8 the composer in the same tab. Lane C runs CP5 then CP6. Lane D runs CP7.
3. **Integration.** The coordinator merges lanes B, C and D onto the integration branch in that order, regenerates generated files once, and runs the full check and the synthetic walkthrough in [verification.md](verification.md).

The builder cap is three concurrent workers after CP2, matching the three disjoint lanes. Before CP2 the cap is one.

## Exclusive ownership map

| Path or area                                                                                                                                                                                                                                         | Owner |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `schema/client-portal.sql`, `engine/client-portal/transaction.ts`, `scripts/test-database.ts`, `engine/database-drawings.test.ts`, `docs/database/*`                                                                                                 | CP1   |
| `engine/worker-entry.ts`, `engine/client-portal/{entrypoint,router,sign-in,turnstile,mail,session}.ts`, `app/src/worker.js`, `wrangler.jsonc`, `app/portal/sign-in.html`, `app/portal/confirm.html`, `app/src/portal/shell.ts`, `app/css/portal.css` | CP2   |
| `engine/client-portal/preview.ts`, `engine/deals/client-portal/access.ts`, `app/js/client-portal-link.js`, `app/css/deal-client-portal.css`                                                                                                          | CP3   |
| `engine/client-portal/home.ts`, `engine/deals/client-portal/sharing.ts`, `app/src/ui/client-portal/sharing.ts`, `app/portal/deal.html`, `app/src/portal/home.ts`                                                                                     | CP4   |
| `engine/client-portal/{documents,uploads,file-check}.ts`, `engine/deals/client-portal/requests.ts`, `app/src/ui/client-portal/requests.ts`, `app/src/portal/documents.ts`                                                                            | CP5   |
| `engine/client-portal/{properties,tours}.ts`, `engine/deals/client-portal/tours.ts`, `app/src/ui/client-portal/tours.ts`, `app/src/portal/{properties,tours}.ts`                                                                                     | CP6   |
| `engine/client-portal/websites.ts`, `scripts/client-portal-website-cutover.ts`, `engine/doc-skill-results.ts`, `app/src/ui/doc-chat.tsx`, `app/src/portal/website.ts`, legacy fixture portal deletions                                               | CP7   |
| `engine/client-portal/{messages,notices}.ts`, `engine/deals/client-portal/messages.ts`, `app/src/ui/client-portal/messages.ts`, `app/src/portal/messages.ts`                                                                                         | CP8   |

## Serialized shared files

| File                               | Order                                                                                    | Reason                                                      |
| ---------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `app/src/ui/deal-client-portal.ts` | CP2 (compose sections) → CP3 (buttons)                                                   | One partner tab hosts every section.                        |
| `app/wrangler.jsonc`               | CP2 (portal binding, origin, host) → CP7 (share host route, legacy pass-through binding) | One App config per environment.                             |
| `app/src/share-host.js`            | CP2 (stub that returns no match) → CP7                                                   | The share host takes effect only with CP7's redirect table. |

No lane edits `schema/next.sql`, `engine/worker.ts`, `engine/next-connection.ts`, `engine/attachments.ts`, `engine/deals/tours.ts` or `engine/phone-push/outbox.ts`. Portal code calls their exported functions. If a slice needs an edit there, it stops and asks the coordinator.

## File-lease checklist

- [ ] Gate 1 Proof block filled in every dispatch and pointing at an ancestor of the lane's checkout.
- [ ] Each lane claims its paths from the map above in the shared lease file before dispatch and releases them at integration.
- [ ] A serialized file is claimed by the next owner only after the previous owner's commit is on the lane base.
- [ ] Generated files are regenerated once on the integration branch, not hand-merged.
- [ ] Each worker's worktree is removed after its lane merges.
