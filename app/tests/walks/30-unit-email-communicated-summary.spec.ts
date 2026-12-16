import { test } from "./privacy.ts";

test("30 unit:email-communicated-summary", async () => {
  test.skip(
    true,
    "Needs designated communicated test email and independent sent activity; summary wording alone cannot prove delivery.",
  );
});
