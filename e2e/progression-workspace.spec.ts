import { createClient } from "@supabase/supabase-js";
import { expect, test } from "@playwright/test";
import { DEMO, SYNTHETIC_ACCOUNTS } from "./support/accounts.mjs";
import { localSupabaseStatus } from "./support/local-supabase.mjs";
import { resolveE2EEnvironment } from "./support/env-guard.mjs";
import { mergedProjectEnv } from "../scripts/env-file.mjs";
import { signIn } from "./support/session";

const target = resolveE2EEnvironment(mergedProjectEnv(process.cwd())).target;
test.skip(target !== "local", "Progression lifecycle acceptance is restricted to isolated local Supabase.");

const NEXT_YEAR = 2027;
const RESULT_SUBJECT_ID = "e2e93000-0000-4000-8000-000000000001";
const RESULT_OFFERING_ID = "e2e94000-0000-4000-8000-000000000001";


function serviceClient() {
  const local = localSupabaseStatus({ projectRoot: process.cwd() });
  return createClient(local.API_URL, local.SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function ensureNextYear(service: ReturnType<typeof serviceClient>, page: import("@playwright/test").Page) {
  await signIn(page, "admin");
  await page.goto("/school/setup?year=2027");
  await expect(page.getByRole("heading", { name: "Academic setup · 2027" })).toBeVisible();
  const { data: year, error: yearError } = await service.from("academic_years")
    .select("id").eq("school_id", DEMO.schoolId).eq("year", NEXT_YEAR).maybeSingle();
  expect(yearError).toBeNull();
  if (!year) {
    await page.locator('[aria-controls="academic-year-editor"]').click();
    const form = page.locator("#academic-year-editor");
    await form.locator('[name="year"]').fill(String(NEXT_YEAR));
    await form.locator("#startsOn-typed").fill("01/01/2027");
    await form.locator("#endsOn-typed").fill("31/12/2027");
    await form.locator("#endsOn-typed").press("Tab");
    await form.getByRole("button", { name: "Save academic year" }).click();
    await expect(form).toHaveCount(0);
  }
  await page.reload();
  const gradePanel = page.getByRole("tabpanel", { name: "Grades" });
  await gradePanel.getByRole("button", { name: "Add / update grade" }).click();
  await gradePanel.getByLabel("Grade code").fill("G11");
  await gradePanel.getByLabel("Display name").fill("Grade 11 E2E configured");
  await gradePanel.getByRole("button", { name: "Save grade" }).click();
  await expect(page.locator("#academic-grade-form")).toHaveCount(0);
  const { data: grade, error: gradeError } = await service.from("grades")
    .select("id,grade_code").eq("school_id", DEMO.schoolId).eq("academic_year", NEXT_YEAR)
    // The legacy upsert RPC stores grade codes lowercase; setup/update paths
    // display the canonical uppercase form. Match the persisted identity
    // case-insensitively so this acceptance test verifies the actual workflow.
    .ilike("grade_code", "G11").single();
  expect(gradeError).toBeNull();
  if (!grade) throw new Error("Configured destination grade missing");
  await page.getByRole("tab", { name: "Classes", exact: true }).click();
  const panel = page.getByRole("tabpanel", { name: "Classes" });
  await panel.getByRole("button", { name: "Add register class" }).click();
  const form = page.locator("#academic-class-form");
  await form.getByRole("button", { name: "Grade", exact: true }).click();
  await page.getByRole("option", { name: /Grade 11 E2E configured/ }).click();
  await form.getByLabel("Class code").fill("11E2E");
  await form.getByLabel("Display name").fill("Grade 11/E2E configured");
  await form.getByRole("button", { name: "Save class" }).click();
  await expect(form).toHaveCount(0);
  const { data: klass, error: classError } = await service.from("register_classes")
    .select("id").eq("school_id", DEMO.schoolId).eq("academic_year", NEXT_YEAR)
    .eq("grade_id", grade.id).ilike("class_code", "11E2E").single();
  expect(classError).toBeNull();
  if (!klass) throw new Error("Configured destination class missing");
  return { gradeId: grade.id, classId: klass.id, gradeCode: grade.grade_code };
}

test("school leadership completes generate, override, approve, lock and publish", async ({ page }) => {
  test.setTimeout(300_000);
  const service = serviceClient();
  const configured = await ensureNextYear(service, page);

  const run = crypto.randomUUID().slice(0, 8);
  const learnerId = crypto.randomUUID();
  const enrolmentId = crypto.randomUUID();
  const ruleSetId = crypto.randomUUID();
  const adminUserId = SYNTHETIC_ACCOUNTS.admin.userId;

  const { error: learnerError } = await service.from("learners").insert({
    id: learnerId,
    tenant_id: DEMO.tenantId,
    first_names: "Progression",
    surname: run.toUpperCase(),
  });
  expect(learnerError).toBeNull();

  const { error: enrolmentError } = await service.from("enrolments").insert({
    id: enrolmentId,
    tenant_id: DEMO.tenantId,
    school_id: DEMO.schoolId,
    learner_id: learnerId,
    academic_year: 2026,
    grade_id: DEMO.gradeTenId,
    register_class_id: DEMO.registerClass10A,
    admission_number: `PROG-${run}`,
    enrolled_from: new Date(Date.now() - 60 * 86_400_000).toISOString().slice(0, 10),
    status: "current",
  });
  expect(enrolmentError).toBeNull();

  // A canonical approved result supplies the engine's evidence term. Create the
  // subject and offering in this spec so it does not depend on QA-only fixtures.
  const { error: subjectError } = await service.from("subjects").upsert({
    id: RESULT_SUBJECT_ID,
    tenant_id: DEMO.tenantId,
    school_id: DEMO.schoolId,
    subject_code: `PROG${run}`,
    display_name: "E2E Progression Evidence",
    status: "active",
  }, { onConflict: "id" });
  expect(subjectError).toBeNull();
  const { error: offeringError } = await service.from("subject_offerings").upsert({
    id: RESULT_OFFERING_ID,
    tenant_id: DEMO.tenantId,
    school_id: DEMO.schoolId,
    academic_year: 2026,
    subject_id: RESULT_SUBJECT_ID,
    grade_id: DEMO.gradeTenId,
    periods_per_cycle: 4,
    status: "active",
  }, { onConflict: "id" });
  expect(offeringError).toBeNull();

  const { error: resultError } = await service.from("official_results").insert({
    tenant_id: DEMO.tenantId,
    school_id: DEMO.schoolId,
    academic_year: 2026,
    enrolment_id: enrolmentId,
    learner_id: learnerId,
    subject_offering_id: RESULT_OFFERING_ID,
    term_number: 1,
    result_value: 82,
    symbol: "A",
    assessment_scheme_key: "E2E_PROGRESSION_FIXTURE",
    assessment_scheme_version: "v1",
    calculation_snapshot: { synthetic_fixture_only: true },
    approved_by_user_id: adminUserId,
  });
  expect(resultError).toBeNull();

  const { error: ruleSetError } = await service.from("promotion_rule_sets").insert({
    id: ruleSetId,
    tenant_id: DEMO.tenantId,
    school_id: DEMO.schoolId,
    academic_year: 2026,
    grade_id: DEMO.gradeTenId,
    rule_set_key: `E2E_PROGRESSION_${run}`,
    version: "v1",
    result_term_number: 1,
    pass_outcome: "promoted",
    fail_outcome: "not_promoted",
    effective_from: "2026-01-01",
    status: "draft",
    created_by_user_id: adminUserId,
  });
  expect(ruleSetError).toBeNull();
  const { error: conditionError } = await service.from("promotion_rule_conditions").insert({
    tenant_id: DEMO.tenantId,
    school_id: DEMO.schoolId,
    promotion_rule_set_id: ruleSetId,
    condition_code: "MIN_AVERAGE",
    condition_type: "minimum_overall_average",
    threshold: 50,
    required: true,
    sort_order: 10,
  });
  expect(conditionError).toBeNull();
  // Conditions are editable only while the version is draft; activate afterwards.
  const { error: activateError } = await service.from("promotion_rule_sets")
    .update({ status: "active" }).eq("id", ruleSetId);
  expect(activateError).toBeNull();

  await signIn(page, "admin");
  await page.goto(`/school/progression?grade=${DEMO.gradeTenId}`);
  await expect(page.getByRole("heading", { name: "Year-end progression" })).toBeVisible();

  // Stable row identity; display formatting may normalise the composed name.
  const row = page.getByTestId(`progression-learner-${enrolmentId}`);
  await expect(row).toBeVisible();

  // Generate. The row re-renders from the canonical decision, so wait for the
  // next step rather than for a transient toast.
  await row.getByRole("button", { name: "Generate recommendation" }).click();
  await expect(row.getByRole("button", { name: "Override outcome" })).toBeVisible({ timeout: 30_000 });

  // Reasoned override: promoted into Grade 11.
  await expect(async () => {
    if (!(await row.getByRole("button", { name: "Override outcome" }).isVisible().catch(() => false))) {
      // A previously opened editor may still be showing.
      await row.getByRole("button", { name: "Close override" }).click().catch(() => {});
    }
    await row.getByRole("button", { name: "Override outcome" }).click();
    await expect(row.getByLabel("Reason for override")).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });

  await row.getByRole("button", { name: "Outcome", exact: true }).click();
  const outcomeList = page.getByRole("listbox");
  await outcomeList.getByRole("option", { name: "Promoted", exact: true }).click();
  await expect(outcomeList).toHaveCount(0);
  await row.getByRole("button", { name: /Destination grade/ }).click();
  const gradeList = page.getByRole("listbox");
  await gradeList.getByRole("option", { name: configured.gradeCode, exact: true }).click();
  await expect(gradeList).toHaveCount(0);
  await row.getByLabel("Reason for override").fill("Synthetic approved promotion");
  const saveOverride = row.getByRole("button", { name: "Save override" });
  await expect(saveOverride).toBeEnabled();
  await saveOverride.click();
  // The row re-renders with the approved-state actions when the override persists.
  await expect(row.getByRole("button", { name: "Approve decision" })).toBeVisible({ timeout: 30_000 });
  // Authoritative check that the override persisted the promoted outcome and the
  // Grade 11 destination; without this the publish step has no valid class.
  await expect.poll(async () => {
    const { data } = await service.from("year_end_progressions")
      .select("outcome,destination_grade_code").eq("enrolment_id", enrolmentId).single();
    return `${data?.outcome}:${data?.destination_grade_code}`;
  }, { timeout: 20_000 }).toBe(`promoted:${configured.gradeCode}`);

  // Approve and lock.
  await row.getByRole("button", { name: "Approve decision" }).click();
  await expect(row.getByRole("button", { name: "Lock decision" })).toBeVisible({ timeout: 30_000 });
  await row.getByRole("button", { name: "Lock decision" }).click();
  await expect(row.getByRole("button", { name: /Destination class/ })).toBeVisible({ timeout: 30_000 });

  // Publish to the next year's class with explicit confirmation.
  await row.getByRole("button", { name: /Destination class/ }).click();
  const classOptions = page.getByRole("listbox").getByRole("option");
  await expect(classOptions.first()).toBeVisible({ timeout: 20_000 });
  await classOptions.filter({ hasText: "Grade 11/E2E configured" }).first().click();
  await row.getByRole("checkbox").check();
  await row.getByRole("button", { name: "Publish rollover" }).click();
  // Surface the governed outcome: poll the canonical receipt and, if it never
  // appears, fail with whatever message the workspace actually showed.
  let receiptPublished = false;
  await expect.poll(async () => {
    const { count } = await service.from("year_end_progression_publications")
      .select("id", { count: "exact", head: true }).eq("source_enrolment_id", enrolmentId);
    receiptPublished = (count ?? 0) === 1;
    return receiptPublished;
  }, { timeout: 45_000 }).toBe(true).catch(async () => {
    const messages = await page.locator('[role="status"], [role="alert"]').allInnerTexts();
    throw new Error(`Publish did not create a receipt. Visible messages: ${JSON.stringify(messages)}`);
  });
  // Receipts come from the append-only publication table, so they remain visible
  // after the source enrolment closes.
  await page.goto(`/school/progression?grade=${DEMO.gradeTenId}`);
  const receiptsRegion = page.getByRole("region", { name: "Published rollovers" });
  // The receipt is the authoritative evidence. Its learner name may be withheld
  // from this actor once the source enrolment closes, so assert the canonical
  // transition and outcome, which operators must always see.
  await expect(receiptsRegion.getByText(new RegExp(`2026 → ${NEXT_YEAR}`)).first()).toBeVisible({ timeout: 30_000 });
  await expect(receiptsRegion.getByText(/Published \d{2}\/\d{2}\/\d{4}/).first()).toBeVisible();
  await expect(receiptsRegion.getByText(/promoted/i).first()).toBeVisible();

  // Canonical evidence: source closed, one destination enrolment, append-only receipt.
  const { data: source, error: sourceError } = await service.from("enrolments")
    .select("status,enrolled_to").eq("id", enrolmentId).single();
  expect(sourceError).toBeNull();
  expect(source?.status).toBe("completed");
  const { data: destination, error: destinationError } = await service.from("enrolments")
    .select("id,status,academic_year,grade_id,register_class_id").eq("learner_id", learnerId)
    .eq("academic_year", NEXT_YEAR).maybeSingle();
  expect(destinationError).toBeNull();
  expect(destination?.status).toBe("current");
  expect(destination?.grade_id).toBe(configured.gradeId);
  expect(destination?.register_class_id).toBe(configured.classId);
  const { data: progression, error: progressionError } = await service.from("year_end_progressions")
    .select("id,status,outcome,destination_grade_code,override_reason").eq("enrolment_id", enrolmentId).single();
  expect(progressionError).toBeNull();
  expect(progression?.status).toBe("locked");
  expect(progression?.outcome).toBe("promoted");
  expect(progression?.destination_grade_code).toBe(configured.gradeCode);
  // The canonical override nulls the row-level reason whenever the outcome matches
  // the engine recommendation (a destination-grade-only change). The reason is
  // still recorded: assert it in the governed audit trail instead.
  const { data: overrideAudit, error: overrideAuditError } = await service.from("audit_events")
    .select("metadata").eq("entity_id", progression?.id ?? "").eq("event_type", "progression.overridden")
    .order("occurred_at", { ascending: false }).limit(1).maybeSingle();
  expect(overrideAuditError).toBeNull();
  expect(JSON.stringify(overrideAudit?.metadata ?? {})).toContain("Synthetic approved promotion");
  const { count: receipts } = await service.from("year_end_progression_publications")
    .select("id", { count: "exact", head: true }).eq("progression_id", progression?.id);
  expect(receipts).toBe(1);
});

/** Fails with the widest offending elements when the document scrolls sideways. */
async function expectNoDocumentOverflow(page: import("@playwright/test").Page) {
  const report = await page.evaluate(() => {
    const root = document.documentElement;
    if (root.scrollWidth <= root.clientWidth + 1) return null;
    const offenders: string[] = [];
    for (const element of Array.from(document.querySelectorAll("body *"))) {
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right > root.clientWidth + 1 || rect.left < -1) {
        const cls = typeof element.className === "string" ? element.className.slice(0, 90) : "";
        offenders.push(`${element.tagName.toLowerCase()}.${cls} [${Math.round(rect.left)}..${Math.round(rect.right)}]`);
        if (offenders.length >= 6) break;
      }
    }
    return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth, offenders };
  });
  expect(report, `Horizontal document overflow: ${JSON.stringify(report)}`).toBeNull();
}

test("progression workspace has no horizontal overflow at 390, 768 and 1440 in both themes", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await signIn(page, "admin");
  await page.goto(`/school/progression?grade=${DEMO.gradeTenId}`);
  await expect(page.getByRole("heading", { name: "Year-end progression" })).toBeVisible();
  // Measure the document, not one container: a clipped sticky shell can hide
  // sidebar-induced overflow from a section-level scrollWidth check.
  for (const width of [390, 768, 1440]) {
    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 950 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      await expectNoDocumentOverflow(page);
      // Full-page capture: an element screenshot of `main` is clipped by the
      // sticky top and bottom chrome and cannot evidence the real layout.
      await testInfo.attach(`progression-${width}-${theme}.png`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    }
  }
});
