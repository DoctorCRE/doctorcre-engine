import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { gzipSync, zipSync } from "fflate";

import tar from "tar-stream";
import { temporaryDirectory } from "../scripts/temp-directory.ts";

type Corpus = { schema: string; salt: string; maxTokens: number; hashes: string[] };
type PrivacyChecks = {
  normalizeTokens(text: string): string[];
  scanText(text: string, path: string, corpus: Corpus): { path: string; line: number }[];
  validateCorpus(corpus: unknown): unknown;
  changedFiles(root: string, base?: string): string[];
};
function isPrivacyChecks(value: unknown): value is PrivacyChecks {
  return (
    typeof value === "object" &&
    value !== null &&
    "normalizeTokens" in value &&
    typeof value.normalizeTokens === "function" &&
    "scanText" in value &&
    typeof value.scanText === "function" &&
    "validateCorpus" in value &&
    typeof value.validateCorpus === "function" &&
    "changedFiles" in value &&
    typeof value.changedFiles === "function"
  );
}
const checks: unknown = await import(new URL("../scripts/privacy/client-data-check.ts", import.meta.url).href);
if (!isPrivacyChecks(checks)) throw new Error("Missing privacy check exports");
const { normalizeTokens, scanText, validateCorpus, changedFiles } = checks;

const salt = "1234567890abcdef1234567890abcdef";
const digest = (text: string) =>
  createHash("sha256")
    .update(`${salt}\0${normalizeTokens(text).join("")}`)
    .digest("hex");
const corpus = {
  schema: "doctorcre-private-name-hashes.v1",
  salt,
  maxTokens: 4,
  hashes: [digest("Planted Fictional Dental"), digest("Imaginary Practitioner"), digest("C-987654")],
};

type FixtureFiles = Record<string, string | Buffer>;
function cliFixture(
  t: TestContext,
  files: FixtureFiles,
  input: unknown = corpus,
  options: { defaultCorpus?: boolean; env?: NodeJS.ProcessEnv } = {},
) {
  const root = temporaryDirectory("privacy-cli-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), bytes);
  }
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "--", ...Object.keys(files)], { cwd: root });
  const corpusPath = join(root, "corpus.json");
  writeFileSync(corpusPath, JSON.stringify(input));
  return spawnSync(
    process.execPath,
    [
      new URL("../scripts/privacy/client-data-check.ts", import.meta.url).pathname,
      "--root",
      root,
      ...(options.defaultCorpus ? [] : ["--corpus", corpusPath]),
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: root,
        DOCTORCRE_PRIVACY_CORPUS_JSON: "",
        DOCTORCRE_PRIVACY_CORPUS_FILE: "",
        ...options.env,
      },
    },
  );
}

async function evidenceArchive(files: FixtureFiles) {
  const pack = tar.pack();
  for (const [name, bytes] of Object.entries(files)) pack.entry({ name }, bytes);
  pack.finalize();
  const chunks: Buffer[] = [];
  for await (const chunk of pack) {
    if (!Buffer.isBuffer(chunk)) throw new Error("Expected tar bytes");
    chunks.push(chunk);
  }
  return Buffer.from(gzipSync(Buffer.concat(chunks)));
}

test("CLI scans compressed verification evidence and nested trace text", async (t) => {
  const png = readFileSync(new URL("../public-shell/icons/dealroom-192.png", import.meta.url));
  const safe = await evidenceArchive({
    "evidence/screen.png": png,
    "evidence/result.json": '{"status":"passed"}',
    "evidence/trace.zip": Buffer.from(zipSync({ "trace.trace": Buffer.from("synthetic trace") })),
  });
  assert.equal(cliFixture(t, { "proof.tar.gz": safe }).status, 0);
  const leak = await evidenceArchive({
    "evidence/trace.zip": Buffer.from(
      zipSync({
        "trace.trace": Buffer.from("clean\nPlanted Fictional Dental"),
      }),
    ),
  });
  const result = cliFixture(t, { "proof.tar.gz": leak });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "proof.tar.gz!evidence/trace.zip!trace.trace:2\n");
  assert.equal(result.stderr, "");
});

test("CLI accepts valid WOFF2 font binaries and rejects spoofed .woff2 files", (t) => {
  const font = readFileSync(new URL("../css/fonts/InterVariable.woff2", import.meta.url));
  assert.equal(cliFixture(t, { "css/fonts/InterVariable.woff2": font }).status, 0);
  assert.equal(cliFixture(t, { "css/fonts/fake.woff2": Buffer.from("not a font\0") }).status, 2);
});

