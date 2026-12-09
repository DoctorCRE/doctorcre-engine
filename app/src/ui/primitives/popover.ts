export function popover(anchor: HTMLElement, content: HTMLElement, options: { align?: "start" | "end" } = {}) {
  const doc = anchor.ownerDocument;
  const surface = doc.createElement("div");
  const previousExpanded = anchor.getAttribute("aria-expanded");
  const viewport = doc.defaultView;
  surface.className = "v2-popover";
  surface.popover = "auto";
  surface.append(content);
  (anchor.closest("dialog[open]") ?? doc.body).append(surface);
  anchor.setAttribute("aria-expanded", "true");
  surface.addEventListener("toggle", () => {
    if (!surface.matches(":popover-open")) close();
  });
  surface.showPopover({ source: anchor });
  const place = () => {
    const trigger = anchor.getBoundingClientRect();
    const panel = surface.getBoundingClientRect();
    const boundary = doc.documentElement;
    const above =
      trigger.bottom + panel.height + 12 > boundary.clientHeight &&
      trigger.top > boundary.clientHeight - trigger.bottom;
    const end = options.align === "end";
    const left = end ? trigger.right - panel.width : trigger.left;
    const top = above ? trigger.top - panel.height - 4 : trigger.bottom + 4;
    surface.style.left = `${Math.max(8, Math.min(left, boundary.clientWidth - panel.width - 8))}px`;
    surface.style.top = `${Math.max(8, top)}px`;
    surface.style.setProperty("--popover-origin", `${above ? "bottom" : "top"} ${end ? "right" : "left"}`);
  };
  place();
  viewport?.addEventListener("resize", place);
  function close() {
    if (!surface.isConnected) return;
    if (surface.matches(":popover-open")) surface.hidePopover();
    surface.remove();
    viewport?.removeEventListener("resize", place);
    if (previousExpanded === null) anchor.removeAttribute("aria-expanded");
    else anchor.setAttribute("aria-expanded", previousExpanded);
  }
  return { close };
}
