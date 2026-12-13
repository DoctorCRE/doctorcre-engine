import assert from "node:assert/strict";
import { test } from "node:test";
import {
  currentVersions,
  documentKindFromName,
  documentLineage,
  localFileBytes,
  revisionCandidate,
} from "../../shared/document-intake.ts";

test("a chosen file's name suggests its document type", () => {
  assert.deepEqual(
    [
      "Sample LOI.pdf",
      "Letter of Intent - Example Suite.docx",
      "Counter to LOI v2.pdf",
      "First Amendment to Lease.pdf",
      "Example sublease.pdf",
      "Commission invoice 12.pdf",
      "Floor plan.pdf",
    ].map(documentKindFromName),
    ["loi", "loi", "counter", "amendment", "lease", "invoice", "other"],
  );
});

test("version marks, copy numbers and status words keep one lineage", () => {
  const lineage = documentLineage("Synthetic Lease.pdf");
  assert.equal(lineage, "synthetic lease");
  for (const name of [
    "Synthetic Lease v2.pdf",
    "Synthetic_Lease (1).pdf",
    "synthetic-lease FINAL.docx",
    "Synthetic Lease redline rev 3.pdf",
  ])
    assert.equal(documentLineage(name), lineage, name);
  assert.notEqual(documentLineage("Synthetic Lease exhibit B.pdf"), lineage);
  assert.notEqual(documentLineage("Synthetic Lease Suite 200.pdf"), documentLineage("Synthetic Lease Suite 300.pdf"));
});

test("a changed file replaces the one current version of its lineage", () => {
  const filed = [
    { id: "lease-1", name: "Synthetic Lease.pdf", kind: "lease", version: 1 },
    { id: "lease-2", name: "Synthetic Lease v2.pdf", kind: "lease", version: 2 },
    { id: "loi-1", name: "Synthetic Lease LOI.pdf", kind: "loi", version: 1 },
    { id: "photo-1", name: "image001.png", kind: "other", version: 1 },
  ];
  assert.equal(revisionCandidate({ name: "Synthetic Lease v3.pdf", kind: "lease" }, filed)?.id, "lease-2");
  assert.equal(revisionCandidate({ name: "Synthetic Lease v3.pdf", kind: "amendment" }, filed), undefined);
  assert.equal(revisionCandidate({ name: "Parking exhibit.pdf", kind: "lease" }, filed), undefined);
  assert.equal(revisionCandidate({ name: "image001.png", kind: "other" }, filed), undefined);
  const twoHeads = [...filed, { id: "lease-copy", name: "Synthetic Lease copy.pdf", kind: "lease", version: 2 }];
  assert.equal(revisionCandidate({ name: "Synthetic Lease v3.pdf", kind: "lease" }, twoHeads), undefined);
});

test("a replaced version is never the one a changed file replaces", () => {
  const filed = [
    { id: "lease-2", name: "Synthetic Executed Agreement.pdf", kind: "lease", version: 2, supersedes_id: "lease-1" },
    { id: "lease-1", name: "Synthetic Lease.pdf", kind: "lease", version: 1, supersedes_id: null },
  ];
  assert.deepEqual(
    currentVersions(filed).map(({ id }) => id),
    ["lease-2"],
  );
  assert.equal(revisionCandidate({ name: "Synthetic Lease v3.pdf", kind: "lease" }, filed), undefined);
  const separate = [...filed, { id: "lease-b", name: "Synthetic Lease copy.pdf", kind: "lease", version: 1 }];
  assert.equal(revisionCandidate({ name: "Synthetic Lease v3.pdf", kind: "lease" }, separate)?.id, "lease-b");
});

test("a cloud-only placeholder never yields bytes to read or file", async () => {
  const pdf = new TextEncoder().encode("%PDF-1.7\nSynthetic\n%%EOF");
  const chosen = (size: number, read: () => Promise<ArrayBuffer>) => ({ size, arrayBuffer: read });
  assert.equal((await localFileBytes(new Blob([pdf])))?.byteLength, pdf.byteLength);
  assert.equal(await localFileBytes(chosen(4096, async () => new ArrayBuffer(0))), undefined);
  assert.equal(await localFileBytes(chosen(4096, async () => pdf.buffer)), undefined);
  assert.equal(
    await localFileBytes(
      chosen(4096, async () => {
        throw new DOMException("The file is not downloaded.", "NotReadableError");
      }),
    ),
    undefined,
  );
  await assert.rejects(
    localFileBytes(
      chosen(4096, async () => {
        throw new TypeError("unexpected");
      }),
    ),
    TypeError,
  );
});
