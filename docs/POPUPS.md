# Dynamic popups and pull-to-refresh (mobile app)

CMS → **Popups** (Super Admin) writes campaigns to the `popups` Firestore collection. The app reads them, decides locally what to show, and shows **at most one modal at a time**.

## What the app does

| Piece | File |
|---|---|
| Shared screen ids (identical file in the CMS; hash pinned by a test in each repo) | `config/popupScreens.js` |
| Normalise a document, schedule window, priority | `utils/popupModel.js` |
| Frequency memory (local) | `utils/popupFrequency.js` |
| One cache of active campaigns | `utils/popupConfig.js` |
| State machine and timers | `utils/popupController.js` |
| Focus + "do not interrupt" blockers | `utils/popupGuards.js` |
| The single host and the modal | `components/PopupHost.js`, `components/PopupModal.js` |

`PopupHost` is rendered once, in `App.js`, **only after sign-in and enrolment are complete**. It is never shown over sign-in, enrolment or the splash.

## Display flow

`idle → preparing` (image preloaded, bounded to 6 s) `→ presenting` (modal mounted; it must report `onShow` within 3 s) `→ visible` (**impression recorded, timer started**).

* The display timer starts only when the modal is on screen and its content is ready. Image loading never consumes display time.
* If the image fails or times out, the popup shows without it (an image-only campaign is skipped).
* Everything is re-checked immediately before display (active, window, screen, frequency, blockers).
* Settle delay 900 ms after arriving on a screen; 45 s quiet period after a popup closes. A campaign is shown at most once per arrival on a screen.
* Timers carry the token of their own popup, so a stale timer cannot close a later one. Dismissal, navigation, deactivation, sign-out and unmount clear timers.
* App to background: the countdown **pauses** and resumes with the remaining time. A pull-to-refresh or config refresh never restarts a visible popup's timer.
* Dismissal paths: close button (44 px, labelled "Close"), tap outside, Android back, timer (auto mode), opening the link.

## Frequency (per campaign, per signed-in user)

| Value | Meaning |
|---|---|
| `visit` | Every arrival on a targeted screen (once per arrival). |
| `session` | Once per **session = the life of the JS process**. A cold start is a new session; going to the background and back is not. Not persisted. |
| `daily` (default) | Once per **Africa/Johannesburg calendar day** (UTC+2, no DST). |
| `install` | Once per installation. Persists until app data is cleared or the app is uninstalled. |

Records are keyed by **campaign id** (not by screen), so a multi-screen campaign obeys its frequency across all its screens, and by user uid (a shared phone does not share history). Editing a campaign keeps its id, so history is **not** reset; to show it again, duplicate it (new id). Storage: AsyncStorage `popup_freq_v1:{uid}`, bounded to 100 records, 400-day age cap. A record is written only when the popup is actually visible. No Firestore writes per impression.

## Configuration cache and Firebase cost

* One bounded one-shot query: `popups where isActive == true limit 50`. No per-screen listeners, no `onSnapshot`.
* AsyncStorage `popups_config_v1`; refreshed on launch/foreground only when older than **30 min**; forced by pull-to-refresh but not more than once per **15 s**; concurrent requests share one read.
* A cache older than **24 h** is ignored, so a campaign switched off in the CMS cannot linger forever on a phone that stays offline.
* Maximum 50 campaigns (CMS refuses a 51st active one). Cost ≈ one read of ≤ 50 small documents per device per 30 minutes of use, at most; typically a handful.

## Safe states (popups are held back, never dropped)

A screen registers a blocker with `usePopupBlocker(active)` while a sensitive operation is open: sign-in/enrolment loader (`App.js`), detail sheets, township sheet, reservation forms, restaurant reservation form, filters and pickers, profile editing or full-screen photo, Home search, and **Malloya while an answer is being produced**, while the history list is open or while a location request is pending. The popup is shown after the blocker clears. The Emergency screen is not a targetable screen at all.

## Security and scheduling

* Writes: active Super Admin only (rules + CMS guard). No other role was granted anything. Ordinary users read active campaigns only, through the bounded query.
* URLs: http(s) only in CMS, rules and app; the app re-validates before opening. Descriptions are plain text, rendered with `<Text>`; never HTML.
* **Scheduling is evaluated on the device, from a cached configuration. It is not a confidentiality control**: an active campaign's content is readable by anyone who can query `popups`, before its start time, and a phone with a wrong clock shows it on its own clock. Do not put embargoed information in a campaign.
* Storage `popups/{campaignId}/{file}`: readable by address (the app must show it), listable and writable only by the Super Admin, image types, 3 MB. A download URL works for whoever holds it.

## Pull-to-refresh

`hooks/usePullRefresh.js` + `utils/appRefresh.js` give every data screen the same behaviour:

* native `RefreshControl` (brand colour); the spinner stays at least 450 ms;
* overlapping pulls share one refresh; a pull within 3 s of a **successful** one is absorbed (no extra reads); after a **failure** a retry is immediate;
* a refresh also force-refreshes the popup configuration (best-effort, rate limited);
* existing content is never cleared. A failed or offline refresh keeps what is on screen and in the cache (the cache is replaced only by a successful read) and shows a short non-blocking notice;
* search text, filters, tabs, sort, selected items and navigation are state of the screen and are untouched; auth/enrolment are not read or reset;
* nothing is set after unmount; `useOfflineData` shares one in-flight read per collection and updates sibling hooks (Home) from it, with no duplicate records.

Screens: Home, Xplore, Townships, Accommodation, Attractions, Recreation, Healthcare, Public Services (`ExploreList`), Restaurants, Business, Transport, Emergency, Eskom, News, Events, Community, Profile (re-reads the profile unless there are unsaved edits) and Malloya.

**Malloya refresh is read-only** (`utils/ai/refreshPolicy.js`): it may re-read usage/allowance/config and, only while the history list is open, the conversation **list**. It never touches the open conversation, the input box, a pending or failed message or the request id, and never calls the chat function, so it cannot clear a conversation, resend, create another AI response, use allowance, interrupt an answer or duplicate a message. While an answer is in progress, offline, or when the assistant is not available, a pull makes no call at all.
