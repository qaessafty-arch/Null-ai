import { describe, expect, it } from "vitest";
import { detectSecrets, getPath, newId, redactSecrets, sleep } from "./util.ts";
import { ChatRequest, PermissionSettings, WorkflowInput } from "./schemas.ts";

describe("secrets", () => {
  it("detects common credential formats", () => {
    expect(detectSecrets("my key is sk-proj-abcdefghijklmnopqrstuvwxyz123")).toContain("openai-key");
    expect(detectSecrets("ghp_abcdefghijklmnopqrstuvwxyz0123456789")).toContain("github-token");
    expect(detectSecrets("AKIAABCDEFGHIJKLMNOP")).toContain("aws-access-key");
    expect(detectSecrets("password: hunter22")).toContain("password-assignment");
    expect(detectSecrets("-----BEGIN OPENSSH PRIVATE KEY-----")).toContain("private-key");
  });
  it("does not flag ordinary text", () => {
    expect(detectSecrets("I prefer dark mode and TypeScript")).toEqual([]);
  });
  it("redacts every occurrence", () => {
    const out = redactSecrets("a sk-abcdefghijklmnopqrstuvwx b sk-zyxwvutsrqponmlkjihgfedc");
    expect(out).not.toContain("sk-abc");
    expect(out.match(/redacted:openai-key/g)).toHaveLength(2);
  });
});

describe("getPath", () => {
  it("reads nested values and blocks prototype access", () => {
    expect(getPath({ a: { b: [1, { c: 2 }] } }, "a.b.1.c")).toBe(2);
    expect(getPath({ a: 1 }, "")).toEqual({ a: 1 });
    expect(getPath({}, "__proto__.polluted")).toBeUndefined();
    expect(getPath({ a: null }, "a.b")).toBeUndefined();
  });
});

describe("misc", () => {
  it("creates unique prefixed ids", () => {
    const a = newId("act");
    expect(a).toMatch(/^act_[0-9a-f]{24}$/);
    expect(a).not.toBe(newId("act"));
  });
  it("sleep can be aborted", async () => {
    const c = new AbortController();
    const p = sleep(10_000, c.signal);
    c.abort(new Error("stop"));
    await expect(p).rejects.toThrow("stop");
  });
});

describe("schemas", () => {
  it("applies chat request defaults and limits", () => {
    expect(ChatRequest.parse({ message: "hi" }).toolsEnabled).toBe(false);
    expect(() => ChatRequest.parse({ message: "" })).toThrow();
    expect(ChatRequest.parse({ actionResults: ["act_1"] }).message).toBe("");
  });
  it("defaults permissions to the safest values", () => {
    const p = PermissionSettings.parse({});
    expect(p).toMatchObject({ allowedRoots: [], autoApproveReads: false, gitWritesEnabled: false, elevatedEnabled: false });
  });
  it("validates workflow step ids", () => {
    expect(() =>
      WorkflowInput.parse({ name: "x", trigger: { type: "manual" }, steps: [{ id: "BAD ID", type: "delay", name: "d", ms: 1 }] }),
    ).toThrow();
  });
});
