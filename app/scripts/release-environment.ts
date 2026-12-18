// Build subprocesses receive process settings, never inherited deploy/auth keys.
export function credentialFreeEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const names = [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "LC_ALL",
    "TMPDIR",
    "SHELL",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "PLAYWRIGHT_BROWSERS_PATH",
  ];
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = source[name];
      return typeof value === "string" ? [[name, value]] : [];
    }),
  );
}
