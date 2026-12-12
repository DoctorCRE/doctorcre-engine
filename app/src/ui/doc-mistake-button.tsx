import { useEffect, useId, useRef, useState } from "react";
import { mistakeReport, mistakes } from "./doc-mistake.ts";

export function MistakeButton({ turn }: { turn: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="v2-btn v2-btn--quiet" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        Flag mistake
      </button>
      {open && <MistakeDialog turn={turn} onClose={() => setOpen(false)} />}
    </>
  );
}

function MistakeDialog({ turn, onClose }: { turn: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const reason = useId();
  const [category, setCategory] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  async function download() {
    setBusy(true);
    setFailed(false);
    try {
      const report = await mistakeReport(turn, category);
      if (!dialog.current?.open) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(report)], { type: "application/json" }));
      const link = document.createElement("a");
      try {
        link.href = url;
        link.download = `doc-mistake-${report.event.slice(0, 16)}.json`;
        link.hidden = true;
        document.body.append(link);
        link.click();
      } finally {
        link.remove();
        URL.revokeObjectURL(url);
      }
      dialog.current.close();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="doc-chat__picker doc-chat__edit" aria-labelledby={title} onClose={onClose}>
      <header>
        <strong id={title}>Flag a mistake</strong>
        <button type="button" className="v2-btn v2-btn--secondary" onClick={() => dialog.current?.close()}>
          Cancel
        </button>
      </header>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (category && !busy) void download();
        }}
      >
        <label htmlFor={reason}>What went wrong?</label>
        <select
          id={reason}
          required
          value={category}
          disabled={busy}
          onChange={(event) => setCategory(event.currentTarget.value)}
        >
          <option value="">Choose a problem</option>
          {mistakes.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        <p>
          Download the category and a code for spotting duplicates. Chat text and record details stay out of the file.
        </p>
        <p>Give the file to your Studio coordinator for private review. Nothing is sent automatically.</p>
        {failed && <p role="alert">Couldn’t prepare the file. Try again.</p>}
        <button type="submit" className="v2-btn v2-btn--primary" disabled={busy || !category}>
          Download report
        </button>
      </form>
    </dialog>
  );
}
