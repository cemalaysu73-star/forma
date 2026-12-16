## What and why

<!-- One logical change. Link the issue if there is one. -->

## How it was tested

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] Ran the app (`npm run dev`) and tried the change. Describe what you did:

## Checks

- [ ] No new outbound network request, or [PRIVACY.md](../PRIVACY.md) is updated in this PR
- [ ] No new stored data, or [PRIVACY.md](../PRIVACY.md) is updated
- [ ] New or changed UI-to-main message: validated in `src/shared/commands.ts`, with tests in `tests/commands.test.ts`
- [ ] Web content gains no new capability (no preload, no IPC, no wider `webPreferences`), or [docs/THREAT_MODEL.md](../docs/THREAT_MODEL.md) is updated
- [ ] UI: tokens only, both themes checked, Motion Reduced checked, keyboard reachable; screenshots attached
- [ ] Docs match the code ("Planned" items are not described as working)
- [ ] [CHANGELOG.md](../CHANGELOG.md) updated under Unreleased
- [ ] New dependency: justified here, licence listed in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)

By submitting this pull request I agree that my contribution is licensed under MPL-2.0.
