import { expect, test } from "@playwright/test";

test("sample is visibly read-only and never creates a wallet on arrival", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Will / })).toBeVisible();
  await expect(
    page.getByText("View-only sample", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Submit forecast/ }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Connect wallet" }).first(),
  ).toBeVisible();
});

test("organizer opens and exits an accessible creation flow", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Create market", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Market question")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("invalid shared market never displays a sample as live", async ({
  page,
}) => {
  await page.goto("/?market=malformed");
  await expect(
    page.getByRole("heading", { name: "Market unavailable" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Submit forecast/ }),
  ).toHaveCount(0);
});

test("an interrupted broadcast receipt is visible after reload", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("greentick.devnet.receipt.v1", JSON.stringify({
    signature: "2".repeat(86),
    status: "unknown",
    expiry: 150,
  })));
  await page.reload();
  await expect(page.getByText("Transaction status unknown")).toBeVisible();
  await expect(page.getByRole("button", { name: "Check status" })).toBeVisible();
});
