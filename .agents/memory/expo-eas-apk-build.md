---
name: EAS APK build branches
description: Remote-ref and toolchain requirements for VocabFlow's Git-based Android APK builds.
---

Git-based EAS builds use configuration from the selected remote commit, not from the current Replit workspace. Each build branch must include the EAS project ID and a compatible APK profile. EAS also resolves Git refs against the repository connected in the Expo project's GitHub settings.

**Why:** A new Android branch lacked the project ID and pinned toolchain even though those settings existed in another branch. EAS fell back to Node 18, pnpm 8 and JDK 11, then failed dependency installation or project linking.

**How to apply:** Before starting a remote build, inspect `app.json` and `eas.json` on the exact remote ref; confirm `extra.eas.projectId`, Node 22, pnpm 10 and an SDK-matched Android image are present. Also verify that the Expo project's GitHub connection exposes the intended repository and branch.