test("CLI run from the App folder scans repository files outside it", (t) => {
  const root = temporaryDirectory("privacy-repo-", t);
  mkdirSync(join(root, "app"));
  mkdirSync(join(root, "engine"));
  writeFileSync(join(root, "app", "clean.ts"), "clean");
  writeFileSync(join(root, "engine", "notes.md"), "clean\nPlanted Fictional Dental");
  writeFileSync(join(root, "corpus.json"), JSON.stringify(corpus));
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "--", "app", "engine"], { cwd: root });
  const script = new URL("../scripts/privacy/client-data-check.ts", import.meta.url).pathname;
  const result = spawnSync(process.execPath, [script, "--root", "..", "--corpus", "../corpus.json"], {
    cwd: join(root, "app"),
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "engine/notes.md:2\n");
});

test("CLI scans workbook members and rejects files that are not workbooks", (t) => {
  const workbook = (text: string) =>
    Buffer.from(zipSync({ "[Content_Types].xml": Buffer.from("<Types/>"), "xl/sharedStrings.xml": Buffer.from(text) }));
  assert.equal(cliFixture(t, { "engine/fixtures/clean.xlsx": workbook("<sst><si><t>clean</t></si></sst>") }).status, 0);
  const leak = cliFixture(t, {
    "engine/fixtures/leak.xlsx": workbook("<sst>\n<si><t>Planted Fictional Dental</t></si></sst>"),
  });
  assert.equal(leak.status, 1);
  assert.equal(leak.stdout, "engine/fixtures/leak.xlsx!xl/sharedStrings.xml:2\n");
  assert.equal(cliFixture(t, { "engine/fixtures/fake.xlsx": Buffer.from("clean") }).status, 2);
});

const pdf = (body: string, marker = Buffer.from([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x00, 0x0a])) =>
  Buffer.concat([Buffer.from("%PDF-1.4\n"), marker, Buffer.from(body)]);
const pdfPage = (stream: string) =>
  `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n5 0 obj\n<< /Length 44 >>\nstream\n${stream}\nendstream\nendobj\n%%EOF\n`;

test("CLI scans the text of plain PDFs", (t) => {
  assert.equal(cliFixture(t, { "engine/fixtures/clean.pdf": pdf(pdfPage("BT (A sample suite.) Tj ET")) }).status, 0);
  const leak = cliFixture(t, {
    "engine/fixtures/leak.pdf": pdf(pdfPage("BT (Planted Fictional Dental) Tj ET")),
  });
  assert.equal(leak.status, 1);
  assert.equal(leak.stdout, "engine/fixtures/leak.pdf:9\n");
  const comment = cliFixture(t, {
    "engine/fixtures/comment.pdf": pdf(`${pdfPage("BT ET")}% Planted Fictional Dental\n`),
  });
  assert.equal(comment.status, 1);
});

for (const [label, bytes] of [
  ["text without a PDF header", Buffer.from("Planted Fictional Dental")],
  ["a compressed stream", pdf(pdfPage("BT ET").replace("/Length 44", "/Length 44 /Filter /FlateDecode"))],
  ["a hex string", pdf(pdfPage("BT <506C616E746564> Tj ET"))],
  ["an octal escape", pdf(pdfPage("BT (\\120lanted Fictional Dental) Tj ET"))],
  ["binary bytes in the body", pdf(`${pdfPage("BT ET")}%â\n`)],
  ["text in the binary marker line", pdf(pdfPage("BT ET"), Buffer.from("%\u00e2Planted\n", "latin1"))],
  ["NUL in the body", pdf(`${pdfPage("BT ET")}\0`)],
] as const)
  test(`CLI rejects a PDF with ${label}`, (t) => {
    const result = cliFixture(t, { "engine/fixtures/input.pdf": bytes });
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "scripts/privacy/client-data-check.ts:1\n");
  });

test("CLI redacts identifying archive member paths", async (t) => {
  const archive = await evidenceArchive({ "Planted/Fictional/Dental.txt": "clean" });
  const result = cliFixture(t, { "proof.tar.gz": archive });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^\[redacted-path:\d+\]:1\n$/);
  assert.doesNotMatch(result.stdout + result.stderr, /Planted|Fictional|Dental/);
});

