import { dayLabel, esc, fields, list, portalPath, text, viewerOf } from "./home.ts";

export const messageSendFailed = "Couldn't send. Your message is still here. Try again.";

export function messageForm(action: string, composer: Record<string, unknown>, body: unknown = "", status = "") {
  return `<form action="${esc(action)}" method="post" data-portal-message>
  <input type="hidden" name="csrf" value="${esc(composer.csrf)}">
  <input type="hidden" name="idempotency_key" value="${esc(composer.idempotency_key)}">
  <label for="portal-message-body">Message your broker</label>
  <textarea id="portal-message-body" name="body" rows="4" required>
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
    ? messageForm(`/deals/${id}/messages`, composer)
    : `<p>${viewer.preview ? "Preview is read only" : "This deal is closed. Messages are read only."}</p>`;
  return `<p><a href="${esc(portalPath(viewer, `/deals/${id}`))}">Back to ${esc(deal.name)}</a></p>
<h1>Messages</h1>
<div id="portal-message-thread">${items ? `<ol class="portal-thread">${items}</ol>` : "<p>No messages yet.</p>"}</div>
${form}`;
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
