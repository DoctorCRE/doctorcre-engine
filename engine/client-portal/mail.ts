export type PortalMailSenderBindings = {
	PORTAL_MAIL_SENDER?: string;
	ENGINE_ENVIRONMENT?: string;
};

export function portalMailSender(env?: PortalMailSenderBindings) {
	const configured = env?.PORTAL_MAIL_SENDER?.trim();
	if (configured) return configured;
	return env?.ENGINE_ENVIRONMENT === "staging"
		? "portal-staging@doctorcre.com"
		: "portal@doctorcre.com";
}

export const portalSenderName = "Client Portal";

export function sendSignInMail(
	mail: Pick<SendEmail, "send">,
	origin: string,
	address: string,
	token: string,
	partner: string | null,
	env?: PortalMailSenderBindings,
) {
	return mail.send({
		from: { name: partner ?? portalSenderName, email: portalMailSender(env) },
		to: address,
		subject: partner
			? `Your sign-in link from ${partner}`
			: "Your client portal sign-in link",
		text: `Here is your link to sign in to your client portal:\n\n${origin}/l/${token}\n\nThis link expires in 15 minutes. Didn't request this? You can ignore this email.`,
	});
}
