import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { TestContext } from "node:test";
import test from "node:test";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.ts";
import { controlFloor } from "./control-floor.ts";
import { required } from "./test-values.ts";

type Pipeline = { state: { deals: Map<string, object> } };

const {
  waitForAsync,
}: {
  waitForAsync<T>(
    page: Page,
    predicate: (arg: T) => boolean | Promise<boolean>,
    arg?: T,
    budgetMs?: number,
  ): Promise<void>;
} = await import(new URL("./browser-harness.ts", import.meta.url).href);

const {
  default: worker,
}: {
  default: {
    fetch(
      request: Request,
      env: {
        CLIENT_WEBSITE_ORIGIN: string | undefined;
        ENGINE_ROUTING: Map<string, string>;
        PARTNER_APP: { fetch(): Promise<Response> };
      },
    ): Promise<Response>;
  };
} = await import(new URL("../src/worker.ts", import.meta.url).href);
const {
  openEngineClientWebsite,
  openPortalPreview,
  renderClientPortalLink,
}: {
  openEngineClientWebsite(deal: string, url?: string): Promise<string | null>;
  openPortalPreview(deal: string, party: string): Promise<string | null>;
  renderClientPortalLink(url: string | null, grantDeal?: string): string;
} = await import(new URL("../src/ui/js/client-portal-link.ts", import.meta.url).href);

const root = new URL("../", import.meta.url);
const PORTAL = "https://share.doctorcre.com/demo-practice";

test("the client portal link renders only for https and escapes the address", () => {
  assert.equal(renderClientPortalLink(null), "");
  assert.equal(renderClientPortalLink(""), "");
  assert.equal(renderClientPortalLink("javascript:alert(1)"), "");
  assert.equal(renderClientPortalLink("http://share.doctorcre.com/demo"), "");
  const html = renderClientPortalLink('https://share.doctorcre.com/a"b');
  assert.match(html, /href="https:\/\/share\.doctorcre\.com\/a&quot;b"/);
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  assert.match(
    renderClientPortalLink('https://share.doctorcre.com/a"b', "deal-1"),
    /data-open-client-website="deal-1" data-open-client-website-url="https:\/\/share\.doctorcre\.com\/a&quot;b"/,
  );
});

test("the deal opens a grant only at its configured share origin", async (t) => {
  const deal = "00000000-0000-4000-8000-000000000001";
  const staging = "https://share-staging.example.test";
  const production = "https://share.doctorcre.com";
  const grantPath = "/example-site/?grant=00000000-0000-4000-8000-000000000002";
  const opened: string[] = [];
  const tab = {
    opener: null,
    document: { body: { textContent: "" } },
    location: { replace: (url: string) => opened.push(url) },
    close: () => {},
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { open: () => tab },
  });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));

  let grantUrl = staging + grantPath;
  const bindings = {
    CLIENT_WEBSITE_ORIGIN: staging,
    ENGINE_ROUTING: new Map([["deals-from-engine", "on"]]),
    PARTNER_APP: {
      fetch: async () =>
        Response.json(
          { url: grantUrl },
          {
            headers: { "x-doctorcre-client-website-origin": production },
          },
        ),
    },
  };
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) =>
    worker.fetch(new Request("https://app.example.test" + path, init), bindings),
  );

  assert.equal(await openEngineClientWebsite(deal), null);
  for (const other of [production, staging + ".invalid", "http://share-staging.example.test"]) {
    grantUrl = other + grantPath;
    assert.match((await openEngineClientWebsite(deal)) ?? "", /Could not open/);
  }
  bindings.CLIENT_WEBSITE_ORIGIN = production;
  grantUrl = production + grantPath;
  assert.equal(await openEngineClientWebsite(deal), null);
  assert.deepEqual(opened, [staging + grantPath, production + grantPath]);
});

