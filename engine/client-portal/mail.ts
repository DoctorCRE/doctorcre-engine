export function sendSignInMail(
	mail: Pick<SendEmail, "send">,
	origin: string,
	address: string,
	token: string,
) {
	return mail.send({
		from: { name: "DoctorCRE Client Portal", email: "portal@doctorcre.com" },
		to: address,
		subject: "Your DoctorCRE sign-in link",
		text: `Sign in to your DoctorCRE portal:\n\n${origin}/l/${token}\n\nThis link expires in 15 minutes. Didn't request this? You can ignore this email.`,
	});
}
