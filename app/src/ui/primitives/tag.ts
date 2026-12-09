export type Status = "ok" | "warn" | "danger" | "info" | "hold";

export function tag(label: string, status?: Status, glyph = true): HTMLElement {
  const element = document.createElement("span");
  element.className = "v2-tag";
  if (status) {
    element.dataset.status = status;
    if (glyph) {
      const mark = document.createElement("span");
      mark.className = "v2-status-glyph";
      mark.setAttribute("aria-hidden", "true");
      element.append(mark);
    }
  }
  element.append(label);
  return element;
}
