# WayLane Frontend — agent map

Source: https://github.com/KobaProduction/WayLane/tree/main/services/frontend

Reusable engineering guidance: https://github.com/ArthurKoba/ai-agent-workflow
Read the workflow AGENTS.md; load relevant frontend, Git and bootstrap skills only.

## Subscription Access

Before changing subscription navigation, settings, browser visibility, client
responses or device events, read
[Subscription Access](../../docs/contracts/subscription-access.md) completely.
Do not add UI-only policy semantics or claim a client refresh from preview;
update the matching acceptance item when the UI actually passes validation.

## Code and contracts
- `src/`: current React UI; Vue 3 migration is future development. Strict [FSD dependency boundaries](ARCHITECTURE.md) are mandatory: use public slice entry points across layers and relative imports within a slice. No deferred features or lint exemptions.
- `subscription-page/`: future Vue subscription interface.
- `package.json`, `bun.lock`: toolchain and dependencies.
- Run the configured staged quality lint before committing. The full `scripts/verify.sh` gate runs FSD and quality checks, locked vendor compilation and tests, application tests, TypeScript, and the production build. Preserve the documented 100-line budget for React render callables; backend function budgets are separate.
- Backend API authority: `services/backend/` in this monorepo.
- `UPSTREAM.md` and `LICENSING.md`: source provenance and license scope.

Do not change production subscription links or gateway behavior without approval.
