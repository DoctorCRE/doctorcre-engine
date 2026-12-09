import type { ButtonKind } from "./button.ts";

export function mountStatesGallery({
  button,
  decisionCard,
  icon,
  pane,
  segmented,
  sheet,
  tag,
}: typeof import("./index.ts")) {
  const root = document.documentElement;
  const requested = new URLSearchParams(location.search).get("theme");
  root.dataset.theme = requested === "light" || (!requested && root.dataset.theme === "light") ? "light" : "dark";
  // The theme links follow whatever sets data-theme, including a capture that switches it after load.
  const markTheme = () => {
    for (const link of document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Theme"] a')) {
      if (link.href.endsWith(`theme=${root.dataset.theme}`)) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  };
  markTheme();
  new MutationObserver(markTheme).observe(root, { attributeFilter: ["data-theme"] });

  const el = <T extends keyof HTMLElementTagNameMap>(
    tagName: T,
    attributes: { class: string },
    ...children: (string | Node)[]
  ) => {
    const node = document.createElement(tagName);
    node.className = attributes.class;
    node.append(...children);
    return node;
  };
  const noop = () => {};
  const proposal = {
    finding: "The review date changed.",
    change: "Set the next review to Thursday.",
    source: { label: "Review notes" },
    confirm: noop,
    dismiss: noop,
    undo: noop,
  };
  const record = {
    eyebrow: "Invoice",
    title: "Harbor Point",
    facts: [{ label: "Due", value: "Thu, Dec 10" }],
    actions: { primary: { label: "Mark paid", run: noop } },
    doc: { proposal },
  };
  type State = (typeof states)[number][0];
  // Specimens without interactive states render once across the state columns.
  const once = new Set(["Pane", "Phone sheet", "Decision card", "Field error"]);
  const specimenButton = (kind: ButtonKind, label: string) => (state: State) =>
    button({ kind, label, busy: state === "busy", disabled: state === "disabled" });
  // Rows and cards show Busy the same way: a dimmed title and an inline spinner at the meta line's end.
  const markBusy = (state: State, control: HTMLElement, meta: HTMLElement) => {
    if (state !== "busy") return control;
    const spinner = icon("spinner");
    spinner.classList.add("v2-spinner");
    meta.append(spinner);
    control.setAttribute("aria-busy", "true");
    return control;
  };
  const statefulRow = (state: State) => {
    const meta = el("span", { class: "v2-row-meta" }, tag("Review", "warn"));
    return markBusy(
      state,
      el("button", { class: "v2-row" }, el("span", { class: "v2-row-title" }, "Harbor Point"), meta),
      meta,
    );
  };
  const statefulCard = (state: State) => {
    const meta = el(
      "span",
      { class: "v2-card-meta" },
      el("span", { class: "v2-avatar" }, "A"),
      tag("Overdue", "danger"),
    );
    return markBusy(
      state,
      el("button", { class: "v2-card" }, el("span", { class: "v2-card-title" }, "Harbor Point"), meta),
      meta,
    );
  };
  const examples: [string, (state: State) => HTMLElement][] = [
    ["Primary button", specimenButton("primary", "Confirm")],
    ["Secondary button", specimenButton("secondary", "Filter")],
    ["Quiet button", specimenButton("quiet", "Open")],
    ["Ghost button", specimenButton("ghost", "Undo")],
    [
      "Icon button",
      (state) =>
        button({
          kind: "quiet",
          label: "Close",
          icon: "close",
          iconOnly: true,
          busy: state === "busy",
          disabled: state === "disabled",
        }),
    ],
    [
      "Segmented",
      (state) =>
        segmented({
          label: "View",
          options: [
            { value: "all", label: "All" },
            { value: "mine", label: "Mine", disabled: state === "disabled" },
          ],
          value: state === "selected" ? "mine" : "all",
          onChange: noop,
        }),
    ],
    ["Tab", () => el("button", { class: "v2-tab" }, "Details")],
    [
      "Tag",
      () =>
        el(
          "div",
          { class: "tag-set" },
          tag("Ready", "ok"),
          tag("Due soon", "warn"),
          tag("Overdue", "danger"),
          tag("New", "info"),
          tag("On hold", "hold"),
        ),
    ],
    [
      "Chip",
      () =>
        el(
          "span",
          { class: "v2-chip" },
          "Mine",
          button({ kind: "quiet", label: "Remove filter", icon: "close", iconOnly: true }),
        ),
    ],
    [
      "Count",
      () =>
        el(
          "span",
          { class: "" },
          el("span", { class: "v2-count" }, "24"),
          " ",
          el("span", { class: "v2-count v2-count--unread" }, "3"),
        ),
    ],
    ["Avatar", () => el("span", { class: "v2-avatar" }, "A")],
    [
      "Field",
      (state) => {
        const input = el("input", { class: "v2-field" });
        input.placeholder = "Find a record";
        input.setAttribute("aria-label", "Find a record");
        if (state !== "busy") return input;
        const spinner = icon("spinner");
        spinner.classList.add("v2-spinner");
        const wrap = el("span", { class: "v2-field-wrap" }, input, spinner);
        wrap.setAttribute("aria-busy", "true");
        return wrap;
      },
    ],
    [
      "Field error",
      () => {
        const input = el("input", { class: "v2-field" });
        input.placeholder = "Record name";
        input.setAttribute("aria-label", "Record name");
        input.setAttribute("aria-invalid", "true");
        input.setAttribute("aria-describedby", "fieldErrorSpecimen");
        const message = el("div", { class: "v2-field-error" }, "Enter a record name.");
        message.id = "fieldErrorSpecimen";
        return el("div", { class: "" }, input, message);
      },
    ],
    ["Row", statefulRow],
    ["Card", statefulCard],
    [
      "Lane",
      (state) => {
        const lane = el(
          "div",
          { class: "v2-lane v2-scroll" },
          el("div", { class: "v2-lane-heading" }, "Negotiation ", el("span", { class: "v2-count" }, "1")),
          statefulRow(state),
        );
        lane.tabIndex = 0;
        return lane;
      },
    ],
    ["Pane", () => pane({ record, onClose: noop })],
    ["Popover", () => el("div", { class: "v2-popover" }, el("button", { class: "v2-menu-item" }, "Mine"))],
    ["Toast", () => el("div", { class: "v2-toast" }, "Saved", button({ kind: "ghost", label: "Undo" }))],
    ["Status line", () => el("div", { class: "v2-status-line" }, "Updated 3:15 PM")],
    [
      "Phone sheet",
      () => {
        const phone = sheet({ record, onClose: noop });
        return el("div", { class: phone.className }, ...phone.childNodes);
      },
    ],
    ["Decision card", () => decisionCard(proposal)],
    ["Calendar day", () => el("button", { class: "v2-day" }, "8")],
    ["Phone tab", () => el("button", { class: "v2-phone-tab" }, icon("home", 20), "Home")],
  ];

  const states = [
    ["rest", "Rest"],
    ["hover", "Hover"],
    ["focus", "Focus-visible"],
    ["active", "Active"],
    ["selected", "Selected"],
    ["disabled", "Disabled"],
    ["busy", "Busy"],
  ] as const;
  const stateHead = document.getElementById("stateHead");
  for (const [, label] of states) {
    const heading = el("th", { class: "" }, label);
    heading.scope = "col";
    stateHead?.append(heading);
  }
  for (const [label, render] of examples) {
    const name = el("th", { class: "" }, label);
    name.scope = "row";
    if (once.has(label)) {
      const cell = el("td", { class: "" }, render("rest"));
      cell.colSpan = states.length;
      document.getElementById("stateRows")?.append(el("tr", { class: "" }, name, cell));
      continue;
    }
    const cells = states.map(([state]) => {
      const example = render(state);
      const controls =
        example instanceof HTMLButtonElement || example instanceof HTMLInputElement
          ? [example]
          : [...example.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")];
      const control = controls.find((node) => node.matches(".v2-btn--primary")) ?? controls.at(-1);
      if (control) {
        control.dataset.previewState = state;
        if (state === "selected" && !control.matches("input, .v2-btn--primary")) {
          const role = control.getAttribute("role");
          if (role === "tab" || role === "option") control.setAttribute("aria-selected", "true");
          control.classList.add("is-selected");
        }
        if (state === "disabled") {
          for (const node of controls) node.disabled = true;
        }
      }
      return el("td", { class: "" }, example);
    });
    document.getElementById("stateRows")?.append(el("tr", { class: "" }, name, ...cells));
  }
}
