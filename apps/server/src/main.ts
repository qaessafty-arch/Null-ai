import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const config = loadConfig();
const { app, ctx } = await buildApp(config, { logger: process.env.NULL_HTTP_LOG === "1" });

try {
  await app.listen({ host: config.host, port: config.port });
} catch (err) {
  console.error(`NULL server failed to start: ${(err as Error).message}`);
  process.exit(1);
}

const tokenHint = config.apiToken ? "from NULL_API_TOKEN" : `${config.dataDir}/api-token`;
console.log(`NULL server listening on http://${config.host}:${config.port}`);
console.log(`API token: ${tokenHint}`);
if (config.host !== "127.0.0.1" && config.host !== "localhost") {
  console.warn("WARNING: listening beyond localhost. Put NULL behind TLS and keep the API token secret.");
}
ctx.router.refreshHealth().catch(() => {});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    app.close().finally(() => process.exit(0));
  });
}
