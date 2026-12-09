import "server-only";

import { Buffer } from "node:buffer";

import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { mapCorrespondenceDocument } from "@/features/correspondence/server/queries";
import { renderCorrespondencePdf } from "@/features/correspondence/server/render-correspondence-pdf";
import type { OfficialDocumentHeaderModel } from "@/features/documents/server/official-document-header";
import {
  resolveCommunicationTransportAdapter,
  CommunicationPreSubmissionError,
  type CommunicationChannel,
  type CommunicationTemplateTransportContext,
  type CommunicationTransportAccepted,
  type CommunicationTransportInput,
} from "@/features/communications/server/transport-adapters";

type DeliveryJob = {
  id: string;
  tenant_id: string;
  school_id: string;
  message_id: string;
  recipient_id: string;
  channel: CommunicationChannel;
  provider_key: string | null;
  attempt_count: number;
};

type MessageRow = {
  id: string;
  channel: CommunicationChannel;
  subject: string | null;
  body: string;
  domain_type: string | null;
  domain_id: string | null;
  template_version_id: string | null;
  template_parameters: Record<string, unknown>;
};

type RecipientRow = {
  id: string;
  destination: string | null;
};

type TemplateVersionRow = {
  id: string;
  language: string;
  variables: unknown;
  status: string;
};

type ProviderTemplateBindingRow = {
  provider_key: string;
  provider_template_key: string;
  provider_language: string | null;
  approval_status: string;
  active: boolean;
  provider_config: Record<string, unknown>;
};

export type CommunicationDeliveryWorkerResult = {
  enabled: boolean;
  claimed: number;
  completed: number;
  failed: number;
  pending: number;
  retrying: number;
  dead: number;
  processing: number;
  uncertain: number;
  uncertainThisRun: number;
  staleRecovered: number;
  durationMs: number;
};

const CORRESPONDENCE_FIELDS =
  "id,tenant_id,school_id,lineage_id,revision_number,revises_document_id,revision_reason,status,template_key,document_date,recipient,attention,subject,body,closing,signatory_name,signatory_position,include_signature_block,attachments,author_user_id,created_at,updated_at,finalized_at,finalized_by_user_id,reference_number,header_snapshot,school_identity_snapshot,author_snapshot";

function safeAttachmentName(value: string) {
  return value.trim().replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "official-correspondence";
}

async function correspondencePdfAttachment(
  supabase: ReturnType<typeof createSupabaseAdminClient>,
  message: MessageRow,
) {
  if (message.domain_type !== "correspondence_finalized_pdf") return [];
  if (!message.domain_id) throw new Error("Correspondence PDF communication is missing its finalized document id.");

  const { data, error } = await supabase
    .from("correspondence_documents")
    .select(CORRESPONDENCE_FIELDS)
    .eq("id", message.domain_id)
    .single();

  if (error || !data) throw new Error(error?.message ?? "Finalized correspondence document not found.");
  const document = mapCorrespondenceDocument(data as Record<string, unknown>);
  if (document.status !== "finalized" || !document.headerSnapshot || !document.finalizedAt) {
    throw new Error("Correspondence email attachment must come from a finalized immutable revision.");
  }

  let logoBytes: Uint8Array | null = null;
  const header = document.headerSnapshot as OfficialDocumentHeaderModel;
  if (header.logoStoragePath) {
    const { data: logo } = await supabase.storage.from("school-document-assets").download(header.logoStoragePath);
    if (logo) logoBytes = new Uint8Array(await logo.arrayBuffer());
  }

  const rendered = await renderCorrespondencePdf({ document, header, logoBytes });
  if (rendered.bytes.byteLength > 10 * 1024 * 1024) {
    throw new Error("Finalized correspondence PDF exceeds the 10 MB email attachment limit.");
  }

  return [{
    filename: `${safeAttachmentName(document.referenceNumber ?? document.subject)}-r${document.revisionNumber}.pdf`,
    contentBase64: Buffer.from(rendered.bytes).toString("base64"),
    contentType: "application/pdf",
  }];
}

