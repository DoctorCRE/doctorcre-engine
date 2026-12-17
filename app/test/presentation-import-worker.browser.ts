import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import type { workerListingReader } from "../src/ui/presentation/pdf-import.ts";
import { chromium } from "./browser-harness.mjs";
import { fixtureReports } from "./fixtures/presentation-import/reports.ts";

const origin = "http://listing.test";

async function bundle(entryPoints: string[], format: "esm" | "iife") {
  const built = await build({
    entryPoints,
    bundle: true,
    write: false,
    format,
    ...(format === "iife" && { globalName: "ListingImport" }),
    platform: "browser",
    logLevel: "silent",
  });
  const text = built.outputFiles?.[0]?.text;
  assert.ok(text);
  return text;
}

test("the bundled PDF worker reads a report, renders its floor plan and photo crops, and loads nothing else", async () => {
  const [worker, client] = await Promise.all([
    bundle(["src/ui/presentation/pdf-worker.ts"], "esm"),
    bundle(["src/ui/presentation/pdf-import.ts"], "iife"),
  ]);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));
    await page.route(`${origin}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/pdf-worker.js") return route.fulfill({ contentType: "text/javascript", body: worker });
      if (pathname === "/client.js") return route.fulfill({ contentType: "text/javascript", body: client });
      if (pathname === "/")
        return route.fulfill({ contentType: "text/html", body: '<script src="/client.js"></script>' });
      return route.abort();
    });
    await page.goto(`${origin}/`);
    const result = await page.evaluate(
      async ({ loopnet, encrypted }) => {
        const { workerListingReader: reader } =
          // The page script defines this global from the bundled client.
          (globalThis as unknown as { ListingImport: { workerListingReader: typeof workerListingReader } })
            .ListingImport;
        async function pixel(image: { bytes: Uint8Array; contentType: string }, x: number, y: number) {
          const bitmap = await createImageBitmap(new Blob([image.bytes.slice()], { type: image.contentType }));
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          const context = canvas.getContext("2d");
          context?.drawImage(bitmap, 0, 0);
          return [...(context?.getImageData(x, y, 1, 1).data ?? [])].slice(0, 3);
        }
        const listing = reader("/pdf-worker.js");
        const read = await listing.read(new Uint8Array(loopnet));
        const pages = "pages" in read ? read.pages : [];
        const plan = pages[1]?.drawing;
        const photo = pages[0]?.images[0];
        if (!plan || !photo) return { pages: pages.length };
        const planImage = await listing.render(2, plan);
        const photoImage = await listing.render(1, photo);
        const wholePage = await listing.render(3, null);
        const locked = reader("/pdf-worker.js");
        const lockedRead = await locked.read(new Uint8Array(encrypted));
        listing.close();
        locked.close();
        return {
          pages: pages.length,
          text: pages[0]?.spans.map(({ text }) => text).join(" "),
          plan,
          planImage: [planImage.contentType, planImage.pixelWidth, planImage.pixelHeight],
          planWall: await pixel(planImage, 240, 60),
          photoImage: [photoImage.pixelWidth, photoImage.pixelHeight],
          photoCenter: await pixel(photoImage, photoImage.pixelWidth / 2, photoImage.pixelHeight / 2),
          wholePage: [wholePage.pixelWidth, wholePage.pixelHeight],
          locked: "failure" in lockedRead ? lockedRead.failure : undefined,
        };
      },
      { loopnet: [...fixtureReports.loopnet], encrypted: [...fixtureReports.encrypted] },
    );
    assert.equal(result.pages, 3);
    assert.match(result.text ?? "", /2200 Fictional Blvd, Austin, TX 78745/);
    assert.deepEqual(result.plan && Object.values(result.plan).map(Math.round), [80, 120, 300, 200]);
    assert.deepEqual(result.planImage, ["image/png", 600, 400]);
    assert.ok(
      result.planWall?.every((channel) => channel < 128),
      `inner wall drawn: ${result.planWall}`,
    );
    assert.deepEqual(result.photoImage, [840, 520]);
    const colour = [120, 150, 180];
    assert.ok(
      result.photoCenter?.every((channel, index) => Math.abs(channel - (colour[index] ?? 0)) <= 3),
      `photo colour ${result.photoCenter}`,
    );
    assert.deepEqual(result.wholePage, [1224, 1584]);
    assert.equal(result.locked, "encrypted");
    assert.deepEqual(new Set(requests), new Set([`${origin}/`, `${origin}/client.js`, `${origin}/pdf-worker.js`]));
  } finally {
    await browser.close();
  }
});
