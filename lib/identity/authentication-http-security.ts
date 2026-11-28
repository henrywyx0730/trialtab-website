export const AUTHENTICATION_HTTP_MAX_BODY_BYTES = 8 * 1024;

export type AuthenticationHttpErrorCode =
  | "INVALID_REQUEST"
  | "PAYLOAD_TOO_LARGE"
  | "REQUEST_REJECTED";

export class AuthenticationHttpError extends Error {
  constructor(readonly code: AuthenticationHttpErrorCode) {
    super("Authentication request rejected.");
    this.name = "AuthenticationHttpError";
  }
}

function reject(code: AuthenticationHttpErrorCode): never {
  throw new AuthenticationHttpError(code);
}

export function validatePreAuthenticationMutationRequest(
  request: Request,
  applicationOrigin: string
) {
  // An absent Sec-Fetch-Site (Safari before 16.4) is accepted; the exact Origin and the
  // JSON content type (which forces a CORS preflight cross-origin) still apply.
  const site = request.headers.get("sec-fetch-site");
  if (
    request.method !== "POST" ||
    request.headers.get("origin") !== applicationOrigin ||
    (site !== null && site !== "same-origin")
  ) {
    reject("REQUEST_REJECTED");
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (
    contentType.split(";", 1)[0].trim().toLowerCase() !== "application/json"
  ) {
    reject("REQUEST_REJECTED");
  }
}

export async function readBoundedJsonObject(
  request: Request,
  maximumBytes = AUTHENTICATION_HTTP_MAX_BODY_BYTES
): Promise<Record<string, unknown>> {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (
      !Number.isSafeInteger(parsedLength) ||
      parsedLength < 0 ||
      parsedLength > maximumBytes
    ) {
      reject("PAYLOAD_TOO_LARGE");
    }
  }

  if (!request.body) reject("INVALID_REQUEST");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximumBytes) {
        await reader.cancel();
        reject("PAYLOAD_TOO_LARGE");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof AuthenticationHttpError) throw error;
    reject("INVALID_REQUEST");
  }

  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const parsed: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    );
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      reject("INVALID_REQUEST");
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof AuthenticationHttpError) throw error;
    reject("INVALID_REQUEST");
  }
}

export function authenticationJsonResponse(
  body: Record<string, unknown>,
  status: number
) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      Vary: "Origin, Sec-Fetch-Site",
    },
  });
}
