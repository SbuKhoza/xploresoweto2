import { useState, useEffect } from "react"
import { NavigationContainer, createNavigationContainerRef } from "@react-navigation/native"
import { StyleSheet, StatusBar, Platform, View, ActivityIndicator, Text, TouchableOpacity } from "react-native"
import { createNativeStackNavigator } from "@react-navigation/native-stack"
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs"
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context"
import GlossyBackground from "./components/GlossyBackground"
import { ScrimProvider, StatusBarScrim } from "./components/StatusBarScrim"
import ListingErrorBoundary from "./components/ListingErrorBoundary"
import GlobalLoader from "./components/loader/GlobalLoader"
import { LoadingProvider, useLoading } from "./components/context/LoadingContext"



// Import screens
import Splash from "./screens/Splash"
import Authentication from "./screens/Authentication"
import Home from "./screens/Home"
import Xplore from "./screens/Xplore"
import SowetoTownships from "./screens/SowetoTownships"
import EnrollmentScreen from "./screens/EnrollmentScreen"
import { EnrollmentProvider, useEnrollment } from "./utils/enrollment"
import Profile from "./screens/Profile"
import Community from "./screens/Community"
import News from "./screens/News"
import Events from "./screens/Events"

// Import components
import BottomNav, { ScrollProvider, ScrollTrackingView } from "./components/BottomNav"
import Header from "./components/Header"
import OfflineIndicator from "./components/OfflineIndicator"
import PopupHost from "./components/PopupHost"
import RefreshNoticeHost from "./components/RefreshNoticeHost"
import { getFocusedRouteName, setFocusedRoute, usePopupBlocker } from "./utils/popupGuards"
import EnvironmentBanner from "./components/EnvironmentBanner"
import Eskom from "./components/eskom/Eskom"
import { FEATURES } from "./utils/features"
// Person-Of-Interest is excluded from the launch: the module is not even loaded while the flag is off
const SowetoAI = FEATURES.aiAssistant ? require("./screens/SowetoAI").default : null
const PoIst = FEATURES.personOfInterest ? require("./components/personofinterest/PoIst").default : null

// Import Xplore sub-screens
import Accommodation from "./components/xplorescreens/Accommodation"
import Restaurants from "./components/xplorescreens/Restaurants"
import Emergency from "./components/xplorescreens/Emergency"
import Recreation from "./components/xplorescreens/Recreation"
import Attraction from "./components/xplorescreens/Attraction"
import Transport from "./components/xplorescreens/Transport"
import Business from "./components/xplorescreens/Business"
import Healthcare from "./components/xplorescreens/Healthcare"
import PublicService from "./components/xplorescreens/PublicService"

// Import auth and network utilities
import { initializeAuth } from "./utils/persistAuth"
import { setupNetworkListener } from "./utils/networkManager"

const navigationRef = createNavigationContainerRef()
// The route that is actually on screen (through nested stacks and tabs) decides which popup campaigns may show.
const reportFocus = (state) => setFocusedRoute(getFocusedRouteName(state))

// Popups exist only for a signed-in, enrolled person: never over sign-in, enrolment, splash or the profile-retry screen.
const PopupLayer = () => {
  const { status, user } = useEnrollment()
  return status === "done" ? <PopupHost uid={user?.uid || null} /> : null
}

const Stack           = createNativeStackNavigator()
const Tab             = createBottomTabNavigator()
const XploreStack     = createNativeStackNavigator()
const CommunityStack  = createNativeStackNavigator()

// ─────────────────────────────────────────────────────────────────────────────
// SafeScreen — wraps every screen and injects the correct top inset so content
// is never hidden under the status bar or notch on any device.
//
// TOP_EXTRA adds breathing room between the safe-area edge and the first
// piece of content. Increase it if you want more space, decrease for less.
// ─────────────────────────────────────────────────────────────────────────────
const TOP_EXTRA = 6   /* ← adjust this value (px) to change the top breathing room */

//
// `scrim` (only for screens whose hero draws under the status bar): adds a strip as tall as the top inset that is transparent at the top of the
// screen and fades to the screen background colour as the content scrolls (components/StatusBarScrim.js). Screens without it are unchanged.
const SafeScreen = ({ children, style, scrim = false }) => {
  const insets = useSafeAreaInsets()
  const body = (
    <>
      <GlossyBackground />
      {children}
      {scrim ? <StatusBarScrim /> : null}
    </>
  )
  return (
    <ScrollTrackingView
      style={[
        styles.screenContainer,
        // Always respect the device's top inset (notch / status bar) plus
        // our extra breathing-room constant defined above.
        { paddingTop: insets.top + TOP_EXTRA },
        style,
      ]}
    >
      {scrim ? <ScrimProvider>{body}</ScrimProvider> : body}
    </ScrollTrackingView>
  )
}

