---
name: EAS APK build branches
description: Remote-ref and toolchain requirements for VocabFlow's Git-based Android APK builds.
---

Git-based EAS builds use configuration from the selected remote commit, not from the current Replit workspace. Each build branch must include the EAS project ID and a compatible APK profile. EAS also resolves Git refs against the repository connected in the Expo project's GitHub settings.

**Why:** A new Android branch lacked the project ID and pinned toolchain even though those settings existed in another branch. EAS fell back to Node 18, pnpm 8 and JDK 11, then failed dependency installation or project linking.

**How to apply:** Before starting a remote build, inspect `app.json` and `eas.json` on the exact remote ref; confirm `extra.eas.projectId`, Node 22, pnpm 10 and an SDK-matched Android image are present. Also verify that the Expo project's GitHub connection exposes the intended repository and branch.

For a diagnostic APK that must exclude a native module, `expo.autolinking.exclude` alone may not remove it from the EAS Gradle build or APK. Remove the package dependency and plugin from that build ref, then verify both the resolved Android modules and the final APK contents.

**Why:** A diagnostic build that omitted Sherpa model assets still compiled the Sherpa native module and packaged its `.so` libraries, so the intended crash isolation had not actually happened.

**How to apply:** For native-module isolation, check the dependency graph and Android autolinking before building, then inspect the finished APK for the module's native libraries and model assets.

Do not bump a Sherpa native AAR independently from its React Native wrapper and EAS NDK. A newer native artifact can change its Maven classifier and minimum NDK while the published React Native wrapper still expects the older layout.

**Why:** The current React Native wrapper and the newest native release do not share the same packaging contract or NDK baseline; a version-only Gradle override can break Kotlin class extraction or runtime loading.

**How to apply:** Before updating Sherpa, verify the wrapper's Gradle extraction logic, the exact AAR assets/classifier, and the EAS image's NDK; update them together and test on-device before replacing a stable APK.
