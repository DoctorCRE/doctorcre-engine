import { escapeText } from './ui-change-receipts.generated.js';

/** Slots contain caller-escaped HTML. Record attributes keep each surface's commands local. */
export function workCard({ title, meta, status = '', body = '', actions = '', variant = 'stack', className = '', attributes = '', heading = 'h3' }) {
  return `<article class="work-card work-card--${variant} ${className}" ${attributes}><${heading} class="work-card-title">${title}</${heading}><div class="work-card-meta">${meta}</div>${status ? `<span class="work-card-status">${escapeText(status)}</span>` : ''}${body.trim() ? `<div class="work-card-body">${body}</div>` : ''}${actions ? `<div class="work-card-actions">${actions}</div>` : ''}</article>`;
}

export function workCardNode(el, { title, meta, status, body, actions, variant = 'stack', className = '', attributes, heading = 'h3' }) {
  const content = el('div', { class: 'work-card-body' }, body);
  const controls = el('div', { class: 'work-card-actions' }, actions);
  return el('article', { class: `work-card work-card--${variant} ${className}`, ...attributes },
    el(heading, { class: 'work-card-title' }, title),
    el('div', { class: 'work-card-meta' }, meta),
    status ? el('span', { class: 'work-card-status' }, status) : null,
    content.hasChildNodes() ? content : null,
    controls.hasChildNodes() ? controls : null,
  );
}
