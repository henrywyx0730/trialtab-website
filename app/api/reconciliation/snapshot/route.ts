export async function POST(request: Request) {
  const { handleReconciliationSnapshot } = await import(
    "@/lib/reconciliation/snapshot-http.server"
  );
  return handleReconciliationSnapshot(request);
}
