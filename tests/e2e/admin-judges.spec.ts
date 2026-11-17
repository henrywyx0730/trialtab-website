import { readFileSync } from "node:fs";

import { expect, test, type Browser, type Route } from "@playwright/test";

import type { BrowserTestState } from "./support/seed";

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");

const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;

async function authenticatedContext(browser: Browser, token: string) {
  const context = await browser.newContext();
  await context.addCookies([
    {
      name: state.cookieName,
      value: token,
      url: state.baseURL,
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ]);
  return context;
}

for (const viewport of [
  { name: "desktop", width: 1440, height: 1000 },
  { name: "mobile", width: 390, height: 844 },
] as const) {
  test(`ADMIN Judge directory presents authoritative states on ${viewport.name}`, async ({
    browser,
  }) => {
    const context = await authenticatedContext(browser, state.users.admin.token);
    const page = await context.newPage();
    await page.setViewportSize(viewport);
    try {
      await page.goto(`/judges?tournamentId=${encodeURIComponent(state.tournament.id)}`);

      await expect(page.getByRole("heading", { name: "Judges", exact: true })).toBeVisible();
      const tournamentSelect = page.getByRole("combobox", {
        name: "Tournament",
        exact: true,
      });
      await expect(tournamentSelect).toHaveValue(state.tournament.id);
      await expect(
        tournamentSelect.locator("option:checked")
      ).toHaveText(state.tournament.name);
      await expect(
        page.getByRole("heading", { name: state.users.judgeA.name, level: 3 })
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: state.users.judgeB.name, level: 3 })
      ).toBeVisible();
      await expect(page.getByText("judge-a@example.test", { exact: true })).toBeVisible();
      await expect(page.getByText("judge-b@example.test", { exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Pending Judge" })).toBeVisible();
      await expect(page.getByText("pending-judge@example.test", { exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Legacy Judge" })).toBeVisible();
      await expect(page.getByText("legacy-contact@example.test", { exact: true })).toBeVisible();
      // Judges manages WHO may judge; per-round assignment lives in Pairings.
      await expect(page.getByRole("heading", { name: "Pairing assignments" })).toHaveCount(0);
      await expect(page.getByRole("combobox", { name: "Round" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Assign", exact: true })).toHaveCount(0);
      await expect(page.getByText("Foreign Judge")).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: `View in Pairings for ${state.users.judgeA.name}` })
      ).toHaveAttribute(
        "href",
        `/pairings?tournamentId=${encodeURIComponent(state.tournament.id)}`
      );

      const inviteButton = page.getByRole("button", { name: "Invite Judge" });
      await inviteButton.click();
      const invitation = page.getByRole("dialog", { name: "Invite Judge" });
      await expect(invitation).toBeVisible();
      await expect(invitation.getByLabel("Judge name")).toBeFocused();
      await expect(
        invitation.getByText(/must verify this email address/i)
      ).toBeVisible();
      await invitation.getByRole("button", { name: "Send invitation" }).click();
      await expect(invitation.getByText("Enter the Judge's name.")).toBeVisible();
      await expect(invitation.getByLabel("Judge name")).toHaveAttribute(
        "aria-invalid",
        "true"
      );
      await expect(invitation.getByLabel("Judge name")).toBeFocused();
      await invitation.getByLabel("Judge name").fill("Validation Judge");
      await invitation.getByLabel("Email address").fill("not-an-email");
      await invitation.getByRole("button", { name: "Send invitation" }).click();
      await expect(
        invitation.getByText("Enter a valid email address, such as judge@example.org.")
      ).toBeVisible();
      await expect(invitation.getByLabel("Email address")).toBeFocused();
      await page.screenshot({
        path: `/tmp/trialtab-admin-judges-invitation-${viewport.name}.png`,
        fullPage: true,
      });
      await invitation.getByRole("button", { name: "Cancel" }).click();
      await expect(invitation).toBeHidden();
      await expect(inviteButton).toBeFocused();

      const revokeAccess = page
        .getByRole("heading", { name: state.users.judgeA.name })
        .locator("xpath=ancestor::article")
        .getByRole("button", { name: "Revoke access" });
      await revokeAccess.click();
      const dialog = page.getByRole("dialog", { name: "Revoke Judge access?" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
      await page.screenshot({
        path: `/tmp/trialtab-admin-judges-confirmation-${viewport.name}.png`,
        fullPage: true,
      });
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();
      await expect(revokeAccess).toBeFocused();

      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth
        )
      ).toBe(false);
      await page.screenshot({
        path: `/tmp/trialtab-admin-judges-${viewport.name}.png`,
        fullPage: true,
      });
    } finally {
      await context.close();
    }
  });
}

test("Judge directory rejects wrong-role and foreign-tournament access", async ({
  browser,
}) => {
  const judgeContext = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await judgeContext.newPage();
    await page.goto(`/judges?tournamentId=${encodeURIComponent(state.tournament.id)}`);
    await expect(page.getByRole("heading", { name: "Admin access required" })).toBeVisible();
    await expect(page.getByText("judge-a@example.test")).toHaveCount(0);
  } finally {
    await judgeContext.close();
  }

  const adminContext = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await adminContext.newPage();
    await page.goto("/");
    const result = await page.evaluate(async (tournamentId) => {
      const response = await fetch(
        `/api/judges?tournamentId=${encodeURIComponent(tournamentId)}`,
        { cache: "no-store", credentials: "same-origin" }
      );
      return { status: response.status, body: await response.json() };
    }, state.foreign.tournament.id);
    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "FORBIDDEN" });
  } finally {
    await adminContext.close();
  }
});

test("the invitation dialog submits once, trims input, and keeps server errors in context", async ({
  browser,
}) => {
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    await page.goto(`/judges?tournamentId=${encodeURIComponent(state.tournament.id)}`);
    // Warm the Session/CSRF route used by every mutation so the dev server's
    // one-time compile reload cannot discard the open dialog mid-test.
    await page.evaluate(() =>
      fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin" })
    );
    await page.reload();
    await expect(page.getByRole("heading", { name: "Judge roster" })).toBeVisible();
    // The invitation POST is stubbed so this UI test creates no Judge records;
    // real invitation delivery is covered by zz-invitation-activation.spec.ts.
    const invitationBodies: unknown[] = [];
    let respondWithConflict = false;
    await page.route(
      (url) => url.pathname === "/api/judges",
      async (route) => {
        if (route.request().method() !== "POST") {
          await route.continue();
          return;
        }
        invitationBodies.push(route.request().postDataJSON());
        await new Promise((resolve) => setTimeout(resolve, 400));
        await route.fulfill(
          respondWithConflict
            ? {
                status: 409,
                contentType: "application/json",
                body: JSON.stringify({ error: "JUDGE_CONFLICT" }),
              }
            : {
                status: 201,
                contentType: "application/json",
                body: JSON.stringify({ created: true, deliveryAccepted: true }),
              }
        );
      }
    );

    const inviteButton = page.getByRole("button", { name: "Invite Judge" });
    await inviteButton.click();
    const invitation = page.getByRole("dialog", { name: "Invite Judge" });
    await invitation.getByLabel("Judge name").fill("  Dialog Invited Judge  ");
    await invitation.getByLabel("Email address").fill(" dialog-invited@example.test ");
    const submit = invitation.getByRole("button", { name: "Send invitation" });
    await submit.dblclick();
    await expect(
      invitation.getByRole("button", { name: "Sending invitation..." })
    ).toBeDisabled();
    await expect(
      page.getByText("Invitation sent to Dialog Invited Judge.", { exact: true })
    ).toBeVisible();
    await expect(invitation).toBeHidden();
    await expect(inviteButton).toBeFocused();
    expect(invitationBodies).toEqual([
      {
        tournamentId: state.tournament.id,
        name: "Dialog Invited Judge",
        email: "dialog-invited@example.test",
      },
    ]);

    respondWithConflict = true;
    await inviteButton.click();
    await expect(invitation.getByLabel("Judge name")).toHaveValue("");
    await invitation.getByLabel("Judge name").fill("Duplicate Judge");
    await invitation.getByLabel("Email address").fill("judge-a@example.test");
    await invitation.getByRole("button", { name: "Send invitation" }).click();
    await expect(
      invitation.getByRole("alert").filter({
        hasText: "That email is already associated with a Judge in this tournament.",
      })
    ).toBeVisible();
    await expect(invitation).toBeVisible();
    await expect(invitation.getByLabel("Email address")).toHaveValue(
      "judge-a@example.test"
    );
    await invitation.getByRole("button", { name: "Cancel" }).click();
    await expect(invitation).toBeHidden();
    expect(invitationBodies).toHaveLength(2);
  } finally {
    await context.close();
  }
});

