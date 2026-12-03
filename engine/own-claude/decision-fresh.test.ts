import { test } from "node:test";
import { decisions } from "./test-decision.ts";

test("signed-in Claude decisions", (t) => decisions(t, false));
