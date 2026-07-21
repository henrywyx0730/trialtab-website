import "dotenv/config";
import path from "node:path";
import process from "node:process";
import * as XLSX from "xlsx";
import { prisma } from "../lib/prisma";

const TOURNAMENT_NAME = "NUMT 2026 Summer";
const TOURNAMENT_FORMAT = "4v4";
const TOURNAMENT_ROUNDS = 4;
const WORKBOOK_PATH = path.join(
  process.cwd(),
  "data",
  "NUMT2026暑假赛学员信息表.xlsx"
);

const TEAM_LABEL_TO_NUMBER: Record<string, string> = {
  "一队": "1",
  "二队": "2",
  "三队": "3",
  "四队": "4",
  "五队": "5",
  "六队": "6",
  "七队": "7",
  "八队": "8",
  "九队": "9",
  "十队": "10",
};

type ParticipantRow = {
  teamNumber: string;
  chineseName: string | null;
  shortEnglishName: string;
  fullEnglishName: string;
  school: string | null;
};

type Summary = {
  teamsCreated: number;
  teamsReused: number;
  membersCreated: number;
  membersUpdated: number;
  membersSkipped: number;
  duplicateMatches: number;
};

const CHINESE_SURNAME_TO_ENGLISH: Record<string, string> = {
  "王": "Wang",
  "徐": "Xu",
  "成": "Cheng",
  "张": "Zhang",
  "刘": "Liu",
  "宋": "Song",
  "乘": "Cheng",
  "陈": "Chen",
  "胡": "Hu",
  "盖": "Ge",
  "李": "Li",
  "戴": "Dai",
  "天": "Tian",
  "栾": "Luan",
  "杨": "Yang",
  "石": "Shi",
  "符": "Fu",
  "郑": "Zheng",
  "熊": "Xiong",
  "殷": "Yin",
  "文": "Wen",
  "汤": "Tang",
  "姚": "Yao",
  "孙": "Sun",
  "叶": "Ye",
  "陶": "Tao",
  "施": "Shi",
  "程": "Cheng",
  "顾": "Gu",
  "柴": "Chai",
  "华": "Hua",
  "黄": "Huang",
  "余": "Yu",
  "沈": "Shen",
  "闫": "Yan",
  "魏": "Wei",
  "蔺": "Lin",
};

function normalizeCell(value: unknown) {
  if (value === null || value === undefined) {
    return "";
  }

  return String(value).trim();
}

function teamLabelToNumber(label: string) {
  const normalized = normalizeCell(label);
  const teamNumber = TEAM_LABEL_TO_NUMBER[normalized];

  if (!teamNumber) {
    throw new Error(`Unsupported team label: ${normalized}`);
  }

  return teamNumber;
}

function titleCaseWord(word: string) {
  return word
    .toLowerCase()
    .replace(/(^|[-'])([a-z])/g, (_match, prefix: string, letter: string) => {
      return `${prefix}${letter.toUpperCase()}`;
    });
}

function normalizeEnglishName(name: string) {
  return normalizeCell(name)
    .split(/\s+/)
    .filter(Boolean)
    .map(titleCaseWord)
    .join(" ");
}

function hasOnlyEnglishNameCharacters(value: string) {
  return /^[A-Za-z\s'-]+$/.test(value);
}

function getChineseSurname(chineseName: string | null) {
  if (!chineseName || chineseName === "无") {
    return null;
  }

  if (chineseName.startsWith("欧阳")) {
    return "Ouyang";
  }

  const surname = CHINESE_SURNAME_TO_ENGLISH[chineseName[0]];

  if (!surname) {
    throw new Error(`No English surname mapping for Chinese name: ${chineseName}`);
  }

  return surname;
}

function getFamilyNameFromCertificate(
  certificateName: string,
  chineseName: string | null
) {
  const mappedSurname = getChineseSurname(chineseName);
  const normalizedCertificateName = normalizeEnglishName(certificateName);

  if (!mappedSurname) {
    return null;
  }

  if (!hasOnlyEnglishNameCharacters(certificateName)) {
    return mappedSurname;
  }

  const tokens = normalizedCertificateName.split(/\s+/).filter(Boolean);
  const matchingToken = tokens.find((token) => {
    return token.toLowerCase() === mappedSurname.toLowerCase();
  });

  if (matchingToken) {
    return matchingToken;
  }

  const compactCertificateName = normalizedCertificateName.replace(/\s+/g, "");
  if (
    compactCertificateName
      .toLowerCase()
      .startsWith(mappedSurname.toLowerCase())
  ) {
    return mappedSurname;
  }

  return mappedSurname;
}

function buildFullEnglishName(
  englishName: string,
  certificateName: string,
  chineseName: string | null
) {
  const normalizedEnglishName = normalizeEnglishName(englishName);
  const englishNameParts = normalizedEnglishName.split(/\s+/).filter(Boolean);
  const familyName = getFamilyNameFromCertificate(certificateName, chineseName);

  if (englishNameParts.length > 1) {
    return normalizedEnglishName;
  }

  if (!familyName) {
    throw new Error(
      `Cannot determine family name for ${englishName} (${chineseName ?? "no Chinese name"})`
    );
  }

  return `${normalizedEnglishName} ${familyName}`;
}

function notesChineseName(notes: string | null) {
  return notes?.match(/^Chinese name: (.+)$/m)?.[1]?.trim() ?? null;
}

function readParticipantRows() {
  const workbook = XLSX.readFile(WORKBOOK_PATH);
  const [sheetName] = workbook.SheetNames;

  if (!sheetName) {
    throw new Error(`No worksheets found in ${WORKBOOK_PATH}`);
  }

  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: "",
  });

  const participants: ParticipantRow[] = [];
  let currentTeamNumber: string | null = null;

  for (const row of rows) {
    const teamLabel = normalizeCell(row["队伍"]);
    const chineseName = normalizeCell(row["中文名"]);
    const englishName = normalizeCell(row["英文名"]);
    const certificateName = normalizeCell(row["证书姓名"]);
    const school = normalizeCell(row["就读学校"]);

    if (teamLabel) {
      currentTeamNumber = teamLabelToNumber(teamLabel);
    }

    if (!chineseName && !englishName) {
      continue;
    }

    if (!currentTeamNumber) {
      throw new Error(`Found participant without a team: ${JSON.stringify(row)}`);
    }

    if (!englishName) {
      throw new Error(
        `Found participant in team ${currentTeamNumber} without an English name`
      );
    }

    participants.push({
      teamNumber: currentTeamNumber,
      chineseName: chineseName || null,
      shortEnglishName: normalizeEnglishName(englishName),
      fullEnglishName: buildFullEnglishName(
        englishName,
        certificateName,
        chineseName || null
      ),
      school: school || null,
    });
  }

  return participants;
}

