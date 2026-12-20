import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { Unzip, UnzipInflate } from "fflate";
import tar from "tar-stream";
import { warnScriptError } from "../script-errors.ts";

type Corpus = { schema: "doctorcre-private-name-hashes.v1"; salt: string; maxTokens: number; hashes: string[] };
type Finding = { path: string; line: number };
type Input = { path: string; text?: string };
type Budget = { remaining: number };

const ENTITIES: Record<string, string> = {
  nbsp: " ",
  Tab: " ",
  NewLine: " ",
  amp: "&",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
};
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isHash = (hash: unknown): hash is string => typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash);

export function normalizeTokens(text: string, { decodeSource = true }: { decodeSource?: boolean } = {}): string[] {
  if (decodeSource)
    text = text
      // Consume literal backslash pairs before considering a source escape.
      .replace(/\\(\\|[uU][0-9a-fA-F]{4}|[nrtbfv])/g, (_, sequence: string) => {
        if (sequence === "\\") return "\\";
        return sequence.charAt(0).toLowerCase() === "u" ? String.fromCharCode(parseInt(sequence.slice(1), 16)) : " ";
      })
      .replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (_, value: string) => {
        const code = value.charAt(0).toLowerCase() === "x" ? parseInt(value.slice(1), 16) : Number(value);
        return code <= 0x10ffff ? String.fromCodePoint(code) : " ";
      })
      .replace(/&(nbsp|Tab|NewLine|amp|quot|apos|lt|gt);/g, (match, entity: string) => ENTITIES[entity] ?? match);
  return (
    text
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/[a-z0-9]+/g) || []
  );
}

export function validateCorpus(corpus: unknown): Corpus {
  if (!isRecord(corpus)) throw new Error("invalid privacy corpus");
  const { schema, salt, maxTokens, hashes } = corpus;
  if (
    schema !== "doctorcre-private-name-hashes.v1" ||
    typeof salt !== "string" ||
    !/^[0-9a-f]{32,128}$/.test(salt) ||
    typeof maxTokens !== "number" ||
    !Number.isInteger(maxTokens) ||
    maxTokens < 1 ||
    maxTokens > 64 ||
    !Array.isArray(hashes) ||
    !hashes.length ||
    !hashes.every(isHash)
  ) {
    throw new Error("invalid privacy corpus");
  }
  return { schema, salt, maxTokens, hashes };
}

export function scanText(
  text: string,
  path: string,
  corpusInput: unknown,
  options?: { decodeSource?: boolean },
): Finding[] {
  const corpus = validateCorpus(corpusInput);
  const hashes = new Set(corpus.hashes);
  const tokens: { value: string; line: number }[] = [];
  // Preserve original line attribution even when a name spans multiple lines.
  for (const [index, line] of text.split("\n").entries()) {
    for (const value of normalizeTokens(line, options)) tokens.push({ value, line: index + 1 });
  }
  const findings = new Set<number>();
  for (const [start, { line }] of tokens.entries()) {
    let phrase = "";
    for (let end = start; end < Math.min(tokens.length, start + corpus.maxTokens); end++) {
      phrase += tokens[end]?.value ?? "";
      const hash = createHash("sha256").update(`${corpus.salt}\0${phrase}`).digest("hex");
      if (hashes.has(hash)) findings.add(line);
    }
  }
  return [...findings].sort((a, b) => a - b).map((line) => ({ path, line }));
}

export function changedFiles(root: string, base?: string | null): string[] {
  const args = base
    ? ["diff", "--relative", "--no-renames", "--name-only", "--diff-filter=ACMT", "-z", base, "--", "."]
    : ["ls-files", "-z", "--", "."];
  return execFileSync("git", args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] })
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
}

function charge(budget: Budget, size: number) {
  budget.remaining -= size;
  if (budget.remaining < 0) throw new Error("archive size limit");
}

