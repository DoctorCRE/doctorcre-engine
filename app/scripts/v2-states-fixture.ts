import { readFile } from "node:fs/promises";
import { mountStatesGallery } from "../src/ui/primitives/states-gallery.ts";

export async function v2StatesFixtureRoutes() {
  const html = await readFile(new URL("../test/fixtures/v2-states.html", import.meta.url));
  const script = `import * as primitives from "/js/ui-primitives.generated.js"; (${mountStatesGallery.toString()})(primitives);`;
  return new Map([
    ["/states", { contentType: "text/html; charset=utf-8", body: html }],
    ["/states-gallery.js", { contentType: "text/javascript; charset=utf-8", body: Buffer.from(script) }],
  ]);
}
