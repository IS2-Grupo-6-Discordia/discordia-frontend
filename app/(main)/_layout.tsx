import { Tabs, useRouter, Redirect } from "expo-router"
import { useRef } from "react"
import { View, Text, TouchableOpacity, Platform } from "react-native"
import { useAuth } from "@/context/AuthContext"
import UserMenu from "@/components/UserMenu"
import SessionSplash from "@/components/SessionSplash"
import { useWakeState } from "@/lib/api/wake"
import { VoiceProvider } from "@/context/VoiceContext"
import IncomingCallModal from "@/components/IncomingCallModal"
import ActiveCallBar from "@/components/ActiveCallBar"


export default function MainLayout() {
  const { isLoggedIn, isLoading } = useAuth()
  const wake = useWakeState()
  const router = useRouter()
  // Whether the app (and so VoiceProvider) has already been shown; see the wake check below.
  const appShown = useRef(false)

  // Al recargar una ruta protegida (p. ej. /(main)/chat) este layout corre antes
  // que index.tsx, así que también hay que esperar la rehidratación acá: si no,
  // isLoggedIn es false por un frame y rebota al login aunque haya token.
  if (isLoading) {
    return <SessionSplash />
  }

  // Only the first wake-up holds the app behind the splash. The root layout wakes the
  // backends again every time the tab comes back after a while; swapping the app for the
  // splash then would unmount VoiceProvider, which hangs up the call (and drops the chat
  // state). Once the app has been shown, a later wake-up runs in the background.
  if (wake === "waking" && !appShown.current) {
    return <SessionSplash message="Estamos despertando el servidor. La primera vez puede tardar hasta un minuto." />
  }

  // Session guard: as soon as the session is cleared (logout button, 401 auto-logout,
  // etc.) we bounce out of the protected group back to login.
  if (!isLoggedIn) {
    return <Redirect href="/(auth)/login" />
  }

  appShown.current = true

  return (
    <VoiceProvider>
      <IncomingCallModal />
      <View style={{ flex: 1 }}>
      <Tabs
        screenOptions={{
          headerStyle: {
            backgroundColor: "rgba(255,255,255,0.055)",
            borderBottomColor: "rgba(255,255,255,0.13)",
            borderBottomWidth: 1,
          } as any,
          headerTintColor: "#E6F3F3",
          headerTitle: () => (
            <TouchableOpacity
              onPress={() => router.push("/(main)/chat")}
              accessibilityLabel="Ir al inicio"
              style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
            >
              <View
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 9,
                  backgroundColor: "#37D6C0",
                  alignItems: "center",
                  justifyContent: "center",
                  ...(Platform.OS === "web"
                    ? ({ boxShadow: "0 4px 16px -2px rgba(55,214,192,0.65)" } as object)
                    : {}),
                }}
              >
                <Text style={{ color: "#04211D", fontWeight: "900", fontSize: 14 }}>D</Text>
              </View>
              <Text style={{ color: "#E6F3F3", fontWeight: "800", fontSize: 15 }}>Discordia</Text>
            </TouchableOpacity>
          ),
          headerRight: () => (
            <View style={{ marginRight: 12 }}>
              <UserMenu />
            </View>
          ),
          tabBarStyle: { display: "none" },
          sceneStyle: { backgroundColor: "#0A1620" },
        }}
      >
        <Tabs.Screen
          name="chat"
          options={{
            title: "Chat",
          }}
        />
        <Tabs.Screen
          name="voice"
          options={{
            title: "Voz",
          }}
        />
        <Tabs.Screen
          name="account"
          options={{ href: null, title: "Mi cuenta" }}
        />
        <Tabs.Screen
          name="profile"
          options={{ href: null, title: "Perfil" }}
        />
        <Tabs.Screen
          name="users/[id]"
          options={{ href: null, title: "Perfil" }}
        />
      </Tabs>
      <ActiveCallBar />
      </View>
    </VoiceProvider>
  )
}
