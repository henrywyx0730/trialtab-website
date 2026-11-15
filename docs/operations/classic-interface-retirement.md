# Classic Tabulator retirement

Modern TrialTab is the only supported production interface. Classic was retired from routing and
navigation on 2026-11-14, ahead of NUMT 2026 Fall (November 21–22). Classic-only code was left in
place, unreachable, so the tournament build carries no large deletion. Remove it after the
tournament with the plan below.

## What changed in production behavior

| Before | After |
| --- | --- |
| Official `/` rendered the Classic nine-step home | `/` is the Modern home. An ADMIN opens `/admin`, carrying the URL `tournamentId` only if the account administers it. A Judge with exactly one Judge tournament (and no ADMIN role) opens that Judge Portal. Everyone else sees the authorized home list. |
| Official `/setup` showed the read-only Classic setup page | Redirects to `/admin`, carrying the URL or remembered tournament. The dashboard re-authorizes it. Beta keeps its own `/setup`. |
| Classic/Modern switch in the Official header | Removed. Official renders no interface switch. |
| `trialtab_interface` cookie read on every request | Never read. Any existing cookie is expired on the next Official page load. |
| Classic brand, "Official workflow" links and footer | Never rendered. Every workflow page links back to the Modern dashboard. |
| Classic home warned about non-opponent-adjusted tournaments | The same warning appears on the Modern dashboard. The server still enforces the scoring policy in standings, protected reads and reconciliation. |

Shared backend behavior is unchanged: APIs, authorization, scoring, standings, ballots and data.

## Unreachable code to remove after the tournament

| Item | Location | Notes |
| --- | --- | --- |
| Classic home | `components/official-scoring-home.tsx` | No route imports it. |
| Interface switch | `components/interface-switcher.tsx` | No component imports it. |
| Classic brand | `ClassicTabulatorBrand` in `components/official-header-bar.tsx` | Used only by the retired home and the dead branches below. |
| Classic presentation branches | `components/tournament-operations-shell.tsx` (`presentation` prop and `classic` branch); `components/official-operations-header.tsx` | `useTrialTabInterface().classic` is always `false`. |
| Classic form layout | `classicLayout` in `app/teams/page.tsx` and `app/pairings/page.tsx` | Always `false`. Modern keeps the "Add team" / "Add pairing" create forms. |
| Interface-preference helpers | `lib/interface-navigation.ts`: `TRIALTAB_INTERFACES`, `DEFAULT_INTERFACE`, `readInterfacePreference`, `parseInterfacePreference`, `interfacePreferenceCookie`, `impliedInterfaceForPath`, `interfaceForPath`, `switchDestinationPath`, `recordsImpliedInterface`, `adminHomeOpensModern` | Still used: `interfaceHref`, `readActiveTournamentId`, `interfaceHomeLink("modern")` and `expiredInterfacePreferenceCookie`. |
| Constant context fields | `selected`, `recorded`, `selectInterface`, `canSwitch` in `components/trialtab-interface-context.tsx` | Keep `hasAdminAccess` and `forgetAdminAccess`. |
| Official labels | `operationsHomeLink("official")` in `lib/application-mode.ts` ("Official workflow") | Only the retired branches reach it. |
| Tests about the retired home | The first two tests in `tests/official-mode-ui.test.ts` | They describe `official-scoring-home.tsx`. |

Keep the cookie-expiry step (`expiredInterfacePreferenceCookie`) for at least one more release, so
browsers that held a Classic preference are cleaned up.

## Cleanup procedure (post-tournament, separate change)

1. Delete or simplify the items above in one focused change. Do not touch APIs, `lib/scoring`,
   `lib/standings`, `lib/ballots`, `lib/authorization` or the Prisma schemas.
2. Run `npm run lint`, `npx tsc --noEmit`, `npm test` and `npm run build`.
3. Run the browser suites in both modes: `npm run test:e2e`, then again with the Official
   environment (`TRIALTAB_APPLICATION_MODE=official` and the matching origins, as in
   `tests/e2e/official-mode.spec.ts`).
4. Check that `grep -rn "Classic\|classicLayout\|official-scoring-home\|interface-switcher" app components lib`
   returns nothing outside comments.

## Roles at launch (no grants are part of this release)

- Henry Wu: ADMIN + JUDGE. The existing ADMIN grant stays. JUDGE comes from the normal Judge
  invitation flow: an ADMIN accepting a matching Judge invitation keeps ADMIN, as covered by
  `tests/activation-claim-service.test.ts`.
- Caldecott Yuan: JUDGE only. No ADMIN grant is planned, prepared or performed. Nothing in the
  code depends on any person's email address.
- All other Judges: JUDGE only.
