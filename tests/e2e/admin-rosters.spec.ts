import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

import type { BrowserTestState } from "./support/seed";

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");

const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;

// The Official Roster page writes through the CSRF-protected POST /api/rosters.
// An ADMIN save must reach the server with the Session CSRF token and persist.
test("Official Roster save persists an ADMIN roster change", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addCookies([
    {
      name: state.cookieName,
      value: state.users.admin.token,
      url: state.baseURL,
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ]);
  try {
    const page = await context.newPage();
    await page.goto("/rosters");
    await expect(page.getByRole("heading", { name: "Official Roster", exact: true })).toBeVisible();

    // The page auto-loads the first tournament's pairings; let that settle so
    // a late response cannot replace the selected tournament's pairing list.
    const choosePairing = async () => {
      await page.waitForLoadState("networkidle");
      const selects = page.locator("main select");
      await selects.nth(0).selectOption(state.tournament.id);
      await expect(selects.nth(1).locator(`option[value="${state.pairing.id}"]`)).toHaveCount(1);
      await selects.nth(1).selectOption(state.pairing.id);
      await page.waitForLoadState("networkidle");
    };
    await choosePairing();
    const form = page.locator("form");
    const closing = form.locator("select").last();
    await expect(closing.locator("option", { hasText: "Browser Test Student" })).toHaveCount(1);

    await closing.selectOption({ label: "Browser Test Student" });
    const saveResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/rosters") &&
        response.request().method() === "POST"
    );
    await form.getByRole("button", { name: "Save Official Roster" }).click();
    const response = await saveResponse;
    const feedback = form.getByRole("status");
    await expect(feedback).not.toBeEmpty();
    expect({
      status: response.status(),
      message: await feedback.textContent(),
      csrfHeaderSent: Boolean(response.request().headers()["x-numt-csrf"]),
    }).toEqual({
      status: 200,
      message: "Saved 2 roster assignments.",
      csrfHeaderSent: true,
    });

    const memberId = await closing
      .locator("option", { hasText: "Browser Test Student" })
      .getAttribute("value");
    expect(memberId).toBeTruthy();
    const persisted = await context.request.get(
      `/api/rosters?pairingId=${state.pairing.id}&teamId=${state.teams.prosecution.id}&side=P`
    );
    expect(persisted.status()).toBe(200);
    const rows = (await persisted.json()) as Array<{ role: string; memberId: string }>;
    expect(rows.map(({ role, memberId: id }) => `${role}:${id === memberId}`).sort()).toEqual([
      "closing:true",
      "opening:true",
    ]);
    await page.reload();
    await choosePairing();
    await expect(page.locator("form select").last()).toHaveValue(memberId ?? "missing");
  } finally {
    await context.close();
  }
});

// A late saved-roster response for a previously selected pairing must not
// replace the form for the selected pairing (saving would write it there).
test("Official Roster ignores a late roster response for a superseded pairing", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addCookies([
    {
      name: state.cookieName,
      value: state.users.admin.token,
      url: state.baseURL,
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ]);
  try {
    const page = await context.newPage();
    await page.route(/\/api\/rosters\?/, async (route) => {
      const pairingId = new URL(route.request().url()).searchParams.get("pairingId");
      if (pairingId !== state.pairing.id) {
        await new Promise((resolve) => setTimeout(resolve, 2500));
      }
      await route.continue();
    });
    await page.goto("/rosters");
    await page.waitForLoadState("networkidle");
    const selects = page.locator("main select");
    await selects.nth(0).selectOption(state.tournament.id);
    await expect(selects.nth(1).locator(`option[value="${state.pairing.id}"]`)).toHaveCount(1);
    await selects.nth(1).selectOption(state.pairing.id);
    // Opening is the first roster selector inside the form.
    const opening = page.locator("form select").first();
    await expect(opening.locator("option", { hasText: "Browser Test Student" })).toHaveCount(1);
    await page.waitForLoadState("networkidle");
    // Visit another pairing (its roster response is delayed), then return
    // before that response arrives.
    await selects.nth(1).selectOption(state.additionalPairing.id);
    await selects.nth(1).selectOption(state.pairing.id);
    const memberId = await opening
      .locator("option", { hasText: "Browser Test Student" })
      .getAttribute("value");
    await expect(opening).toHaveValue(memberId ?? "missing");
    await page.waitForTimeout(3500);
    await expect(selects.nth(1)).toHaveValue(state.pairing.id);
    await expect(opening).toHaveValue(memberId ?? "missing");
  } finally {
    await context.close();
  }
});
