import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import fixture from "./fixtures/portal-documents/authorized.json" with { type: "json" };

type Material = (typeof fixture.portal.materials)[number] & { download_url?: string };
type Fixture = typeof fixture & { portal: { internal_note?: string; materials: Material[] } };

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

const bundle = await build({
  entryPoints: ["src/ui/portal/documents.tsx"],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
});
const module: { exports: unknown } = { exports: {} };
new Function("module", "exports", "require", required(bundle.outputFiles[0]).text)(module, module.exports, () => {
  throw Error("Unexpected dependency");
});
type DocumentsModule = {
  parseDocuments: typeof import("../src/ui/portal/documents.tsx").parseDocuments;
};
function isDocumentsModule(value: unknown): value is DocumentsModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "parseDocuments" in value &&
    typeof value.parseDocuments === "function"
  );
}
const documents: unknown = module.exports;
if (!isDocumentsModule(documents)) throw new Error("Missing expected exports from src/ui/portal/documents.tsx");
const { parseDocuments } = documents;
const copyFixture = (): Fixture => structuredClone(fixture);
test("authorized text projection discards internal fields and file authority", () => {
  const input = copyFixture();
  input.portal.internal_note = "Internal";
  required(input.portal.materials[0]).download_url = "https://example.test/private";
  assert.deepEqual(parseDocuments(input, "example-health"), { kind: "ready", materials: fixture.portal.materials });
});
test("empty, malformed, cross-portal, unsupported and private material responses refuse safely", () => {
  assert.deepEqual(parseDocuments({ ...fixture, portal: { ...fixture.portal, materials: [] } }, "example-health"), {
    kind: "empty",
  });
  for (const input of [
    null,
    {},
    { ...fixture, ok: false },
    { ...fixture, schema_version: "client-portal.v2" },
    { ...fixture, portal: { ...fixture.portal, slug: "second-portal" } },
    ...[
      null,
      [{ kind: "note", title: "Internal", content: "Secret" }],
      [{ kind: "document", title: "Missing text" }],
      Array<Material>(101).fill(required(fixture.portal.materials[0])),
      [{ ...required(fixture.portal.materials[0]), title: "a".repeat(201) }],
      [{ ...required(fixture.portal.materials[0]), content: "a".repeat(10001) }],
      [{ ...required(fixture.portal.materials[0]), content: " " }],
    ].map((materials) => ({ ...fixture, portal: { ...fixture.portal, materials } })),
  ]) {
    assert.deepEqual(parseDocuments(input, "example-health"), { kind: "refused" });
  }
});
test("maximum contract list is supported", () => {
  const material = { kind: "document", title: "a".repeat(200), content: "a".repeat(10000) };
  const result = parseDocuments(
    { ...fixture, portal: { ...fixture.portal, materials: Array<Material>(100).fill(material) } },
    "example-health",
  );
  if (result.kind !== "ready") throw new Error("Expected material list");
  assert.equal(result.materials.length, 100);
});

const limits: [keyof Pick<Material, "title" | "content">, number][] = [
  ["title", 200],
  ["content", 10000],
];
for (const [field, limit] of limits) {
  test(`space-padded ${field} at the producer limit preserves every authorized material`, () => {
    const input = copyFixture();
    required(input.portal.materials[0])[field] = ` ${"🩺".repeat(limit)} `;
    assert.deepEqual(parseDocuments(input, "example-health"), { kind: "ready", materials: input.portal.materials });
  });
}
test("non-space whitespace counts toward the producer limit and malformed lists refuse as a whole", () => {
  const input = copyFixture();
  required(input.portal.materials[0]).title = "\t";
  assert.deepEqual(parseDocuments(input, "example-health"), { kind: "ready", materials: input.portal.materials });
  for (const title of [" ".repeat(202), ` ${"a".repeat(201)} `, `\t${"a".repeat(200)}\t`]) {
    required(input.portal.materials[0]).title = title;
    assert.deepEqual(parseDocuments(input, "example-health"), { kind: "refused" });
  }
});
