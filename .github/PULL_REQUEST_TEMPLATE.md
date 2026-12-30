<!--
  PR template for AgenticF (ODD workflow).
  Language: English (Spanish is reserved for chat with the agent only).
  Remove sections that do not apply (e.g. DB Migrations) instead of leaving them empty.
-->

# <type>(seed-XX): <short summary>

## 1. General Description

<!-- What this PR does, why, and the user-visible outcome. 2-5 sentences. -->

| | |
| :--- | :--- |
| **Seed note** | `04_Seeds/YYYY-MM-DD_seed-XX-<name>.md` (vault) — status: `harvested` |
| **Roadmap block** | Block XX — <name> |
| **TDD mode** | `Strict TDD` / `[TDD-SKIP]` — <reason + alternative verification> |

## 2. Changes by File / Function

<!--
  List only SIGNIFICANT changes: new commands, services, handlers, repositories,
  UI flows, schema changes. Small tweaks (typos, formatting, imports) do not need
  to be listed. One bullet per file, sub-bullets per function/behavior.
-->

- `path/to/file.ts`
  - `functionName()` — what changed and why.
- `path/to/other.tsx`
  - `ComponentName` — what changed and why.

## 3. Tests

### Added

- `path/to/file.test.ts` — <case name>: <what behavior it verifies>.

### Modified

- `path/to/file.test.ts` — <what changed and why> (or "None").

### TDD evidence (Strict TDD only)

<!-- RED → GREEN confirmation per layer, e.g.: "Domain RED (2 failures) → GREEN; API RED (2 failures) → GREEN". Write "N/A ([TDD-SKIP])" when applicable. -->

## 4. Verification Evidence

<!-- Paste REAL output executed after the last edit. Do not mark the PR ready without it. -->

```text
pnpm -r test:
  packages/domain: Test Files X passed | Tests X passed
  apps/api:        Test Files X passed | Tests X passed
  apps/web:        Test Files X passed | Tests X passed
pnpm -r typecheck: <clean / errors>
biome lint:        <clean / errors>
pnpm -r build:     <clean / errors>
```

## 5. Decisions

<!-- Per docs/DECISIONS.md + ADR in System_Overview.md. -->

- **Made:** <new decision taken in this PR + where it was recorded>.
- **Modified:** <closed decision changed here + sync done in DECISIONS.md / ADR / ROADMAP / BACKLOG — or "None">.
- **Respected:** <closed decisions this PR preserves — or "None">.

## 6. Security & Privacy (if applicable)

<!-- Agent guardrails, tenant isolation, auth/session impact, sensitive data handling. Write "Not applicable." otherwise. -->

## 7. DB Migrations (if applicable)

<!-- Drizzle migration files, schema changes, backfill. Write "None." otherwise. -->

## 8. Out of Scope & Follow-ups

- **Intentionally excluded:** <what is NOT part of this PR and why>.
- **V2 backlog hooks:** <refs to docs/BACKLOG_V2.md, or "None">.
- **Technical debt:** <registered in System_Overview "Known Technical Debt", or "None">.

## 9. Closing Checklist

- [ ] Strict TDD respected, or `[TDD-SKIP]` declared with reason + alternative verification
- [ ] Tests / typecheck / lint / build green (real evidence pasted in §4)
- [ ] Seed note updated (`status: harvested` + Closing Evidence with real output)
- [ ] System_Overview tracker updated (new contracts, patterns, or ADRs)
- [ ] No conflicts with `DECISIONS.md` / `BACKLOG_V2.md` (or user approved and docs synced)
- [ ] Atomic commit `<type>(seed-XX): <summary>` on the Seed branch
