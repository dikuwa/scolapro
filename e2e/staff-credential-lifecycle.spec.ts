import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { SYNTHETIC_ACCOUNTS, syntheticPassword } from "./support/accounts.mjs";
import { signIn } from "./support/session";
import { localSupabaseStatus } from "./support/local-supabase.mjs";
import { resolveE2EEnvironment } from "./support/env-guard.mjs";
import { mergedProjectEnv } from "../scripts/env-file.mjs";

// Credential-bearing pages must not appear in screenshots, traces or video.
test.use({ screenshot: "off", trace: "off", video: "off" });

test("school admin issues a synthetic credential and staff must rotate before module access", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const env = mergedProjectEnv(process.cwd());
  test.skip(resolveE2EEnvironment(env).target !== "local", "Disposable local Auth only.");
  if (!env.SCOLAPRO_CREDENTIAL_AUDIT_SECRET) throw new Error("Local credential audit secret required.");
  const local = localSupabaseStatus({ projectRoot: process.cwd() });
  const service = createClient(local.API_URL, local.SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const staff = SYNTHETIC_ACCOUNTS.unassignedTeacher;
  await signIn(page, "admin");
  const baseURL = new URL(page.url()).origin;
  const staffContext = await browser.newContext({ baseURL });
  const outsiderContext = await browser.newContext({ baseURL });
  const { data: original, error: originalError } = await service.from("user_profiles")
    .select("must_change_password,password_rotation_expires_at").eq("user_id", staff.userId).single();
  expect(originalError).toBeNull();
  if (!original || original.must_change_password !== false) throw new Error("Synthetic staff must start ungated.");
  try {
    const outsider = await outsiderContext.newPage();
    await signIn(outsider, "outsider");
    await outsider.goto("/staff?q=E2E-TCH-002");
    await expect(outsider.getByText("Employee E2E-TCH-002", { exact: false })).toHaveCount(0);

    await page.goto("/staff?q=E2E-TCH-002");
    const row = page.locator("article").filter({ hasText: "E2E-TCH-002" });
    await row.getByRole("button", { name: "Manage access" }).click();
    await row.getByRole("button", { name: "Issue temporary credential" }).click();
    await row.getByRole("button", { name: "Confirm issuance" }).click();
    const reveal = row.locator("code");
    await expect(reveal).toBeVisible();
    const temporary = await reveal.textContent();
    if (!temporary || temporary.length < 16) throw new Error("Temporary credential missing or too short.");
    await row.getByRole("button", { name: "Dismiss credential" }).click();
    await expect(reveal).toHaveCount(0);
    await page.reload();
    await row.getByRole("button", { name: "Manage access" }).click();
    await expect(reveal).toHaveCount(0);

    const { data: armed, error: armedError } = await service.from("user_profiles")
      .select("must_change_password,password_rotation_expires_at").eq("user_id", staff.userId).single();
    expect(armedError).toBeNull();
    expect(armed?.must_change_password).toBe(true);
    const remaining = Date.parse(armed?.password_rotation_expires_at ?? "") - Date.now();
    expect(remaining).toBeGreaterThan(55 * 60_000);
    expect(remaining).toBeLessThanOrEqual(60 * 60_000);

    const staffPage = await staffContext.newPage();
    await staffPage.goto("/login");
    await staffPage.locator("#email").fill(staff.email);
    await staffPage.locator("#password").fill(temporary);
    await staffPage.getByRole("button", { name: "Sign in" }).click();
    await expect(staffPage).toHaveURL(/password-rotation/);
    for (const route of ["/", "/staff", "/assessment", "/timetable"]) {
      await staffPage.goto(route);
      await expect(staffPage).toHaveURL(/password-rotation/);
    }

    const replacement = randomBytes(24).toString("base64url") + "Aa1!";
    await staffPage.getByLabel("New password", { exact: true }).fill(replacement);
    await staffPage.getByLabel("Confirm new password", { exact: true }).fill(replacement);
    await staffPage.getByRole("button", { name: "Update password" }).click();
    // Layout revalidation may redirect immediately after clearance; verify durable state.
    await expect.poll(async () => {
      const { data, error } = await service.from("user_profiles")
        .select("must_change_password").eq("user_id", staff.userId).single();
      if (error) throw new Error("Cannot inspect synthetic clearance");
      return data?.must_change_password;
    }).toBe(false);
    await staffPage.goto("/");
    await expect(staffPage).not.toHaveURL(/password-rotation/);
    const { data: cleared, error: clearedError } = await service.from("user_profiles")
      .select("must_change_password,password_rotation_expires_at").eq("user_id", staff.userId).single();
    expect(clearedError).toBeNull();
    expect(cleared?.must_change_password).toBe(false);
    expect(cleared?.password_rotation_expires_at).toBeNull();
    // Simulate expiry only on the disposable profile, then prove the server
    // rejects password rotation and retains the gate.
    const { error: expiryError } = await service.from("user_profiles").update({
      must_change_password: true,
      password_rotation_expires_at: new Date(Date.now() - 60_000).toISOString(),
    }).eq("user_id", staff.userId);
    expect(expiryError).toBeNull();
    await staffPage.goto("/password-rotation");
    await expect(staffPage).toHaveURL(/password-rotation/);
    const expiredReplacement = randomBytes(24).toString("base64url") + "Aa1!";
    await staffPage.getByLabel("New password", { exact: true }).fill(expiredReplacement);
    await staffPage.getByLabel("Confirm new password", { exact: true }).fill(expiredReplacement);
    await staffPage.getByRole("button", { name: "Update password" }).click();
    await expect(staffPage.getByRole("alert").filter({ hasText: "This temporary password has expired" })).toBeVisible();
    const { data: expired, error: expiredError } = await service.from("user_profiles")
      .select("must_change_password").eq("user_id", staff.userId).single();
    expect(expiredError).toBeNull();
    expect(expired?.must_change_password).toBe(true);
  } finally {
    await Promise.all([staffContext.close(), outsiderContext.close()]);
    const { error: resetError } = await service.auth.admin.updateUserById(staff.userId, { password: syntheticPassword() });
    const { error: profileError } = await service.from("user_profiles").update(original).eq("user_id", staff.userId);
    if (resetError || profileError) throw new Error("Synthetic credential fixture restoration failed.");
  }
});
