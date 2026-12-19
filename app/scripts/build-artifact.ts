import { fileURLToPath } from "node:url";
import { runCli } from "./artifact.ts";

await runCli(fileURLToPath(new URL("../", import.meta.url)));
