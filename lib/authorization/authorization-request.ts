import {
  AuthorizationError,
  type AuthorizationResource,
  type ResourceTournamentAdminContext,
  type TournamentAdminContext,
} from "./authorization";
import { SessionSecurityError } from "../identity/session";

type StrictAuthenticationContext = {
  user: { id: string; status: "ACTIVE" };
  session: { id: string };
};

type StrictAuthenticationOperation = (
  request: Request,
  now: Date
) => Promise<StrictAuthenticationContext>;

export type AuthenticatedAuthorizationPolicy = {
  requireTournamentAdmin(input: {
    userId: string;
    tournamentId: string;
  }): Promise<TournamentAdminContext>;
  requireResourceTournamentAdmin(input: {
    userId: string;
    resource: AuthorizationResource;
  }): Promise<ResourceTournamentAdminContext>;
};

function mapAuthenticationFailure(error: unknown): never {
  if (error instanceof AuthorizationError) throw error;
  if (error instanceof SessionSecurityError) {
    if (
      error.code === "SESSION_STORE_FAILED" ||
      error.code === "INVALID_CONFIGURATION"
    ) {
      throw new AuthorizationError("SERVICE_UNAVAILABLE");
    }
    if (error.code === "CSRF_REJECTED") {
      throw new AuthorizationError("FORBIDDEN");
    }
    throw new AuthorizationError("AUTHENTICATION_REQUIRED");
  }
  throw new AuthorizationError("SERVICE_UNAVAILABLE");
}

export function createAuthenticatedAuthorizationService(options: {
  policy: AuthenticatedAuthorizationPolicy;
  resolveAuthenticatedRequest: StrictAuthenticationOperation;
  validateAuthenticatedRequestMutation: StrictAuthenticationOperation;
}) {
  async function authenticate(
    operation: StrictAuthenticationOperation,
    request: Request,
    now?: Date
  ) {
    try {
      return await operation(request, now ?? new Date());
    } catch (error) {
      mapAuthenticationFailure(error);
    }
  }

  async function requireTournamentAdminForRead(
    request: Request,
    tournamentId: string,
    now?: Date
  ) {
    const authenticated = await authenticate(
      options.resolveAuthenticatedRequest,
      request,
      now
    );
    const authorized = await options.policy.requireTournamentAdmin({
      userId: authenticated.user.id,
      tournamentId,
    });
    return { ...authorized, sessionId: authenticated.session.id };
  }

  async function authenticateMutation(request: Request, now?: Date) {
    const authenticated = await authenticate(
      options.validateAuthenticatedRequestMutation,
      request,
      now
    );
    return {
      userId: authenticated.user.id,
      sessionId: authenticated.session.id,
    };
  }

  async function authenticateRead(request: Request, now?: Date) {
    const authenticated = await authenticate(
      options.resolveAuthenticatedRequest,
      request,
      now
    );
    return {
      userId: authenticated.user.id,
      sessionId: authenticated.session.id,
    };
  }

  async function requireTournamentAdminForMutation(
    request: Request,
    tournamentId: string,
    now?: Date
  ) {
    const authenticated = await authenticate(
      options.validateAuthenticatedRequestMutation,
      request,
      now
    );
    const authorized = await options.policy.requireTournamentAdmin({
      userId: authenticated.user.id,
      tournamentId,
    });
    return { ...authorized, sessionId: authenticated.session.id };
  }

  async function requireResourceAdminForRead(
    request: Request,
    resource: AuthorizationResource,
    now?: Date
  ) {
    const authenticated = await authenticate(
      options.resolveAuthenticatedRequest,
      request,
      now
    );
    const authorized = await options.policy.requireResourceTournamentAdmin({
      userId: authenticated.user.id,
      resource,
    });
    return { ...authorized, sessionId: authenticated.session.id };
  }

  async function requireResourceAdminForMutation(
    request: Request,
    resource: AuthorizationResource,
    now?: Date
  ) {
    const authenticated = await authenticate(
      options.validateAuthenticatedRequestMutation,
      request,
      now
    );
    const authorized = await options.policy.requireResourceTournamentAdmin({
      userId: authenticated.user.id,
      resource,
    });
    return { ...authorized, sessionId: authenticated.session.id };
  }

  return {
    authenticateRead,
    authenticateMutation,
    requireTournamentAdminForRead,
    requireTournamentAdminForMutation,
    requireResourceAdminForRead,
    requireResourceAdminForMutation,
  };
}
