import type { PrismaClient } from "@/app/generated/prisma/client";
import { buildJudgeFeedbackDocument, type FeedbackSide } from "@/lib/ballots/judge-ballot-feedback";
import type { JudgeRoleAssignment } from "@/lib/ballots/judge-ballot-portal";
import type { FeedbackFont } from "@/lib/feedback-pdf/render-feedback-pdf";
import { renderFeedbackPdf } from "@/lib/feedback-pdf/render-feedback-pdf";
import {
  planRoundFeedback,
  type RoundFeedbackPlan,
  type RoundPairingRecord,
} from "@/lib/feedback-pdf/round-feedback-plan";
import { createZip } from "@/lib/feedback-pdf/zip";

import { AuthorizationError } from "./authorization";
import { createAuthorizationPolicyService } from "./authorization-policy";
import { judgeRosterProjection } from "./judge-pairing-reads";

// ADMIN-only batch export of a round's participant-facing Judge feedback.
//   GET  ?tournamentId=&round=  → review summary (counts, skipped Ballots,
//                                   General Comments awaiting approval, file
//                                   names). No PDFs are generated.
//   POST {tournamentId, roundNumber, generalComments: [{ballotId, sides}]}
//                                → ZIP of one PDF per Ballot × recipient team.
// The database read selects comments only: score values, totals, winners,
// margins, and award nominations are never loaded, so neither the archive,
// the PDFs, nor any response can contain them.

type Authenticate = (request: Request, now?: Date) => Promise<{ userId: string; sessionId: string }>;

class RoundFeedbackRequestError extends Error {
  constructor(readonly status: 400 | 404 | 409, readonly code: string) {
    super(code);
    this.name = "RoundFeedbackRequestError";
  }
}

const privateHeaders = { "Cache-Control": "private, no-store" };

function privateJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: privateHeaders });
}

function authorizationResponse(error: AuthorizationError) {
  const status =
    error.code === "AUTHENTICATION_REQUIRED"
      ? 401
      : error.code === "FORBIDDEN"
        ? 403
        : error.code === "RESOURCE_NOT_FOUND"
          ? 404
          : error.code === "AUTHORIZATION_CONFLICT"
            ? 409
            : 503;
  return privateJson({ error: error.code }, status);
}

function parseRound(value: unknown) {
  const round = typeof value === "string" ? Number(value) : value;
  if (typeof round !== "number" || !Number.isSafeInteger(round) || round < 1 || round > 99) {
    throw new RoundFeedbackRequestError(400, "INVALID_REQUEST");
  }
  return round;
}

function parseId(value: unknown) {
  if (typeof value !== "string" || !value || value.length > 200) {
    throw new RoundFeedbackRequestError(400, "INVALID_REQUEST");
  }
  return value;
}

type Approvals = ReadonlyMap<string, ReadonlySet<FeedbackSide>>;

function parseApprovals(value: unknown): Approvals {
  if (value === undefined) return new Map();
  if (!Array.isArray(value) || value.length > 500) throw new RoundFeedbackRequestError(400, "INVALID_REQUEST");
  const approvals = new Map<string, Set<FeedbackSide>>();
  for (const item of value as unknown[]) {
    if (typeof item !== "object" || item === null) throw new RoundFeedbackRequestError(400, "INVALID_REQUEST");
    const { ballotId, sides } = item as Record<string, unknown>;
    const id = parseId(ballotId);
    if (!Array.isArray(sides) || approvals.has(id)) throw new RoundFeedbackRequestError(400, "INVALID_REQUEST");
    const set = new Set<FeedbackSide>();
    for (const side of sides as unknown[]) {
      if (side !== "P" && side !== "D") throw new RoundFeedbackRequestError(400, "INVALID_REQUEST");
      set.add(side);
    }
    approvals.set(id, set);
  }
  return approvals;
}

