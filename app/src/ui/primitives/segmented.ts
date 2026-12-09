type Segment<T> = { value: T; label: string; count?: number; disabled?: boolean };

export function segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly Segment<T>[];
  value: T;
  onChange(value: T): void;
}): HTMLElement {
  const track = document.createElement("div");
  track.className = "v2-segmented";
  track.setAttribute("role", "group");
  track.setAttribute("aria-label", label);
  for (const option of options) {
    const segment = document.createElement("button");
    segment.className = "v2-segment";
    segment.type = "button";
    segment.textContent = option.label;
    segment.disabled = option.disabled ?? false;
    segment.setAttribute("aria-pressed", String(option.value === value));
    if (option.count !== undefined) {
      const count = document.createElement("span");
      count.className = "v2-count";
      count.textContent = String(option.count);
      segment.append(count);
    }
    segment.addEventListener("click", () => {
      if (segment.getAttribute("aria-pressed") === "true") return;
      track.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
      segment.setAttribute("aria-pressed", "true");
      onChange(option.value);
    });
    track.append(segment);
  }
  return track;
}
