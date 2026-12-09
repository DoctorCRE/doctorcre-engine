import assert from "node:assert/strict";
import { test } from "node:test";
import { unstable_readConfig } from "wrangler";
import { z } from "zod";
import { portalMailSender, sendSignInMail } from "./mail.ts";

const production = "portal@doctorcre.com";
const staging = "portal-staging@doctorcre.com";

test("the portal sender is production's unless staging configures its own", () => {
	assert.equal(portalMailSender(undefined), production);
	assert.equal(portalMailSender({}), production);
	assert.equal(
		portalMailSender({ ENGINE_ENVIRONMENT: "production" }),
		production,
	);
	assert.equal(portalMailSender({ ENGINE_ENVIRONMENT: "staging" }), staging);
	assert.equal(
		portalMailSender({ PORTAL_MAIL_SENDER: " sender@example.test " }),
		"sender@example.test",
	);
	assert.equal(
		portalMailSender({
			PORTAL_MAIL_SENDER: " ",
			ENGINE_ENVIRONMENT: "staging",
		}),
		staging,
	);
});

test("sign-in mail leaves from the environment's sender", async () => {
	const senders: string[] = [];
	const mail: Pick<SendEmail, "send"> = {
		async send(message) {
			assert.ok("from" in message && typeof message.from === "object");
			senders.push(message.from.email);
			return { messageId: "example" };
		},
	};
	for (const env of [undefined, { ENGINE_ENVIRONMENT: "staging" }])
		await sendSignInMail(
			mail,
			"https://portal.example.test",
			"a@example.test",
			"t",
			env,
		);
	assert.deepEqual(senders, [production, staging]);
});

const sendEmail = z.array(
	z.object({ name: z.string(), allowed_sender_addresses: z.array(z.string()) }),
);

function wranglerMail(config: ReturnType<typeof unstable_readConfig>) {
	const binding = sendEmail
		.parse(config.send_email)
		.find(({ name }) => name === "PORTAL_MAIL");
	assert.ok(binding);
	return {
		allowed: binding.allowed_sender_addresses,
		sender: z.string().optional().parse(config.vars.PORTAL_MAIL_SENDER),
	};
}

test("staging may send only as its own address, production only as the portal's", () => {
	const stagingMail = wranglerMail(
		unstable_readConfig({ config: "wrangler.jsonc", env: "staging" }),
	);
	assert.deepEqual(stagingMail.allowed, [staging]);
	assert.equal(stagingMail.sender, staging);
	assert.deepEqual(
		wranglerMail(unstable_readConfig({ config: "wrangler.jsonc" })).allowed,
		[production],
	);
});