function contentDisposition(filename: string) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export function createRoundFeedbackExportHandlers(options: {
  database: PrismaClient;
  authenticateRead: Authenticate;
  authenticateMutation: Authenticate;
  loadFont: () => FeedbackFont;
  now?: () => Date;
}) {
  const { database } = options;
  const policy = createAuthorizationPolicyService({ database });

  async function handle(operation: () => Promise<Response>) {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof AuthorizationError) return authorizationResponse(error);
      if (error instanceof RoundFeedbackRequestError) {
        return privateJson({ error: error.code }, error.status);
      }
      return privateJson({ error: "SERVICE_UNAVAILABLE" }, 503);
    }
  }

  async function loadPlan(userId: string, tournamentId: string, roundNumber: number): Promise<RoundFeedbackPlan> {
    await policy.requireTournamentAdmin({ userId, tournamentId });
    const tournament = await database.tournament.findUnique({
      where: { id: tournamentId },
      select: { name: true, format: true },
    });
    if (!tournament) throw new RoundFeedbackRequestError(404, "NOT_FOUND");
    if (tournament.format !== "4v4" && tournament.format !== "6v6") {
      throw new RoundFeedbackRequestError(409, "UNSUPPORTED_FORMAT");
    }
    const format = tournament.format;
    const pairings = await database.pairing.findMany({
      where: { tournamentId, roundNumber },
      select: {
        id: true,
        roundNumber: true,
        isChampionship: true,
        prosecutionId: true,
        defenseId: true,
        roleAssignments: {
          select: {
            teamId: true,
            side: true,
            role: true,
            witnessSlot: true,
            member: { select: { teamId: true, name: true } },
          },
        },
        ballots: {
          select: {
            id: true,
            judgeName: true,
            lifecycleStatus: true,
            submitted: true,
            generalComments: true,
            // Comments only: score values are never selected.
            scores: { select: { side: true, category: true, slot: true, comment: true } },
          },
        },
      },
    });
    const teamIds = [...new Set(pairings.flatMap((pairing) => [pairing.prosecutionId, pairing.defenseId]))];
    const teams = await database.team.findMany({
      where: { id: { in: teamIds }, tournamentId },
      select: { id: true, teamNumber: true, name: true },
    });
    const teamMap = new Map(teams.map((team) => [team.id, team]));
    const records: RoundPairingRecord[] = pairings.map((pairing) => {
      const prosecutionTeam = teamMap.get(pairing.prosecutionId);
      const defenseTeam = teamMap.get(pairing.defenseId);
      if (!prosecutionTeam || !defenseTeam || prosecutionTeam.id === defenseTeam.id) {
        throw new RoundFeedbackRequestError(409, "DATA_CONFLICT");
      }
      return {
        id: pairing.id,
        roundNumber: pairing.roundNumber,
        isChampionship: pairing.isChampionship,
        prosecutionTeam,
        defenseTeam,
        // judgeRosterProjection keeps only rows whose role is one of the five
        // known roles (and omits invalid or duplicated rows).
        roleAssignments: judgeRosterProjection({
          prosecutionId: pairing.prosecutionId,
          defenseId: pairing.defenseId,
          tournament: { format },
          roleAssignments: pairing.roleAssignments,
        }) as JudgeRoleAssignment[],
        ballots: pairing.ballots.map((ballot) => ({
          id: ballot.id,
          judgeName: ballot.judgeName,
          lifecycleStatus: ballot.lifecycleStatus,
          submitted: ballot.submitted,
          generalComments: ballot.generalComments,
          comments: ballot.scores.flatMap((score) =>
            (score.side === "P" || score.side === "D") &&
            typeof score.comment === "string" &&
            score.comment.trim() !== ""
              ? [{ side: score.side, category: score.category, slot: score.slot, comment: score.comment }]
              : []
          ),
        })),
      };
    });
    return planRoundFeedback({ tournamentName: tournament.name, format, roundNumber, pairings: records });
  }

  function summary(plan: RoundFeedbackPlan) {
    return {
      roundLabel: plan.roundLabel,
      archiveName: plan.archiveName,
      eligibleBallots: plan.eligibleBallots,
      documentCount: plan.documents.length,
      teamArchiveCount: plan.teamArchives.length,
      files: plan.documents.map((document) => document.path),
      skipped: plan.skipped,
      generalComments: plan.generalComments.map((review) => ({
        ballotId: review.ballotId,
        judgeName: review.judgeName,
        pairingLabel: review.pairingLabel,
        prosecutionTeam: review.prosecutionTeam,
        defenseTeam: review.defenseTeam,
        text: review.text,
      })),
    };
  }

  function preview(request: Request) {
    return handle(async () => {
      const { userId } = await options.authenticateRead(request, options.now?.());
      const params = new URL(request.url).searchParams;
      const plan = await loadPlan(userId, parseId(params.get("tournamentId")), parseRound(params.get("round")));
      return privateJson(summary(plan));
    });
  }

  function exportArchive(request: Request) {
    return handle(async () => {
      const { userId } = await options.authenticateMutation(request, options.now?.());
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        throw new RoundFeedbackRequestError(400, "INVALID_REQUEST");
      }
      if (typeof body !== "object" || body === null) throw new RoundFeedbackRequestError(400, "INVALID_REQUEST");
      const tournamentId = parseId(body.tournamentId);
      const roundNumber = parseRound(body.roundNumber);
      const approvals = parseApprovals(body.generalComments);
      const plan = await loadPlan(userId, tournamentId, roundNumber);
      if (plan.documents.length === 0) throw new RoundFeedbackRequestError(409, "NO_ELIGIBLE_BALLOTS");
      // Approvals must match General Comments that are currently reviewable;
      // anything else means the review is stale and must be repeated.
      const reviewable = new Set(plan.generalComments.map((review) => review.ballotId));
      for (const ballotId of approvals.keys()) {
        if (!reviewable.has(ballotId)) throw new RoundFeedbackRequestError(409, "STALE_REVIEW");
      }
      const font = options.loadFont();
      const now = options.now?.() ?? new Date();
      // One compressed ZIP per recipient team, holding only the PDFs addressed
      // to that team; the round archive holds only those team ZIPs. Everything
      // is built in memory and streamed back once; nothing is written to disk.
      const teamZips = [];
      for (const team of plan.teamArchives) {
        const pdfs = [];
        for (const planned of plan.documents) {
          if (planned.teamId !== team.teamId) continue;
          const document = buildJudgeFeedbackDocument(planned.source, {
            recipient: planned.side,
            includeGeneralComments: approvals.get(planned.ballotId)?.has(planned.side) ?? false,
          });
          pdfs.push({ name: planned.fileName, data: await renderFeedbackPdf(document, font, { now }) });
        }
        teamZips.push({ name: team.name, data: createZip(pdfs, now) });
      }
      const archive = createZip(teamZips, now, { method: "store" });
      return new Response(new Uint8Array(archive), {
        headers: {
          ...privateHeaders,
          "Content-Type": "application/zip",
          "Content-Disposition": contentDisposition(plan.archiveName),
        },
      });
    });
  }

  return { preview, exportArchive };
}
