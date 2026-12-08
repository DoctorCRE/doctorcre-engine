import { portalElement as el, portalPartnerPath } from "./requests.ts";

const outbound = (href: string, label: string) =>
  el(
    "a",
    { href, target: "_blank", rel: "noreferrer" },
    label,
    el("span", { class: "sr-only" }, " (opens in a new tab)"),
  );

/** The same two map links the client's portal offers under each tour stop. */
export function directionsLinks(address: string) {
  const destination = encodeURIComponent(address);
  return el(
    "span",
    { class: "deal-client-portal-none" },
    outbound(`https://www.google.com/maps/dir/?api=1&destination=${destination}`, "Directions"),
    " · ",
    outbound(`https://maps.apple.com/?daddr=${destination}`, "Apple Maps"),
  );
}

/** The partner download for a shared item the client can download; other shared kinds are not files. */
export function sharedFileHref(deal: string, kind: string, subject: string) {
  const id = encodeURIComponent(subject);
  if (kind === "document_version") return `/api/engine/documents/${id}`;
  if (kind === "client_copy") return `/api/engine/deals/${encodeURIComponent(deal)}/playbook-snapshots/${id}`;
  return null;
}

export const uploadHref = (deal: string, upload: string) =>
  `${portalPartnerPath(deal)}/requests/${encodeURIComponent(upload)}/file`;
