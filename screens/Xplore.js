import { useState, useEffect } from "react"
import { Text, View, TouchableOpacity, StatusBar, RefreshControl } from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { useNavigation } from "@react-navigation/native"
import FontAwesome from "react-native-vector-icons/FontAwesome"
import MaterialIcons from "react-native-vector-icons/MaterialIcons"
import Ionicons from "react-native-vector-icons/Ionicons"
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons"
import { getDocs } from "firebase/firestore"
import { publicCollectionRef } from "../utils/publicContent"
import { DEFAULT_XPLORE_MENU } from "../utils/defaultXploreMenu"
import { useScrollTracking, AnimatedFlatList } from "../components/BottomNav"
import { usePullRefresh } from "../hooks/usePullRefresh"
import { refreshContent } from "../utils/appRefresh"

// Same rotating tile-color scheme used on the Community hub, so a card in
// Xplore and a card in Community read as the same design system.
const TILE_THEMES = [
  { bgClass: "bg-teal-light",    hex: "#1B4D5C" },
  { bgClass: "bg-brand-light",   hex: "#E8600A" },
  { bgClass: "bg-success-light", hex: "#22C55E" },
  { bgClass: "bg-warning-light", hex: "#F59E0B" },
  { bgClass: "bg-danger-light",  hex: "#EF4444" },
]

