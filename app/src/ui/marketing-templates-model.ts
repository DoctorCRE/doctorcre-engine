export const templateFormats = ["all", "document", "photo_set", "photo"] as const;
export const templateApprovals = ["all", "approved", "needs_first_approval"] as const;
export type TemplateFormat = (typeof templateFormats)[number];
export type TemplateApproval = (typeof templateApprovals)[number];

const pick = <T extends string>(options: readonly T[], fallback: T, value: string | null): T =>
  options.find((option) => option === value) ?? fallback;
export const templateFormat = (value: string | null) => pick(templateFormats, "all", value);
export const templateApproval = (value: string | null) => pick(templateApprovals, "all", value);

export function filterTemplates({
  templates,
  format,
  approval,
}: {
  templates: { id: string; format: string; is_approved: boolean }[];
  format: string | null;
  approval: string | null;
}): string[] {
  const wantedFormat = templateFormat(format);
  const wantedApproval = templateApproval(approval);
  return templates
    .filter(
      (template) =>
        (wantedFormat === "all" || template.format === wantedFormat) &&
        (wantedApproval === "all" || template.is_approved === (wantedApproval === "approved")),
    )
    .map(({ id }) => id);
}
