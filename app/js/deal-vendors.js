import { escapeText as esc } from './ui-change-receipts.generated.js';

function phoneParts(phone) {
  const extension = phone.match(/(?:extension|ext\.?|x|#)\s*(\d+)\s*$/i);
  const digits = (extension ? phone.slice(0, extension.index) : phone).replace(/\D/g, '');
  return { digits, extension: extension?.[1] || '' };
}

function sameVendorContact(row, vendor) {
  return ["email", "phone"].every(field => {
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

function fillVendorContact(existing, vendor) {
  for (const field of ["email", "phone"]) {
    if (!existing.contact?.[field]?.trim() && vendor.contact?.[field]?.trim()) {
      existing.contact = { ...existing.contact, [field]: vendor.contact[field] };
    }
  }
}

function vendorGroups(vendors, linkRecords) {
  const roles = new Map();
  const seen = new Map();
  for (const vendor of vendors) {
    const role = (vendor.role || '').trim();
    const company = (vendor.company?.name || '').trim();
    const contact = (vendor.contact?.name || '').trim();
    const roleKey = role.toLowerCase();
    const key = JSON.stringify(linkRecords && vendor.party_id
      ? [roleKey, vendor.party_id]
      : [roleKey, company.toLowerCase(), contact.toLowerCase()]);
    const matches = seen.get(key) || [];
    const existing = matches.find(row => sameVendorContact(row, vendor));
    if (existing) {
      fillVendorContact(existing, vendor);
      continue;
    }
    const row = { ...vendor, contact: vendor.contact && { ...vendor.contact } };
    matches.push(row);
    seen.set(key, matches);
    if (!roles.has(roleKey)) roles.set(roleKey, { role, rows: [] });
    roles.get(roleKey).rows.push(row);
  }
  return [...roles.values()];
}

export function renderDealVendors(vendors = [], { linkRecords = false } = {}) {
  if (!vendors.length) return '';
  return `<dl class="deal-vendors" aria-label="Vendors">${vendorGroups(vendors, linkRecords).map(({ role, rows }) => {
    const label = role.replaceAll('_', ' ');
    return `<div class="deal-vendor-group"><dt class="deal-vendor-role">${esc(label.charAt(0).toUpperCase() + label.slice(1))}</dt><dd><ul>${rows.map(vendor => {
      const company = vendor.company?.name?.trim();
      const contact = vendor.contact?.name?.trim();
      const name = company || contact;
      const names = (company ? `<span class="deal-vendor-company">${esc(company)}</span>` : '')
        + (contact ? `<span class="deal-vendor-contact">${esc(contact)}</span>` : '');
      let identity = names;
      if (linkRecords && name) {
        const query = new URLSearchParams({ q: name });
        if (vendor.party_id) query.set('record', vendor.party_id);
        identity = `<a class="deal-vendor-record" href="/vendors?${esc(query.toString())}">${names}</a>`;
      }
      const email = vendor.contact?.email?.trim();
      const phone = vendor.contact?.phone?.trim();
      const { digits, extension } = phoneParts(phone || '');
      const phoneHref = digits ? `${phone.startsWith('+') ? '+' : ''}${digits}${extension ? `;ext=${extension}` : ''}` : '';
      return `<li>${identity}${email || phone ? `<details class="deal-vendor-details"><summary>Contact details</summary>${email ? `<p>Email <a href="mailto:${esc(encodeURIComponent(email).replaceAll('%40', '@'))}">${esc(email).replaceAll('@', '<wbr>@').replaceAll('.', '<wbr>.')}</a></p>` : ''}${phone ? `<p>Phone ${phoneHref ? `<a href="tel:${esc(phoneHref)}">${esc(phone)}</a>` : esc(phone)}</p>` : ''}</details>` : ''}</li>`;
    }).join('')}</ul></dd></div>`;
  }).join('')}</dl>`;
}

export function dealVendorNodes(el, vendors = [], { linkRecords = false } = {}) {
  if (!vendors.length) return null;
  return el("dl", { class: "deal-vendors", "aria-label": "Vendors" },
    vendorGroups(vendors, linkRecords).map(({ role, rows }) => {
      const label = role.replaceAll("_", " ");
      return el("div", { class: "deal-vendor-group" },
        el("dt", { class: "deal-vendor-role" }, label.charAt(0).toUpperCase() + label.slice(1)),
        el("dd", null, el("ul", null, rows.map(vendor => vendorNode(el, vendor, linkRecords)))),
      );
    }),
  );
}

function vendorNode(el, vendor, linkRecords) {
  const company = vendor.company?.name?.trim();
  const contact = vendor.contact?.name?.trim();
  const name = company || contact;
  const names = [
    company ? el("span", { class: "deal-vendor-company" }, company) : null,
    contact ? el("span", { class: "deal-vendor-contact" }, contact) : null,
  ];
  const query = new URLSearchParams({ q: name });
  if (vendor.party_id) query.set("record", vendor.party_id);
  const identity = linkRecords && name ? el("a", { class: "deal-vendor-record", href: `/vendors?${query}` }, names) : names;
  const email = vendor.contact?.email?.trim();
  const phone = vendor.contact?.phone?.trim();
  return el("li", null, identity, email || phone ? vendorContactNodes(el, email, phone) : null);
}

function vendorContactNodes(el, email, phone) {
  const { digits, extension } = phoneParts(phone || "");
  const phoneHref = digits ? `${phone.startsWith("+") ? "+" : ""}${digits}${extension ? `;ext=${extension}` : ""}` : "";
  const emailText = email?.split(/(?=[@.])/).flatMap((part, index) => index ? [el("wbr", null), part] : [part]);
  return el("details", { class: "deal-vendor-details" },
    el("summary", null, "Contact details"),
    email ? el("p", null, "Email ",
      el("a", { href: `mailto:${encodeURIComponent(email).replaceAll("%40", "@")}` }, emailText)) : null,
    phone ? el("p", null, "Phone ",
      phoneHref ? el("a", { href: `tel:${phoneHref}` }, phone) : phone) : null,
  );
}
