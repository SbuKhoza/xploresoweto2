# OTA compatibility assessment
- **JS-only.** Changed app files: `components/personofinterest/*`, `screens/Community.js`, `utils/poi/*`, tests, docs. No change to `package.json`, lockfile, `app.json`, `eas.json`, `android/`, `scripts/`, babel or metro config (guarded by `poi_rules_static.test.js`).
- **No new native dependencies.** Uses `expo-image-picker`, `firebase/storage`, `@react-native-community/netinfo` (all already in the app). `expo-image-manipulator` was deliberately NOT added; EXIF stripping is server-side.
- Runtime compatible with the current binary as long as the binary already contains `expo-image-picker` (it does: Profile screen uses it).
- The feature flag is compiled in (`FEATURES.personOfInterest = false`): an OTA of this branch changes nothing user-visible until the flag is flipped in a later JS update, and the server switch is also off.
- Backend must be deployed first (callables, rules, indexes) before the flag is turned on; an older app never calls the new callables.
- This task did not publish an OTA or build an APK.
