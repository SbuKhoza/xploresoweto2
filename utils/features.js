// Feature switches. Flipping one on later re-exposes the feature WITHOUT code changes elsewhere.
//
// STAGING-ONLY gate. These are DIRECT `process.env.EXPO_PUBLIC_*` references (no destructuring, no helper, no dynamic key) so Expo can
// substitute them at build time. Both must match: a production build, a missing value or a mismatched pair leaves the feature OFF.
// The existing Firebase environment and native-identity validation (Firebase/env/validate.js) still decides whether the app boots at all.
const IS_STAGING_BUILD =
  process.env.EXPO_PUBLIC_APP_ENV === "staging" &&
  process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID === "xploresoweto-staging"

export const FEATURES = Object.freeze({
  // Hidden until the Google OAuth client IDs are configured (the IDs in Authentication.js are placeholders).
  googleSignIn: false,
  // Person of Interest is ON only in staging builds (see IS_STAGING_BUILD). It stays OFF in production until photograph-access, privacy and
  // safeguarding approval is given. Off means: no route, no Community card, no Firestore read, no Storage upload.
  // This flag does NOT accept reports by itself: the server switch (poi-config, set by a Super Admin in the CMS via poiAdminSetConfig) is a separate gate.
  personOfInterest: IS_STAGING_BUILD,
  // App Updates management card + notification in Profile (manual OTA check / download / restart). Staging only for initial testing.
  appUpdates: IS_STAGING_BUILD,
  // "The ultimate guide to Soweto" assistant (Home card + SowetoAI route). OFF by default so nothing is exposed before the AI
  // functions are deployed and enabled. To try it locally: EXPO_PUBLIC_AI_ASSISTANT=true npx expo start
  // (or change this to true). Off means: no Home card, no route, no callable is ever invoked. The implementation is kept.
  aiAssistant: process.env.EXPO_PUBLIC_AI_ASSISTANT === "true",
})
