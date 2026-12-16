import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";

const {
  verifyArtifact,
}: {
  verifyArtifact(archive: Buffer, digest: string): Promise<Pick<Awaited<ReturnType<typeof buildArtifact>>, "manifest">>;
} = await import(import.meta.resolve("../scripts/artifact.mjs"));
let pages: Promise<Set<string>> | undefined;
export async function hasArtifactPage(page: string) {
  pages ||= (async () => {
    const outDir = await temporaryDirectory("doctorcre-page-fixture-");
    try {
      const built = await buildArtifact({
        root: fileURLToPath(new URL("../", import.meta.url)),
        outDir,
        commit: "1".repeat(40),
      });
      return new Set(
        (await verifyArtifact(built.archive, built.archiveSha256)).manifest.files.map((file) => file.path),
      );
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  })();
  return (await pages).has(page);
}
