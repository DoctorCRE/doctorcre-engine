import { escapeText } from "./change-receipts.ts";

export type WorkCardOptions = {
  title: string;
  meta: string;
  status?: string | undefined;
  body?: string | undefined;
  actions?: string | undefined;
  variant?: string | undefined;
  className?: string | undefined;
  attributes?: string | undefined;
  heading?: string | undefined;
};

type WorkCardNodeAttributes = Record<string, string | number | boolean | null | undefined>;

export type WorkCardNodeElement<TNode extends { hasChildNodes(): boolean } = HTMLElement> = (
  tag: string,
  attributes?: WorkCardNodeAttributes | null,
  ...children: unknown[]
) => TNode;

export type WorkCardNodeOptions = {
  title: unknown;
  meta: unknown;
  status?: unknown;
  body?: unknown;
  actions?: unknown;
  variant?: string | undefined;
  className?: string | undefined;
  attributes?: WorkCardNodeAttributes | undefined;
  heading?: string | undefined;
};

/** Slots contain caller-escaped HTML. Record attributes keep each surface's commands local. */
export function workCard({
  title,
  meta,
  status = "",
  body = "",
  actions = "",
  variant = "stack",
  className = "",
  attributes = "",
  heading = "h3",
}: WorkCardOptions): string {
  const statusHtml = status ? `<span class="work-card-status">${escapeText(status)}</span>` : "";
  const bodyHtml = body.trim() ? `<div class="work-card-body">${body}</div>` : "";
  const actionsHtml = actions ? `<div class="work-card-actions">${actions}</div>` : "";
  return `<article class="work-card work-card--${variant} ${className}" ${attributes}><${heading} class="work-card-title">${title}</${heading}><div class="work-card-meta">${meta}</div>${statusHtml}${bodyHtml}${actionsHtml}</article>`;
}

export function workCardNode<TNode extends { hasChildNodes(): boolean }>(
  el: WorkCardNodeElement<TNode>,
  {
    title,
    meta,
    status,
    body,
    actions,
    variant = "stack",
    className = "",
    attributes,
    heading = "h3",
  }: WorkCardNodeOptions,
): TNode {
  const content = el("div", { class: "work-card-body" }, body);
  const controls = el("div", { class: "work-card-actions" }, actions);
  return el(
    "article",
    { class: `work-card work-card--${variant} ${className}`, ...attributes },
    el(heading, { class: "work-card-title" }, title),
    el("div", { class: "work-card-meta" }, meta),
    status ? el("span", { class: "work-card-status" }, status) : null,
    content.hasChildNodes() ? content : null,
    controls.hasChildNodes() ? controls : null,
  );
}