export default function Xplore() {
  const navigation = useNavigation()
  const [viewMode, setViewMode] = useState("grid")
  const [exploreItems, setExploreItems] = useState([])
  const [dataLoading, setDataLoading] = useState(true)
  const [error, setError] = useState(null)

  const scrollProps = useScrollTracking()

  // background = pull-to-refresh: no full-screen loader and a failure leaves the current menu untouched
  const fetchXploreMenuData = async (background = false) => {
    const quiet = background === true
    try {
      if (!quiet) { setDataLoading(true); setError(null) }

      const snapshot = await getDocs(publicCollectionRef("xplore-menu"))

      if (snapshot.empty) {
        // Empty database: fall back to the built-in category shortcuts (navigation only, no content)
        setExploreItems(DEFAULT_XPLORE_MENU)
        return true
      }

      const menuItems = []
      snapshot.forEach((doc) => {
        const data = { id: doc.id, ...doc.data() }
        if (data.isActive !== false) menuItems.push(data)
      })

      menuItems.sort((a, b) => (a.order || 0) - (b.order || 0))
      setExploreItems(menuItems)
      return true
    } catch (err) {
      console.error("Error fetching xplore menu data:", err)
      if (quiet) return false
      setError("Failed to load menu items")
      setExploreItems([])
      return false
    } finally {
      if (!quiet) setDataLoading(false)
    }
  }
  const pull = usePullRefresh(() => refreshContent(() => fetchXploreMenuData(true)))

  useEffect(() => { fetchXploreMenuData() }, [])

  const handleItemPress = (item) => navigation.navigate(item.screen)

  const renderIcon = (item, color, size = 20) => {
    switch (item.iconType) {
      case "FontAwesome":             return <FontAwesome name={item.icon} size={size} color={color} />
      case "MaterialIcons":           return <MaterialIcons name={item.icon} size={size} color={color} />
      case "Ionicons":                return <Ionicons name={item.icon} size={size} color={color} />
      case "MaterialCommunityIcons":  return <MaterialCommunityIcons name={item.icon} size={size} color={color} />
      default:                        return <FontAwesome name="question-circle" size={size} color={color} />
    }
  }

  // ── Grid tile — matches Community hub's tile card exactly ──
  const GridItem = ({ item, index }) => {
    const theme = TILE_THEMES[index % TILE_THEMES.length]
    return (
      <TouchableOpacity
        className="w-[48%] bg-surface rounded-2xl p-3.5 border border-line mb-3"
        onPress={() => handleItemPress(item)}
        activeOpacity={0.85}
      >
        <View className={`w-11 h-11 rounded-xl justify-center items-center mb-2.5 ${theme.bgClass}`}>
          {renderIcon(item, theme.hex, 20)}
        </View>
        <Text className="text-[13px] font-bold text-ink -tracking-tight mb-0.5" numberOfLines={1}>{item.title}</Text>
        {item.description ? (
          <Text className="text-[11px] text-muted leading-4" numberOfLines={2}>{item.description}</Text>
        ) : null}
      </TouchableOpacity>
    )
  }

  // ── List row — same card language, horizontal layout ──
  const ListItem = ({ item, index }) => {
    const theme = TILE_THEMES[index % TILE_THEMES.length]
    return (
      <TouchableOpacity
        className="flex-row items-center bg-surface rounded-2xl border border-line p-3.5 mb-3 gap-3"
        onPress={() => handleItemPress(item)}
        activeOpacity={0.85}
      >
        <View className={`w-11 h-11 rounded-xl justify-center items-center ${theme.bgClass}`}>
          {renderIcon(item, theme.hex, 20)}
        </View>
        <Text className="flex-1 text-[14px] font-bold text-ink -tracking-tight" numberOfLines={1}>{item.title}</Text>
        <View className="w-8 h-8 rounded-lg bg-bg justify-center items-center">
          <MaterialIcons name="chevron-right" size={18} color="#1B4D5C" />
        </View>
      </TouchableOpacity>
    )
  }

  // ── Loading state ──
  if (dataLoading) {
    return (
      <SafeAreaView className="flex-1 bg-bg justify-center items-center px-10">
        <StatusBar barStyle="dark-content" />
        <View className="w-20 h-20 rounded-3xl bg-teal-light justify-center items-center mb-4">
          <MaterialIcons name="explore" size={36} color="#1B4D5C" />
        </View>
        <Text className="text-base font-bold text-ink text-center">Loading menu…</Text>
      </SafeAreaView>
    )
  }

  // ── Error state ──
  if (error) {
    return (
      <SafeAreaView className="flex-1 bg-bg justify-center items-center px-10">
        <StatusBar barStyle="dark-content" />
        <View className="w-20 h-20 rounded-3xl bg-danger-light justify-center items-center mb-4">
          <MaterialIcons name="error-outline" size={36} color="#EF4444" />
        </View>
        <Text className="text-lg font-extrabold text-ink mb-1.5">Oops!</Text>
        <Text className="text-sm text-muted text-center mb-5">{error}</Text>
        <TouchableOpacity className="bg-brand px-6 py-3 rounded-2xl" onPress={() => fetchXploreMenuData()} activeOpacity={0.85}>
          <Text className="text-surface text-[14px] font-bold">Try Again</Text>
        </TouchableOpacity>
      </SafeAreaView>
    )
  }

  // ── Empty state ──
  if (exploreItems.length === 0) {
    return (
      <SafeAreaView className="flex-1 bg-bg justify-center items-center px-10">
        <StatusBar barStyle="dark-content" />
        <View className="w-20 h-20 rounded-3xl bg-teal-light justify-center items-center mb-4">
          <MaterialIcons name="explore-off" size={36} color="#1B4D5C" />
        </View>
        <Text className="text-lg font-extrabold text-ink mb-1.5">Nothing here yet</Text>
        <Text className="text-sm text-muted text-center mb-5">Check back later or contact support</Text>
        <TouchableOpacity className="bg-brand px-6 py-3 rounded-2xl" onPress={() => fetchXploreMenuData()} activeOpacity={0.85}>
          <Text className="text-surface text-[14px] font-bold">Refresh</Text>
        </TouchableOpacity>
      </SafeAreaView>
    )
  }

  // The Xplore screen is mounted inside App.js SafeScreen, which already applies the top inset (plus a small constant) above the Header.
  // This SafeAreaView must therefore not add the top inset a second time: that duplicate was the extra gap under the header.
  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["bottom", "left", "right"]}>
      <StatusBar barStyle="dark-content" />

      {/* Header — mirrors Community's header exactly */}
      <View className="flex-row justify-between items-center px-[22px] pt-3.5 pb-3">
        <View>
          <Text className="text-[26px] font-extrabold text-ink -tracking-tight">Explore</Text>
          <Text className="text-[13px] text-muted font-medium mt-0.5">Discover Soweto</Text>
        </View>
        <View className="flex-row bg-surface rounded-2xl p-1 border border-line">
          <TouchableOpacity
            className={`w-9 h-9 rounded-xl justify-center items-center ${viewMode === "grid" ? "bg-teal-light" : ""}`}
            onPress={() => setViewMode("grid")}
          >
            <MaterialIcons name="grid-view" size={17} color={viewMode === "grid" ? "#1B4D5C" : "#AAAAAA"} />
          </TouchableOpacity>
          <TouchableOpacity
            className={`w-9 h-9 rounded-xl justify-center items-center ${viewMode === "list" ? "bg-teal-light" : ""}`}
            onPress={() => setViewMode("list")}
          >
            <MaterialIcons name="view-list" size={17} color={viewMode === "list" ? "#1B4D5C" : "#AAAAAA"} />
          </TouchableOpacity>
        </View>
      </View>

      {/* Content */}
      {viewMode === "grid" ? (
        <AnimatedFlatList
          key="xplore-grid"
          data={exploreItems}
          keyExtractor={(item) => item.id}
          renderItem={({ item, index }) => <GridItem item={item} index={index} />}
          numColumns={2}
          columnWrapperStyle={{ justifyContent: "space-between" }}
          contentContainerStyle={{ paddingHorizontal: 22, paddingBottom: 120 }}
          showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl {...pull} />}
          {...scrollProps}
        />
      ) : (
        <AnimatedFlatList
          key="xplore-list"
          data={exploreItems}
          keyExtractor={(item) => item.id}
          renderItem={({ item, index }) => <ListItem item={item} index={index} />}
          contentContainerStyle={{ paddingHorizontal: 22, paddingBottom: 120 }}
          showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl {...pull} />}
          {...scrollProps}
        />
      )}
    </SafeAreaView>
  )
}