test("the app refuses to request a grant without a configured share origin", async (t) => {
  const endpoint = "https://app.example.test/api/engine/deals/00000000-0000-4000-8000-000000000001/client-website/open";
  const forward = t.mock.fn(async () =>
    Response.json({
      url: "https://share.doctorcre.com/example-site/?grant=00000000-0000-4000-8000-000000000002",
    }),
  );
  for (const origin of [undefined, "", "http://share.example.test"]) {
    const response = await worker.fetch(new Request(endpoint, { method: "POST" }), {
      CLIENT_WEBSITE_ORIGIN: origin,
      ENGINE_ROUTING: new Map([["deals-from-engine", "on"]]),
      PARTNER_APP: { fetch: forward },
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "client_website_origin_unconfigured" });
  }
  assert.equal(forward.mock.callCount(), 0);
});

async function open(
  t: TestContext,
  width = 1280,
  { portal = null, closed = false }: { portal?: string | null; closed?: boolean } = {},
) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 960 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const seed: { deals: { id: string; phase: string; next_step: string }[]; threads: Record<string, object[]> } =
    JSON.parse(await readFile(new URL("data/board-seed.json", root), "utf8"));
  Object.assign(required(seed.deals.find((d) => d.id === "d14")), {
    phase: "Negotiation",
    workspace_kind: "team",
    account_client_id: null,
    operating_state: "active",
    client_portal_url: portal,
  });
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://localhost") return route.abort();
    if (url.pathname === "/data/board-seed.json") return route.fulfill({ json: seed });
    if (url.pathname.startsWith("/api/") || url.pathname === "/app-release") return route.fulfill({ json: {} });
    const file = url.pathname === "/deals" ? "pipeline.html" : url.pathname.slice(1);
    try {
      return route.fulfill({
        body: await readFile(new URL(file, root)),
        contentType: /\.m?js$/.test(file)
          ? "text/javascript"
          : file.endsWith(".css")
            ? "text/css"
            : file.endsWith(".json")
              ? "application/json"
              : "text/html",
      });
    } catch {
      return route.fulfill({ status: 404, body: "" });
    }
  });
  if (closed)
    Object.assign(required(seed.deals.find((d) => d.id === "d14")), {
      phase: "Closed",
      closed_on: "2026-10-02",
      outcome: "won",
    });
  await page.goto("http://localhost/deals" + (closed ? "?deal=d14" : ""));
  await waitForAsync(page, async () => {
    const { state }: Pipeline = await import(String("/js/ui-pipeline.generated.js"));
    return state.deals.size > 0;
  });
  return { page, errors };
}

for (const width of [390, 1280])
  test(`a set link shows on the deal page and opens safely at ${width}px`, async (t) => {
    const { page, errors } = await open(t, width, { portal: PORTAL });
    const card = page.locator('.kanban-card[data-id="d14"]');
    assert.equal(await page.locator("#kanban .client-portal-link").count(), 0);
    await card.locator(".card-open").click();
    const link = page.locator("#recordPanel").getByRole("link", { name: /Client portal/ });
    assert.equal(await link.getAttribute("href"), PORTAL);
    assert.equal(await link.getAttribute("target"), "_blank");
    assert.match(required(await link.getAttribute("rel")), /noopener/);
    await link.focus();
    assert.equal(await page.evaluate(() => document.activeElement?.className), "client-portal-link");
    assert.ok(required(await link.boundingBox()).height >= controlFloor(width), "touch target");
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
      true,
    );
    assert.deepEqual(errors, []);
  });

test("a deal without a link shows none on its page", async (t) => {
  const { page } = await open(t);
  await page.locator('.kanban-card[data-id="d14"] .card-open').click();
  await page.locator("#detailUpdateForm").waitFor();
  assert.equal(await page.locator("#recordPanel .client-portal-link").count(), 0);
});

test("a closed deal shows its portal link without board controls", async (t) => {
  const { page } = await open(t, 1280, { portal: PORTAL, closed: true });
  const link = page.locator("#recordPanel .client-portal-link");
  await link.waitFor({ timeout: 3000 });
  assert.equal(await link.getAttribute("href"), PORTAL);
  assert.equal(await page.locator("#detailClientPortalForm").count(), 0);
});

