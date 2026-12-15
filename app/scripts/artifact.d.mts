export function artifactInputFingerprint(root: string): Promise<string>;
export function buildArtifact(options: { root: string; outDir: string; commit?: string }): Promise<{
  archive: Buffer;
  archiveSha256: string;
  manifest: {
    schema: "doctorcre-static-artifact.v1";
    repository: string;
    source_commit: string;
    entrypoint: "workspace.html";
    route_contract: { path: string; schema: string; version: string; sha256: string };
    files: { path: string; bytes: number; sha256: string }[];
  };
}>;
