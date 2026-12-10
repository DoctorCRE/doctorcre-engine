import { z } from "zod";

export const docText = z
	.string()
	.trim()
	.min(1)
	.max(4000)
	.refine((value) => value.isWellFormed() && !value.includes("\0"));

export const containing = (value: string) =>
	`%${value.replace(/[\\%_]/g, "\\$&")}%`;