test("CLI rejects unsupported and malformed content inside archives", async (t) => {
  for (const bytes of [Buffer.from("clean\0"), Buffer.from([0xff]), Buffer.from(JSON.stringify(corpus))]) {
    const archive = await evidenceArchive({ "evidence/input.txt": bytes });
    assert.equal(cliFixture(t, { "proof.tar.gz": archive }).status, 2);
  }
  for (const path of ["proof.tar.gz", "trace.zip"])
    assert.equal(cliFixture(t, { [path]: Buffer.from("invalid archive") }).status, 2);
});

test("public artifacts contain no private lookup corpus", () => {
  const path = new URL("../scripts/privacy/private-name-hashes.json", import.meta.url);
  assert.equal(
    existsSync(path),
    false,
    "private record-derived lookup material must be supplied outside the public repository",
  );
});

test("CLI fails closed without private configuration even when a repository corpus exists", (t) => {
  const result = cliFixture(t, { "safe.txt": "clean" }, corpus, { defaultCorpus: true });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "scripts/privacy/client-data-check.ts:1\n");
});

const invalidBytes: [string, Buffer][] = [
  ["NUL in HTML", Buffer.from("<p>Planted Fictional Dental</p>\0")],
  ["UTF-16 text", Buffer.from("Planted Fictional Dental", "utf16le")],
  ["invalid UTF-8", Buffer.concat([Buffer.from("Planted Fictional Dental"), Buffer.from([0xff])])],
];
for (const [label, bytes] of invalidBytes)
  test(`CLI rejects unsupported text bytes: ${label}`, (t) => {
    const result = cliFixture(t, { "example.html": bytes });
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "scripts/privacy/client-data-check.ts:1\n");
    assert.equal(result.stderr, "");
  });

for (const source of [
  '"Planted\\nFictional Dental"',
  '"Planted\\tFictional Dental"',
  "<p>Planted&#32;Fictional Dental</p>",
  "<p>Planted&#x20;Fictional Dental</p>",
  "<p>Planted&nbsp;Fictional Dental</p>",
])
  test(`CLI catches encoded whitespace: ${JSON.stringify(source)}`, (t) => {
    const result = cliFixture(t, { "example.txt": source });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "example.txt:1\n");
  });

const backslashCorpus = {
  schema: "doctorcre-private-name-hashes.v1",
  salt,
  maxTokens: 2,
  hashes: [createHash("sha256").update(`${salt}\0syntheticfictional`).digest("hex")],
};

for (const count of [1, 2, 3]) {
  test(`CLI preserves name letters after ${count} escaped literal backslashes`, (t) => {
    const source = JSON.stringify({ name: `Synthetic ${"\\".repeat(count)}fictional` });
    const result = cliFixture(t, { "example.json": source }, backslashCorpus);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "example.json:1\n");
    assert.equal(result.stderr, "");
  });
}

test("CLI preserves uppercase letters after an unrecognized source escape", (t) => {
  const result = cliFixture(t, { "example.txt": "Synthetic \\Fictional" }, backslashCorpus);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "example.txt:1\n");
});

for (const contents of ["clean", "Synthetic fictional"]) {
  test(`CLI scans raw backslashes in identifying paths with ${contents === "clean" ? "clean" : "identifying"} contents`, (t) => {
    const result = cliFixture(t, { "Synthetic \\fictional.txt": contents }, backslashCorpus);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /^\[redacted-path:\d+\]:1\n$/);
    assert.doesNotMatch(result.stdout + result.stderr, /Synthetic|fictional/);
  });
}

for (const contents of ["clean", "Planted Fictional Dental"]) {
  test(`CLI detects identifying filenames and redacts their diagnostics with ${contents === "clean" ? "clean" : "identifying"} contents`, (t) => {
    const result = cliFixture(t, { "Planted Fictional Dental.txt": contents });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /^\[redacted-path:\d+\]:1\n$/);
    assert.doesNotMatch(result.stdout + result.stderr, /Planted|Fictional|Dental/);
  });
}

test("CLI checks names split across path components, including binary assets", (t) => {
  const png = readFileSync(new URL("../public-shell/icons/dealroom-192.png", import.meta.url));
  const result = cliFixture(t, { "Planted/Fictional/Dental.png": png });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^\[redacted-path:\d+\]:1\n$/);
});

test("CLI accepts supported binary assets without disabling text validation", (t) => {
  const png = readFileSync(new URL("../public-shell/icons/dealroom-192.png", import.meta.url));
  assert.equal(cliFixture(t, { "safe.png": png, "safe.txt": "clean" }).status, 0);
  assert.equal(cliFixture(t, { "fake.png": Buffer.from("Planted Fictional Dental\0") }).status, 2);
});

