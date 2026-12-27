import { dayLabel, esc, fields, list, messageLabel, text, viewerOf } from "./home.ts";

const sentTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  hour: "numeric",
  minute: "2-digit",
});

export const messageSendFailed = "Couldn't send. Your message is still here. Try again.";

export function messageForm(
  action: string,
  composer: Record<string, unknown>,
  { label = messageLabel(), body = "", status = "" } = {},
) {
  return `<form action="${esc(action)}" method="post" data-portal-message>
  <input type="hidden" name="csrf" value="${esc(composer.csrf)}">
  <input type="hidden" name="idempotency_key" value="${esc(composer.idempotency_key)}">
  <label for="portal-message-body">${esc(label)}</label>
  <textarea id="portal-message-body" name="body" rows="3" required>
${esc(body)}</textarea>
  <button class="portal-primary" type="submit">Send message</button>
  <p role="status">${esc(status)}</p>
</form>`;
}

/** MS-2. One plain-text thread per deal; line breaks survive and nothing is rendered as markup. */
export function messagesSection(data: unknown): string {
  const viewer = viewerOf(data);
  const page = fields(data);
  const deal = fields(page.deal);
  const id = text(deal.id);
  const label = messageLabel(viewer.deals.find((current) => current.id === id)?.partner_first_name);
  const unread = typeof page.unread === "number" ? page.unread : null;
  const lastSeen = Date.parse(text(page.last_seen_at));
  const messages = list(page.messages);
  // Preview can read the contact's unread count without opening or changing their seen marker.
  const incoming = messages.filter(
    (message) => message.author_kind === "broker" || text(message.author) !== viewer.name,
  );
  const recent = new Set(
    unread === null
      ? incoming.filter((message) => Date.parse(text(message.sent_at)) > lastSeen)
      : unread > 0
        ? incoming.slice(-unread)
        : [],
  );
  const items = messages
    .map((message) => {
      const fromPartner = message.author_kind === "broker";
      const fresh = recent.has(message);
      const body = esc(message.body).replace(/\n/g, "<br>");
      const sent = Date.parse(text(message.sent_at));
      const timestamp = Number.isFinite(sent)
        ? `<time datetime="${esc(message.sent_at)}">${dayLabel(message.sent_at)} at ${sentTime.format(sent)}</time>`
        : "";
      return `<li class="${fromPartner ? "broker" : "client"}"><p><strong>${esc(message.author)}</strong>${fresh ? " · <strong>New</strong>" : ""}${timestamp}</p><p>${body}</p></li>`;
    })
    .join("");
  const composer = fields(page.composer);
  const form =
    !viewer.preview && text(composer.csrf)
      ? messageForm(`/deals/${id}/messages`, composer, { label })
      : `<div class="portal-panel preview-composer">
          <strong>${esc(label)}</strong>
          <div class="muted">${viewer.preview ? "Preview is read only" : "This deal is closed. Messages are read only."}</div>
          <button class="portal-primary" type="button" disabled>Send message</button>
        </div>`;
  return `<h1>Messages</h1>
<section class="portal-conversation">
  <div id="portal-message-thread">
    ${unread && unread > 0 ? `<p class="portal-badge">${unread} new</p>` : ""}
    ${items ? `<ol class="portal-thread">${items}</ol>` : '<p class="empty-state">No messages yet.</p>'}
  </div>
  ${form}
</section>`;
}

export function mountMessageComposer() {
  const form = document.querySelector<HTMLFormElement>("[data-portal-message]");
  const body = form?.querySelector("textarea");
  const button = form?.querySelector("button");
  const status = form?.querySelector('[role="status"]');
  const key = form?.querySelector<HTMLInputElement>('input[name="idempotency_key"]');
  if (!form || !body || !button || !status || !key) return;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    const data = new URLSearchParams({
      csrf: String(new FormData(form).get("csrf")),
      idempotency_key: key.value,
      body: body.value,
    });
    button.disabled = body.readOnly = true;
    status.textContent = "Sending…";
    try {
      const response = await fetch(form.action, {
        method: "POST",
        headers: { Accept: "text/html" },
        body: data,
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok || !response.redirected || response.url !== form.action)
        throw new Error("Message send unavailable");
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      const thread = page.getElementById("portal-message-thread");
      if (!thread) throw new Error("Message thread unavailable");
      document.getElementById(thread.id)?.replaceWith(thread);
      thread.querySelector("li:last-child")?.scrollIntoView?.({ block: "nearest" });
      body.value = "";
      key.value = crypto.randomUUID();
      status.textContent = "Sent";
    } catch {
      status.textContent = messageSendFailed;
    } finally {
      button.disabled = body.readOnly = false;
    }
  });
}
