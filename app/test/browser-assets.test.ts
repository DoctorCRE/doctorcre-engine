import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { appendFile, cp, mkdir, readdir, readFile, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { temporaryDirectory } from "../scripts/temp-directory.ts";

const run = promisify(execFile);
const root = new URL("../", import.meta.url);

async function copyCheckout(t: TestContext) {
  const out = new URL("out/", root);
  await mkdir(out, { recursive: true });
  const checkout = join(temporaryDirectory(fileURLToPath(new URL("browser-assets-", out)), t), "app");

  const files = [
    "../shared",
    "contracts/client-needs.v1.json",
    "js",
    "package-lock.json",
    "scripts/checkout-ui-assets.ts",
    "scripts/chromium-safety-args.ts",
    "scripts/fixture-server.ts",
    "scripts/temp-directory.ts",
    "scripts/ui-bundle.ts",
    "src/ui",
    "src/portal",
    "test/browser-assets.ts",
    "test/browser-harness.ts",
    "test/component-document.ts",
    "test/fixture-probe.ts",
    "test/steady-history.ts",
  ];
  await Promise.all(
    files.map((path) =>
      cp(new URL(path, root), join(checkout, path), {
        recursive: true,
        filter: (path) => !path.endsWith(".generated.js"),
      }),
    ),
  );
  await Promise.all(["public-shell", "tours"].map((path) => mkdir(join(checkout, path))));
  return checkout;
}

function standalone(checkout: string, revision = "", action?: "edit" | "pause-build" | "pause-import") {
  const script = `
    import assert from 'node:assert/strict';
    import { once } from 'node:events';
    await import('./test/browser-harness.ts');
    if (process.env.BROWSER_ASSETS_ACTION === 'pause-import') {
      process.stdout.write('prepared');
      await once(process.stdin, 'data');
      process.stdin.pause();
    }
    const { mountClientAnniversaries, bundleRevision } = await import('./js/ui-client-anniversaries.generated.js');
    assert.equal(typeof mountClientAnniversaries, 'function');
    assert.equal(bundleRevision ?? '', process.argv[1]);
  `;
  return run(process.execPath, ["--input-type=module", "--eval", script, revision], {
    cwd: checkout,
    env: { ...process.env, BROWSER_ASSETS_ACTION: action ?? "" },
    timeout: 30_000,
  });
}

const island = "src/ui/client-anniversaries.tsx";

async function wrapBundler(checkout: string) {
  const bundler = join(checkout, "scripts/ui-bundle.ts");
  const source = await readFile(bundler, "utf8");
  await writeFile(
    bundler,
    source.replace("export async function uiAssets(", "async function compileUiAssets(") +
      `
    let paused = false;
    export async function uiAssets(readSource) {
      const assets = await compileUiAssets(readSource);
      if (process.env.BROWSER_ASSETS_ACTION === "edit") {
        delete process.env.BROWSER_ASSETS_ACTION;
        const { appendFile } = await import("node:fs/promises");
        const island = new URL("../${island}", import.meta.url);
        await appendFile(island, '\\nexport const bundleRevision = "edited";\\n');
      }
      if (process.env.BROWSER_ASSETS_ACTION === "pause-build" && !paused) {
        paused = true;
        const { once } = await import("node:events");
        process.stdout.write('compiled');
        await once(process.stdin, 'data');
        process.stdin.pause();
      }
      return assets;
    }
  `,
  );
}

async function waitForPause(child: ReturnType<typeof standalone>, message: string) {
  assert.ok(child.child.stdout);
  const [signal] = await Promise.race([
    once(child.child.stdout, "data"),
    child.then(() => {
      throw new Error(`Process exited before ${message}`);
    }),
  ]);
  assert.equal(String(signal), message);
}

test("standalone browser suites build missing bundles and reuse fresh bundles", async (t) => {
  const checkout = await copyCheckout(t);
  const bundles = async () => {
    const generated = (await readdir(join(checkout, "js"))).filter((name) => name.endsWith(".generated.js")).sort();
    return Promise.all(
      generated.map(async (name) => {
        const { ino, mtimeNs } = await stat(join(checkout, "js", name), { bigint: true });
        return { name, ino, mtimeNs };
      }),
    );
  };

  assert.deepEqual(await bundles(), []);
  const cold = await Promise.allSettled([standalone(checkout), standalone(checkout)]);
  for (const result of cold) if (result.status === "rejected") throw result.reason;
  const before = await bundles();
  assert.ok(before.some(({ name }) => name.startsWith("ui-shared-")));
  await standalone(checkout);
  assert.deepEqual(await bundles(), before);
});

test("standalone browser suites rebuild when shared source bytes change with an older timestamp", async (t) => {
  const checkout = await copyCheckout(t);
  const shared = join(checkout, "../shared/browser-assets-fixture.ts");
  await writeFile(shared, 'export const bundleRevision = "original";\n');
  await appendFile(
    join(checkout, island),
    '\nexport { bundleRevision } from "../../../shared/browser-assets-fixture.ts";\n',
  );
  await standalone(checkout, "original");
  await writeFile(shared, 'export const bundleRevision = "edited";\n');
  await utimes(shared, 0, 0);
  await standalone(checkout, "edited");
});

test("a standalone run picks up an edit made after compilation", async (t) => {
  const checkout = await copyCheckout(t);
  await wrapBundler(checkout);
  await standalone(checkout, "edited", "edit");
  await standalone(checkout, "edited");
});

test("a paused older build cannot replace the newer bundles before the newer suite imports them", async (t) => {
  const checkout = await copyCheckout(t);
  await wrapBundler(checkout);

  const older = standalone(checkout, "edited", "pause-build");
  t.after(() => {
    older.child.kill();
  });
  await waitForPause(older, "compiled");
  await appendFile(join(checkout, island), '\nexport const bundleRevision = "edited";\n');

  const newer = standalone(checkout, "edited", "pause-import");
  t.after(() => {
    newer.child.kill();
  });
  await waitForPause(newer, "prepared");
  older.child.stdin?.end("publish");
  const [result] = await Promise.allSettled([older]);
  newer.child.stdin?.end("import");
  await newer;
  if (result.status === "rejected") throw result.reason;
});

test("standalone browser suites build when an unused allowlisted source is absent", async (t) => {
  const checkout = await copyCheckout(t);
  await unlink(join(checkout, "contracts/client-needs.v1.json"));
  await standalone(checkout);
});

test("standalone browser suites replace a generated module whose bytes changed", async (t) => {
  const checkout = await copyCheckout(t);
  await standalone(checkout);
  await appendFile(
    join(checkout, "js/ui-client-anniversaries.generated.js"),
    '\nexport const bundleRevision = "corrupt";\n',
  );
  await standalone(checkout);
});
