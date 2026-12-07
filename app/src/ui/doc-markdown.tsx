import { Fragment } from "react";

// Keep the grammar line-based so unsupported syntax stays readable as text.
const inlinePattern =
  /`(?<code>[^`\n]+)`|\*\*\*(?<both>[^*\n]+)\*\*\*|\*\*(?<bold>[^*\n]+)\*\*|(?<!\*)\*(?<italic>[^*\n]+)\*(?!\*)|\[(?<label>[^[\]\n]+)\]\((?<url>(?:[^()\s]|\([^()\s]*\))+)\)/g;
const heading = /^(#{1,3})[ \t]+(\S.*)$/;
const listItem = /^(?:([1-9]\d{0,8})\.|[-*])[ \t]+(\S.*)$/;

function safeLink(url: string) {
  if (/[\\\p{Cc}\s]/u.test(url)) return;
  if (url.startsWith("/") && !url.startsWith("//")) return { href: url };
  if (!/^(https?:\/\/|mailto:)/i.test(url)) return;
  const parsed = URL.parse(url);
  if (!parsed) return;
  return { href: url, target: "_blank", rel: "noopener noreferrer" };
}

function inlineNode(groups: Record<string, string | undefined>, link: ReturnType<typeof safeLink>, raw: string) {
  const { code, both, bold, italic, label } = groups;
  if (code !== undefined) return <code>{code}</code>;
  if (both !== undefined)
    return (
      <strong>
        <em>{both}</em>
      </strong>
    );
  if (bold !== undefined) return <strong>{bold}</strong>;
  if (italic !== undefined) return <em>{italic}</em>;
  return link ? <a {...link}>{label}</a> : raw;
}

function inlineParts(text: string) {
  let end = 0;
  const parts = [...text.matchAll(inlinePattern)].map(({ 0: raw, index, groups = {} }) => {
    const { code, both, bold, italic, label, url } = groups;
    const link = url && label ? safeLink(url) : undefined;
    const before = text.slice(end, index);
    end = index + raw.length;
    return {
      index,
      before,
      node: inlineNode(groups, link, raw),
      plain: code ?? both ?? bold ?? italic ?? (link ? `${label} (${url})` : raw),
    };
  });
  return [...parts, { index: text.length, before: text.slice(end), node: null, plain: "" }];
}

function Inline({ text }: { text: string }) {
  return inlineParts(text).map(({ index, before, node }) => (
    <Fragment key={index}>
      {before}
      {node}
    </Fragment>
  ));
}

export function markdownPlainText(text: string) {
  return inlineParts(text.replace(/^#{1,3}[ \t]+(?=\S)/gm, ""))
    .map(({ before, plain }) => before + plain)
    .join("");
}

type Block =
  | { kind: "heading"; key: number; marker: string; text: string }
  | { kind: "paragraph" | "bullets"; key: number; lines: { key: number; text: string }[] }
  | { kind: "numbered"; key: number; start: number; lines: { key: number; text: string }[] };

function markdownBlocks(text: string) {
  const blocks: Block[] = [];
  let current: Block | undefined;
  for (const [key, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) {
      current = undefined;
      continue;
    }
    const title = heading.exec(line);
    const item = listItem.exec(line);
    const kind = item?.[1] ? "numbered" : item ? "bullets" : "paragraph";
    const content = item?.[2] ?? line;
    if (title?.[1] && title[2]) {
      current = { kind: "heading", key, marker: title[1], text: title[2] };
    } else if (current?.kind === kind) {
      current.lines.push({ key, text: content });
      continue;
    } else {
      current =
        kind === "numbered"
          ? { kind, key, start: Number(item?.[1]), lines: [{ key, text: content }] }
          : { kind, key, lines: [{ key, text: content }] };
    }
    blocks.push(current);
  }
  return blocks;
}

export function DocMarkdown({ text }: { text: string }) {
  return markdownBlocks(text).map((block) => {
    if (block.kind === "heading") {
      const Tag = block.marker === "#" ? "h1" : block.marker === "##" ? "h2" : "h3";
      return (
        <Tag key={block.key}>
          <Inline text={block.text} />
        </Tag>
      );
    }
    if (block.kind === "paragraph")
      return (
        <p className="doc-chat__reply" key={block.key}>
          <Inline text={block.lines.map(({ text }) => text).join("\n")} />
        </p>
      );
    const List = block.kind === "numbered" ? "ol" : "ul";
    return (
      <List key={block.key} start={block.kind === "numbered" ? block.start : undefined}>
        {block.lines.map(({ key, text }) => (
          <li key={key}>
            <Inline text={text} />
          </li>
        ))}
      </List>
    );
  });
}

type Cell = { key: number; text: string };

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