test("Judges and Pairings present loading, empty, and unavailable states", async ({
  browser,
}) => {
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 1000 });
    const judgesDirectory = (url: URL) => url.pathname === "/api/judges";

    // Stubbed directory responses only; no records are created or changed.
    let releaseDirectory: () => void = () => {};
    const directoryGate = new Promise<void>((resolve) => {
      releaseDirectory = resolve;
    });
    const emptyDirectory = async (route: Route) => {
      if (route.request().method() !== "GET") return route.continue();
      await directoryGate;
      await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    };
    await page.route(judgesDirectory, emptyDirectory);
    await page.goto(`/judges?tournamentId=${encodeURIComponent(state.tournament.id)}`);
    await expect(
      page.getByRole("status").filter({ hasText: "Loading Judge roster..." })
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Invite Judge" })).toBeDisabled();
    await page.screenshot({ path: "/tmp/trialtab-admin-judges-loading-desktop.png" });
    releaseDirectory();

    await expect(page.getByRole("heading", { name: "No Judges yet" })).toBeVisible();
    const inviteFirst = page.getByRole("button", { name: "Invite the first Judge" });
    await inviteFirst.click();
    const invitation = page.getByRole("dialog", { name: "Invite Judge" });
    await expect(invitation).toBeVisible();
    await invitation.getByRole("button", { name: "Cancel" }).click();
    await expect(invitation).toBeHidden();
    await expect(inviteFirst).toBeFocused();
    for (const viewport of [
      { name: "desktop", width: 1440, height: 1000 },
      { name: "mobile", width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await page.screenshot({
        path: `/tmp/trialtab-admin-judges-empty-${viewport.name}.png`,
        fullPage: true,
      });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.unroute(judgesDirectory, emptyDirectory);

    const unavailableDirectory = async (route: Route) => {
      if (route.request().method() !== "GET") return route.continue();
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "UNAVAILABLE" }),
      });
    };
    await page.route(judgesDirectory, unavailableDirectory);
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Judge roster unavailable" })
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await page.screenshot({
      path: "/tmp/trialtab-admin-judges-unavailable-desktop.png",
      fullPage: true,
    });

    await page.goto(`/pairings?tournamentId=${encodeURIComponent(state.tournament.id)}`);
    await expect(
      page.getByRole("alert").filter({ hasText: "could not load Judge assignments" })
    ).toBeVisible();
    await expect(page.getByText("Team 101 · Prosecution Academy").first()).toBeVisible();
    await expect(page.getByText("Judge assignments are unavailable.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(1);
    for (const viewport of [
      { name: "desktop", width: 1440, height: 1000 },
      { name: "mobile", width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth
        )
      ).toBe(false);
      await page.screenshot({
        path: `/tmp/trialtab-pairings-judges-unavailable-${viewport.name}.png`,
        fullPage: true,
      });
    }
  } finally {
    await context.close();
  }
});

