export function loadFixtureAssets(options: {
  root: string;
  manifest: Map<string, string>;
  limits?: { bytes?: number; entries?: number };
}): Promise<Map<string, { body: Buffer; contentType: string }>>;