const invalidFields: [string, unknown][] = [
  ["hashes", [[corpus.hashes[0]]]],
  ["hashes", [null]],
  ["hashes", [42]],
  ["salt", [salt]],
  ["maxTokens", "4"],
  ["hashes", { 0: corpus.hashes[0] }],
];
for (const [field, value] of invalidFields)
  test(`CLI rejects malformed JSON types: ${field} ${JSON.stringify(value).slice(0, 20)}`, (t) => {
    const result = cliFixture(t, { "example.txt": "Planted Fictional Dental" }, { ...corpus, [field]: value });
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "scripts/privacy/client-data-check.ts:1\n");
  });

test("CLI loads the private corpus from environment configuration", (t) => {
  const result = cliFixture(t, { "example.txt": "Planted Fictional Dental" }, corpus, {
    defaultCorpus: true,
    env: { DOCTORCRE_PRIVACY_CORPUS_JSON: JSON.stringify(corpus) },
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "example.txt:1\n");
});

test("CLI rejects a tracked private corpus as a public disclosure", (t) => {
  const result = cliFixture(t, { "corpus.json": JSON.stringify(corpus), "safe.txt": "clean" });
  assert.equal(result.status, 2);
});

test("synthetic planted names, tokens and refs are caught with only file:line findings", () => {
  const source = 'clean\n"PLANTED fictional-Dental"\nImaginary Practitioner\nC-987654';
  assert.deepEqual(scanText(source, "example.txt", corpus), [
    { path: "example.txt", line: 2 },
    { path: "example.txt", line: 3 },
    { path: "example.txt", line: 4 },
  ]);
  assert.deepEqual(scanText("Example Dental Group\nC-000\nImaginary unrelated", "clean.txt", corpus), []);
});

test("normalization catches accents, punctuation, escaped JSON, identifiers and line breaks", () => {
  for (const source of [
    "Plánted Fictional Dental",
    "Planted_Fictional_Dental",
    "Planted\nFictional Dental",
    "Planted \\u0046ictional Dental",
  ]) {
    assert.equal(scanText(source, "sample.json", corpus)[0]?.line, 1);
  }
});

test("invalid and empty corpora fail closed", () => {
  for (const bad of [
    {},
    { ...corpus, hashes: [] },
    { ...corpus, salt: "" },
    { ...corpus, hashes: ["bad"] },
    { ...corpus, maxTokens: 0 },
  ]) {
    assert.throws(() => validateCorpus(bad));
  }
  assert.doesNotThrow(() => validateCorpus(corpus));
});

test("CLI scans changed whole files, omits deleted files, and never prints matched content", () => {
  const root = temporaryDirectory("privacy-check-");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  try {
    git("init", "-q");
    git("config", "user.email", "test@example.invalid");
    git("config", "user.name", "Synthetic Test");
    writeFileSync(join(root, "old.txt"), "clean");
    git("add", "old.txt");
    git("commit", "-qm", "synthetic baseline");
    const base = git("rev-parse", "HEAD").toString().trim();
    rmSync(join(root, "old.txt"));
    writeFileSync(join(root, "new.txt"), "clean\nPlanted Fictional Dental");
    git("add", "old.txt", "new.txt");
    git("commit", "-qm", "synthetic change");
    assert.deepEqual(changedFiles(root, base), ["new.txt"]);
    writeFileSync(join(root, "corpus.json"), JSON.stringify(corpus));
    const result = spawnSync(
      process.execPath,
      [
        new URL("../scripts/privacy/client-data-check.ts", import.meta.url).pathname,
        "--root",
        root,
        "--corpus",
        join(root, "corpus.json"),
        "--base",
        base,
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "new.txt:2\n");
    assert.equal(result.stderr, "");
    assert.doesNotMatch(result.stdout, /Planted|Fictional|Dental|987654/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a nested App scan sees only App files and reports App-relative paths", (t) => {
  const root = temporaryDirectory("privacy-nested-", t);
  const app = join(root, "app");
  mkdirSync(app);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
  const commit = () => {
    git("add", "--", ".");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "synthetic tree");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  writeFileSync(join(app, "old.txt"), "synthetic");
  const base = commit();
  writeFileSync(join(root, "engine.txt"), "Planted Fictional Dental");
  writeFileSync(join(app, "new.txt"), "clean\nPlanted Fictional Dental");
  rmSync(join(app, "old.txt"));
  commit();
  assert.deepEqual(changedFiles(app), ["new.txt"]);
  assert.deepEqual(changedFiles(app, base), ["new.txt"]);
});
