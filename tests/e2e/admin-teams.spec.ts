import { readFileSync } from "node:fs";

import { expect, test, type Browser, type Page } from "@playwright/test";
import * as XLSX from "xlsx";

import type { BrowserTestState } from "./support/seed";

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");

const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;

async function authenticatedAdminContext(
  browser: Browser,
  viewport: Readonly<{ width: number; height: number }>
) {
  const context = await browser.newContext({ viewport });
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
  return context;
}

test("Teams workspace preserves the populated management flow", async ({
  browser,
}, testInfo) => {
  const context = await authenticatedAdminContext(browser, {
    width: 1440,
    height: 1000,
  });
  try {
    const page = await context.newPage();
    await page.goto("/teams");

    const tournamentSelect = page.getByRole("combobox", {
      name: "Selected tournament",
    });
    await expect(tournamentSelect).toBeVisible();
    await tournamentSelect.selectOption(state.tournament.id);
    // Official and Beta share the Modern layout: the create form starts closed.
    await expect(page.getByLabel("Team number")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Teams" })).toBeVisible();
    await expect(page.getByText("Team list")).toBeVisible();
    await expect(page.getByText("101", { exact: true })).toBeVisible();
    await expect(page.getByText("202", { exact: true })).toBeVisible();
    await expect(page.getByText("Browser Test Student")).toBeVisible();

    const firstTeam = page.getByRole("listitem").filter({
      has: page.getByText("101", { exact: true }),
    });
    const teamName = firstTeam.getByLabel("School or team name");
    await teamName.fill("Updated Browser Academy");
    await firstTeam.getByRole("button", { name: "Save name" }).click();
    await expect(page.getByText("Team 101 updated.")).toBeVisible();
    await page.reload();
    await expect(teamName).toHaveValue("Updated Browser Academy");

    const teamNumber = page.getByLabel("Team number");
    await page.getByRole("button", { name: "Add team" }).click();
    await expect(teamNumber).toBeFocused();
    const createTeamName = page
      .locator("#create-team-form")
      .getByLabel("School or team name");
    await teamNumber.fill("909");
    await createTeamName.fill("Unsaved Academy");
    await page.getByRole("button", { name: "Close form" }).click();
    const reopenButton = page.getByRole("button", { name: "Add team" });
    await expect(reopenButton).toBeFocused();
    await expect(teamNumber).toHaveCount(0);
    await reopenButton.click();
    await expect(teamNumber).toBeFocused();
    await expect(teamNumber).toHaveValue("909");
    await expect(createTeamName).toHaveValue("Unsaved Academy");

    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      )
    ).toBe(false);
    await testInfo.attach("teams-populated-desktop", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  } finally {
    await context.close();
  }
});

test("Teams workspace presents the empty state without mobile overflow", async ({
  browser,
}, testInfo) => {
  const context = await authenticatedAdminContext(browser, {
    width: 390,
    height: 844,
  });
  try {
    const page = await context.newPage();
    await page.goto("/teams");
    await page
      .getByRole("combobox", { name: "Selected tournament" })
      .selectOption(state.emptyTournament.id);

    await expect(page.getByRole("heading", { name: "No teams yet" })).toBeVisible();
    await expect(
      page.getByText(`Add the first team for ${state.emptyTournament.name}`)
    ).toBeVisible();
    const teamNumber = page.getByLabel("Team number");
    const emptyStateAction = page.getByRole("button", {
      name: "Add the first team",
    });
    await emptyStateAction.click();
    await expect(emptyStateAction).toHaveCount(0);
    await expect(teamNumber).toBeFocused();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      )
    ).toBe(false);

    await testInfo.attach("teams-empty-mobile", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  } finally {
    await context.close();
  }
});