// ── Xplore Stack ──────────────────────────────────────────────────────────────
const XploreStackNavigator = () => (
  <XploreStack.Navigator screenOptions={{ headerShown: false }}>
    <XploreStack.Screen name="XploreMain"    component={XploreWithHeader}       />
    <XploreStack.Screen name="Accommodation" component={AccommodationWithoutHeader} />
    <XploreStack.Screen name="Restaurants"   component={RestaurantsWithoutHeader} />
    <XploreStack.Screen name="Emergency"     component={EmergencyWithHeader}     />
    <XploreStack.Screen name="Recreation"    component={RecreationWithoutHeader}    />
    <XploreStack.Screen name="Attraction"    component={AttractionWithoutHeader}    />
    <XploreStack.Screen name="Transport"     component={TransportWithHeader}     />
    <XploreStack.Screen name="Business"      component={BusinessWithoutHeader}      />
    <XploreStack.Screen name="Healthcare"    component={HealthcareWithoutHeader}    />
    <XploreStack.Screen name="PublicService" component={PublicServiceWithoutHeader} />
    <XploreStack.Screen name="SowetoTownships" component={SowetoTownshipsWithHeader} />
  </XploreStack.Navigator>
)

// ── Community Stack ─────────────────────────────────────────────────────────────
const CommunityStackNavigator = () => (
  <CommunityStack.Navigator screenOptions={{ headerShown: false }}>
    <CommunityStack.Screen name="CommunityMain" component={CommunityWithoutHeader} />
    <CommunityStack.Screen name="Events"        component={EventsWithHeader}       />
    <CommunityStack.Screen name="News"          component={NewsWithHeader}         />
    <CommunityStack.Screen name="Eskom"         component={EskomWithHeader}        />
    {FEATURES.personOfInterest && <CommunityStack.Screen name="PoIst" component={PoIstWithHeader} />}
  </CommunityStack.Navigator>
)

// ── Screen wrappers ───────────────────────────────────────────────────────────
// Home has its own hero that draws edge-to-edge under the status bar — no Header
// component and no SafeScreen top padding; Home applies the top inset itself.
const HomeWithoutHeader = () => (
  <SafeScreen style={{ paddingTop: 0 }} scrim>
    <Home />
  </SafeScreen>
)

const XploreWithHeader = () => (
  <SafeScreen>
    <Header title="Xplore" />
    <Xplore />
  </SafeScreen>
)

// All Soweto townships — opened from Home → Soweto Townships → See All.
// It draws its own hero (the dynamic banner, back button) edge-to-edge under the status bar, so no Header and no top padding.
const SowetoTownshipsWithHeader = () => (
  <SafeScreen style={{ paddingTop: 0 }} scrim>
    <ListingErrorBoundary screen="SowetoTownships"><SowetoTownships /></ListingErrorBoundary>
  </SafeScreen>
)

// Profile draws its own gradient hero edge-to-edge, so no Header / top padding.
const ProfileWithoutHeader = () => (
  <SafeScreen style={{ paddingTop: 0 }} scrim>
    <Profile />
  </SafeScreen>
)

const CommunityWithoutHeader = () => (
  <SafeScreen>
    <Community />
  </SafeScreen>
)

const EventsWithHeader = () => (
  <SafeScreen>
    <Header title="Events" />
    <Events />
  </SafeScreen>
)

const NewsWithHeader = () => (
  <SafeScreen>
    <Header title="News" />
    <News />
  </SafeScreen>
)

const EskomWithHeader = () => (
  <SafeScreen>
    <Header title="Eskom" />
    <Eskom />
  </SafeScreen>
)

const PoIstWithHeader = () => (
  <SafeScreen>
    <Header title="Person of Interest" />
    <PoIst />
  </SafeScreen>
)

const AccommodationWithoutHeader = () => (
  <SafeScreen style={{ paddingTop: 0 }} scrim>
    <ListingErrorBoundary screen="Accommodation"><Accommodation /></ListingErrorBoundary>
  </SafeScreen>
)

// Restaurants, Accommodation, Recreation, Attraction, Business, Healthcare and
// PublicService draw their own hero (back / bell buttons) edge-to-edge under the
// status bar, so they get no Header component and no SafeScreen top padding.
const RestaurantsWithoutHeader = () => (
  <SafeScreen style={{ paddingTop: 0 }} scrim>
    <ListingErrorBoundary screen="Restaurants"><Restaurants /></ListingErrorBoundary>
  </SafeScreen>
)

const EmergencyWithHeader = () => (
  <SafeScreen>
    <Header title="Emergency" />
    <ListingErrorBoundary screen="Emergency"><Emergency /></ListingErrorBoundary>
  </SafeScreen>
)

const RecreationWithoutHeader = () => (
  <SafeScreen style={{ paddingTop: 0 }} scrim>
    <ListingErrorBoundary screen="Recreation"><Recreation /></ListingErrorBoundary>
  </SafeScreen>
)

const AttractionWithoutHeader = () => (
  <SafeScreen style={{ paddingTop: 0 }} scrim>
    <ListingErrorBoundary screen="Attraction"><Attraction /></ListingErrorBoundary>
  </SafeScreen>
)

const TransportWithHeader = () => (
  <SafeScreen>
    <Header title="Transport" />
    <ListingErrorBoundary screen="Transport"><Transport /></ListingErrorBoundary>
  </SafeScreen>
)