function zipMembers(bytes: Buffer, path: string, budget: Budget): { path: string; bytes: Buffer }[] {
  const members: { path: string; bytes: Buffer }[] = [];
  const unzip = new Unzip((file) => {
    const chunks: Uint8Array[] = [];
    file.ondata = (error, chunk, final) => {
      if (error) throw error;
      charge(budget, chunk.length);
      chunks.push(chunk);
      if (final) members.push({ path: `${path}!${file.name}`, bytes: Buffer.concat(chunks) });
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  unzip.push(bytes, true);
  return members;
}

async function entryBytes(entry: AsyncIterable<unknown>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of entry) {
    if (!Buffer.isBuffer(chunk)) throw new TypeError("tar stream yielded a non-buffer chunk");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function* tarInputs(bytes: Buffer, path: string, budget: Budget, depth: number): AsyncGenerator<Input> {
  yield { path }; // Container names count too.
  const archive = path.endsWith(".gz") ? gunzipSync(bytes, { maxOutputLength: budget.remaining }) : bytes;
  charge(budget, archive.length);
  const extract = tar.extract();
  extract.end(archive);
  for await (const entry of extract) {
    if (!["file", "directory"].includes(entry.header.type)) throw new Error("unsupported archive entry");
    const contents = await entryBytes(entry);
    const member = `${path}!${entry.header.name}`;
    if (entry.header.type === "directory") yield { path: member };
    else yield* artifactInputs(contents, member, budget, depth + 1);
  }
}

async function* zipInputs(bytes: Buffer, path: string, budget: Budget, depth: number): AsyncGenerator<Input> {
  yield { path };
  if (
    !bytes.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4])) &&
    !bytes.subarray(0, 4).equals(Buffer.from([80, 75, 5, 6]))
  )
    throw new Error("invalid ZIP");
  for (const member of zipMembers(bytes, path, budget)) {
    yield* artifactInputs(member.bytes, member.path, budget, depth + 1);
  }
}

// Only plain PDFs are readable here: compressed streams, hex strings and octal
// escapes would hide their text, so they fail closed with other binaries.
function pdfInput(bytes: Buffer, path: string): Input {
  const text = bytes.toString("latin1");
  const header = /^%PDF-\d\.\d\r?\n(?:%[^\t\n\r -~]+\r?\n)?/.exec(text)?.[0];
  const body = text.slice(header?.length);
  if (!header || /[^\t\n\r -~]|\/Filter\b|(?:^|[^<])<[\s0-9a-f]*>|\\[0-7]/i.test(body))
    throw new Error("unsupported PDF");
  return { path, text };
}

function fileInput(bytes: Buffer, path: string, depth: number): Input {
  // Trace resources use content hashes rather than image extensions.
  const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg =
    depth > 0 &&
    bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) &&
    bytes.subarray(-2).equals(Buffer.from([255, 217]));
  const woff2 = bytes.subarray(0, 4).equals(Buffer.from([119, 79, 70, 50]));
  if (extname(path).toLowerCase() === ".png" && !png) throw new Error("invalid PNG");
  if (extname(path).toLowerCase() === ".woff2" && !woff2) throw new Error("invalid WOFF2");
  if (png || jpeg || woff2) return { path };
  if (extname(path).toLowerCase() === ".pdf") return pdfInput(bytes, path);
  if (bytes.includes(0)) throw new Error("unsupported text encoding");
  // Fatal decoding keeps unknown binaries and encodings from being skipped.
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      warnScriptError("Client data check JSON could not be read", error);
      throw error;
    }
  }
  if (isRecord(json) && json.schema === "doctorcre-private-name-hashes.v1") throw new Error("public privacy corpus");
  return { path, text };
}

// Decode evidence containers without extracting any files. Every member uses
// the same path/text checks as a source file, including nested Playwright traces.
async function* artifactInputs(bytes: Buffer, path: string, budget: Budget, depth = 0): AsyncGenerator<Input> {
  if (depth > 4) throw new Error("archive nesting limit");
  if (/\.tar(?:\.gz)?$/.test(path)) yield* tarInputs(bytes, path, budget, depth);
  else if (/\.(?:zip|xlsx)$/.test(path)) yield* zipInputs(bytes, path, budget, depth);
  else yield fileInput(bytes, path, depth);
}

function parseArgs(args: string[]) {
  let root = fileURLToPath(new URL("../../", import.meta.url));
  let corpusPath = process.env.DOCTORCRE_PRIVACY_CORPUS_FILE || null;
  let base: string | null = null;
  for (let i = 0; i < args.length; i += 2) {
    const value = args[i + 1];
    if (!value) throw new Error("missing argument");
    if (args[i] === "--root") root = resolve(value);
    else if (args[i] === "--corpus") corpusPath = resolve(value);
    else if (args[i] === "--base" && !value.startsWith("-")) base = value;
    else throw new Error("invalid argument");
  }
  return { root, corpusPath, base };
}

// Private lookup material stays outside source control. CI supplies a secret;
// local invocations use the operator's private configuration or --corpus.
function loadCorpus(corpusPath: string | null): Corpus {
  return validateCorpus(
    JSON.parse(
      corpusPath
        ? readFileSync(corpusPath, "utf8")
        : process.env.DOCTORCRE_PRIVACY_CORPUS_JSON ||
            readFileSync(resolve(homedir(), ".config/doctorcre-app/private-name-hashes.json"), "utf8"),
    ),
  );
}

async function main() {
  const { root, corpusPath, base } = parseArgs(process.argv.slice(2));
  const corpus = loadCorpus(corpusPath);
  let failed = false;
  let index = 0;
  for (const path of changedFiles(root, base)) {
    const bytes = readFileSync(resolve(root, path));
    for await (const input of artifactInputs(bytes, path, { remaining: 256 * 1024 * 1024 })) {
      const pathFindings = scanText(input.path, input.path, corpus, { decodeSource: false });
      const locator = pathFindings.length
        ? `[redacted-path:${++index}]`
        : [...input.path].map((char) => (char < " " ? "?" : char)).join("");
      const lines = new Set(
        [...pathFindings, ...scanText(input.text || "", input.path, corpus)].map((finding) => finding.line),
      );
      for (const line of lines) {
        process.stdout.write(`${locator}:${line}\n`);
        failed = true;
      }
    }
  }
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch {
    process.stdout.write("scripts/privacy/client-data-check.ts:1\n");
    process.exitCode = 2;
  }
}
