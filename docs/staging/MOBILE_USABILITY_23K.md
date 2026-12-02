# Stage 23K — mobile usability, form recovery and image optimisation

Base: `aa5a0ca` on `staging/env-foundation` (verified, clean). JavaScript-only: no change to `package.json`, `app.json`, `eas.json`, native folders, Firebase rules or functions, feature flags or secrets.

## Causes found
1. **Keyboard hides fields.** The app targets Expo SDK 58 / React Native 0.88, where Android is always edge-to-edge: the window no longer resizes for the keyboard, so `adjustResize` does nothing. Screens that pass `behavior="height"` to `KeyboardAvoidingView` (Authentication, Profile, Malloya) still work; the following did not: the Person of Interest form (`behavior` was `undefined` on Android), PoI safety sheets, both reservation forms and the review drawer (no avoidance at all, inside a `Modal`), and Enrolment (`undefined` on Android). No screen scrolled the focused input into view.
2. **Cannot go back / data lost.** Android Back called the modal's `onRequestClose`, which closed the whole form; only the on-screen Back button stepped back. Completed steps were not tappable and the review screen had no way to edit.
3. **Photograph over 5 MB.** The picker only re-encoded at quality 0.8 with no size cap and no check after selection; a large sensor or PNG exceeded the server limit, and the first sign was a generic error at upload time. Nothing was ever downscaled.
4. **Generic errors.** Every failure became one message ("Not sent yet" or the raw text), with no step to fix and no statement of what was kept.

## What changed
* **`components/KeyboardSafe.js`** (shared): `KeyboardSafeView` lifts the content (including a fixed footer) by the real keyboard height on Android (iOS keeps `KeyboardAvoidingView` padding; stands aside if the OS already resized the view); `KeyboardSafeScroll` keeps taps working, dismisses the keyboard on drag, and scrolls the focused input (including multiline) into view; `closeKeyboardIfOpen` / `useDismissKeyboardOnBack` make Back close the keyboard first. Typed text lives in screen state, so opening/closing the keyboard never touches it.
* **Applied to** the PoI form, PoI safety sheets, both reservation forms and the Business review drawer; Enrolment now uses the same `height` behaviour as Authentication. **Audited and left unchanged:** Authentication, Profile, Malloya (already avoid the keyboard), Home/Township search, header search, Eskom (single inline search/amount fields in scrolling lists with `keyboardShouldPersistTaps` where applicable). Not verified on a device: see checklist.
* **PoI navigation:** tap any reached step in the progress bar; Back button; Android Back steps back, and on step 1 asks "Discard this report?" if anything was entered; review screen has Edit buttons (person & photos, description, last seen, your details); validation errors on submit name the step and offer "Go to step N". Answers, photographs, request id and upload state are in one component and survive all navigation and failures.
* **Photographs** (`utils/poi/photos.js`): picks with the already-installed `react-native-image-picker`, asking it to downscale to 2560 px and re-encode at 0.85 (this also bakes the EXIF rotation into the pixels; the server strips EXIF), falling back to the existing `expo-image-picker` (quality 0.7). Size is checked immediately after selection (picker value, else measured from the file) against **4.5 MB** (90% of the unchanged 5 MB server limit). A photograph that is too large, unsupported (e.g. HEIC/GIF) or unreadable is **kept on screen** with its size, a reason and Replace/Remove; Continue and Submit are blocked until fixed. Thumbnails show size; each photo has Replace and Remove; uploaded photographs show a tick and are never uploaded twice. Photos stay in the private pending folder; no download URL is requested.
* **Errors** (`utils/poi/errors.js`): photo too large / cannot be used / upload failed, network, session expired, server rules (daily limit, etc.), generic. Each has a title, plain message, "N of M photos already uploaded" and, where relevant, a button to the affected step. The raw error text is never shown or logged.
* **Retry:** one request id per report, reused on every retry (`poiSubmitReport` is idempotent); finished uploads are skipped; double taps are ignored.

## OTA compatibility (existing staging APK, runtime `staging-1`)
JS-only and compatible. **Dependency on the installed APK:** `react-native-image-picker ^8.2.1` is in `package.json` since the initial commit, so it should be autolinked in the APK; this could not be verified from here. If it is missing at runtime the code does not crash: it falls back to `expo-image-picker`, and an oversized photograph is then shown with "could not be made smaller" for the person to replace (no automatic downscale on that path).
**A new APK would be needed only if** you want guaranteed post-selection compression for any picked file: add `expo-image-manipulator` (native module, not installed). Not done; no runtime version change.

## Device checklist (staging APK)
1. Open the PoI form on a phone with a large on-screen keyboard: on every step the focused field stays visible, multiline fields (What happened, Distinguishing features, Clothing) can be typed in and scrolled, Continue is reachable (scroll or dismiss), dragging the screen dismisses the keyboard.
2. Type, then press Android Back with the keyboard open: only the keyboard closes. Press Back again: previous step, answers intact. On step 1 with data: "Discard this report?".
3. Tap earlier steps in the progress bar and "Edit …" on the review screen; all answers and photos remain.
4. Add a 12 MP+ photo, a screenshot PNG, and a photo taken in portrait: sizes under 4.5 MB are shown; the portrait photo is upright after upload (moderator view) and the report has no "image-orientation-dropped" flag. Try a HEIC/GIF: explained, can be replaced/removed.
5. Replace and remove individual photos; navigate back and forward: photos stay.
6. Airplane mode at Submit: "Network connection failed", nothing reset; switch back on, Try again: one report, no photo re-uploaded (Storage shows one object per photo).
7. Sign out in another place/expire the session: "Please sign in again" message; answers kept.
8. Booking/reservation forms and the review drawer: same keyboard checks. Enrolment and Profile: confirm no jump or double gap (Enrolment now uses `height`).

## Limitations
* Not run on a device; keyboard geometry and image encoding are verified only in simulation (mocks) plus code review.
* Whether the optimising picker rotates every EXIF orientation correctly on all Android makers is unverified; the server flags any photo whose orientation tag it had to drop.
* Photographs already uploaded and then replaced remain in the person's private pending folder until the normal cleanup.
* The first Back on step 1 only asks for confirmation when something was entered or picked.

## Rollback
Revert the commit (or publish the previous staging update). No data, rules or native state is involved.
