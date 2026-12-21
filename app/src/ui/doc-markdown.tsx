import { Fragment } from "react";

// Keep the grammar line-based so unsupported syntax stays readable as text.
const inlinePattern =
  /`(?<code>[^`\n]+)`|\*\*\*(?<both>[^*\n]+)\*\*\*|\*\*(?<bold>[^*\n]+)\*\*|(?<!\*)\*(?<italic>[^*\n]+)\*(?!\*)|\[(?<label>[^[\]\n]+)\]\((?<url>(?:[^()\s]|\([^()\s]*\))+)\)/g;
const heading = /^(#{1,3})[ \t]+(\S.*)$/;
const listItem = /^(?:([1-9]\d{0,8})\.|[-*])[ \t]+(\S.*)$/;

type Links = ReadonlySet<string>;
const noLinks: Links = new Set();

const pageLink = (url: string) => (/^https?:\/\//i.test(url) ? URL.parse(url)?.href : undefined);

// Answers can echo text from untrusted mail and Radar items, so external links open only when a tool returned them.
export function sourceLinks(sources: readonly { href?: string | null }[]): Links {
  return new Set(sources.flatMap(({ href }) => (href && pageLink(href)) || []));
}

function safeLink(url: string, allowed: Links) {
  if (/[\\\p{Cc}\s]/u.test(url)) return;
  if (url.startsWith("/") && !url.startsWith("//")) return { href: url };
  const page = pageLink(url);
  if (!page || !allowed.has(page)) return;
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

function inlineParts(text: string, allowed: Links) {
  let end = 0;
  const parts = [...text.matchAll(inlinePattern)].map(({ 0: raw, index, groups = {} }) => {
    const { code, both, bold, italic, label, url } = groups;
    const link = url && label ? safeLink(url, allowed) : undefined;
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

function Inline({ text, allowed }: { text: string; allowed: Links }) {
  return inlineParts(text, allowed).map(({ index, before, node }) => (
    <Fragment key={index}>
      {before}
      {node}
    </Fragment>
  ));
}

export function markdownPlainText(text: string, allowed = noLinks) {
  return inlineParts(text.replace(/^#{1,3}[ \t]+(?=\S)/gm, ""), allowed)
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
    } else if (current?.kind === kind && kind !== "paragraph") {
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

export function DocMarkdown({
  text,
  allowedExternalUrls = noLinks,
  baseHeadingLevel = 1,
}: {
  text: string;
  allowedExternalUrls?: Links;
  baseHeadingLevel?: 1 | 2 | 3 | 4;
}) {
  return markdownBlocks(text).map((block) => {
    if (block.kind === "heading") {
      const Tag =
        (["h1", "h2", "h3", "h4", "h5", "h6"] as const)[Math.min(5, baseHeadingLevel + block.marker.length - 2)] ??
        "h6";
      return (
        <Tag key={block.key}>
          <Inline allowed={allowedExternalUrls} text={block.text} />
        </Tag>
      );
    }
    if (block.kind === "paragraph")
      return (
        <p className="doc-chat__reply" key={block.key}>
          <Inline allowed={allowedExternalUrls} text={block.lines.map(({ text }) => text).join("\n")} />
        </p>
      );
    const List = block.kind === "numbered" ? "ol" : "ul";
    return (
      <List key={block.key} start={block.kind === "numbered" ? block.start : undefined}>
        {block.lines.map(({ key, text }) => (
          <li key={key}>
            <Inline allowed={allowedExternalUrls} text={text} />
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