async function loadTemplateTransportContext(
  supabase: ReturnType<typeof createSupabaseAdminClient>,
  message: MessageRow,
  providerKey: string | null,
): Promise<CommunicationTemplateTransportContext | null> {
  if (!message.template_version_id) return null;
  if (!providerKey) throw new Error("A provider key is required for template-bound communications.");

  const [{ data: version, error: versionError }, { data: binding, error: bindingError }] = await Promise.all([
    supabase
      .from("communication_template_versions")
      .select("id,language,variables,status")
      .eq("id", message.template_version_id)
      .single(),
    supabase
      .from("communication_provider_template_bindings")
      .select("provider_key,provider_template_key,provider_language,approval_status,active,provider_config")
      .eq("template_version_id", message.template_version_id)
      .eq("provider_key", providerKey)
      .single(),
  ]);

  if (versionError || !version) {
    throw new Error(versionError?.message ?? "Communication template version not found.");
  }
  if (bindingError || !binding) {
    throw new Error(bindingError?.message ?? `No provider template binding exists for ${providerKey}.`);
  }

  const versionRow = version as TemplateVersionRow;
  const bindingRow = binding as ProviderTemplateBindingRow;
  if (versionRow.status !== "approved") throw new Error("Communication template version is no longer approved.");
  if (!bindingRow.active || bindingRow.approval_status !== "approved") {
    throw new Error(`Provider template binding for ${providerKey} is not active and approved.`);
  }

  return {
    versionId: versionRow.id,
    language: versionRow.language,
    variables: versionRow.variables,
    parameters: message.template_parameters ?? {},
    providerTemplateKey: bindingRow.provider_template_key,
    providerLanguage: bindingRow.provider_language,
    providerConfig: bindingRow.provider_config ?? {},
  };
}

