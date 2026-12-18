import { isTextEntry } from "../keyboard-input.ts";

type Step = { target: string; title?: string; text: string };
type CloseReason = "dismiss" | "navigate" | "retire";

const allSteps: readonly Step[] = [
  {
    target: '[data-app-nav-item][href="/"]',
    title: "Home",
    text: "Start with your agenda. Home brings together upcoming work and deals that need attention.",
  },
  {
    target: '[data-app-nav-item][href="/deals"]',
    text: "Follow each deal through its phase, next step, and next date. Open a deal to review its details.",
  },
  {
    target: '[data-app-nav-item][href="/leads"]',
    text: "Search and review potential clients in Leads. Open a lead to see its details before deciding what comes next.",
  },
  {
    target: '[data-app-nav-item][href="/marketing"]',
    text: "Open Marketing to plan and review the week's social posts.",
  },
  { target: "#askDocLink", title: "Ask Doc", text: "Open Ask Doc to ask about deals, leads, clients, or your mail." },
  {
    target: "#callModeButton",
    title: "Call mode",
    text: "Use Call Mode to record and review your weekly pipeline call.",
  },
];
const GUIDE_HTML =
  '<header><h2 id="walkthroughTitle">How DoctorCRE works</h2><button type="button" data-skip aria-label="Skip walkthrough">×</button></header><div aria-live="polite" aria-atomic="true"><p data-progress></p><h3 data-step></h3><p id="walkthroughText"></p></div><footer><button type="button" data-back>Back</button><button type="button" data-next>Next</button></footer>';
const GAP = 12;

function required<T extends Element>(node: T | null): T {
  if (!node) throw new Error("The walkthrough guide is missing a part");
  return node;
}

function createGuide(root: Document) {
  const guide = root.createElement("section");
  guide.dataset.walkthrough = "";
  guide.className = "app-walkthrough";
  guide.setAttribute("role", "dialog");
  guide.setAttribute("aria-labelledby", "walkthroughTitle");
  guide.setAttribute("aria-describedby", "walkthroughText");
  guide.innerHTML = GUIDE_HTML;
  root.body.append(guide);
  return guide;
}

// On the rail the guide sits beside the page at the target's height when it fits there.
function placeBeside(root: Document, win: Window, guide: HTMLElement, target: Element) {
  guide.dataset.position = "beside";
  root.body.style.removeProperty("--walkthrough-room");
  const { height } = guide.getBoundingClientRect();
  const edge = target.getBoundingClientRect();
  const top = Math.max(GAP, Math.min(edge.top, win.innerHeight - height - GAP));
  if (top + height > win.innerHeight - GAP) return false;
  guide.style.setProperty("--walkthrough-top", `${top}px`);
  return true;
}

function placeAboveOrBelow(root: Document, win: Window, guide: HTMLElement, target: Element) {
  for (const position of ["top", "bottom"]) {
    guide.dataset.position = position;
    const box = guide.getBoundingClientRect();
    root.body.style.setProperty("--walkthrough-room", `${box.height}px`);
    const edge = target.getBoundingClientRect();
    const fits = box.left >= 0 && box.top >= 0 && box.right <= win.innerWidth && box.bottom <= win.innerHeight;
    const overlaps = edge.left < box.right && edge.right > box.left && edge.top < box.bottom && edge.bottom > box.top;
    if (fits && !overlaps) return true;
  }
  return false;
}

