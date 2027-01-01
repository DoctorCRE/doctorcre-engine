import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import worker from "../src/worker.ts";

const deal = "00000000-0000-4000-8000-000000000001";
const release = "00000000-0000-4000-8000-000000000002";
const property = "00000000-0000-4000-8000-000000000003";
const website = "00000000-0000-4000-8000-000000000004";

test("the portal shell renders one header, escaped text and only scoped website photos", async () => {
  const photo = `/preview/deals/${deal}/website/photos/${property}?release=${release}`;
  const data = {
    deal_id: deal,
    release_id: release,
    viewer: {
      name: "<script>Contact</script>",
      preview: true,
      app_origin: "https://app.example.test",
      deals: [{ id: deal, name: "Example <em>Deal</em>" }],
    },
    properties: [
      { property_id: property, name: null, address: "1 Example Ave", size_sf: 1200, rate: null, photo_href: photo },
      {
        property_id: property,
        name: "<img src='external.invalid'>",
        address: "2 Example Ave",
        size_sf: null,
        rate: "Example rate",
        photo_href: "https://external.example.test/photo.png",
      },
    ],
  };
  const origin = "https://client.example.test";
  const response = await worker.fetch(
    new Request(`${origin}/preview/deals/${deal}/website`, { headers: { Accept: "text/html" } }),
    {
      GIT_SHA: "",
      APP_ENV: "staging",
      ...{
        CLIENT_PORTAL_ORIGIN: origin,
        CLIENT_PORTAL: { fetch: async () => Response.json(data, { headers: { "X-Portal-CSRF": "fixture" } }) },
        ASSETS: {
          fetch: async (request: Request) => {
            assert.equal(new URL(request.url).pathname, "/portal/deal");
            return new Response(await readFile(new URL("../portal/deal.html", import.meta.url), "utf8"));
          },
        },
      },
    },
  );
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Security-Policy") ?? "", /script-src 'self';/);
  assert.match(response.headers.get("Cache-Control") ?? "", /no-store/);
  const { document } = new JSDOM(await response.text()).window;
  assert.equal(document.querySelector("h1")?.textContent, "Example <em>Deal</em>");
  assert.equal(document.querySelector(".portal-brand")?.getAttribute("href"), "/preview");
  assert.match(
    document.querySelector("aside")?.textContent ?? "",
    /Partner Preview · Viewing as <script>Contact<\/script>/,
  );
  assert.equal(document.querySelectorAll("script:not([src]), em").length, 0);
  assert.equal(document.querySelectorAll(".portal-preview-banner").length, 1);
  assert.equal(document.querySelector("header button")?.textContent, "Exit preview");
  assert.equal(document.querySelector("aside a")?.textContent, "Back to the App");
  assert.equal(document.querySelectorAll("header").length, 1);
  assert.deepEqual(
    [...document.images].map((image) => image.getAttribute("src")),
    [photo],
  );
  assert.equal(document.querySelector("dd")?.textContent, "1,200 sq ft");
});

test("share bookmarks redirect without old credentials and every other share path is unavailable", async () => {
  const share = "https://share.example.test";
  const portal = "https://portal.doctorcre.com";
  const lookedUp: string[] = [];
  const env = {
    GIT_SHA: "",
    APP_ENV: "staging",
    CLIENT_WEBSITE_ORIGIN: share,
    CLIENT_PORTAL_ORIGIN: portal,
    CLIENT_PORTAL: {
      async websiteRedirect(slug: string) {
        lookedUp.push(slug);
        if (slug === "example-migrated") return `/w/${website}`;
        return slug === "example-disabled" ? "unavailable" : null;
      },
    },
  };
  for (const method of ["GET", "HEAD"]) {
    const response = await worker.fetch(
      new Request(`${share}/example-migrated/?password=old&grant=old&next=https://external.example.test`, { method }),
      env,
    );
    assert.equal(response?.status, 303);
    assert.equal(response.headers.get("Location"), `${portal}/w/${website}`);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(await response.text(), "");
  }
  for (const path of [
    "/example-migrated/picture.png",
    "/example-%6digrated/picture.png",
    "/website-assets/example-migrated/2/picture.png",
    "/example-disabled",
  ]) {
    assert.equal((await worker.fetch(new Request(share + path), env))?.status, 404);
  }
  assert.equal((await worker.fetch(new Request(`${share}/example-migrated`, { method: "POST" }), env))?.status, 404);
  for (const path of [
    "/example-retired",
    "/example-retired/",
    "/example-retired/picture.png",
    "/website-assets/example-retired/1/photo.jpg",
    "/",
  ]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await worker.fetch(new Request(`${share}${path}?asset=1`, { method }), env);
      assert.equal(response?.status, 404, `${method} ${path}`);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
      assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
      assert.equal(await response.text(), method === "GET" ? "This website isn’t available." : "");
    }
  }
  assert.deepEqual(
    lookedUp,
    Array(5)
      .fill("example-migrated")
      .concat(["example-disabled", "example-migrated"], Array(8).fill("example-retired")),
  );
  env.CLIENT_PORTAL.websiteRedirect = async () => {
    throw new Error("Unavailable");
  };
  assert.equal((await worker.fetch(new Request(`${share}/example-retired`), env))?.status, 503);
});

