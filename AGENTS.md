<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## Project Type

NUMT Tabulator is a focused operational product for local tournament tabulation. It uses Next.js, React, Prisma, and SQLite to manage tournament setup, teams, pairings, courtroom scheduling, paper ballot entry, ballot review, standings, exports, awards, and championship workflows.

Prioritize correctness, speed, clarity, and data integrity over visual flourish. Treat scoring, standings, awards, All Loss, championship, ballot editing, active tournament state, and database behavior as regression-sensitive.

## Core Repository Safety

- Run `git status` before making changes.
- Inspect relevant files and explain the implementation plan before editing.
- Work only inside this repository.
- Modify only files directly related to the requested task.
- Prefer the smallest safe change that solves the problem.
- Preserve existing functionality unless the request explicitly changes it.
- Do not delete or rename files without explicit approval.
- Do not commit or push automatically.
- Do not reset, rewrite, clean, or otherwise alter Git history.
- Do not discard existing uncommitted changes.
- Ask for approval before:
  - installing or removing dependencies
  - changing environment files
  - modifying build, deployment, or tool configuration
  - running database migrations
  - deleting files
  - killing processes
  - changing ports
  - executing destructive commands
- After editing, report:
  - summary
  - changed files
  - tests and checks run
  - remaining risks or concerns
  - diff

## Validation Defaults

- For application or API changes, run the relevant available checks. Prefer:
  - `npx prisma validate` when Prisma/schema/database behavior may be involved
  - `npx prisma generate` after Prisma schema/client-affecting work
  - `npm run build` for Next.js/TypeScript changes
  - `npm run lint` when lint-sensitive code or broad frontend changes are touched
- Do not claim success for a check that was not run.
- If a check cannot run because of the environment, report the exact failure and whether it appears product-related.

## Skill Routing

### Superpowers

Use Superpowers for complex or risky work, including:

- new product features
- architecture changes
- multi-file refactors
- difficult or unclear bugs
- database, authentication, permissions, scoring, standings, awards, or state-management logic
- migrations
- test-driven implementation
- systematic debugging
- regression-sensitive work
- completion verification

Do not invoke the full Superpowers workflow for copy changes, isolated spacing/color/icon/typography tweaks, obvious single-file fixes, or trivial CSS adjustments. When Superpowers is used, keep the process proportional to the task.

### Taste And Frontend Design

Use Taste/design guidance for major visual redesigns, brand-facing pages, typography, hierarchy, spacing, composition, or work that risks looking generic.

For this project, most screens are operational tables, forms, and workflows. Do not let visual design guidance override tab-room usability. Favor:

- white background and black text unless the task says otherwise
- dense, readable tables and forms
- clear labels and plain controls
- predictable keyboard and focus behavior
- explicit success/error states
- accessibility and contrast
- minimal animation

Avoid decorative complexity that slows tournament operations.

### React Bits

Treat React Bits as an optional component source, not as this repository's design system.

It may be used without a separate approval checkpoint only for subtle, low-risk micro-interactions such as restrained hover feedback, lightweight loading/status indicators, or small transitions that preserve the existing visual language.

Before adding a visually prominent React Bits component, request visual approval and include the exact component, intended location, rationale, preview, mobile behavior, performance cost, and reduced-motion behavior.

### Unicorn Studio And Heavy WebGL Effects

Never add Unicorn Studio, a major WebGL background, particles, beams, magnetic cursor effects, or another heavy visual effect without explicit visual approval.

These effects are generally inappropriate for NUMT Tabulator's dashboards, tables, ballot workflows, courtroom scheduling, standings, awards, and other utility interfaces. If explicitly considered for a brand-facing page, provide the effect description, placement, rationale, preview/reference, loading and GPU implications, mobile/static fallback, readability plan, failure behavior, and `prefers-reduced-motion` behavior before implementation.

## Visual Approval Checkpoints

For substantial design work, do not implement the entire redesign in one uninterrupted pass.

1. Design direction: present the current diagnosis, intended visual direction, typography, density, color/contrast approach, references, unchanged elements, and files expected to change. Wait for approval when the direction meaningfully departs from the current UI.
2. Primary focal effect: request explicit approval before implementing a hero animation, major React Bits component, Unicorn Studio, WebGL background, large text animation, particles, beams, magnetic cursor, or any dominant visual identity effect.
3. Desktop review: after the first desktop implementation pass, run locally when practical and provide screenshots or preview notes for hierarchy, spacing, typography, composition, cards, and animation rhythm.
4. Mobile review: check text overflow, horizontal scrolling, touch targets, navigation, density, animation intensity, fallback behavior, loading performance, and whether effects should be simplified or disabled.
5. Final engineering verification: after visual approval, run relevant checks and review keyboard navigation, focus states, semantic structure, contrast, `prefers-reduced-motion`, runtime performance, and browser console errors when applicable.

## Project-Specific Defaults

- Pairings creates matchups only; courtroom room/judge scheduling belongs to Courtroom Schedule.
- Courtroom All Loss belongs to Paper Ballot Entry and is displayed read-only where needed.
- Preliminary standings, awards, and championship workflows are separate; avoid changes that mix them unintentionally.
- CSV/image exports must match the data and wording shown in the corresponding UI.
- Do not change Prisma schema or create migrations unless explicitly requested or absolutely necessary.
- Preserve active tournament localStorage behavior unless a task explicitly changes it.
- Keep UI simple and tab-room friendly. Avoid generic AI landing-page patterns, excessive gradients, glass cards, oversized rounded rectangles, and purposeless animation.
