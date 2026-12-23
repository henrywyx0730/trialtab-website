# 更新日志（Changelog）

本文档记录 **TrialTab**（`numt-tabulator`）的所有重要版本变更。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本（SemVer）](https://semver.org/lang/zh-CN/)：

- **`0.x.y`** — 正式上线前的测试与迭代周期（`0.4.0`–`0.6.0` 为秋季第一版实测与赛后加固；`0.7.0` 规划为春季第二版测试）。
- **`1.0.0`** — 留给暑假正式版 GA 上线。

## [未发布 / Unreleased]

### 规划中
- 春季第二版测试（Spring Beta 2）赛期实测反馈与优化。

## [0.7.5] - 2026-12-23

新增 Team Portal（选手赛前自助填 Round Roster）、Admin 队伍账号授权、Sync 自动开通队长权限、Standings Case Balance 面板、Judge Portal 右侧吸顶 Ballot 导航，以及仓库瘦身与 CI 绿灯修复（零数据库迁移）。

### 新增
- **Team Portal 赛前自助填 Round Roster（`/team` 与 `/api/rosters`）**：完全重写旧版 `/team` 页面，改为现代 Session 鉴权；队长/选手登录后可按轮次切换查看己方 side（`P`/`D`）、房间与对手，并自助填写 Opening、Closing、Witnesses、Directing & Crossing Attorneys（支持 `4v4` / `6v6` 与 `ETag` 并发保护）。保存后直接写入 `RoundRoleAssignment`，Judge 打开 Ballot 时自动预填选手名字。
- **Admin 队伍账号授权（`/teams` 与 `/api/teams/access`）**：每支队伍行新增 **Team Access** 展开面板，支持 Admin 按邮箱为队伍绑定/移除 `PARTICIPANT` 账号（未注册邮箱自动建号并预验证，禁止同一账号在同一赛事绑定多支队伍）。
- **报名 Sync 自动开通整队队长权限（`/api/registrations/sync`）**：执行 **Sync to Official Teams & Lock** 时，自动为每支 `FULL_TEAM` 的首位成员（**队长（联系人）**）开通对应 `Team` 的 Team Portal 权限。
- **Case Balance / Side Balance 面板（`/standings` 与 `/api/standings`）**：在 Standings 页面新增仅 Admin/Staff 可见的 **Case Balance** 面板，支持 **Ballots** 与 **Trials** 双视角切换，按轮次及全赛统计 `P wins`、`Ties`、`D wins` 与 `Avg. PD`（自动排除草稿、重开、All Loss 与 Championship）。
- **Judge Portal 右侧吸顶 Ballot 导航（`/judge`）**：新增 `JudgeBallotNav`（桌面端右侧 `sticky` 目录含打分进度条、完成计数、`IntersectionObserver` 滚动高亮、实时 `P / D` 总分与快捷 **Save Draft**；移动端自动切换为顶部横向条），并将 **Openings** 与 **Closings** 调整为桌面端左右两栏（左 `P` 右 `D`）。

### 变更
- **公开报名页文案调整（`/register/[slug]`）**：整队报名首张卡片标题改为 **队长（联系人）**，后续队员从 **队员 1**、**队员 2** 依次编号。
- **SEO 描述更新（`lib/seo/site-metadata.ts`）**：在站点简介与结构化数据中明确标注 `NUMT (National United Mock Trial)` 与合作赛事，避免与同名站点混淆。

### 优化与清理
- 拆分 `app/registrations/page.tsx`（1,451 → 597 行）与 `lib/registration/registration-service.ts`（1,246 → 342 行）为高内聚子模块。
- 移除已退役的 Railway/Docker/Litestream 部署文件与秋季一次性 PostgreSQL Beta 迁移/ACL 抢修脚本（净删 11,703 行），全量 CI 耗时从 11m 32s 降至 8m 8s。
- 修复 4 处积压的 CI 测试断言与装饰性 `uppercase` eyebrow 样式，恢复全量 CI 绿灯。

## [0.7.4] - 2026-11-30

新增 Admin 散队拖拽换组、微信号一键复制，以及仅限平台 Owner 的单场赛事协办 Admin 授权管理（零数据库迁移）。

### 新增
- **散队拖拽换组（`/registrations`）**：Admin 在查看自动分组的散装（Free Agent）队伍时，可直接将任意选手拖拽到另一支散队卡片，或使用卡片内的快捷下拉菜单移动；支持 `+ New Empty Team` 新建空散队与 `Reset to Auto Grouping` 一键恢复自动分组。首次手动调整会冻结所有现有散队快照，避免微调 1 名选手导致其他队伍重新洗牌；Excel 导出（`.xlsx`）与 **Sync to Official Teams & Lock** 均严格遵循手动调整结果。
- **微信号一键复制（`/registrations`）**：在 All Submissions 列表中每个 `WeChat:` 编号旁新增 **Copy**（复制后显示 `Copied ✓`）按钮，方便老师实时查看报名后台并添加选手微信。
- **单场赛事 Admin 权限管理（`/` 与 `/api/tournaments/admins`）**：仅限平台 Owner（`TRIALTAB_PLATFORM_ADMIN_EMAILS`）在首页「Your tournaments」每张赛事卡片上点击 **Admins**，按邮箱添加或移除该场赛事的协办 `ADMIN`（禁止移除自己）；若邮箱尚未注册，系统会自动建号并预验证邮箱，受邀老师直接通过 `/login` 登录即可实时管理该赛事的 `/registrations` 等页面，但无法新建其他赛事。

### 变更
- 公开报名页（`/register/[slug]`）英语能力下拉菜单默认置空为 `—`（必填），并将证书姓名字段文案精简为 `证书姓名（拼音或英文）*`。

## [0.7.3] - 2026-11-30

对齐组委会报名表必填字段、隐藏公开页分队规则说明，并在 Admin 报名管理页新增 Excel（`.xlsx`）导出。

### 新增
- **完整选手必填字段（PostgreSQL 迁移 `0008_add_registration_participant_details`）**：在 `RegistrationSubmission` 中新增 `certificateName`（证书姓名）、`gender`（性别）、`graduationYear`（高中毕业年份）、`phone`（手机号）、`parentPhone`（父母手机号）、`counselorSupport`（留学顾问老师是否支持参赛）与 `mockTrialExperience`（模拟法庭/辩论比赛经验），并将 `school` 与 `wechatId` 调整为每人必填。
- **Admin Excel 导出**：在 `/registrations` 管理页新增 **Export Excel (.xlsx)** 按钮，一键导出含「全部报名明细」与「分队结果」两个工作表的 `.xlsx` 文件。

### 变更
- 公开报名页（`/register/[slug]`）移除所有「按英语水平自动分队 / 同级分队」的文案提示，仅显示由赛事组委会统一安排组队（后台仍保留 Tab Room 自动分队引擎）。

## [0.7.2] - 2026-11-30

新增统一赛事大厅（Tournaments Hub）、赛事状态分组（In Progress / Upcoming / Past）与仅限平台 Owner 的新建赛事权限。

### 新增
- **赛事生命周期状态（PostgreSQL 迁移 `0007_add_tournament_status`）**：为 `Tournament` 新增 `status` 枚举（`UPCOMING` / `IN_PROGRESS` / `PAST`），历史赛事默认保留为 `IN_PROGRESS`，新建赛事默认 `UPCOMING`。
- **平台 Owner 建赛权限（`TRIALTAB_PLATFORM_ADMIN_EMAILS`）**：仅环境变量白名单内且已验证邮箱的平台 Owner 可通过 `POST /api/tournaments` 新建赛事并自动获得该赛事 `ADMIN` 权限（未配置时默认 fail-closed 拒绝所有创建请求）。
- **赛事状态管理**：新增 `PATCH /api/tournaments`，允许对应赛事的 `ADMIN` 修改赛事名称与状态（`Upcoming` / `In Progress` / `Past`）。
- 补充部署与最小权限授权文档（`docs/deployment/tournament-lifecycle-0007/README.md`）。

### 变更
- 登录后 `/` 统一进入「Your tournaments」赛事大厅（Admin 与 Judge 均先选赛事再进入 `/admin` 或 `/judge`），按 **In Progress → Upcoming → Past** 三组展示，并显示赛事创建日期。
- 在 `/admin` 与 `/judge` 页面顶部均新增 **All tournaments** 返回入口。

## [0.7.1] - 2026-11-30

为原生赛事报名系统补充二维码预览与高清 PNG 导出，方便嵌入微信公众号文章与海报。

### 新增
- 在 Admin 报名管理页（`/registrations`）的 Shareable URL 区域新增纯前端本地生成的报名链接二维码预览与一键下载 **1024×1024 高清 PNG**（4 格标准白边、`Q` 级 25% 容错，适配微信长按识别）。

## [0.7.0] - 2026-11-28

春季第二版测试（Spring Beta 2）筹备版本：新增 Judge 自助 Availability/Conflicts 管理与 TrialTab 原生赛事报名及自动分队系统。

### 新增
- **Judge 自助 Availability 与 Conflicts 管理**：
  - 在 Judge Portal（`/judge`）新增 Availability（按 Round、Championship 与 Presiding/Scoring 位置）与 Conflicts（声明冲突队伍或确认「No conflicts」）自助表单及 `GET`/`PUT /api/judge/preferences` API。
  - 保护已有排班（Option A）：若 Judge 已被分配至某 Round 或某支队伍，系统会拒绝取消该场 Availability 或新增冲突声明，并提示联系 Tab Room 管理员。
  - 在 Pairings 页与 `/api/judge-assignments`（新建及重新激活）对存在 team conflict 的 Judge 执行服务端硬拦截（`JUDGE_TEAM_CONFLICT`），同时在 Judges 名册页只读展示每位 Judge 的 Availability 与 Conflicts 状态。
  - 补充 PostgreSQL 最小权限运行角色授权文档（`docs/deployment/judge-self-service-privileges/README.md`）。
- **原生赛事报名与自动分队系统（PostgreSQL 迁移 `0006`）**：
  - 新增 `RegistrationForm` 与 `RegistrationSubmission` 双库 Schema 与增量迁移（SQLite + PostgreSQL `0006_add_tournament_registrations`），按 `(tournamentId, normalizedEmail)` 去重。
  - 新增公开报名页 `/register/[slug]` 与 `/api/register/[slug]`：支持**整队报名**（队长一张表填齐全队 4–8 人）与**散队报名**（单人填报）；全员必填结构化英语水平（老托福 iBT `0–120`、2026 新托福 `1.0–6.0`、IELTS `0.0–9.0`、Duolingo `10–160` 或无标化 5 档背景），`Preferred Role`（`Attorney` / `Witness` / `Both`）为选填；公开提交带限流与请求体大小上限。
  - 新增 Admin 报名管理页 `/registrations`（入口位于 Admin Dashboard `Setup` 区）与 `/api/registrations`、`/api/registrations/sync`：支持配置报名链接与开关状态、查看整队与基于 1D 精确连续 DP 的 4–8 人同级散队自动分队结果、手动覆盖英语分或移除退赛选手，以及一键按 `Team 1, Team 2, ...` 顺序同步写入 Official Teams 与 TeamMembers 并锁定报名表。
  - 补充 PostgreSQL 部署与最小权限授权文档（`docs/deployment/registration-0006/README.md`）。

## [0.6.0] - 2026-11-27

秋季赛后韧性加固、可选密码登录、自动备份与仓库瘦身。

### 新增
- 已激活账号新增可选**密码登录**方式（与邮箱 OTP 验证码并存，PostgreSQL 迁移 `0005`），并提供 `/account/password` 密码管理页面。
- 新增 GitHub Actions 定时任务（`.github/workflows/postgresql-backup.yml`），每 6 小时对 Official Neon 数据库执行 AES-256 加密逻辑备份，并附完整恢复手册（`docs/operations/database-backups.md`）。
- 新增 PR 级 GitHub Actions CI 工作流（`.github/workflows/ci.yml`），在本地 SQLite 模式下运行 lint、单元测试与构建；Vercel 限制为仅构建生产环境。

### 变更
- 统一各赛务工作流页面，将 Admin 仪表盘精简为 `Setup` 与 `Rounds` 两组。
- 在 `eslint.config.mjs` 中忽略本地 `.claude/**` 与 `data/**` 目录，并在 `tsconfig.json` 中排除 `data/`。
- 从 PostgreSQL 迁移工作流中移除已下线的 staging 目标。

### 修复
- 加固 Ballot Review、Judge 草稿恢复及旧版 Safari 浏览器在异常场景下的稳定性。
- 修复 CI 与迁移验证测试在非 macOS 主机上的兼容性问题，并收紧 OTP 发送断言。

### 移除
- 彻底清理已退役且不可达的 Classic UI 代码（`components/official-scoring-home.tsx`、`components/interface-switcher.tsx`、`ClassicTabulatorBrand`、Classic 布局分支与旧界面偏好工具），保留 `expiredInterfacePreferenceCookie` 以自动过期清理历史浏览器 cookie。
- 移除过时的 `experiments/neon-postgres/` 兼容性 PoC 目录及其 `tsconfig.json` 排除配置。

## [0.5.0] - 2026-11-22

秋季第一版实测（Fall Beta 1）赛期功能升级与现场修复。

### 新增
- 重设计 Judge Ballot 按庭审顺序排列的打分界面，支持 Judge 选择上场选手并将 Round Roster 实时同步至 Judge Ballot。
- 新增按 Round 批量导出 feedback 以及按队导出保密 feedback PDF/ZIP，统一采用 Plaintiff/Defense 术语。
- 新增按 Round 导出 Pairings PNG 图片，并在 Pairings 页通过 URL（`?round=N`）持久化当前选中的 Round。
- 新增安全删除 Judge 与身份退役机制（PostgreSQL 迁移 `0003`）、Pairings 页内联编辑 courtroom，以及参赛名单批量导入。
- 补齐 TrialTab 的 SEO 元数据、OpenGraph/Twitter 社交预览图、`robots.txt`、`sitemap.xml`，并为私密页面添加 `noindex`。

### 修复
- 防止保密评分信息泄漏到导出的 Judge feedback PDF 中。
- 新增 Judge 本地草稿恢复与防滚轮误触分数输入，避免误改分数。
- 支持 Judge 评语在不填分数的情况下独立保存（PostgreSQL 迁移 `0004`）。
- 修复跨 Round 切换时 Pairings PNG 导出按钮显示问题，并补齐 Courtroom All Loss 罚分测试覆盖。

## [0.4.0] - 2026-11-15

秋季第一版实测（Fall Beta 1）上线基线。

### 新增
- 切换为 Modern-only 生产界面路由（正式将 Classic 界面移出线上导航），新增 Judge Availability 管理。
- 引入独立多角色赛事授权，支持同一账号同时持有 `ADMIN` 与 `JUDGE` 角色且无需退出切换。
- 新增安全 Magic-Link Judge 一键激活流程，以及带强护栏的 Official/Beta 赛事初始化与 NUMT 秋季赛数据导入工具。
- 启用受控 PostgreSQL 迁移注册表、Persistent Beta 迁移与运行角色 ACL 修复流程，以及经验证的 Official Neon 初始化文档。

### 变更
- 明确拆分页面权限边界：Judge 名册与访问权限归 `/judges`，单个 Pairing 的 Presiding/Scoring Judge 分派归 `/pairings`。

### 修复
- 修正 Standings 并列名次计算、防止并发创建 Team/Pairing 冲突、修复 Round Roster 保存/加载竞态，并防止切换赛事时显示过期数据。

## [0.3.0] - 2026-10-30

TrialTab 云端架构升级、认证授权体系与 Judge Portal 上线。

### 新增
- 正式升级品牌为 **TrialTab**（含法槌标识），实现 Official 与 Beta 双模式环境隔离，并新增 Scoring Reconciliation 工作台（`/reconciliation`）。
- 建成完整生产级安全认证与权限体系：不透明 Session、CSRF 防护、邮箱 OTP 登录、Resend 签名邀请发送与 Webhook 状态对账、首个 Admin 引导激活、Upstash 限流与全接口 RBAC 鉴权。
- 新增带审计记录的 Ballot 所有权与生命周期服务（含 reopened 草稿版本）、Judge Portal（`/judge`），以及重设计的 Admin Dashboard、Teams、Pairings 与 Paper Ballot Entry（支持逐项评语）。
- 完成 Neon PostgreSQL 数据库基线、运行时适配器、Vercel 部署适配、可串行化事务重试、并发竞态压测框架与隔离版 Playwright 端到端测试。

## [0.2.0] - 2026-07-21

NUMT 2026 暑假赛本地 Tabulator。

### 新增
- 引入版本化排名引擎（`opponent_adjusted_v2`）与可复现核验机制。
- 新增 Courtroom All Loss 罚分、Championship Round Ballot 流程、可编辑队伍展示名、活跃赛事切换与暑假赛名单导入。
- 拆出独立 Courtroom Schedule 页、Pairing Judge 登记、按 Round 导出、Ballot 编辑与 0 分录入支持。

### 修复
- 收紧 Standings 平分决胜规则、Individual Awards 计算逻辑与赛中计分流程。

## [0.1.0] - 2026-06-02

初代本地 Paper Ballot Tabulator 原型。

### 新增
- 基于 Next.js、Prisma 与 SQLite 搭建初代 4v4 暑假赛 Paper Ballot 计分原型，包含基础建队、初赛 Standings 统计与 Individual Awards 流程。
