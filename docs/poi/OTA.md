# OTA compatibility assessment
- **JS-only.** Changed app files: `components/personofinterest/*`, `screens/Community.js`, `utils/poi/*`, tests, docs. No change to `package.json`, lockfile, `app.json`, `eas.json`, `android/`, `scripts/`, babel or metro config (guarded by `poi_rules_static.test.js`).
- **No new native dependencies.** Uses `expo-image-picker`, `firebase/storage`, `@react-native-community/netinfo` (all already in the app). `expo-image-manipulator` was deliberately NOT added; EXIF stripping is server-side.
- Runtime compatible with the current binary as long as the binary already contains `expo-image-picker` (it does: Profile screen uses it).
- The feature flag is derived at build time from `EXPO_PUBLIC_APP_ENV` and `EXPO_PUBLIC_FIREBASE_PROJECT_ID` (staging only; production stays OFF). A staging OTA of this branch makes the Person of Interest entry visible to staging builds; the server switch (CMS) still decides whether reports are accepted. Do not publish this to the production channel.
- Backend must be deployed first (callables, rules, indexes) before the flag is turned on; an older app never calls the new callables.
- This task did not publish an OTA or build an APK.
