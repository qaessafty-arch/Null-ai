import { test as base, expect, type APIRequestContext } from "@playwright/test";
import { E2E } from "../playwright.config.ts";

export { expect, E2E };

/** Calls the NULL API the same way the UI does: bearer token in a header. */
export async function api(request: APIRequestContext, method: "GET" | "POST" | "PUT" | "DELETE", p: string, data?: unknown) {
  const res = await request.fetch(`${E2E.server}${p}`, { method, headers: { authorization: `Bearer ${E2E.token}` }, ...(data !== undefined ? { data } : {}) });
  return { status: res.status(), body: res.headers()["content-type"]?.includes("json") ? await res.json() : await res.text() };
}

/** A page that already knows where its server is (as if the user filled in the connect form once). */
export const test = base.extend<{ connected: void; consoleErrors: string[] }>({
  consoleErrors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("pageerror", (e) => errors.push(e.message));
    await use(errors);
  },
  connected: async ({ page, request }, use) => {
    await api(request, "POST", "/api/system/resume");
    await page.addInitScript((c) => localStorage.setItem("null.connection", JSON.stringify(c)), { url: E2E.server, token: E2E.token });
    await use();
  },
});
