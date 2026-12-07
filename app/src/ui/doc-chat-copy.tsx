import { useEffect, useState } from "react";
import { Icon, icons } from "./doc-chat-icons";
import { reportAppFailure } from "./failure-report.ts";

type Cell = { key: number; text: string };
type Grid = { head: readonly string[]; rows: readonly (readonly string[])[] };
export type Clip = { plain: string; html: string };

function answerTable(block: string) {
  const rows = [...block.matchAll(/[^\r\n]+/g)].map(({ 0: text, index }) => {
    const line = text.trim();
    const cells: Cell[] =
      line.startsWith("|") && line.endsWith("|")
        ? [...line.matchAll(/\|((?:\\\||[^|])*)(?=\|)/g)].map((cell) => ({
            key: cell.index,
            text: cell[1]?.trim().replaceAll("\\|", "|") ?? "",
          }))
        : [];
    return { key: index, cells };
  });
  const [head, divider, ...body] = rows;
  if (
    !head ||
    !divider ||
    head.cells.length < 2 ||
    !body.length ||
    rows.some(({ cells }) => cells.length !== head.cells.length) ||
    !divider.cells.every(({ text }) => /^:?-{3,}:?$/.test(text))
  )
    return null;
  return { head: head.cells, body };
}

export type AnswerTable = NonNullable<ReturnType<typeof answerTable>>;

export function answerBlocks(text: string) {
  return [...text.matchAll(/\S.*?(?=\r?\n[ \t]*\r?\n|$)/gs)].map(({ 0: block, index }) => ({
    key: index,
    block,
    table: answerTable(block),
  }));
}

// Light Markdown reads as noise once pasted, so bold marks drop and a link keeps its address beside its label.
const cleanText = (text: string) =>
  text.replace(/\*\*(.+?)\*\*/g, "$1").replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, "$1 ($2)");

const tableGrid = ({ head, body }: AnswerTable): Grid => ({
  head: head.map(({ text }) => cleanText(text)),
  rows: body.map(({ cells }) => cells.map(({ text }) => cleanText(text))),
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

function paragraphNode(block: string) {
  const paragraph = document.createElement("p");
  for (const [index, line] of block.split(/\r?\n/).entries()) {
    if (index > 0) paragraph.append(document.createElement("br"));
    paragraph.append(line);
  }
  return paragraph;
}

export function tableClip(grid: Grid): Clip {
  const plain = [grid.head, ...grid.rows].map((row) => row.map((cell) => cell.replace(/\s+/g, " ")).join("\t"));
  return { plain: plain.join("\n"), html: tableNode(grid).outerHTML };
}

export function answerTableClip(table: AnswerTable): Clip {
  return tableClip(tableGrid(table));
}

export function answerClip(text: string): Clip {
  const page = document.createElement("div");
  for (const { block, table } of answerBlocks(text)) {
    page.append(table ? tableNode(tableGrid(table)) : paragraphNode(cleanText(block)));
  }
  return { plain: cleanText(text), html: page.outerHTML };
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
