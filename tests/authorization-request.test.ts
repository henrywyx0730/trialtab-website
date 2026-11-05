import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import {
  AuthorizationError,
  type TournamentAdminContext,
} from "../lib/authorization/authorization";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import {
  createAuthenticatedAuthorizationService,
  type AuthenticatedAuthorizationPolicy,
} from "../lib/authorization/authorization-request";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import { SessionSecurityError } from "../lib/identity/session";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import { createSessionLifecycleService } from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

const adminContext: TournamentAdminContext = {
  userId: "admin-a",
  tournamentId: "tournament-a",
  membershipId: "membership-admin-a",
};

function authenticated(userId = "admin-a") {
  return {
    user: { id: userId, status: "ACTIVE" as const },
    session: { id: `session-${userId}` },
  };
}

async function rejectsWithCode(
  operation: Promise<unknown>,
  code: AuthorizationError["code"]
) {
  await assert.rejects(operation, (error: unknown) => {
    assert.ok(error instanceof AuthorizationError);
    assert.equal(error.code, code);
    return true;
  });
}

function policy(overrides: Partial<AuthenticatedAuthorizationPolicy> = {}) {
  return {
    async requireTournamentAdmin(input: {
      userId: string;
      tournamentId: string;
    }) {
      return { ...adminContext, ...input };
    },
    async requireResourceTournamentAdmin(input: {
      userId: string;
      resource: { type: "TEAM"; id: string };
    }) {
      return { ...adminContext, ...input };
    },
    ...overrides,
  } as AuthenticatedAuthorizationPolicy;
}

test("authenticated mutation validates Session and CSRF before ADMIN policy", async () => {
  const events: string[] = [];
  const service = createAuthenticatedAuthorizationService({
    policy: policy({
      async requireResourceTournamentAdmin(input) {
        events.push("authorize");
        return {
          ...adminContext,
          resource: input.resource,
        };
      },
    }),
    async resolveAuthenticatedRequest() {
      events.push("read-authenticate");
      return authenticated();
    },
    async validateAuthenticatedRequestMutation() {
      events.push("mutation-authenticate");
      return authenticated();
    },
  });

  const result = await service.requireResourceAdminForMutation(
    new Request("https://numt.example/api/teams", { method: "PATCH" }),
    { type: "TEAM", id: "team-a" }
  );
  assert.deepEqual(events, ["mutation-authenticate", "authorize"]);
  assert.equal(result.sessionId, "session-admin-a");
  assert.equal(result.resource.id, "team-a");
});

test("authenticated mutation context contains no role or tournament claims", async () => {
  let policyCalls = 0;
  const service = createAuthenticatedAuthorizationService({
    policy: policy({
      async requireTournamentAdmin(input) {
        policyCalls += 1;
        return { ...adminContext, ...input };
      },
    }),
    async resolveAuthenticatedRequest() {
      return authenticated();
    },
    async validateAuthenticatedRequestMutation() {
      return authenticated();
    },
  });

  const result = await service.authenticateMutation(
    new Request("https://numt.example/api/teams", { method: "POST" })
  );

  assert.deepEqual(result, {
    userId: "admin-a",
    sessionId: "session-admin-a",
  });
  assert.equal(policyCalls, 0);
  assert.equal("role" in result, false);
  assert.equal("tournamentId" in result, false);
});

test("authenticated read context contains no role or tournament claims", async () => {
  let policyCalls = 0;
  const service = createAuthenticatedAuthorizationService({
    policy: policy({
      async requireTournamentAdmin(input) {
        policyCalls += 1;
        return { ...adminContext, ...input };
      },
    }),
    async resolveAuthenticatedRequest() {
      return authenticated();
    },
    async validateAuthenticatedRequestMutation() {
      return authenticated();
    },
  });

  const result = await service.authenticateRead(
    new Request("https://numt.example/api/tournaments")
  );

  assert.deepEqual(result, {
    userId: "admin-a",
    sessionId: "session-admin-a",
  });
  assert.equal(policyCalls, 0);
  assert.equal("role" in result, false);
  assert.equal("tournamentId" in result, false);
});

