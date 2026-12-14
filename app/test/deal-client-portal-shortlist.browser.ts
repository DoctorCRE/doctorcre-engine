import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { expect } from "@playwright/test";
import { renderShortlistReview } from "../../shared/client-shortlist.ts";
import { websiteSection } from "../src/portal/website.ts";
import { chromium } from "./browser-harness.mjs";
import { answeredTurn, conversation, detailPath, docChatFixture, id } from "./doc-chat-fixture.ts";

const deal = "00000000-0000-4000-8000-000000000001";
const release = "00000000-0000-4000-8000-000000000002";

for (const width of [320, 390, 1440]) {
  test(`shortlist comparison and feedback fit a coarse pointer at ${width}px`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ hasTouch: true, viewport: { width, height: 900 } });
    const properties = [3, 4].map((n) => ({
      property_id: `00000000-0000-4000-8000-00000000000${n}`,
      name: `Example option ${n} ${"LongPropertyName".repeat(6)}`,
      address: `${n} Example Avenue`,
      size_sf: 1500 * n,
      rate: "$30 per sq ft/yr · as of 2026-12-01",
      photo_href: null,
    }));
    const preview = renderShortlistReview(
      {
        properties: properties.map((property) => ({ ...property, photo_digest: null })),
        previous: properties.slice(0, 1).map((property) => ({
          ...property,
          rate: "Earlier dated rate",
          photo_digest: "example-photo",
        })),
        previousRelease: release,
      },
      `https://client.example.test/deals/${deal}/messages`,
    );
    await page.setContent(preview);
    await expect(page.getByRole("heading", { name: "Changes since last release" })).toBeVisible();
    await expect(page.getByText(/Updated.*Photo changed/)).toBeVisible();
    await expect(page.getByText(/Preview feedback link/)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Client questions" })).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await expect(page.locator("[style]")).toHaveCount(0);

    const html = websiteSection({
      deal_id: deal,
      release_id: release,
      viewer: {
        name: "Example contact",
        preview: false,
        app_origin: null,
        deals: [{ id: deal, name: "Example Deal" }],
      },
      properties,
    });
    await page.setContent(
      `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main class="portal-content">${html}</main>`,
    );
    await page.addStyleTag({ path: "css/portal.css" });
    await page.getByRole("heading", { name: "Comparison highlights" }).waitFor({ timeout: 3000 });
    await expect(page.getByRole("heading", { name: "Client questions" })).toBeVisible();
    const feedback = page.getByRole("link", { name: "Share feedback" });
    assert.match((await feedback.getAttribute("href")) ?? "", /\/messages$/);
    const box = await feedback.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44);
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await expect(page.locator("[style]")).toHaveCount(0);
  });
}

test("Doc binds photo approval to the opened shortlist and clears it when a revised shortlist appears", async (t) => {
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  const revisions = [1, 2].map((position) => {
    const turn = `00000000-0000-4000-8000-00000000010${position}`;
    const html = `<!doctype html><h1>Example shortlist ${position}</h1><h2>Photos to approve</h2>`;
    const artifact = {
      kind: "website_publish",
      deal_id: deal,
      sha256: hash(`Example structured draft ${position}`),
      preview_href: `/api/engine/doc/turns/${turn}/skill-artifact/${hash(`Example structured draft ${position}`)}`,
      slug: "example-shortlist",
      shortlist: true,
    };
    return {
      html,
      digest: hash(`Example reviewed comparison ${position}`),
      artifact,
      confirmation: `/api/engine/doc/turns/${turn}/confirmation`,
      turn: {
        ...answeredTurn,
        id: turn,
        position,
        idempotency_key: turn,
        answer: { ...answeredTurn.answer, proposal: artifact },
      },
    };
  });
  const submissions: { idempotency_key: string; edits: unknown }[] = [];
  let secondReady = false;
  let invalidPreview = true;
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/engine/doc/conversations") {
        return Response.json({ conversations: [conversation], next_before: null });
      }
      if (path === detailPath) {
        return Response.json({ conversation, turns: revisions.slice(0, secondReady ? 2 : 1).map(({ turn }) => turn) });
      }
      for (const revision of revisions) {
        if (path === revision.artifact.preview_href) {
          const artifactDigest = invalidPreview ? hash("Different artifact") : revision.artifact.sha256;
          invalidPreview = false;
          return new Response(revision.html, {
            headers: {
              "Content-Type": "text/html",
              "X-Website-Artifact-Sha256": artifactDigest,
              "X-Website-Preview-Sha256": hash(revision.html),
              "X-Shortlist-Review": revision.digest,
              "X-Shortlist-Photos": "required",
            },
          });
        }
        if (path === revision.confirmation) {
          submissions.push(await request.json());
          return Response.json({
            result: {
              kind: "website_publish",
              deal_id: deal,
              client_portal_url: `https://client.example.test/w/${release}`,
            },
          });
        }
      }
      return Response.json({}, { status: 404 });
    },
    undefined,
    { hasTouch: true, viewport: { width: 1440, height: 900 } },
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const open = page.getByRole("button", { name: "Open website preview" });
  const publish = page.getByRole("button", { name: "Publish", exact: true });
  const approve = page.getByRole("button", { name: "Approve these photos" });
  await expect(publish).toBeDisabled();
  await open.click();
  await expect(page.getByRole("alert").filter({ hasText: "Could not open the website preview" })).toBeVisible();
  await expect(publish).toBeDisabled();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(approve).toBeEnabled();
  const box = await approve.boundingBox();
  assert.ok(box && box.width >= 44 && box.height >= 44);
  await expect(publish).toBeDisabled();
  await approve.click();
  await expect(publish).toBeEnabled();
  assert.equal(submissions.length, 0);

  secondReady = true;
  await page.reload();
  await expect(page.getByText("A newer website draft is ready to review.")).toBeVisible();
  await expect(publish).toBeDisabled();
  await open.click();
  await expect(
    page.frameLocator('iframe[title="Private website preview"]').getByRole("heading", { name: "Example shortlist 2" }),
  ).toBeVisible();
  await expect(publish).toBeDisabled();
  await approve.click();
  await publish.click();
  await expect(page.getByRole("link", { name: "Open published website" })).toBeVisible();
  const latest = revisions[1];
  assert.ok(latest);
  const [submission] = submissions;
  assert.ok(submission);
  assert.match(submission.idempotency_key, /^[a-f0-9-]{36}$/);
  assert.deepEqual(submissions, [
    {
      idempotency_key: submission.idempotency_key,
      edits: {
        kind: latest.artifact.kind,
        deal_id: deal,
        sha256: latest.artifact.sha256,
        slug: latest.artifact.slug,
        shortlist_review: { digest: latest.digest, approve_photos: true },
      },
    },
  ]);
});
