import type { DraftText } from "../../../../shared/doc.ts";
import { beforeEmailHistory } from "../../../../shared/email-history.ts";
import { humanVoiceFindings } from "../../../../shared/human-voice.ts";
import { splitSignature } from "./email-signature.ts";

export function emailVoiceFindings({ subject, body }: DraftText, sender: string | null = null) {
  const authored = beforeEmailHistory(body).split(/^--[ \t]*$/m, 1)[0] ?? "";
  return [
    ...humanVoiceFindings(subject, "Subject"),
    ...humanVoiceFindings(splitSignature(authored, sender).text, "Message"),
  ];
}

export function EmailVoiceCues({ draft, sender }: { draft: DraftText; sender?: string | null }) {
  const findings = emailVoiceFindings(draft, sender);
  if (!findings.length) return null;
  return (
    <aside className="home-read-message" aria-label="Wording suggestions">
      <strong>Wording suggestions</strong>
      <ul>
        {findings.map(({ field, reason, excerpt, cue }) => (
          <li key={JSON.stringify([field, reason, excerpt])}>
            {field} · “{excerpt}” {cue}
          </li>
        ))}
      </ul>
    </aside>
  );
}
