import { getCommunicationDeliveryDiagnostics } from "@/features/communications/server/diagnostics";

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Windhoek",
});

function formatDate(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : dateFormat.format(date);
}

export async function DeliveryDiagnosticsPanel({ schoolId }: { schoolId: string }) {
  const result = await getCommunicationDeliveryDiagnostics(schoolId)
    .then((rows) => ({ rows, unavailable: false }))
    .catch(() => ({ rows: [], unavailable: true }));
  const attention = result.rows.filter((row) => ["uncertain", "processing", "dead", "retry"].includes(row.status));
  return (
    <section aria-labelledby="communication-recovery-heading" className="mt-6 rounded-[var(--radius-md)] border border-border-subtle bg-surface p-4 sm:p-5">
      <h2 id="communication-recovery-heading" className="text-sm font-semibold">Communications delivery recovery</h2>
      <p className="mt-1 text-sm text-muted-foreground">Read-only delivery diagnostics for this school. Uncertain submissions must be reconciled against provider evidence before any further delivery attempt.</p>
      {result.unavailable ? (
        <p role="status" className="mt-3 text-sm text-muted-foreground">Delivery diagnostics are currently unavailable.</p>
      ) : (
        <>
          <p className="mt-3 text-xs text-muted-foreground">Showing jobs requiring attention among the latest 100 delivery records. This is not a complete queue count. Times are shown in Namibia time.</p>
          {attention.length === 0 ? (
            <p className="mt-3 text-sm">No jobs requiring attention in the returned records.</p>
          ) : (
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {attention.map((row) => (
                <article key={row.deliveryJobId} className="min-w-0 rounded-[var(--radius-sm)] border border-border-subtle p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium capitalize">{row.channel}</p>
                    <span className="text-xs font-semibold">{row.status === "uncertain" ? "Needs reconciliation" : row.status === "dead" ? "Failed" : row.status === "retry" ? "Retry scheduled" : "Processing"}</span>
                  </div>
                  <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">Attempts</dt><dd>{row.attemptCount}</dd>
                    <dt className="text-muted-foreground">Last attempt</dt><dd>{formatDate(row.lastAttemptAt)}</dd>
                    <dt className="text-muted-foreground">Job reference</dt><dd className="break-all">{row.deliveryJobId}</dd>
                  </dl>
                </article>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
