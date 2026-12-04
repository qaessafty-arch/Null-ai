import { mkdirSync } from "node:fs";
import path from "node:path";
import { ModelRouter, createProvider } from "@null/ai";
import { WorkflowEngine } from "@null/automation";
import { ActionEngine, EventBus, Logger, PermissionManager, ToolRegistry, type ToolDefinition } from "@null/core";
import { SqliteStore } from "@null/memory/sqlite";
import { PermissionSettings, Preferences, ProviderConfig, type ProviderInput } from "@null/shared";
import { SystemMonitor, createDefaultTools } from "@null/tools";
import type { ServerConfig } from "./config.ts";
import { Vault, ensureSecretFile } from "./vault.ts";

const PROVIDERS_KEY = "providers";
const PERMISSIONS_KEY = "permissions";
const PREFERENCES_KEY = "preferences";

/** Everything the server needs, wired once. Routes receive this, never globals. */
export class NullContext {
  readonly bus = new EventBus();
  readonly log: Logger;
  readonly store: SqliteStore;
  readonly vault: Vault;
  readonly registry = new ToolRegistry();
  readonly permissions: PermissionManager;
  readonly actions: ActionEngine;
  readonly router: ModelRouter;
  readonly workflows: WorkflowEngine;
  readonly monitor = new SystemMonitor();
  readonly apiToken: string;
  readonly chatControllers = new Set<AbortController>();
  private permissionCache: PermissionSettings;

  constructor(
    readonly config: ServerConfig,
    opts: { dbPath?: string; extraTools?: ToolDefinition<any, any>[]; fetch?: typeof fetch } = {},
  ) {
    mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    this.log = new Logger({ bus: this.bus, level: process.env.NULL_LOG_LEVEL === "debug" ? "debug" : "info" });
    this.store = new SqliteStore(opts.dbPath ?? path.join(config.dataDir, "null.db"));
    this.vault = new Vault(this.store, config.masterKey ?? ensureSecretFile(path.join(config.dataDir, "master.key")));
    this.apiToken = config.apiToken ?? ensureSecretFile(path.join(config.dataDir, "api-token"));

    this.permissionCache = PermissionSettings.parse(this.store.getSetting(PERMISSIONS_KEY, {}));
    this.permissions = new PermissionManager(() => this.permissionCache);
    for (const t of [...createDefaultTools({ trashDir: path.join(config.dataDir, "trash"), monitor: this.monitor }), ...(opts.extraTools ?? [])]) this.registry.register(t);
    this.actions = new ActionEngine({ registry: this.registry, permissions: this.permissions, bus: this.bus, log: this.log.child("actions") });

    this.router = new ModelRouter((r, d) => this.store.recordUsage(r.providerId, r.model, d));
    this.fetchImpl = opts.fetch;
    this.reloadProviders();

    this.workflows = new WorkflowEngine({
      actions: this.actions,
      registry: this.registry,
      bus: this.bus,
      log: this.log.child("workflows"),
      onRunUpdate: (run) => this.store.saveRun(run),
    });
    this.workflows.schedule(this.store.listWorkflows());

    this.bus.on("audit", (e) => this.store.appendAudit(e));
    this.bus.on("halted", () => {
      for (const c of this.chatControllers) c.abort();
    });
  }

  private fetchImpl: typeof fetch | undefined;

  /* ── providers ── */

  providerConfigs(): ProviderConfig[] {
    const stored = this.store.getSetting<ProviderInput[] | null>(PROVIDERS_KEY, null);
    const list = stored ?? [
      { id: "ollama", kind: "ollama", name: "Ollama (local)", baseUrl: this.config.ollamaUrl, enabled: true, local: true, timeoutMs: 120_000 },
    ];
    return list.map((p) => ProviderConfig.parse({ ...p, hasApiKey: this.vault.has(`provider:${p.id}`) }));
  }

  saveProviders(list: ProviderInput[]) {
    this.store.setSetting(PROVIDERS_KEY, list);
    this.reloadProviders();
  }

  reloadProviders() {
    this.router.setProviders(
      this.providerConfigs().map((c) =>
        createProvider(c, {
          getApiKey: () => this.vault.get(`provider:${c.id}`),
          ...(this.fetchImpl ? { fetch: this.fetchImpl } : {}),
        }),
      ),
    );
  }

  /* ── settings ── */

  permissionSettings(): PermissionSettings {
    return this.permissionCache;
  }

  setPermissions(p: PermissionSettings) {
    this.permissionCache = PermissionSettings.parse(p);
    this.store.setSetting(PERMISSIONS_KEY, this.permissionCache);
  }

  preferences(): Preferences {
    return Preferences.parse(this.store.getSetting(PREFERENCES_KEY, {}));
  }

  setPreferences(p: Preferences) {
    this.store.setSetting(PREFERENCES_KEY, Preferences.parse(p));
  }

  close() {
    this.workflows.stop();
    for (const c of this.chatControllers) c.abort();
    this.store.close();
  }
}
