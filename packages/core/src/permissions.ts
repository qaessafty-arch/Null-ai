import type { Actor, PermissionSettings, RiskLevel } from "@null/shared";
import type { ToolDefinition } from "./tool.ts";

export type Decision =
  | { decision: "deny"; risk: RiskLevel; reason: string }
  | { decision: "allow"; risk: RiskLevel; reason: string }
  | { decision: "ask"; risk: RiskLevel; reason: string; approvalsRequired: 1 | 2; typedConfirmation: boolean };

/**
 * The permission manager decides whether a validated proposal may run.
 * It is pure: same tool + input + settings → same decision. Easy to test, easy to audit.
 */
export class PermissionManager {
  constructor(private getSettings: () => PermissionSettings) {}

  settings(): PermissionSettings {
    return this.getSettings();
  }

  async evaluate(tool: ToolDefinition<any, any>, input: unknown, requestedBy: Actor): Promise<Decision> {
    const settings = this.getSettings();
    const risk: RiskLevel = typeof tool.risk === "function" ? tool.risk(input, settings) : tool.risk;

    if (risk === "elevated" && !settings.elevatedEnabled) {
      return { decision: "deny", risk, reason: "Elevated actions are disabled in Settings → Permissions." };
    }

    if (tool.checkScope) {
      const scope = await tool.checkScope(input, settings);
      if (!scope.ok) return { decision: "deny", risk, reason: scope.reason };
    }

    if (risk === "read") {
      if (requestedBy === "user") return { decision: "allow", risk, reason: "Read requested directly by the user." };
      if (settings.autoApproveReads) return { decision: "allow", risk, reason: "Auto-approve reads is enabled." };
      return { decision: "ask", risk, reason: "Read access needs approval.", approvalsRequired: 1, typedConfirmation: false };
    }
    if (risk === "write") {
      return { decision: "ask", risk, reason: "This action changes data on your system.", approvalsRequired: 1, typedConfirmation: false };
    }
    if (risk === "destructive") {
      return { decision: "ask", risk, reason: "This action can remove or overwrite data.", approvalsRequired: 1, typedConfirmation: true };
    }
    return { decision: "ask", risk, reason: "Elevated action: requires two confirmations.", approvalsRequired: 2, typedConfirmation: true };
  }
}
