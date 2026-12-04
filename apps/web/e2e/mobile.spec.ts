import { api, E2E, expect, test } from "./fixtures.ts";

test.beforeEach(({ connected }) => connected);

const overflow = (page: import("@playwright/test").Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("phone layout uses the bottom bar and never scrolls sideways", async ({ page, request }) => {
  // Long, unbreakable content (a file path in a pending action) must not widen the page:
  // horizontal overflow makes mobile browsers zoom out and breaks the fixed bottom bar.
  const perms = await api(request, "GET", "/api/settings/permissions");
  await api(request, "PUT", "/api/settings/permissions", { ...perms.body, allowedRoots: [E2E.root] });
  await request.fetch(`${E2E.server}/api/chat`, { method: "POST", headers: { authorization: `Bearer ${E2E.token}` }, data: { message: "read the file", toolsEnabled: true } });

  await page.goto("/");
  await expect(page.getByText("Needs you")).toBeVisible();
  const bottom = page.locator("nav.bottom");
  await expect(bottom).toBeVisible();
  await expect(page.locator("nav.rail")).toBeHidden();
  await expect(page.getByRole("button", { name: "Emergency stop" })).toBeInViewport();
  expect(await overflow(page)).toBeLessThanOrEqual(0);

  await bottom.getByRole("link", { name: "Assistant" }).click({ timeout: 5000 });
  await expect(page.getByLabel("Message")).toBeVisible();
  expect(await overflow(page)).toBeLessThanOrEqual(0);

  // Conversation history is reachable on phones through the History panel.
  await page.getByRole("button", { name: "History" }).click({ timeout: 5000 });
  const history = page.getByRole("complementary", { name: "Conversations" });
  await expect(history).toBeVisible();
  await expect(history.getByRole("link").first()).toBeVisible();
  await history.getByRole("link").first().click({ timeout: 5000 });
  await expect(history).toBeHidden();
  await expect(page.getByRole("article", { name: "You" }).first()).toBeVisible();

  await bottom.getByRole("button", { name: "More sections" }).click({ timeout: 5000 });
  await page.getByRole("link", { name: /System/ }).click({ timeout: 5000 });
  await expect(page.getByRole("heading", { level: 1, name: "System" })).toBeVisible();
  expect(await overflow(page)).toBeLessThanOrEqual(0);
});