const BusinessWithoutHeader = () => (
  <SafeScreen style={{ paddingTop: 0 }} scrim>
    <ListingErrorBoundary screen="Business"><Business /></ListingErrorBoundary>
  </SafeScreen>
)

const HealthcareWithoutHeader = () => (
  <SafeScreen style={{ paddingTop: 0 }} scrim>
    <ListingErrorBoundary screen="Healthcare"><Healthcare /></ListingErrorBoundary>
  </SafeScreen>
)

const PublicServiceWithoutHeader = () => (
  <SafeScreen style={{ paddingTop: 0 }} scrim>
    <ListingErrorBoundary screen="PublicService"><PublicService /></ListingErrorBoundary>
  </SafeScreen>
)

// ── Main Tab Navigator ────────────────────────────────────────────────────────
// After sign-in every user passes through this gate. Until they have finished
// enrollment (username, greeting, kasi) they see the Enrollment screen; after
// that they get the app. All sign-in paths still navigate to "MainApp".
const MainGate = () => {
  const { status, retryProfile } = useEnrollment()
  if (status === "done")   return <MainTabNavigator />
  if (status === "needed") return <EnrollmentScreen />
  if (status === "profile-failed") {
    // The Firebase account exists but its profile could not be created yet. Retrying is safe (idempotent) and never
    // requires registering again.
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#F5F7FA", paddingHorizontal: 32 }}>
        <Text style={{ fontSize: 18, fontWeight: "800", color: "#14213D", textAlign: "center" }}>We couldn't finish setting up your account</Text>
        <Text style={{ fontSize: 14, color: "#5E7088", textAlign: "center", marginTop: 8 }}>Check your connection and try again. You don't need to sign up again.</Text>
        <TouchableOpacity onPress={retryProfile} activeOpacity={0.85} style={{ marginTop: 20, backgroundColor: "#E8600A", paddingHorizontal: 28, paddingVertical: 13, borderRadius: 14 }}>
          <Text style={{ color: "#fff", fontWeight: "800", fontSize: 15 }}>Try again</Text>
        </TouchableOpacity>
      </View>
    )
  }
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#F5F7FA" }}>
      <ActivityIndicator size="large" color="#E8600A" />
    </View>
  )
}

const MainTabNavigator = () => (
  <Tab.Navigator tabBar={(props) => <BottomNav {...props} />} screenOptions={{ headerShown: false }}>
    <Tab.Screen name="Home"      component={HomeWithoutHeader}       />
    <Tab.Screen name="Xplore"    component={XploreStackNavigator}    />
    <Tab.Screen name="Profile"   component={ProfileWithoutHeader}    />
    <Tab.Screen name="Community" component={CommunityStackNavigator} />
  </Tab.Navigator>
)

// ── App content ───────────────────────────────────────────────────────────────
const AppContent = () => {
  const [isLoading, setIsLoading]     = useState(true)
  const [user, setUser]               = useState(null)
  const [isConnected, setIsConnected] = useState(true)
  const { isLoading: globalLoading, loadingMessage } = useLoading()
  usePopupBlocker(globalLoading)   // popups wait while the global loader is showing

  useEffect(() => {
    const unsubscribeAuth    = initializeAuth(setUser, setIsLoading)
    const unsubscribeNetwork = setupNetworkListener(setIsConnected)
    return () => {
      unsubscribeAuth?.()
      unsubscribeNetwork?.()
    }
  }, [])

  if (isLoading) return null

  return (
    <SafeAreaProvider style={styles.safeAreaProvider}>
      <StatusBar
        barStyle="dark-content"
        backgroundColor="transparent"
        translucent
      />
      <ScrollProvider>
        <EnrollmentProvider user={user}>
        <NavigationContainer ref={navigationRef} onReady={() => reportFocus(navigationRef.getRootState())} onStateChange={reportFocus}>
          <Stack.Navigator screenOptions={{ headerShown: false }}>
            <Stack.Screen name="Splash"          component={Splash}           />
            {!user && <Stack.Screen name="Authentication" component={Authentication} />}
            {user  && <Stack.Screen name="MainApp"        component={MainGate} />}
            {user  && FEATURES.aiAssistant && <Stack.Screen name="SowetoAI" component={SowetoAI} />}
          </Stack.Navigator>
        </NavigationContainer>
        <PopupLayer />
        </EnrollmentProvider>
        {!isConnected && <OfflineIndicator />}
        <GlobalLoader visible={globalLoading} message={loadingMessage} />
        <RefreshNoticeHost />
        <EnvironmentBanner />
      </ScrollProvider>
    </SafeAreaProvider>
  )
}

export default function App() {
  return (
    <LoadingProvider>
      <AppContent />
    </LoadingProvider>
  )
}

const styles = StyleSheet.create({
  safeAreaProvider: {
    flex: 1,
    backgroundColor: "#F5F7FA",
  },
  screenContainer: {
    flex: 1,
    backgroundColor: "#F5F7FA",
  },
})