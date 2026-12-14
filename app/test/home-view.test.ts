import assert from "node:assert/strict";
import test from "node:test";
import { readHomeView, saveHomeView } from "../src/ui/home/home-view.ts";

test("Home opens in the saved view and defaults to Desk for an unknown or missing value", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
  const device = { localStorage: storage };
  assert.equal(readHomeView(device), "desk");
  values.set("doctorcre.home.view", "legacy");
  assert.equal(readHomeView(device), "desk");
  saveHomeView("memo", device);
  assert.equal(values.get("doctorcre.home.view"), "memo");
  assert.equal(readHomeView(device), "memo");
  saveHomeView("desk", device);
  assert.equal(values.get("doctorcre.home.view"), "desk");
  assert.equal(readHomeView(device), "desk");
});

test("Home can open and switch views when storage is inaccessible", () => {
  const denied = () => {
    throw new DOMException("Storage is inaccessible", "SecurityError");
  };
  const blocked = {
    get localStorage(): never {
      return denied();
    },
  };
  const readonly = { localStorage: { getItem: () => "memo", setItem: denied } };
  assert.equal(readHomeView(blocked), "desk");
  assert.doesNotThrow(() => saveHomeView("memo", blocked));
  assert.equal(readHomeView(readonly), "memo");
  assert.doesNotThrow(() => saveHomeView("desk", readonly));
});
