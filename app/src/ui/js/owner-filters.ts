export type OwnerFilter = Readonly<{
  value: "all" | "joe" | "dell";
  label: string;
}>;

export const OWNER_FILTERS: readonly OwnerFilter[] = Object.freeze([
  { value: "all", label: "All" },
  { value: "joe", label: "Joe" },
  { value: "dell", label: "Dell" },
]);