for (const viewport of [
  { name: "desktop", width: 1440, height: 1000 },
  { name: "mobile", width: 390, height: 844 },
] as const) {
  test(`Judges returns to the tournament's Dashboard from a left-aligned back link on ${viewport.name}`, async ({
    browser,
  }) => {
    const context = await authenticatedContext(browser, state.users.admin.token);
    try {
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      const tournamentId = state.tournament.id;
      const dashboardHref = `/admin?tournamentId=${encodeURIComponent(tournamentId)}`;
      await page.goto(`/judges?tournamentId=${encodeURIComponent(tournamentId)}`);
      const heading = page.getByRole("heading", { name: "Judges", exact: true });
      await expect(heading).toBeVisible();

      const backLink = page.getByRole("link", { name: "← Back to Dashboard", exact: true });
      await expect(backLink).toHaveCount(1);
      await expect(backLink).toBeVisible();
      await expect(backLink).toHaveAttribute("href", dashboardHref);
      // Left-aligned with the page heading, not in the right-hand header actions.
      const [linkBox, headingBox] = await Promise.all([backLink.boundingBox(), heading.boundingBox()]);
      expect(linkBox && headingBox).toBeTruthy();
      expect(Math.abs(linkBox!.x - headingBox!.x)).toBeLessThanOrEqual(2);
      expect(linkBox!.x + linkBox!.width).toBeLessThan(viewport.width / 2);
      // No redundant header Dashboard link; Sign out is unchanged.
      await expect(page.getByRole("link", { name: "Dashboard", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
      ).toBe(true);
      await page.screenshot({ path: `/tmp/trialtab-judges-back-${viewport.name}.png` });

      await backLink.click();
      await expect(page).toHaveURL((url) => url.pathname === "/admin" && url.searchParams.get("tournamentId") === tournamentId);
      await expect(page.getByRole("heading", { name: "Tournament workflow" })).toBeVisible();
    } finally {
      await context.close();
    }
  });
}

test("operations navigation signs out directly without an Account detour", async ({
  browser,
}) => {
  const context = await authenticatedContext(
    browser,
    state.users.admin.signOutToken
  );
  try {
    const page = await context.newPage();
    await page.goto(`/judges?tournamentId=${encodeURIComponent(state.tournament.id)}`);
    await page.evaluate(() => {
      window.localStorage.setItem("activeTournamentId", "private-tournament");
      window.localStorage.setItem("activeTournamentName", "Private Tournament");
    });
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("link", { name: "Sign in", exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => ({
        id: window.localStorage.getItem("activeTournamentId"),
        name: window.localStorage.getItem("activeTournamentName"),
      }))
    ).toEqual({ id: null, name: null });
  } finally {
    await context.close();
  }
});

for (const viewport of [
  { name: "desktop", width: 1440, height: 1000 },
  { name: "mobile", width: 390, height: 844 },
] as const) {
  test(`Delete Judge confirms the name and invitation email and removes only eligible entries on ${viewport.name}`, async ({
    browser,
  }) => {
    const context = await authenticatedContext(browser, state.users.admin.token);
    try {
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      await page.goto(`/judges?tournamentId=${encodeURIComponent(state.tournament.id)}`);
      // Warm the Session/CSRF route used by every mutation (see the invitation test).
      await page.evaluate(() =>
        fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin" })
      );
      await page.reload();
      await expect(page.getByRole("heading", { name: "Judge roster" })).toBeVisible();

      const row = (name: string) =>
        page
          .getByRole("heading", { name, level: 3, exact: true })
          .locator("xpath=ancestor::article");
      // Eligibility is the real server's: claimed and assigned Judges are protected.
      for (const protectedJudge of [state.users.judgeA.name, state.users.judgeB.name]) {
        await expect(
          row(protectedJudge).getByRole("button", { name: /Delete Judge/ })
        ).toHaveCount(0);
      }
      await expect(
        row("Legacy Judge").getByRole("button", { name: "Delete Judge Legacy Judge" })
      ).toBeVisible();
      const deleteButton = row("Pending Judge").getByRole("button", {
        name: "Delete Judge Pending Judge",
      });
      await expect(deleteButton).toBeVisible();

      // Only the DELETE_JUDGE mutation is stubbed, so fixture data shared with
      // other specs is never removed; the server path is covered by the unit
      // and disposable-PostgreSQL deletion tests.
      const deleteBodies: unknown[] = [];
      let deleteOutcome: "CONFLICT" | "SUCCESS" = "CONFLICT";
      let deleted = false;
      await page.route(
        (url) => url.pathname === "/api/judges",
        async (route) => {
          const method = route.request().method();
          if (method === "PATCH") {
            const body = route.request().postDataJSON() as { action?: string };
            if (body.action !== "DELETE_JUDGE") return route.continue();
            deleteBodies.push(body);
            await new Promise((resolve) => setTimeout(resolve, 300));
            if (deleteOutcome === "CONFLICT") {
              return route.fulfill({
                status: 409,
                contentType: "application/json",
                body: JSON.stringify({ error: "JUDGE_NOT_DELETABLE" }),
              });
            }
            deleted = true;
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({ deleted: true }),
            });
          }
          if (method === "GET" && deleted) {
            const response = await route.fetch();
            const judges = (await response.json()) as Array<{ name: string }>;
            return route.fulfill({
              response,
              body: JSON.stringify(judges.filter(({ name }) => name !== "Pending Judge")),
            });
          }
          return route.continue();
        }
      );

      // Escape cancels, returns focus, and sends nothing.
      await deleteButton.click();
      const dialog = page.getByRole("dialog", { name: "Delete Judge?" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId("delete-judge-name")).toHaveText("Pending Judge");
      await expect(dialog.getByTestId("delete-judge-email")).toHaveText(
        "pending-judge@example.test"
      );
      await expect(dialog.getByText(/cannot be undone/)).toBeVisible();
      await expect(dialog.getByText(/delivery history\s+is kept/)).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
      ).toBe(false);
      await page.screenshot({
        path: `/tmp/trialtab-admin-judges-delete-${viewport.name}.png`,
        fullPage: true,
      });
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(deleteButton).toBeFocused();
      expect(deleteBodies).toEqual([]);

      // A server refusal keeps the Judge and says that nothing was deleted.
      await deleteButton.click();
      await dialog.getByRole("button", { name: "Delete Judge" }).click();
      await expect(row("Pending Judge")).toContainText("Nothing was deleted");
      await expect(dialog).toBeHidden();

      // A confirmed deletion sends one exact request and removes only that row.
      deleteOutcome = "SUCCESS";
      await deleteButton.click();
      await dialog.getByRole("button", { name: "Delete Judge" }).dblclick();
      await expect(
        page.getByText(
          "Pending Judge was deleted from the Judge roster. Invitation and email delivery history was kept.",
          { exact: true }
        )
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Pending Judge", level: 3 })
      ).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Judge roster" })).toBeFocused();
      await expect(
        page.getByRole("heading", { name: "Legacy Judge", level: 3 })
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: state.users.judgeA.name, level: 3 })
      ).toBeVisible();
      const expectedBody = {
        action: "DELETE_JUDGE",
        tournamentId: state.tournament.id,
        judgeId: expect.any(String),
      };
      expect(deleteBodies).toEqual([expectedBody, expectedBody]);
    } finally {
      await context.close();
    }
  });
}
