import { useState } from "react";
import type { ClosingPacket, PlanClosingRoom } from "../../../shared/deals.ts";
import { type DealEmailDraftFetch, useDealEmailDraftAction } from "./deal-email-draft.ts";
import { OnDemandSection } from "./on-demand-section.tsx";

const stateLabels = { ready: "Ready", missing: "Missing", verify: "Verify", not_applicable: "Not needed" } as const;
const signatureLabels = {
  signed: "Signed",
  unsigned: "Not signed",
  unreadable: "Unreadable",
  unverified: "Signatures not confirmed",
} as const;

export function mailHref({ emails, subject, body }: ClosingPacket) {
  const recipients = emails.map((email) => encodeURIComponent(email).replaceAll("%40", "@")).join(",");
  return `mailto:${recipients}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

function Packet({
  title,
  packet,
  deal,
  request,
}: {
  title: string;
  packet: ClosingPacket;
  deal?: string | undefined;
  request?: DealEmailDraftFetch | undefined;
}) {
  const [notice, setNotice] = useState("");
  const mailbox = useDealEmailDraftAction(
    {
      deal,
      request,
      source_kind: "closing_room",
      label: title,
      recipients: packet.emails,
      subject: packet.subject,
      body: packet.body,
    },
    setNotice,
  );
  async function copy() {
    try {
      await navigator.clipboard.writeText(`Subject: ${packet.subject}\n\n${packet.body}`);
      setNotice("Copied");
    } catch {
      setNotice("Couldn’t copy. Select the text and copy it manually.");
    }
  }
  return (
    <section aria-label={title}>
      <h4>{title}</h4>
      <p>
        To · {packet.to}
        {packet.emails.length ? ` · ${packet.emails.join(", ")}` : ""}
      </p>
      <p>Subject · {packet.subject}</p>
      <textarea readOnly rows={10} value={packet.body} aria-label={title} />
      <p>
        {mailbox.canSave && (
          <>
            <button type="button" disabled={mailbox.saving || mailbox.saved} onClick={() => void mailbox.save()}>
              {mailbox.saving ? "Saving draft…" : "Save mailbox draft"}
            </button>{" "}
          </>
        )}
        <button type="button" onClick={copy}>
          Copy
        </button>{" "}
        <a href={mailHref(packet)}>Open in Mail</a> <span role="status">{notice}</span>
      </p>
    </section>
  );
}

function Summary({ room }: { room: PlanClosingRoom | null | undefined }) {
  return (
    <>
      Closing room
      {room?.closing_statement.blocks_won && <strong> · {room.closing_statement.message}</strong>}
      {room?.payment.alerts.length ? <strong> · Payment instructions changed. Verify by phone.</strong> : null}
    </>
  );
}

export function ClosingRoom({
  room,
  deal,
  request,
}: {
  room: PlanClosingRoom;
  deal?: string | undefined;
  request?: DealEmailDraftFetch | undefined;
}) {
  const { readiness, closing_statement, final_agreements, dates, conditions, questions, payment, packets } = room;
  const alerting = closing_statement.blocks_won || payment.alerts.length > 0;
  return (
    <>
      {alerting && (
        <div role="alert">
          {closing_statement.blocks_won && (
            <p>
              <strong>{closing_statement.message}.</strong> Only a signed closing statement counts as proof that the
              deal closed.
            </p>
          )}
          {payment.alerts.map((alert) => (
            <p key={alert.summary}>
              <strong>
                {alert.kind === "changed" ? "Changed payment instructions" : "Conflicting payment instructions"}
              </strong>{" "}
              · {alert.summary} Sources: {alert.sources.join("; ")}.
            </p>
          ))}
        </div>
      )}
      {payment.unreadable.map((file) => (
        <p key={file.id} role="note">
          <strong>{file.name}</strong> · {file.reason}. Read it yourself for signatures and payment instructions.
        </p>
      ))}
      {payment.alerts.length === 0 && payment.mentions > 0 && (
        <p>
          Payment instructions appear in {payment.mentions} {payment.mentions === 1 ? "source" : "sources"}. Confirm any
          wire by phone at a number already on file.
        </p>
      )}
      <h4>Readiness</h4>
      <ul>
        {readiness.map((item) => (
          <li key={item.key} data-state={item.state}>
            <strong>
              {item.label} · {stateLabels[item.state]}
            </strong>{" "}
            {item.detail}
          </li>
        ))}
      </ul>
      <p>
        Closing statement · {closing_statement.document ? closing_statement.document.name : "Not filed"} ·{" "}
        {closing_statement.message}
      </p>
      {final_agreements.length > 0 && (
        <>
          <h4>Final agreements</h4>
          <ul>
            {final_agreements.map((file) => (
              <li key={file.id}>
                {file.name} · version {file.version} · {signatureLabels[file.signature]} · {file.reason}
              </li>
            ))}
          </ul>
        </>
      )}
      {dates.length > 0 && <h4>Critical dates</h4>}
      {dates.map((date) => (
        <p key={date.id}>
          {date.label} · {date.on} · {date.status}
        </p>
      ))}
      {conditions.length > 0 && (
        <>
          <h4>Outstanding conditions</h4>
          <ul>
            {conditions.map((condition) => (
              <li key={condition}>{condition}</li>
            ))}
          </ul>
        </>
      )}
      {questions.length > 0 && (
        <>
          <h4>Open questions</h4>
          <ol>
            {questions.map((question) => (
              <li key={question}>{question}</li>
            ))}
          </ol>
        </>
      )}
      <Packet title="Closing coordination packet" packet={packets.closing} deal={deal} request={request} />
      <Packet title="Document handoff packet" packet={packets.documents} deal={deal} request={request} />
      <p>Nothing is sent, signed, shared or closed from here. A partner does each step by hand.</p>
    </>
  );
}

type Read = { closing_room: PlanClosingRoom | null };

export function ClosingRoomSection({
  deal,
  request,
  revision,
}: {
  deal: string;
  request: typeof fetch;
  revision: unknown;
}) {
  return (
    <OnDemandSection
      className="contract-review closing-room"
      path={`/api/engine/deals/${encodeURIComponent(deal)}/closing-room`}
      request={request}
      revision={revision}
      summary={(read) => <Summary room={read?.closing_room} />}
      reading="Reading closing files and payment instructions…"
      failure="Couldn’t read the closing room."
    >
      {({ closing_room }: Read) =>
        closing_room ? (
          <ClosingRoom room={closing_room} deal={deal} request={request} />
        ) : (
          <p>This deal has no closing room now.</p>
        )
      }
    </OnDemandSection>
  );
}
