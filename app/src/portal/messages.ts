import { dayLabel, esc, fields, list, portalPath, previewBanner, text, viewerOf } from "./home.ts";

/** MS-2. One plain-text thread per deal; line breaks survive and nothing is rendered as markup. */
export function messagesSection(data: unknown): string {
  const viewer = viewerOf(data);
  const page = fields(data);
  const deal = fields(page.deal);
  const id = text(deal.id);
  const lastSeen = Date.parse(text(page.last_seen_at));
  const items = list(page.messages)
    .map((message) => {
      const broker = message.author_kind === "broker";
      const fresh =
        !Number.isNaN(lastSeen) &&
        Date.parse(text(message.sent_at)) > lastSeen &&
        (broker || text(message.author) !== viewer.name);
      const body = esc(message.body).replace(/\n/g, "<br>");
      return `<li><p><strong>${esc(message.author)}</strong> · ${broker ? "Broker" : "Client"} · ${esc(dayLabel(message.sent_at))}${fresh ? " · <strong>New</strong>" : ""}</p><p>${body}</p></li>`;
    })
    .join("");
  const composer = fields(page.composer);
  const form = text(composer.csrf)
    ? `<form action="/deals/${esc(id)}/messages" method="post">
  <input type="hidden" name="csrf" value="${esc(composer.csrf)}">
  <input type="hidden" name="idempotency_key" value="${esc(composer.idempotency_key)}">
  <label for="portal-message-body">Message your broker</label>
  <textarea id="portal-message-body" name="body" rows="4" required></textarea>
  <button class="portal-primary" type="submit">Send message</button>
</form>`
    : `<p>${viewer.preview ? "Preview is read only" : "This deal is closed. Messages are read only."}</p>`;
  return `${previewBanner(viewer, id)}
<p><a href="${esc(portalPath(viewer, `/deals/${id}`))}">Back to ${esc(deal.name)}</a></p>
<h1>Messages</h1>
${items ? `<ol class="portal-thread">${items}</ol>` : "<p>No messages yet.</p>"}
${form}`;
}
