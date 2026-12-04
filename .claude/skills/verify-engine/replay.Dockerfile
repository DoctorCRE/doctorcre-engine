FROM node:26.12.1-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python-is-python3 \
    && apt-get clean \
    && find /var/lib/apt/lists -type f -delete

WORKDIR /opt/doctorcre
COPY package.json package-lock.json ./
COPY app/package.json app/package-lock.json ./app/
RUN npm ci && npm --prefix app ci && chmod -R a+rX /opt/doctorcre

COPY --chmod=644 <<'EOF' /opt/doctorcre/replay-loader.mjs
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

const candidate = pathToFileURL(process.env.REPLAY_CANDIDATE + "/").href;
const engine = new URL("./package.json", import.meta.url).href;
const app = new URL("./app/package.json", import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!context.parentURL?.startsWith(candidate) || /^[./#]|:/.test(specifier)) {
      return nextResolve(specifier, context);
    }
    const fromApp = context.parentURL.startsWith(candidate + "app/");
    const [first, second] = fromApp ? [app, engine] : [engine, app];
    try {
      return nextResolve(specifier, { ...context, parentURL: first });
    } catch (error) {
      if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
      return nextResolve(specifier, { ...context, parentURL: second });
    }
  },
});
EOF
