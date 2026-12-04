import type { ToolDefinition } from "@null/core";
import { execTools } from "./exec-tools.ts";
import { filesystemTools } from "./fs-tools.ts";
import { gitTools } from "./git-tools.ts";
import { SystemMonitor } from "./system.ts";

export * from "./paths.ts";
export * from "./system.ts";
export * from "./proc.ts";
export { parseStatus } from "./git-tools.ts";

export function createDefaultTools(opts: { trashDir: string; monitor?: SystemMonitor }): ToolDefinition<any, any>[] {
  const monitor = opts.monitor ?? new SystemMonitor();
  return [...filesystemTools({ trashDir: opts.trashDir }), ...gitTools(), ...execTools(monitor)];
}
