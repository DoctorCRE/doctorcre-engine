import { escapeText as esc } from "./change-receipts.ts";

type VendorContact = { name?: string | null; email?: string | null; phone?: string | null };
export type DealVendor = {
  role?: string | null;
  party_id?: string | null;
  company?: { name?: string | null } | null;
  contact?: VendorContact | null | undefined;
};
type VendorOptions = { linkRecords?: boolean };
type NodeChild<TNode> = TNode | string | null | NodeChild<TNode>[];
type NodeFactory<TNode> = (
  tag: string,
  attributes: Record<string, string> | null,
  ...children: NodeChild<TNode>[]
) => TNode;

const CONTACT_FIELDS = ["email", "phone"] as const;

function phoneParts(phone: string) {
  const extension = phone.match(/(?:extension|ext\.?|x|#)\s*(\d+)\s*$/i);
  const digits = (extension ? phone.slice(0, extension.index) : phone).replace(/\D/g, "");
  return { digits, extension: extension?.[1] || "" };
}

function phoneHref(phone: string | undefined) {
  const { digits, extension } = phoneParts(phone || "");
  return digits ? `${phone?.startsWith("+") ? "+" : ""}${digits}${extension ? `;ext=${extension}` : ""}` : "";
}

function sameVendorContact(row: DealVendor, vendor: DealVendor) {
  return CONTACT_FIELDS.every((field) => {
    const saved = row.contact?.[field]?.trim().toLowerCase();
    const found = vendor.contact?.[field]?.trim().toLowerCase();
    if (!saved || !found) return true;
    if (field === "email") return saved === found;
    const first = phoneParts(saved);
    const second = phoneParts(found);
    return first.digits && second.digits
      ? first.digits === second.digits && first.extension === second.extension
      : saved === found;
  });
}

function fillVendorContact(existing: DealVendor, vendor: DealVendor) {
  for (const field of CONTACT_FIELDS) {
    if (!existing.contact?.[field]?.trim() && vendor.contact?.[field]?.trim()) {
      existing.contact = { ...existing.contact, [field]: vendor.contact[field] };
    }
  }
}

function vendorGroups(vendors: readonly DealVendor[], linkRecords: boolean) {
  const roles = new Map<string, { role: string; rows: DealVendor[] }>();
  const seen = new Map<string, DealVendor[]>();
  for (const vendor of vendors) {
    const role = (vendor.role || "").trim();
    const company = (vendor.company?.name || "").trim();
    const contact = (vendor.contact?.name || "").trim();
    const roleKey = role.toLowerCase();
    const key = JSON.stringify(
      linkRecords && vendor.party_id
        ? [roleKey, vendor.party_id]
        : [roleKey, company.toLowerCase(), contact.toLowerCase()],
    );
    const matches = seen.get(key) || [];
    const existing = matches.find((row) => sameVendorContact(row, vendor));
    if (existing) {
      fillVendorContact(existing, vendor);
      continue;
    }
    const row = { ...vendor, contact: vendor.contact && { ...vendor.contact } };
    matches.push(row);
    seen.set(key, matches);
    const group = roles.get(roleKey) ?? { role, rows: [] };
    roles.set(roleKey, group);
    group.rows.push(row);
  }
  return [...roles.values()];
}

const roleLabel = (role: string) => {
  const label = role.replaceAll("_", " ");
  return label.charAt(0).toUpperCase() + label.slice(1);
};

function vendorContactHtml(email: string | undefined, phone: string | undefined) {
  const href = phoneHref(phone);
  const emailHtml = email
    ? `<p>Email <a href="mailto:${esc(encodeURIComponent(email).replaceAll("%40", "@"))}">${esc(email).replaceAll("@", "<wbr>@").replaceAll(".", "<wbr>.")}</a></p>`
    : "";
  const phoneHtml = phone ? `<p>Phone ${href ? `<a href="tel:${esc(href)}">${esc(phone)}</a>` : esc(phone)}</p>` : "";
  return `<details class="deal-vendor-details"><summary>Contact details</summary>${emailHtml}${phoneHtml}</details>`;
}

function vendorHtml(vendor: DealVendor, linkRecords: boolean) {
  const company = vendor.company?.name?.trim();
  const contact = vendor.contact?.name?.trim();
  const name = company || contact;
  const names =
    (company ? `<span class="deal-vendor-company">${esc(company)}</span>` : "") +
    (contact ? `<span class="deal-vendor-contact">${esc(contact)}</span>` : "");
  let identity = names;
  if (linkRecords && name) {
    const query = new URLSearchParams({ q: name });
    if (vendor.party_id) query.set("record", vendor.party_id);
    identity = `<a class="deal-vendor-record" href="/vendors?${esc(query.toString())}">${names}</a>`;
  }
  const email = vendor.contact?.email?.trim();
  const phone = vendor.contact?.phone?.trim();
  return `<li>${identity}${email || phone ? vendorContactHtml(email, phone) : ""}</li>`;
}

export function renderDealVendors(vendors: readonly DealVendor[] = [], { linkRecords = false }: VendorOptions = {}) {
  if (!vendors.length) return "";
  return `<dl class="deal-vendors" aria-label="Vendors">${vendorGroups(vendors, linkRecords)
    .map(
      ({ role, rows }) =>
        `<div class="deal-vendor-group"><dt class="deal-vendor-role">${esc(roleLabel(role))}</dt><dd><ul>${rows.map((vendor) => vendorHtml(vendor, linkRecords)).join("")}</ul></dd></div>`,
    )
    .join("")}</dl>`;
}

export function dealVendorNodes<TNode>(
  el: NodeFactory<TNode>,
  vendors: readonly DealVendor[] = [],
  { linkRecords = false }: VendorOptions = {},
): TNode | null {
  if (!vendors.length) return null;
  return el(
    "dl",
    { class: "deal-vendors", "aria-label": "Vendors" },
    vendorGroups(vendors, linkRecords).map(({ role, rows }) =>
      el(
        "div",
        { class: "deal-vendor-group" },
        el("dt", { class: "deal-vendor-role" }, roleLabel(role)),
        el(
          "dd",
          null,
          el(
            "ul",
            null,
            rows.map((vendor) => vendorNode(el, vendor, linkRecords)),
          ),
        ),
      ),
    ),
  );
}

function vendorNode<TNode>(el: NodeFactory<TNode>, vendor: DealVendor, linkRecords: boolean): TNode {
  const company = vendor.company?.name?.trim();
  const contact = vendor.contact?.name?.trim();
  const name = company || contact;
  const names = [
    company ? el("span", { class: "deal-vendor-company" }, company) : null,
    contact ? el("span", { class: "deal-vendor-contact" }, contact) : null,
  ];
  const query = new URLSearchParams({ q: String(name) });
  if (vendor.party_id) query.set("record", vendor.party_id);
  const identity =
    linkRecords && name ? el("a", { class: "deal-vendor-record", href: `/vendors?${query}` }, names) : names;
  const email = vendor.contact?.email?.trim();
  const phone = vendor.contact?.phone?.trim();
  return el("li", null, identity, email || phone ? vendorContactNodes(el, email, phone) : null);
}

function vendorContactNodes<TNode>(el: NodeFactory<TNode>, email: string | undefined, phone: string | undefined) {
  const href = phoneHref(phone);
  const emailText = email
    ?.split(/(?=[@.])/)
    .flatMap((part, index): NodeChild<TNode>[] => (index ? [el("wbr", null), part] : [part]));
  return el(
    "details",
    { class: "deal-vendor-details" },
    el("summary", null, "Contact details"),
    email && emailText
      ? el(
          "p",
          null,
          "Email ",
          el("a", { href: `mailto:${encodeURIComponent(email).replaceAll("%40", "@")}` }, emailText),
        )
      : null,
    phone ? el("p", null, "Phone ", href ? el("a", { href: `tel:${href}` }, phone) : phone) : null,
  );
}