test("CSRF rejection stops before authorization", async () => {
  let authorizationCalls = 0;
  const service = createAuthenticatedAuthorizationService({
    policy: policy({
      async requireTournamentAdmin() {
        authorizationCalls += 1;
        return adminContext;
      },
    }),
    async resolveAuthenticatedRequest() {
      return authenticated();
    },
    async validateAuthenticatedRequestMutation() {
      throw new SessionSecurityError("CSRF_REJECTED");
    },
  });

  await rejectsWithCode(
    service.requireTournamentAdminForMutation(
      new Request("https://numt.example/api/teams", { method: "POST" }),
      "tournament-a"
    ),
    "FORBIDDEN"
  );
  assert.equal(authorizationCalls, 0);
});

test("protected reads authenticate without mutation CSRF validation", async () => {
  let reads = 0;
  let mutations = 0;
  const service = createAuthenticatedAuthorizationService({
    policy: policy(),
    async resolveAuthenticatedRequest() {
      reads += 1;
      return authenticated();
    },
    async validateAuthenticatedRequestMutation() {
      mutations += 1;
      return authenticated();
    },
  });

  const result = await service.requireTournamentAdminForRead(
    new Request("https://numt.example/api/teams", { method: "GET" }),
    "tournament-a"
  );
  assert.equal(result.userId, "admin-a");
  assert.equal(reads, 1);
  assert.equal(mutations, 0);
});

test("authentication failures are bounded and storage failures remain 5xx-capable", async () => {
  for (const code of [
    "INVALID_SESSION",
    "ACCOUNT_DISABLED",
    "SESSION_EXPIRED",
    "SESSION_REVOKED",
  ] as const) {
    const service = createAuthenticatedAuthorizationService({
      policy: policy(),
      async resolveAuthenticatedRequest() {
        throw new SessionSecurityError(code);
      },
      async validateAuthenticatedRequestMutation() {
        throw new SessionSecurityError(code);
      },
    });
    await rejectsWithCode(
      service.requireTournamentAdminForRead(
        new Request("https://numt.example/api/teams"),
        "tournament-a"
      ),
      "AUTHENTICATION_REQUIRED"
    );
  }

  for (const failure of [
    new SessionSecurityError("SESSION_STORE_FAILED"),
    new SessionSecurityError("INVALID_CONFIGURATION"),
    new Error("unexpected database failure"),
  ]) {
    const service = createAuthenticatedAuthorizationService({
      policy: policy(),
      async resolveAuthenticatedRequest() {
        throw failure;
      },
      async validateAuthenticatedRequestMutation() {
        throw failure;
      },
    });
    await rejectsWithCode(
      service.requireTournamentAdminForRead(
        new Request("https://numt.example/api/teams"),
        "tournament-a"
      ),
      "SERVICE_UNAVAILABLE"
    );
  }
});

test("policy denial remains bounded through authenticated request composition", async () => {
  const service = createAuthenticatedAuthorizationService({
    policy: policy({
      async requireTournamentAdmin() {
        throw new AuthorizationError("FORBIDDEN");
      },
      async requireResourceTournamentAdmin() {
        throw new AuthorizationError("RESOURCE_NOT_FOUND");
      },
    }),
    async resolveAuthenticatedRequest() {
      return authenticated("judge-a");
    },
    async validateAuthenticatedRequestMutation() {
      return authenticated("judge-a");
    },
  });

  await rejectsWithCode(
    service.requireTournamentAdminForMutation(
      new Request("https://numt.example/api/teams", { method: "POST" }),
      "tournament-a"
    ),
    "FORBIDDEN"
  );
  await rejectsWithCode(
    service.requireResourceAdminForMutation(
      new Request("https://numt.example/api/teams", { method: "PATCH" }),
      { type: "TEAM", id: "team-b" }
    ),
    "RESOURCE_NOT_FOUND"
  );
});

