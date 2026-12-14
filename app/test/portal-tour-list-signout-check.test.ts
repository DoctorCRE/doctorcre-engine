import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import type {
  Proposal,
  Selection,
  SelectionPorts,
  TourListModel,
  TourListState,
  TourProperty,
} from "../src/ui/portal/tour-list-state.ts";
import fixture from "./fixtures/portal-tour-list.market-study.json" with { type: "json" };

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

function hasPropertyRole<T extends { role: string }>(property: T): property is T & Pick<TourProperty, "role"> {
  return property.role === "candidate" || property.role === "market-context";
}

function withDraft(state: TourListState) {
  if (!("draft" in state)) throw new Error("Expected a loaded tour list");
  return state;
}

const bundle = await build({
  entryPoints: ["src/ui/portal/tour-list-state.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
type TestPorts = Omit<SelectionPorts, "signOut"> & {
  signOut(options: Parameters<SelectionPorts["signOut"]>[0]): Promise<unknown>;
};
type TourListModule = {
  createTourList(
    properties: readonly TourProperty[],
    ports: TestPorts,
    newKey?: () => string,
    timeoutMs?: number,
  ): TourListModel;
};
function isTourListModule(value: unknown): value is TourListModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createTourList" in value &&
    typeof value.createTourList === "function"
  );
}
const tourList: unknown = await import(
  `data:text/javascript;base64,${Buffer.from(required(bundle.outputFiles[0]).contents).toString("base64")}`
);
if (!isTourListModule(tourList)) throw new Error("Missing expected exports from src/ui/portal/tour-list-state.ts");
const { createTourList } = tourList;

const { properties } = fixture;
if (!properties.every(hasPropertyRole)) throw new Error("Expected tour list fixture property roles");
const publication: readonly TourProperty[] = properties;
const id = required(publication.find((p) => p.role === "candidate")).id;
const snapshot: Selection = { version: 4, selected: [], notes: {} };
const tick = () => new Promise((resolve) => setImmediate(resolve));
function setup(overrides: Partial<TestPorts> = {}) {
  const cleared: number[] = [],
    gates: number[] = [];
  const ports: TestPorts = {
    read: async () => snapshot,
    save: async (request) => ({ version: request.version + 1, selected: request.selected, notes: request.notes }),
    signOut: async () => {},
    clearPrivateState: () => cleared.push(1),
    returnToGate: () => gates.push(1),
    ...overrides,
  };
  return { model: createTourList(publication, ports, () => "synthetic-key", 30), cleared, gates };
}
test("load, canonical edit, sanitized bounded note, save and confirmed reload", async () => {
  const { model } = setup();
  await tick();
  assert.equal(model.state.kind, "ready");
  model.edit("row label", true);
  assert.equal(model.state.kind, "ready");
  model.edit(id, true);
  model.note(id, "a\0" + "b".repeat(2200));
  assert.equal(required(withDraft(model.state).draft.notes[id]).length, 2000);
  assert.equal(required(withDraft(model.state).draft.notes[id]).includes("\0"), false);
  await model.save();
  assert.equal(model.state.kind, "ready");
  assert.equal(withDraft(model.state).base.version, 5);
  model.edit(id, false);
  assert.equal(model.reload(), false);
  await model.reload(true);
  assert.equal(model.state.kind, "ready");
  model.dispose();
});
test("409 locks writes until explicit discard and reload", async () => {
  let count = 0;
  const { model } = setup({
    save: async () => {
      count++;
      throw { status: 409 };
    },
  });
  await tick();
  model.edit(id, true);
  await model.save();
  assert.equal(model.state.kind, "conflict");
  model.edit(id, false);
  await model.save();
  assert.equal(count, 1);
  assert.equal(model.reload(), false);
  await model.reload(true);
  assert.equal(model.state.kind, "ready");
  model.dispose();
});
test("uncertain and partial receipts keep exact immutable request on retry", async () => {
  const requests: Proposal[] = [];
  let fail = true;
  const { model } = setup({
    save: async (request) => {
      requests.push(request);
      if (fail) throw Error();
      return { version: 5, selected: request.selected, notes: request.notes };
    },
  });
  await tick();
  model.edit(id, true);
  await model.save();
  assert.equal(model.state.kind, "uncertain");
  model.edit(id, false);
  fail = false;
  await model.save();
  assert.equal(requests[0], requests[1]);
  assert.ok(Object.isFrozen(required(requests[0]).notes));
  assert.equal(model.state.kind, "ready");
  model.dispose();
  const partial = setup({ save: async () => ({ ...snapshot, version: 5 }) }).model;
  await tick();
  partial.edit(id, true);
  await partial.save();
  assert.equal(partial.state.kind, "uncertain");
  partial.dispose();
});
test("load failure retries, invalid IDs refuse and 401 expires", async () => {
  let bad = true;
  const { model } = setup({
    read: async () => {
      if (bad) throw Error();
      return snapshot;
    },
  });
  await tick();
  assert.equal(model.state.kind, "unavailable");
  bad = false;
  await model.reload();
  assert.equal(model.state.kind, "ready");
  model.dispose();
  const invalid = setup({ read: async () => ({ version: 1, selected: ["unknown"], notes: {} }) }).model;
  await tick();
  assert.equal(invalid.state.kind, "unavailable");
  invalid.dispose();
  const expired = setup({
    read: async () => {
      throw { status: 401 };
    },
  });
  await tick();
  assert.equal(expired.model.state.kind, "expired");
  assert.equal(expired.gates.length, 1);
  expired.model.dispose();
});
test("single flight, timeout and expiry prevent late private replies", async (t) => {
  let finish: ((selection: Selection) => void) | undefined;
  let writes = 0;
  let signal: AbortSignal | undefined;
  const { model } = setup({
    save: (_request, options) => {
      writes++;
      signal = options.signal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  await tick();
  const deadline = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  model.edit(id, true);
  const pending = model.save();
  await model.save();
  assert.equal(writes, 1);
  deadline.abort(new DOMException("Request timed out", "TimeoutError"));
  await pending;
  assert.equal(model.state.kind, "uncertain");
  assert.equal(required(signal).aborted, true);
  model.expire();
  required(finish)({ version: 5, selected: [id], notes: {} });
  await tick();
  assert.deepEqual(model.state, { kind: "expired" });
  model.dispose();
});
test("sign out clears memory, retries endpoint with same key, gates only after revocation", async () => {
  let fail = true;
  const keys: string[] = [];
  const { model, cleared, gates } = setup({
    signOut: async (options) => {
      keys.push(options.idempotency_key);
      if (fail) throw Error();
    },
  });
  await tick();
  model.edit(id, true);
  assert.equal(model.signOut(), false);
  await model.signOut(true);
  assert.equal(model.state.kind, "signout-uncertain");
  assert.equal(cleared.length, 1);
  assert.equal(gates.length, 0);
  fail = false;
  await model.signOut();
  assert.equal(keys[0], keys[1]);
  assert.equal(model.state.kind, "expired");
  assert.equal(gates.length, 1);
  model.dispose();
});
test("expiry during load ignores late result and disposal is idempotent", async () => {
  let resolve: ((selection: Selection) => void) | undefined;
  const { model, gates } = setup({
    read: () =>
      new Promise((done) => {
        resolve = done;
      }),
  });
  model.expire();
  required(resolve)(snapshot);
  await tick();
  assert.equal(model.state.kind, "expired");
  assert.equal(gates.length, 1);
  model.dispose();
  model.dispose();
  assert.equal(model.state.kind, "disposed");
});
for (const phase of [
  "ready",
  "dirty",
  "saving",
  "conflict",
  "uncertain",
  "unavailable",
  "signing-out",
  "signout-uncertain",
]) {
  const retirements: ("expire" | "dispose")[] = ["expire", "dispose"];
  for (const retirement of retirements)
    test(`${phase} to ${retirement} clears all private state`, async () => {
      const pendingResult: { resolve?: (selection: Selection) => void } = {};
      const { model, cleared, gates } = setup({
        read: async () => {
          if (phase === "unavailable") throw Error();
          return snapshot;
        },
        save: async () => {
          if (phase === "saving")
            return new Promise<Selection>((done) => {
              pendingResult.resolve = done;
            });
          throw { status: phase === "conflict" ? 409 : 503 };
        },
        signOut: async () => {
          if (phase === "signing-out")
            return new Promise<Selection>((done) => {
              pendingResult.resolve = done;
            });
          throw Error();
        },
      });
      await tick();
      if (["dirty", "saving", "conflict", "uncertain"].includes(phase)) model.edit(id, true);
      let pending: ReturnType<TourListModel["save"]> | ReturnType<TourListModel["signOut"]> | undefined;
      if (["saving", "conflict", "uncertain"].includes(phase)) pending = model.save();
      if (phase.startsWith("sign")) pending = model.signOut();
      if (!["saving", "signing-out"].includes(phase)) await pending;
      assert.equal(model.state.kind, phase);
      model[retirement]();
      pendingResult.resolve?.(snapshot);
      await pending;
      assert.deepEqual(model.state, { kind: retirement === "expire" ? "expired" : "disposed" });
      assert.deepEqual(model.properties, []);
      assert.equal(cleared.length, 1);
      assert.equal(gates.length, retirement === "expire" ? 1 : 0);
      model.dispose();
    });
}
test("whole-list load at tenfold count has no per-property requests and IDs survive repeated labels", async () => {
  const candidates: TourProperty[] = Array.from({ length: 10 }, (_, i) => ({
    ...required(properties[0]),
    id: `synthetic-${i}`,
    role: "candidate",
  }));
  let reads = 0;
  const model = createTourList(candidates, {
    read: async () => {
      reads++;
      return snapshot;
    },
    save: async (request) => ({ ...request, version: 5 }),
    signOut: async () => {},
    clearPrivateState() {},
    returnToGate() {},
  });
  await tick();
  model.edit("synthetic-9", true);
  model.note("synthetic-9", "Only this canonical property");
  await model.save();
  assert.equal(reads, 1);
  assert.deepEqual(withDraft(model.state).base.selected, ["synthetic-9"]);
  assert.equal(withDraft(model.state).base.notes["synthetic-9"], "Only this canonical property");
  model.dispose();
});

const rendering = await build({
  stdin: {
    contents: `
  import React from 'react';
  import {renderToStaticMarkup} from 'react-dom/server';
  import {TourList} from './src/ui/portal/tour-list-signout';
  export const render = model => renderToStaticMarkup(<TourList model={model} openProperty={() => {}} />);
`,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
});
const rendered: { exports: unknown } = { exports: {} };
new Function("require", "module", "exports", required(rendering.outputFiles[0]).text)(
  createRequire(import.meta.url),
  rendered,
  rendered.exports,
);
type RenderedModuleModule = {
  render(model: TourListModel): string;
};
function isRenderedModuleModule(value: unknown): value is RenderedModuleModule {
  return typeof value === "object" && value !== null && "render" in value && typeof value.render === "function";
}
const renderedModule: unknown = rendered.exports;
if (!isRenderedModuleModule(renderedModule)) throw new Error("Missing expected exports from TourList renderer");
const { render } = renderedModule;
for (const propertyId of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
  test(`prototype property ${propertyId} renders empty notes and saves only own text`, async () => {
    const model = createTourList(
      [{ id: propertyId, number: 1, address: "Synthetic", role: "candidate", summary: "Synthetic" }],
      {
        read: async () => ({ version: 1, selected: [propertyId], notes: {} }),
        save: async (request) => JSON.parse(JSON.stringify({ ...request, version: request.version + 1 })),
        signOut: async () => {},
        clearPrivateState() {},
        returnToGate() {},
      },
    );
    await tick();
    try {
      assert.equal(model.state.kind, "ready");
      assert.match(render(model), /<textarea[^>]*><\/textarea>/);
      assert.equal(withDraft(model.state).draft.notes[propertyId], undefined);
      model.note(propertyId, "Synthetic note");
      assert.equal(model.state.kind, "dirty");
      await model.save();
      assert.equal(model.state.kind, "ready");
      assert.equal(withDraft(model.state).draft.notes[propertyId], "Synthetic note");
      model.edit(propertyId, false);
      model.edit(propertyId, true);
      assert.equal(withDraft(model.state).draft.notes[propertyId], undefined);
      assert.match(render(model), /<textarea[^>]*><\/textarea>/);
    } finally {
      model.dispose();
    }
  });
}
test("external inherited notes are ignored and object-valued pollution is rejected", async () => {
  const inherited = setup({
    read: async () => ({ ...snapshot, selected: [id], notes: Object.create({ [id]: "Inherited" }) }),
  }).model;
  await tick();
  assert.equal(inherited.state.kind, "ready");
  assert.equal(withDraft(inherited.state).draft.notes[id], undefined);
  inherited.dispose();
  const polluted = createTourList(
    [{ id: "__proto__", number: 1, address: "Synthetic", role: "candidate", summary: "Synthetic" }],
    {
      read: async () => JSON.parse('{"version":1,"selected":["__proto__"],"notes":{"__proto__":{"polluted":true}}}'),
      save: async (request) => request,
      signOut: async () => {},
      clearPrivateState() {},
      returnToGate() {},
    },
  );
  await tick();
  assert.equal(polluted.state.kind, "unavailable");
  polluted.dispose();
});
