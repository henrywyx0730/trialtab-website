import * as XLSX from "xlsx";

import { formatStructuredEnglishScoreLabel } from "./english-level";
import type { AdminRegistrationsData } from "./registration-client";

export function buildRegistrationWorkbook(
  data: AdminRegistrationsData,
  startingTeamNumber = 1
): XLSX.WorkBook {
  const startNum =
    Number.isSafeInteger(startingTeamNumber) && startingTeamNumber >= 1
      ? startingTeamNumber
      : 1;

  // Map each submission id to its planned Team number (Full Teams first, then Free Agents).
  const teamLabelBySubmissionId = new Map<string, string>();
  const teamRows: Array<Record<string, string | number>> = [];

  data.plan.fullTeams.forEach((team, index) => {
    const label = `Team ${startNum + index}`;
    for (const member of team.members) {
      teamLabelBySubmissionId.set(member.id, label);
    }
    teamRows.push({
      "Team 编号": label,
      来源: "整队报名",
      状态: team.status,
      人数: team.members.length,
      英语分区间: "—",
      队员名单: team.members
        .map((m) => `${m.englishName} (${m.chineseName})`)
        .join("、"),
    });
  });

  data.plan.freeAgentTeams.forEach((team, index) => {
    const label = `Team ${startNum + data.plan.fullTeams.length + index}`;
    for (const member of team.members) {
      teamLabelBySubmissionId.set(member.record.id, label);
    }
    teamRows.push({
      "Team 编号": label,
      来源: team.isManual ? "散队（手动调整）" : "散队自动分队",
      状态: team.status,
      人数: team.members.length,
      英语分区间: `${team.minScore}-${team.maxScore} (均分 ${team.averageScore})`,
      队员名单: team.members
        .map(
          ({ record, effectiveScore }) =>
            `${record.englishName} (${record.chineseName}) [${effectiveScore}]`
        )
        .join("、"),
    });
  });

  const detailRows = data.submissions.map((record) => {
    const englishLabel = formatStructuredEnglishScoreLabel(
      record.englishScoreType,
      record.englishScoreRaw
    );
    const effectiveScore =
      record.englishScoreOverride ?? record.englishScoreNormalized;
    return {
      "分配 Team": teamLabelBySubmissionId.get(record.id) ?? "待分队",
      报名方式: record.registrationType === "FULL_TEAM" ? "整队报名" : "散队报名",
      中文名: record.chineseName,
      英文名: record.englishName,
      证书姓名: record.certificateName ?? "",
      性别: record.gender ?? "",
      就读学校: record.school ?? "",
      高中毕业年份: record.graduationYear ?? "",
      手机号: record.phone ?? "",
      微信号: record.wechatId ?? "",
      父母手机号: record.parentPhone ?? "",
      邮箱: record.displayEmail,
      留学顾问老师是否支持参赛: record.counselorSupport ?? "",
      英语能力: englishLabel ?? "",
      "英语标准分(0-100)": effectiveScore ?? "",
      "模拟法庭/辩论经验": record.mockTrialExperience ?? "",
      "Preferred Role": record.preferredRole ?? "",
      提交时间: record.createdAt,
    };
  });

  const workbook = XLSX.utils.book_new();
  const detailSheet = XLSX.utils.json_to_sheet(detailRows);
  const teamSheet = XLSX.utils.json_to_sheet(teamRows);
  XLSX.utils.book_append_sheet(workbook, detailSheet, "全部报名明细");
  XLSX.utils.book_append_sheet(workbook, teamSheet, "分队结果");
  return workbook;
}

export function downloadRegistrationExcel(
  data: AdminRegistrationsData,
  startingTeamNumber = 1
) {
  const workbook = buildRegistrationWorkbook(data, startingTeamNumber);
  const slug = data.form?.slug ?? data.tournament.id;
  XLSX.writeFile(workbook, `trialtab-registrations-${slug}.xlsx`);
}