export function openWalkthrough(root: Document): void {
  const win = root.defaultView;
  if (!win || root.querySelector("[data-walkthrough]")) return;
  const callButton = root.querySelector("#callModeButton");
  const availableSteps = () => allSteps.filter(({ target }) => root.querySelector(`${target}:not([hidden])`));
  let steps = availableSteps();
  const avatar = required(root.getElementById("selfAvatar"));
  const account = required(root.getElementById("accountMenu"));
  const guide = createGuide(root);
  let index = 0;
  let target: HTMLElement | null = null;
  const next = required(guide.querySelector<HTMLButtonElement>("[data-next]"));
  const back = required(guide.querySelector<HTMLButtonElement>("[data-back]"));
  const place = () => {
    if (!target || !guide.isConnected) return;
    const inAccount = Boolean(target.closest("#accountMenu"));
    account.hidden = !inAccount;
    avatar.setAttribute("aria-expanded", String(inAccount));
    target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    const railed = parseFloat(win.getComputedStyle(root.documentElement).getPropertyValue("--layout-rail")) > 0;
    for (const compact of [false, true]) {
      guide.toggleAttribute("data-compact", compact);
      // Wherever it sits, the page moves over by the guide's size, so no step covers it; the target is measured after that move.
      if (railed && placeBeside(root, win, guide, target)) return;
      if (placeAboveOrBelow(root, win, guide, target)) return;
    }
  };
  // eslint-disable-next-line no-restricted-syntax -- 1 placement frame per walkthrough resize event; place only updates local target geometry.
  const resize = () => win.requestAnimationFrame(place);
  const paint = () => {
    target?.classList.remove("app-walkthrough-target");
    const step = steps[index];
    if (!step) return;
    // The rail and the phone tab bar both carry each destination; light the one on screen.
    target = required(root.querySelector<HTMLElement>(`${step.target}:not([hidden])`));
    required(guide.querySelector("[data-progress]")).textContent = `${index + 1} of ${steps.length}`;
    required(guide.querySelector("[data-step]")).textContent = step.title || target.getAttribute("aria-label");
    required(guide.querySelector("#walkthroughText")).textContent = step.text;
    required(guide.querySelector("[aria-live]")).scrollTop = 0;
    target.classList.add("app-walkthrough-target");
    back.disabled = index === 0;
    next.textContent = index === steps.length - 1 ? "Done" : "Next";
    place();
  };
  // Crossing phone width adds or drops destinations; the guide stays on the step it showed when that step remains.
  const availability = new win.MutationObserver(() => {
    const shown = steps[index];
    steps = availableSteps();
    const kept = shown ? steps.indexOf(shown) : -1;
    index = kept >= 0 ? kept : Math.min(index, steps.length - 1);
    paint();
  });
  for (const control of [callButton, root.getElementById("askDocLink")]) {
    if (control) availability.observe(control, { attributes: true, attributeFilter: ["hidden"] });
  }
  const close = (reason: CloseReason = "dismiss") => {
    availability.disconnect();
    target?.classList.remove("app-walkthrough-target");
    if (reason !== "navigate") {
      account.hidden = true;
      avatar.setAttribute("aria-expanded", "false");
    }
    guide.remove();
    root.body.style.removeProperty("--walkthrough-room");
    win.removeEventListener("keydown", keydown, true);
    win.removeEventListener("resize", resize);
    win.removeEventListener("doctorcre-session-invalidated", retire);
    root.removeEventListener("click", leave, true);
    if (reason === "dismiss") avatar.focus();
  };
  const keydown = (event: KeyboardEvent) => {
    if (isTextEntry(event)) return;
    if (root.querySelector("dialog:modal")) {
      close("retire");
      return;
    }
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close();
  };
  const retire = () => close("retire");
  const leave = (event: MouseEvent) => {
    if (!(event.target instanceof win.Node) || !guide.contains(event.target)) close("navigate");
  };
  guide.addEventListener("click", (event) => {
    event.stopPropagation();
    const clicked = event.target instanceof win.Element ? event.target : null;
    if (clicked?.closest("[data-skip]")) close();
    else if (clicked?.closest("[data-back]") && index > 0) {
      index--;
      paint();
    } else if (clicked?.closest("[data-next]")) {
      if (index === steps.length - 1) close();
      else {
        index++;
        paint();
      }
    }
  });
  win.addEventListener("keydown", keydown, true);
  root.addEventListener("click", leave, true);
  win.addEventListener("resize", resize);
  win.addEventListener("doctorcre-session-invalidated", retire, { once: true });
  paint();
  next.focus();
}
