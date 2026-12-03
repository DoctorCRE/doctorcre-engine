# Filing glossary

| Term                 | Meaning                                                                                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Doc Link             | Managed process on the partner's Mac. It holds the local folder configuration and applies an authorized local write.                            |
| Allowed local folder | Canonical root the partner chose on one linked Mac. The path and root identity together define its boundary.                                    |
| Exact file           | Immutable bytes shown for review and bound by format, name, byte count, and SHA-256.                                                            |
| Template artifact    | BK-15's private R2 output for a filled Word document or Excel workbook.                                                                         |
| Filing claim         | Brief Mac claim for a fixed filing operation on an answered template. It carries the same ownership, expiration, and supersession fences as F6. |
| Grant                | Revocable permission created by an explicit partner approval. Its scope in this drawing is the exact file and destination choice.               |
| Deal filing          | R2 holds file bytes. Postgres holds the committed Deal document and version information.                                                        |
| Local receipt        | Durable evidence that the exact bytes were published once to the approved target on the originating Mac.                                        |
| Partial save         | The Deal filing is committed and local status is pending or failed.                                                                             |
| Replay               | Read a committed decision or save result for the same action without repeating the side effect.                                                 |
