import type { ClientPortalView } from "../deal-client-portal.ts";
import { defineSection, esc, fields, list, portalRequest, text } from "./sharing.ts";

type Thread = {
  visibleTo: string[];
  awaitingReply: string[];
  messages: { author: string; broker: boolean; body: string; sentAt: string }[];
};

async function readThread(deal: string): Promise<Thread> {
  const thread = fields(await portalRequest(deal, "messages/thread"));
  return {
    visibleTo: Array.isArray(thread.visible_to) ? thread.visible_to.map(text).filter(Boolean) : [],
    awaitingReply: Array.isArray(thread.awaiting_reply) ? thread.awaiting_reply.map(text).filter(Boolean) : [],
    messages: list(thread.messages).map((message) => ({
      author: text(message.author),
      broker: message.author_kind === "broker",
      body: text(message.body),
      sentAt: text(message.sent_at),
    })),
  };
}

const sentAt = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "America/Chicago",
});
const when = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : sentAt.format(date);
};

/** MS-1. Its own form, endpoint and verb, apart from the deal's internal notes. */
export function threadHtml({ visibleTo, awaitingReply, messages }: Thread) {
  const items = messages
    .map(
      ({ author, broker, body, sentAt: at }) =>
        `<li><p><strong>${esc(author)}</strong> · ${broker ? "Broker" : "Client"} · ${esc(when(at))}</p><p class="deal-client-portal-message">${esc(body)}</p></li>`,
    )
    .join("");
  const audience = visibleTo.length ? visibleTo.map(esc).join(", ") : "No one yet. Add a contact to the portal first.";
  return `<section class="deal-client-portal" aria-labelledby="deal-portal-messages">
    <h2 id="deal-portal-messages">Client messages</h2>
    ${items ? `<ol class="deal-client-portal-list">${items}</ol>` : '<p class="deal-client-portal-none">No client messages yet.</p>'}
    ${awaitingReply.length ? `<p class="deal-client-portal-awaiting">Needs a reply: ${awaitingReply.map(esc).join(", ")}</p>` : ""}
    <form data-client-message>
      <label for="deal-portal-message-body">Send client message</label>
      <p class="deal-client-portal-audience">Visible to: ${audience}</p>
      <textarea id="deal-portal-message-body" name="body" rows="3" required></textarea>
      <button class="btn" type="submit"${visibleTo.length ? "" : " disabled"}>Send to client</button>
    </form>
    <p role="status" class="deal-client-portal-status"></p>
  </section>`;
}

function mountMessages(host: HTMLElement, deal: string) {
  const render = async (message = "") => {
    try {
      host.innerHTML = threadHtml(await readThread(deal));
    } catch {
      host.innerHTML =
        '<p class="deal-client-portal-none">Couldn’t load client messages. Refresh the deal to try again.</p>';
    }
    const status = host.querySelector('[role="status"]');
    if (status) status.textContent = message;
  };
  host.addEventListener("submit", (event) => {
    const form =
      event.target instanceof HTMLFormElement && "clientMessage" in event.target.dataset ? event.target : null;
    if (!form) return;
    event.preventDefault();
    const button = form.querySelector("button");
    const status = host.querySelector('[role="status"]');
    const body = new FormData(form).get("body");
    if (!button || !status || typeof body !== "string" || !body.trim()) return;
    button.disabled = true;
    status.textContent = "Sending…";
    portalRequest(deal, "messages/send", { body })
      .then(() => render("Sent to the client."))
      .catch(() => {
        button.disabled = false;
        status.textContent = "Couldn’t send. Your message is still here. Try again.";
      });
  });
  void render();
}

defineSection("deal-client-portal-messages", mountMessages);

export const messagesSection = ({ deal }: ClientPortalView): string =>
  `<deal-client-portal-messages data-deal="${esc(deal)}"></deal-client-portal-messages>`;
