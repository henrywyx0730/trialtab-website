"use client";

import { useParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

import TrialTabBrand from "@/components/trialtab-brand";
import {
  QUALITATIVE_ENGLISH_TIERS,
  type StructuredEnglishScoreType,
} from "@/lib/registration/english-level";
import {
  loadPublicRegistrationForm,
  submitPublicRegistrationForm,
  type PublicRegistrationFormData,
  type PublicRegistrationReceipt,
} from "@/lib/registration/registration-client";

type LoadState =
  | Readonly<{ kind: "LOADING" }>
  | Readonly<{ kind: "NOT_FOUND" }>
  | Readonly<{ kind: "UNAVAILABLE" }>
  | Readonly<{ kind: "READY"; data: PublicRegistrationFormData }>;

type MemberDraft = Readonly<{
  key: number;
  chineseName: string;
  englishName: string;
  email: string;
  preferredRole: "" | "Attorney" | "Witness" | "Both";
  englishScoreType: StructuredEnglishScoreType;
  englishScoreRaw: string;
}>;

const SCORE_TYPE_OPTIONS: readonly Readonly<{
  value: StructuredEnglishScoreType;
  label: string;
  placeholder: string;
  hint: string;
}>[] = [
  {
    value: "TOEFL_IBT",
    label: "老托福 TOEFL iBT（0–120）",
    placeholder: "例如：105",
    hint: "0 到 120 之间的整数",
  },
  {
    value: "TOEFL_NEW_6",
    label: "2026 新托福 New TOEFL（1.0–6.0）",
    placeholder: "例如：5.0",
    hint: "1.0 到 6.0 之间（可带一位小数）",
  },
  {
    value: "IELTS",
    label: "雅思 IELTS（0.0–9.0）",
    placeholder: "例如：7.5",
    hint: "0.0 到 9.0 之间（0.5 分递增）",
  },
  {
    value: "DUOLINGO",
    label: "多邻国 Duolingo（10–160）",
    placeholder: "例如：130",
    hint: "10 到 160 之间的整数",
  },
  {
    value: "QUALITATIVE",
    label: "暂无标化成绩（按实际英语背景选择）",
    placeholder: "",
    hint: "选择最符合当前英文庭辩与发言能力的档位",
  },
];

function createEmptyMember(key: number): MemberDraft {
  return {
    key,
    chineseName: "",
    englishName: "",
    email: "",
    preferredRole: "",
    englishScoreType: "TOEFL_IBT",
    englishScoreRaw: "",
  };
}

function mapPublicError(error: string, detail: string | null) {
  switch (error) {
    case "ALREADY_REGISTERED":
      return detail ?? "有邮箱已提交过本场赛事的报名。如需修改信息，请联系赛事 Tab Room 工作人员。";
    case "REGISTRATION_CLOSED":
      return "本场赛事报名已关闭，当前不再接受新提交。";
    case "RATE_LIMITED":
      return "当前网络提交过于频繁，请稍候几分钟后再试。";
    default:
      return detail ?? "请检查表单必填项后重试。";
  }
}

function MemberFieldsCard({
  member,
  index,
  isFullTeam,
  canRemove,
  onChange,
  onRemove,
}: Readonly<{
  member: MemberDraft;
  index: number;
  isFullTeam: boolean;
  canRemove: boolean;
  onChange: (next: MemberDraft) => void;
  onRemove: () => void;
}>) {
  const scoreOption =
    SCORE_TYPE_OPTIONS.find((item) => item.value === member.englishScoreType) ??
    SCORE_TYPE_OPTIONS[0];

  return (
    <div className="rounded-md border border-neutral-300 bg-white p-4 sm:p-5">
      <div className="flex items-center justify-between gap-3 border-b border-neutral-200 pb-3">
        <h3 className="text-base font-semibold">
          {isFullTeam
            ? index === 0
              ? "队员 1（队长 / 联系人）"
              : `队员 ${index + 1}`
            : "选手信息"}
        </h3>
        {canRemove ? (
          <button
            type="button"
            onClick={onRemove}
            className="text-xs font-semibold text-red-800 underline hover:text-red-950"
          >
            移除此队员
          </button>
        ) : null}
      </div>

      <div className="mt-4 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium">
            中文姓名 *
            <input
              type="text"
              required
              maxLength={80}
              value={member.chineseName}
              onChange={(event) =>
                onChange({ ...member, chineseName: event.target.value })
              }
              placeholder="例如：张三"
              className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
            />
          </label>
          <label className="block text-sm font-medium">
            英文名（English Name）*
            <input
              type="text"
              required
              maxLength={80}
              value={member.englishName}
              onChange={(event) =>
                onChange({ ...member, englishName: event.target.value })
              }
              placeholder="例如：Alex Zhang"
              className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
            />
          </label>
        </div>

        <label className="block text-sm font-medium">
          常用邮箱（用于去重与赛事通知）*
          <input
            type="email"
            required
            maxLength={254}
            value={member.email}
            onChange={(event) =>
              onChange({ ...member, email: event.target.value })
            }
            placeholder="you@example.com"
            className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
          />
        </label>

        {/* English Proficiency — required for EVERY participant */}
        <div className="space-y-2.5 rounded-md border border-neutral-200 bg-neutral-50/70 p-3.5">
          <label className="block text-sm font-medium">
            英语水平（必填）*
            <select
              value={member.englishScoreType}
              onChange={(event) => {
                const nextType = event.target.value as StructuredEnglishScoreType;
                onChange({
                  ...member,
                  englishScoreType: nextType,
                  englishScoreRaw:
                    nextType === "QUALITATIVE"
                      ? QUALITATIVE_ENGLISH_TIERS[2].code
                      : "",
                });
              }}
              className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
            >
              {SCORE_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          {member.englishScoreType === "QUALITATIVE" ? (
            <label className="block text-sm font-medium">
              语言背景档位 *
              <select
                value={member.englishScoreRaw || QUALITATIVE_ENGLISH_TIERS[2].code}
                onChange={(event) =>
                  onChange({ ...member, englishScoreRaw: event.target.value })
                }
                className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
              >
                {QUALITATIVE_ENGLISH_TIERS.map((tier) => (
                  <option key={tier.code} value={tier.code}>
                    {tier.labelZh}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="block text-sm font-medium">
              具体分数 *
              <input
                type="text"
                inputMode="decimal"
                required
                value={member.englishScoreRaw}
                onChange={(event) =>
                  onChange({ ...member, englishScoreRaw: event.target.value })
                }
                placeholder={scoreOption.placeholder}
                className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
              />
              <span className="mt-1 block text-xs font-normal text-neutral-600">
                {scoreOption.hint}
              </span>
            </label>
          )}
        </div>

        {/* Preferred Role — optional */}
        <label className="block text-sm font-medium">
          角色意向（Preferred Role，选填）
          <select
            value={member.preferredRole}
            onChange={(event) =>
              onChange({
                ...member,
                preferredRole: event.target.value as MemberDraft["preferredRole"],
              })
            }
            className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
          >
            <option value="">暂不填写</option>
            <option value="Attorney">Attorney</option>
            <option value="Witness">Witness</option>
            <option value="Both">Both（均可）</option>
          </select>
        </label>
      </div>
    </div>
  );
}

export default function PublicTournamentRegistrationPage() {
  const params = useParams<{ slug?: string }>();
  const slug = typeof params?.slug === "string" ? params.slug : "";

  const [loadState, setLoadState] = useState<LoadState>({ kind: "LOADING" });
  const [registrationType, setRegistrationType] = useState<"FULL_TEAM" | "FREE_AGENT">("FULL_TEAM");
  const [fullTeamMembers, setFullTeamMembers] = useState<MemberDraft[]>(() => [
    createEmptyMember(1),
    createEmptyMember(2),
    createEmptyMember(3),
    createEmptyMember(4),
  ]);
  const [nextMemberKey, setNextMemberKey] = useState(5);
  const [freeAgentMember, setFreeAgentMember] = useState<MemberDraft>(() =>
    createEmptyMember(100)
  );
  const [school, setSchool] = useState("");
  const [wechatId, setWechatId] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<PublicRegistrationReceipt | null>(null);

  useEffect(() => {
    if (!slug) return;
    let active = true;
    void loadPublicRegistrationForm(slug).then((result) => {
      if (!active) return;
      if (result.kind === "NOT_FOUND") {
        setLoadState({ kind: "NOT_FOUND" });
        return;
      }
      if (result.kind !== "READY") {
        setLoadState({ kind: "UNAVAILABLE" });
        return;
      }
      setLoadState({ kind: "READY", data: result.data });
      const minSize = result.data.form.minTeamSize;
      setFullTeamMembers((current) => {
        if (current.length === minSize) return current;
        if (current.length > minSize) return current.slice(0, minSize);
        const expanded = [...current];
        let k = 10;
        while (expanded.length < minSize) {
          expanded.push(createEmptyMember(k));
          k += 1;
        }
        return expanded;
      });
    });
    return () => {
      active = false;
    };
  }, [slug]);

  const minTeamSize =
    loadState.kind === "READY" ? loadState.data.form.minTeamSize : 4;
  const maxTeamSize =
    loadState.kind === "READY" ? loadState.data.form.maxTeamSize : 8;

  function addTeamMember() {
    if (fullTeamMembers.length >= maxTeamSize) return;
    setFullTeamMembers((current) => [...current, createEmptyMember(nextMemberKey)]);
    setNextMemberKey((k) => k + 1);
  }

  function updateTeamMember(index: number, next: MemberDraft) {
    setFullTeamMembers((current) =>
      current.map((item, idx) => (idx === index ? next : item))
    );
  }

  function removeTeamMember(index: number) {
    if (fullTeamMembers.length <= minTeamSize) return;
    setFullTeamMembers((current) => current.filter((_, idx) => idx !== index));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!slug || submitting) return;
    setFormError(null);
    setSubmitting(true);

    const activeMembers =
      registrationType === "FULL_TEAM" ? fullTeamMembers : [freeAgentMember];

    const result = await submitPublicRegistrationForm(slug, {
      registrationType,
      ...(school.trim() ? { school: school.trim() } : {}),
      ...(wechatId.trim() ? { wechatId: wechatId.trim() } : {}),
      members: activeMembers.map((m) => ({
        email: m.email.trim(),
        chineseName: m.chineseName.trim(),
        englishName: m.englishName.trim(),
        ...(m.preferredRole ? { preferredRole: m.preferredRole } : {}),
        englishScoreType: m.englishScoreType,
        englishScoreRaw:
          m.englishScoreType === "QUALITATIVE"
            ? m.englishScoreRaw || QUALITATIVE_ENGLISH_TIERS[2].code
            : m.englishScoreRaw.trim(),
      })),
    });

    setSubmitting(false);

    if (result.kind === "SUCCESS") {
      setReceipt(result.receipt);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    if (result.kind === "ERROR") {
      setFormError(mapPublicError(result.error, result.detail));
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    setFormError("服务暂时不可用，请稍后重试。");
  }

  return (
    <div className="min-h-screen bg-white text-black">
      <header className="border-b border-neutral-200 px-4 py-4 sm:px-6">
        <div className="mx-auto flex max-w-2xl items-center justify-between">
          <TrialTabBrand href="/" />
          <span className="text-xs font-medium text-neutral-600">
            Tournament Registration
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 py-8 sm:px-6 sm:py-10">
        {loadState.kind === "LOADING" ? (
          <section role="status" className="py-16 text-center">
            <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-neutral-300 border-t-black motion-reduce:animate-none" />
            <p className="mt-4 text-sm text-neutral-700">正在加载赛事报名表...</p>
          </section>
        ) : loadState.kind === "NOT_FOUND" ? (
          <section className="border-l-4 border-black pl-5 py-4">
            <h1 className="text-2xl font-semibold">未找到报名表</h1>
            <p className="mt-3 text-sm leading-6 text-neutral-700">
              该报名链接不存在或尚未开放。请向赛事组委会确认正确的报名链接。
            </p>
          </section>
        ) : loadState.kind === "UNAVAILABLE" ? (
          <section className="border-l-4 border-black pl-5 py-4">
            <h1 className="text-2xl font-semibold">报名页面暂时不可用</h1>
            <p className="mt-3 text-sm leading-6 text-neutral-700">
              请刷新页面重试，或联系赛事工作人员。
            </p>
          </section>
        ) : (
          <>
            <header className="border-b border-neutral-300 pb-6">
              <p className="text-xs font-semibold uppercase tracking-wide text-[#0727bd]">
                {loadState.data.tournament.format} · {loadState.data.tournament.rounds} Rounds
              </p>
              <h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">
                {loadState.data.tournament.name}
              </h1>
              <p className="mt-2 text-sm leading-6 text-neutral-700">
                支持整队报名（由队长统一填写全队 {minTeamSize}–{maxTeamSize} 人信息）与散队报名（单人填写，按英语水平自动同级分队）。队伍将在报名截止后统一按 Team 1、Team 2… 编号，本表单不涉及线上缴费。
              </p>
            </header>

            {receipt ? (
              <section
                aria-live="polite"
                className="mt-8 rounded-md border-2 border-emerald-700 bg-emerald-50/40 p-6"
              >
                <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
                  Registration confirmed
                </p>
                <h2 className="mt-1 text-2xl font-semibold text-black">
                  报名提交成功
                </h2>
                <p className="mt-2 text-sm leading-6 text-neutral-700">
                  {receipt.registrationType === "FULL_TEAM"
                    ? `已收到你们整队共 ${receipt.memberCount} 位队员的报名信息。赛事组委会将在报名截止后统一分配 Team 编号并公布。`
                    : "已收到你的散队报名信息。Tab Room 将在报名截止后按同级英语水平为你自动分队，并统一分配 Team 编号。"}
                </p>

                <ul className="mt-4 divide-y divide-emerald-200 border-y border-emerald-200 text-sm">
                  {receipt.members.map((member, index) => (
                    <li
                      key={member.displayEmail}
                      className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                    >
                      <span className="font-semibold">
                        {receipt.registrationType === "FULL_TEAM"
                          ? `${index + 1}. `
                          : ""}
                        {member.englishName} ({member.chineseName})
                      </span>
                      <span className="text-xs text-neutral-600 break-all">
                        {member.displayEmail}
                      </span>
                    </li>
                  ))}
                </ul>

                <p className="mt-5 text-xs text-neutral-600">
                  请截图保存此页面。如需修改信息或退赛，请联系赛事工作人员。
                </p>
              </section>
            ) : loadState.data.form.status !== "OPEN" ? (
              <section className="mt-8 border-l-4 border-amber-700 bg-amber-50/50 p-5">
                <h2 className="text-xl font-semibold text-black">
                  {loadState.data.form.status === "LOCKED"
                    ? "报名已截止并完成分队"
                    : "报名暂未开放 / 已关闭"}
                </h2>
                <p className="mt-2 text-sm leading-6 text-neutral-700">
                  当前不接受新的报名提交。如有疑问请联系赛事组委会。
                </p>
              </section>
            ) : (
              <form onSubmit={(event) => void handleSubmit(event)} className="mt-8 space-y-8">
                {formError ? (
                  <div
                    role="alert"
                    className="rounded-md border-l-4 border-red-700 bg-red-50 px-4 py-3 text-sm font-medium text-red-900"
                  >
                    {formError}
                  </div>
                ) : null}

                {/* 1. Registration Type */}
                <fieldset className="space-y-3">
                  <legend className="text-lg font-semibold">
                    1. 选择报名方式
                  </legend>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label
                      className={`flex cursor-pointer flex-col rounded-md border p-4 ${
                        registrationType === "FULL_TEAM"
                          ? "border-[#0727bd] bg-[#0727bd]/5 ring-1 ring-[#0727bd]"
                          : "border-neutral-300 hover:border-neutral-500"
                      }`}
                    >
                      <span className="flex items-center gap-2 font-semibold">
                        <input
                          type="radio"
                          name="registrationType"
                          value="FULL_TEAM"
                          checked={registrationType === "FULL_TEAM"}
                          onChange={() => setRegistrationType("FULL_TEAM")}
                          className="h-4 w-4 accent-[#0727bd]"
                        />
                        整队报名（Full Team）
                      </span>
                      <span className="mt-1.5 text-xs leading-5 text-neutral-600">
                        由队长一人提交，在一张表内填齐全队 {minTeamSize}–{maxTeamSize} 人信息。
                      </span>
                    </label>

                    <label
                      className={`flex cursor-pointer flex-col rounded-md border p-4 ${
                        registrationType === "FREE_AGENT"
                          ? "border-[#0727bd] bg-[#0727bd]/5 ring-1 ring-[#0727bd]"
                          : "border-neutral-300 hover:border-neutral-500"
                      }`}
                    >
                      <span className="flex items-center gap-2 font-semibold">
                        <input
                          type="radio"
                          name="registrationType"
                          value="FREE_AGENT"
                          checked={registrationType === "FREE_AGENT"}
                          onChange={() => setRegistrationType("FREE_AGENT")}
                          className="h-4 w-4 accent-[#0727bd]"
                        />
                        散队报名（Free Agent）
                      </span>
                      <span className="mt-1.5 text-xs leading-5 text-neutral-600">
                        单人报名，系统按英语水平自动同级组队（每队 {minTeamSize}–{maxTeamSize} 人）。
                      </span>
                    </label>
                  </div>
                </fieldset>

                {/* 2. Member(s) Information */}
                <fieldset className="space-y-4 border-t border-neutral-200 pt-6">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <legend className="text-lg font-semibold">
                      {registrationType === "FULL_TEAM"
                        ? `2. 填写全队队员信息（当前 ${fullTeamMembers.length} / ${minTeamSize}–${maxTeamSize} 人）`
                        : "2. 填写个人信息"}
                    </legend>
                    {registrationType === "FULL_TEAM" &&
                    fullTeamMembers.length < maxTeamSize ? (
                      <button
                        type="button"
                        onClick={addTeamMember}
                        className="min-h-10 rounded-md border border-black px-3.5 py-1.5 text-xs font-semibold hover:bg-neutral-100"
                      >
                        + 添加队员（最多 {maxTeamSize} 人）
                      </button>
                    ) : null}
                  </div>

                  {registrationType === "FULL_TEAM" ? (
                    <div className="space-y-4">
                      {fullTeamMembers.map((member, index) => (
                        <MemberFieldsCard
                          key={member.key}
                          member={member}
                          index={index}
                          isFullTeam
                          canRemove={fullTeamMembers.length > minTeamSize}
                          onChange={(next) => updateTeamMember(index, next)}
                          onRemove={() => removeTeamMember(index)}
                        />
                      ))}
                      {fullTeamMembers.length < maxTeamSize ? (
                        <button
                          type="button"
                          onClick={addTeamMember}
                          className="min-h-11 w-full rounded-md border border-dashed border-neutral-500 py-2.5 text-sm font-semibold text-neutral-800 hover:border-black hover:bg-neutral-50"
                        >
                          + 添加第 {fullTeamMembers.length + 1} 位队员
                        </button>
                      ) : null}
                    </div>
                  ) : (
                    <MemberFieldsCard
                      member={freeAgentMember}
                      index={0}
                      isFullTeam={false}
                      canRemove={false}
                      onChange={setFreeAgentMember}
                      onRemove={() => {}}
                    />
                  )}
                </fieldset>

                {/* 3. Optional Contact Info */}
                <fieldset className="space-y-4 border-t border-neutral-200 pt-6">
                  <legend className="text-lg font-semibold">
                    3. 补充联系信息（选填）
                  </legend>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="block text-sm font-medium">
                      学校（选填）
                      <input
                        type="text"
                        maxLength={120}
                        value={school}
                        onChange={(event) => setSchool(event.target.value)}
                        placeholder="例如：某某中学"
                        className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                      />
                    </label>
                    <label className="block text-sm font-medium">
                      {registrationType === "FULL_TEAM"
                        ? "队长微信号（WeChat ID，选填）"
                        : "微信号（WeChat ID，选填）"}
                      <input
                        type="text"
                        maxLength={80}
                        value={wechatId}
                        onChange={(event) => setWechatId(event.target.value)}
                        placeholder="方便赛事组委会联系"
                        className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                      />
                    </label>
                  </div>
                </fieldset>

                <div className="border-t border-neutral-200 pt-6">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="min-h-12 w-full rounded-md bg-black px-6 py-3 text-base font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:bg-neutral-500"
                  >
                    {submitting
                      ? "正在提交报名..."
                      : registrationType === "FULL_TEAM"
                        ? `提交整队报名（共 ${fullTeamMembers.length} 人）`
                        : "提交散队报名"}
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </main>
    </div>
  );
}
