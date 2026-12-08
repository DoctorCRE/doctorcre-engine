import { z } from "zod";

// The `email_address` and `phone_number` domains in schema/next.sql.
const emailShape =
	/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z]$/;
const phoneShape = /^\+(1[2-9][0-9]{2}[2-9][0-9]{6}|[2-9][0-9]{6,14})$/;

export const leaseTimings = {
	within_12_months: "Within 12 months",
	one_to_three_years: "1–3 years",
	over_three_years: "More than 3 years",
	not_sure: "Not sure",
} as const;

export const contactMissing = "Add an email or a phone number.";
export const heardAboutMaxLength = 300;
export const smsConsentVersion = "v1";

function canonicalPhone(typed: string) {
	const digits = typed.replace(/\D/g, "");
	if (digits.length === 10) return `+1${digits}`;
	if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
	return "";
}

// A field left blank on the form arrives as an empty string and means not given.
const optional = <T extends z.ZodType>(field: T) =>
	z.preprocess(
		(value) => (typeof value === "string" ? value.trim() || undefined : value),
		field.optional(),
	);

const text = (max: number, message: string) => z.string().max(max, message);

export const inquiryInput = z
	.strictObject({
		name: z
			.string({ error: "Add your name." })
			.trim()
			.min(1, "Add your name.")
			.max(120, "Shorten your name to 120 characters."),
		email: optional(
			z
				.string()
				.max(254, "Check the email address.")
				.transform((value) => value.toLowerCase())
				.pipe(z.string().regex(emailShape, "Check the email address.")),
		),
		phone: optional(
			z
				.string()
				.transform(canonicalPhone)
				.pipe(z.string().regex(phoneShape, "Check the phone number.")),
		),
		practice_name: optional(
			text(120, "Shorten the practice name to 120 characters."),
		),
		city: optional(text(80, "Shorten the city to 80 characters.")),
		timing: optional(
			z.enum(Object.keys(leaseTimings) as [keyof typeof leaseTimings], {
				message: "Choose when your lease ends.",
			}),
		),
		note: optional(text(2000, "Shorten the note to 2,000 characters.")),
		heard_about: optional(
			text(
				heardAboutMaxLength,
				`Shorten your answer to ${heardAboutMaxLength} characters.`,
			),
		),
		sms_opt_in: z
			.literal(smsConsentVersion, "Check the text message consent box again.")
			.optional(),
	})
	.refine((form) => form.email || form.phone, {
		message: contactMissing,
		path: ["email"],
	});

export type InquiryInput = z.infer<typeof inquiryInput>;
export type InquiryField = keyof z.input<typeof inquiryInput>;
