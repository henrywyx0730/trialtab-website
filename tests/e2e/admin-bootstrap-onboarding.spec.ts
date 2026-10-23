import { expect, test } from "@playwright/test";

const grant = "A".repeat(43);
const selectors = [
  "MDEyMzQ1Njc4OWFiY2RlZg",
  "ZmVkY2JhOTg3NjU0MzIxMA",
] as const;

test("invalid bootstrap credentials remain generic through the real API", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin/bootstrap");
  await page.getByLabel("Bootstrap credential").fill("invalid-bootstrap-grant");
  await page.getByRole("button", { name: "Request verification code" }).click();

  await expect(
    page.getByText(
      "If this setup request is eligible, a new code has been sent to the authorized email."
    )
  ).toBeVisible();
  await page.getByLabel("Verification code").fill("ABCD-2345");
  await page.getByRole("button", { name: "Complete administrator setup" }).click();
  await expect(
    page.getByText(
      "That credential or code is incorrect or has expired. Request a new code or start again."
    )
  ).toBeVisible();

  expect(page.url()).not.toContain("invalid-bootstrap-grant");
  expect(
    await page.evaluate(() => ({
      local: window.localStorage.length,
      session: window.sessionStorage.length,
      viewportFits: document.documentElement.scrollWidth <= window.innerWidth,
    }))
  ).toEqual({ local: 0, session: 0, viewportFits: true });
});

test("authorized bootstrap UI replaces selectors and restores the live session", async ({
  page,
}) => {
  const challengeBodies: unknown[] = [];
  let challengeIndex = 0;
  let completionBody: unknown;

  await page.route("**/api/auth/admin-bootstrap/challenges", async (route) => {
    challengeBodies.push(route.request().postDataJSON());
    const selector = selectors[Math.min(challengeIndex, selectors.length - 1)];
    challengeIndex += 1;
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, selector }),
    });
  });
  await page.route("**/api/auth/admin-bootstrap/complete", async (route) => {
    completionBody = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        user: { id: "browser-admin" },
        csrfToken: "browser-csrf",
      }),
    });
  });
  await page.route("**/api/auth/me", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        user: { id: "browser-admin" },
        csrfToken: "browser-csrf-restored",
      }),
    });
  });

  await page.goto("/admin/bootstrap");
  await page.getByLabel("Bootstrap credential").fill(grant);
  await page.getByRole("button", { name: "Request verification code" }).click();
  await page.getByRole("button", { name: "Send a new code" }).click();
  await page.getByLabel("Verification code").fill("ABCD-2345");
  await page.getByRole("button", { name: "Complete administrator setup" }).click();

  await expect(
    page.getByRole("heading", { name: "Administrator access is ready" })
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Open the Admin Portal" })).toBeVisible();
  expect(challengeBodies).toEqual([{ grant }, { grant }]);
  expect(completionBody).toEqual({
    grant,
    selector: selectors[1],
    otp: "ABCD-2345",
  });
  expect(page.url()).not.toContain(grant);
  expect(page.url()).not.toContain(selectors[1]);
  expect(page.url()).not.toContain("ABCD-2345");
  expect(
    await page.evaluate(() => ({
      local: window.localStorage.length,
      session: window.sessionStorage.length,
    }))
  ).toEqual({ local: 0, session: 0 });
});
