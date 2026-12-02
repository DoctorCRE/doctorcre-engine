import { test } from "node:test";
import { decisions } from "./test-decision.ts";

test("signed-in Claude decisions on an upgraded copy", (t) =>
	decisions(t, true));
