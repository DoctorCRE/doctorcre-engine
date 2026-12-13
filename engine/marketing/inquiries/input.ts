import { z } from "zod";

// The `email_address` and `phone_number` domains in schema/next.sql.
const emailShape =
	/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z]$/;
const phoneShape = /^\+(1[2-9][0-9]{2}[2-9][0-9]{6}|[2-9][0-9]{6,14})$/;

export const leaseTimings = {
	within_12_months: "Within 12 months",
	twelve_to_24_months: "12–24 months",
	twenty_four_to_48_months: "24–48 months",
	over_48_months: "More than 48 months",
	not_sure: "Not sure",
} as const;

export const practiceTypes = {
	dental: "Dental",
	medical: "Medical / Physician",
	veterinary: "Veterinary",
	optometry: "Optometry",
	physical_therapy: "Physical therapy",
	other: "Other",
};

export const contactMissing = "Add an email or a phone number.";
const checklistEmailMissing =
	"Add an email address so we can send the checklist.";
export const isChecklist = (offer: string | undefined) =>
	offer === "lease_checklist";
export const heardAboutMaxLength = 300;
export const smsConsentVersion = "v1";
export const briefOptInValue = "yes";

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

const inquiryFields = z.strictObject({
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
	practice_type: optional(
		z.custom<keyof typeof practiceTypes>(
			(value) =>
				typeof value === "string" && Object.hasOwn(practiceTypes, value),
			"Choose a practice type.",
		),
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
	brief_opt_in: z
		.literal(briefOptInValue, "Check the brief consent box again.")
		.optional(),
});

const checklistFields = inquiryFields.extend({
	sms_opt_in: z
		.unknown()
		.transform(() => undefined)
		.optional(),
});

export const inquiryInput = (offer?: string) =>
	isChecklist(offer)
		? checklistFields.refine((form) => Boolean(form.email), {
				message: checklistEmailMissing,
				path: ["email"],
			})
		: inquiryFields
				.refine((form) => Boolean(form.email || form.phone), {
					message: contactMissing,
					path: ["email"],
				})
				.refine((form) => !form.sms_opt_in || Boolean(form.phone), {
					message: "Add a phone number or uncheck text message consent.",
					path: ["phone"],
				});

export type InquiryInput = z.infer<typeof inquiryFields>;
export type InquiryField = keyof z.input<typeof inquiryFields>;
