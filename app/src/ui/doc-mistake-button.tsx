import { useId, useRef, useState } from "react";
import { mistakeReport, mistakes } from "./doc-mistake.ts";

export function MistakeButton({ turn }: { turn: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [category, setCategory] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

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
    <>
      <button
        type="button"
        className="v2-btn v2-btn--quiet"
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
      >
        Flag mistake
      </button>
      <dialog
        ref={dialog}
        className="doc-chat__picker doc-chat__edit"
        aria-labelledby={title}
        onClose={() => {
          setCategory("");
          setFailed(false);
        }}
      >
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
          <label>
            What went wrong?
            <select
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
          </label>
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
    </>
  );
}
