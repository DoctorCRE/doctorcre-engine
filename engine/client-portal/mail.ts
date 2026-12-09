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

export function sendSignInMail(
	mail: Pick<SendEmail, "send">,
	origin: string,
	address: string,
	token: string,
	env?: PortalMailSenderBindings,
) {
	return mail.send({
		from: { name: "DoctorCRE Client Portal", email: portalMailSender(env) },
		to: address,
		subject: "Your DoctorCRE sign-in link",
		text: `Sign in to your DoctorCRE portal:\n\n${origin}/l/${token}\n\nThis link expires in 15 minutes. Didn't request this? You can ignore this email.`,
	});
}
