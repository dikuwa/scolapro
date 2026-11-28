import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { DEMO, SYNTHETIC_ACCOUNTS, syntheticPassword } from "./support/accounts.mjs";
import { localSupabaseStatus } from "./support/local-supabase.mjs";
import { resolveE2EEnvironment } from "./support/env-guard.mjs";
import { mergedProjectEnv } from "../scripts/env-file.mjs";
import { signIn } from "./support/session";

const ids = {
  subject: "e2f10000-0000-4000-8000-000000000001",
  offering: "e2f20000-0000-4000-8000-000000000001",
  scheme: "e2f30000-0000-4000-8000-000000000001",
  component: "e2f40000-0000-4000-8000-000000000001",
  allocation: "e2f50000-0000-4000-8000-000000000001",
  instance: "e2f60000-0000-4000-8000-000000000001",
  registration: "e2f70000-0000-4000-8000-000000000001",
  scale: "e2f80000-0000-4000-8000-000000000001",
  band: "e2f90000-0000-4000-8000-000000000001",
  hodResponsibility: "e2fa0000-0000-4000-8000-000000000001",
};

const GUARDIAN_ACCOUNT = Object.freeze({
  userId: "e2e00000-0000-4000-8000-0000000000d1",
  email: "e2e-report-guardian@scolapro.test",
  password: process.env.SCOLAPRO_E2E_PASSWORD ?? "",
  guardianProfileId: "e2e10000-0000-4000-8000-0000000000d1",
  learnerGuardianId: "e2e20000-0000-4000-8000-0000000000d1",
  guardianLinkId: "e2e30000-0000-4000-8000-0000000000d1",
});

/**
 * This spec seeds its own guardian so it never depends on QA-only fixtures.
 * The account is local-only and uses the shared synthetic password.
 */
