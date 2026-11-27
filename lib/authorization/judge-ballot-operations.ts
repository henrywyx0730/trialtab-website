import type { PrismaClient } from "@/app/generated/prisma/client";
import {
  BallotLifecycleError,
  createBallotLifecycleService,
  type BallotAwardInput,
  type BallotScoreInput,
} from "@/lib/ballots/ballot-lifecycle";
import {
  AuthenticationHttpError,
  authenticationJsonResponse,
  readBoundedJsonObject,
} from "@/lib/identity/authentication-http-security";

import { AuthorizationError } from "./authorization";

type AuthenticationContext = Readonly<{
  userId: string;
  sessionId: string;
}>;

type BallotLifecycleService = ReturnType<typeof createBallotLifecycleService>;
type JudgeBallotState = NonNullable<
  Awaited<
    ReturnType<BallotLifecycleService["getJudgeBallotForPairing"]>
  >["ballot"]
>;

type Dependencies = {
  database: PrismaClient;
  authenticateRead: (
    request: Request,
    now?: Date
  ) => Promise<AuthenticationContext>;
  authenticateMutation: (
    request: Request,
    now?: Date
  ) => Promise<AuthenticationContext>;
  ballotLifecycle?: BallotLifecycleService;
  now?: () => Date;
};

class JudgeBallotRequestError extends Error {
  constructor(readonly code: "INVALID_REQUEST") {
    super(code);
    this.name = "JudgeBallotRequestError";
  }
}

function reject(): never {
  throw new JudgeBallotRequestError("INVALID_REQUEST");
}

function requiredString(value: unknown) {
  if (typeof value !== "string" || !value.trim()) reject();
  return value.trim();
}

function requiredRevision(value: unknown) {
  const revision = Number(value);
  if (!Number.isSafeInteger(revision) || revision < 0) reject();
  return revision;
}

function response(body: Record<string, unknown>, status = 200) {
  return authenticationJsonResponse(body, status);
}

function errorResponse(error: unknown) {
  if (error instanceof AuthorizationError) {
    const statuses: Record<AuthorizationError["code"], number> = {
      AUTHENTICATION_REQUIRED: 401,
      FORBIDDEN: 403,
      RESOURCE_NOT_FOUND: 404,
      AUTHORIZATION_CONFLICT: 409,
      SERVICE_UNAVAILABLE: 503,
    };
    return response({ error: error.code }, statuses[error.code]);
  }
  if (error instanceof AuthenticationHttpError) {
    return response(
      { error: error.code },
      error.code === "PAYLOAD_TOO_LARGE"
        ? 413
        : error.code === "REQUEST_REJECTED"
          ? 403
          : 400
    );
  }
  if (error instanceof JudgeBallotRequestError) {
    return response({ error: error.code }, 400);
  }
  if (error instanceof BallotLifecycleError) {
    const statuses: Record<BallotLifecycleError["code"], number> = {
      INVALID_INPUT: 400,
      INVALID_SCORING: 400,
      REASON_REQUIRED: 400,
      BALLOT_NOT_FOUND: 404,
      FORBIDDEN: 403,
      INVALID_TRANSITION: 409,
      CONCURRENT_MODIFICATION: 409,
      COMMITTED_HISTORY: 409,
      DUPLICATE_JUDGE_BALLOT: 409,
      SERVICE_UNAVAILABLE: 503,
    };
    return response({ error: error.code }, statuses[error.code]);
  }
  return response({ error: "SERVICE_UNAVAILABLE" }, 503);
}

function ballotProjection(ballot: JudgeBallotState | null) {
  if (!ballot) return null;
  return {
    id: ballot.id,
    pairingId: ballot.pairingId,
    judgeName: ballot.judgeName,
    prosecutionTotal: ballot.prosecutionTotal,
    defenseTotal: ballot.defenseTotal,
    winnerTeamId: ballot.winnerTeamId,
    margin: ballot.margin,
    generalComments: ballot.generalComments,
    provenance: ballot.provenance,
    lifecycleStatus: ballot.lifecycleStatus,
    submitted: ballot.submitted,
    scores: ballot.scores.map((score) => ({
      side: score.side,
      category: score.category,
      slot: score.slot,
      value: score.value,
      comment: score.comment,
    })),
    awardNominations: ballot.awardNominations.map((award) => ({
      category: award.category,
      side: award.side,
      rank: award.rank,
      studentName: award.studentName,
    })),
  };
}

function mutationBody(input: Record<string, unknown>) {
  return {
    scores: input.scores as BallotScoreInput[],
    awardNominations: (input.awardNominations ?? []) as BallotAwardInput[],
    generalComments:
      typeof input.generalComments === "string" ? input.generalComments : null,
  };
}

export function createJudgeBallotOperationHandlers(dependencies: Dependencies) {
  const lifecycle =
    dependencies.ballotLifecycle ??
    createBallotLifecycleService({ database: dependencies.database });

  async function run(operation: () => Promise<Response>) {
    try {
      return await operation();
    } catch (error) {
      return errorResponse(error);
    }
  }

  function read(request: Request) {
    return run(async () => {
      const actor = await dependencies.authenticateRead(
        request,
        dependencies.now?.()
      );
      const pairingId = requiredString(
        new URL(request.url).searchParams.get("pairingId")
      );
      const result = await lifecycle.getJudgeBallotForPairing({
        userId: actor.userId,
        pairingId,
      });
      return response({
        ballot: ballotProjection(result.ballot),
        ...(result.ballot ? { revisionNumber: result.revisionNumber } : {}),
      });
    });
  }

  function create(request: Request) {
    return run(async () => {
      const actor = await dependencies.authenticateMutation(
        request,
        dependencies.now?.()
      );
      const input = await readBoundedJsonObject(request, 256 * 1024);
      const result = await lifecycle.createJudgeDraft({
        userId: actor.userId,
        pairingId: requiredString(input.pairingId),
        ...mutationBody(input),
      });
      return response(
        {
          ballot: ballotProjection(result.ballot),
          revisionNumber: result.revision.revisionNumber,
        },
        201
      );
    });
  }

  function update(request: Request) {
    return run(async () => {
      const actor = await dependencies.authenticateMutation(
        request,
        dependencies.now?.()
      );
      const input = await readBoundedJsonObject(request, 256 * 1024);
      const action = requiredString(input.action);
      const ballotId = requiredString(input.ballotId);
      const expectedRevisionNumber = requiredRevision(
        input.expectedRevisionNumber
      );
      const content = mutationBody(input);
      const result =
        action === "SAVE"
          ? await lifecycle.saveJudgeBallot({
              userId: actor.userId,
              ballotId,
              expectedRevisionNumber,
              ...content,
            })
          : action === "SUBMIT"
            ? await lifecycle.submitJudgeBallot({
                userId: actor.userId,
                ballotId,
                expectedRevisionNumber,
                ...content,
              })
            : reject();
      return response({
        ballot: ballotProjection(result.ballot),
        revisionNumber: result.revision.revisionNumber,
      });
    });
  }

  return { read, create, update };
}
