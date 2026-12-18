export type PipelineColumn = Readonly<{
  slug: string;
  value: string;
  label: string;
}>;

export declare const COLUMNS: readonly PipelineColumn[];
export declare function columnByValue(value: unknown): PipelineColumn | null;
export declare function dealName(value: unknown): string;
export declare function noteText(value: unknown): string;
