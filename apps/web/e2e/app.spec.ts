import { api, E2E, expect, test } from "./fixtures.ts";

const SECTIONS = ["Home", "Assistant", "Projects", "Files", "Automations", "Terminal", "Models", "Memory", "Activity", "System", "Settings"];

test.describe("without a server", () => {
  test("home works offline and server sections ask to connect", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/Good|Working late/);
    await expect(page.getByPlaceholder("What should NULL do?")).toBeDisabled();
    await page.goto("/#/assistant");
    await expect(page.getByRole("heading", { name: "Connect to your NULL server" })).toBeVisible();
  });

  test("a wrong token is rejected and nothing is stored", async ({ page }) => {
    await page.goto("/#/assistant");
    await page.getByLabel("Server address").fill(E2E.server);
    await page.getByLabel("API token").fill("definitely-not-the-token");
    await page.getByRole("button", { name: "Connect" }).click();
    await expect(page.getByRole("alert").first()).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("null.connection"))).toBeNull();
  });

  test("a token pasted with a stray character is explained, not reported as an offline server", async ({ page }) => {
    await page.goto("/#/assistant");
    await page.getByLabel("Server address").fill(E2E.server);
    await page.getByLabel("API token").fill(`${E2E.token}\u200b`);
    await page.getByRole("button", { name: "Connect" }).click();
    await expect(page.getByRole("alert").first()).toContainText("characters that aren't part of it");
  });

  test("a running server that refuses the page's origin is explained", async ({ page }) => {
    await page.goto("/#/assistant");
    await page.route("**/api/info", (route) => route.abort("failed"));
    await page.getByLabel("Server address").fill(E2E.server);
    await page.getByLabel("API token").fill(E2E.token);
    await page.getByRole("button", { name: "Connect" }).click();
    // The page probes the server (up to 3 s) before explaining, so allow more than the default wait.
    await expect(page.getByRole("alert").first()).toContainText("the browser blocked the request", { timeout: 15_000 });
  });

  test("the connect form connects with the right token", async ({ page }) => {
    await page.goto("/#/assistant");
    await page.getByLabel("Server address").fill(E2E.server);
    await page.getByLabel("API token").fill(E2E.token);
    await page.getByRole("button", { name: "Connect" }).click();
    await expect(page.getByLabel("Message")).toBeVisible();
  });
});