function buildNotes(participant: ParticipantRow) {
  const notes = [
    participant.chineseName ? `Chinese name: ${participant.chineseName}` : null,
    participant.school ? `School: ${participant.school}` : null,
  ].filter(Boolean);

  return notes.length > 0 ? notes.join("\n") : null;
}

async function findOrCreateTournament() {
  const existing = await prisma.tournament.findFirst({
    where: {
      name: TOURNAMENT_NAME,
    },
  });

  if (existing) {
    if (existing.format !== TOURNAMENT_FORMAT) {
      return prisma.tournament.update({
        where: {
          id: existing.id,
        },
        data: {
          format: TOURNAMENT_FORMAT,
        },
      });
    }

    return existing;
  }

  return prisma.tournament.create({
    data: {
      name: TOURNAMENT_NAME,
      rounds: TOURNAMENT_ROUNDS,
      format: TOURNAMENT_FORMAT,
      rankingFormulaVersion: "legacy_v1",
    },
  });
}

async function ensureTeams(tournamentId: string, summary: Summary) {
  const teams = new Map<string, { id: string; teamNumber: string }>();

  for (let teamNumber = 1; teamNumber <= 10; teamNumber += 1) {
    const teamNumberText = String(teamNumber);
    const existing = await prisma.team.findFirst({
      where: {
        tournamentId,
        teamNumber: teamNumberText,
      },
    });

    if (existing) {
      summary.teamsReused += 1;
      teams.set(teamNumberText, existing);
      continue;
    }

    const created = await prisma.team.create({
      data: {
        tournamentId,
        teamNumber: teamNumberText,
        name: null,
      },
    });

    summary.teamsCreated += 1;
    teams.set(teamNumberText, created);
  }

  return teams;
}

async function importParticipants() {
  const participants = readParticipantRows();
  const summary: Summary = {
    teamsCreated: 0,
    teamsReused: 0,
    membersCreated: 0,
    membersUpdated: 0,
    membersSkipped: 0,
    duplicateMatches: 0,
  };

  const tournament = await findOrCreateTournament();
  const teams = await ensureTeams(tournament.id, summary);

  for (const participant of participants) {
    const team = teams.get(participant.teamNumber);

    if (!team) {
      throw new Error(`Team ${participant.teamNumber} was not created`);
    }

    const existingMembers = await prisma.teamMember.findMany({
      where: {
        teamId: team.id,
      },
    });

    const fullNameMatch = existingMembers.find((member) => {
      return member.name === participant.fullEnglishName;
    });

    const shortNameMatch = existingMembers.find((member) => {
      return member.name === participant.shortEnglishName;
    });

    const chineseNameMatch = participant.chineseName
      ? existingMembers.find((member) => {
          return notesChineseName(member.notes) === participant.chineseName;
        })
      : null;

    const matchedMembers = Array.from(
      new Map(
        [fullNameMatch, shortNameMatch, chineseNameMatch]
          .filter((member): member is NonNullable<typeof member> => Boolean(member))
          .map((member) => [member.id, member])
      ).values()
    );

    if (matchedMembers.length > 1) {
      summary.duplicateMatches += 1;
      console.warn(
        `Multiple existing members matched ${participant.fullEnglishName} in Team ${participant.teamNumber}; skipping to avoid a duplicate update.`
      );
      continue;
    }

    const existingMember = matchedMembers[0];

    if (existingMember?.name === participant.fullEnglishName) {
      summary.membersSkipped += 1;
      continue;
    }

    if (existingMember) {
      await prisma.teamMember.update({
        where: {
          id: existingMember.id,
        },
        data: {
          name: participant.fullEnglishName,
          notes: buildNotes(participant),
        },
      });

      summary.membersUpdated += 1;
      continue;
    }

    await prisma.teamMember.create({
      data: {
        teamId: team.id,
        name: participant.fullEnglishName,
        preferredRole: null,
        sidePreference: null,
        characterName: null,
        notes: buildNotes(participant),
      },
    });

    summary.membersCreated += 1;
  }

  console.log(`Tournament: ${tournament.name}`);
  console.log(`Format: ${TOURNAMENT_FORMAT}`);
  console.log(`Participants read: ${participants.length}`);
  console.log(
    `Teams created/reused: ${summary.teamsCreated}/${summary.teamsReused}`
  );
  console.log(
    `Members created/updated/skipped: ${summary.membersCreated}/${summary.membersUpdated}/${summary.membersSkipped}`
  );
  console.log(`Duplicate matches skipped: ${summary.duplicateMatches}`);
}

importParticipants()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
