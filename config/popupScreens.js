// POPUP SCREEN CONTRACT: shared, byte-for-byte, between the mobile app (config/popupScreens.js) and XploreCMS (src/lib/popupScreens.js).
// A campaign targets stable screen ids, never display labels or route names. To add a screen: add it here in BOTH repositories (the contract
// test in each repository pins this file's hash, so a one-sided edit fails), then map its route name in ROUTE_TO_SCREEN.
// Unknown ids are never treated as "all screens": the app ignores them, and a campaign left with no known screen is never shown.
// Deliberately NOT targetable: sign-in, enrolment, splash, the Emergency screen (people use it in urgent situations) and any form or sheet.
export const POPUP_CONTRACT_VERSION = 1

export const POPUP_SCREENS = Object.freeze([
  { id: "home", label: "Home", route: "Home", group: "Main" },
  { id: "xplore", label: "Xplore", route: "XploreMain", group: "Main" },
  { id: "townships", label: "Townships", route: "SowetoTownships", group: "Main" },
  { id: "malloya", label: "Malloya", route: "SowetoAI", group: "Main" },
  { id: "profile", label: "Profile", route: "Profile", group: "Main" },
  { id: "community", label: "Community", route: "CommunityMain", group: "Community" },
  { id: "news", label: "News", route: "News", group: "Community" },
  { id: "events", label: "Events", route: "Events", group: "Community" },
  { id: "eskom", label: "Eskom", route: "Eskom", group: "Community" },
  { id: "accommodation", label: "Accommodation", route: "Accommodation", group: "Listings" },
  { id: "restaurants", label: "Restaurants", route: "Restaurants", group: "Listings" },
  { id: "attractions", label: "Attractions", route: "Attraction", group: "Listings" },
  { id: "recreation", label: "Recreation", route: "Recreation", group: "Listings" },
  { id: "business", label: "Business", route: "Business", group: "Listings" },
  { id: "transport", label: "Transport", route: "Transport", group: "Listings" },
  { id: "healthcare", label: "Healthcare", route: "Healthcare", group: "Listings" },
  { id: "publicservices", label: "Public Services", route: "PublicService", group: "Listings" },
])

export const POPUP_SCREEN_IDS = Object.freeze(POPUP_SCREENS.map((s) => s.id))
const ROUTE_TO_SCREEN = Object.freeze(Object.fromEntries(POPUP_SCREENS.map((s) => [s.route, s.id])))

export const isPopupScreenId = (id) => typeof id === "string" && POPUP_SCREEN_IDS.includes(id)
/** The screen id for a navigation route name, or null when that route cannot show popups. */
export const screenIdForRoute = (routeName) => (typeof routeName === "string" && Object.prototype.hasOwnProperty.call(ROUTE_TO_SCREEN, routeName) ? ROUTE_TO_SCREEN[routeName] : null)

export const POPUP_FREQUENCIES = Object.freeze(["visit", "session", "daily", "install"])
export const DEFAULT_FREQUENCY = "daily"
export const DURATION_PRESETS = Object.freeze([5, 10, 15, 30, 60])
export const POPUP_LIMITS = Object.freeze({
  name: 80, title: 80, description: 600, buttonText: 24, imageUrl: 2000, externalUrl: 2048,
  priorityMin: 0, priorityMax: 100, durationMin: 1, durationMax: 300, maxCampaigns: 50, defaultButtonText: "Learn more",
})
export const POPUP_FIELDS = Object.freeze([
  "name", "title", "description", "imageUrl", "externalUrl", "buttonText", "targetScreens", "allScreens", "isActive", "priority", "frequency",
  "autoDismiss", "displayDurationSeconds", "showCountdown", "startAt", "endAt", "createdAt", "updatedAt", "createdBy", "updatedBy",
])
