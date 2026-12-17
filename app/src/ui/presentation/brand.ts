import { z } from "zod";
import { dom } from "../dom.ts";

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const brandSchema = z.strictObject({
  name: z.string().trim().min(1).max(300),
  disclosure: z.string().trim().min(1).max(2400).optional(),
  primaryColor: color,
  accentColor: color,
  logoAssetId: z.uuid().optional(),
});
export type Brand = z.infer<typeof brandSchema>;

export function checkBrand(profile: unknown): Brand | undefined {
  return brandSchema.safeParse(profile).data;
}

export function applyBrand(root: HTMLElement, brand: Brand | undefined) {
  root.removeAttribute("style");
  if (!brand) return;
  root.style.setProperty("--website-brand", brand.primaryColor);
  root.style.setProperty("--website-brand-accent", brand.accentColor);
}

export function brandMark(document: Document, brand: Brand | undefined, assets: ReadonlyMap<string, string>) {
  if (!brand) return null;
  const { el } = dom(document);
  const logo = brand.logoAssetId && assets.get(brand.logoAssetId);
  return el(
    "div",
    { class: "website-brand" },
    logo ? el("img", { src: logo, alt: brand.name }) : el("span", null, brand.name),
  );
}
