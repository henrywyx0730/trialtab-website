type AuthenticationContextResponse = Readonly<{
  authenticated?: boolean;
  csrfToken?: string;
}>;

export async function authenticatedMutationFetch(
  input: RequestInfo | URL,
  init: RequestInit
) {
  const contextResponse = await fetch("/api/auth/me", {
    cache: "no-store",
    credentials: "same-origin",
  });
  if (!contextResponse.ok) return contextResponse;

  const context = (await contextResponse.json()) as AuthenticationContextResponse;
  if (!context.authenticated || typeof context.csrfToken !== "string") {
    return Response.json(
      { error: "AUTHENTICATION_UNAVAILABLE" },
      { status: 503, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const headers = new Headers(init.headers);
  headers.set("x-numt-csrf", context.csrfToken);
  return fetch(input, {
    ...init,
    credentials: "same-origin",
    headers,
  });
}
