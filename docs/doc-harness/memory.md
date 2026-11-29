# What Doc remembers

Chat history stays private. Use its last 12 answered turns to understand a reference such as "that deal" and reread the current record. Authoritative dates, commitments, amounts, ownership and contacts stay with their records. Mail, prior answers and model guesses cannot create preferences. [Private storage](../new-database.md#private-storage)

## Preference rows

Each row has a typed preference key, a value validated for that key, the scope and an update time. The scope comes from the key's definition. A team key has one current value for the team. Both partners use it by default and can edit it with the ordinary write proofs. A personal key has one current value per partner and only that partner can read or edit it. Every turn claim carries the team and personal preferences visible to the acting partner, with the key, label, scope, value and option label. On the Mac and on backup, the model uses the labels to judge which preferences fit the request. An explicit choice in the question takes priority for that answer. A missing row uses the default declared in the checked-in, approved preference-key definition. The definition supplies the same default to Settings and the claim. [Defaults and edits](questions.md#q7-preference-values-and-team-edits) · [Allowed choices](questions.md#q9-preference-choices)

| First key              | Scope    | Value and use                                                                                                                                                                                                                                     |
| ---------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Draft length           | Personal | **Short**, **Standard** (default), or **Detailed**. Apply the saved choice when writing or revising a draft. A one-time length request applies only to that reply.                                                                                |
| Deal comparison format | Team     | **Side-by-side table** (default) or **One section per deal**. A deal-comparison turn uses the saved format. S7 checks the claim input and output for both partners using the same two accessible deals. The engine still checks record citations. |

The S7 synthetic comparison uses the existing deal reads. A production comparison playbook and the separate **Compare LOIs** session keep their own scope. Website layout is another example of a team preference. Writing style, schedules and habits are examples of personal preferences. Their storage waits for an approved key and workflow.

## F9 Save or remove a preference

1. When the partner directly asks Doc to remember a named preference, validate its key and value and show the pending change and scope in Ask Doc. A one-time instruction applies to that turn. The pending change affects no current preference.
   Save a typed preference proposal with the answer, finish the turn and release its slot when the card appears. Reload the chat with the pending card and unchanged preference.
2. On confirmation, the engine rechecks the signed-in writer and stores the typed row. The next claim for a partner who can see the value gets it. Both partners use a team value without per-person share approval. Return the saved result and receipt. A retry with the same confirmation returns that result without another change, including after a lost response. A refused confirmation returns its refusal and leaves the preference unchanged.
3. Settings shows the team and personal values the partner can see. An authorized edit replaces that row. A delete removes that value and restores the preference-key default on the next claim for a partner who can see the preference. A missing, invalid or unauthorized edit does not change a row.
