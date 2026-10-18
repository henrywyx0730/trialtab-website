type AuthenticationContextResponse = Readonly<{
  authenticated?: boolean;
  csrfToken?: string;
}>;

export type BrowserFetch = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

export function fetchAuthenticationContext(
  fetchImplementation?: BrowserFetch
) {
  if (!fetchImplementation) {
    return fetch("/api/auth/me", {
      cache: "no-store",
      credentials: "same-origin",
    });
  }
  return fetchImplementation("/api/auth/me", {
    cache: "no-store",
    credentials: "same-origin",
  });
}

export async function authenticatedMutationFetch(
  input: RequestInfo | URL,
  init: RequestInit,
  fetchImplementation?: BrowserFetch
) {
  const contextResponse = await fetchAuthenticationContext(fetchImplementation);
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
  return (fetchImplementation ?? fetch)(input, {
    ...init,
    credentials: "same-origin",
    headers,
  });
}