test("real Session, CSRF, live role, and stored resource scope compose fail closed", async () => {
  const temporary = createDisposableTestDatabase("numt-authorization-request-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });
  const now = new Date("2030-01-02T03:04:05.000Z");

  try {
    await database.tournament.createMany({
      data: [
        { id: "tournament-a", name: "Tournament A", rounds: 4, format: "4v4" },
        { id: "tournament-b", name: "Tournament B", rounds: 4, format: "4v4" },
      ],
    });
    await database.user.createMany({
      data: [{ id: "admin-a" }, { id: "judge-a" }],
    });
    await database.tournamentMembership.createMany({
      data: [
        {
          id: "membership-admin-a",
          userId: "admin-a",
          tournamentId: "tournament-a",
          role: "ADMIN",
        },
        {
          id: "membership-judge-a",
          userId: "judge-a",
          tournamentId: "tournament-a",
          role: "JUDGE",
        },
      ],
    });
    await backfillFixtureRoleGrants(database);
    await database.team.createMany({
      data: [
        {
          id: "team-a",
          tournamentId: "tournament-a",
          teamNumber: "101",
        },
        {
          id: "team-b",
          tournamentId: "tournament-b",
          teamNumber: "201",
        },
      ],
    });

    const configuration = parseSessionSecurityConfiguration({
      applicationOrigin: "https://numt.example",
      environment: "test",
    });
    const csrfKeyring = parseCsrfKeyring({
      activeKeyVersion: "test",
      encodedKeys: `test:${Buffer.alloc(32, 61).toString("base64")}`,
    });
    const sessions = createSessionLifecycleService({ database });
    const requestSessions = createSessionRequestService({
      lifecycleService: sessions,
      getConfiguration: () => configuration,
      getCsrfKeyring: () => csrfKeyring,
      async renewCookie() {},
    });
    const service = createAuthenticatedAuthorizationService({
      policy: createAuthorizationPolicyService({ database }),
      resolveAuthenticatedRequest: requestSessions.resolveAuthenticatedRequest,
      validateAuthenticatedRequestMutation:
        requestSessions.validateAuthenticatedRequestMutation,
    });

    async function mutationRequest(userId: "admin-a" | "judge-a", csrf = true) {
      const issued = await sessions.createForUser({ userId, now });
      const token = createSessionCsrfToken(issued.session.id, csrfKeyring);
      return new Request("https://numt.example/api/teams", {
        method: "PATCH",
        headers: {
          cookie: `${configuration.cookieName}=${issued.token}`,
          origin: configuration.applicationOrigin,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          "x-numt-csrf": csrf ? token : "invalid",
        },
      });
    }

    const allowed = await service.requireResourceAdminForMutation(
      await mutationRequest("admin-a"),
      { type: "TEAM", id: "team-a" },
      now
    );
    assert.equal(allowed.tournamentId, "tournament-a");

    await rejectsWithCode(
      service.requireResourceAdminForMutation(
        await mutationRequest("admin-a", false),
        { type: "TEAM", id: "team-a" },
        now
      ),
      "FORBIDDEN"
    );
    await rejectsWithCode(
      service.requireResourceAdminForMutation(
        await mutationRequest("judge-a"),
        { type: "TEAM", id: "team-a" },
        now
      ),
      "FORBIDDEN"
    );
    await rejectsWithCode(
      service.requireResourceAdminForMutation(
        await mutationRequest("admin-a"),
        { type: "TEAM", id: "team-b" },
        now
      ),
      "RESOURCE_NOT_FOUND"
    );
  } finally {
    await database.$disconnect();
    temporary.cleanup();
  }
});

test("server authorization boundary uses strict modern auth and no legacy authority", () => {
  const files = [
    "lib/authorization/authorization.ts",
    "lib/authorization/authorization-policy.ts",
    "lib/authorization/authorization-request.ts",
    "lib/authorization/authorization-service.server.ts",
  ];
  const source = files.map((file) => readFileSync(file, "utf8")).join("\n");

  assert.match(source, /import "server-only"/);
  assert.match(source, /validateAuthenticatedRequestMutation/);
  assert.match(source, /resolveAuthenticatedRequest/);
  assert.doesNotMatch(
    source,
    /getSessionUser|localStorage|activeTournamentId|numtAccount|UserAccount|accessCode|presidingJudgeName|scoringJudgeNames|judgeName/
  );
});