// Fictional participants; everything this test creates is removed before it ends.
function rosterWorkbook() {
  const sheet = XLSX.utils.aoa_to_sheet([
    ["队伍", "中文名", "证书姓名", "性别", "就读学校"],
    ["Team 101", "测试导入甲", "Import Student One", "女", "某中学"],
    [null, "测试导入乙", "Import Student Two", "男", "某中学"],
    ["一队", "测试导入丙", "Import Student Three", "女", "某中学"],
  ]);
  sheet["!merges"] = [{ s: { r: 1, c: 0 }, e: { r: 2, c: 0 } }];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Sheet1");
  return Buffer.from(XLSX.write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}

async function openTeam101Roster(page: Page) {
  await page.goto(`/teams?tournamentId=${encodeURIComponent(state.tournament.id)}`);
  const manage = page.getByRole("button", { name: "Manage Team 101 members" });
  await manage.click();
  return page.getByRole("region", { name: "Team 101 participants" });
}

test("ADMINs manage a team's participants and import them from a workbook", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const context = await authenticatedAdminContext(browser, { width: 1280, height: 1000 });
  try {
    const page = await context.newPage();
    page.on("dialog", (dialog) => void dialog.accept());
    const roster = await openTeam101Roster(page);
    await expect(roster.getByText("Browser Test Student", { exact: true })).toBeVisible();
    await expect(roster.getByText("Role: Attorney")).toBeVisible();
    // On a Round roster, so it cannot be removed.
    await expect(roster.getByText("In use", { exact: true })).toBeVisible();
    await expect(roster.getByRole("button", { name: "Remove Browser Test Student" })).toHaveCount(0);

    // Add, edit, and remove a participant.
    await roster.getByRole("button", { name: "Add participant" }).click();
    await roster.getByRole("textbox", { name: "Name", exact: true }).fill("Manual Student (测试手动)");
    await roster.getByLabel("Preferred role").selectOption("Witness");
    await roster.getByRole("button", { name: "Add participant" }).click();
    await expect(page.getByText("Manual Student (测试手动) added to Team 101.")).toBeVisible();
    await expect(roster.getByText("Manual Student (测试手动)", { exact: true })).toBeVisible();
    await expect(page.getByText(/^Members/u).first()).toContainText("2");

    await roster.getByRole("button", { name: "Edit Manual Student (测试手动)" }).click();
    await roster.getByRole("textbox", { name: "Name", exact: true }).fill("Manual Student Renamed");
    await roster.getByLabel("Side preference").selectOption("D");
    await roster.getByRole("button", { name: "Save", exact: true }).click();
    await expect(roster.getByText("Manual Student Renamed", { exact: true })).toBeVisible();
    await expect(roster.getByText("Role: Witness · Side: Δ Defendant")).toBeVisible();

    // A second participant with the same name is refused.
    await roster.getByRole("button", { name: "Add participant" }).click();
    await roster.getByRole("textbox", { name: "Name", exact: true }).fill("manual student renamed");
    await roster.getByRole("button", { name: "Add participant" }).click();
    await expect(roster.getByRole("alert")).toContainText("already has a participant with that name");
    await roster.getByRole("button", { name: "Cancel" }).click();

    await roster.getByRole("button", { name: "Remove Manual Student Renamed" }).click();
    await expect(page.getByText("Manual Student Renamed removed from Team 101.")).toBeVisible();
    await expect(roster.getByText("Manual Student Renamed", { exact: true })).toHaveCount(0);

    // Import: preview first, nothing written until Import.
    await page.getByRole("button", { name: "Import participants" }).click();
    const panel = page.locator("#import-members-panel");
    await panel.getByLabel("Registration file").setInputFiles({
      name: "NUMT2026秋季赛学员信息表.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: rosterWorkbook(),
    });
    const team101 = panel.getByRole("region", { name: "Team 101 import preview" });
    await expect(team101.getByText("Import Student One (测试导入甲)")).toBeVisible();
    await expect(team101.getByText("Import Student Two (测试导入乙)")).toBeVisible();
    const unknown = panel.getByRole("region", { name: "Rows without a valid team import preview" });
    await expect(unknown.getByText("Team 1 does not exist in this tournament.")).toBeVisible();
    await expect(panel.getByText(/Not imported: 性别, 就读学校/u)).toBeVisible();
    await expect(roster.getByText("Import Student One (测试导入甲)", { exact: true })).toHaveCount(0);
    await page.screenshot({ path: "test-results/teams-import-preview-desktop.png", fullPage: true });

    await panel.getByRole("button", { name: "Import 2 new" }).click();
    await expect(panel.getByText(/Import complete: 2 created, 0 updated/u)).toBeVisible();
    await expect(roster.getByText("Import Student One (测试导入甲)", { exact: true })).toBeVisible();
    await expect(roster.getByText("Role and side not specified").first()).toBeVisible();

    // Importing the same file again creates nothing.
    await panel.getByLabel("Registration file").setInputFiles({
      name: "again.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: rosterWorkbook(),
    });
    await expect(team101.getByText("Already registered").first()).toBeVisible();
    await expect(panel.getByRole("button", { name: "Import 0 new" })).toBeDisabled();

    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
    await page.screenshot({ path: "test-results/teams-roster-mobile.png", fullPage: true });
    await testInfo.attach("teams-roster-mobile", { path: "test-results/teams-roster-mobile.png", contentType: "image/png" });

    // Clean up the imported participants.
    await page.setViewportSize({ width: 1280, height: 1000 });
    for (const name of ["Import Student One (测试导入甲)", "Import Student Two (测试导入乙)"]) {
      await roster.getByRole("button", { name: `Remove ${name}` }).click();
      await expect(roster.getByText(name, { exact: true })).toHaveCount(0);
    }
  } finally {
    await context.close();
  }
});