for (const width of [390, 1280]) {
  for (const portal of [PORTAL, null, "http://share.example.com/demo"]) {
    test(`the opening snapshot shows the client website state at ${width}px for ${portal ? new URL(portal).protocol : "absent"}`, async (t) => {
      const { page, errors } = await open(t, width, { portal });
      await page.locator('.kanban-card[data-id="d14"] .card-open').click();
      const snapshot = page.getByRole("region", { name: "Deal snapshot", exact: true });
      await snapshot.waitFor();
      const link = snapshot.getByRole("link", { name: /Client portal/ });
      if (portal === PORTAL) {
        assert.equal(await link.getAttribute("href"), PORTAL);
        assert.equal(await link.getAttribute("target"), "_blank");
        assert.match(required(await link.getAttribute("rel")), /noopener noreferrer/);
        assert.equal(await page.locator("#recordPanel .client-portal-link").count(), 1);
      } else {
        assert.equal(await snapshot.getByRole("link").count(), 0);
        if (portal) await snapshot.getByText("Client portal link is invalid.", { exact: true }).waitFor();
        else assert.equal(await snapshot.getByText("No client website linked.", { exact: true }).count(), 0);
      }
      assert.equal(await page.locator("#detailClientPortalForm").count(), 0);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
        true,
      );
      assert.deepEqual(errors, []);
    });
  }
}

test("a closed deal without a website has no website placeholder or setup", async (t) => {
  const { page } = await open(t, 1280, { closed: true });
  const snapshot = page.getByRole("region", { name: "Deal snapshot", exact: true });
  await snapshot.waitFor();
  assert.equal(await snapshot.getByText("No client website linked.", { exact: true }).count(), 0);
  assert.equal(await page.locator("#detailClientPortalForm").count(), 0);
});

const previewDeal = "00000000-0000-4000-8000-000000000001";
const previewGrant = "g".repeat(43);
const previewPath = `/api/engine/deals/${previewDeal}/client-portal/preview`;
const legacyOpenPath = `/api/engine/deals/${previewDeal}/client-website/open`;
const websiteRequest = [previewPath, "POST", JSON.stringify({ section: "website" })];

function previewTab(t: TestContext, respond: (path: string) => Response) {
  type Field = { type: string; name: string; value: string };
  type Form = { method?: string; action?: string; fields: Field[] };
  const submitted: Form[] = [];
  const requests: unknown[][] = [];
  const counts = { opened: 0, closed: 0 };
  const tab = {
    opener: {},
    document: {
      body: {
        textContent: "",
        append: (form: Form) => {
          Object.assign(tab, { form });
        },
      },
      createElement(tag: string) {
        if (tag !== "form") return { tag };
        const fields: Field[] = [];
        return {
          tag,
          fields,
          append(...added: Field[]) {
            this.fields.push(...added);
          },
          submit() {
            submitted.push(this);
          },
        };
      },
    },
    close: () => {
      counts.closed++;
    },
  };
  const open = () => {
    counts.opened++;
    return tab;
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { open } });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    requests.push([path, init.method, init.body]);
    return respond(path);
  });
  const forms = () =>
    submitted.map(({ method, action, fields }) => ({
      method,
      action,
      fields: fields.map(({ type, name, value }) => [type, name, value]),
    }));
  return { tab, requests, counts, forms };
}

