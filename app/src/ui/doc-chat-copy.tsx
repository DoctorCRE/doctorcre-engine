import { useEffect, useState } from "react";
import { Icon, icons } from "./doc-chat-icons";
import { type AnswerTable, answerBlocks, markdownPlainText } from "./doc-markdown";
import { reportAppFailure } from "./failure-report.ts";

type Grid = { head: readonly string[]; rows: readonly (readonly string[])[] };
export type Clip = { plain: string; html: string };

const tableGrid = ({ head, body }: AnswerTable): Grid => ({
  head: head.map(({ text }) => markdownPlainText(text)),
  rows: body.map(({ cells }) => cells.map(({ text }) => markdownPlainText(text))),
});

function tableNode({ head, rows }: Grid) {
  const table = document.createElement("table");
  const headRow = table.createTHead().insertRow();
  for (const text of head) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = text;
    headRow.append(cell);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const line = body.insertRow();
    for (const text of row) line.insertCell().textContent = text;
  }
  return table;
}

export function tableClip(grid: Grid): Clip {
  const plain = [grid.head, ...grid.rows].map((row) => row.map((cell) => cell.replace(/\s+/g, " ")).join("\t"));
  return { plain: plain.join("\n"), html: tableNode(grid).outerHTML };
}

export function answerTableClip(table: AnswerTable): Clip {
  return tableClip(tableGrid(table));
}

export function answerClip(text: string, rendered: HTMLDivElement | null, links: ReadonlySet<string>): Clip {
  const page = document.createElement("div");
  if (rendered) page.append(...[...rendered.childNodes].map((node) => node.cloneNode(true)));
  const tables = answerBlocks(text).flatMap(({ table }) => (table ? [table] : []));
  for (const [index, block] of [...page.querySelectorAll(".doc-chat__table-block")].entries()) {
    const table = tables[index];
    if (table) block.replaceWith(tableNode(tableGrid(table)));
  }
  for (const paragraph of page.querySelectorAll(".doc-chat__reply")) {
    paragraph.removeAttribute("class");
    if (paragraph.textContent.includes("\n")) paragraph.setAttribute("style", "white-space: pre-wrap");
  }
  return { plain: markdownPlainText(text, links), html: page.outerHTML };
}

async function writeClip({ plain, html }: Clip) {
  const { clipboard } = navigator;
  if (typeof ClipboardItem === "function") {
    try {
      await clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([plain], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        }),
      ]);
      return;
    } catch (error) {
      reportAppFailure("Could not copy formatted text.", error);
    }
  }
  await clipboard.writeText(plain);
}

const feedback = { copied: "Copied", failed: "Couldn’t copy" };

export function CopyButton({ label, clip }: { label: string; clip: () => Clip }) {
  const [notice, setNotice] = useState<keyof typeof feedback>();
  useEffect(() => {
    if (!notice) return;
    // eslint-disable-next-line no-restricted-syntax -- One feedback timeout per button, cleared on the next copy or unmount.
    const timer = window.setTimeout(() => setNotice(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [notice]);
  async function copy() {
    setNotice(undefined);
    try {
      await writeClip(clip());
      setNotice("copied");
    } catch (error) {
      reportAppFailure("Could not copy from Ask Doc.", error);
      setNotice("failed");
    }
  }
  return (
    <span className="doc-chat__copy">
      <button type="button" className="doc-chat__icon" aria-label={label} title={label} onClick={() => void copy()}>
        <Icon path={notice === "copied" ? icons.check : icons.copy} />
      </button>
      <span role="status">{notice && feedback[notice]}</span>
    </span>
  );
}