test("the portal shell forwards exact-release photos in both scopes and refuses malformed locators", async () => {
  const origin = "https://client.example.test";
  const forwarded: string[] = [];
  const env = {
    GIT_SHA: "",
    APP_ENV: "staging",
    CLIENT_PORTAL_ORIGIN: origin,
    CLIENT_PORTAL: {
      async fetch(request: Request) {
        forwarded.push(`${request.method} ${new URL(request.url).pathname}`);
        return new Response("synthetic photo", { headers: { "Content-Type": "image/png" } });
      },
    },
  };
  for (const prefix of ["", "/preview"]) {
    const photo = `${prefix}/deals/${deal}/website/photos/${property}`;
    const photoUrl = `${origin}${photo}?release=${release}`;
    for (const method of ["GET", "HEAD"]) {
      const response = await worker.fetch(new Request(photoUrl, { method }), env);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("Content-Type"), "image/png");
      assert.equal(await response.text(), method === "GET" ? "synthetic photo" : "");
    }
    for (const params of ["", "?release=wrong"]) {
      const refused = await worker.fetch(new Request(`${origin}${photo}${params}`), env);
      assert.equal(refused.status, 404);
    }
    assert.deepEqual(forwarded.splice(0), [`GET ${photo}`, `HEAD ${photo}`]);
  }
});

test("a released shortlist compares options and links feedback in the correct portal scope", async () => {
  const { websiteSection } = await import("../src/portal/website.ts");
  const { document } = new JSDOM(
    websiteSection({
      deal_id: deal,
      release_id: release,
      viewer: { name: "Example contact", preview: true, app_origin: null, deals: [] },
      properties: [
        {
          property_id: property,
          name: "Example option",
          address: "1 Example Avenue",
          size_sf: 1800,
          rate: "$30 per sq ft/yr · as of 2026-12-01",
          photo_href: null,
          rank: "example internal ranking",
          raw_comp: "example raw comp",
          broker_note: "example private note",
          reactions: ["example contact comment"],
        },
      ],
    }),
  ).window;
  assert.match(document.body.textContent ?? "", /Comparison highlights/);
  assert.match(document.body.textContent ?? "", /Client questions/);
  assert.equal(document.querySelector('a[href$="/messages"]')?.getAttribute("href"), `/preview/deals/${deal}/messages`);
  assert.doesNotMatch(
    document.body.textContent ?? "",
    /example internal ranking|example raw comp|example private note|example contact comment/i,
  );
});

test("an uploaded client site reaches the browser verbatim under its own headers", async () => {
  const origin = "https://client.example.test";
  const files: Record<string, [body: string, type: string]> = {
    "": ["<!doctype html><title>Example site</title><h1>Example site</h1>", "text/html; charset=utf-8"],
    "styles.css": ["h1 { color: teal }", "text/css; charset=utf-8"],
    "presentation.json": ['{"viewer":{"name":"Example"}}', "application/json; charset=utf-8"],
    "documents/plan.pdf": ["%PDF-example", "application/pdf"],
  };
  const env = {
    GIT_SHA: "",
    APP_ENV: "staging",
    CLIENT_PORTAL_ORIGIN: origin,
    CLIENT_PORTAL: {
      async fetch(request: Request) {
        const [body, type] = files[new URL(request.url).pathname.split("/website/")[1] ?? ""] ?? [];
        assert.ok(body && type);
        return new Response(body, { headers: { "Content-Type": type, "X-DoctorCRE-Website-Bundle": "1" } });
      },
    },
    ASSETS: { fetch: async () => assert.fail("An uploaded site was wrapped in a portal page") },
  };
  const unwrapped = await worker.fetch(
    new Request(`${origin}/deals/${deal}/website`, { headers: { Accept: "text/html" } }),
    {
      ...env,
      CLIENT_PORTAL: { fetch: async () => Response.json({}, { headers: { "X-DoctorCRE-Website-Bundle": "1" } }) },
    },
  );
  assert.deepEqual(await unwrapped.json(), {});
  for (const prefix of ["", "/preview"]) {
    for (const [path, [body, type]] of Object.entries(files)) {
      for (const method of ["GET", "HEAD"]) {
        const response = await worker.fetch(
          new Request(`${origin}${prefix}/deals/${deal}/website/${path}`, { method, headers: { Accept: "text/html" } }),
          env,
        );
        assert.equal(response.status, 200, path);
        assert.equal(await response.text(), method === "GET" ? body : "");
        assert.deepEqual(Object.fromEntries(response.headers), {
          "cache-control": "private, no-store",
          "content-security-policy": "frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
          "content-type": type,
          "referrer-policy": "strict-origin-when-cross-origin",
          "strict-transport-security": "max-age=31536000",
          "x-content-type-options": "nosniff",
          "x-frame-options": "DENY",
        });
      }
    }
  }
});

test("a website response without the uploaded-site marker keeps the strict portal headers", async () => {
  const origin = "https://client.example.test";
  const env = {
    GIT_SHA: "",
    APP_ENV: "staging",
    CLIENT_PORTAL_ORIGIN: origin,
    CLIENT_PORTAL: {
      fetch: async (request: Request) =>
        request.url.endsWith("/website")
          ? new Response(null, { status: 303, headers: { Location: `/deals/${deal}/website/` } })
          : Response.json({ error: "not_found" }, { status: 404 }),
    },
  };
  for (const [path, status] of [
    ["website", 303],
    ["website/missing.html", 404],
    ["documents", 404],
  ] as const) {
    const response = await worker.fetch(new Request(`${origin}/deals/${deal}/${path}`), env);
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Location"), status === 303 ? `/deals/${deal}/website/` : null);
    assert.match(response.headers.get("Content-Security-Policy") ?? "", /^default-src 'self';.*script-src 'self';/);
    assert.equal(response.headers.get("Referrer-Policy"), "strict-origin");
  }
});