test("PV-2 the preview tab posts the grant in a top-level form, never in a URL", async (t) => {
  const party = "00000000-0000-4000-8000-000000000002";
  let exchange = "https://client.example.test/preview/exchange";
  const { tab, requests, counts, forms } = previewTab(t, () => Response.json({ grant: previewGrant, exchange }));

  assert.equal(await openPortalPreview(previewDeal, party), null);
  assert.equal(tab.opener, null);
  assert.deepEqual(requests, [[previewPath, "POST", JSON.stringify({ party })]]);
  assert.deepEqual(forms(), [{ method: "post", action: exchange, fields: [["hidden", "grant", previewGrant]] }]);

  for (const refused of [
    "http://client.example.test/preview/exchange",
    "https://client.example.test/preview/exchange?grant=x",
  ]) {
    exchange = refused;
    assert.match(required(await openPortalPreview(previewDeal, party)), /Could not open the preview/);
  }
  assert.equal(forms().length, 1);
  assert.equal(counts.closed, 2);
});

const migratedWebsite = "https://portal.example.test/w/00000000-0000-4000-8000-000000000003";
const exchange = "https://portal.example.test/preview/exchange";
const websiteForm = {
  method: "post",
  action: exchange,
  fields: [
    ["hidden", "grant", previewGrant],
    ["hidden", "section", "website"],
  ],
};

test("a migrated website opens through a one-use preview without asking for a share link", async (t) => {
  const { requests, counts, forms } = previewTab(t, () => Response.json({ grant: previewGrant, exchange }));
  assert.equal(await openEngineClientWebsite(previewDeal, migratedWebsite), null);
  assert.equal(await openEngineClientWebsite(previewDeal, `${migratedWebsite}/`), null);
  assert.deepEqual(requests, [websiteRequest, websiteRequest]);
  assert.deepEqual(forms(), [websiteForm, websiteForm]);
  assert.deepEqual(counts, { opened: 2, closed: 0 });
});

test("a website with no share link falls back to the portal in the same tab", async (t) => {
  let legacyStatus = 404;
  const { requests, counts, forms } = previewTab(t, (path) =>
    path === legacyOpenPath
      ? Response.json({ error: "not_found" }, { status: legacyStatus })
      : Response.json({ grant: previewGrant, exchange }),
  );
  const elsewhere = [
    undefined,
    migratedWebsite.replace("https:", "http:"),
    migratedWebsite.replace("/w/", "/x/w/"),
    `${migratedWebsite}/more`,
    "https://share.example.test/example-site",
    "not a url",
  ];
  for (const url of elsewhere) assert.equal(await openEngineClientWebsite(previewDeal, url), null);
  assert.deepEqual(
    requests,
    elsewhere.flatMap(() => [[legacyOpenPath, "POST", "{}"], websiteRequest]),
  );
  assert.deepEqual(
    forms(),
    elsewhere.map(() => websiteForm),
  );
  assert.deepEqual(counts, { opened: elsewhere.length, closed: 0 });

  legacyStatus = 503;
  requests.length = 0;
  assert.match(required(await openEngineClientWebsite(previewDeal)), /Could not open the client website/);
  assert.deepEqual(requests, [[legacyOpenPath, "POST", "{}"]]);
  assert.equal(counts.closed, 1);
});

test("a website that cannot open closes its tab and says what to do", async (t) => {
  let response = () => Response.json({ error: "no_portal_contact" }, { status: 409 });
  const { counts, forms } = previewTab(t, () => response());
  assert.equal(
    await openEngineClientWebsite(previewDeal, migratedWebsite),
    "Add a contact to the portal before opening the client website.",
  );
  const failure = "Could not open the client website. Refresh the deal and try again.";
  for (const refused of [
    () => Response.json({ error: "not_found" }, { status: 404 }),
    () => Response.json({ error: "target_changed" }, { status: 409 }),
    () => Response.json({ grant: previewGrant, exchange }, { status: 503 }),
    () => Response.json({ grant: "short", exchange }),
    () => new Response("not json"),
    () => {
      throw new TypeError("offline");
    },
  ]) {
    response = refused;
    assert.equal(await openEngineClientWebsite(previewDeal, migratedWebsite), failure);
  }
  assert.deepEqual(forms(), []);
  assert.deepEqual(counts, { opened: 7, closed: 7 });
});
