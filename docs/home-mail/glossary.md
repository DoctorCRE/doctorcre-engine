# Glossary additions

Use these additions alongside the [engine glossary](../glossary.md). The partner labels and wire names shown here carry the meanings below.

| Term                    | Meaning                                                                                                                                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inbox kind              | The kind of pending decision represented by a Home Inbox row. A conversation can contain several pending decisions. [Q1](questions.md#q1-inbox-kinds) covers how its row contributes to counts.    |
| Cover                   | Open the other partner's Home while signed in as yourself. Viewing and taking an eligible item are separate actions.                                                                               |
| Take this               | Become responsible for an eligible item while leaving its recorded origin and the acting partner in history. [Q3](questions.md#q3-cover-and-take) covers eligibility.                              |
| Scheduled reply         | An exact reply approved for a fixed instant and waiting for the local Outlook outbox. Its text, recipients, and attachments are the approved revision's.                                           |
| Send attempt            | One dispatch under an exact mailbox, draft ID and approved revision. Its fence permits one Outlook Send call.                                                                                      |
| Pending send            | An approved send waiting for dispatch or for an established outcome. Orange clock.                                                                                                                 |
| Confirmed sent          | Routine mailbox intake matched the outgoing Outlook Sent item to the exact attempt. Green check.                                                                                                   |
| Failed send             | A refusal or abort proves Outlook never submitted the exact attempt. Red x.                                                                                                                        |
| Newer partner reply     | A recorded message sent by the other partner in the same Outlook conversation after the reply's review basis. [Q7](questions.md#q7-newer-reply-evidence) covers the exact boundary and comparison. |
| Email quote             | Words selected from one authorized email, with a reference that opens that exact message and an optional comment for Doc.                                                                          |
| Ask                     | A shared business note directed to the other partner. The recipient sees the ask on Home and Updates. A step assigned to the other partner gets a corresponding notice.                            |
| Repeat rule             | The interval carried by a partner's repeating step. The next occurrence is its own step with the same wording, owner, record, and repeat rule.                                                     |
| Step item               | A single bullet in a step, including an existing dated fact. Checking it records progress on that item.                                                                                            |
| Proposed critical date  | A date awaiting a partner's confirmation. The stored status is `proposed`.                                                                                                                         |
| Confirmed critical date | A confirmed date still open on the deal for the Calendar reads in this drawing. The stored status is `open`.                                                                                       |
| Calendar List           | The Calendar view of open steps and confirmed critical dates, grouped by time or deal.                                                                                                             |