test.describe("connected", () => {
  test.beforeEach(({ connected }) => connected);

  test("every section renders without errors", async ({ page, consoleErrors }) => {
    await page.goto("/");
    await expect(page.getByText("Connected")).toBeVisible();
    for (const name of SECTIONS) {
      await page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name, exact: true }).click();
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    }
    expect(consoleErrors).toEqual([]);
  });

  test("home shows real providers and machine stats", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByText("e2e-model:3b").or(page.getByText("1 model"))).toBeVisible();
    await expect(page.getByText(/Memory/).first()).toBeVisible();
  });

  test("provider presets validate input before anything is saved", async ({ page }) => {
    await page.goto("/#/models");
    await page.getByRole("button", { name: "Add provider" }).click();
    await page.getByRole("listitem").filter({ hasText: "Cloudflare" }).click();
    await page.getByLabel("Cloudflare account ID").fill("not-an-account");
    await page.getByLabel("API token with Workers AI permission").fill("token-12345678");
    await page.getByRole("button", { name: "Connect Cloudflare Workers AI" }).click();
    await expect(page.getByText("The Cloudflare account ID is 32 letters and digits")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Default profile" })).toBeVisible();
    await expect(page.locator(".provider", { hasText: "Cloudflare" })).toHaveCount(0);
  });

  test("the theme can be changed in Settings, persists across reloads, and brings its background", async ({ page }) => {
    await page.goto("/#/settings");
    await page.locator(".theme-card", { hasText: "Brutalist" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "brutal");
    await expect(page.locator(".fx-canvas")).toHaveCount(1);
    await page.locator(".accent-swatch", { hasText: "Mint" }).click();
    await page.locator(".theme-card", { hasText: "Editorial" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "editorial");
    await expect(page.locator(".fx-canvas")).toHaveCount(0);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "editorial");
    await page.locator(".theme-card", { hasText: "NULL" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "null");
  });

  test("chat streams a reply and is saved to history", async ({ page }) => {
    await page.goto("/#/assistant");
    await page.getByLabel("Message").fill("Hello NULL");
    await page.getByLabel("Message").press("Enter");
    await expect(page.getByRole("article", { name: "NULL" }).last()).toContainText("NULL is online. Streaming works.");
    await expect(page.getByRole("complementary", { name: "Conversations" })).toContainText("Hello NULL");
  });

  test("with no model available, the reply explains why instead of staying empty", async ({ page, request }) => {
    const providers = (await api(request, "GET", "/api/providers")).body as Array<Record<string, unknown>>;
    const { health: _h, hasApiKey: _k, ...ollama } = providers.find((p) => p.id === "ollama")!;
    await api(request, "PUT", "/api/providers/ollama", { ...ollama, enabled: false });
    try {
      await page.goto("/#/assistant");
      await page.getByLabel("Message").fill("Anyone there?");
      await page.getByLabel("Message").press("Enter");
      await expect(page.getByRole("article", { name: "NULL" }).last().getByRole("alert")).toContainText("No AI provider is online");
      await page.waitForTimeout(800); // the conversation id arrives after the stream ends; the error must survive it
      await expect(page.getByRole("article", { name: "NULL" }).last().getByRole("alert")).toContainText("No AI provider is online");
    } finally {
      await api(request, "PUT", "/api/providers/ollama", { ...ollama, enabled: true });
    }
  });

  test("a model tool call waits for approval, runs, and feeds back", async ({ page, request }) => {
    const perms = await api(request, "GET", "/api/settings/permissions");
    await api(request, "PUT", "/api/settings/permissions", { ...perms.body, allowedRoots: [E2E.root], autoApproveReads: false });

    await page.goto("/#/assistant");
    await page.getByLabel("Message").fill("Please read the file");
    await page.getByLabel("Message").press("Enter");
    const card = page.locator(".action-card").last();
    await expect(card).toContainText("Waiting for you");
    await expect(card).toContainText("fs.read");

    // nothing ran yet: the audit trail has a proposal but no execution
    const before = await api(request, "GET", "/api/actions");
    expect(JSON.stringify(before.body)).toContain('"status":"pending"');

    await card.getByRole("button", { name: "Approve and run" }).click();
    await expect(card).toContainText("succeeded");
    await page.getByRole("button", { name: "Continue with results" }).click();
    await expect(page.getByRole("article", { name: "NULL" }).last()).toContainText("The file contains: hello from e2e.");
  });

  test("a model tool call outside allowed folders is denied", async ({ page, request }) => {
    const perms = await api(request, "GET", "/api/settings/permissions");
    await api(request, "PUT", "/api/settings/permissions", { ...perms.body, allowedRoots: [] });
    await page.goto("/#/assistant");
    await page.getByLabel("Message").fill("read it");
    await page.getByLabel("Message").press("Enter");
    const card = page.locator(".action-card").last();
    await expect(card).toContainText("denied");
    await expect(card.getByRole("button", { name: "Approve and run" })).toHaveCount(0);
  });

  test("emergency stop halts everything until resumed", async ({ page, request }) => {
    await page.goto("/#/assistant");
    await page.getByRole("button", { name: "Emergency stop" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Emergency stop is active" })).toBeVisible();
    await expect(page.getByLabel("Message")).toBeDisabled();
    const proposed = await api(request, "POST", "/api/actions", { toolId: "system.info", input: {} });
    expect(proposed.status).toBe(423);

    await page.getByRole("button", { name: "Resume" }).click();
    await expect(page.getByText("Emergency stop is active")).toHaveCount(0);
    await expect(page.getByLabel("Message")).toBeEnabled();
  });
});

test.describe("API security", () => {
  test("requests without the token are refused", async ({ request }) => {
    expect((await request.get(`${E2E.server}/api/info`)).status()).toBe(401);
    expect((await request.get(`${E2E.server}/api/health`)).status()).toBe(200);
  });

  test("other origins are not allowed by CORS", async ({ request }) => {
    const res = await request.fetch(`${E2E.server}/api/info`, { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "GET" } });
    expect(res.headers()["access-control-allow-origin"]).toBeUndefined();
  });
});