export async function processCommunicationDeliveryQueue(limit = 25): Promise<CommunicationDeliveryWorkerResult> {
  const startedAt = Date.now();
  if (process.env.COMMUNICATIONS_ENABLED !== "true") {
    return {
      enabled: false,
      claimed: 0,
      completed: 0,
      failed: 0,
      pending: 0,
      retrying: 0,
      dead: 0,
      processing: 0,
      uncertain: 0,
      uncertainThisRun: 0,
      staleRecovered: 0,
      durationMs: Date.now() - startedAt,
    };
  }

  const supabase = createSupabaseAdminClient();
  const boundedLimit = Math.max(1, Math.min(limit, 100));

  const { data: recovered, error: recoveryError } = await supabase.rpc("recover_stale_communication_delivery_jobs", {
    p_stale_after_minutes: 15,
    p_limit: boundedLimit,
  });
  if (recoveryError) throw new Error("Unable to recover stale communication delivery jobs.");

  const { data: claimed, error: claimError } = await supabase.rpc("claim_communication_delivery_jobs", {
    p_limit: boundedLimit,
  });
  if (claimError) throw new Error(`Unable to claim communication delivery jobs: ${claimError.message}`);

  const jobs = (claimed ?? []) as DeliveryJob[];
  let completed = 0;
  let failed = 0;
  let uncertainThisRun = 0;

  for (const job of jobs) {
    let submissionStarted = false;
    let accepted: CommunicationTransportAccepted | null = null;
    try {
      const [{ data: message, error: messageError }, { data: recipient, error: recipientError }] = await Promise.all([
        supabase
          .from("communication_messages")
          .select("id,channel,subject,body,domain_type,domain_id,template_version_id,template_parameters")
          .eq("id", job.message_id)
          .single(),
        supabase.from("communication_recipients").select("id,destination").eq("id", job.recipient_id).single(),
      ]);

      if (messageError || !message) throw new Error(messageError?.message ?? "Communication message not found.");
      if (recipientError || !recipient) throw new Error(recipientError?.message ?? "Communication recipient not found.");

      const messageRow = message as MessageRow;
      const recipientRow = recipient as RecipientRow;
      if (messageRow.channel !== job.channel) throw new Error("Communication job channel does not match its message.");

      const template = await loadTemplateTransportContext(supabase, messageRow, job.provider_key);
      const attachments = job.channel === "email"
        ? await correspondencePdfAttachment(supabase, messageRow)
        : [];
      const adapter = resolveCommunicationTransportAdapter(job.channel, job.provider_key);
      const input: CommunicationTransportInput = {
        jobId: job.id,
        attemptCount: job.attempt_count,
        providerKey: job.provider_key,
        channel: job.channel,
        destination: recipientRow.destination,
        subject: messageRow.subject,
        body: messageRow.body,
        template,
        attachments,
      };
      const { data: submissionFence, error: submissionFenceError } = await supabase.rpc(
        "fence_communication_delivery_submission",
        { p_job_id: job.id, p_attempt_number: job.attempt_count },
      );
      if (submissionFenceError) throw new Error("Unable to fence communication delivery submission.");
      if (!submissionFence) continue;
      submissionStarted = true;
      accepted = await adapter.send(input);

      const { error: completeError } = await supabase.rpc("complete_communication_delivery_job", {
        p_job_id: job.id,
        p_provider_key: accepted.providerKey,
        p_provider_message_id: accepted.providerMessageId,
        p_attempt_number: job.attempt_count,
      });
      if (completeError) throw new Error(`Unable to complete communication delivery job: ${completeError.message}`);
      completed += 1;
    } catch (error) {
      // Once submission has started, a timeout or failed persistence can mean
      // the provider already accepted the message. Do not automatically resend.
      // The processing job remains visible for governed reconciliation.
      if (submissionStarted && !(error instanceof CommunicationPreSubmissionError)) {
        uncertainThisRun += 1;
        const uncertainty = accepted?.providerMessageId
          ? await supabase.rpc("record_communication_delivery_acceptance", {
              p_job_id: job.id,
              p_attempt_number: job.attempt_count,
              p_provider_key: accepted.providerKey,
              p_provider_message_id: accepted.providerMessageId,
            })
          : await supabase.rpc("mark_communication_delivery_uncertain", {
              p_job_id: job.id,
              p_attempt_number: job.attempt_count,
              p_provider_key: job.provider_key,
              p_provider_message_id: null,
              p_error: "Provider submission outcome requires reconciliation",
            });
        if (uncertainty.error) console.error("communication uncertainty state update failed", job.id);
        console.error("communication submission requires reconciliation", job.id, { channel: job.channel, providerKey: job.provider_key ?? "unconfigured" });
        continue;
      }
      failed += 1;
      const message = error instanceof Error ? error.message : "Unknown communication transport error";
      console.error("communication delivery job failed", job.id, { channel: job.channel, providerKey: job.provider_key ?? "unconfigured" });

      const { error: failError } = await supabase.rpc("fail_communication_delivery_job", {
        p_job_id: job.id,
        p_error: message,
        p_retry_after_seconds: 300,
        p_max_attempts: 5,
        p_attempt_number: job.attempt_count,
      });
      if (failError) console.error("communication delivery failure state update failed", job.id);
    }
  }

  const { data: queueRows, error: queueError } = await supabase
    .from("communication_delivery_jobs")
    .select("status")
    .in("status", ["pending", "retry", "dead", "processing", "uncertain"])
    .limit(500);
  if (queueError) throw new Error(`Unable to inspect communication delivery queue: ${queueError.message}`);

  return {
    enabled: true,
    claimed: jobs.length,
    completed,
    failed,
    pending: (queueRows ?? []).filter((row) => row.status === "pending").length,
    retrying: (queueRows ?? []).filter((row) => row.status === "retry").length,
    dead: (queueRows ?? []).filter((row) => row.status === "dead").length,
    processing: (queueRows ?? []).filter((row) => row.status === "processing").length,
    uncertain: (queueRows ?? []).filter((row) => row.status === "uncertain").length,
    uncertainThisRun,
    staleRecovered: Number(recovered ?? 0),
    durationMs: Date.now() - startedAt,
  };
}
