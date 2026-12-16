import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { JSDOM } from "jsdom";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { uiBundle } from "../scripts/ui-bundle.mjs";
import type { CarrMarketStudyV1 as MarketStudy } from "../src/ui/portal/package.ts";
import { required } from "./test-values.ts";

type Panel = { dispose(): void };
type PortalBundle = {
  mountMarketStudy(
    root: HTMLElement,
    options: {
      package: MarketStudy;
      modules?: { route: string; label: string; available: (study: MarketStudy) => boolean; render: () => string }[];
    },
  ): Panel;
  mountPortal(root: HTMLElement, options: { load: (options: { signal: AbortSignal }) => Promise<MarketStudy> }): Panel;
};
const bundle = await uiBundle(
  (path) => readFile(new URL("../" + path, import.meta.url), "utf8"),
  "src/ui/portal/shell-home-sources.tsx",
);
const { mountMarketStudy }: PortalBundle = await import("data:text/javascript;base64," + bundle.toString("base64"));
const fixture: MarketStudy = JSON.parse(
  await readFile(new URL("./fixtures/portal/example-health.market-study.json", import.meta.url), "utf8"),
);
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function changeHash(dom: JSDOM, root: HTMLElement, hash: string, heading: string) {
  const changed = new Promise<void>((resolve) => {
    const observer = new dom.window.MutationObserver(() => {
      if (root.querySelector("h1")?.textContent !== heading) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(root, { subtree: true, childList: true, characterData: true });
  });
  dom.window.location.hash = hash;
  await changed;
}
async function open(data = fixture, hash = "") {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://example.test/example-health/" + hash });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  const root = required(document.querySelector<HTMLElement>("#root"));
  const panel = mountMarketStudy(root, { package: structuredClone(data) });
  return { root, panel, dom };
}
test("Home describes the market and Sources renders typed source runs", { timeout: 5000 }, async () => {
  const { root, panel, dom } = await open();
  assert.equal(required(root.querySelector("h1")).textContent, fixture.market.home_title);
  assert.match(root.textContent, /Sample County's Next Chapter/);
  assert.match(root.textContent, /Major development activity/);
  assert.equal(root.querySelectorAll<HTMLElement>("[data-snapshot] article").length, 2);
  assert.doesNotMatch(root.textContent, /Asking|Candidate sites|\$1,000,000/);
  await changeHash(dom, root, "#sources", "Sources");
  assert.equal(required(root.querySelector("h1")).textContent, "Sources");
  assert.match(root.textContent, /Every figure in this synthetic study is invented/);
  assert.equal(required(root.querySelector('nav [aria-current="page"]')).textContent, "Sources");
  assert.equal(document.activeElement, root.querySelector("h1"));
  panel.dispose();
  assert.equal(root.textContent, "");
  dom.window.close();
});
test("unknown fragments have a focused recovery page and expiry clears publication permanently", async () => {
  const { root, panel, dom } = await open(fixture, "#unrecognized");
  assert.equal(required(root.querySelector("h1")).textContent, "Page unavailable");
  assert.equal(document.activeElement, root.querySelector("h1"));
  dom.window.dispatchEvent(new dom.window.Event("doctorcre-session-invalidated"));
  assert.match(root.textContent, /session expired/);
  const changed = new Promise((resolve) => dom.window.addEventListener("hashchange", resolve, { once: true }));
  dom.window.location.hash = "#home";
  await changed;
  assert.doesNotMatch(root.textContent, /Sample County/);
  panel.dispose();
  dom.window.close();
});
test("optional fields disappear and unsafe rich links cannot execute or leak credentials", {
  timeout: 5000,
}, async () => {
  const data = structuredClone(fixture);
  delete data.context_anchors;
  delete data.client.current_practice;
  delete data.client.logo;
  data.developments = [];
  data.sources.sections[0].body = [
    { text: "<img src=x onerror=alert(1)>" },
    ...["javascript:alert(1)", "data:text/html,test", "https://user:pass@example.com/", "//example.com/"].map(
      (url) => ({ link: { label: "Unsafe", url } }),
    ),
    { link: { label: "Safe", url: "https://example.com/source" } },
  ];
  const { root, panel, dom } = await open(data);
  assert.doesNotMatch(root.textContent, /Current practice|Regional context|Major development activity/);
  assert.match(root.textContent, /EXAMPLE/);
  await changeHash(dom, root, "#sources", "Sources");
  assert.equal(root.querySelector("img, script"), null);
  assert.equal(root.querySelectorAll<HTMLElement>('a[href^="javascript:"], a[href^="data:"]').length, 0);
  assert.match(root.textContent, /<img src=x/);
  const link = [...root.querySelectorAll("a")].find((a) => a.textContent === "Safe");
  assert.equal(required(link).rel, "noopener noreferrer");
  panel.dispose();
  dom.window.close();
});
test("later modules render only when their package group exists and no inactive module executes", async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://example.test/example-health/#ownership" });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  const data = structuredClone(fixture);
  delete data.ownership;
  const root = required(document.querySelector<HTMLElement>("#root"));
  let renders = 0;
  const panel = mountMarketStudy(root, {
    package: data,
    modules: [
      {
        route: "ownership",
        label: "30/70",
        available: (p) => !!p.ownership,
        render: () => {
          renders++;
          return "Ownership";
        },
      },
    ],
  });
  await tick();
  assert.equal(renders, 0);
  assert.doesNotMatch(required(root.querySelector("nav")).textContent, /30\/70/);
  panel.dispose();
  dom.window.close();
});
test("host expiry and retirement reject a late validated package without remounting", async () => {
  const { mountPortal }: PortalBundle = await import("data:text/javascript;base64," + bundle.toString("base64"));
  for (const action of ["doctorcre-session-invalidated", "pagehide", "dispose"]) {
    const dom = new JSDOM('<div id="root"></div>', { url: "https://example.test/example-health/" });
    Object.assign(globalThis, { window: dom.window, document: dom.window.document });
    const root = required(document.querySelector<HTMLElement>("#root"));
    let complete: ((data: MarketStudy) => void) | undefined, signal: AbortSignal | undefined;
    const host = mountPortal(root, {
      load: (options) => {
        signal = options.signal;
        return new Promise((resolve) => {
          complete = resolve;
        });
      },
    });
    assert.match(root.textContent, /Opening/);
    if (action === "dispose") host.dispose();
    else dom.window.dispatchEvent(new dom.window.Event(action));
    assert.equal(required(signal).aborted, true);
    required(complete)(fixture);
    await tick();
    assert.doesNotMatch(root.textContent, /Sample County/);
    host.dispose();
    dom.window.close();
  }
});
test("the pinned synthetic package satisfies the authoritative full schema", async () => {
  const { Ajv2020: Ajv } = await import("ajv/dist/2020.js");
  const schema = JSON.parse(
    await readFile(new URL("./fixtures/portal/market-study.v1.schema.json", import.meta.url), "utf8"),
  );
  const validate = new Ajv({ strict: false }).compile(schema);
  assert.equal(validate(fixture), true, JSON.stringify(validate.errors));
  assert.equal(validate({ ...fixture, internal_notes: "not publishable" }), false);
  const malicious = structuredClone(fixture);
  malicious.sources.sections[0].body = [{ link: { label: "Bad", url: "javascript:alert(1)" } }];
  assert.equal(validate(malicious), false);
});
test("host resolves once, disposes visible data and refuses failed loads before expiry", async () => {
  const { mountPortal }: PortalBundle = await import("data:text/javascript;base64," + bundle.toString("base64"));
  for (const fail of [false, true]) {
    const dom = new JSDOM('<div id="root"></div>', { url: "https://example.test/example-health/" });
    Object.assign(globalThis, { window: dom.window, document: dom.window.document });
    const root = required(document.querySelector<HTMLElement>("#root"));
    let calls = 0;
    const panel = mountPortal(root, {
      load: async () => {
        calls++;
        if (fail) throw Error("refused");
        return fixture;
      },
    });
    await tick();
    assert.equal(calls, 1);
    if (fail) {
      assert.match(root.textContent, /unavailable/);
      dom.window.dispatchEvent(new dom.window.Event("doctorcre-session-invalidated"));
      assert.match(root.textContent, /session expired/);
    } else assert.match(root.textContent, /Next Chapter/);
    panel.dispose();
    assert.equal(root.textContent, "");
    panel.dispose();
    dom.window.close();
  }
});

test("Home retains current demographic labels while excluding property metrics", async () => {
  const data = structuredClone(fixture);
  data.market.snapshot[0].label = "Current population";
  const { root, panel, dom } = await open(data);
  assert.match(root.textContent, /Current population/);
  assert.doesNotMatch(root.textContent, /Candidate sites/);
  panel.dispose();
  dom.window.close();
});

test("Sources exposes age, radius PDF and competitor citations with optional groups independent", async () => {
  for (const group of ["all", "no-radius", "no-competition", "neither"]) {
    const data = structuredClone(fixture);
    if (["no-radius", "neither"].includes(group)) delete data.demographics.micro_zones;
    if (["no-competition", "neither"].includes(group)) delete data.demographics.competition;
    const { root, panel, dom } = await open(data, "#sources");
    try {
      const hrefs = [...root.querySelectorAll<HTMLElement>("main a")].map((a) => a.getAttribute("href"));
      for (const area of data.demographics.age.geographies) assert.ok(hrefs.includes(area.source_url), area.source_url);
      for (const zone of data.demographics.micro_zones?.zones ?? []) {
        const link = root.querySelector(`a[href="files/${zone.study_pdf.sha256}"]`);
        assert.ok(link, zone.name);
        assert.match(link.textContent, new RegExp(zone.name));
      }
      for (const office of data.demographics.competition?.offices ?? [])
        assert.ok(hrefs.includes(office.source_url), office.name);
      assert.equal(root.textContent.includes("Radius reports"), !!data.demographics.micro_zones);
      assert.equal(root.textContent.includes("Competitor directory sources"), !!data.demographics.competition);
    } finally {
      panel.dispose();
      dom.window.close();
    }
  }
});

test("Home keeps its context map without development projects", async () => {
  const data = structuredClone(fixture);
  data.developments = [];
  const { root, panel, dom } = await open(data);
  try {
    assert.equal(root.querySelectorAll<HTMLElement>(".portal-map").length, 1);
    assert.match(root.textContent, /Regional context|Current practice/);
    assert.doesNotMatch(root.textContent, /Major development activity/);
  } finally {
    panel.dispose();
    dom.window.close();
  }
});

test("public module consumers can register planned and publication-specific routes", async (t) => {
  await mkdir("out", { recursive: true });
  const dir = temporaryDirectory(resolve("out/portal-consumer-"), t);
  const file = resolve(dir, "consumer.tsx");
  await writeFile(
    file,
    `import type { PortalModule } from '../../src/ui/portal/shell-home-sources';
const modules = [
  { route: 'documents', label: 'Documents', available: () => true, render: () => null },
  { route: 'roadmap', label: 'Roadmap', available: () => true, render: () => null },
  { route: 'local-context', label: 'Local context', available: () => true, render: () => null },
] satisfies PortalModule[];
void modules;
`,
  );
  const result = spawnSync(
    resolve("node_modules/.bin/tsc"),
    [
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--jsx",
      "react-jsx",
      "--target",
      "ES2022",
      "--moduleResolution",
      "bundler",
      "--module",
      "ESNext",
      file,
    ],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
