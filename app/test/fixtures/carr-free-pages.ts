export const legacyAsset =
  /(?:https?:)?\/\/(?:api\.doctorcre\.com|api\.practicecre\.com|dealroom\.doctorcre\.com|reports\.doctorcre\.com|[^/"'\s]*carr[^/"'\s]*\.workers\.dev)(?=[/:"'\s]|$)/i;

export const partnerPages = [
  ["/", "/workspace.html"],
  ["/?view=charts", "/charts.html"],
  ["/deals", "/pipeline.html"],
  ["/deals?view=national", "/index.html"],
  ["/leads", "/leads.html"],
  ["/calendar", "/calendar.html"],
  ["/inbox", "/inbox.html"],
  ["/invoices", "/invoices.html"],
  ["/clients?client=C-701", "/business.html"],
  ["/vendors?vendor=V-702", "/business.html"],
  ["/relationships", "/relationships.html"],
  ["/search?q=example", "/search.html"],
  ["/doc-chats", "/doc-chats.html"],
] as const;