function reportService(local: ReturnType<typeof localSupabaseStatus>) {
  return createClient(local.API_URL, local.SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function ensureGuardian(service: ReturnType<typeof reportService>) {
  const existing = await service.auth.admin.getUserById(GUARDIAN_ACCOUNT.userId);
  const authResult = existing.data?.user
    ? await service.auth.admin.updateUserById(GUARDIAN_ACCOUNT.userId, {
      email: GUARDIAN_ACCOUNT.email,
      password: GUARDIAN_ACCOUNT.password,
      email_confirm: true,
    })
    : await service.auth.admin.createUser({
      id: GUARDIAN_ACCOUNT.userId,
      email: GUARDIAN_ACCOUNT.email,
      password: GUARDIAN_ACCOUNT.password,
      email_confirm: true,
    });
  expect(authResult.error).toBeNull();

  // `must_change_password: true` routes the signed-in account to the governed
  // security-cleared workspace instead of the parent portal, so the profile must
  // be cleared exactly as the shared seed does for its synthetic accounts.
  const { error: profileError } = await service.from("user_profiles").upsert({
    user_id: GUARDIAN_ACCOUNT.userId,
    display_name: "E2E Report Guardian",
    preferred_name: "E2E Report Guardian",
    must_change_password: false,
    password_rotation_expires_at: null,
  }, { onConflict: "user_id" });
  expect(profileError).toBeNull();

  const { error: guardianProfileError } = await service.from("guardian_profiles").upsert({
    id: GUARDIAN_ACCOUNT.guardianProfileId,
    tenant_id: DEMO.tenantId,
    first_names: "E2E",
    surname: "Report Guardian",
  }, { onConflict: "id" });
  expect(guardianProfileError).toBeNull();

  const { error: relationshipError } = await service.from("learner_guardians").upsert({
    id: GUARDIAN_ACCOUNT.learnerGuardianId,
    tenant_id: DEMO.tenantId,
    learner_id: "50000000-0000-4000-8000-000000000002",
    guardian_id: GUARDIAN_ACCOUNT.guardianProfileId,
    priority: 1,
    effective_from: "2020-01-01",
  }, { onConflict: "id" });
  expect(relationshipError).toBeNull();

  const { error: linkError } = await service.from("guardian_user_links").upsert({
    id: GUARDIAN_ACCOUNT.guardianLinkId,
    tenant_id: DEMO.tenantId,
    guardian_id: GUARDIAN_ACCOUNT.guardianProfileId,
    user_id: GUARDIAN_ACCOUNT.userId,
    linked_by_user_id: SYNTHETIC_ACCOUNTS.admin.userId,
  }, { onConflict: "id" });
  expect(linkError).toBeNull();
}

async function signInGuardian(page: import("@playwright/test").Page) {
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await page.locator("#email").fill(GUARDIAN_ACCOUNT.email);
  await page.locator("#password").fill(GUARDIAN_ACCOUNT.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 30_000 });
}


test("assigned teacher mark, portfolio HOD verification and school-managed official approval", async ({ page, browser }) => {
  test.setTimeout(420_000);
  const environment = resolveE2EEnvironment(mergedProjectEnv(process.cwd()));
  test.skip(environment.target !== "local", "Governed mark lifecycle changes require disposable local Supabase.");

  const local = localSupabaseStatus({ projectRoot: process.cwd() });
  const service = reportService(local);
  const dbUrl = new URL(local.DB_URL);
  expect(["127.0.0.1", "localhost", "::1"]).toContain(dbUrl.hostname);
  // Trusted fixture setup uses the disposable local database owner, not an
  // application/service-role grant to private SQL validators. All user
  // operations below still execute through authenticated school roles.
  execFileSync("psql", ["-X", "-v", "ON_ERROR_STOP=1", "-f",
    resolve(process.cwd(), "e2e/support/official-result-approval-local-fixture.sql")], {
    cwd: process.cwd(),
    stdio: "pipe",
    env: {
      ...process.env,
      PGHOST: dbUrl.hostname,
      PGPORT: dbUrl.port,
      PGDATABASE: dbUrl.pathname.slice(1),
      PGUSER: decodeURIComponent(dbUrl.username),
      PGPASSWORD: decodeURIComponent(dbUrl.password),
    },
  });

  // Fixture setup is allowed only after the local-status loopback guard.
  execFileSync("psql", ["-X", "-v", "ON_ERROR_STOP=1", "-f",
    resolve(process.cwd(), "e2e/support/official-result-term-grading-negative-local-fixture.sql")], {
    cwd: process.cwd(),
    stdio: "pipe",
    env: {
      ...process.env,
      PGHOST: dbUrl.hostname,
      PGPORT: dbUrl.port,
      PGDATABASE: dbUrl.pathname.slice(1),
      PGUSER: decodeURIComponent(dbUrl.username),
      PGPASSWORD: decodeURIComponent(dbUrl.password),
    },
  });

    await signIn(page, "registerTeacher");
  await page.goto(`/assessment/marks/${ids.instance}`);
  await expect(page.getByRole("heading", { name: "Mark grid" }).first()).toBeVisible();
  const mark = page.getByRole("textbox", { name: "Mark for Sample, Tomas" });
  await expect(mark).toBeEnabled();
  await mark.fill("82");
  await mark.blur();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Submit for review" }).click();
  await expect(page.getByText("Assessment submitted", { exact: false })).toBeVisible();

  const baseURL = new URL(page.url()).origin;
  const hodContext = await browser.newContext({ baseURL });
  const adminContext = await browser.newContext({ baseURL });
  try {
    const hodPage = await hodContext.newPage();
    await signIn(hodPage, "hod");
    await hodPage.goto(`/assessment/marks/${ids.instance}`);
    await expect(hodPage.getByRole("heading", { name: "HOD / leadership review" })).toBeVisible();
    await hodPage.getByRole("button", { name: "Verify", exact: true }).click();
    // The review form unmounts on revalidation after verification; assert
    // the durable DB transition instead of an ephemeral action-state message.
    await expect.poll(async () => {
      const { data, error } = await service.from("assessment_instances")
        .select("status").eq("id", ids.instance).single();
      if (error) throw new Error("Could not inspect HOD-verified assessment");
      return data?.status;
    }).toBe("verified");

    const adminPage = await adminContext.newPage();
    await signIn(adminPage, "admin");
    const anonKey = local.ANON_KEY;
    if (!anonKey) throw new Error("Local synthetic Supabase anon key is required.");
    const approver = createClient(local.API_URL, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const signedIn = await approver.auth.signInWithPassword({
      email: SYNTHETIC_ACCOUNTS.admin.email,
      password: syntheticPassword(),
    });
    expect(signedIn.error).toBeNull();
    for (const invalidScale of [
      "e2f80000-0000-4000-8000-000000000009",
      "e2f80000-0000-4000-8000-00000000000a",
    ]) {
      const { error: periodError } = await approver.rpc("approve_official_subject_result", {
        p_assessment_scheme_id: ids.scheme,
        p_enrolment_id: DEMO.learnerTomasEnrolmentId,
        p_term_number: 1,
        p_grading_scale_id: invalidScale,
      });
      expect(periodError?.message).toContain(
        "The selected grading scale does not cover the academic term end date",
      );
    }
    const { count: deniedCount, error: deniedCountError } = await service
      .from("official_results").select("id", { count: "exact", head: true })
      .eq("enrolment_id", DEMO.learnerTomasEnrolmentId)
      .eq("subject_offering_id", ids.offering).eq("term_number", 1);
    expect(deniedCountError).toBeNull();
    expect(deniedCount).toBe(0);
    await adminPage.goto(`/assessment/results?offering=${ids.offering}&scheme=${ids.scheme}&class=${DEMO.registerClass10B}&term=1`);
    await expect(adminPage.getByRole("heading", { name: "Official result approval" })).toBeVisible();
    await expect(adminPage.getByText("Verified — learner completeness checked on approval")).toBeVisible();
    await adminPage.getByRole("button", { name: "Grading scale and version" }).click();
    await expect(adminPage.getByRole("option", { name: "Synthetic Future Grading" })).toHaveCount(0);
    await expect(adminPage.getByRole("option", { name: "Synthetic Expired Grading" })).toHaveCount(0);
    await adminPage.getByRole("option", { name: /E2E Synthetic Approval Scale/ }).click();
    await adminPage.getByLabel("I confirm these verified results may become official and locked").check();
    await adminPage.getByRole("button", { name: "Approve result" }).click();
    await expect(adminPage.getByText("Official subject result approved and locked.", { exact: false })).toBeVisible();

    const { data: result, error } = await service.from("official_results_current")
      .select("result_value,symbol,calculation_snapshot,grading_definition_snapshot,grading_definition_fingerprint").eq("enrolment_id", DEMO.learnerTomasEnrolmentId)
      .eq("subject_offering_id", ids.offering).eq("term_number", 1).single();
    expect(error).toBeNull();
    expect(Number(result?.result_value)).toBe(82);
    expect(result?.symbol).toBe("A");
    const gradingProvenance = result?.calculation_snapshot as Record<string, unknown> | null;
    expect(gradingProvenance?.grading_scale_reference_date).toBe("2026-04-28");
    expect(gradingProvenance?.grading_scale_reference_basis).toBe("academic_term_end");
    // The exact grading definition used is retained, not just the version text.
    expect(result?.grading_definition_fingerprint).toBeTruthy();
    expect(gradingProvenance?.grading_definition_fingerprint).toBe(result?.grading_definition_fingerprint);
    const approvedDefinition = result?.grading_definition_snapshot as Record<string, unknown> | null;
    expect(approvedDefinition?.version).toBeTruthy();
    expect(approvedDefinition?.decimal_places).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(approvedDefinition?.bands)).toBe(true);

    let publishedSnapshotId = "";
    let publishedSnapshotData: unknown;
    let publishedDocumentId = "";
    let publishedHtml = "";
    // Publish the actual approved result, never a pre-frozen fixture.
    await ensureGuardian(service);
    const guardianContext = await browser.newContext({ baseURL });
    const outsiderContext = await browser.newContext({ baseURL });
    try {
      const guardianPage = await guardianContext.newPage();
      await signInGuardian(guardianPage);
      await guardianPage.goto("/parent");
      await expect(guardianPage.getByText("E2E Approval Science", { exact: true })).toHaveCount(0);
      await adminPage.goto(`/reports/report-cards?individual=${DEMO.learnerTomasEnrolmentId}&term=1`);
      await adminPage.getByRole("button", { name: "Generate snapshot", exact: true }).click();
      await expect(adminPage.getByRole("button", { name: "Certify", exact: true })).toBeVisible();
      await adminPage.getByRole("button", { name: "Certify", exact: true }).click();
      await expect(adminPage.getByRole("button", { name: "Publish", exact: true })).toBeVisible();
      await adminPage.getByRole("button", { name: "Digital", exact: true }).click();
      let documentId = "";
      await expect.poll(async () => {
        const { data: snapshot, error } = await service.from("report_card_snapshots")
          .select("id,data_snapshot").eq("enrolment_id", DEMO.learnerTomasEnrolmentId)
          .eq("term_number", 1).single();
        if (error) throw error;
        const { data: doc, error: docError } = await service.from("report_card_documents")
          .select("id").eq("snapshot_id", snapshot.id).eq("document_format", "html")
          .eq("status", "ready").maybeSingle();
        if (docError) throw docError;
        documentId = doc?.id ?? "";
        return documentId;
      }, { timeout: 90_000 }).not.toBe("");
      await guardianPage.reload();
      await expect(guardianPage.getByText("E2E Approval Science", { exact: true })).toHaveCount(0);
      const path = `/api/report-card-documents/${documentId}`;
      expect([401,403,404]).toContain((await guardianContext.request.get(path)).status());
      await adminPage.reload();
      await adminPage.getByRole("button", { name: "Publish", exact: true }).click();
      await expect(adminPage.getByRole("button", { name: "Publish", exact: true })).toHaveCount(0);
      await guardianPage.reload();
      await expect(guardianPage.getByText("E2E Approval Science", { exact: true })).toBeVisible();
      const response = await guardianContext.request.get(path);
      expect(response.status()).toBe(200);
      publishedHtml = await response.text();
      expect(publishedHtml).toContain("E2E Approval Science");
      publishedDocumentId = documentId;
      const { data: published, error: publishedError } = await service.from("report_card_snapshots")
        .select("id,data_snapshot").eq("enrolment_id", DEMO.learnerTomasEnrolmentId)
        .eq("term_number", 1).single();
      expect(publishedError).toBeNull();
      publishedSnapshotId = published!.id;
      publishedSnapshotData = published!.data_snapshot;
      expect(published!.data_snapshot.results).toEqual(expect.arrayContaining([
        expect.objectContaining({ subject_name: "E2E Approval Science", subject_offering_id: ids.offering, result_value: 82, symbol: "A" }),
      ]));
      const outsiderPage = await outsiderContext.newPage();
      await signIn(outsiderPage, "outsider");
      expect([401,403,404]).toContain((await outsiderContext.request.get(path)).status());
    } finally {
      await Promise.all([guardianContext.close(), outsiderContext.close()]);
    }

    await adminPage.goto(`/assessment/results?offering=${ids.offering}&scheme=${ids.scheme}&class=${DEMO.registerClass10B}&term=1`);
    // The UI must expose the governed correction path without silently
    // changing an official result. No correction authorization exists here.
    await adminPage.reload();
    await adminPage.getByRole("button", { name: "Grading scale and version" }).click();
    await adminPage.getByRole("option", { name: /E2E Synthetic Approval Scale/ }).click();
    await adminPage.getByLabel("I confirm these verified results may become official and locked").check();
    // No authorized mark correction exists: the UI must not offer a
    // misleading submit path, and the immutable official row is unchanged.
    await expect(adminPage.getByRole("button", { name: "Reapprove corrected" })).toBeDisabled();
    await expect(adminPage.getByText("Reapproval requires an authorized corrected mark and completed re-verification.")).toBeVisible();
    const { count: officialCount, error: countError } = await service.from("official_results")
      .select("id", { count: "exact", head: true })
      .eq("enrolment_id", DEMO.learnerTomasEnrolmentId)
      .eq("subject_offering_id", ids.offering).eq("term_number", 1);
    expect(countError).toBeNull();
    expect(officialCount).toBe(1);
    
    // Governed correction: school management grants a bounded component
    // window, the assigned teacher corrects the mark, the portfolio HOD
    // re-verifies, and management can reapprove without erasing history.
    await adminPage.goto(`/assessment/marks/${ids.instance}`);
    await expect(adminPage.getByRole("heading", { name: "Governed correction" })).toBeVisible();
    const localDate = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Windhoek", day: "2-digit", month: "2-digit", year: "numeric",
    });
    const start = localDate.format(new Date(Date.now() - 24 * 60 * 60 * 1000));
    const expiry = localDate.format(new Date(Date.now() + 24 * 60 * 60 * 1000));
    for (const [id, value] of [
      ["#startDate-typed", start], ["#startTime-typed", "00:01"],
      ["#expiryDate-typed", expiry], ["#expiryTime-typed", "23:59"],
    ]) {
      await adminPage.locator(id).fill(value);
      await adminPage.locator(id).blur();
    }
    await adminPage.getByPlaceholder("Why must these marks be corrected?").fill(
      "Synthetic verification of audited result reissue",
    );
    await adminPage.getByRole("button", { name: "Authorise correction" }).click();
    await expect.poll(async () => {
      const { data, error } = await service.from("assessment_instances")
        .select("correction_pending").eq("id", ids.instance).single();
      if (error) throw new Error("Unable to inspect correction authorization");
      return data?.correction_pending;
    }).toBe(true);

    await page.reload();
    const correctedMark = page.getByRole("textbox", { name: "Mark for Sample, Tomas" });
    await expect(correctedMark).toBeEnabled();
    await correctedMark.fill("94");
    await correctedMark.blur();
    await expect.poll(async () => {
      const { data, error } = await service.from("learner_marks_current")
        .select("numeric_mark").eq("assessment_instance_id", ids.instance)
        .eq("enrolment_id", DEMO.learnerTomasEnrolmentId).single();
      if (error) throw new Error("Could not verify the governed corrected mark");
      return Number(data?.numeric_mark);
    }).toBe(94);
    // The mark-insert trigger moves the instance from locked to returned;
    // the mark-grid UI refreshes its server workflow before submission.
    await expect(page.getByRole("button", { name: "Submit for review" })).toBeEnabled();
    await page.getByRole("button", { name: "Submit for review" }).click();
    await expect.poll(async () => {
      const { data, error } = await service.from("assessment_instances")
        .select("status").eq("id", ids.instance).single();
      if (error) throw new Error("Unable to inspect corrected assessment submission");
      return data?.status;
    }).toBe("review");

    await hodPage.reload();
    await hodPage.getByRole("button", { name: "Verify", exact: true }).click();
    await expect.poll(async () => {
      const { data, error } = await service.from("assessment_instances")
        .select("status,correction_pending").eq("id", ids.instance).single();
      if (error) throw new Error("Unable to inspect corrected assessment verification");
      return data?.status === "verified" && !data?.correction_pending;
    }).toBe(true);

    // A different active scale with a valid effective period must not
    // silently regrade an already-official term, even after correction.
    // Test the separate, valid, active scale configured in the local fixture.
    // Once a version is activated, its period and bands are immutable.
    const { error: alternateScaleError } = await approver.rpc("approve_official_subject_result", {
      p_assessment_scheme_id: ids.scheme,
      p_enrolment_id: DEMO.learnerTomasEnrolmentId,
      p_term_number: 1,
      p_grading_scale_id: "e2f80000-0000-4000-8000-00000000000b",
    });
    expect(alternateScaleError?.message).toContain(
      "Corrected official result must reuse its original grading scale version",
    );
    const { count: unalteredCount, error: unalteredCountError } = await service.from("official_results")
      .select("id", { count: "exact", head: true })
      .eq("enrolment_id", DEMO.learnerTomasEnrolmentId)
      .eq("subject_offering_id", ids.offering).eq("term_number", 1);
    expect(unalteredCountError).toBeNull();
    expect(unalteredCount).toBe(1);

    // This is a disposable synthetic fixture: the version governing the
    // already-approved term may be superseded before an authorized correction.
    const { error: supersedeError } = await service.from("grading_scales")
      .update({ status: "superseded" }).eq("id", ids.scale);
    expect(supersedeError).toBeNull();
    const { error: changedBandError } = await service.from("grading_scale_bands")
      .update({ symbol: "CHANGED" }).eq("id", ids.band);
    expect(changedBandError?.message).toContain("Activated grading scale bands are immutable");
    const { error: changedPrecisionError } = await service.from("grading_scales")
      .update({ decimal_places: 2 }).eq("id", ids.scale);
    expect(changedPrecisionError?.message).toContain("Activated grading scale definition is immutable");

    await adminPage.goto(`/assessment/results?offering=${ids.offering}&scheme=${ids.scheme}&class=${DEMO.registerClass10B}&term=1`);
    await adminPage.getByRole("button", { name: "Grading scale and version" }).click();
    await expect(adminPage.getByRole("option", { name: /E2E Synthetic Approval Scale/ })).toBeVisible();
    await adminPage.getByRole("option", { name: /E2E Synthetic Approval Scale/ }).click();
    await adminPage.getByLabel("I confirm these verified results may become official and locked").check();
    const reapprove = adminPage.getByRole("button", { name: "Reapprove corrected" });
    await expect(reapprove).toBeEnabled();
    await reapprove.click();
    await expect.poll(async () => {
      const { data, error } = await service.from("official_results_current")
        .select("result_value").eq("enrolment_id", DEMO.learnerTomasEnrolmentId)
        .eq("subject_offering_id", ids.offering).eq("term_number", 1).single();
      if (error) throw new Error("Unable to inspect current corrected official result");
      return Number(data?.result_value);
    }).toBe(94);
    const { data: history, error: historyError } = await service.from("official_results")
      .select("id,result_value,symbol,superseded_at,supersedes_result_id,correction_authorization_id,calculation_snapshot,grading_definition_snapshot,grading_definition_fingerprint")
      .eq("enrolment_id", DEMO.learnerTomasEnrolmentId)
      .eq("subject_offering_id", ids.offering).eq("term_number", 1);
    expect(historyError).toBeNull();
    expect(history).toHaveLength(2);
    const oldResult = history?.find((row) => Number(row.result_value) === 82);
    const replacementResult = history?.find((row) => Number(row.result_value) === 94);
    expect(oldResult?.superseded_at).toBeTruthy();
    expect(replacementResult?.supersedes_result_id).toBe(oldResult?.id);
    expect(replacementResult?.correction_authorization_id).toBeTruthy();
    expect(oldResult?.symbol).toBe("A");
    expect(replacementResult?.symbol).toBe("A");
    for (const immutable of [oldResult, replacementResult]) {
      const snapshot = immutable?.calculation_snapshot as Record<string, unknown> | null;
      expect(snapshot?.grading_scale_reference_date).toBe("2026-04-28");
      expect(snapshot?.grading_scale_reference_basis).toBe("academic_term_end");
      expect(immutable?.grading_definition_fingerprint).toBeTruthy();
      expect((immutable?.grading_definition_snapshot as Record<string, unknown> | null)?.bands).toBeTruthy();
    }
    // The correction reused the exact original definition; both rows carry the
    // same fingerprint even though the scale was superseded in between.
    expect(oldResult?.grading_definition_fingerprint).toBe(replacementResult?.grading_definition_fingerprint);
    // Reapproval must never mutate the already published snapshot or artifact.
    const { data: frozen, error: frozenError } = await service.from("report_card_snapshots")
      .select("data_snapshot").eq("id", publishedSnapshotId).single();
    expect(frozenError).toBeNull();
    expect(frozen?.data_snapshot).toEqual(publishedSnapshotData);
    const historicalContext = await browser.newContext({ baseURL });
    try {
      await signInGuardian(await historicalContext.newPage());
      const historical = await historicalContext.request.get(`/api/report-card-documents/${publishedDocumentId}`);
      expect(historical.status()).toBe(200);
      expect(await historical.text()).toBe(publishedHtml);
    } finally {
      await historicalContext.close();
    }
    // A scale used by an approved result can never be returned to draft.
    const { error: draftReturnError } = await service.from("grading_scales")
      .update({ status: "draft" }).eq("id", ids.scale);
    expect(draftReturnError?.message).toMatch(/cannot return to draft|immutable/i);

  } finally {
    await Promise.all([hodContext.close(), adminContext.close()]);
  }
});
