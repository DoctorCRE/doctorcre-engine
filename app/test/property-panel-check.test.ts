import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

type PanelRequest = (path: string) => Promise<unknown>;
type Fact = {
  label: string;
  value: string;
  source: { locator: string } | null;
  as_of: string | null;
  source_crs: string | null;
  status: string;
};
type PanelChild = Node | string | null | undefined | false | PanelChild[];

type JsdomHarnessModule = {
  openDom(html: string, options: ConstructorParameters<typeof JSDOM>[1]): JSDOM;
};
function isJsdomHarnessModule(value: unknown): value is JsdomHarnessModule {
  return typeof value === "object" && value !== null && "openDom" in value && typeof value.openDom === "function";
}
const jsdomHarness: unknown = await import(import.meta.resolve("./jsdom-harness.mjs"));
if (!isJsdomHarnessModule(jsdomHarness)) throw new Error("Missing expected exports from ./jsdom-harness.mjs");
const { openDom } = jsdomHarness;
type PropertyPanelModule = {
  mountPropertyPanel(options: { tour: typeof tour; request: PanelRequest; document: Document }): unknown;
  propertyPanelView(evidence: unknown): Fact[];
  propertyFactDetail(document: Document, fact: Fact): PanelChild;
  renderPropertyPanel(document: Document, evidence: unknown): PanelChild;
};
function isPropertyPanelModule(value: unknown): value is PropertyPanelModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountPropertyPanel" in value &&
    typeof value.mountPropertyPanel === "function" &&
    "propertyPanelView" in value &&
    typeof value.propertyPanelView === "function" &&
    "propertyFactDetail" in value &&
    typeof value.propertyFactDetail === "function" &&
    "renderPropertyPanel" in value &&
    typeof value.renderPropertyPanel === "function"
  );
}
const propertyPanel: unknown = await import(import.meta.resolve("../tours/property-panel.js"));
if (!isPropertyPanelModule(propertyPanel)) throw new Error("Missing expected exports from ../tours/property-panel.js");
const {
  mountPropertyPanel,
  propertyPanelView,
  propertyFactDetail: factDetail,
  renderPropertyPanel: panelNodes,
} = propertyPanel;
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

function children(value: PanelChild): (Node | string)[] {
  if (Array.isArray(value)) return value.flatMap(children);
  return value == null || value === false ? [] : [value];
}

function content(node: Node) {
  return required(node.textContent);
}

function renderPropertyNodes(build: (document: Document) => PanelChild) {
  const dom = new JSDOM();
  const { document } = dom.window;
  document.body.replaceChildren(...children(build(document)));
  const html = document.body.innerHTML;
  dom.window.close();
  return html;
}
const renderPropertyPanel = (evidence: unknown) => renderPropertyNodes((doc) => panelNodes(doc, evidence));
const propertyFactDetail = (item: Fact | undefined) => renderPropertyNodes((doc) => factDetail(doc, required(item)));

const source = {
  locator: "https://county.example.invalid/parcel/17",
  evidence_class: "direct_source",
  retrieved_at: "2026-09-20T12:00:00Z",
};
const reviewed = (
  value: string,
  overrides: {
    geometry_precision?: string;
    source?: typeof source;
    as_of?: string;
    effective_from?: string;
    effective_to?: string;
  } = {},
) => ({
  status: "reviewed",
  value,
  as_of: "2026-09-21T12:00:00Z",
  effective_from: "2026-01-01T00:00:00Z",
  effective_to: null,
  geometry_precision: "jurisdiction_reference",
  geometry_method: null,
  source_crs: "EPSG:4326",
  review_state: "reviewed",
  source,
  determination_status: "context_only",
  conflicts: [],
  ...overrides,
});
const unknown = {
  status: "unavailable",
  value: null,
  reason: "authoritative_coverage_missing",
  as_of: null,
  effective_from: null,
  effective_to: null,
  geometry_precision: "unknown",
  geometry_method: null,
  source_crs: null,
  review_state: "unknown",
  source: null,
  determination_status: "context_only",
  conflicts: [],
};
const evidence = {
  schema: "tour-property-evidence.v1",
  property_id: "10000000-0000-4000-8000-000000000001",
  as_of: "2026-09-29T12:00:00.000Z",
  facts: {
    county: reviewed("Escambia"),
    municipality: unknown,
    special_authority: unknown,
    parcel: reviewed("17-3S-29-0000-001", { geometry_precision: "parcel_reference" }),
    site_address: reviewed("101 Example Way"),
    building: reviewed("Clinic Plaza"),
  },
};

