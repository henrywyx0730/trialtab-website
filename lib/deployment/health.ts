const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

export function handleLivenessRequest() {
  return Response.json({ ok: true }, { headers: NO_STORE_HEADERS });
}

export function createReadinessHandler(probe: () => Promise<void>) {
  return async function handleReadinessRequest() {
    try {
      await probe();
      return Response.json({ ok: true }, { headers: NO_STORE_HEADERS });
    } catch {
      return Response.json(
        { ok: false },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
  };
}
