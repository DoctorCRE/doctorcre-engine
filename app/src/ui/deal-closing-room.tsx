import { useEffect, useId, useRef, useState } from "react";
import { z } from "zod";
import type { ClosingRoom, HandoffPacket } from "../../../shared/deal-closing.ts";
import type { DealDocumentUploadProps } from "./deal-document-upload";

const packet = z.object({
  items: z.array(z.object({ label: z.string(), details: z.array(z.string()) })),
  draft: z.string(),
});
const room = z.object({
  deal_id: z.guid(),
  name: z.string(),
  outcome: z.enum(["won", "lost"]).nullable(),
  closed_on: z.iso.date().nullable(),
  warnings: z.array(z.string()),
  closing_packet: packet,
  document_packet: packet,
}) satisfies z.ZodType<ClosingRoom>;

function Packet({ title, data }: { title: string; data: HandoffPacket }) {
  return (
    <section className="lease-review-section">
      <h3>{title}</h3>
      {data.items.map(({ label, details }) => (
        <p key={label}>
          <strong>{label}</strong> · {details.join(" · ") || "Needs review"}
        </p>
      ))}
      <p className="dialog-context">Unsent draft</p>
      <p>{data.draft}</p>
    </section>
  );
}

type Props = Pick<DealDocumentUploadProps, "dealId" | "request">;

function ClosingDialog({ dealId, request, close }: Props & { close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [read, setRead] = useState<ClosingRoom | "loading" | "failed">("loading");
  useEffect(() => {
    dialog.current?.showModal();
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    async function load() {
      try {
        const response = await request(`/api/engine/deals/${encodeURIComponent(dealId)}/closing-room`, {
          method: "GET",
          signal,
        });
        const data = response.ok ? room.parse(await response.json()) : null;
        if (!controller.signal.aborted) setRead(data?.deal_id === dealId ? data : "failed");
      } catch {
        if (!controller.signal.aborted) setRead("failed");
      }
    }
    void load();
    return () => controller.abort();
  }, [dealId, request]);
  return (
    <dialog className="dialog lease-review-dialog" ref={dialog} aria-labelledby={heading} onClose={close}>
      <header>
        <h2 id={heading}>Closing room</h2>
        <button type="button" className="btn btn-quiet" onClick={() => dialog.current?.close()}>
          Close
        </button>
      </header>
      <div className="lease-review-body">
        {typeof read === "string" ? (
          <p role="status">
            {read === "loading"
              ? "Loading closing details…"
              : "Closing details unavailable. Reopen the closing room to try again."}
          </p>
        ) : (
          <>
            {read.warnings.length > 0 && (
              <div className="lease-review-warning" role="alert">
                {read.warnings.map((warning) => (
                  <p key={warning}>
                    <strong>{warning}</strong>
                  </p>
                ))}
              </div>
            )}
            <p>
              {read.name} ·{" "}
              {read.outcome === "won"
                ? "Recorded won"
                : read.outcome === "lost"
                  ? "Recorded lost"
                  : "Closing unconfirmed"}
              {read.outcome && read.closed_on && <time dateTime={read.closed_on}> · {read.closed_on}</time>}
            </p>
            <Packet title="Closing packet" data={read.closing_packet} />
            <Packet title="Document packet" data={read.document_packet} />
          </>
        )}
      </div>
    </dialog>
  );
}

export function DealClosingRoom(props: Props) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const retire = () => setOpen(false);
    window.addEventListener("doctorcre-session-invalidated", retire);
    return () => window.removeEventListener("doctorcre-session-invalidated", retire);
  }, []);
  return (
    <>
      <button className="btn" type="button" onClick={() => setOpen(true)}>
        Closing room
      </button>
      {open && <ClosingDialog key={props.dealId} {...props} close={() => setOpen(false)} />}
    </>
  );
}