const otherProperty = "10000000-0000-4000-8000-000000000002";
const tour = {
  stops: [
    { property_id: evidence.property_id, name: "Clinic Plaza" },
    { property_id: otherProperty, name: "Second property" },
  ],
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
function openPanel(request: PanelRequest) {
  const dom = openDom('<section id="property-evidence"></section>', { runScripts: "outside-only" });
  const root = required(dom.window.document.getElementById("property-evidence"));
  return {
    window: dom.window,
    root,
    mount: (value = tour) => mountPropertyPanel({ tour: value, request, document: dom.window.document }),
    change(selector: string, value: string) {
      const input = root.querySelector(selector);
      if (!(input instanceof dom.window.HTMLInputElement) && !(input instanceof dom.window.HTMLSelectElement)) {
        throw new Error(`Expected a property field at ${selector}`);
      }
      input.value = value;
      input.dispatchEvent(new dom.window.Event("change"));
    },
  };
}

test("clearing the date removes reviewed facts through a property switch and remount until a date is supplied", async () => {
  const calls: URL[] = [];
  const panel = openPanel(async (path) => {
    const url = new URL(path, "https://app.example.invalid");
    calls.push(url);
    return url.searchParams.get("property_id") === otherProperty
      ? { ...evidence, property_id: otherProperty, facts: { county: reviewed("Walton") } }
      : evidence;
  });
  panel.mount();
  await settle();
  assert.match(content(panel.root), /Escambia/);
  panel.change("#property-evidence-date", "");
  await settle();
  function dateRequired() {
    assert.equal(required(panel.root.querySelector<HTMLInputElement>("#property-evidence-date")).value, "");
    assert.match(content(required(panel.root.querySelector("#property-evidence-content"))), /Choose an as-of date/);
    assert.equal(panel.root.querySelectorAll(".property-fact, .property-layer-node").length, 0);
    assert.doesNotMatch(content(panel.root), /Escambia|Reviewed/);
    assert.equal(calls.length, 1);
  }
  dateRequired();
  panel.change("#property-evidence-select", otherProperty);
  await settle();
  dateRequired();
  panel.mount();
  await settle();
  dateRequired();
  assert.equal(required(panel.root.querySelector<HTMLSelectElement>("#property-evidence-select")).value, otherProperty);
  panel.change("#property-evidence-date", "2026-01-15");
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(required(calls.at(-1)).searchParams.get("property_id"), otherProperty);
  assert.equal(required(calls.at(-1)).searchParams.get("as_of"), "2026-01-15T23:59:59.999Z");
  assert.match(content(panel.root), /Walton/);
  assert.doesNotMatch(content(panel.root), /Escambia/);
});

test("clearing the date rejects a pending evidence result", async () => {
  let resolve: ((value: unknown) => void) | undefined;
  const panel = openPanel(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  panel.mount();
  panel.change("#property-evidence-date", "");
  required(resolve)(evidence);
  await settle();
  assert.match(content(required(panel.root.querySelector("#property-evidence-content"))), /Choose an as-of date/);
  assert.equal(panel.root.querySelectorAll(".property-fact").length, 0);
});

test("reorder and save remounts preserve the selected property, historical date and loaded evidence without refetching", async () => {
  const calls: URL[] = [];
  const panel = openPanel(async (path) => {
    calls.push(new URL(path, "https://app.example.invalid"));
    return evidence;
  });
  panel.mount();
  await settle();
  panel.change("#property-evidence-select", otherProperty);
  await settle();
  panel.change("#property-evidence-date", "2026-01-15");
  await settle();
  const count = calls.length;
  const html = required(panel.root.querySelector("#property-evidence-content")).innerHTML;
  panel.mount({ stops: [...tour.stops].reverse() });
  await settle();
  panel.mount();
  await settle();
  assert.equal(required(panel.root.querySelector<HTMLInputElement>("#property-evidence-date")).value, "2026-01-15");
  assert.equal(required(panel.root.querySelector<HTMLSelectElement>("#property-evidence-select")).value, otherProperty);
  assert.equal(calls.length, count);
  assert.equal(required(panel.root.querySelector("#property-evidence-content")).innerHTML, html);
  panel.change("#property-evidence-date", "2026-01-16");
  await settle();
  assert.equal(calls.length, count + 1);
  assert.equal(required(calls.at(-1)).searchParams.get("as_of"), "2026-01-16T23:59:59.999Z");
  panel.change("#property-evidence-select", evidence.property_id);
  await settle();
  assert.equal(calls.length, count + 2);
  assert.equal(required(calls.at(-1)).searchParams.get("property_id"), evidence.property_id);
});

test("an unchanged remount reuses the pending read and renders its result into the current panel", async () => {
  let resolve: ((value: unknown) => void) | undefined;
  const pending = new Promise((done) => {
    resolve = done;
  });
  const calls: string[] = [];
  const panel = openPanel((path) => {
    calls.push(path);
    return pending;
  });
  panel.mount();
  panel.mount({ stops: [...tour.stops].reverse() });
  assert.equal(calls.length, 1);
  assert.match(content(panel.root), /Loading evidence/);
  required(resolve)(evidence);
  await settle();
  assert.match(content(required(panel.root.querySelector("#property-evidence-content"))), /Escambia/);
});

test("changed selection rejects a late read; unavailable evidence retries on remount", async () => {
  let resolveOld: ((value: unknown) => void) | undefined;
  const pending = new Promise((done) => {
    resolveOld = done;
  });
  let count = 0;
  const panel = openPanel(async () => {
    count += 1;
    if (count === 1) return pending;
    if (count === 2) throw new Error("unavailable");
    return { ...evidence, facts: { county: reviewed("Walton") } };
  });
  panel.mount();
  panel.change("#property-evidence-select", otherProperty);
  await settle();
  required(resolveOld)(evidence);
  await settle();
  assert.match(content(panel.root), /unavailable/);
  assert.doesNotMatch(content(panel.root), /Escambia/);
  panel.mount();
  await settle();
  assert.equal(count, 3);
  assert.match(content(panel.root), /Walton/);
});

const localDates: [string, string, string, string][] = [
  ["America/Chicago", "2026-09-30T01:30:00.000Z", "2026-09-29", "2026-09-30"],
  ["Asia/Tokyo", "2026-09-29T16:30:00.000Z", "2026-09-30", "2026-09-29"],
];
for (const [timezone, instant, today, otherDay] of localDates)
  test(`the default date and today read use the local calendar in ${timezone}`, async (t) => {
    const oldTimezone = process.env.TZ;
    process.env.TZ = timezone;
    t.after(() => {
      if (oldTimezone === undefined) delete process.env.TZ;
      else process.env.TZ = oldTimezone;
    });
    const calls: URL[] = [];
    const panel = openPanel(async (path) => {
      calls.push(new URL(path, "https://app.example.invalid"));
      return evidence;
    });
    const NativeDate = panel.window.Date;
    class TestDate extends NativeDate {
      static now() {
        return NativeDate.parse(instant);
      }
    }
    const date = new Proxy(TestDate, {
      construct(_target, args: unknown[], newTarget) {
        const result: unknown = Reflect.construct(NativeDate, args.length ? args : [instant], newTarget);
        if (!(result instanceof NativeDate)) throw new Error("Expected a local calendar date");
        return result;
      },
    });
    Object.assign(panel.window, { Date: date });
    panel.mount();
    await settle();
    assert.equal(required(panel.root.querySelector<HTMLInputElement>("#property-evidence-date")).value, today);
    assert.equal(required(calls.at(-1)).searchParams.get("as_of"), instant);
    panel.change("#property-evidence-date", otherDay);
    await settle();
    assert.equal(required(calls.at(-1)).searchParams.get("as_of"), `${otherDay}T23:59:59.999Z`);
    panel.change("#property-evidence-date", today);
    await settle();
    assert.equal(required(calls.at(-1)).searchParams.get("as_of"), instant);
  });

test("panel carries the API provenance into every reviewed fact and shows unavailable governing layers", () => {
  const view = propertyPanelView(evidence);
  assert.deepEqual(
    view.map((item) => item.label),
    ["County", "Municipality", "Special authority", "Parcel", "Site address", "Building"],
  );
  assert.equal(required(view[0]).value, "Escambia");
  assert.equal(required(required(view[0]).source).locator, source.locator);
  assert.equal(required(view[0]).as_of, evidence.facts.county.as_of);
  assert.equal(required(view[0]).source_crs, "EPSG:4326");
  assert.equal(required(view[1]).value, "Unknown");
  assert.equal(required(view[1]).status, "unavailable");
  assert.match(renderPropertyPanel(evidence), /<svg[\s\S]*<path/);
  assert.match(renderPropertyPanel(evidence), /https:\/\/county\.example\.invalid\/parcel\/17/);
  assert.match(renderPropertyPanel(evidence), /2026-09-21/);
  assert.match(renderPropertyPanel(evidence), /Coverage unavailable/);
  assert.match(renderPropertyPanel(evidence), /Context only/);
});

test("conflict is visible without choosing a governing county", () => {
  const conflict = {
    ...evidence,
    facts: {
      ...evidence.facts,
      county: {
        ...unknown,
        status: "conflicted",
        review_state: "conflicted",
        reason: "evidence_conflict",
        as_of: "2026-09-22T00:00:00Z",
        conflicts: [reviewed("Bay"), reviewed("Walton")],
      },
    },
  };
  const html = renderPropertyPanel(conflict);
  assert.equal(required(propertyPanelView(conflict)[0]).value, "Unknown");
  assert.match(html, /Conflicting evidence/);
  assert.match(html, /Bay/);
  assert.match(html, /Walton/);
  assert.doesNotMatch(html, /legal determination/i);
  const detail = propertyFactDetail(propertyPanelView(conflict)[0]);
  assert.match(detail, /Bay[\s\S]*Effective[\s\S]*2026-01-01/);
  assert.match(detail, /Walton[\s\S]*Geometry precision[\s\S]*jurisdiction reference/);
  assert.match(detail, /Walton[\s\S]*Review[\s\S]*reviewed/);
  assert.match(detail, /https:\/\/county\.example\.invalid\/parcel\/17/);
});

test("property evidence and dialog details render markup-like values as text", async () => {
  const value = "<strong>sample</strong><script>sample</script>";
  const hostile = {
    ...evidence,
    facts: { ...evidence.facts, building: reviewed(value, { source: { ...source, locator: "invalid:synthetic" } }) },
  };
  const panel = openPanel(async () => hostile);
  panel.mount();
  await settle();
  const button = required(panel.root.querySelector<HTMLButtonElement>('[data-evidence-field="building"]'));
  const fact = required(button.querySelector("strong"));
  assert.equal(required(fact.firstChild).nodeType, 3);
  assert.equal(required(fact.firstChild).textContent, value);
  assert.equal(fact.childElementCount, 0);
  const svg = required(panel.root.querySelector(".property-layer-diagram"));
  assert.equal(required(svg.querySelector("path")).namespaceURI, svg.namespaceURI);
  const layer = required(svg.querySelector('[data-layer="building"]'));
  assert.deepEqual(
    [...layer.children].map((node) => node.localName),
    ["rect", "circle", "text", "text"],
  );
  required(panel.root.querySelector("dialog")).showModal = function () {
    this.open = true;
  };
  button.click();
  const detail = required(panel.root.querySelector(".property-dialog-content"));
  assert.equal(required(detail.querySelector("strong")).textContent, value);
  assert.equal(detail.querySelector('script, a[href^="invalid:"]'), null);
});

test("long site names fit the diagram while the fact card keeps the full value", () => {
  const address = "123 Long Synthetic Example Drive, Example City, Florida";
  const html = renderPropertyPanel({ ...evidence, facts: { ...evidence.facts, site_address: reviewed(address) } });
  assert.match(html, /<text[^>]*class="node-value">123 Long Synthetic Examp…<\/text>/);
  assert.match(html, /<strong>123 Long Synthetic Example Drive, Example City, Florida<\/strong>/);
});

test("an evidence response without useful facts uses one unavailable summary", () => {
  const html = renderPropertyPanel({ schema: "tour-property-evidence.v1", facts: { county: unknown } });
  assert.match(html, /Property evidence is unavailable/);
  assert.doesNotMatch(html, /property-fact-grid|property-layer-diagram|data-evidence-field/);
});

test("missing property evidence keeps its summary and explains coverage for every field", async () => {
  const panel = openPanel(async () => ({
    schema: "tour-property-evidence.v1",
    facts: {
      county: { ...unknown, status: "unknown", reason: "no_authorized_evidence" },
      municipality: unknown,
      special_authority: unknown,
    },
  }));
  panel.mount();
  await settle();
  const coverage = required(panel.root.querySelector("#property-evidence-content"));
  assert.match(content(coverage), /Property evidence is unavailable/);
  const disclosure = coverage.querySelector("details");
  assert.ok(disclosure, "field coverage remains available when no facts are reviewed");
  assert.equal(required(disclosure.querySelector("summary")).textContent, "Field coverage");
  assert.equal(disclosure.open, false);
  const rows = [...disclosure.querySelectorAll("li")].map((row) => row.textContent);
  assert.deepEqual(rows, [
    "County · Unknown · No authorized evidence",
    "Municipality · Coverage unavailable · Authoritative coverage missing",
    "Special authority · Coverage unavailable · Authoritative coverage missing",
    "Parcel · Unknown · Reason not recorded",
    "Site address · Unknown · Reason not recorded",
    "Building · Unknown · Reason not recorded",
  ]);
  assert.equal(coverage.querySelectorAll(".property-fact-grid, svg").length, 0);
});

test("fact details explain unavailable and conflicted evidence without replacing reviewed provenance", async () => {
  const panel = openPanel(async () => ({
    ...evidence,
    facts: {
      ...evidence.facts,
      county: {
        ...unknown,
        status: "conflicted",
        reason: "evidence_conflict",
        conflicts: [reviewed("Bay"), reviewed("Walton")],
      },
    },
  }));
  panel.mount();
  await settle();
  const dialog = required(panel.root.querySelector("dialog"));
  dialog.showModal = function () {
    this.open = true;
  };
  required(panel.root.querySelector<HTMLButtonElement>('[data-evidence-field="municipality"]')).click();
  assert.match(content(dialog), /Authoritative coverage missing/);
  required(panel.root.querySelector<HTMLButtonElement>('[data-evidence-field="county"]')).click();
  assert.match(content(dialog), /Evidence conflicts require review/);
  assert.match(content(dialog), /Bay/);
  assert.match(content(dialog), /Walton/);
  required(panel.root.querySelector<HTMLButtonElement>('[data-evidence-field="building"]')).click();
  assert.match(content(dialog), /Clinic Plaza/);
  assert.match(content(dialog), /EPSG:4326/);
  assert.doesNotMatch(content(dialog), /Reason not recorded/);
});

test("missing and unrecognized coverage reasons stay explicit without rendering raw provider text", async () => {
  const reasons = [undefined, null, "future_reason", "__proto__", "constructor", "<img src=x onerror=alert(1)>"];
  const fields = ["county", "municipality", "special_authority", "parcel", "site_address", "building"];
  const facts = Object.fromEntries(fields.map((field, index) => [field, { ...unknown, reason: reasons[index] }]));
  const panel = openPanel(async () => ({ ...evidence, facts }));
  panel.mount();
  await settle();
  const disclosure = required(panel.root.querySelector("#property-evidence-content details"));
  assert.equal(disclosure.querySelectorAll("li").length, 6);
  for (const row of disclosure.querySelectorAll("li")) assert.match(content(row), /Reason not recorded$/);
  assert.doesNotMatch(content(disclosure), /future_reason|__proto__|constructor|onerror|function|Object/);
  assert.equal(disclosure.querySelectorAll("img, script").length, 0);
  const detail = propertyFactDetail(
    propertyPanelView({ ...evidence, facts: { ...evidence.facts, municipality: facts.building } })[1],
  );
  assert.match(detail, /Reason not recorded/);
  assert.doesNotMatch(detail, /<img|onerror/);
});

test("an optional UTC time selects intraday evidence and clearing it restores date-only history", async () => {
  const calls: URL[] = [];
  const panel = openPanel(async (path) => {
    const url = new URL(path, "https://app.example.invalid");
    calls.push(url);
    const morning = url.searchParams.get("as_of") === "2026-01-15T09:30:45.000Z";
    return { ...evidence, facts: { county: reviewed(morning ? "Bay" : "Walton") } };
  });
  panel.mount();
  await settle();
  panel.change("#property-evidence-date", "2026-01-15");
  await settle();
  assert.match(content(panel.root), /Walton/);
  panel.change("#property-evidence-time", "09:30:45");
  await settle();
  assert.equal(required(calls.at(-1)).searchParams.get("as_of"), "2026-01-15T09:30:45.000Z");
  assert.match(content(panel.root), /Bay/);
  assert.doesNotMatch(content(panel.root), /Walton/);
  panel.change("#property-evidence-time", "");
  await settle();
  assert.equal(required(calls.at(-1)).searchParams.get("as_of"), "2026-01-15T23:59:59.999Z");
  assert.match(content(panel.root), /Walton/);
});

test("fact details preserve exact UTC evidence and effective timestamps", () => {
  const item = propertyPanelView({
    ...evidence,
    facts: {
      county: reviewed("Bay", {
        as_of: "2026-01-15T09:30:45.123Z",
        effective_from: "2026-01-15T09:00:00Z",
        effective_to: "2026-01-15T13:00:00Z",
        source: { ...source, retrieved_at: "2026-01-15T09:30:40Z" },
      }),
    },
  })[0];
  const html = propertyFactDetail(item);
  assert.match(html, /2026-01-15T09:30:45.123Z/);
  assert.match(html, /2026-01-15T09:00:00.000Z/);
  assert.match(html, /2026-01-15T13:00:00.000Z/);
  assert.match(html, /2026-01-15T09:30:40.000Z/);
});

test("property evidence offers a working retry after a failed read", async () => {
  const calls: string[] = [];
  const panel = openPanel(async (path) => {
    calls.push(path);
    if (calls.length < 3) throw new Error("synthetic service unavailable");
    return evidence;
  });
  panel.mount();
  await settle();
  panel.change("#property-evidence-date", "2026-01-15");
  await settle();

  const retry = panel.root.querySelector<HTMLButtonElement>("#property-evidence-content [data-property-retry]");
  assert.equal(retry?.textContent, "Retry");
  assert.match(content(required(panel.root.querySelector("#property-evidence-content"))), /temporarily unavailable/i);
  required(retry).click();
  await settle();

  assert.equal(calls.length, 3);
  const failedRead = new URL(required(calls[1]), "https://app.example.invalid");
  const retriedRead = new URL(required(calls[2]), "https://app.example.invalid");
  assert.equal(failedRead.searchParams.get("property_id"), evidence.property_id);
  assert.equal(failedRead.searchParams.get("as_of"), "2026-01-15T23:59:59.999Z");
  assert.equal(retriedRead.href, failedRead.href, "retry preserves the selected property and as-of instant");
  assert.match(content(required(panel.root.querySelector("#property-evidence-content"))), /Escambia/);
  assert.equal(panel.root.querySelector("#property-evidence-content [data-property-retry]"), null);
});

test("intraday selection survives remount and rejects evidence from an earlier time", async () => {
  let resolveOld: ((value: unknown) => void) | undefined;
  const calls: URL[] = [];
  const panel = openPanel((path) => {
    const url = new URL(path, "https://app.example.invalid");
    calls.push(url);
    if (url.searchParams.get("as_of") === "2026-01-15T09:00:00.000Z")
      return new Promise((resolve) => {
        resolveOld = resolve;
      });
    return Promise.resolve({ ...evidence, facts: { county: reviewed("Bay") } });
  });
  panel.mount();
  await settle();
  panel.change("#property-evidence-date", "2026-01-15");
  await settle();
  panel.change("#property-evidence-time", "09:00");
  panel.change("#property-evidence-time", "13:00");
  await settle();
  required(resolveOld)({ ...evidence, facts: { county: reviewed("Walton") } });
  await settle();
  assert.match(content(panel.root), /Bay/);
  assert.doesNotMatch(content(panel.root), /Walton/);
  const count = calls.length;
  panel.mount({ stops: [...tour.stops].reverse() });
  await settle();
  assert.equal(required(panel.root.querySelector<HTMLInputElement>("#property-evidence-time")).value, "13:00");
  assert.equal(calls.length, count);
  panel.change("#property-evidence-select", otherProperty);
  await settle();
  assert.equal(required(calls.at(-1)).searchParams.get("as_of"), "2026-01-15T13:00:00.000Z");
  panel.change("#property-evidence-date", "");
  panel.change("#property-evidence-time", "14:00");
  await settle();
  assert.equal(calls.length, count + 1);
  assert.match(content(panel.root), /Choose an as-of date/);
});

for (const timezone of ["America/Chicago", "Asia/Tokyo"])
  test(`explicit intraday reads use UTC in ${timezone}`, async (t) => {
    const oldTimezone = process.env.TZ;
    process.env.TZ = timezone;
    t.after(() => {
      if (oldTimezone === undefined) delete process.env.TZ;
      else process.env.TZ = oldTimezone;
    });
    const calls: URL[] = [];
    const panel = openPanel(async (path) => {
      calls.push(new URL(path, "https://app.example.invalid"));
      return evidence;
    });
    panel.mount();
    await settle();
    panel.change("#property-evidence-date", "2026-01-15");
    await settle();
    panel.change("#property-evidence-time", "00:00");
    await settle();
    assert.equal(required(calls.at(-1)).searchParams.get("as_of"), "2026-01-15T00:00:00.000Z");
  });
