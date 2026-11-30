import { useEffect, useRef, useState } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { Ionicons } from "@expo/vector-icons"

type IoniconName = React.ComponentProps<typeof Ionicons>["name"]

const TOOLTIP_MS = 2000

export default function RoleShield({
  name,
  color,
  size = 13,
  icon = "shield",
}: {
  name: string
  color: string
  size?: number
  icon?: IoniconName
}) {
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    [],
  )

  const reveal = (e: any) => {
    e?.stopPropagation?.()
    if (timer.current) clearTimeout(timer.current)
    setPinned(true)
    timer.current = setTimeout(() => setPinned(false), TOOLTIP_MS)
  }

  const visible = hovered || pinned

  return (
    <Pressable
      onPress={reveal}
      {...(Platform.OS === "web"
        ? { onHoverIn: () => setHovered(true), onHoverOut: () => setHovered(false) }
        : {})}
      hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
      accessibilityRole="button"
      accessibilityLabel={`Rol: ${name}`}
      style={{ position: "relative", alignSelf: "center", zIndex: visible ? 30 : 0 }}
    >
      <Ionicons name={icon} size={size} color={color} />
      {visible ? (
        <View
          pointerEvents="none"
          style={{ position: "absolute", bottom: size + 6, left: -8, width: 220, alignItems: "flex-start" }}
        >
          <View
            style={{
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: 6,
              backgroundColor: "#0F1C25",
              borderWidth: 1,
              borderColor: "rgba(255,255,255,0.12)",
              ...(Platform.OS === "web"
                ? ({ boxShadow: "0 8px 20px -6px rgba(0,0,0,0.7)" } as object)
                : {
                    shadowColor: "#000",
                    shadowOpacity: 0.45,
                    shadowRadius: 10,
                    shadowOffset: { width: 0, height: 4 },
                    elevation: 8,
                  }),
            }}
          >
            <Text numberOfLines={1} style={{ color, fontSize: 11.5, fontWeight: "700" }}>
              {name}
            </Text>
          </View>
        </View>
      ) : null}
    </Pressable>
  )
}
