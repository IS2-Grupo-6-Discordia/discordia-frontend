import { useState, useEffect, useRef, useCallback, useMemo } from "react"
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  FlatList,
  Platform,
  Pressable,
  Keyboard,
  ActivityIndicator,
  Image,
  Modal,
  useWindowDimensions,
  BackHandler,
} from "react-native"
import type { ViewStyle, TextStyle } from "react-native"
import * as ImagePicker from "expo-image-picker"
import * as Clipboard from "expo-clipboard"
import { useLocalSearchParams, useRouter } from "expo-router"
import {
  getServers,
  getCategories,
  getServerMembers,
  getMessages,
  sendMessage,
  editMessage,
  deleteMessage,
  createServer,
  createInvite,
  listInvites,
  revokeInvite,
  joinServer,
  leaveServer,
  deleteServer,
  deleteChannel,
  updateChannel,
  reorderChannels,
  createChannel,
  createCategory,
  updateCategory,
  deleteCategory,
  startOwnershipTransfer,
  getPendingTransfer,
  acceptOwnershipTransfer,
  rejectOwnershipTransfer,
  updateServer,
  getServerRoles,
  getDefaultRoleId,
  setDefaultRole,
  deleteRole,
  createRole,
  updateRolePermissions,
  reorderRoles,
  getMemberPermissions,
  getMemberRoles,
  assignRoleToMember,
  removeRoleFromMember,
  getChannelOverwrites,
  setChannelOverwrite,
  deleteChannelOverwrite,
  getRoleMembers,
  ADMIN_PERMISSION,
  MANAGE_ROLES_PERMISSION,
  MANAGE_CHANNELS_PERMISSION,
  CREATE_INVITE_PERMISSION,
  getMyServerPermissions,
  banMember,
  kickMember,
  muteMember,
  unmuteMember,
  listMutes,
  MODERATE_MEMBERS_PERMISSION,
  MUTE_DURATIONS,
  listBans,
  unbanMember,
  getUnreadSummary,
  markChannelRead,
  markAllRead,
  withoutChannel,
  withoutServer,
  getNotificationHistory,
  timeAgo,
  getNotificationPrefs,
  setNotificationLevel,
  withLevel,
  channelLevel,
  serverLevel,
  levelLabel,
  NOTIFICATION_LEVELS,
  EMPTY_PREFS,
  extractMentionIds,
  extractRoleMentionIds,
  hasEveryoneMention,
  findMentionQuery,
  filterMentionSuggestions,
  applyMentionSuggestion,
  EMPTY_UNREAD,
} from "@/lib/api"
import { newRequestId } from "@/lib/api/trace"
import type { MentionSuggestion, MentionRole } from "@/lib/api/mentions"
import type {
  AppNotification,
  Server,
  Category,
  RoleGroup,
  ServerRole,
  Member,
  ServerMember,
  Message,
  Invite,
  OwnershipTransfer,
  ChannelOverwrite,
  ServerBan,
  MyServerPermissions,
  UnreadSummary,
  NotificationPrefs,
  NotificationLevel,
} from "@/lib/api/types"
import { formatMuteEnd, hasServerPermission, isMutedAt } from "@/lib/api/types"
import { ApiError, friendlyError } from "@/lib/api/client"
import { initials } from "@/lib/api/auth"
import { useAuth } from "@/context/AuthContext"
import { useVoice } from "@/context/VoiceContext"
import type { VoiceParticipant } from "@/context/VoiceContext"
import { useVoicePresence } from "@/lib/useVoicePresence"
import { useChannelMessages } from "@/lib/useChannelMessages"
import { getMyChannelPermissions } from "@/lib/api/servers"
import { Ionicons } from "@expo/vector-icons"
import Avatar from "@/components/Avatar"
import StatusDot, { STATUS_LABELS } from "@/components/StatusDot"
import ModalShell from "@/components/ModalShell"
import PressableScale from "@/components/PressableScale"
import DeleteServerModal from "@/components/DeleteServerModal"
import ReportModal from "@/components/ReportModal"
import { getPendingReportCount, type ReportTarget } from "@/lib/api/reports"
import ServerMetricsModal from "@/components/ServerMetricsModal"
import ServerReportsModal from "@/components/ServerReportsModal"
import ServerSettingsModal from "@/components/ServerSettingsModal"
import RolesModal from "@/components/RolesModal"
import RolePermissionsModal from "@/components/RolePermissionsModal"
import MemberRolesModal from "@/components/MemberRolesModal"
import RoleMembersModal from "@/components/RoleMembersModal"
import ChannelPermissionsModal from "@/components/ChannelPermissionsModal"
import MemberActionsMenu from "@/components/MemberActionsMenu"
import type { MemberAction } from "@/components/MemberActionsMenu"

const SERVER_NAME_MAX = 100

// Icon rules mirrored from the backend (microservicio-servidores): it accepts
// only these content types and rejects files over 5 MB with a 422. Validating
// client-side gives instant feedback and avoids a doomed upload round-trip.
const ICON_MAX_BYTES = 5 * 1024 * 1024
const ICON_ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"]
const ICON_FORMAT_ERROR = "Formato de ícono no soportado. Usá JPEG, PNG o WebP."
const ICON_SIZE_ERROR = "El ícono no puede superar los 5 MB."
const NAME_TOO_LONG_ERROR = `El nombre del servidor no puede superar los ${SERVER_NAME_MAX} caracteres.`

// HU-5: the backend rejects an owner's leave attempt with 409. We block it in
// the UI too and explain the only two ways out (same wording the backend uses).
const OWNER_LEAVE_NOTICE =
  "Sos el dueño de este servidor. Para abandonarlo, primero transferí la propiedad a otro miembro o eliminá el servidor."

// Rail servers with non-UUID ids ("1".."4") are mock/example servers. Real
// backend actions (invite, leave...) only make sense against a real server id.
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isRealServerId(id: string): boolean {
  return UUID_RE.test(id)
}

// HU-7: maps a channel-overwrite API failure to a user-safe Spanish message.
// 403: lacking permission (or changing a permission you don't hold). 404: the
// channel or role no longer exists. 422: the permission isn't valid for a
// channel. Anything else falls back to the shared friendlyError mapping.
function channelOverwriteError(err: unknown): string {
  if (err instanceof ApiError && err.status === 403) {
    return "No tenés permisos para cambiar los permisos de este canal o alguno de esos permisos."
  }
  if (err instanceof ApiError && err.status === 404) {
    return "El canal o el rol ya no existe."
  }
  if (err instanceof ApiError && err.status === 422) {
    return "Alguno de los permisos no es válido para un canal."
  }
  return friendlyError(err)
}

// HU-8: maps a "ver miembros por rol" API failure to a user-safe Spanish
// message. 403: not a member or lacking MANAGE_ROLES. 404: the role (or server)
// no longer exists. Anything else falls back to the shared friendlyError mapping.
function viewRoleMembersError(err: unknown): string {
  if (err instanceof ApiError && err.status === 403) {
    return "No tenés permisos para ver los miembros de este rol."
  }
  if (err instanceof ApiError && err.status === 404) {
    return "El rol ya no existe."
  }
  return friendlyError(err)
}

// HU-2 (CA1): invite configuration options. Values are what the backend expects:
// expiration in seconds (null = never), max uses as a count (null = unlimited).
const INVITE_EXPIRY_OPTIONS: { label: string; value: number | null }[] = [
  { label: "Nunca", value: null },
  { label: "1 hora", value: 3600 },
  { label: "1 día", value: 86400 },
  { label: "7 días", value: 604800 },
]
const INVITE_MAX_USES_OPTIONS: { label: string; value: number | null }[] = [
  { label: "Ilimitado", value: null },
  { label: "1", value: 1 },
  { label: "5", value: 5 },
  { label: "10", value: 10 },
]

// Human-readable, relative expiration computed from the invite's `expiresAt`.
function formatInviteExpiry(expiresAt: string | null | undefined): string {
  if (!expiresAt) return "Sin expiración"
  const ms = new Date(expiresAt).getTime() - Date.now()
  if (ms <= 0) return "Expirada"
  const minutes = Math.round(ms / 60000)
  if (minutes < 60) return `Expira en ${minutes} min`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `Expira en ${hours} h`
  const days = Math.round(hours / 24)
  return `Expira en ${days} día${days === 1 ? "" : "s"}`
}

// "3/5 usos" when capped, "3 usos" when unlimited.
function formatInviteUses(inv: Invite): string {
  return inv.maxUses == null ? `${inv.uses} usos` : `${inv.uses}/${inv.maxUses} usos`
}

const OWNER_GROUP_NAME = "Dueño"
const OWNER_COLOR = "#F0C24B"
const PLAIN_MEMBERS_GROUP_NAME = "Miembros"
const PLAIN_MEMBERS_COLOR = "#8DA8AC"
// Colors for the server's own roles, by hierarchy (the highest role gets the first one).
const ROLE_GROUP_COLORS = ["#FF7F72", "#B79CFF", "#6BB7FF", "#4FD69C", "#37D6C0"]

// Groups real server members into the sections of the member panel, like Discord: the owner
// first, then one section per server role in hierarchy order (each member under their highest
// role) and last everyone with no role besides the default one. `memberRoles` (user id -> roles)
// arrives after the roster, so until then there is only the owner and the plain members.
function membersToRoleGroups(
  members: ServerMember[],
  memberRoles?: Map<string, ServerRole[]>,
  defaultRoleId?: string | null,
): RoleGroup[] {
  const rolesOf = (userId: string) =>
    (memberRoles?.get(userId) ?? [])
      .filter((r) => r.id !== defaultRoleId)
      .sort((a, b) => a.position - b.position)
  const ranked = new Map<string, ServerRole>()
  for (const m of members) for (const r of rolesOf(m.userId)) ranked.set(r.id, r)
  const roleOrder = [...ranked.values()].sort((a, b) => a.position - b.position)
  const colorOf = new Map(roleOrder.map((r, i) => [r.id, ROLE_GROUP_COLORS[i % ROLE_GROUP_COLORS.length]]))

  const toMember = (m: ServerMember, color: string, extraRoles: string[]): Member => ({
    id: m.userId,
    name: m.name,
    avatar: m.avatar,
    avatarUrl: m.avatarUrl ?? null,
    color,
    status: m.status,
    customStatus: m.customStatus,
    extraRoles,
  })
  const groups: RoleGroup[] = []
  const owners = members.filter((m) => m.role === "owner")
  if (owners.length > 0) {
    groups.push({
      name: OWNER_GROUP_NAME,
      color: OWNER_COLOR,
      owner: true,
      members: owners.map((m) => toMember(m, OWNER_COLOR, [])),
    })
  }
  const byRole = new Map<string, Member[]>()
  const plain: Member[] = []
  for (const m of members) {
    if (m.role === "owner") continue
    const [top, ...others] = rolesOf(m.userId)
    if (!top) {
      plain.push(toMember(m, PLAIN_MEMBERS_COLOR, []))
      continue
    }
    const list = byRole.get(top.id) ?? []
    list.push(toMember(m, colorOf.get(top.id) ?? PLAIN_MEMBERS_COLOR, others.map((r) => r.name)))
    byRole.set(top.id, list)
  }
  for (const r of roleOrder) {
    const list = byRole.get(r.id)
    if (list?.length) groups.push({ name: r.name, color: colorOf.get(r.id) ?? PLAIN_MEMBERS_COLOR, members: list })
  }
  if (plain.length > 0) groups.push({ name: PLAIN_MEMBERS_GROUP_NAME, color: PLAIN_MEMBERS_COLOR, members: plain })
  return groups
}

const MOCK_SERVER_NOTICE =
  "Este es un servidor de ejemplo. Creá o unite a un servidor real para usar esta acción."

// Shared control tokens so every modal speaks the same visual language:
// one radius scale (controls at 10), one field treatment, one primary button.
const LABEL: TextStyle = {
  color: "#8DA8AC",
  fontSize: 11,
  fontWeight: "600",
  textTransform: "uppercase",
  letterSpacing: 1.1,
  marginBottom: 6,
}
const FIELD: TextStyle = {
  width: "100%",
  borderRadius: 10,
  paddingHorizontal: 12,
  paddingVertical: 11,
  color: "#E6F3F3",
  fontSize: 14,
  backgroundColor: "rgba(255,255,255,0.06)",
  borderWidth: 1,
  borderColor: "rgba(255,255,255,0.10)",
}
const PRIMARY_BTN: ViewStyle = {
  width: "100%",
  borderRadius: 10,
  paddingVertical: 12,
  alignItems: "center",
  backgroundColor: "#37D6C0",
}
const PRIMARY_TXT: TextStyle = { fontWeight: "700", fontSize: 14, color: "#04211D" }
const NOTICE_ERROR: ViewStyle = {
  paddingHorizontal: 12,
  paddingVertical: 10,
  borderRadius: 10,
  marginBottom: 14,
  backgroundColor: "rgba(255,127,114,0.12)",
  borderWidth: 1,
  borderColor: "rgba(255,127,114,0.30)",
}
const NOTICE_OK: ViewStyle = {
  paddingHorizontal: 12,
  paddingVertical: 10,
  borderRadius: 10,
  marginBottom: 14,
  backgroundColor: "rgba(55,214,192,0.12)",
  borderWidth: 1,
  borderColor: "rgba(55,214,192,0.30)",
}

const PRESENCE_REFRESH_MS = 15_000

// Cada cuánto se consulta el resumen de no leídos (indicadores por canal y servidor) y los mensajes
// nuevos del canal que se está mirando. Hasta que haya tiempo real para mensajes, se consulta.
const UNREAD_REFRESH_MS = 8_000
// CA4: máximo de caracteres de un mensaje. Único valor compartido; se cuenta por
// code points sobre el texto trimeado, igual que el backend (MAX_MESSAGE_LENGTH).
const MAX_ROLE_MENTIONS = 10
const MENTION_FORBIDDEN_MESSAGE = "No tenés permiso para mencionar a todo el servidor o a roles."
const MESSAGE_MAX = 4000
// HU-6 CA1: page size for loading older history, matching useChannelMessages' PAGE_LIMIT.
const HISTORY_PAGE = 50
// Most recently visited channels whose messages are kept in memory for an instant
// repaint on switch (fix/channel-switch-instant). Bounded so the cache can't grow
// unbounded; not persisted and cleared on server change / logout.
const CHANNEL_CACHE_LIMIT = 20
// A partir de acá mostramos el contador, para no distraer en mensajes cortos.
const MESSAGE_COUNTER_FROM = MESSAGE_MAX - 200

// El 422 del backend por contenido demasiado largo trae, en su detalle pydantic
// (array de {msg}), un "...at most 4000 characters". Lo distinguimos de otros
// 422 (p.ej. "at most 20 mentions per message") para no mostrar el aviso de
// largo cuando el problema es otro.
function isMaxLengthError(detail: unknown): boolean {
  const text = Array.isArray(detail)
    ? detail
        .map((d) => (d && typeof d === "object" && "msg" in d ? String((d as { msg: unknown }).msg) : ""))
        .join(" ")
    : typeof detail === "string"
      ? detail
      : ""
  return /at most \d+ characters|must be at most \d+ characters/i.test(text)
}
const REPORTS_REFRESH_MS = 30_000

// Below this width (phones) the three columns don't fit: the screen shows one
// pane at a time (channels or chat) and the member list slides over the content.
const NARROW_BREAKPOINT = 768
function useKeyboardOverlap(ref: React.RefObject<View | null>) {
  const [overlap, setOverlap] = useState(0)
  useEffect(() => {
    if (Platform.OS === "web") return
    const ios = Platform.OS === "ios"
    const onShow = Keyboard.addListener(ios ? "keyboardWillChangeFrame" : "keyboardDidShow", (e) => {
      const keyboardTop = e.endCoordinates.screenY
      ref.current?.measureInWindow((_x, y, _w, h) => setOverlap(Math.max(0, Math.round(y + h - keyboardTop))))
    })
    const onHide = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () => setOverlap(0))
    return () => {
      onShow.remove()
      onHide.remove()
    }
  }, [ref])
  return overlap
}

const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"]
const MONTHS = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
]

// Separador por día de la lista de mensajes: devuelve el título del día ("Hoy", "Ayer" o
// "lunes 24 de noviembre", con el año si no es el actual) cuando `msg` es el primero de su día
// local, o null si sigue el mismo día que `prev`. Los mensajes sin `createdAt` no cortan el día.
// Se arma a mano en vez de con toLocaleDateString para no depender del Intl de Hermes.
function daySeparatorLabel(msg: Message, prev: Message | undefined): string | null {
  if (!msg.createdAt) return null
  const day = new Date(msg.createdAt)
  if (Number.isNaN(day.getTime())) return null
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  if (prev?.createdAt) {
    const prevDay = new Date(prev.createdAt)
    if (!Number.isNaN(prevDay.getTime()) && sameDay(day, prevDay)) return null
  }
  const today = new Date()
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  if (sameDay(day, today)) return "Hoy"
  if (sameDay(day, yesterday)) return "Ayer"
  const year = day.getFullYear() !== today.getFullYear() ? ` de ${day.getFullYear()}` : ""
  return `${WEEKDAYS[day.getDay()]} ${day.getDate()} de ${MONTHS[day.getMonth()]}${year}`
}

export default function ChatScreen() {
  const rootRef = useRef<View>(null)
  const keyboardOverlap = useKeyboardOverlap(rootRef)
  const router = useRouter()
  const { serverId: requestedServerId } = useLocalSearchParams<{ serverId?: string }>()
  const { user } = useAuth()
  const voice = useVoice()
  // No server is selected until the real list loads. Never default to a mock id,
  // or the app boots into a phantom server (and its mock channels/messages) even
  // when the user has none.
  const [activeServer, setActiveServer] = useState("")
  const activeServerRef = useRef(activeServer)
  activeServerRef.current = activeServer
  const [activeChannel, setActiveChannel] = useState("")
  const [showMembers, setShowMembers] = useState(false)
  const [input, setInput] = useState("")
  const { width: windowWidth, height: windowHeight } = useWindowDimensions()
  const isNarrow = windowWidth < NARROW_BREAKPOINT
  // Phones only: which single pane is on screen.
  const [mobilePane, setMobilePane] = useState<"channels" | "chat">("channels")
  // Bigger touch targets on phones for the small inline icon buttons.
  const iconBtnPad = isNarrow ? 7 : 3

  // Web-only hover tooltip for the server rail: shows the full server name next
  // to its icon, so long names stay discoverable even when the icon is just an
  // abbreviation or a photo.
  const [tooltip, setTooltip] = useState<{ label: string; sub?: string; y: number } | null>(null)
  const [hoveredMember, setHoveredMember] = useState<string | null>(null)
  const [hoveredMessage, setHoveredMessage] = useState<string | null>(null)
  // Al salir de un mensaje, las acciones (editar/eliminar/reportar) tardan un poco en esconderse:
  // así se puede llevar el mouse hasta la barra sin que desaparezca en el camino.
  const hoverOutTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hoverMessageIn = (id: string) => {
    if (hoverOutTimerRef.current) clearTimeout(hoverOutTimerRef.current)
    hoverOutTimerRef.current = null
    setHoveredMessage(id)
  }
  const hoverMessageOut = (id: string) => {
    if (hoverOutTimerRef.current) clearTimeout(hoverOutTimerRef.current)
    hoverOutTimerRef.current = setTimeout(() => {
      hoverOutTimerRef.current = null
      setHoveredMessage((h) => (h === id ? null : h))
    }, 250)
  }
  useEffect(() => () => {
    if (hoverOutTimerRef.current) clearTimeout(hoverOutTimerRef.current)
  }, [])

  const showTooltip = (label: string, sub?: string) => (e: any) => {
    // Touch screens fire mouseenter on tap but never mouseleave: the tooltip
    // would stay stuck over the header, so phones don't get it.
    if (Platform.OS !== "web" || isNarrow) return
    const rect = e?.currentTarget?.getBoundingClientRect?.()
    if (rect) setTooltip({ label, sub, y: rect.top + rect.height / 2 })
  }
  const hideTooltip = () => setTooltip(null)

  const [servers, setServers] = useState<Server[]>([])
  const activeSuspended = !!servers.find((s) => s.id === activeServer)?.suspended
  const setServerSuspended = useCallback((serverId: string, suspended: boolean) => {
    setServers((prev) =>
      prev.some((s) => s.id === serverId && !!s.suspended !== suspended)
        ? prev.map((s) => (s.id === serverId ? { ...s, suspended } : s))
        : prev,
    )
  }, [])
  const [categories, setCategories] = useState<Category[]>([])
  // Server the loaded `categories` (and so `activeChannel`) belong to. Right after a server
  // switch there is one render with the new activeServer and the previous server's channel;
  // effects that pair server + channel check this so they never ask for that mix (a 404).
  const [categoriesServer, setCategoriesServer] = useState("")
  const [roles, setRoles] = useState<RoleGroup[]>([])
  // Roles of each member of the open server, cached so every roster refresh (presence polling,
  // ban, kick, transfer) keeps the panel split by role instead of falling back to "Miembros".
  // Refetched when someone new shows up or the cache is older than a minute.
  const memberRolesCacheRef = useRef<{
    serverId: string
    byUser: Map<string, ServerRole[]>
    defaultRoleId: string | null
    fetchedAt: number
  } | null>(null)
  const memberRolesLoadingRef = useRef("")
  const rosterServerRef = useRef("")
  const showRoster = (serverId: string, members: ServerMember[]) => {
    const cache = memberRolesCacheRef.current
    const fresh = cache?.serverId === serverId ? cache : null
    setRoles(membersToRoleGroups(members, fresh?.byUser, fresh?.defaultRoleId))
    const missing = members.some((m) => m.role !== "owner" && !fresh?.byUser.has(m.userId))
    const stale = !fresh || Date.now() - fresh.fetchedAt > 60_000
    if ((missing || stale) && memberRolesLoadingRef.current !== serverId) {
      memberRolesLoadingRef.current = serverId
      Promise.all([
        getDefaultRoleId(serverId).catch(() => null),
        Promise.all(
          members
            .filter((m) => m.role !== "owner")
            .map((m) =>
              getMemberRoles(serverId, m.userId)
                .then((r) => [m.userId, r] as const)
                .catch(() => [m.userId, fresh?.byUser.get(m.userId) ?? ([] as ServerRole[])] as const),
            ),
        ),
      ])
        .then(([defaultRoleId, pairs]) => {
          const byUser = new Map(pairs)
          memberRolesCacheRef.current = { serverId, byUser, defaultRoleId, fetchedAt: Date.now() }
          if (rosterServerRef.current === serverId) setRoles(membersToRoleGroups(members, byUser, defaultRoleId))
        })
        .finally(() => {
          if (memberRolesLoadingRef.current === serverId) memberRolesLoadingRef.current = ""
        })
    }
  }
  const [messages, setMessages] = useState<Message[]>([])
  // HU-6 CA1 (load older history): whether older pages may still exist, an
  // in-flight guard to drop duplicate requests, and a transient error that offers
  // a retry without discarding what is already loaded.
  const [hasMoreHistory, setHasMoreHistory] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [historyError, setHistoryError] = useState(false)
  const loadingOlderRef = useRef(false)
  const hasMoreHistoryRef = useRef(false)
  hasMoreHistoryRef.current = hasMoreHistory
  // Current open channel read inside async callbacks to discard responses that
  // arrive after the user switched channels.
  const activeChannelRef = useRef(activeChannel)
  activeChannelRef.current = activeChannel
  // Switch-to-channel UX (fix/channel-switch-instant): `loadingMessages` is true
  // while the first page of a channel with no cached copy is in flight (so a
  // loader shows instead of the "no messages yet" empty state), and
  // `messagesError` offers a retry when that first GET fails. Both are separate
  // from historyError, which is the older-page (HU-6) pagination error.
  const [loadingMessages, setLoadingMessages] = useState(false)
  const [messagesError, setMessagesError] = useState(false)
  // Only reveal the "Cargando mensajes…" text if the first page is still in flight
  // after a short grace period. A prefetched or warm channel answers well under it,
  // so switching channels never flashes a loader — it just shows the messages.
  const [showLoader, setShowLoader] = useState(false)
  // True while a server switch is fetching the new server's channel list. The old
  // channel is cleared immediately (so the previous server's messages never linger),
  // and this keeps the chat pane on a loader instead of flashing the empty state
  // until the new server's first channel is selected.
  const [loadingChannels, setLoadingChannels] = useState(false)
  // Bumped by "Reintentar" to re-run the channel load without changing channel.
  const [reloadToken, setReloadToken] = useState(0)
  // In-memory, per-channel cache of the last messages shown, so switching back to
  // a visited channel paints instantly while the GET revalidates behind it. Not
  // persisted; cleared on server change / logout; LRU-bounded to CHANNEL_CACHE_LIMIT.
  // messagesChannelRef is the channel the current `messages` reflect, so an update
  // still in flight for the previous channel is cached under that channel, not the
  // one just opened.
  const channelCacheRef = useRef<Map<string, Message[]>>(new Map())
  const messagesChannelRef = useRef<string>("")
  const putCache = useCallback((channelId: string, msgs: Message[]) => {
    if (!UUID_RE.test(channelId)) return // only real channels are cached
    const cache = channelCacheRef.current
    cache.delete(channelId) // re-insert so this channel becomes most-recently-used
    cache.set(channelId, msgs)
    while (cache.size > CHANNEL_CACHE_LIMIT) {
      const oldest = cache.keys().next().value
      if (oldest === undefined) break
      cache.delete(oldest)
    }
  }, [])
  // In-memory, per-server cache of the channel list, so switching to a prefetched
  // server shows its channels and first messages instantly (no getCategories wait)
  // while a GET revalidates behind. Cleared on logout; survives server switches.
  const serverCategoriesCacheRef = useRef<Map<string, Category[]>>(new Map())
  const [unread, setUnread] = useState<UnreadSummary>(EMPTY_UNREAD)
  // "Marcar todo como leído" también apaga los indicadores de demostración del servidor de
  // ejemplo, que no vienen del backend. Mientras el pedido está en vuelo, el polling no pisa el
  // resumen ya vaciado.
  const [demoCleared, setDemoCleared] = useState(false)
  const markingAllRef = useRef(false)
  // Preferencias de notificación (HU-4): qué actividad avisa cada canal y servidor.
  const [prefs, setPrefs] = useState<NotificationPrefs>(EMPTY_PREFS)
  const savingPrefsRef = useRef(0)

  // Centro de notificaciones (HU-5): historial de las menciones recientes en un solo lugar.
  const [notifOpen, setNotifOpen] = useState(false)
  const [notifItems, setNotifItems] = useState<AppNotification[]>([])
  const [notifDays, setNotifDays] = useState(7)
  const [notifLoading, setNotifLoading] = useState(false)
  const [notifError, setNotifError] = useState("")
  const [notifChannelNames, setNotifChannelNames] = useState<Record<string, string>>({})
  // Canal que hay que abrir cuando termina de cargar el servidor al que se saltó desde una
  // notificación (si no, se abriría el primer canal de texto).
  const pendingChannelRef = useRef("")
  const reloadUnreadRef = useRef<(() => void) | null>(null)

  // Add-server modal (HU-1 create / HU-3 join)
  const [addModalOpen, setAddModalOpen] = useState(false)
  const [addMode, setAddMode] = useState<"create" | "join">("create")
  const [serverName, setServerName] = useState("")
  const [serverIcon, setServerIcon] = useState<
    Blob | { uri: string; name: string; type: string } | null
  >(null)
  const [iconLabel, setIconLabel] = useState("")
  const [createBusy, setCreateBusy] = useState(false)
  const [createError, setCreateError] = useState("")
  const [joinInput, setJoinInput] = useState("")
  const [joinBusy, setJoinBusy] = useState(false)
  const [joinError, setJoinError] = useState("")
  const [joinNotice, setJoinNotice] = useState("")

  // Invite panel (HU-2 generate invitation)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [invite, setInvite] = useState<Invite | null>(null)
  const [inviteBusy, setInviteBusy] = useState(false)
  const [inviteError, setInviteError] = useState("")
  const [copied, setCopied] = useState(false)
  // CA1: invite configuration (expiration + usage limit) chosen before generating.
  const [inviteExpires, setInviteExpires] = useState<number | null>(null)
  const [inviteMaxUses, setInviteMaxUses] = useState<number | null>(null)
  // CA4: the server's active invites, listed in the same modal for revocation.
  const [activeInvites, setActiveInvites] = useState<Invite[]>([])
  const [invitesLoading, setInvitesLoading] = useState(false)
  const [invitesError, setInvitesError] = useState("")
  const [revokingId, setRevokingId] = useState<string | null>(null)

  // Join-voice confirmation (HU-17 CA1: the user confirms before connecting)
  const [voiceJoinTarget, setVoiceJoinTarget] = useState<{ id: string; name: string } | null>(null)
  const [voiceJoinBusy, setVoiceJoinBusy] = useState(false)
  const [voiceJoinError, setVoiceJoinError] = useState("")

  // Delete-channel confirmation
  const [deleteChOpen, setDeleteChOpen] = useState(false)
  const [deleteChTarget, setDeleteChTarget] = useState<{ id: string; name: string } | null>(null)
  const [deleteChBusy, setDeleteChBusy] = useState(false)
  const [deleteChError, setDeleteChError] = useState("")

  // Edit-channel modal
  const [editChOpen, setEditChOpen] = useState(false)
  const [editChTarget, setEditChTarget] = useState<{ id: string; name: string; topic?: string | null; categoryId?: string | null } | null>(null)
  const [editChName, setEditChName] = useState("")
  const [editChTopic, setEditChTopic] = useState("")
  const [editChBusy, setEditChBusy] = useState(false)
  const [editChError, setEditChError] = useState("")

  // Create-channel modal
  const [createChOpen, setCreateChOpen] = useState(false)
  const [createChName, setCreateChName] = useState("")
  const [createChType, setCreateChType] = useState<"text" | "voice">("text")
  const [createChCategoryId, setCreateChCategoryId] = useState<string | null>(null)
  const [createChBusy, setCreateChBusy] = useState(false)
  const [createChError, setCreateChError] = useState("")

  // Category management modals (HU-4)
  const [catCreateOpen, setCatCreateOpen] = useState(false)
  const [catCreateName, setCatCreateName] = useState("")
  const [catCreateBusy, setCatCreateBusy] = useState(false)
  const [catCreateError, setCatCreateError] = useState("")

  const [catEditOpen, setCatEditOpen] = useState(false)
  const [catEditTarget, setCatEditTarget] = useState<{ id: string; name: string } | null>(null)
  const [catEditName, setCatEditName] = useState("")
  const [catEditBusy, setCatEditBusy] = useState(false)
  const [catEditError, setCatEditError] = useState("")

  const [catDeleteOpen, setCatDeleteOpen] = useState(false)
  const [catDeleteTarget, setCatDeleteTarget] = useState<{ id: string; name: string } | null>(null)
  const [catDeleteBusy, setCatDeleteBusy] = useState(false)
  const [catDeleteError, setCatDeleteError] = useState("")

  // Edit-channel: selected category
  const [editChCategoryId, setEditChCategoryId] = useState<string | null | "UNSET">("UNSET")

  // Leave-server confirmation (HU-5)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [leaveBusy, setLeaveBusy] = useState(false)
  const [leaveError, setLeaveError] = useState("")

  const [deleteSrvOpen, setDeleteSrvOpen] = useState(false)
  const [deleteSrvBusy, setDeleteSrvBusy] = useState(false)
  const [deleteSrvError, setDeleteSrvError] = useState("")

  // Server settings (HU-4 / #95), banner-only for now. Admin-gated.
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsBusy, setSettingsBusy] = useState(false)
  const [settingsError, setSettingsError] = useState("")

  // Role manager (HU-5 / #92). Admin-gated.
  const [rolesOpen, setRolesOpen] = useState(false)
  const [rolesList, setRolesList] = useState<ServerRole[]>([])
  const [rolesLoading, setRolesLoading] = useState(false)
  const [rolesError, setRolesError] = useState("")
  const [roleBusyId, setRoleBusyId] = useState("")
  const [roleCreateBusy, setRoleCreateBusy] = useState(false)
  const [roleUpdateBusy, setRoleUpdateBusy] = useState(false)
  const [defaultRoleId, setDefaultRoleId] = useState<string | null>(null)
  // HU-4: the role whose "Marcar como por defecto" request is in flight.
  const [roleDefaultBusyId, setRoleDefaultBusyId] = useState("")
  // HU-6: reorder hierarchy. `roleReorderBusy` flags the save request; the
  // current user's own roles feed the client-side hierarchy helper (CA2).
  const [roleReorderBusy, setRoleReorderBusy] = useState(false)
  const [currentUserRoles, setCurrentUserRoles] = useState<ServerRole[]>([])
  // HU-2: dedicated permission editor (drill-in from a role row). `rolePermsTarget`
  // is the role being edited; it reuses roleUpdateBusy / rolesError for the save.
  const [rolePermsOpen, setRolePermsOpen] = useState(false)
  const [rolePermsTarget, setRolePermsTarget] = useState<ServerRole | null>(null)

  // HU-3: per-member role assignment selector. Admin-gated (same condition as
  // the role manager). `memberRolesList` is every server role; `memberAssignedIds`
  // is the loaded set of ids the target member already has (pre-checked).
  const [memberRolesOpen, setMemberRolesOpen] = useState(false)
  const [memberRolesTarget, setMemberRolesTarget] = useState<{ id: string; name: string } | null>(null)
  const [memberRolesList, setMemberRolesList] = useState<ServerRole[]>([])
  const [memberAssignedIds, setMemberAssignedIds] = useState<string[]>([])
  const [memberRolesLoading, setMemberRolesLoading] = useState(false)
  const [memberRolesError, setMemberRolesError] = useState("")
  const [memberRoleBusyId, setMemberRoleBusyId] = useState("")

  // HU-8: read-only "ver miembros por rol" list. Admin-gated (same condition as
  // the role manager). `roleMembersTarget` is the role being inspected (id+name);
  // `roleMembersList` is the loaded members that have it.
  const [roleMembersOpen, setRoleMembersOpen] = useState(false)
  const [roleMembersTarget, setRoleMembersTarget] = useState<{ id: string; name: string } | null>(null)
  const [roleMembersList, setRoleMembersList] = useState<ServerMember[]>([])
  const [roleMembersLoading, setRoleMembersLoading] = useState(false)
  const [roleMembersError, setRoleMembersError] = useState("")

  // HU-7: per-channel role permission overrides. Admin-gated (same canAdministrate
  // condition as the role manager). The channel being edited (editChTarget) is the
  // target; `channelOverwrites` is the channel's loaded overwrites and
  // `channelPermsList` every server role.
  const [channelPermsOpen, setChannelPermsOpen] = useState(false)
  const [channelPermsTarget, setChannelPermsTarget] = useState<{ id: string; name: string } | null>(null)
  const [channelPermsList, setChannelPermsList] = useState<ServerRole[]>([])
  const [channelOverwrites, setChannelOverwrites] = useState<ChannelOverwrite[]>([])
  const [channelPermsLoading, setChannelPermsLoading] = useState(false)
  const [channelPermsError, setChannelPermsError] = useState("")
  const [channelPermsBusyId, setChannelPermsBusyId] = useState("")

  // Admin permissions the current user holds in the active server, flattened
  // from the backend's own role permissions (HU-4/HU-5 gating). Empty when the
  // user isn't an admin or it couldn't be confirmed -> falls back to owner-only.
  const [memberPermissions, setMemberPermissions] = useState<string[]>([])
  // CA3: ¿puede el usuario enviar en el canal abierto? null = desconocido
  // (todavía no se consultó, o la consulta falló por algo transitorio). En ese
  // caso NO se deshabilita el campo: el POST igual se valida en el backend.
  const [canSend, setCanSend] = useState<boolean | null>(null)
  const [canMention, setCanMention] = useState<boolean | null>(null)
  // HU-5: ¿puede borrar mensajes ajenos en el canal abierto? (manage_messages)
  const [canManageMessages, setCanManageMessages] = useState(false)
  // HU-4: edición en línea de un mensaje propio.
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState("")
  const [editBusy, setEditBusy] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  // HU-5: confirmación de borrado y menú de acciones (long press en mobile).
  const [deleteTarget, setDeleteTarget] = useState<Message | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [messageActionsTarget, setMessageActionsTarget] = useState<Message | null>(null)
  const [mentionRoles, setMentionRoles] = useState<MentionRole[]>([])
  const [suggestionIndex, setSuggestionIndex] = useState(0)
  const messagesListRef = useRef<FlatList<Message>>(null)
  const nearBottomRef = useRef(true)
  const forceScrollRef = useRef(true)
  const listContentHeightRef = useRef(0)
  const listViewHeightRef = useRef(0)
  const scrollMessagesToBottom = useCallback((animated = false) => {
    const offset = Math.max(0, listContentHeightRef.current - listViewHeightRef.current)
    messagesListRef.current?.scrollToOffset({ offset, animated })
  }, [])
  const [suggestionsDismissedFor, setSuggestionsDismissedFor] = useState("")
  // El canal cuya respuesta de permisos vale ahora: descarta respuestas que
  // llegan tarde de un canal anterior y evita deshabilitar el campo equivocado.
  const permsChannelRef = useRef("")

  // Ownership transfer (HU-7)
  // Owner-initiated transfer modal.
  const [transferOpen, setTransferOpen] = useState(false)
  const [transferSelectedId, setTransferSelectedId] = useState("")
  const [transferTargetName, setTransferTargetName] = useState("")
  const [transferConfirmName, setTransferConfirmName] = useState("")
  const [transferBusy, setTransferBusy] = useState(false)
  const [transferError, setTransferError] = useState("")
  // Pending transfer relevant to the caller in the active server (banner for the
  // recipient). null when there is none.
  const [pendingTransfer, setPendingTransfer] = useState<OwnershipTransfer | null>(null)
  const [transferActionBusy, setTransferActionBusy] = useState(false)
  const [bannerError, setBannerError] = useState("")
  useEffect(() => {
    if (!bannerError) return
    const timer = setTimeout(() => setBannerError(""), 8000)
    return () => clearTimeout(timer)
  }, [bannerError])

  // Moderation (HU-25 ban / HU-26 revoke / HU-59 kick). The caller's permissions in the
  // active server decide which controls show up; the backend checks again.
  const [myPerms, setMyPerms] = useState<MyServerPermissions | null>(null)
  const [permsVersion, setPermsVersion] = useState(0)
  const [banTarget, setBanTarget] = useState<{ id: string; name: string } | null>(null)
  const [kickTarget, setKickTarget] = useState<{ id: string; name: string } | null>(null)
  const [kickBusy, setKickBusy] = useState(false)
  const [kickError, setKickError] = useState("")
  // HU-60: temporary mutes. `memberMutes` (user id -> ISO end) is only loaded for
  // moderators, to offer "Levantar silencio" on the muted ones.
  const [muteTarget, setMuteTarget] = useState<{ id: string; name: string } | null>(null)
  const [muteSeconds, setMuteSeconds] = useState(MUTE_DURATIONS[2].seconds)
  const [muteReason, setMuteReason] = useState("")
  const [muteBusy, setMuteBusy] = useState(false)
  const [muteError, setMuteError] = useState("")
  const [memberMutes, setMemberMutes] = useState<Record<string, string>>({})
  // Our own mute, from members/me/permissions or learnt from a 403 on send.
  const [myMutedUntil, setMyMutedUntil] = useState<string | null>(null)
  // Bumped when our mute ends, so the composer re-enables without a reload.
  const [, setMuteClock] = useState(0)
  const [reportTarget, setReportTarget] = useState<ReportTarget | null>(null)
  const [serverReportsOpen, setServerReportsOpen] = useState(false)
  const [serverMetricsOpen, setServerMetricsOpen] = useState(false)
  const [pendingReports, setPendingReports] = useState(0)
  const [banReason, setBanReason] = useState("")
  const [banBusy, setBanBusy] = useState(false)
  const [banError, setBanError] = useState("")
  const [bansOpen, setBansOpen] = useState(false)
  const [bans, setBans] = useState<ServerBan[]>([])
  const [bansLoading, setBansLoading] = useState(false)
  const [bansError, setBansError] = useState("")
  const [unbanningId, setUnbanningId] = useState<string | null>(null)
  // Shown when the user loses access to a server (banned, kicked, or it disappeared).
  const [accessLostNotice, setAccessLostNotice] = useState("")

  useEffect(() => {
    getServers()
      .then((list) => {
        setServers(list)
        setActiveServer((current) => current || list[0]?.id || "")
      })
      .catch(() => setBannerError("No pudimos cargar tus servidores. Probá de nuevo en un rato."))
  }, [])

  // When another screen asks for a server (e.g. the invite deep link navigates
  // here with ?serverId=...), select it. If it isn't in the list yet — the user
  // just joined and this screen mounted before/around the join — refetch once so
  // it appears, and the branch above activates it on the next run.
  const refetchedForServerId = useRef<string | null>(null)
  useEffect(() => {
    if (!requestedServerId) return
    if (servers.some((s) => s.id === requestedServerId)) {
      setActiveServer(requestedServerId)
      return
    }
    if (refetchedForServerId.current === requestedServerId) return
    refetchedForServerId.current = requestedServerId
    getServers()
      .then((list) => setServers(list))
      .catch(() => setBannerError("No pudimos cargar tus servidores. Probá de nuevo en un rato."))
  }, [requestedServerId, servers])

  useEffect(() => {
    if (!activeServer) {
      // No server selected (e.g. the user has none): clear everything so no mock
      // channel or roster leaks through.
      setCategories([])
      setCategoriesServer(activeServer)
      setRoles([])
      setActiveChannel("")
      setLoadingChannels(false)
      return
    }
    if (activeSuspended) {
      setCategories([])
      setCategoriesServer(activeServer)
      setRoles([])
      setActiveChannel("")
      setLoadingChannels(false)
      return
    }
    // Clear the previous server's member roster so the "Miembros" panel never shows the
    // old server's members/count until getServerMembers resolves (mirrors setMentionRoles).
    setRoles([])
    // Discard late getCategories/getServerMembers responses once the user has switched
    // servers again, so a slow previous server never repaints over the current one.
    let active = true
    const pending = pendingChannelRef.current
    const pickTarget = (cats: Category[]): string => {
      const textChannels = cats.flatMap((c) => c.channels).filter((c) => c.type === "text")
      const chosen = textChannels.find((c) => c.id === pending) ?? textChannels[0]
      return chosen ? chosen.id : ""
    }
    const cachedCats = serverCategoriesCacheRef.current.get(activeServer)
    if (cachedCats) {
      // Prefetched server: show its channels instantly and jump to the target channel,
      // seeding its messages from cache so nothing from the previous server flashes. The
      // message-load effect then cache-hits (instant) or loads with its own loader.
      pendingChannelRef.current = ""
      const targetId = pickTarget(cachedCats)
      const cachedMsgs = targetId ? channelCacheRef.current.get(targetId) : undefined
      setCategories(cachedCats)
      setCategoriesServer(activeServer)
      messagesChannelRef.current = targetId
      setMessages(cachedMsgs ?? [])
      setActiveChannel(targetId)
      setLoadingChannels(false)
    } else {
      // Not prefetched yet: clear the previous server's chat and hold on the loader until
      // the channel list arrives, so its messages never linger (the message-load effect
      // keys on activeChannel). messagesChannelRef is reset first so the cache-sync effect
      // does not store the emptied list under the old channel.
      messagesChannelRef.current = ""
      setMessages([])
      setActiveChannel("")
      setLoadingChannels(true)
    }
    getCategories(activeServer)
      .then((cats) => {
        serverCategoriesCacheRef.current.set(activeServer, cats)
        if (!active) return
        setCategories(cats)
        setCategoriesServer(activeServer)
        // Only (re)pick the channel when we didn't already jump from cache, so a
        // revalidation never yanks the user off the channel they are already reading.
        if (!cachedCats) {
          pendingChannelRef.current = ""
          setActiveChannel(pickTarget(cats))
          setLoadingChannels(false)
        }
      })
      .catch((err) => {
        if (!active) return
        if (err instanceof ApiError && err.status === 423) setServerSuspended(activeServer, true)
        if (!cachedCats) {
          setCategories([])
          setCategoriesServer(activeServer)
          setActiveChannel("")
          setLoadingChannels(false)
        }
      })
    // Real roster from the backend (owner + members), hydrated with names/avatars.
    // showRoster fills the panel right away (with the cached roles, if any) and then each
    // member's roles (any member may read them) to split it by role.
    rosterServerRef.current = activeServer
    getServerMembers(activeServer)
      .then((members) => {
        if (active) showRoster(activeServer, members)
      })
      .catch(() => {
        if (active) setRoles([])
      })
    return () => {
      active = false
    }
  }, [activeServer, activeSuspended, setServerSuspended])

  useEffect(() => {
    setMentionRoles([])
    if (!activeServer || !isRealServerId(activeServer) || activeSuspended) return
    let active = true
    const load = () => {
      getServerRoles(activeServer)
        .then((list) => {
          if (active) setMentionRoles(list.map((r) => ({ id: r.id, name: r.name })))
        })
        .catch(() => {})
    }
    load()
    const timer = setInterval(load, 60_000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [activeServer, activeSuspended])

  useEffect(() => {
    if (!activeServer || !isRealServerId(activeServer)) return
    let active = true
    const timer = setInterval(() => {
      getServerMembers(activeServer)
        .then((members) => {
          if (!active) return
          showRoster(activeServer, members)
          setServerSuspended(activeServer, false)
        })
        .catch((err) => {
          if (active && err instanceof ApiError && err.status === 423) {
            setServerSuspended(activeServer, true)
            return
          }
          // HU-25 fallback: a 403/404 here means we lost access (banned, or the
          // server is gone) and the realtime notice didn't reach us.
          if (active && err instanceof ApiError && (err.status === 403 || err.status === 404)) {
            dropServerLocallyRef.current(activeServer, "Ya no tenés acceso a este servidor.")
          }
        })
    }, PRESENCE_REFRESH_MS)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [activeServer, setServerSuspended])

  useEffect(() => {
    // HU-6 CA1: every channel switch restarts the pagination state, so a stale
    // page, loading flag or error from the previous channel can never leak in.
    loadingOlderRef.current = false
    setLoadingOlder(false)
    setHistoryError(false)
    setHasMoreHistory(false)
    setMessagesError(false)
    if (!activeChannel) {
      messagesChannelRef.current = ""
      setMessages([])
      setLoadingMessages(false)
      return
    }
    const channelId = activeChannel
    const isReal = UUID_RE.test(channelId)
    messagesChannelRef.current = channelId
    // Cache hit: repaint the last messages seen for this channel instantly, then
    // revalidate behind it. Cache miss: clear the list and show a loader (never
    // the "no messages yet" empty state) until the GET answers.
    const cached = isReal ? channelCacheRef.current.get(channelId) : undefined
    if (cached) {
      setMessages(cached)
      setLoadingMessages(false)
      setHasMoreHistory(cached.length >= HISTORY_PAGE)
    } else {
      setMessages([])
      setLoadingMessages(isReal)
    }
    let active = true
    getMessages(channelId)
      .then((msgs) => {
        // Descartar una respuesta que llega tarde de un canal anterior: no puede
        // meter mensajes en el canal abierto ahora.
        if (!active) return
        // On a hit, fuse the fresh page into what is shown (union by id, so live
        // frames and already-paged older messages survive); on a miss, replace.
        if (cached) mergeMessages(msgs)
        else setMessages(msgs)
        // A full first page on a real channel means there may be older messages
        // to page back through; mock/example channels never paginate.
        setHasMoreHistory(isReal && msgs.length >= HISTORY_PAGE)
        setLoadingMessages(false)
        setMessagesError(false)
      })
      .catch((err) => {
        if (!active) return
        // Un 423 del GET del historial activa la UI de servidor suspendido.
        if (err instanceof ApiError && err.status === 423) setServerSuspended(activeServer, true)
        // Con algo cacheado se deja lo que ya se ve; sin nada, se ofrece reintentar.
        if (!cached) {
          setMessages([])
          setMessagesError(true)
        }
        setLoadingMessages(false)
      })
    return () => {
      active = false
    }
  }, [activeChannel, reloadToken])

  // Channel ids are globally-unique UUIDs, so a cached message list belongs to exactly
  // one server's channel: the caches can safely span servers, which is what makes a
  // switch to a prefetched server instant. Drop everything only on logout (user gone),
  // so another account never sees the previous one's messages or channels.
  useEffect(() => {
    channelCacheRef.current.clear()
    serverCategoriesCacheRef.current.clear()
  }, [user?.id])

  // Prefetch every server's channel list and its first text channel's first page as soon
  // as the server list is known, so switching to another server is an instant cache hit
  // (channels + messages) instead of two sequential GETs. Only seeds empty cache slots; a
  // failed prefetch (e.g. a suspended server's 423) just leaves it to load on demand.
  useEffect(() => {
    if (!user?.id) return
    const serverIds = servers.map((s) => s.id).filter(isRealServerId)
    if (serverIds.length === 0) return
    let active = true
    for (const serverId of serverIds) {
      if (serverCategoriesCacheRef.current.has(serverId)) continue
      getCategories(serverId)
        .then((cats) => {
          if (!active) return
          serverCategoriesCacheRef.current.set(serverId, cats)
          const firstText = cats
            .flatMap((c) => c.channels)
            .find((ch) => ch.type === "text" && UUID_RE.test(ch.id))
          if (firstText && !channelCacheRef.current.has(firstText.id)) {
            getMessages(firstText.id)
              .then((msgs) => {
                if (active && !channelCacheRef.current.has(firstText.id)) putCache(firstText.id, msgs)
              })
              .catch(() => {})
          }
        })
        .catch(() => {})
    }
    return () => {
      active = false
    }
  }, [servers, user?.id, putCache])

  // Prefetch the first page of every real text channel as soon as the channel list
  // loads, so switching channels is an instant cache hit instead of a GET-then-loader.
  // A seed only fills an empty cache slot: it never clobbers the list the user is
  // actively viewing or revalidating, and a failed prefetch just leaves that channel
  // to load on demand. Guarded by `active` so a response from a previous server (after
  // the cache was cleared) is discarded instead of seeding the new one.
  useEffect(() => {
    if (!activeServer || !isRealServerId(activeServer) || activeSuspended) return
    const textChannelIds = categories
      .flatMap((c) => c.channels)
      .filter((ch) => ch.type === "text" && UUID_RE.test(ch.id))
      .map((ch) => ch.id)
    if (textChannelIds.length === 0) return
    let active = true
    for (const channelId of textChannelIds) {
      if (channelCacheRef.current.has(channelId)) continue
      getMessages(channelId)
        .then((msgs) => {
          if (!active) return
          if (!channelCacheRef.current.has(channelId)) putCache(channelId, msgs)
        })
        .catch(() => {})
    }
    return () => {
      active = false
    }
  }, [activeServer, activeSuspended, categories, putCache])

  // --- Indicadores de no leído (CA1 canal, CA2 servidor, CA3 menciones) ---
  // Solo los servidores reales (id UUID) tienen mensajes en el backend.
  const realServerIds = servers
    .map((s) => s.id)
    .filter(isRealServerId)
    .join(",")
  // El canal que el usuario está mirando no cuenta como no leído, ni siquiera si llega una
  // respuesta vieja del resumen. En celular "mirando" es estar en el panel del chat, no en la
  // lista de canales.
  const viewedChannel =
    activeChannel && isRealServerId(activeChannel) && (!isNarrow || mobilePane === "chat")
      ? activeChannel
      : ""
  const viewedRef = useRef("")
  viewedRef.current = viewedChannel
  // Mensajes que envié y que una respuesta anterior del historial todavía puede no traer.
  const sentIds = useRef(new Set<string>())
  // Realtime frames, fallback-poll pages, reconnect recovery and the 60 s
  // reconcile all land here: union by id (the backend version wins, and an
  // optimistic send not yet echoed is kept), sorted by created_at. Returns the
  // same array when nothing changed, to avoid a needless re-render.
  const messagesRef = useRef<Message[]>(messages)
  messagesRef.current = messages
  const mergeMessages = useCallback((incoming: Message[]) => {
    if (incoming.length === 0) return
    setMessages((prev) => {
      const byId = new Map<string, Message>()
      for (const m of prev) byId.set(m.id, m)
      for (const m of incoming) {
        byId.set(m.id, m)
        sentIds.current.delete(m.id)
      }
      // Comparar por fecha real: POST, GET y messages.created podrían serializar
      // created_at con formatos distintos, así que no se ordena como texto.
      const merged = [...byId.values()].sort((a, b) => {
        const ta = a.createdAt ? Date.parse(a.createdAt) : 0
        const tb = b.createdAt ? Date.parse(b.createdAt) : 0
        return ta - tb
      })
      // An edit keeps the id, so the content and the "(editado)" mark are compared too.
      const same =
        merged.length === prev.length &&
        merged.every(
          (m, i) => m.id === prev[i]?.id && m.text === prev[i]?.text && !!m.edited === !!prev[i]?.edited,
        )
      return same ? prev : merged
    })
  }, [])

  // HU-5: a deleted message disappears for everyone (messages.deleted frame or own delete).
  const removeMessages = useCallback((ids: string[]) => {
    if (ids.length === 0) return
    const gone = new Set(ids)
    setMessages((prev) => (prev.some((m) => gone.has(m.id)) ? prev.filter((m) => !gone.has(m.id)) : prev))
  }, [])

  // Keep the per-channel cache in step with what is on screen: every update to
  // `messages` (live messages.created frame, reconcile, paged history, send, edit,
  // delete) stores the current list under the channel it belongs to, so switching
  // back repaints it instantly (CA4). messagesChannelRef — not activeChannel — is
  // used so an update still in flight for the previous channel is stored under that
  // channel, not the one just opened. Only cache a channel whose list is actually
  // loaded: never while its first page is still loading or after its GET failed, or
  // a channel left mid-load would be cached as [] and show "no messages yet" next
  // time instead of loading again.
  useEffect(() => {
    if (loadingMessages || messagesError) return
    const channelId = messagesChannelRef.current
    if (channelId) putCache(channelId, messages)
  }, [messages, loadingMessages, messagesError, putCache])

  // Grace period before the loader text shows: a prefetched/warm channel resolves
  // well under it, so a channel switch paints the messages with no loader flash. The
  // text only appears if the first page is genuinely slow (e.g. a cold backend).
  useEffect(() => {
    if (!loadingMessages && !loadingChannels) {
      setShowLoader(false)
      return
    }
    const timer = setTimeout(() => setShowLoader(true), 300)
    return () => clearTimeout(timer)
  }, [loadingMessages, loadingChannels])

  // The latest page (60 s reconcile / fallback poll) is authoritative for its
  // time window: a loaded message inside it that the backend no longer returns
  // was deleted while its messages.deleted frame was missed. Messages I just
  // sent (sentIds) are kept, a page fetched before the POST may not have them.
  const syncLatestPage = useCallback(
    (batch: Message[], isWholeHistory: boolean) => {
      const present = new Set(batch.map((m) => m.id))
      const from = isWholeHistory
        ? -Infinity
        : Math.min(...batch.map((m) => (m.createdAt ? Date.parse(m.createdAt) : Infinity)))
      const stale = messagesRef.current
        .filter(
          (m) =>
            m.createdAt &&
            Date.parse(m.createdAt) >= from &&
            !present.has(m.id) &&
            !sentIds.current.has(m.id),
        )
        .map((m) => m.id)
      removeMessages(stale)
      mergeMessages(batch)
    },
    [mergeMessages, removeMessages],
  )

  // HU-6 CA1: fetch the page immediately older than the oldest loaded message and
  // merge it in. mergeMessages is union-by-id, so live/reconciled/recovered
  // messages are never dropped (protects CA2/CA3). Guarded against duplicate
  // requests and against a response arriving after a channel switch.
  const loadOlder = useCallback(() => {
    const ch = activeChannelRef.current
    if (!ch || !UUID_RE.test(ch)) return // mock/example channels: no pagination
    if (loadingOlderRef.current || !hasMoreHistoryRef.current) return
    // Messages are sorted oldest-first, so [0] is the oldest one loaded. Its id is
    // the composite-cursor tiebreak (HU-6 CA1): created_at comes from a GET page
    // (millisecond precision), so it matches the stored value the backend compares.
    const oldest = messagesRef.current[0]
    const before = oldest?.createdAt
    if (!before) return
    loadingOlderRef.current = true
    setLoadingOlder(true)
    setHistoryError(false)
    getMessages(ch, { limit: HISTORY_PAGE, before, beforeId: oldest.id })
      .then((batch) => {
        if (activeChannelRef.current !== ch) return // channel changed: discard
        // A short page means we reached the start: hide the control for good.
        if (batch.length < HISTORY_PAGE) setHasMoreHistory(false)
        mergeMessages(batch)
      })
      .catch((err) => {
        if (activeChannelRef.current !== ch) return
        // 423 -> existing suspended UI. 503/other -> keep what's loaded, offer retry.
        if (err instanceof ApiError && err.status === 423) setServerSuspended(activeServer, true)
        else setHistoryError(true)
      })
      .finally(() => {
        if (activeChannelRef.current === ch) {
          loadingOlderRef.current = false
          setLoadingOlder(false)
        }
      })
  }, [mergeMessages, setServerSuspended, activeServer])

  // HU-6 CA1: the pager shown above the message list. Only real channels with at
  // least one loaded message get it; mock/example channels never paginate.
  const renderHistoryHeader = () => {
    if (!UUID_RE.test(activeChannel) || messages.length === 0) return null
    if (loadingOlder) {
      return (
        <View style={{ paddingVertical: 10, alignItems: "center" }}>
          <ActivityIndicator size="small" color="#37D6C0" />
        </View>
      )
    }
    if (historyError) {
      return (
        <View style={{ paddingVertical: 10, alignItems: "center", gap: 6 }}>
          <Text style={{ color: "#8DA8AC", fontSize: 11.5 }}>
            No se pudieron cargar los mensajes anteriores.
          </Text>
          <PressableScale
            onPress={loadOlder}
            accessibilityLabel="Reintentar cargar mensajes anteriores"
            style={{ paddingHorizontal: 14, paddingVertical: 6, borderRadius: 8, backgroundColor: "rgba(55,214,192,0.14)" }}
          >
            <Text style={{ color: "#37D6C0", fontSize: 12, fontWeight: "700" }}>Reintentar</Text>
          </PressableScale>
        </View>
      )
    }
    if (hasMoreHistory) {
      return (
        <View style={{ paddingVertical: 10, alignItems: "center" }}>
          <PressableScale
            onPress={loadOlder}
            accessibilityLabel="Cargar mensajes anteriores"
            hoverStyle={{ backgroundColor: "rgba(55,214,192,0.22)" }}
            style={{ paddingHorizontal: 14, paddingVertical: 6, borderRadius: 8, backgroundColor: "rgba(55,214,192,0.14)" }}
          >
            <Text style={{ color: "#37D6C0", fontSize: 12, fontWeight: "700" }}>
              Cargar mensajes anteriores
            </Text>
          </PressableScale>
        </View>
      )
    }
    return (
      <View style={{ paddingVertical: 10, alignItems: "center" }}>
        <Text style={{ color: "#7F9DA1", fontSize: 11, fontWeight: "600" }}>Inicio del canal</Text>
      </View>
    )
  }

  useEffect(() => {
    if (!realServerIds) {
      setUnread(EMPTY_UNREAD)
      setPrefs(EMPTY_PREFS)
      return
    }
    let active = true
    const loadPrefs = () =>
      getNotificationPrefs(realServerIds.split(","))
        .then((loaded) => {
          if (active && savingPrefsRef.current === 0) setPrefs(loaded)
        })
        .catch(() => undefined)
    const load = () => {
      loadPrefs()
      return getUnreadSummary(realServerIds.split(","))
        .then((summary) => {
          if (!active || markingAllRef.current) return
          const channel = viewedRef.current
          setUnread(channel ? withoutChannel(summary, channel) : summary)
        })
        .catch(() => undefined)
    }
    reloadUnreadRef.current = () => {
      load()
    }
    load()
    const timer = setInterval(load, UNREAD_REFRESH_MS)
    return () => {
      active = false
      reloadUnreadRef.current = null
      clearInterval(timer)
    }
  }, [realServerIds])

  useEffect(() => {
    forceScrollRef.current = true
    nearBottomRef.current = true
    const timer = setTimeout(() => {
      forceScrollRef.current = false
    }, 1500)
    return () => clearTimeout(timer)
  }, [activeChannel])

  const [unreadMark, setUnreadMark] = useState<{ channelId: string; after: number; upTo: number } | null>(null)
  const unreadMarkOpenedRef = useRef("")
  const dividerScrolledRef = useRef("")
  const dividerShownAtRef = useRef(0)
  const dividerActiveRef = useRef(false)

  // Al abrir un canal (y cada vez que llega o se envía un mensaje mientras se mira), queda leído.
  useEffect(() => {
    if (!viewedChannel) {
      unreadMarkOpenedRef.current = ""
      setUnreadMark(null)
      return
    }
    setUnread((prev) => withoutChannel(prev, viewedChannel))
    const firstMarkOfVisit = unreadMarkOpenedRef.current !== viewedChannel
    if (firstMarkOfVisit) {
      unreadMarkOpenedRef.current = viewedChannel
      dividerScrolledRef.current = ""
      setUnreadMark(null)
    }
    markChannelRead(viewedChannel)
      .then((mark) => {
        if (!firstMarkOfVisit || unreadMarkOpenedRef.current !== viewedChannel) return
        const after = mark.previousReadAt ? Date.parse(mark.previousReadAt) : NaN
        const upTo = mark.lastReadAt ? Date.parse(mark.lastReadAt) : NaN
        if (Number.isNaN(after) || Number.isNaN(upTo)) return
        setUnreadMark({ channelId: viewedChannel, after, upTo })
      })
      .catch(() => undefined)
  }, [viewedChannel, messages.length])

  // Dónde va la línea: sobre el primer mensaje de otro que llegó después de la última lectura y
  // antes de abrir el canal, y cuántos son. Sin mensajes en ese rango no hay línea.
  const avatarUrlById = useMemo(() => {
    const map = new Map<string, string>()
    for (const group of roles) for (const m of group.members) if (m.avatarUrl) map.set(m.id, m.avatarUrl)
    return map
  }, [roles])
  // Etiqueta junto al nombre en cada mensaje: el rol más alto del autor (el grupo en el que aparece
  // en la lista de miembros). El dueño solo se marca en la lista de miembros, no en los mensajes, y
  // los miembros sin rol propio no llevan etiqueta.
  const authorBadgeById = useMemo(() => {
    const map = new Map<string, { name: string; color: string }>()
    for (const group of roles) {
      if (group.owner) continue
      if (group.name === PLAIN_MEMBERS_GROUP_NAME && group.color === PLAIN_MEMBERS_COLOR) continue
      for (const m of group.members) map.set(m.id, { name: group.name, color: group.color })
    }
    return map
  }, [roles])

  useEffect(() => {
    if (Platform.OS !== "android" || !isNarrow) return
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (showMembers) {
        setShowMembers(false)
        return true
      }
      if (mobilePane === "chat") {
        setMobilePane("channels")
        return true
      }
      return false
    })
    return () => sub.remove()
  }, [isNarrow, showMembers, mobilePane])

  const unreadDivider = useMemo(() => {
    if (!unreadMark || unreadMark.channelId !== viewedChannel) return null
    let firstId = ""
    let count = 0
    for (const m of messages) {
      if (!m.createdAt || m.authorId === user?.id || m.system) continue
      const at = Date.parse(m.createdAt)
      if (at > unreadMark.after && at <= unreadMark.upTo) {
        if (!firstId) firstId = m.id
        count += 1
      }
    }
    return firstId ? { messageId: firstId, count } : null
  }, [unreadMark, viewedChannel, messages, user?.id])

  dividerActiveRef.current = unreadDivider !== null

  useEffect(() => {
    if (!unreadDivider) return
    const key = `${viewedChannel}:${unreadDivider.messageId}`
    if (dividerScrolledRef.current.startsWith(`${viewedChannel}:`)) return
    const index = messages.findIndex((m) => m.id === unreadDivider.messageId)
    if (index < 0) return
    dividerScrolledRef.current = key
    dividerShownAtRef.current = Date.now()
    forceScrollRef.current = false
    nearBottomRef.current = false
    const go = () => {
      try {
        messagesListRef.current?.scrollToIndex({ index, viewPosition: 0.1, animated: false })
      } catch {
        // la lista todavía no midió ese mensaje: onScrollToIndexFailed lo reintenta
      }
    }
    go()
    const timer = setTimeout(go, 250)
    return () => clearTimeout(timer)
  }, [unreadDivider, viewedChannel, messages])
  useEffect(() => {
    if (!viewedChannel) dividerScrolledRef.current = ""
  }, [viewedChannel])

  // Los mensajes nuevos del canal abierto llegan por el socket de tiempo real
  // (useChannelMessages, más abajo): entrega en vivo, reconciliación cada 60 s y
  // polling de respaldo solo mientras el socket NO está abierto. No se pollea
  // acá para no duplicar.

  // Lo que se pinta para un canal o servidor: el resumen del backend, y para el servidor de
  // ejemplo los valores de demostración que ya traía.
  // El backend ya arma el resumen según las preferencias; acá además se aplica el nivel del canal
  // para que un cambio recién hecho se vea al instante, sin esperar al próximo resumen.
  // level: el que vale para el canal (la configuración más específica gana: canal, si no servidor).
  const channelUnread = (ch: { id: string; unread?: boolean; mention?: number }) => {
    const u = unread.channels[ch.id]
    const level = channelLevel(prefs, activeServer, ch.id)
    const muted = level === "none"
    const mentions = u ? u.mentions : demoCleared ? 0 : (ch.mention ?? 0)
    const hasUnread = u ? true : demoCleared ? false : !!ch.unread
    if (muted) return { unread: false, mentions: 0, muted, level }
    if (level === "mentions") return { unread: mentions > 0, mentions, muted, level }
    return { unread: hasUnread, mentions, muted, level }
  }
  // Para el servidor manda el resumen del backend: suma solo los canales que notifican, así que un
  // canal que pidió "todos" en un servidor en "ninguno" igual lo enciende.
  const serverUnread = (s: Server) => {
    const u = unread.servers[s.id]
    const level = serverLevel(prefs, s.id)
    const muted = level === "none"
    if (u || demoCleared) return { unread: !!u, mentions: u?.mentions ?? 0, muted, level }
    // Valores de demostración del servidor de ejemplo, filtrados por el nivel.
    const mentions = s.mention ?? 0
    if (muted) return { unread: false, mentions: 0, muted, level }
    if (level === "mentions") return { unread: mentions > 0, mentions, muted, level }
    return { unread: !!s.unread || !!s.mention, mentions, muted, level }
  }
  const hasAnyUnread = servers.some((s) => serverUnread(s).unread)

  // HU-2 CA2: apaga todos los indicadores de no leído. Es optimista: se vacía el resumen al
  // instante y, si el pedido falla, se restaura y se avisa.
  const handleMarkAllRead = () => {
    if (markingAllRef.current || !hasAnyUnread) return
    const previous = unread
    const previousDemoCleared = demoCleared
    setUnread(EMPTY_UNREAD)
    setDemoCleared(true)
    if (!realServerIds) return
    markingAllRef.current = true
    markAllRead(realServerIds.split(","))
      .catch((err) => {
        setUnread(previous)
        setDemoCleared(previousDemoCleared)
        setBannerError(friendlyError(err))
      })
      .finally(() => {
        markingAllRef.current = false
      })
  }
  
  type ContextMenu = { x: number; y: number; w: number; kind: "server" | "channel"; id: string; full?: boolean }
  const [serverMenu, setServerMenu] = useState<ContextMenu | null>(null)
  const serverNameRef = useRef<View>(null)
  const openServerMenu = () => {
    serverNameRef.current?.measureInWindow((x, y, w, h) =>
      setServerMenu({ x, y: y + h + 4, w, kind: "server", id: activeServer, full: true }),
    )
  }
  const openContextMenuAt = (event: any, kind: "server" | "channel", id: string) => {
    event?.preventDefault?.()
    const native = event?.nativeEvent ?? {}
    const x = event?.clientX ?? native.pageX ?? native.locationX ?? 0
    const y = event?.clientY ?? native.pageY ?? native.locationY ?? 0
    setServerMenu({ x, y, w: 0, kind, id })
  }
  const closeServerMenu = () => setServerMenu(null)

  const handleMarkServerRead = (serverId: string) => {
    closeServerMenu()
    if (markingAllRef.current || !unread.servers[serverId]) return
    const previous = unread
    setUnread((prev) => withoutServer(prev, serverId))
    markingAllRef.current = true
    markAllRead([serverId])
      .catch((err) => {
        setUnread(previous)
        setBannerError(friendlyError(err))
      })
      .finally(() => {
        markingAllRef.current = false
      })
  }
  const handleMarkChannelRead = (channelId: string) => {
    closeServerMenu()
    if (!unread.channels[channelId]) return
    const previous = unread
    setUnread((prev) => withoutChannel(prev, channelId))
    markChannelRead(channelId).catch((err) => {
      setUnread(previous)
      setBannerError(friendlyError(err))
    })
  }

  // HU-4 CA1: elegir qué notifica un canal o servidor. `null` quita la configuración propia: el canal
  // vuelve a la de su servidor y el servidor a "todos los mensajes". Es optimista: se ve al instante
  // y, si el pedido falla, se restaura lo anterior y se avisa.
  const handleSetLevel = (kind: "server" | "channel", id: string, level: NotificationLevel | null) => {
    closeServerMenu()
    const previous = prefs
    setPrefs((prev) => withLevel(prev, kind, id, level))
    savingPrefsRef.current += 1
    setNotificationLevel(kind, id, level)
      .then(() => reloadUnreadRef.current?.())
      .catch((err) => {
        setPrefs(previous)
        setBannerError(friendlyError(err))
      })
      .finally(() => {
        savingPrefsRef.current -= 1
      })
  }

  // HU-5: abre el centro de notificaciones y trae las menciones recientes (CA1). Sin menciones la
  // lista viene vacía y el panel lo indica (CA2).
  const loadNotifications = async () => {
    const ids = realServerIds ? realServerIds.split(",") : []
    setNotifLoading(true)
    setNotifError("")
    try {
      const history = await getNotificationHistory(ids)
      setNotifItems(history.items)
      setBellMentions(countBellMentions(history.items))
      setNotifDays(history.days)
      // Nombres de canal: el servidor abierto ya los tiene; el resto se pide una vez por servidor.
      const names: Record<string, string> = {}
      for (const ch of categories.flatMap((c) => c.channels)) names[ch.id] = ch.name
      const others = [...new Set(history.items.map((n) => n.serverId))].filter((id) => id !== activeServer)
      await Promise.all(
        others.map((id) =>
          getCategories(id)
            .then((cats) => {
              for (const ch of cats.flatMap((c) => c.channels)) names[ch.id] = ch.name
            })
            .catch(() => undefined),
        ),
      )
      setNotifChannelNames(names)
    } catch (err) {
      setNotifError(friendlyError(err))
    } finally {
      setNotifLoading(false)
    }
  }
  const openNotifications = () => {
    setNotifOpen(true)
    loadNotifications()
  }
  // CA1: acceso directo a la conversación de cada notificación.
  const openNotification = (n: AppNotification) => {
    setNotifOpen(false)
    if (n.serverId === activeServer) {
      setActiveChannel(n.channelId)
    } else {
      pendingChannelRef.current = n.channelId
      setActiveServer(n.serverId)
    }
    if (isNarrow) setMobilePane("chat")
  }
  // Unread mentions counted from /unread: every unread mention, however old. The bell must
  // not promise more than the notification center lists (only the last `notifDays` days and
  // the channels the user can still read), so its count comes from that same history.
  const pendingMentions = servers.reduce((total, s) => total + serverUnread(s).mentions, 0)
  const [bellMentions, setBellMentions] = useState(0)
  const countBellMentions = (items: AppNotification[]) =>
    items.filter((n) => n.unread && n.channelId !== viewedRef.current).length
  useEffect(() => {
    // No unread mention anywhere: nothing to look up. Otherwise the history is fetched
    // only when the total changes (the periodic /unread refresh keeps it the same).
    if (pendingMentions === 0 || !realServerIds) {
      setBellMentions(0)
      return
    }
    let active = true
    getNotificationHistory(realServerIds.split(","))
      .then((history) => {
        if (active) setBellMentions(countBellMentions(history.items))
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingMentions, realServerIds])

  // HU-4/HU-5 gating: load the current user's admin permissions for the active
  // real server, so the banner config and role manager can be surfaced to
  // admins (not just the owner). Clears on server change; on any failure it
  // stays empty, so the UI falls back to owner-only gating.
  useEffect(() => {
    setMemberPermissions([])
  }, [activeServer])
  useEffect(() => {
    if (!activeServer || !isRealServerId(activeServer) || !user?.id) return
    let active = true
    getMemberPermissions(activeServer, user.id)
      .then((perms) => {
        if (active) setMemberPermissions(perms)
      })
      .catch(() => {
        if (active) setMemberPermissions([])
      })
    return () => {
      active = false
    }
  }, [activeServer, user?.id, permsVersion])

  // HU-7: when a real server becomes active, check for a pending ownership
  // transfer relevant to the caller. The recipient of a pending transfer sees a
  // banner; everyone else (and mock servers) sees nothing.
  useEffect(() => {
    setPendingTransfer(null)
    setBannerError("")
    if (!activeServer || !isRealServerId(activeServer)) return
    let active = true
    getPendingTransfer(activeServer)
      .then((transfer) => {
        if (active) setPendingTransfer(transfer)
      })
      .catch(() => {
        if (active) setPendingTransfer(null)
      })
    return () => {
      active = false
    }
  }, [activeServer])

  // HU-25/26: what the caller may do here, to show the moderation controls.
  useEffect(() => {
    setMyPerms(null)
    setMyMutedUntil(null)
  }, [activeServer])
  useEffect(() => {
    if (!activeServer || !isRealServerId(activeServer)) return
    let active = true
    getMyServerPermissions(activeServer)
      .then((perms) => {
        if (!active) return
        setMyPerms(perms)
        setMyMutedUntil(perms.mutedUntil)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [activeServer, permsVersion])

  const channel = categories.flatMap((c) => c.channels).find((c) => c.id === activeChannel)
  // CA3/CA4: estado del compositor del canal abierto. `sendDisabled` solo cuando
  // sabemos que no puede (canSend === false); un permiso desconocido (null, p.ej.
  // una consulta que falló transitoriamente) NO deshabilita. El largo se cuenta
  // por code points sobre el texto trimeado, igual que el backend.
  // HU-60: muted by a moderator. Compared with the clock (and re-checked when the
  // mute ends, see muteClock) so the composer comes back on its own.
  const mutedByModerator = isMutedAt(myMutedUntil)
  const sendDisabled = canSend === false || mutedByModerator
  const sendDisabledMessage = mutedByModerator && myMutedUntil
    ? `Un moderador te silenció en este servidor hasta ${formatMuteEnd(myMutedUntil)}.`
    : "No tenés permiso para enviar mensajes en este canal."
  const messageLength = [...input.trim()].length
  const messageTooLong = messageLength > MESSAGE_MAX

  // Owner of the active server (derived): only the owner may initiate a transfer.
  // Recomputes whenever `servers` refreshes, so after an accepted transfer the
  // ex-owner loses the control and the new owner gains it.
  const isOwner =
    !!activeServer && servers.find((s) => s.id === activeServer)?.ownerId === user?.id

  const activeServerName = servers.find((s) => s.id === activeServer)?.name ?? ""
  const activeServerBannerUrl = servers.find((s) => s.id === activeServer)?.bannerUrl ?? null
  const activeServerIconUrl = servers.find((s) => s.id === activeServer)?.iconUrl ?? null

  // Admin of the active server: the owner always qualifies; a non-owner member
  // qualifies when the backend grants them the `administrator` permission. Gates
  // the banner config (CA2 of #95) and the role manager (CA2 of #92). Falls back
  // to owner-only when permissions couldn't be confirmed.
  const canAdministrate =
    !!activeServer &&
    isRealServerId(activeServer) &&
    (isOwner || memberPermissions.includes(ADMIN_PERMISSION))

  // Can manage roles: the backend lets anyone with MANAGE_ROLES (or ADMINISTRATOR,
  // or the owner) administer roles — a wider set than canAdministrate, which only
  // accepts the owner or ADMINISTRATOR. Gates ALL the role UI (create/edit/delete/
  // default/reorder, assign per member, view members). Per-channel overwrites
  // (HU-7) deliberately stay under canAdministrate: they live inside the
  // admin-gated "Editar canal" modal, so a manage_roles-only user cannot reach
  // them from the UI (documented limitation). Same real-server/fallback rules.
  const canManageRoles =
    !!activeServer &&
    isRealServerId(activeServer) &&
    (isOwner ||
      memberPermissions.includes(ADMIN_PERMISSION) ||
      memberPermissions.includes(MANAGE_ROLES_PERMISSION))

  // Can manage channels/categories: the backend lets anyone with MANAGE_CHANNELS
  // (or ADMINISTRATOR, or the owner) create/edit/delete channels and categories.
  const canManageChannels =
    !!activeServer &&
    isRealServerId(activeServer) &&
    (isOwner ||
      memberPermissions.includes(ADMIN_PERMISSION) ||
      memberPermissions.includes(MANAGE_CHANNELS_PERMISSION))

  // Can create invitations: the backend enforces CREATE_INVITE on
  // POST /servers/{id}/invites (the owner and ADMINISTRATOR always qualify), so
  // the UI hides "Invitar" from a real-server member who lacks it instead of
  // offering an action that would 403. Mock/example servers keep the button:
  // they have no backend permission system and the modal shows a mock notice.
  const canCreateInvite =
    !!activeServer &&
    (!isRealServerId(activeServer) ||
      isOwner ||
      memberPermissions.includes(ADMIN_PERMISSION) ||
      memberPermissions.includes(CREATE_INVITE_PERMISSION))

  // Whether the owner may offer ownership to a given member row: only the owner,
  // only on real servers, and never the owner's own row.
  const canOfferTransferTo = (memberId: string) =>
    isOwner && isRealServerId(activeServer) && memberId !== user?.id

  // HU-25/26/59: moderators see "Expulsar" / "Banear" on other members' rows and
  // the bans list. Never on yourself or the owner. The role hierarchy (CA2) is
  // only enforced by the backend, which answers 403 with a clear message.
  const canBan = isRealServerId(activeServer) && hasServerPermission(myPerms, "ban_members")
  const canKick = isRealServerId(activeServer) && hasServerPermission(myPerms, "kick_members")
  const canMute = isRealServerId(activeServer) && hasServerPermission(myPerms, MODERATE_MEMBERS_PERMISSION)
  const canDeleteReportedMessages = isRealServerId(activeServer) && hasServerPermission(myPerms, "manage_messages")
  const canModerate = canBan || canKick || canMute || canDeleteReportedMessages
  // Activity metrics of the server: `manage_server` (the owner and `administrator`
  // always qualify). Only hides the button; both backends check it again (CA3).
  const canViewMetrics = isRealServerId(activeServer) && hasServerPermission(myPerms, "manage_server")

  const refreshPendingReports = useCallback(() => {
    if (!canModerate || !activeServer) return
    getPendingReportCount(activeServer)
      .then(setPendingReports)
      .catch(() => undefined)
  }, [canModerate, activeServer])

  useEffect(() => {
    setPendingReports(0)
    if (!canModerate) return
    refreshPendingReports()
    const timer = setInterval(refreshPendingReports, REPORTS_REFRESH_MS)
    return () => clearInterval(timer)
  }, [canModerate, refreshPendingReports])

  const reportMessage = (msg: Message) => {
    if (!activeServer || !activeChannel || !msg.authorId) return
    setReportTarget({
      type: "message",
      serverId: activeServer,
      channelId: activeChannel,
      messageId: msg.id,
      userId: msg.authorId,
      name: msg.author,
      content: msg.text,
    })
  }
  // HU-4/HU-5: solo mensajes reales (canal UUID) y con autor conocido.
  const isRealMessage = (msg: Message) =>
    isRealServerId(activeServer) && UUID_RE.test(activeChannel) && !!msg.authorId && !msg.system
  const canEditMessage = (msg: Message) => isRealMessage(msg) && msg.authorId === user?.id && canSend !== false && !mutedByModerator
  const canDeleteMessage = (msg: Message) =>
    isRealMessage(msg) && (msg.authorId === user?.id || canManageMessages)

  const startEditMessage = (msg: Message) => {
    setMessageActionsTarget(null)
    setEditingMessageId(msg.id)
    setEditDraft(msg.text)
    setEditError(null)
  }
  const cancelEditMessage = () => {
    setEditingMessageId(null)
    setEditDraft("")
    setEditError(null)
  }
  const saveEditMessage = async () => {
    const id = editingMessageId
    const channelId = activeChannel
    if (!id || editBusy) return
    const text = editDraft.trim()
    const original = messagesRef.current.find((m) => m.id === id)
    if (!text) {
      setEditError("El mensaje no puede quedar vacío. Para sacarlo, eliminalo.")
      return
    }
    if (text.length > MESSAGE_MAX) {
      setEditError(`Máximo ${MESSAGE_MAX} caracteres`)
      return
    }
    if (original && original.text === text) {
      cancelEditMessage()
      return
    }
    setEditBusy(true)
    setEditError(null)
    try {
      const updated = await editMessage(channelId, id, text)
      if (activeChannelRef.current === channelId) mergeMessages([updated])
      cancelEditMessage()
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        removeMessages([id])
        cancelEditMessage()
        setBannerError("Ese mensaje ya no existe.")
      } else {
        setEditError(friendlyError(err))
      }
    } finally {
      setEditBusy(false)
    }
  }

  // Cambiar de canal descarta una edición a medio hacer.
  useEffect(() => {
    setEditingMessageId(null)
    setEditDraft("")
    setEditError(null)
    setMessageActionsTarget(null)
  }, [activeChannel])

  const askDeleteMessage = (msg: Message) => {
    setMessageActionsTarget(null)
    setDeleteError(null)
    setDeleteTarget(msg)
  }
  const confirmDeleteMessage = async () => {
    const msg = deleteTarget
    const channelId = activeChannel
    if (!msg || deleteBusy) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await deleteMessage(channelId, msg.id)
      removeMessages([msg.id])
      if (editingMessageId === msg.id) cancelEditMessage()
      setDeleteTarget(null)
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        removeMessages([msg.id])
        setDeleteTarget(null)
      } else {
        setDeleteError(friendlyError(err))
      }
    } finally {
      setDeleteBusy(false)
    }
  }

  const canReportMessage = (msg: Message) =>
    isRealServerId(activeServer) && isRealServerId(activeChannel) && !!msg.authorId && msg.authorId !== user?.id && !msg.system && !!msg.text.trim()
  const isModeratableMember = (memberId: string) =>
    memberId !== user?.id && servers.find((s) => s.id === activeServer)?.ownerId !== memberId
  const canBanMember = (memberId: string) => canBan && isModeratableMember(memberId)
  const canKickMember = (memberId: string) => canKick && isModeratableMember(memberId)
  const canMuteMember = (memberId: string) => canMute && isModeratableMember(memberId)

  // Options of a member row's "⋮" menu. Role changes will go here too.
  const memberActions = (memberId: string, memberName: string): MemberAction[] => {
    const actions: MemberAction[] = []
    if (canManageRoles) {
      actions.push({
        key: "roles",
        label: "Gestionar roles",
        icon: "shield-outline",
        onPress: () => openMemberRoles(memberId, memberName),
      })
    }
    if (canOfferTransferTo(memberId)) {
      actions.push({
        key: "transfer",
        label: "Transferir propiedad",
        icon: "swap-horizontal-outline",
        onPress: () => openTransferForMember(memberId, memberName),
      })
    }
    if (canMuteMember(memberId)) {
      if (isMutedAt(memberMutes[memberId])) {
        actions.push({
          key: "unmute",
          label: `Levantar silencio (hasta ${formatMuteEnd(memberMutes[memberId])})`,
          icon: "volume-high-outline",
          onPress: () => handleUnmute(memberId),
        })
      } else {
        actions.push({
          key: "mute",
          label: "Silenciar",
          icon: "volume-mute-outline",
          onPress: () => openMuteModal(memberId, memberName),
        })
      }
    }
    if (canKickMember(memberId)) {
      actions.push({
        key: "kick",
        label: "Expulsar",
        icon: "person-remove-outline",
        tone: "danger",
        onPress: () => openKickModal(memberId, memberName),
      })
    }
    if (canBanMember(memberId)) {
      actions.push({
        key: "ban",
        label: "Banear",
        icon: "ban-outline",
        tone: "danger",
        onPress: () => openBanModal(memberId, memberName),
      })
    }
    if (isRealServerId(activeServer) && memberId !== user?.id) {
      actions.push({
        key: "report",
        label: "Reportar",
        icon: "flag-outline",
        tone: "danger",
        onPress: () => setReportTarget({ type: "user", serverId: activeServer, userId: memberId, name: memberName }),
      })
    }
    return actions
  }

  // The recipient sees an actionable banner (accept/reject); the sender sees an
  // informational one while the transfer stays pending.
  const isPending = !!pendingTransfer && pendingTransfer.status === "pending" && !!user?.id
  const isTransferRecipient = isPending && pendingTransfer!.toUserId === user!.id
  const isTransferSender = isPending && pendingTransfer!.fromUserId === user!.id

  const canTransfer =
    transferSelectedId !== "" && transferConfirmName.trim() === activeServerName

  // Opens the transfer modal scoped to a specific member (chosen from the member
  // panel row), so the confirmation dialog knows exactly who receives ownership.
  const openTransferForMember = (memberId: string, memberName: string) => {
    setTransferSelectedId(memberId)
    setTransferTargetName(memberName)
    setTransferConfirmName("")
    setTransferError("")
    setTransferOpen(true)
  }

  const handleTransfer = async () => {
    if (!canTransfer) return
    setTransferBusy(true)
    setTransferError("")
    try {
      await startOwnershipTransfer(activeServer, transferSelectedId)
      setTransferOpen(false)
      // Surface the now-pending transfer (awaiting the recipient's acceptance)
      // via the sender-side banner, using the same GET the recipient relies on.
      const pending = await getPendingTransfer(activeServer)
      setPendingTransfer(pending)
    } catch (err) {
      setTransferError(friendlyError(err))
    } finally {
      setTransferBusy(false)
    }
  }

  const handleAcceptTransfer = async () => {
    setBannerError("")
    setTransferActionBusy(true)
    try {
      await acceptOwnershipTransfer(activeServer)
      setPendingTransfer(null)
      // Refresh so permissions update: owner_id changes, so the new owner now
      // sees the owner controls; the roster/roles reflect the new owner too.
      setPermsVersion((v) => v + 1)
      const refreshed = await getServers()
      setServers(refreshed)
      const members = await getServerMembers(activeServer)
      showRoster(activeServer, members)
    } catch (err) {
      setBannerError(friendlyError(err))
    } finally {
      setTransferActionBusy(false)
    }
  }

  const handleRejectTransfer = async () => {
    setBannerError("")
    setTransferActionBusy(true)
    try {
      await rejectOwnershipTransfer(activeServer)
      setPendingTransfer(null)
    } catch (err) {
      setBannerError(friendlyError(err))
    } finally {
      setTransferActionBusy(false)
    }
  }

  const openDeleteServer = () => {
    setDeleteSrvError("")
    setDeleteSrvOpen(true)
  }

  const handleDeleteServer = async (confirmationName: string) => {
    setDeleteSrvBusy(true)
    setDeleteSrvError("")
    try {
      await deleteServer(activeServer, confirmationName)
      const remaining = servers.filter((s) => s.id !== activeServer)
      setServers(remaining)
      setActiveServer(remaining[0]?.id ?? "")
      setDeleteSrvOpen(false)
    } catch (err) {
      setDeleteSrvError(friendlyError(err))
    } finally {
      setDeleteSrvBusy(false)
    }
  }

  // HU-4 (#95): open the server settings (banner) modal.
  const openSettings = () => {
    setSettingsError("")
    setSettingsOpen(true)
  }

  const handleSaveSettings = async (fields: {
    name?: string
    icon?: Blob | { uri: string; name: string; type: string }
    banner?: Blob | { uri: string; name: string; type: string }
  }) => {
    setSettingsBusy(true)
    setSettingsError("")
    try {
      const updated = await updateServer(activeServer, fields)
      // Reflect the new name/icon/banner for everyone in the server list (CA1).
      setServers((prev) =>
        prev.map((s) =>
          s.id === updated.id
            ? { ...s, name: updated.name, abbr: updated.abbr, iconUrl: updated.iconUrl, bannerUrl: updated.bannerUrl }
            : s,
        ),
      )
      setSettingsOpen(false)
    } catch (err) {
      // 422 = empty patch or invalid name/image; the backend persisted nothing (CA3).
      // Its Spanish detail is specific (name vs image), so surface it via friendlyError.
      if (err instanceof ApiError && err.status === 503) {
        setSettingsError("El almacenamiento de imágenes no está disponible ahora. Probá de nuevo en un rato.")
      } else {
        setSettingsError(friendlyError(err))
      }
    } finally {
      setSettingsBusy(false)
    }
  }

  // HU-5 (#92): open the role manager and load the real role list plus the
  // default role (so its deletion can be blocked, matching the backend's 409).
  const openRoles = async () => {
    setRolesOpen(true)
    setRolesError("")
    setRoleBusyId("")
    if (!isRealServerId(activeServer)) {
      setRolesList([])
      setCurrentUserRoles([])
      return
    }
    setRolesLoading(true)
    try {
      // HU-6: also load the current user's own roles so the reorder helper (CA2)
      // can compute their hierarchy level without a separate round-trip.
      const [list, defaultId, myRoles] = await Promise.all([
        getServerRoles(activeServer),
        getDefaultRoleId(activeServer),
        user?.id ? getMemberRoles(activeServer, user.id) : Promise.resolve([] as ServerRole[]),
      ])
      setRolesList(list)
      setDefaultRoleId(defaultId)
      setCurrentUserRoles(myRoles)
    } catch (err) {
      setRolesError(friendlyError(err))
      setRolesList([])
    } finally {
      setRolesLoading(false)
    }
  }

  const handleDeleteRole = async (role: ServerRole) => {
    setRoleBusyId(role.id)
    setRolesError("")
    try {
      await deleteRole(activeServer, role.id)
      // CA1: the role is gone -> drop it from the list so its members' perms
      // visibly refresh. The backend already revoked it from every member.
      setRolesList((prev) => prev.filter((r) => r.id !== role.id))
    } catch (err) {
      // CA2: 403 without admin permission. 409: default/own-admin role.
      if (err instanceof ApiError && err.status === 409) {
        setRolesError("Ese rol no se puede eliminar: es el rol por defecto o un rol de administración que tenés asignado.")
      } else {
        setRolesError(friendlyError(err))
      }
    } finally {
      setRoleBusyId("")
    }
  }

  // HU-4 (#95): set a role as the server's default role for new members.
  // Mirrors the other role handlers' in-place state update: on success the local
  // defaultRoleId is replaced (no reload), so the "Por defecto" mark and the
  // delete-disable move to the new role and the previous role becomes deletable
  // again (unless it's an admin role — RolesModal keeps that guard). On error
  // defaultRoleId is never touched, so the mark stays on the previous role.
  const handleSetDefaultRole = async (role: ServerRole) => {
    setRoleDefaultBusyId(role.id)
    setRolesError("")
    try {
      const newDefaultId = await setDefaultRole(activeServer, role.id)
      setDefaultRoleId(newDefaultId)
    } catch (err) {
      // 403: missing MANAGE_ROLES/ADMINISTRATOR, or setting a role whose
      // permissions the caller doesn't hold themselves.
      if (err instanceof ApiError && err.status === 403) {
        setRolesError("No tenés permisos para definir este rol como rol por defecto.")
      } else {
        setRolesError(friendlyError(err))
      }
    } finally {
      setRoleDefaultBusyId("")
    }
  }

  // HU-1: create a role. The backend assigns default permissions + position, so
  // we only send the name. Returns true on success so the modal can clear its
  // input. Mirrors handleDeleteRole's state update: on success the new role is
  // appended to the END of the list, no screen reload.
  const handleCreateRole = async (name: string): Promise<boolean> => {
    const trimmed = name.trim()
    setRolesError("")
    // Frontend validation before calling the API: non-empty, at most 100 chars.
    if (trimmed === "" || trimmed.length > 100) {
      setRolesError("El nombre del rol no es válido.")
      return false
    }
    setRoleCreateBusy(true)
    try {
      const created = await createRole(activeServer, trimmed)
      setRolesList((prev) => [...prev, created])
      return true
    } catch (err) {
      // CA2: 403 without permission. 409: duplicate name. 422: invalid name.
      if (err instanceof ApiError && err.status === 403) {
        setRolesError("No tenés permisos para crear roles en este servidor.")
      } else if (err instanceof ApiError && err.status === 409) {
        setRolesError("Ya existe un rol con ese nombre.")
      } else if (err instanceof ApiError && err.status === 422) {
        setRolesError("El nombre del rol no es válido.")
      } else {
        setRolesError(friendlyError(err))
      }
      return false
    } finally {
      setRoleCreateBusy(false)
    }
  }

  // HU-2: edit a role's permissions. Sends the COMPLETE desired list (the backend
  // replaces the whole mask). Returns true on success so the modal can collapse
  // the editor; false (403/409/422) keeps it open and the modal reverts its
  // toggles. Mirrors handleCreateRole/handleDeleteRole's in-place state update:
  // on 200 the updated role replaces the old one by id, so the "N permisos"
  // counter refreshes without a screen reload.
  const handleUpdateRolePermissions = async (
    role: ServerRole,
    permissions: string[],
  ): Promise<boolean> => {
    setRoleUpdateBusy(true)
    setRolesError("")
    try {
      const updated = await updateRolePermissions(activeServer, role.id, permissions)
      setRolesList((prev) => prev.map((r) => (r.id === updated.id ? updated : r)))
      return true
    } catch (err) {
      // CA3: 403 without permission or granting/removing a perm you lack.
      // CA2: 409 removing administrator from your own role. 422: invalid perm.
      if (err instanceof ApiError && err.status === 403) {
        setRolesError("No tenés permisos para modificar este rol o alguno de sus permisos.")
      } else if (err instanceof ApiError && err.status === 409) {
        setRolesError("No podés quitarle el permiso de administración a tu propio rol.")
      } else if (err instanceof ApiError && err.status === 422) {
        setRolesError("Alguno de los permisos no es válido.")
      } else {
        setRolesError(friendlyError(err))
      }
      return false
    } finally {
      setRoleUpdateBusy(false)
    }
  }

  // HU-6: the current user's own hierarchy position — the LOWEST position number
  // (= highest in the hierarchy) among their roles, EXCLUDING the default role.
  // null when they hold no non-default role. The owner is exempt (handled via
  // `isOwner` in the modal), so this is only consulted for non-owners. Mirrors
  // the backend's "own role" rule so the reorder UI can pre-disable illegal moves.
  const ownRolePosition = currentUserRoles
    .filter((r) => r.id !== defaultRoleId)
    .reduce<number | null>((min, r) => (min === null || r.position < min ? r.position : min), null)

  // HU-6: persist a new role order. Sends the COMPLETE id list in the displayed
  // order (first = position 1 = top). Mirrors the other role handlers' in-place
  // update: on 200 the modal's list is replaced with the backend's reordered
  // response (no reload). Returns true on success so the modal exits reorder
  // mode; false (403/422/other) so it reverts to the previous order.
  const handleReorderRoles = async (roleIds: string[]): Promise<boolean> => {
    setRoleReorderBusy(true)
    setRolesError("")
    try {
      const reordered = await reorderRoles(activeServer, roleIds)
      setRolesList(reordered)
      return true
    } catch (err) {
      // 403: missing MANAGE_ROLES/ADMINISTRATOR, or a hierarchy violation (moving
      // a role to/above the caller's own level). 422: the list no longer matches
      // the server's roles (changed/incomplete/duplicated).
      if (err instanceof ApiError && err.status === 403) {
        setRolesError("No podés mover roles que estén a tu nivel o por encima del tuyo, o no tenés permisos para reordenar.")
      } else if (err instanceof ApiError && err.status === 422) {
        setRolesError("La lista de roles cambió. Volvé a abrir el modal e intentá de nuevo.")
      } else {
        setRolesError(friendlyError(err))
      }
      return false
    } finally {
      setRoleReorderBusy(false)
    }
  }

  // HU-3: open the per-member role selector. Loads every server role plus the
  // member's current roles (so the boxes pre-check), mirroring openRoles. Mock
  // servers have no real roles, so the selector opens empty.
  const openMemberRoles = async (memberId: string, memberName: string) => {
    setMemberRolesOpen(true)
    setMemberRolesTarget({ id: memberId, name: memberName })
    setMemberRolesError("")
    setMemberRoleBusyId("")
    setMemberRolesList([])
    setMemberAssignedIds([])
    if (!isRealServerId(activeServer)) return
    setMemberRolesLoading(true)
    try {
      const [all, assigned] = await Promise.all([
        getServerRoles(activeServer),
        getMemberRoles(activeServer, memberId),
      ])
      setMemberRolesList(all)
      setMemberAssignedIds(assigned.map((r) => r.id))
    } catch (err) {
      setMemberRolesError(friendlyError(err))
      setMemberRolesList([])
    } finally {
      setMemberRolesLoading(false)
    }
  }

  // HU-2: open the dedicated permission editor for a role (drill-in from its
  // row). The modal seeds its own draft from the role's permissions and saves
  // through handleUpdateRolePermissions, which owns the busy/error state.
  const openRolePermissions = (role: ServerRole) => {
    setRolePermsTarget(role)
    setRolesError("")
    setRolePermsOpen(true)
  }

  // HU-8: open the read-only "ver miembros por rol" list. Loads the members that
  // have the role, mirroring openRoles/openMemberRoles. Mock servers have no real
  // roles, so the list opens empty.
  const openRoleMembers = async (role: ServerRole) => {
    setRoleMembersOpen(true)
    setRoleMembersTarget({ id: role.id, name: role.name })
    setRoleMembersError("")
    setRoleMembersList([])
    if (!isRealServerId(activeServer)) return
    setRoleMembersLoading(true)
    try {
      const members = await getRoleMembers(activeServer, role.id)
      setRoleMembersList(members)
    } catch (err) {
      setRoleMembersError(viewRoleMembersError(err))
      setRoleMembersList([])
    } finally {
      setRoleMembersLoading(false)
    }
  }

  // HU-3: assign (PUT) or remove (DELETE) a role for the open member. Returns
  // true on success so the modal keeps its optimistic checkbox; false (403/other)
  // so it reverts. Member permissions are the backend-computed union of their
  // roles, so nothing is computed here. When the modified member is the current
  // user, their flattened admin permissions are refreshed so admin-gated UI
  // (e.g. the Roles shield icon) updates without a screen reload (CA2).
  const handleToggleMemberRole = async (role: ServerRole, assign: boolean): Promise<boolean> => {
    if (!memberRolesTarget) return false
    setMemberRoleBusyId(role.id)
    setMemberRolesError("")
    try {
      if (assign) {
        await assignRoleToMember(activeServer, memberRolesTarget.id, role.id)
      } else {
        await removeRoleFromMember(activeServer, memberRolesTarget.id, role.id)
      }
      if (user?.id && memberRolesTarget.id === user.id) {
        getMemberPermissions(activeServer, user.id)
          .then(setMemberPermissions)
          .catch(() => undefined)
      }
      return true
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setMemberRolesError("No tenés permisos para asignar o quitar este rol.")
      } else {
        setMemberRolesError(friendlyError(err))
      }
      return false
    } finally {
      setMemberRoleBusyId("")
    }
  }

  // HU-7: open the per-channel permission editor for the channel being edited.
  // Loads every server role plus the channel's current overwrites (so each role's
  // three-state selectors pre-fill), mirroring openRoles/openMemberRoles. Mock
  // servers have no real channels, so the editor opens empty.
  const openChannelPerms = async () => {
    if (!editChTarget) return
    setChannelPermsTarget({ id: editChTarget.id, name: editChTarget.name })
    setChannelPermsOpen(true)
    setChannelPermsError("")
    setChannelPermsBusyId("")
    setChannelPermsList([])
    setChannelOverwrites([])
    if (!isRealServerId(activeServer)) return
    setChannelPermsLoading(true)
    try {
      const [rolesList, overwrites] = await Promise.all([
        getServerRoles(activeServer),
        getChannelOverwrites(activeServer, editChTarget.id),
      ])
      setChannelPermsList(rolesList)
      setChannelOverwrites(overwrites)
    } catch (err) {
      setChannelPermsError(friendlyError(err))
      setChannelPermsList([])
    } finally {
      setChannelPermsLoading(false)
    }
  }

  // HU-7: create/replace a role's overwrite for the open channel with the COMPLETE
  // allow/deny lists. The backend deletes the overwrite when both are empty, so
  // the local list drops the role in that case and upserts it otherwise (no
  // reload). Returns true on success so the modal collapses the editor; false
  // (403/404/422/other) so it reverts the draft to the role's loaded state.
  const handleSaveChannelOverwrite = async (
    role: ServerRole,
    allow: string[],
    deny: string[],
  ): Promise<boolean> => {
    if (!channelPermsTarget) return false
    setChannelPermsBusyId(role.id)
    setChannelPermsError("")
    try {
      await setChannelOverwrite(activeServer, channelPermsTarget.id, role.id, allow, deny)
      setChannelOverwrites((prev) => {
        const rest = prev.filter((o) => o.roleId !== role.id)
        // Both empty -> the backend deleted the overwrite; drop it locally too.
        if (allow.length === 0 && deny.length === 0) return rest
        return [...rest, { roleId: role.id, allow, deny }]
      })
      return true
    } catch (err) {
      setChannelPermsError(channelOverwriteError(err))
      return false
    } finally {
      setChannelPermsBusyId("")
    }
  }

  // HU-7: drop a role's overwrite for the open channel (back to all-inherit). On
  // success the role leaves the local overwrites list (no reload). Returns true on
  // success so the modal collapses the editor; false so it stays open.
  const handleRemoveChannelOverwrite = async (role: ServerRole): Promise<boolean> => {
    if (!channelPermsTarget) return false
    setChannelPermsBusyId(role.id)
    setChannelPermsError("")
    try {
      await deleteChannelOverwrite(activeServer, channelPermsTarget.id, role.id)
      setChannelOverwrites((prev) => prev.filter((o) => o.roleId !== role.id))
      return true
    } catch (err) {
      setChannelPermsError(channelOverwriteError(err))
      return false
    } finally {
      setChannelPermsBusyId("")
    }
  }

  // Forget a server we no longer belong to (left it, or lost access: HU-25).
  // HU-18: without membership we can't stay in its voice channels either.
  const dropServerLocally = async (serverId: string, notice?: string) => {
    if (voice.channel?.serverId === serverId) await voice.leave()
    const remaining = servers.filter((s) => s.id !== serverId)
    setServers((prev) => prev.filter((s) => s.id !== serverId))
    setActiveServer((current) => (current === serverId ? (remaining[0]?.id ?? "") : current))
    if (notice) setAccessLostNotice(notice)
  }
  // The members poll effect outlives renders: read the latest version.
  const dropServerLocallyRef = useRef(dropServerLocally)
  dropServerLocallyRef.current = dropServerLocally

  // Idempotency key for the message being sent: reused when the user manually re-sends the exact
  // same payload after an error, so the backend dedupes instead of creating a duplicate. Cleared
  // on success; a different payload discards it. `signature` captures the full semantic payload
  // (the same fields the backend dedupes on) so only an identical re-send reuses the key.
  const pendingIdempotencyKey = useRef<{ signature: string; key: string } | null>(null)

  // A key must never carry across channels: switching channels is a different message, so drop any
  // pending key when the active channel changes.
  useEffect(() => {
    pendingIdempotencyKey.current = null
  }, [activeChannel])

  const handleSend = async () => {
    const text = input.trim()
    if (!text) return
    // CA3: si ya sabemos que no puede enviar, no intentamos (el campo está
    // deshabilitado igual). CA4: bloqueamos un texto que excede el máximo,
    // contando por code points sobre el texto trimeado, igual que el backend.
    if (sendDisabled) return
    if ([...text].length > MESSAGE_MAX) {
      setBannerError(`Máximo ${MESSAGE_MAX} caracteres`)
      return
    }
    // Menciones de rol y @everyone: si ya sabemos que no tiene el permiso no se envía, y se avisa
    // (CA4); el backend lo valida igual y responde 403 si el permiso cambió.
    const roleMentionIds = extractRoleMentionIds(text, mentionRoles).slice(0, MAX_ROLE_MENTIONS)
    const everyone = hasEveryoneMention(text)
    if (canMention === false && (everyone || roleMentionIds.length > 0)) {
      setBannerError(MENTION_FORBIDDEN_MESSAGE)
      return
    }
    // "@nombre" se convierte en el id del miembro: así el backend sabe a quién se mencionó.
    const mentionIds = extractMentionIds(
      text,
      roles.flatMap((r) => r.members),
      user?.id,
    )
    // Reuse the key only for a manual re-send of the exact same payload (after an error); any
    // change discards it. The signature mirrors what the backend dedupes on (content + serverId +
    // sorted mentions + sorted role mentions + mention_everyone). The key lives until the send
    // succeeds.
    const signature = JSON.stringify({
      content: text,
      serverId: activeServer,
      mentions: [...mentionIds].sort(),
      roleMentions: [...roleMentionIds].sort(),
      mentionEveryone: everyone,
    })
    let idempotencyKey: string
    if (pendingIdempotencyKey.current && pendingIdempotencyKey.current.signature === signature) {
      idempotencyKey = pendingIdempotencyKey.current.key
    } else {
      idempotencyKey = newRequestId()
      pendingIdempotencyKey.current = { signature, key: idempotencyKey }
    }
    try {
      const msg = await sendMessage(activeChannel, text, user?.name, {
        serverId: activeServer,
        roleMentions: roleMentionIds,
        mentionEveryone: everyone,
        mentions: mentionIds,
        idempotencyKey,
      })
      // Sent: the next message starts a new idempotency key.
      pendingIdempotencyKey.current = null
      sentIds.current.add(msg.id)
      forceScrollRef.current = true
      nearBottomRef.current = true
      for (const delay of [0, 60, 200, 500]) setTimeout(() => scrollMessagesToBottom(), delay)
      setTimeout(() => {
        forceScrollRef.current = false
      }, 700)
      // Dedupe by id: the realtime messages.created echo for this same message can land
      // (via mergeMessages) before this awaited POST resolves, so a raw append would show
      // the sender's own message twice. Skip the append when the id is already present.
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]))
      setInput("")
    } catch (err) {
      // CA4: solo el 422 por largo máximo muestra ese aviso; cualquier otro 422
      // (p.ej. demasiadas menciones) va por el error general.
      if (err instanceof ApiError && err.status === 422) {
        if (isMaxLengthError(err.detail)) setBannerError(`Máximo ${MESSAGE_MAX} caracteres`)
        else setBannerError(friendlyError(err))
        return
      }
      // Suspensión: un 423 del POST activa la UI existente.
      if (err instanceof ApiError && err.status === 423) {
        setServerSuspended(activeServer, true)
        return
      }
      // HU-60: muted after we loaded the permissions. The detail ends with the
      // ISO end of the mute; keep it so the composer shows it in local time.
      if (err instanceof ApiError && err.status === 403 && typeof err.detail === "string") {
        const muted = err.detail.match(/^Un moderador te silenció en este servidor hasta (.+)\.$/)
        if (muted && isMutedAt(muted[1])) {
          setMyMutedUntil(muted[1])
          return
        }
      }
      if (
        err instanceof ApiError &&
        err.status === 403 &&
        typeof err.detail === "string" &&
        /mencion/i.test(err.detail)
      ) {
        setCanMention(false)
        setBannerError(MENTION_FORBIDDEN_MESSAGE)
        return
      }
      // CA3: perdió el permiso con el canal abierto → deshabilitar sin recargar.
      if (err instanceof ApiError && err.status === 403) {
        setCanSend(false)
        setBannerError("No tenés permiso para enviar mensajes en este canal.")
        return
      }
      setBannerError(friendlyError(err))
    }
  }

  const mentionQuery = sendDisabled || suggestionsDismissedFor === input ? null : findMentionQuery(input)
  const mentionSuggestions: MentionSuggestion[] = mentionQuery
    ? filterMentionSuggestions(
        mentionQuery.query,
        roles.flatMap((r) => r.members),
        mentionRoles,
        canMention !== false,
        user?.id,
      )
    : []
  const selectedSuggestion = Math.min(suggestionIndex, Math.max(mentionSuggestions.length - 1, 0))

  const applySuggestion = (suggestion: MentionSuggestion) => {
    if (!mentionQuery) return
    setInput(applyMentionSuggestion(input, mentionQuery.start, suggestion.label))
    setSuggestionIndex(0)
  }

  const handleComposerKeyPress = (e: any) => {
    if (mentionSuggestions.length === 0) return
    const key = e?.nativeEvent?.key
    const stop = () => e?.preventDefault?.()
    if (key === "ArrowDown") {
      stop()
      setSuggestionIndex((selectedSuggestion + 1) % mentionSuggestions.length)
    } else if (key === "ArrowUp") {
      stop()
      setSuggestionIndex((selectedSuggestion - 1 + mentionSuggestions.length) % mentionSuggestions.length)
    } else if (key === "Tab") {
      stop()
      applySuggestion(mentionSuggestions[selectedSuggestion])
    } else if (key === "Escape") {
      stop()
      setSuggestionsDismissedFor(input)
    }
  }

  const openAddModal = (mode: "create" | "join") => {
    setAddMode(mode)
    setServerName("")
    setServerIcon(null)
    setIconLabel("")
    setCreateError("")
    setJoinInput("")
    setJoinError("")
    setJoinNotice("")
    setAddModalOpen(true)
  }

  const handlePickIcon = async () => {
    setCreateError("")
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync()
    if (!permission.granted) {
      setCreateError("Necesitamos permiso para acceder a tus fotos.")
      return
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.8,
    })
    if (result.canceled) return
    const asset = result.assets[0]
    if (!asset) return

    // CA3: reject unsupported formats and oversized files before sending,
    // mirroring the backend (JPEG/PNG/WebP, max 5 MB) so the user gets instant,
    // specific feedback instead of a failed upload round-trip.
    if (Platform.OS === "web") {
      const blob = await (await fetch(asset.uri)).blob()
      if (!ICON_ALLOWED_TYPES.includes(blob.type)) {
        setCreateError(ICON_FORMAT_ERROR)
        return
      }
      if (blob.size > ICON_MAX_BYTES) {
        setCreateError(ICON_SIZE_ERROR)
        return
      }
      setServerIcon(blob)
    } else {
      const type = asset.mimeType ?? ""
      if (type !== "" && !ICON_ALLOWED_TYPES.includes(type)) {
        setCreateError(ICON_FORMAT_ERROR)
        return
      }
      if (typeof asset.fileSize === "number" && asset.fileSize > ICON_MAX_BYTES) {
        setCreateError(ICON_SIZE_ERROR)
        return
      }
      setServerIcon({
        uri: asset.uri,
        name: asset.fileName ?? "icon.jpg",
        type: asset.mimeType ?? "image/jpeg",
      })
    }
    setIconLabel(asset.fileName ?? "Ícono seleccionado")
  }

  const handleCreateServer = async () => {
    const name = serverName.trim()
    if (name === "") {
      setCreateError("Poné un nombre para el servidor.")
      return
    }
    if (name.length > SERVER_NAME_MAX) {
      setCreateError(NAME_TOO_LONG_ERROR)
      return
    }
    setCreateBusy(true)
    setCreateError("")
    try {
      const created = await createServer(name, serverIcon)
      setServers((prev) => [...prev, created])
      setActiveServer(created.id)
      setAddModalOpen(false)
    } catch (err) {
      if (err instanceof ApiError && err.status === 503) {
        setCreateError(
          "El almacenamiento de íconos no está disponible ahora. Probá de nuevo sin ícono en un rato.",
        )
      } else {
        setCreateError(friendlyError(err))
      }
    } finally {
      setCreateBusy(false)
    }
  }

  const handleJoin = async () => {
    const code = joinInput.trim().split("/").filter(Boolean).pop() ?? ""
    if (code === "") {
      setJoinError("Pegá un código o link de invitación.")
      return
    }
    setJoinBusy(true)
    setJoinError("")
    setJoinNotice("")
    try {
      const { server, joined } = await joinServer(code)
      setServers((prev) =>
        prev.some((s) => s.id === server.id) ? prev : [...prev, server],
      )
      setActiveServer(server.id)
      if (!joined) {
        setJoinNotice("Ya eras miembro de este servidor.")
      } else {
        setAddModalOpen(false)
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setJoinError("No existe una invitación con ese código.")
      } else if (err instanceof ApiError && err.status === 403) {
        setJoinError("Estás baneado de este servidor.")
      } else if (err instanceof ApiError && err.status === 410) {
        // Expired, used up or revoked. Mirrors the deep-link route's wording.
        setJoinError("Esta invitación expiró o alcanzó su límite de usos.")
      } else {
        setJoinError(friendlyError(err))
      }
    } finally {
      setJoinBusy(false)
    }
  }

  // CA4: (re)load the active invites shown in the modal.
  const refreshInvites = async (serverId: string) => {
    setInvitesLoading(true)
    setInvitesError("")
    try {
      const list = await listInvites(serverId)
      setActiveInvites(list)
    } catch (err) {
      setInvitesError(friendlyError(err))
      setActiveInvites([])
    } finally {
      setInvitesLoading(false)
    }
  }

  // Opens the invite modal. No invite is generated on open anymore (CA1): the
  // user first picks expiration/usage, then presses "Generar invitación". The
  // active-invites list (CA4) loads immediately for real servers.
  const handleGenerateInvite = () => {
    setInviteOpen(true)
    setInvite(null)
    setInviteError("")
    setCopied(false)
    setInviteExpires(null)
    setInviteMaxUses(null)
    setActiveInvites([])
    setInvitesError("")
    if (!isRealServerId(activeServer)) {
      setInviteError(MOCK_SERVER_NOTICE)
      return
    }
    refreshInvites(activeServer)
  }

  // CA1: generate an invite with the chosen expiration + usage limit.
  const handleCreateInvite = async () => {
    setInvite(null)
    setInviteError("")
    setCopied(false)
    if (!isRealServerId(activeServer)) {
      setInviteError(MOCK_SERVER_NOTICE)
      return
    }
    setInviteBusy(true)
    try {
      const result = await createInvite(activeServer, {
        expiresInSeconds: inviteExpires,
        maxUses: inviteMaxUses,
      })
      setInvite(result)
      // Reflect the new invite in the active list right away.
      refreshInvites(activeServer)
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        // 403 is either "not a member" or "lacks create_invite" — the backend's
        // detail says which, so surface it instead of assuming membership.
        setInviteError(
          typeof err.detail === "string"
            ? err.detail
            : "No tenés permiso para crear invitaciones en este servidor.",
        )
      } else if (err instanceof ApiError && err.status === 404) {
        setInviteError("El servidor ya no existe.")
      } else {
        setInviteError(friendlyError(err))
      }
    } finally {
      setInviteBusy(false)
    }
  }

  // CA4: revoke an invite, then drop it from the list.
  const handleRevokeInvite = async (inviteId: string) => {
    setInvitesError("")
    setRevokingId(inviteId)
    try {
      await revokeInvite(activeServer, inviteId)
      setActiveInvites((prev) => prev.filter((i) => i.id !== inviteId))
      // If the just-generated invite was the one revoked, clear its display too.
      setInvite((current) => (current && current.id === inviteId ? null : current))
    } catch (err) {
      setInvitesError(friendlyError(err))
    } finally {
      setRevokingId(null)
    }
  }

  const handleCopyInvite = async () => {
    if (!invite) return
    try {
      if (Platform.OS === "web" && typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(invite.url)
      } else {
        await Clipboard.setStringAsync(invite.url)
      }
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setInviteError("No pudimos copiar el link. Copialo manualmente.")
    }
  }

  // ---- Voice join (HU-17) ----------------------------------------------------

  // Voice channels don't open a message view: they ask to join, or jump to the
  // Voz tab when the user is already in that call.
  const handleChannelPress = (ch: { id: string; name: string; type: "text" | "voice" }) => {
    if (ch.type === "text") {
      setActiveChannel(ch.id)
      if (isNarrow) setMobilePane("chat")
      return
    }
    if (voice.channel?.id === ch.id && voice.status === "connected") {
      router.push("/(main)/voice")
      return
    }
    voice.clearDropNotice()
    setVoiceJoinError(
      !isRealServerId(activeServer)
        ? MOCK_SERVER_NOTICE
        : !voice.supported
          ? "La voz por ahora solo está disponible en la versión web."
          : "",
    )
    setVoiceJoinTarget({ id: ch.id, name: ch.name })
  }

  const handleJoinVoice = async () => {
    if (!voiceJoinTarget || !isRealServerId(activeServer) || !voice.supported) return
    setVoiceJoinBusy(true)
    setVoiceJoinError("")
    try {
      await voice.join({
        id: voiceJoinTarget.id,
        name: voiceJoinTarget.name,
        serverId: activeServer,
        serverName: activeServerName,
      })
      setVoiceJoinTarget(null)
      router.push("/(main)/voice")
    } catch (err) {
      setVoiceJoinError(err instanceof Error ? err.message : friendlyError(err))
    } finally {
      setVoiceJoinBusy(false)
    }
  }

  // HU-20: who sits in every voice channel of this server, live (CA2). Only
  // real servers have a backend behind them; mock mode has no voice service.
  const voiceChannelIds = isRealServerId(activeServer)
    ? categories.flatMap((c) => c.channels).filter((c) => c.type === "voice" && UUID_RE.test(c.id)).map((c) => c.id)
    : []
  const presence = useVoicePresence(
    voiceChannelIds,
    !!user && !!process.env.EXPO_PUBLIC_API_URL,
    (serverId) => {
      const name = servers.find((s) => s.id === serverId)?.name
      // voice.access_revoked doesn't say why (HU-25 ban or HU-59 kick), so the
      // notice stays neutral.
      dropServerLocally(serverId, name ? `Ya no tenés acceso a ${name}.` : "Ya no tenés acceso a un servidor.")
    },
  )

  // CA1: mensajes del canal abierto en tiempo real. Solo un canal real (UUID) de
  // un servidor real; los canales mock/ejemplo no abren socket ni consultan nada.
  const realOpenChannel =
    isRealServerId(activeServer) && UUID_RE.test(activeChannel)
      ? { id: activeChannel, serverId: activeServer }
      : null
  const { status: messagesStatus } = useChannelMessages({
    channel: realOpenChannel,
    enabled: !!user && !!process.env.EXPO_PUBLIC_API_URL,
    onMessages: mergeMessages,
    onMessagesDeleted: removeMessages,
    onLatestPage: syncLatestPage,
    onServerSuspended: (serverId) => setServerSuspended(serverId, true),
    // Banned, kicked or the server was deleted: same as voice.access_revoked, the frame doesn't
    // say why, so the notice stays neutral.
    onAccessRevoked: (serverId) => {
      const name = servers.find((s) => s.id === serverId)?.name
      void dropServerLocally(serverId, name ? `Ya no tenés acceso a ${name}.` : "Ya no tenés acceso a un servidor.")
    },
    onServerUpdated: (serverId, change) => {
      if (change === "settings") {
        getServers()
          .then((list) => {
            const fresh = list.find((s) => s.id === serverId)
            if (!fresh) return
            setServers((prev) =>
              prev.map((s) =>
                s.id === serverId ? { ...s, name: fresh.name, iconUrl: fresh.iconUrl, bannerUrl: fresh.bannerUrl } : s,
              ),
            )
          })
          .catch(() => undefined)
        return
      }
      serverCategoriesCacheRef.current.delete(serverId)
      if (serverId !== activeServerRef.current) return
      getCategories(serverId)
        .then((cats) => {
          serverCategoriesCacheRef.current.set(serverId, cats)
          if (activeServerRef.current !== serverId) return
          setCategories(cats)
          const channels = cats.flatMap((c) => c.channels)
          setActiveChannel((current) =>
            !current || channels.some((c) => c.id === current)
              ? current
              : (channels.find((c) => c.type === "text")?.id ?? ""),
          )
        })
        .catch(() => undefined)
    },
    getKnownMessageIds: () => messagesRef.current.map((m) => m.id),
  })

  // CA3: ¿puede enviar en el canal abierto? Se consulta al abrir el canal; si
  // falló por algo transitorio (no 403/423) se reintenta al reconectar el socket
  // (messagesStatus). Al cambiar de canal se resetea y se descartan las
  // respuestas que lleguen tarde de un canal anterior (permsChannelRef).
  useEffect(() => {
    // The channel must be one of the active server's: right after a switch it can still be
    // the previous server's, and /servers/{new}/channels/{old}/... is a 404.
    const real =
      isRealServerId(activeServer) && UUID_RE.test(activeChannel) && categoriesServer === activeServer
    if (!real) {
      permsChannelRef.current = ""
      setCanSend(null)
      setCanMention(null)
      setCanManageMessages(false)
      return
    }
    const channelId = activeChannel
    // Reset solo cuando cambia el canal (no en un reintento), para no pisar un
    // valor conocido ni meter una respuesta vieja en el canal nuevo.
    if (permsChannelRef.current !== channelId) {
      permsChannelRef.current = channelId
      setCanSend(null)
      setCanMention(null)
      setCanManageMessages(false)
    }
    let active = true
    const fetchPerms = () => {
      getMyChannelPermissions(activeServer, channelId)
        .then((perms) => {
          // Puede volver false->true: si recuperó el permiso, se habilita sin recargar.
          if (active && permsChannelRef.current === channelId) {
            setCanSend(perms.canSend)
            setCanMention(perms.canMentionEveryone)
            setCanManageMessages(perms.canManageMessages)
          }
        })
        .catch((err) => {
          if (!active || permsChannelRef.current !== channelId) return
          // 423: el servidor está suspendido → UI existente, NO "no tenés permiso".
          if (err instanceof ApiError && err.status === 423) setServerSuspended(activeServer, true)
          // 403: perdió el permiso → deshabilitar.
          else if (err instanceof ApiError && err.status === 403) setCanSend(false)
          // Transitorio (timeout/5xx/red): mantené el valor anterior, no lo pases a false.
        })
    }
    // Al abrir el canal y, con el canal abierto, cada 60 s (junto a la
    // reconciliación), por si recupera el permiso. Un reconnect (messagesStatus)
    // también reintenta.
    fetchPerms()
    const timer = setInterval(fetchPerms, 60_000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [activeServer, activeChannel, categoriesServer, messagesStatus])

  // The call we are in keeps using LiveKit's own events (instant mute changes,
  // "(vos)"); every other voice channel shows the presence from the service.
  const voiceRosterFor = (channelId: string): VoiceParticipant[] => {
    if (voice.status === "connected" && voice.channel?.id === channelId) return voice.participants
    return (presence[channelId] ?? []).map((p) => ({ ...p, isLocal: p.id === user?.id }))
  }

  // ---- Channel delete --------------------------------------------------------

  const openDeleteChannel = (ch: { id: string; name: string }) => {
    setDeleteChTarget(ch)
    setDeleteChError("")
    setDeleteChOpen(true)
  }

  const handleDeleteChannel = async () => {
    if (!deleteChTarget || !isRealServerId(activeServer)) return
    setDeleteChBusy(true)
    setDeleteChError("")
    try {
      await deleteChannel(activeServer, deleteChTarget.id)
      // HU-18: the room is gone for us too; don't keep a call to a dead channel.
      if (voice.channel?.id === deleteChTarget.id) await voice.leave()
      setCategories((prev) =>
        prev.map((cat) => ({
          ...cat,
          channels: cat.channels.filter((ch) => ch.id !== deleteChTarget.id),
        })),
      )
      if (activeChannel === deleteChTarget.id) {
        const firstText = categories
          .flatMap((c) => c.channels)
          .find((c) => c.id !== deleteChTarget.id && c.type === "text")
        setActiveChannel(firstText?.id ?? "")
      }
      setDeleteChOpen(false)
    } catch (err) {
      setDeleteChError(friendlyError(err))
    } finally {
      setDeleteChBusy(false)
    }
  }

  // ---- Channel edit ---------------------------------------------------------

  const openEditChannel = (ch: { id: string; name: string; topic?: string | null; categoryId?: string | null }) => {
    setEditChTarget(ch)
    setEditChName(ch.name)
    setEditChTopic(ch.topic ?? "")
    setEditChCategoryId(ch.categoryId ?? null)
    setEditChError("")
    setEditChOpen(true)
  }

  const handleEditChannel = async () => {
    if (!editChTarget || !isRealServerId(activeServer)) return
    const trimmedName = editChName.trim()
    if (!trimmedName) {
      setEditChError("El nombre no puede estar vacío.")
      return
    }
    setEditChBusy(true)
    setEditChError("")
    try {
      const data: { name?: string; topic?: string | null; category_id?: string | null } = {}
      if (trimmedName !== editChTarget.name) data.name = trimmedName
      const newTopic = editChTopic.trim() || null
      const oldTopic = editChTarget.topic ?? null
      if (newTopic !== oldTopic) data.topic = newTopic

      // category_id: only send when the user actually changed it (editChCategoryId
      // starts as "UNSET" when no change is intended — compare against the channel's
      // current categoryId).
      const oldCatId = editChTarget.categoryId ?? null
      const newCatId = editChCategoryId === "UNSET" ? oldCatId : editChCategoryId
      if (newCatId !== oldCatId) data.category_id = newCatId

      if (Object.keys(data).length === 0) {
        setEditChOpen(false)
        return
      }

      const updated = await updateChannel(activeServer, editChTarget.id, data)
      const updatedCatId = updated.category_id ?? null

      // If the category changed, move the channel between categories in local state
      if (updatedCatId !== oldCatId) {
        setCategories((prev) => {
          // Find the full channel object from state before removing it
          const existingCh = prev.flatMap((c) => c.channels).find((c) => c.id === editChTarget.id)
          // Remove from old category
          const without = prev.map((cat) => ({
            ...cat,
            channels: cat.channels.filter((ch) => ch.id !== editChTarget.id),
          }))
          // Build updated channel object
          const updatedCh = {
            ...(existingCh ?? { id: editChTarget.id, type: "text" as const }),
            name: updated.name,
            topic: updated.topic,
            categoryId: updatedCatId,
          }
          // Add to new category
          return without.map((cat) => {
            const isTarget = updatedCatId
              ? cat.id === updatedCatId
              : cat.name === "General" || cat.position === -1
            return isTarget ? { ...cat, channels: [...cat.channels, updatedCh] } : cat
          })
        })
      } else {
        setCategories((prev) =>
          prev.map((cat) => ({
            ...cat,
            channels: cat.channels.map((ch) =>
              ch.id === editChTarget.id
                ? { ...ch, name: updated.name, topic: updated.topic }
                : ch,
            ),
          })),
        )
      }
      setEditChOpen(false)
    } catch (err) {
      setEditChError(friendlyError(err))
    } finally {
      setEditChBusy(false)
    }
  }

  // ---- Channel create --------------------------------------------------------

  const openCreateChannel = (categoryId?: string | null) => {
    setCreateChName("")
    setCreateChType("text")
    setCreateChCategoryId(categoryId ?? null)
    setCreateChError("")
    setCreateChOpen(true)
  }

  const handleCreateChannel = async () => {
    if (!isRealServerId(activeServer)) return
    const trimmedName = createChName.trim()
    if (!trimmedName) {
      setCreateChError("Poné un nombre para el canal.")
      return
    }
    // Local duplicate check
    const allChannels = categories.flatMap((c) => c.channels)
    if (allChannels.some((ch) => ch.name.toLowerCase() === trimmedName.toLowerCase())) {
      setCreateChError("Ya existe un canal con ese nombre.")
      return
    }
    setCreateChBusy(true)
    setCreateChError("")
    try {
      const created = await createChannel(activeServer, { name: trimmedName, type: createChType, category_id: createChCategoryId })
      const newCh = { id: created.id, name: created.name, type: created.type, topic: created.topic, categoryId: created.category_id ?? null }
      setCategories((prev) => {
        if (prev.length === 0) {
          return [{ id: `${activeServer}:general`, name: "General", position: -1, channels: [newCh] }]
        }
        // Place in the matching category, or "General" (first) if uncategorized
        const targetCatId = createChCategoryId
        return prev.map((cat) => {
          const isTarget = targetCatId
            ? cat.id === targetCatId
            : cat.name === "General" || cat.position === -1
          return isTarget ? { ...cat, channels: [...cat.channels, newCh] } : cat
        })
      })
      if (created.type === "text") setActiveChannel(created.id)
      setCreateChOpen(false)
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setCreateChError("Ya existe un canal con ese nombre.")
      } else if (err instanceof ApiError && err.status === 403) {
        setCreateChError("No tenés permisos para crear canales.")
      } else {
        setCreateChError(friendlyError(err))
      }
    } finally {
      setCreateChBusy(false)
    }
  }

  // ---- Category CRUD --------------------------------------------------------

  const openCreateCategory = () => {
    setCatCreateName("")
    setCatCreateError("")
    setCatCreateOpen(true)
  }

  const handleCreateCategory = async () => {
    if (!isRealServerId(activeServer)) return
    const trimmedName = catCreateName.trim()
    if (!trimmedName) {
      setCatCreateError("Poné un nombre para la categoría.")
      return
    }
    setCatCreateBusy(true)
    setCatCreateError("")
    try {
      const created = await createCategory(activeServer, trimmedName)
      setCategories((prev) => [
        ...prev,
        { id: created.id, name: created.name, position: created.position, channels: [] },
      ])
      setCatCreateOpen(false)
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setCatCreateError("Ya existe una categoría con ese nombre.")
      } else if (err instanceof ApiError && err.status === 403) {
        setCatCreateError("No tenés permisos para crear categorías.")
      } else {
        setCatCreateError(friendlyError(err))
      }
    } finally {
      setCatCreateBusy(false)
    }
  }

  const openEditCategory = (cat: { id: string; name: string }) => {
    setCatEditTarget(cat)
    setCatEditName(cat.name)
    setCatEditError("")
    setCatEditOpen(true)
  }

  const handleEditCategory = async () => {
    if (!catEditTarget || !isRealServerId(activeServer)) return
    const trimmedName = catEditName.trim()
    if (!trimmedName) {
      setCatEditError("El nombre no puede estar vacío.")
      return
    }
    if (trimmedName === catEditTarget.name) {
      setCatEditOpen(false)
      return
    }
    setCatEditBusy(true)
    setCatEditError("")
    try {
      const updated = await updateCategory(activeServer, catEditTarget.id, trimmedName)
      setCategories((prev) =>
        prev.map((cat) => (cat.id === catEditTarget.id ? { ...cat, name: updated.name } : cat)),
      )
      setCatEditOpen(false)
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setCatEditError("Ya existe una categoría con ese nombre.")
      } else {
        setCatEditError(friendlyError(err))
      }
    } finally {
      setCatEditBusy(false)
    }
  }

  const openDeleteCategory = (cat: { id: string; name: string }) => {
    setCatDeleteTarget(cat)
    setCatDeleteError("")
    setCatDeleteOpen(true)
  }

  const handleDeleteCategory = async () => {
    if (!catDeleteTarget || !isRealServerId(activeServer)) return
    setCatDeleteBusy(true)
    setCatDeleteError("")
    try {
      await deleteCategory(activeServer, catDeleteTarget.id)
      // Move the category's channels to the "General" section
      setCategories((prev) => {
        const deleted = prev.find((c) => c.id === catDeleteTarget.id)
        const orphanChannels = (deleted?.channels ?? []).map((ch) => ({ ...ch, categoryId: null }))
        const without = prev.filter((c) => c.id !== catDeleteTarget.id)
        if (orphanChannels.length === 0) return without
        // Place orphans in the General section (position === -1 or name === "General")
        const hasGeneral = without.some((c) => c.name === "General" || c.position === -1)
        if (hasGeneral) {
          return without.map((c) =>
            c.name === "General" || c.position === -1
              ? { ...c, channels: [...c.channels, ...orphanChannels] }
              : c,
          )
        }
        // No General section yet — create one
        return [
          { id: `${activeServer}:general`, name: "General", position: -1, channels: orphanChannels },
          ...without,
        ]
      })
      setCatDeleteOpen(false)
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setCatDeleteError("No tenés permisos para eliminar categorías.")
      } else {
        setCatDeleteError(friendlyError(err))
      }
    } finally {
      setCatDeleteBusy(false)
    }
  }

  // ---- Channel reorder ------------------------------------------------------

  const handleMoveChannel = async (channelId: string, direction: "up" | "down") => {
    if (!isRealServerId(activeServer)) return
    const allChannels = categories.flatMap((c) => c.channels)
    const idx = allChannels.findIndex((c) => c.id === channelId)
    if (idx < 0) return
    const targetIdx = direction === "up" ? idx - 1 : idx + 1
    if (targetIdx < 0 || targetIdx >= allChannels.length) return

    // Swap locally for instant feedback
    const reordered = [...allChannels]
    ;[reordered[idx], reordered[targetIdx]] = [reordered[targetIdx], reordered[idx]]

    // Update categories with the new flat order (single category)
    setCategories((prev) => {
      const flat = prev.flatMap((c) => c.channels)
      const swapped = [...flat]
      const i = swapped.findIndex((c) => c.id === channelId)
      const ti = direction === "up" ? i - 1 : i + 1
      if (i < 0 || ti < 0 || ti >= swapped.length) return prev
      ;[swapped[i], swapped[ti]] = [swapped[ti], swapped[i]]
      // Rebuild categories preserving structure
      let cursor = 0
      return prev.map((cat) => {
        const channels = swapped.slice(cursor, cursor + cat.channels.length)
        cursor += cat.channels.length
        return { ...cat, channels }
      })
    })

    // Persist to backend
    const ids = reordered.map((c) => c.id)
    try {
      await reorderChannels(activeServer, ids)
    } catch {
      // Revert on failure by re-fetching
      const cats = await getCategories(activeServer)
      setCategories(cats)
    }
  }

  const openLeaveModal = () => {
    setLeaveError("")
    setLeaveOpen(true)
  }

  // NOTE: Leaving only works against real servers (created/joined). Mock rail
  // servers ("1".."4") are short-circuited before hitting the backend so the
  // user gets a clear notice instead of a confusing 404/422.
  const handleLeaveServer = async () => {
    setLeaveError("")
    if (!isRealServerId(activeServer)) {
      setLeaveError(MOCK_SERVER_NOTICE)
      return
    }
    // CA (HU-5): the owner can't just leave — defense in depth in case the UI
    // ever surfaces the action to an owner, so we never fire a doomed request.
    if (isOwner) {
      setLeaveError(OWNER_LEAVE_NOTICE)
      return
    }
    setLeaveBusy(true)
    try {
      await leaveServer(activeServer)
      await dropServerLocally(activeServer)
      setLeaveOpen(false)
    } catch (err) {
      // The backend rejects an owner leave with 409 -> show the same guidance.
      if (err instanceof ApiError && err.status === 409) {
        setLeaveError(OWNER_LEAVE_NOTICE)
      } else {
        setLeaveError(friendlyError(err))
      }
    } finally {
      setLeaveBusy(false)
    }
  }

  // ---- Moderation: ban (HU-25) / revoke (HU-26) ------------------------------

  const openBanModal = (memberId: string, memberName: string) => {
    setBanTarget({ id: memberId, name: memberName })
    setBanReason("")
    setBanError("")
  }

  const handleBan = async () => {
    if (!banTarget) return
    setBanBusy(true)
    setBanError("")
    try {
      await banMember(activeServer, banTarget.id, banReason)
      setBanTarget(null)
      const members = await getServerMembers(activeServer)
      showRoster(activeServer, members)
    } catch (err) {
      setBanError(friendlyError(err))
    } finally {
      setBanBusy(false)
    }
  }

  // ---- Moderation: kick (HU-59) --------------------------------------------

  const openKickModal = (memberId: string, memberName: string) => {
    setKickTarget({ id: memberId, name: memberName })
    setKickError("")
  }

  const handleKick = async () => {
    if (!kickTarget) return
    setKickBusy(true)
    setKickError("")
    try {
      await kickMember(activeServer, kickTarget.id)
      setKickTarget(null)
      const members = await getServerMembers(activeServer)
      showRoster(activeServer, members)
    } catch (err) {
      setKickError(friendlyError(err))
    } finally {
      setKickBusy(false)
    }
  }

  // ---- Moderation: temporary mute (HU-60) -----------------------------------

  const refreshMutes = useCallback(async () => {
    if (!canMute || !activeServer) {
      setMemberMutes({})
      return
    }
    try {
      setMemberMutes(await listMutes(activeServer))
    } catch {
      setMemberMutes({})
    }
  }, [canMute, activeServer])

  useEffect(() => {
    refreshMutes()
  }, [refreshMutes])

  // Our own mute ends on its own (CA2): re-render at that moment so the
  // composer comes back without a reload.
  useEffect(() => {
    if (!myMutedUntil || !isMutedAt(myMutedUntil)) return
    const wait = Math.min(Date.parse(myMutedUntil) - Date.now() + 500, 2_147_000_000)
    const timer = setTimeout(() => setMuteClock((n) => n + 1), wait)
    return () => clearTimeout(timer)
  }, [myMutedUntil])

  const openMuteModal = (memberId: string, memberName: string) => {
    setMuteTarget({ id: memberId, name: memberName })
    setMuteSeconds(MUTE_DURATIONS[2].seconds)
    setMuteReason("")
    setMuteError("")
  }

  const handleMute = async () => {
    if (!muteTarget) return
    setMuteBusy(true)
    setMuteError("")
    try {
      await muteMember(activeServer, muteTarget.id, muteSeconds, muteReason)
      setMuteTarget(null)
      await refreshMutes()
    } catch (err) {
      setMuteError(friendlyError(err))
    } finally {
      setMuteBusy(false)
    }
  }

  const handleUnmute = async (memberId: string) => {
    try {
      await unmuteMember(activeServer, memberId)
    } catch (err) {
      setBannerError(friendlyError(err))
    }
    await refreshMutes()
  }

  const refreshBans = async (serverId: string) => {
    setBansLoading(true)
    setBansError("")
    try {
      setBans(await listBans(serverId))
    } catch (err) {
      setBansError(friendlyError(err))
      setBans([])
    } finally {
      setBansLoading(false)
    }
  }

  const openBansModal = () => {
    setBans([])
    setBansOpen(true)
    refreshBans(activeServer)
  }

  const handleUnban = async (userId: string) => {
    setBansError("")
    setUnbanningId(userId)
    try {
      await unbanMember(activeServer, userId)
      setBans((prev) => prev.filter((b) => b.userId !== userId))
    } catch (err) {
      setBansError(friendlyError(err))
    } finally {
      setUnbanningId(null)
    }
  }

  // CA1: a row of selectable pills for a numeric-or-null option (expiration /
  // usage limit), matching the app's teal-accent segmented style.
  const renderInvitePills = (
    options: { label: string; value: number | null }[],
    current: number | null,
    onSelect: (value: number | null) => void,
  ) => (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 14 }}>
      {options.map((opt) => {
        const selected = current === opt.value
        return (
          <PressableScale
            key={opt.label}
            onPress={() => onSelect(opt.value)}
            pressedScale={0.96}
            hoverStyle={selected ? undefined : { backgroundColor: "rgba(255,255,255,0.08)" }}
            style={{
              paddingHorizontal: 12,
              paddingVertical: 7,
              borderRadius: 9999,
              borderWidth: 1,
              borderColor: selected ? "#37D6C0" : "rgba(255,255,255,0.13)",
              backgroundColor: selected ? "rgba(55,214,192,0.16)" : "rgba(255,255,255,0.04)",
            }}
          >
            <Text style={{ color: selected ? "#37D6C0" : "#8DA8AC", fontSize: 12.5, fontWeight: "700" }}>
              {opt.label}
            </Text>
          </PressableScale>
        )
      })}
    </View>
  )

  return (
    <View ref={rootRef} style={{ flex: 1, flexDirection: "row", paddingBottom: keyboardOverlap }}>
      {/* Server rail */}
      <View
        style={{
          display: isNarrow && mobilePane !== "channels" ? "none" : "flex",
          alignItems: "center",
          paddingTop: 8,
          paddingBottom: 8,
          gap: 8,
          width: 52,
          backgroundColor: "rgba(255,255,255,0.15)",
          borderRightWidth: 1,
          borderRightColor: "rgba(255,255,255,0.13)",
        }}
      >
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ alignItems: "center", gap: 8, paddingTop: 6, paddingHorizontal: 6 }}
        >
          {servers.map((s) => (
            <View
              key={s.id}
              {...(Platform.OS === "web"
                ? { onMouseEnter: showTooltip(s.name, serverUnread(s).level !== "all" ? levelLabel(serverUnread(s).level) : undefined), onMouseLeave: hideTooltip }
                : {})}
            >
              {activeServer === s.id && (
                <View
                  style={{ position: "absolute", backgroundColor: "#37D6C0", borderTopRightRadius: 2, borderBottomRightRadius: 2, left: -11, top: 6, bottom: 6, width: 3 }}
                />
              )}
              {s.suspended ? (
                <View
                  pointerEvents="none"
                  accessibilityLabel="Servidor suspendido"
                  style={{
                    position: "absolute",
                    right: -4,
                    bottom: -4,
                    zIndex: 2,
                    width: 16,
                    height: 16,
                    borderRadius: 9999,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: "#0A1620",
                    borderWidth: 1,
                    borderColor: "#FF7F72",
                  }}
                >
                  <Ionicons name="lock-closed" size={9} color="#FF7F72" />
                </View>
              ) : null}
              <PressableScale
                onPress={() => setActiveServer(s.id)}
                {...(isRealServerId(s.id)
                  ? {
                      onLongPress: (e: any) => openContextMenuAt(e, "server", s.id),
                      onContextMenu: (e: any) => openContextMenuAt(e, "server", s.id),
                    }
                  : {})}
                accessibilityLabel={
                  serverUnread(s).mentions > 0
                    ? `${s.name}, ${serverUnread(s).mentions} menciones sin leer`
                    : serverUnread(s).unread
                      ? `${s.name}, mensajes sin leer${serverUnread(s).muted ? ", silenciado" : ""}`
                      : serverUnread(s).muted
                        ? `${s.name}, silenciado`
                        : s.name
                }
                pressedScale={0.88}
                hoverStyle={{ borderColor: "rgba(55,214,192,0.55)" }}
                style={{
                  alignItems: "center",
                  justifyContent: "center",
                  width: 34,
                  height: 34,
                  borderRadius: 15,
                  backgroundColor: s.iconUrl
                    ? "transparent"
                    : activeServer === s.id
                      ? "#37D6C0"
                      : "rgba(255,255,255,0.10)",
                  borderWidth: 1,
                  borderColor: activeServer === s.id ? "#37D6C0" : "rgba(255,255,255,0.13)",
                  opacity: serverUnread(s).muted && activeServer !== s.id ? 0.55 : 1,
                }}
              >
                {s.iconUrl ? (
                  <Image
                    source={{ uri: s.iconUrl }}
                    style={{ width: 34, height: 34, borderRadius: 15 }}
                  />
                ) : (
                  <Text
                    style={{
                      fontWeight: "800",
                      fontSize: 12,
                      color: activeServer === s.id ? "#04211D" : "#E6F3F3",
                    }}
                  >
                    {s.abbr}
                  </Text>
                )}
                {activeServer !== s.id && serverUnread(s).unread && serverUnread(s).mentions === 0 ? (
                  // CA2: algún canal del servidor tiene mensajes sin leer. Punto blanco en la
                  // esquina superior derecha del ícono (a la izquierda lo recortaba la barra).
                  <View
                    accessibilityLabel="Mensajes sin leer"
                    style={{
                      position: "absolute",
                      right: -4,
                      top: -4,
                      width: 12,
                      height: 12,
                      borderRadius: 6,
                      backgroundColor: serverUnread(s).muted ? "#8DA8AC" : "#FFFFFF",
                      borderWidth: 2,
                      borderColor: "#37D6C0",
                    }}
                  />
                ) : null}
                {serverUnread(s).mentions > 0 ? (
                  <View
                    style={{
                      position: "absolute",
                      right: -4,
                      bottom: -4,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: "#FF7F72",
                      borderRadius: 9999,
                      minWidth: 17,
                      height: 17,
                      paddingHorizontal: 4,
                      borderWidth: 2,
                      borderColor: "rgba(255,255,255,0.15)",
                    }}
                  >
                    <Text style={{ color: "#FFFFFF", fontSize: 11, fontWeight: "800" }}>
                      {serverUnread(s).mentions >= 99 ? "99+" : serverUnread(s).mentions}
                    </Text>
                  </View>
                ) : null}
              </PressableScale>
            </View>
          ))}
          <View
            {...(Platform.OS === "web"
              ? { onMouseEnter: showTooltip("Agregar servidor"), onMouseLeave: hideTooltip }
              : {})}
          >
            <PressableScale
              onPress={() => openAddModal("create")}
              accessibilityLabel="Agregar servidor"
              pressedScale={0.88}
              hoverStyle={{ backgroundColor: "rgba(55,214,192,0.14)", borderColor: "rgba(55,214,192,0.55)" }}
              style={{
                alignItems: "center",
                justifyContent: "center",
                width: 34,
                height: 34,
                borderRadius: 15,
                backgroundColor: "rgba(255,255,255,0.10)",
                borderWidth: 1,
                borderColor: "rgba(255,255,255,0.13)",
              }}
            >
              <Text style={{ color: "#37D6C0", fontSize: 18 }}>+</Text>
            </PressableScale>
          </View>
        </ScrollView>
        {(
          <View
            {...(Platform.OS === "web"
              ? { onMouseEnter: showTooltip("Notificaciones"), onMouseLeave: hideTooltip }
              : {})}
          >
            <PressableScale
              onPress={openNotifications}
              accessibilityLabel={
                bellMentions > 0 ? `Notificaciones, ${bellMentions} menciones sin leer` : "Notificaciones"
              }
              pressedScale={0.88}
              hoverStyle={{ backgroundColor: "rgba(55,214,192,0.14)", borderColor: "rgba(55,214,192,0.55)" }}
              style={{
                alignItems: "center",
                justifyContent: "center",
                width: 34,
                height: 34,
                borderRadius: 15,
                backgroundColor: "rgba(255,255,255,0.10)",
                borderWidth: 1,
                borderColor: "rgba(255,255,255,0.13)",
              }}
            >
              <Ionicons name="notifications-outline" size={17} color="#37D6C0" />
              {bellMentions > 0 ? (
                <View
                  style={{
                    position: "absolute",
                    top: 4,
                    right: 4,
                    width: 8,
                    height: 8,
                    borderRadius: 4,
                    backgroundColor: "#FF6B6B",
                  }}
                />
              ) : null}
            </PressableScale>
          </View>
        )}
        {(
          <View
            {...(Platform.OS === "web"
              ? { onMouseEnter: showTooltip("Marcar todo como leído"), onMouseLeave: hideTooltip }
              : {})}
          >
            <PressableScale
              onPress={handleMarkAllRead}
              disabled={!hasAnyUnread}
              accessibilityLabel={
                hasAnyUnread ? "Marcar todo como leído" : "Marcar todo como leído (no hay nada sin leer)"
              }
              pressedScale={0.88}
              hoverStyle={{ backgroundColor: "rgba(55,214,192,0.14)", borderColor: "rgba(55,214,192,0.55)" }}
              style={{
                alignItems: "center",
                justifyContent: "center",
                width: 34,
                height: 34,
                borderRadius: 15,
                backgroundColor: "rgba(255,255,255,0.10)",
                borderWidth: 1,
                borderColor: "rgba(255,255,255,0.13)",
                opacity: hasAnyUnread ? 1 : 0.35,
              }}
            >
              <Ionicons name="checkmark-done-outline" size={17} color="#37D6C0" />
            </PressableScale>
          </View>
        )}
      </View>

     <Modal visible={serverMenu !== null} transparent animationType="none" onRequestClose={closeServerMenu}>
        <Pressable
          style={{ flex: 1 }}
          onPress={closeServerMenu}
          accessibilityLabel="Cerrar menú"
          {...({ onContextMenu: (e: any) => e?.preventDefault?.() } as object)}
        >
          {serverMenu ? (
            <View
              style={{
                position: "absolute",
                left: Math.max(8, Math.min(serverMenu.x, windowWidth - Math.max(serverMenu.w, 220) - 8)),
                // La altura del menú depende de cuántas opciones tenga (el de servidor completo es más largo).
                top: Math.max(8, Math.min(serverMenu.y, windowHeight - (serverMenu.full ? 600 : 240))),
                width: Math.max(serverMenu.w, 220),
                paddingVertical: 6,
                borderRadius: 10,
                backgroundColor: "#1B2630",
                borderWidth: 1,
                borderColor: "rgba(255,255,255,0.13)",
              }}
            >
              {(() => {
                const isChannel = serverMenu.kind === "channel"
                const hasUnreadHere = isChannel ? !!unread.channels[serverMenu.id] : !!unread.servers[serverMenu.id]
                // Nivel configurado para este objetivo (undefined = sin configuración propia) y el
                // que vale por herencia: un canal sin configuración sigue a su servidor.
                const ownLevel = isChannel ? prefs.channels[serverMenu.id] : prefs.servers[serverMenu.id]
                const inheritedLevel = serverLevel(prefs, isChannel ? activeServer : serverMenu.id)
                const item = (
                  label: string,
                  icon: React.ComponentProps<typeof Ionicons>["name"],
                  onPress: () => void,
                  opts: { disabled?: boolean; danger?: boolean; badge?: number; checked?: boolean } = {},
                ) => (
                  <PressableScale
                    key={label}
                    onPress={onPress}
                    disabled={opts.disabled}
                    accessibilityLabel={opts.checked ? `${label}, seleccionado` : label}
                    hoverStyle={{ backgroundColor: opts.danger ? "rgba(255,127,114,0.14)" : "rgba(55,214,192,0.12)" }}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                      opacity: opts.disabled ? 0.4 : 1,
                    }}
                  >
                    <Ionicons name={icon} size={16} color={opts.danger ? "#FF7F72" : "#37D6C0"} />
                    <Text style={{ flex: 1, color: opts.danger ? "#FF7F72" : "#E6F3F3", fontSize: 13, fontWeight: "600" }}>
                      {label}
                    </Text>
                    {opts.badge ? (
                      <View style={{ minWidth: 18, height: 18, paddingHorizontal: 5, borderRadius: 9999, alignItems: "center", justifyContent: "center", backgroundColor: "#FF7F72" }}>
                        <Text style={{ color: "#04211D", fontSize: 11, fontWeight: "800" }}>{opts.badge > 99 ? "99+" : opts.badge}</Text>
                      </View>
                    ) : null}
                    {opts.checked ? <Ionicons name="checkmark" size={16} color="#37D6C0" /> : null}
                  </PressableScale>
                )
                const separator = (key: string) => (
                  <View key={key} style={{ height: 1, marginVertical: 5, marginHorizontal: 10, backgroundColor: "rgba(255,255,255,0.10)" }} />
                )
                const full = serverMenu.full && !activeSuspended
                const run = (action: () => void) => () => {
                  closeServerMenu()
                  action()
                }
                const manageItems = full
                  ? [
                      canCreateInvite ? item("Invitar al servidor", "person-add-outline", run(handleGenerateInvite)) : null,
                      canModerate
                        ? item("Moderación", "shield-checkmark-outline", run(() => setServerReportsOpen(true)), { badge: pendingReports })
                        : null,
                      canBan ? item("Miembros baneados", "ban-outline", run(openBansModal)) : null,
                      canManageRoles ? item("Roles", "shield-outline", run(openRoles)) : null,
                      canViewMetrics ? item("Métricas del servidor", "stats-chart-outline", run(() => setServerMetricsOpen(true))) : null,
                      canAdministrate ? item("Configuración del servidor", "settings-outline", run(openSettings)) : null,
                    ].filter(Boolean)
                  : []
                const exitItems = full
                  ? [
                      !isOwner ? item("Reportar servidor", "flag-outline", run(() => setReportTarget({ type: "server", serverId: activeServer, name: activeServerName })), { danger: true }) : null,
                      item("Salir del servidor", "exit-outline", run(openLeaveModal), { danger: true }),
                      isOwner ? item("Eliminar servidor", "trash-outline", run(openDeleteServer), { danger: true }) : null,
                    ].filter(Boolean)
                  : []
                return (
                  <>
                    {item(
                      "Marcar como leído",
                      "checkmark-done-outline",
                      () => (isChannel ? handleMarkChannelRead(serverMenu.id) : handleMarkServerRead(serverMenu.id)),
                      { disabled: !hasUnreadHere },
                    )}
                    <Text
                      style={{
                        color: "#8DA8AC",
                        fontSize: 11,
                        fontWeight: "800",
                        letterSpacing: 0.5,
                        paddingHorizontal: 14,
                        paddingTop: 8,
                        paddingBottom: 2,
                      }}
                    >
                      {isChannel ? "NOTIFICACIONES DEL CANAL" : "NOTIFICACIONES DEL SERVIDOR"}
                    </Text>
                    {NOTIFICATION_LEVELS.map(({ level, label, icon }) =>
                      item(
                        label,
                        icon as React.ComponentProps<typeof Ionicons>["name"],
                        // Un servidor en "todos" es el valor por defecto: se quita la configuración.
                        // Un canal siempre guarda su elección, aunque sea "todos", para poder pisar
                        // la del servidor.
                        () => handleSetLevel(serverMenu.kind, serverMenu.id, !isChannel && level === "all" ? null : level),
                        { checked: (ownLevel ?? (isChannel ? undefined : "all")) === level },
                      ),
                    )}
                    {isChannel
                      ? item(
                          `Usar la del servidor (${levelLabel(inheritedLevel)})`,
                          "git-branch-outline",
                          () => handleSetLevel("channel", serverMenu.id, null),
                          { checked: ownLevel === undefined },
                        )
                      : null}
                    {manageItems.length > 0 ? separator("sep-manage") : null}
                    {manageItems}
                    {exitItems.length > 0 ? separator("sep-exit") : null}
                    {exitItems}
                  </>
                )
              })()}
            </View>
          ) : null}
        </Pressable>
      </Modal>

      {/* Centro de notificaciones (HU-5): menciones recientes, de la más nueva a la más vieja. */}
      <Modal visible={notifOpen} transparent animationType="fade" onRequestClose={() => setNotifOpen(false)}>
        <Pressable
          style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.55)", alignItems: "center", justifyContent: "center", padding: 16 }}
          onPress={() => setNotifOpen(false)}
          accessibilityLabel="Cerrar notificaciones"
        >
          <Pressable
            onPress={() => undefined}
            style={{
              width: "100%",
              maxWidth: 480,
              maxHeight: "80%",
              borderRadius: 14,
              backgroundColor: "#151D23",
              borderWidth: 1,
              borderColor: "rgba(255,255,255,0.13)",
              overflow: "hidden",
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 16,
                paddingVertical: 14,
                borderBottomWidth: 1,
                borderBottomColor: "rgba(255,255,255,0.13)",
              }}
            >
              <View style={{ flex: 1 }}>
                <Text style={{ color: "#E6F3F3", fontSize: 15, fontWeight: "800" }}>Notificaciones</Text>
                <Text style={{ color: "#8DA8AC", fontSize: 11, marginTop: 1 }}>
                  Menciones de los últimos {notifDays} días
                </Text>
              </View>
              <TouchableOpacity onPress={() => setNotifOpen(false)} accessibilityLabel="Cerrar" hitSlop={8}>
                <Ionicons name="close" size={20} color="#8DA8AC" />
              </TouchableOpacity>
            </View>
            {notifLoading && notifItems.length === 0 ? (
              <View style={{ padding: 32, alignItems: "center" }}>
                <ActivityIndicator color="#37D6C0" />
              </View>
            ) : notifError ? (
              <View style={{ padding: 24, alignItems: "center", gap: 10 }}>
                <Text style={{ color: "#FF9E94", fontSize: 12.5, textAlign: "center" }}>{notifError}</Text>
                <PressableScale
                  onPress={loadNotifications}
                  style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, backgroundColor: "rgba(55,214,192,0.14)" }}
                >
                  <Text style={{ color: "#37D6C0", fontSize: 12.5, fontWeight: "700" }}>Reintentar</Text>
                </PressableScale>
              </View>
            ) : notifItems.length === 0 ? (
              // CA2: sin actividad relevante reciente.
              <View style={{ padding: 32, alignItems: "center", gap: 8 }}>
                <Ionicons name="notifications-off-outline" size={30} color="#7F9DA1" />
                <Text style={{ color: "#E6F3F3", fontSize: 14, fontWeight: "700" }}>
                  No hay notificaciones para mostrar
                </Text>
                <Text style={{ color: "#8DA8AC", fontSize: 12, textAlign: "center" }}>
                  Cuando te mencionen, lo vas a ver acá durante {notifDays} días.
                </Text>
              </View>
            ) : (
              <FlatList
                data={notifItems}
                keyExtractor={(n) => n.id}
                renderItem={({ item: n }) => {
                  const channelName = notifChannelNames[n.channelId]
                  const serverName = servers.find((sv) => sv.id === n.serverId)?.name
                  const initials = n.author.split(" ").map((w) => w[0]).join("").slice(0, 2)
                  return (
                    <PressableScale
                      onPress={() => openNotification(n)}
                      accessibilityLabel={`${n.author} ${n.kind === "everyone" ? "mencionó a todos" : "te mencionó"} en ${
                        channelName ? `#${channelName}` : "un canal"
                      }`}
                      hoverStyle={{ backgroundColor: "rgba(55,214,192,0.08)" }}
                      style={{
                        flexDirection: "row",
                        gap: 10,
                        paddingHorizontal: 16,
                        paddingVertical: 12,
                        borderBottomWidth: 1,
                        borderBottomColor: "rgba(255,255,255,0.07)",
                        backgroundColor: n.unread ? "rgba(55,214,192,0.07)" : "transparent",
                      }}
                    >
                      <Avatar initials={initials} />
                      <View style={{ flex: 1, gap: 2 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          <Text style={{ flex: 1, color: "#E6F3F3", fontSize: 12.5 }} numberOfLines={1}>
                            <Text style={{ fontWeight: "700" }}>{n.author}</Text>
                            {n.kind === "everyone" ? " mencionó a todos" : " te mencionó"}
                          </Text>
                          <Text style={{ color: "#8DA8AC", fontSize: 11 }}>{timeAgo(n.createdAt)}</Text>
                          {n.unread ? (
                            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: "#37D6C0" }} />
                          ) : null}
                        </View>
                        <Text style={{ color: "#37D6C0", fontSize: 11, fontWeight: "600" }} numberOfLines={1}>
                          {channelName ? `#${channelName}` : "Canal"}
                          {serverName ? ` · ${serverName}` : ""}
                        </Text>
                        <Text style={{ color: "#B7CDD0", fontSize: 12 }} numberOfLines={2}>
                          {n.content}
                        </Text>
                      </View>
                    </PressableScale>
                  )
                }}
              />
            )}
          </Pressable>
        </Pressable>
      </Modal>

      {/* Server rail hover tooltip (web only) */}
      {Platform.OS === "web" && tooltip ? (
        <View
          pointerEvents="none"
          style={
            {
              position: "fixed",
              left: 58,
              top: tooltip.y,
              marginTop: -14,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              backgroundColor: "#04211D",
              borderWidth: 1,
              borderColor: "rgba(255,255,255,0.13)",
              zIndex: 50,
              maxWidth: 240,
            } as any
          }
        >
          <Text style={{ color: "#E6F3F3", fontSize: 12, fontWeight: "700" }} numberOfLines={1}>
            {tooltip.label}
          </Text>
          {tooltip.sub ? (
            <Text style={{ color: "#8DA8AC", fontSize: 11, marginTop: 2 }} numberOfLines={1}>
              {tooltip.sub}
            </Text>
          ) : null}
        </View>
      ) : null}

      {/* Channel sidebar (the whole "channels" pane on phones) */}
      <View
        style={{
          display: isNarrow && mobilePane !== "channels" ? "none" : "flex",
          ...(isNarrow ? { flex: 1 } : { width: 216 }),
          backgroundColor: isNarrow ? "#151D23" : "rgba(255,255,255,0.055)",
          borderRightWidth: 1,
          borderRightColor: "rgba(255,255,255,0.13)",
        }}
      >
        {/* Server name header: name on its own row so long names stay readable,
            actions on a compact row underneath. Hidden when no real server is
            selected (e.g. the user has none) so Invitar/Salir never show for an
            empty or example selection. */}
        {isRealServerId(activeServer) ? (
        <View
          style={{ paddingHorizontal: 12, paddingVertical: 12, gap: 10, borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.13)" }}
        >
          {/* HU-4 (#95): the server banner, shown to every member once set. */}
          {activeServerBannerUrl ? (
            <Image
              source={{ uri: activeServerBannerUrl }}
              style={{ width: "100%", height: 72, borderRadius: 8 }}
              resizeMode="cover"
            />
          ) : null}
          <PressableScale
            onPress={openServerMenu}
            accessibilityLabel={`Opciones del servidor ${activeServerName}`}
            hoverStyle={{ backgroundColor: "rgba(255,255,255,0.06)" }}
            style={{ borderRadius: 8, marginHorizontal: -4, paddingHorizontal: 4, paddingVertical: 2 }}
          >
            <View ref={serverNameRef} collapsable={false} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text style={{ flex: 1, color: "#E6F3F3", fontWeight: "700", fontSize: 14 }} numberOfLines={2}>
                {activeServerName}
              </Text>
              {serverLevel(prefs, activeServer) !== "all" ? (
                <Ionicons
                  name={serverLevel(prefs, activeServer) === "none" ? "notifications-off-outline" : "at-outline"}
                  size={13}
                  color="#7F9DA1"
                />
              ) : null}
              {canModerate && pendingReports > 0 && !activeSuspended ? (
                <View style={{ minWidth: 17, height: 17, paddingHorizontal: 4, borderRadius: 9999, alignItems: "center", justifyContent: "center", backgroundColor: "#FF7F72" }}>
                  <Text style={{ color: "#04211D", fontSize: 11, fontWeight: "800" }}>{pendingReports > 99 ? "99+" : pendingReports}</Text>
                </View>
              ) : null}
              <View style={{ width: 26, height: 26, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.06)" }}>
                <Ionicons name="ellipsis-horizontal" size={15} color="#C9DADC" />
              </View>
            </View>
          </PressableScale>
        </View>
        ) : null}

        <ScrollView style={{ flex: 1 }}>
          {activeSuspended ? (
            <View style={{ margin: 12, padding: 12, gap: 6, borderRadius: 10, backgroundColor: "rgba(255,127,114,0.10)", borderWidth: 1, borderColor: "rgba(255,127,114,0.35)" }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Ionicons name="lock-closed" size={13} color="#FF7F72" />
                <Text style={{ color: "#FF9E94", fontSize: 12.5, fontWeight: "700" }}>Servidor suspendido</Text>
              </View>
              <Text style={{ color: "#C9DADC", fontSize: 11.5, lineHeight: 16 }}>
                Los canales no están disponibles mientras dure la suspensión.
              </Text>
            </View>
          ) : null}
          {/* HU-4: "Crear categoría" button for admins, above the category list */}
          {canManageChannels ? (
            <PressableScale
              onPress={openCreateCategory}
              accessibilityLabel="Crear categoría"
              hoverStyle={{ backgroundColor: "rgba(255,255,255,0.08)" }}
              style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 8 }}
            >
              <Ionicons name="folder-open-outline" size={13} color="#8DA8AC" />
              <Text style={{ color: "#8DA8AC", fontSize: 11, fontWeight: "600" }}>Crear categoría</Text>
            </PressableScale>
          ) : null}
          {categories.map((cat) => {
            // A "real" category has a backend UUID id; the synthetic "General"
            // section (uncategorized channels) uses a composite id like "uuid:general".
            const isRealCategory = UUID_RE.test(cat.id)
            return (
            <View key={cat.id}>
              <View style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 4, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <Text style={{ color: "#8DA8AC", fontWeight: "700", textTransform: "uppercase", fontSize: 11, letterSpacing: 1.3 }}>
                  {cat.name}
                </Text>
                {canManageChannels ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                    {isRealCategory ? (
                      <>
                        <PressableScale
                          onPress={() => openEditCategory(cat)}
                          accessibilityLabel={`Editar categoría ${cat.name}`}
                          hoverStyle={{ backgroundColor: "rgba(255,255,255,0.12)" }}
                          style={{ padding: iconBtnPad, borderRadius: 6 }}
                        >
                          <Ionicons name="pencil-outline" size={11} color="#8DA8AC" />
                        </PressableScale>
                        <PressableScale
                          onPress={() => openDeleteCategory(cat)}
                          accessibilityLabel={`Eliminar categoría ${cat.name}`}
                          hoverStyle={{ backgroundColor: "rgba(255,127,114,0.14)" }}
                          style={{ padding: iconBtnPad, borderRadius: 6 }}
                        >
                          <Ionicons name="trash-outline" size={11} color="#FF9E94" />
                        </PressableScale>
                      </>
                    ) : null}
                    <PressableScale
                      onPress={() => openCreateChannel(isRealCategory ? cat.id : null)}
                      accessibilityLabel="Crear canal"
                      hoverStyle={{ backgroundColor: "rgba(255,255,255,0.12)" }}
                      style={{ padding: iconBtnPad, borderRadius: 6 }}
                    >
                      <Ionicons name="add" size={14} color="#8DA8AC" />
                    </PressableScale>
                  </View>
                ) : null}
              </View>
              {cat.channels.map((ch) => {
                const active = activeChannel === ch.id
                const cu = ch.type === "text" ? channelUnread(ch) : { unread: false, mentions: 0, muted: false, level: "all" as NotificationLevel }
                const inCall = ch.type === "voice" && voice.channel?.id === ch.id && voice.status !== "idle"
                const roster = voiceRosterFor(ch.id)
                return (
                  <View key={ch.id}>
                  <PressableScale
                    onPress={() => handleChannelPress(ch)}
                    {...(ch.type === "text" && isRealServerId(activeServer)
                      ? {
                          onLongPress: (e: any) => openContextMenuAt(e, "channel", ch.id),
                          onContextMenu: (e: any) => openContextMenuAt(e, "channel", ch.id),
                        }
                      : {})}
                    accessibilityLabel={
                      ch.type === "voice"
                        ? `Canal de voz ${ch.name}`
                        : `Canal ${ch.name}${
                            cu.mentions > 0
                              ? `, ${cu.mentions} menciones sin leer`
                              : cu.unread
                                ? ", mensajes sin leer"
                                : ""
                          }${cu.muted ? ", silenciado" : ""}`
                    }
                    pressedScale={1}
                    hoverStyle={active ? undefined : { backgroundColor: "rgba(255,255,255,0.05)" }}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      paddingHorizontal: 12,
                      paddingVertical: isNarrow ? 11 : 6,
                      backgroundColor: active ? "rgba(55,214,192,0.15)" : "transparent",
                      borderLeftWidth: 2,
                      borderLeftColor: active ? "#37D6C0" : "transparent",
                    }}
                  >
                    {ch.type === "voice" ? (
                      <Ionicons
                        name={inCall ? "volume-high" : "volume-medium-outline"}
                        size={12}
                        color={inCall ? "#4FD69C" : "#8DA8AC"}
                        style={{ opacity: inCall ? 1 : 0.7 }}
                      />
                    ) : (
                      <Text style={{ color: "#8DA8AC", fontWeight: "700", fontSize: 11, opacity: 0.7 }}>#</Text>
                    )}
                    <Text
                      style={{
                        flex: 1,
                        fontSize: 12,
                        color: inCall
                          ? "#4FD69C"
                          : active || (cu.unread && !cu.muted)
                            ? "#E6F3F3"
                            : cu.muted
                              ? "#7F9DA1"
                              : "#8DA8AC",
                        fontWeight: inCall || active || (cu.unread && !cu.muted) ? "700" : "400",
                      }}
                      numberOfLines={1}
                    >
                      {ch.name}
                    </Text>
                    {cu.level !== "all" ? (
                      <Ionicons
                        name={cu.muted ? "notifications-off-outline" : "at-outline"}
                        size={11}
                        color="#7F9DA1"
                      />
                    ) : null}
                    {canManageChannels && active ? (
                      <View style={{ flexDirection: "row", gap: 2 }}>
                        <PressableScale
                          onPress={() => handleMoveChannel(ch.id, "up")}
                          accessibilityLabel={`Mover canal ${ch.name} arriba`}
                          hoverStyle={{ backgroundColor: "rgba(255,255,255,0.12)" }}
                          style={{ padding: iconBtnPad, borderRadius: 6 }}
                        >
                          <Ionicons name="chevron-up" size={11} color="#8DA8AC" />
                        </PressableScale>
                        <PressableScale
                          onPress={() => handleMoveChannel(ch.id, "down")}
                          accessibilityLabel={`Mover canal ${ch.name} abajo`}
                          hoverStyle={{ backgroundColor: "rgba(255,255,255,0.12)" }}
                          style={{ padding: iconBtnPad, borderRadius: 6 }}
                        >
                          <Ionicons name="chevron-down" size={11} color="#8DA8AC" />
                        </PressableScale>
                        <PressableScale
                          onPress={() => openEditChannel(ch)}
                          accessibilityLabel={`Editar canal ${ch.name}`}
                          hoverStyle={{ backgroundColor: "rgba(255,255,255,0.12)" }}
                          style={{ padding: iconBtnPad, borderRadius: 6 }}
                        >
                          <Ionicons name="pencil-outline" size={11} color="#8DA8AC" />
                        </PressableScale>
                        <PressableScale
                          onPress={() => openDeleteChannel(ch)}
                          accessibilityLabel={`Eliminar canal ${ch.name}`}
                          hoverStyle={{ backgroundColor: "rgba(255,127,114,0.14)" }}
                          style={{ padding: iconBtnPad, borderRadius: 6 }}
                        >
                          <Ionicons name="trash-outline" size={11} color="#FF9E94" />
                        </PressableScale>
                      </View>
                    ) : null}
                    {cu.mentions > 0 ? (
                      // CA3: una mención sin leer se ve distinta de la actividad común (globito coral con
                      // la cantidad, en vez del punto blanco).
                      <View style={{ backgroundColor: "#FF7F72", borderRadius: 9999, paddingHorizontal: 6, paddingVertical: 1 }}>
                        <Text style={{ color: "#FFFFFF", fontSize: 11, fontWeight: "800" }}>
                          {cu.mentions >= 99 ? "99+" : cu.mentions}
                        </Text>
                      </View>
                    ) : cu.unread && !active ? (
                      // CA1: actividad sin leer en el canal.
                      <View
                        accessibilityLabel="Mensajes sin leer"
                        style={{
                          width: cu.muted ? 6 : 8,
                          height: cu.muted ? 6 : 8,
                          borderRadius: 4,
                          backgroundColor: cu.muted ? "#7F9DA1" : "#E6F3F3",
                        }}
                      />
                    ) : null}
                  </PressableScale>
                  {roster.map((p) => (
                    <View
                      key={p.id}
                      style={{ flexDirection: "row", alignItems: "center", gap: 7, paddingLeft: 27, paddingRight: 12, paddingVertical: isNarrow ? 5 : 3 }}
                    >
                      <View
                        style={{
                          borderRadius: 9999,
                          padding: 1,
                          borderWidth: 2,
                          borderColor: p.speaking && p.micEnabled ? "#37D6C0" : "transparent",
                        }}
                      >
                        <Avatar initials={p.avatar} uri={p.avatarUrl} size={18} />
                      </View>
                      <Text
                        style={{
                          flex: 1,
                          color: p.speaking && p.micEnabled ? "#E6F3F3" : "#8DA8AC",
                          fontSize: 11.5,
                          fontWeight: p.speaking && p.micEnabled ? "600" : "400",
                        }}
                        numberOfLines={1}
                      >
                        {p.isLocal ? `${p.name} (vos)` : p.name}
                      </Text>
                      {p.screenTrack ? <Ionicons name="desktop-outline" size={11} color="#37D6C0" /> : null}
                      {p.locallyMuted ? <Ionicons name="volume-mute" size={11} color="#F0C24B" /> : null}
                      {!p.micEnabled ? <Ionicons name="mic-off" size={11} color="#FF9E94" /> : null}
                    </View>
                  ))}
                  </View>
                )
              })}
            </View>
          )})}
        </ScrollView>

        {voice.dropNotice ? (
          <View style={{ ...NOTICE_ERROR, marginHorizontal: 10, marginBottom: 8, flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text style={{ flex: 1, color: "#FF9E94", fontSize: 11.5, lineHeight: 16 }}>{voice.dropNotice}</Text>
            <TouchableOpacity onPress={voice.clearDropNotice} accessibilityLabel="Cerrar aviso" hitSlop={8}>
              <Ionicons name="close" size={14} color="#FF9E94" />
            </TouchableOpacity>
          </View>
        ) : null}

        {/* Voice state bar: only while a call is open or opening (HU-17) */}
        {voice.status !== "idle" && voice.channel ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderTopWidth: 1,
              borderTopColor: "rgba(255,255,255,0.13)",
              backgroundColor: "rgba(255,255,255,0.10)",
            }}
          >
            <PressableScale
              onPress={() => router.push("/(main)/voice")}
              accessibilityLabel="Abrir canal de voz"
              pressedScale={0.98}
              style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}
            >
              {voice.status === "connecting" ? (
                <ActivityIndicator size="small" color="#F0C24B" />
              ) : (
                <Ionicons name="cellular" size={14} color="#4FD69C" />
              )}
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    color: voice.status === "connecting" ? "#F0C24B" : "#4FD69C",
                    fontWeight: "700",
                    fontSize: 11,
                  }}
                >
                  {voice.status === "connecting" ? "Conectando..." : "Conectado a voz"}
                </Text>
                <Text style={{ color: "#8DA8AC", fontSize: 11 }} numberOfLines={1}>
                  {voice.channel.name} / {voice.channel.serverName}
                </Text>
              </View>
            </PressableScale>
            <PressableScale
              onPress={() => voice.leave()}
              accessibilityLabel="Desconectarse del canal de voz"
              hoverStyle={{ backgroundColor: "rgba(255,127,114,0.18)" }}
              style={{ padding: isNarrow ? 10 : 6, borderRadius: 8 }}
            >
              <Ionicons name="call" size={15} color="#FF9E94" style={{ transform: [{ rotate: "135deg" }] }} />
            </PressableScale>
          </View>
        ) : null}
      </View>

      {/* Chat main (the "chat" pane on phones) */}
      <View style={{ flex: 1, display: isNarrow && mobilePane !== "chat" ? "none" : "flex" }}>
        {/* Channel header */}
        <View
          style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: isNarrow ? 10 : 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.13)" }}
        >
          {isNarrow ? (
            <TouchableOpacity
              onPress={() => setMobilePane("channels")}
              accessibilityLabel="Volver a los canales"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={{ padding: 4 }}
            >
              <Ionicons name="chevron-back" size={20} color="#E6F3F3" />
            </TouchableOpacity>
          ) : null}
          <Text style={{ color: "#E6F3F3", fontWeight: "700", fontSize: 13.5, flexShrink: 1 }} numberOfLines={1}>
            {channel ? `# ${channel.name}` : activeSuspended ? "Servidor suspendido" : activeServer ? "Sin canales" : "Inicio"}
          </Text>
          <Text style={{ color: "#8DA8AC", flex: 1, marginLeft: 8, fontSize: 11 }} numberOfLines={1}>
            {servers.find((s) => s.id === activeServer)?.name ?? ""}
          </Text>
          {activeServer && !activeSuspended ? (
          <TouchableOpacity
            onPress={() => setShowMembers((o) => !o)}
            accessibilityLabel="Mostrar u ocultar miembros"
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 8,
              backgroundColor: showMembers ? "rgba(55,214,192,0.14)" : "rgba(255,255,255,0.05)",
            }}
          >
            <Ionicons
              name={showMembers ? "people" : "people-outline"}
              size={14}
              color={showMembers ? "#37D6C0" : "#8DA8AC"}
            />
            <Text style={{ color: showMembers ? "#37D6C0" : "#8DA8AC", fontSize: 11.5, fontWeight: "600" }}>
              Miembros
            </Text>
          </TouchableOpacity>
          ) : null}
        </View>

        {/* HU-7: recipient banner — offered ownership of this server */}
        {isTransferRecipient ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
              paddingHorizontal: 16,
              paddingVertical: 12,
              backgroundColor: "rgba(55,214,192,0.12)",
              borderBottomWidth: 1,
              borderBottomColor: "rgba(55,214,192,0.30)",
            }}
          >
            <Ionicons name="swap-horizontal" size={18} color="#37D6C0" />
            <View style={{ flex: 1 }}>
              <Text style={{ color: "#E6F3F3", fontSize: 12.5, fontWeight: "700" }}>
                Te transfieren la propiedad de este servidor
              </Text>
              {bannerError ? (
                <Text style={{ color: "#FF9E94", fontSize: 11.5, marginTop: 2 }}>{bannerError}</Text>
              ) : null}
            </View>
            <PressableScale
              onPress={handleAcceptTransfer}
              disabled={transferActionBusy}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 6,
                borderRadius: 8,
                backgroundColor: "#37D6C0",
                opacity: transferActionBusy ? 0.7 : 1,
              }}
            >
              <Text style={{ color: "#04211D", fontWeight: "700", fontSize: 11.5 }}>Aceptar</Text>
            </PressableScale>
            <PressableScale
              onPress={handleRejectTransfer}
              disabled={transferActionBusy}
              hoverStyle={{ backgroundColor: "rgba(255,127,114,0.14)" }}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 6,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: "rgba(255,255,255,0.13)",
                backgroundColor: "rgba(255,255,255,0.05)",
                opacity: transferActionBusy ? 0.7 : 1,
              }}
            >
              <Text style={{ color: "#8DA8AC", fontWeight: "700", fontSize: 11.5 }}>Rechazar</Text>
            </PressableScale>
          </View>
        ) : isTransferSender ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
              paddingHorizontal: 16,
              paddingVertical: 12,
              backgroundColor: "rgba(240,194,75,0.10)",
              borderBottomWidth: 1,
              borderBottomColor: "rgba(240,194,75,0.30)",
            }}
          >
            <Ionicons name="hourglass-outline" size={18} color="#F0C24B" />
            <Text style={{ flex: 1, color: "#E6F3F3", fontSize: 12.5, fontWeight: "600" }}>
              Transferencia enviada. Queda pendiente de que la persona destinataria la acepte.
            </Text>
          </View>
        ) : null}

        {bannerError && !isTransferRecipient ? (
          <View
            style={{
              ...NOTICE_ERROR,
              marginHorizontal: 16,
              marginTop: 8,
              marginBottom: 0,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Text style={{ flex: 1, color: "#FF9E94", fontSize: 12 }}>{bannerError}</Text>
            <TouchableOpacity
              onPress={() => setBannerError("")}
              accessibilityLabel="Cerrar aviso"
              hitSlop={8}
            >
              <Ionicons name="close" size={14} color="#FF9E94" />
            </TouchableOpacity>
          </View>
        ) : null}

        {/* Messages */}
        <FlatList
          ref={messagesListRef}
          data={messages}
          onScrollToIndexFailed={(info) => {
            messagesListRef.current?.scrollToOffset({
              offset: Math.max(0, info.averageItemLength * info.index),
              animated: false,
            })
            setTimeout(() => {
              messagesListRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.1, animated: false })
            }, 150)
          }}
          keyExtractor={(m) => m.id}
          style={{ flex: 1 }}
          scrollEventThrottle={64}
          onScroll={(e) => {
            const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent
            nearBottomRef.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 120
            if (nearBottomRef.current && dividerActiveRef.current && Date.now() - dividerShownAtRef.current > 1500) {
              dividerActiveRef.current = false
              setUnreadMark(null)
            }
          }}
          onLayout={(e) => {
            listViewHeightRef.current = e.nativeEvent.layout.height
          }}
          onContentSizeChange={(_w, h) => {
            listContentHeightRef.current = h
            if (forceScrollRef.current || nearBottomRef.current) scrollMessagesToBottom()
          }}
          // HU-6 CA1: keep the reading position when older messages are prepended,
          // so the view does not jump. ListHeaderComponent renders the pager above
          // the oldest message (the list is not inverted: newest is at the bottom).
          maintainVisibleContentPosition={{ minIndexForVisible: 1 }}
          ListHeaderComponent={renderHistoryHeader()}
          contentContainerStyle={
            messages.length === 0
              ? { flexGrow: 1, justifyContent: "center", alignItems: "center", padding: 24 }
              : { padding: 16, gap: 13 }
          }
          ListEmptyComponent={
            loadingMessages || loadingChannels ? (
              // A channel's first page is loading, or a server switch is fetching its
              // channel list. During the grace period show nothing (never the "no
              // messages yet" empty state nor the previous server's messages); only
              // reveal the loader if it is genuinely slow, so a fast switch never flashes it.
              showLoader ? (
                <View style={{ alignItems: "center", gap: 10 }}>
                  <ActivityIndicator size="small" color="#37D6C0" />
                  <Text style={{ color: "#8DA8AC", fontSize: 12.5 }}>Cargando mensajes…</Text>
                </View>
              ) : null
            ) : messagesError ? (
              // The history GET failed with nothing cached to fall back on: offer a retry.
              <View style={{ alignItems: "center", gap: 10, maxWidth: 320 }}>
                <Text style={{ color: "#E6F3F3", fontSize: 15, fontWeight: "700" }}>
                  No se pudieron cargar los mensajes
                </Text>
                <Text style={{ color: "#8DA8AC", fontSize: 12.5, textAlign: "center", lineHeight: 18 }}>
                  Revisá tu conexión e intentá de nuevo.
                </Text>
                <Pressable
                  onPress={() => setReloadToken((t) => t + 1)}
                  accessibilityRole="button"
                  accessibilityLabel="Reintentar cargar los mensajes"
                  style={{
                    paddingVertical: 8,
                    paddingHorizontal: 16,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: "#37D6C0",
                  }}
                >
                  <Text style={{ color: "#37D6C0", fontSize: 13, fontWeight: "700" }}>Reintentar</Text>
                </Pressable>
              </View>
            ) : (
              <View style={{ alignItems: "center", gap: 10, maxWidth: 320 }}>
                <View
                  style={{
                    width: 52,
                    height: 52,
                    borderRadius: 9999,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: "rgba(55,214,192,0.12)",
                  }}
                >
                  <Ionicons
                    name={activeSuspended ? "lock-closed-outline" : "chatbubbles-outline"}
                    size={26}
                    color={activeSuspended ? "#FF7F72" : "#37D6C0"}
                  />
                </View>
                <Text style={{ color: "#E6F3F3", fontSize: 15, fontWeight: "700" }}>
                  {activeSuspended
                    ? "Este servidor está suspendido"
                    : activeServer
                      ? "Todavía no hay mensajes"
                      : "No tenés servidores todavía"}
                </Text>
                <Text style={{ color: "#8DA8AC", fontSize: 12.5, textAlign: "center", lineHeight: 18 }}>
                  {activeSuspended
                    ? "El staff de Discordia lo suspendió mientras revisa una denuncia. Su contenido se conserva y vas a poder volver a usarlo cuando se levante la suspensión."
                    : activeServer
                      ? `Escribí el primero en #${channel?.name ?? "este canal"} y arrancá la conversación.`
                      : "Creá uno con el botón + o unite con una invitación."}
                </Text>
              </View>
            )
          }
          renderItem={({ item: msg, index }) => {
            const authorInitials = initials(msg.author)
            // Only wire navigation when the message carries a public author id.
            // Mock messages don't, so their authors stay non-tappable for now.
            const goToAuthor = msg.authorId
              ? () => router.push(msg.authorId === user?.id ? "/(main)/profile" : `/users/${msg.authorId}`)
              : undefined
            const authorAvatarUrl = msg.authorId
              ? msg.authorId === user?.id
                ? user?.avatarUrl ?? null
                : avatarUrlById.get(msg.authorId) ?? null
              : null
            const authorBadge = msg.role
              ? { name: msg.role, color: msg.roleColor ?? "#8DA8AC" }
              : msg.authorId
                ? authorBadgeById.get(msg.authorId)
                : undefined
            const reportable = canReportMessage(msg)
            const mentionsMe =
              !!user?.id &&
              msg.authorId !== user.id &&
              (msg.mentionsEveryone === true || (msg.mentionedUserIds?.includes(user.id) ?? false))
            const showReport = reportable && Platform.OS === "web" && !isNarrow
            const editable = canEditMessage(msg)
            const deletable = canDeleteMessage(msg)
            const isEditing = editingMessageId === msg.id
            const showActions = Platform.OS === "web" && !isEditing && hoveredMessage === msg.id
            const onLongPressMessage = editable || deletable || reportable ? () => setMessageActionsTarget(msg) : undefined
            const row = (
            <Pressable
              onLongPress={isEditing ? undefined : onLongPressMessage}
              delayLongPress={350}
              accessibilityActions={reportable ? [{ name: "report", label: "Reportar mensaje" }] : undefined}
              onAccessibilityAction={(e) => {
                if (e.nativeEvent.actionName === "report") reportMessage(msg)
              }}
              {...(Platform.OS === "web"
                ? {
                    onHoverIn: () => hoverMessageIn(msg.id),
                    onHoverOut: () => hoverMessageOut(msg.id),
                  }
                : {})}
              style={{
                position: "relative",
                flexDirection: "row",
                gap: 10,
                borderRadius: 8,
                marginHorizontal: -6,
                paddingHorizontal: 6,
                paddingVertical: mentionsMe ? 4 : 0,
                borderLeftWidth: mentionsMe ? 3 : 0,
                borderLeftColor: "#37D6C0",
                backgroundColor: mentionsMe
                  ? "rgba(55,214,192,0.12)"
                  : Platform.OS === "web" && hoveredMessage === msg.id
                    ? "rgba(255,255,255,0.03)"
                    : "transparent",
              }}
              accessibilityHint={mentionsMe ? "Te mencionaron en este mensaje" : undefined}
            >
              <TouchableOpacity
                onPress={goToAuthor}
                disabled={!goToAuthor}
                accessibilityLabel={goToAuthor ? `Ver perfil de ${msg.author}` : undefined}
              >
                <Avatar initials={authorInitials} uri={authorAvatarUrl} />
              </TouchableOpacity>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, flexWrap: "wrap" }}>
                  <Text
                    onPress={goToAuthor}
                    accessibilityLabel={goToAuthor ? `Ver perfil de ${msg.author}` : undefined}
                    style={{ color: "#E6F3F3", fontWeight: "700", fontSize: 12.5 }}
                  >
                    {msg.author}
                  </Text>
                  {authorBadge ? (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, backgroundColor: `${authorBadge.color}22` }}>
                      <Text style={{ fontSize: 11, fontWeight: "800", color: authorBadge.color, textTransform: "uppercase", letterSpacing: 0.5 }}>
                        {authorBadge.name}
                      </Text>
                    </View>
                  ) : null}
                  <Text style={{ color: "#8DA8AC", fontSize: 11 }}>{msg.time}</Text>
                  {msg.edited ? <Text style={{ color: "#8DA8AC", fontSize: 11 }}>(editado)</Text> : null}
                </View>
                {isEditing ? (
                  <View style={{ marginTop: 4, gap: 6 }}>
                    <TextInput
                      value={editDraft}
                      onChangeText={(t) => {
                        setEditDraft(t)
                        if (editError) setEditError(null)
                      }}
                      autoFocus
                      multiline
                      editable={!editBusy}
                      maxLength={MESSAGE_MAX + 1}
                      accessibilityLabel="Editar mensaje"
                      onKeyPress={(e: any) => {
                        if (Platform.OS !== "web") return
                        const key = e?.nativeEvent?.key
                        if (key === "Escape") cancelEditMessage()
                        else if (key === "Enter" && !e?.nativeEvent?.shiftKey) {
                          e.preventDefault?.()
                          void saveEditMessage()
                        }
                      }}
                      style={{
                        color: "#E6F3F3",
                        fontSize: 12.5,
                        minHeight: 36,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: editError ? "#FF7F72" : "rgba(55,214,192,0.45)",
                        backgroundColor: "rgba(255,255,255,0.05)",
                        ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : {}),
                      }}
                    />
                    {editError ? <Text style={{ color: "#FF9E94", fontSize: 11 }}>{editError}</Text> : null}
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <PressableScale
                        onPress={cancelEditMessage}
                        disabled={editBusy}
                        accessibilityLabel="Cancelar edición"
                        style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, backgroundColor: "rgba(255,255,255,0.08)" }}
                      >
                        <Text style={{ color: "#E6F3F3", fontSize: 11, fontWeight: "700" }}>Cancelar</Text>
                      </PressableScale>
                      <PressableScale
                        onPress={() => void saveEditMessage()}
                        disabled={editBusy}
                        accessibilityLabel="Guardar mensaje editado"
                        style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, backgroundColor: "#37D6C0", opacity: editBusy ? 0.6 : 1 }}
                      >
                        {editBusy ? (
                          <ActivityIndicator size="small" color="#0B1822" />
                        ) : (
                          <Text style={{ color: "#0B1822", fontSize: 11, fontWeight: "800" }}>Guardar</Text>
                        )}
                      </PressableScale>
                      {Platform.OS === "web" ? (
                        <Text style={{ color: "#8DA8AC", fontSize: 11 }}>Enter para guardar · Esc para cancelar</Text>
                      ) : null}
                    </View>
                  </View>
                ) : (
                <Text style={{ color: "#E6F3F3", marginTop: 2, fontSize: 12.5 }}>
                  {msg.mentionRole ? (
                    <Text style={{ color: "#37D6C0", fontWeight: "700", backgroundColor: "rgba(55,214,192,0.17)" }}>
                      @{msg.mentionRole}
                    </Text>
                  ) : null}
                  {msg.mentionRole ? " " : ""}{msg.text}
                </Text>
                )}
                {msg.reactions ? (
                  <View style={{ flexDirection: "row", gap: 6, marginTop: 6 }}>
                    {msg.reactions.map((r) => (
                      <View
                        key={r.emoji}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          paddingHorizontal: 8,
                          paddingVertical: 1,
                          borderRadius: 9999,
                          borderWidth: 1,
                          borderColor: r.mine ? "#37D6C0" : "rgba(255,255,255,0.13)",
                          backgroundColor: r.mine ? "rgba(55,214,192,0.17)" : "rgba(255,255,255,0.10)",
                        }}
                      >
                        <Text style={{ fontSize: 11 }}>{r.emoji} </Text>
                        <Text
                          style={{ fontSize: 11, fontWeight: "700", color: r.mine ? "#37D6C0" : "#8DA8AC" }}
                        >
                          {r.count}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
              {Platform.OS === "web" && !isNarrow && !isEditing && (editable || deletable || showReport) ? (
                // Barra de acciones flotante arriba a la derecha (estilo Discord): siempre en el mismo
                // lugar sin importar el largo del renglón, con botones grandes y su propio hover para
                // que no se esconda mientras el mouse está encima.
                <View
                  {...({
                    onPointerEnter: () => hoverMessageIn(msg.id),
                    onPointerLeave: () => hoverMessageOut(msg.id),
                  } as object)}
                  pointerEvents={showActions ? "auto" : "none"}
                  style={{
                    position: "absolute",
                    top: -16,
                    right: 8,
                    zIndex: 10,
                    flexDirection: "row",
                    gap: 2,
                    padding: 3,
                    borderRadius: 9,
                    borderWidth: 1,
                    borderColor: "#1B2630",
                    backgroundColor: "#0F1D28",
                    opacity: showActions ? 1 : 0,
                    shadowColor: "#000",
                    shadowOpacity: 0.35,
                    shadowRadius: 10,
                    shadowOffset: { width: 0, height: 4 },
                  }}
                >
                  {editable ? (
                    <PressableScale
                      onPress={() => startEditMessage(msg)}
                      accessibilityLabel="Editar mensaje"
                      hoverStyle={{ backgroundColor: "rgba(55,214,192,0.16)" }}
                      style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 7 }}
                    >
                      <Ionicons name="create-outline" size={14} color="#8DE9DC" />
                      <Text style={{ color: "#8DE9DC", fontSize: 12, fontWeight: "700" }}>Editar</Text>
                    </PressableScale>
                  ) : null}
                  {deletable ? (
                    <PressableScale
                      onPress={() => askDeleteMessage(msg)}
                      accessibilityLabel="Eliminar mensaje"
                      hoverStyle={{ backgroundColor: "rgba(255,127,114,0.18)" }}
                      style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 7 }}
                    >
                      <Ionicons name="trash-outline" size={14} color="#FF9E94" />
                      <Text style={{ color: "#FF9E94", fontSize: 12, fontWeight: "700" }}>Eliminar</Text>
                    </PressableScale>
                  ) : null}
                  {showReport ? (
                    <PressableScale
                      onPress={() => reportMessage(msg)}
                      accessibilityLabel="Reportar mensaje"
                      hoverStyle={{ backgroundColor: "rgba(255,127,114,0.18)" }}
                      style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 7 }}
                    >
                      <Ionicons name="flag-outline" size={14} color="#FF9E94" />
                      <Text style={{ color: "#FF9E94", fontSize: 12, fontWeight: "700" }}>Reportar</Text>
                    </PressableScale>
                  ) : null}
                </View>
              ) : null}
            </Pressable>
            )
            const dayLabel =daySeparatorLabel(msg, index > 0 ? messages[index - 1] : undefined)
            const daySeparator = dayLabel ? (
              // Título del día: línea gris con la fecha al centro, antes del primer mensaje de cada día.
              <View
                accessibilityRole="header"
                accessibilityLabel={dayLabel}
                style={{ flexDirection: "row", alignItems: "center", gap: 10, marginTop: index > 0 ? 6 : 0, marginBottom: 13 }}
              >
                <View style={{ flex: 1, height: 1, backgroundColor: "#1B2630" }} />
                <Text style={{ color: "#8DA8AC", fontSize: 11.5, fontWeight: "600" }}>{dayLabel}</Text>
                <View style={{ flex: 1, height: 1, backgroundColor: "#1B2630" }} />
              </View>
            ) : null
            if (unreadDivider?.messageId !== msg.id) {
              if (!daySeparator) return row
              return (
                <View>
                  {daySeparator}
                  {row}
                </View>
              )
            }
            return (
              <View>
                {daySeparator}
                {/* Línea "Mensajes no leídos": desde acá hacia abajo, lo que no se había visto. */}
                <View
                  accessibilityRole="header"
                  accessibilityLabel={`${unreadDivider.count} mensaje${unreadDivider.count === 1 ? "" : "s"} no leído${unreadDivider.count === 1 ? "" : "s"}`}
                  style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 10 }}
                >
                  <View style={{ flex: 1, height: 1, backgroundColor: "rgba(255,107,107,0.55)" }} />
                  <Text style={{ color: "#FF8A80", fontSize: 11, fontWeight: "800", letterSpacing: 0.4 }}>
                    {unreadDivider.count} {unreadDivider.count === 1 ? "MENSAJE NO LEÍDO" : "MENSAJES NO LEÍDOS"}
                  </Text>
                  <View style={{ flex: 1, height: 1, backgroundColor: "rgba(255,107,107,0.55)" }} />
                </View>
                {row}
              </View>
            )
          }}
        />

        {/* Typing indicator: demo, shown only in the example server's #anuncios */}
        <View style={{ paddingHorizontal: 16, paddingBottom: 4, minHeight: 18 }}>
          {activeChannel === "anuncios" ? (
            <Text style={{ color: "#8DA8AC", fontSize: 11 }}>Mora está escribiendo…</Text>
          ) : null}
        </View>

        {/* Input */}
        <View
          style={{
            paddingHorizontal: 16,
            paddingBottom: 12,
            paddingTop: 8,
            display: activeSuspended ? "none" : "flex",
            position: "relative",
            zIndex: 20,
          }}
        >
          {/* Sugerencias al escribir "@": @everyone, roles y miembros. */}
          {mentionSuggestions.length > 0 ? (
            <View
              accessibilityRole="menu"
              style={{
                position: "absolute",
                left: 16,
                right: 16,
                bottom: "100%",
                marginBottom: -4,
                maxHeight: 260,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: "rgba(255,255,255,0.13)",
                backgroundColor: "#0E2A30",
                paddingVertical: 4,
                overflow: "hidden",
                zIndex: 30,
              }}
            >
              {mentionSuggestions.map((sg, i) => (
                <Pressable
                  key={`${sg.kind}:${sg.id}`}
                  onPress={() => applySuggestion(sg)}
                  accessibilityRole="menuitem"
                  accessibilityLabel={
                    sg.kind === "everyone"
                      ? "Mencionar a todo el servidor"
                      : sg.kind === "role"
                        ? `Mencionar al rol ${sg.label}`
                        : `Mencionar a ${sg.label}`
                  }
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: i === selectedSuggestion ? "rgba(55,214,192,0.14)" : "transparent",
                  }}
                >
                  <Text style={{ color: "#37D6C0", fontWeight: "700", fontSize: 12 }}>@</Text>
                  <Text style={{ color: "#E6F3F3", fontSize: 12, flexShrink: 1 }} numberOfLines={1}>
                    {sg.label}
                  </Text>
                  <Text style={{ color: "#8DA8AC", fontSize: 11 }}>
                    {sg.kind === "everyone" ? "Avisa a todo el canal" : sg.kind === "role" ? "Rol" : ""}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingHorizontal: 12,
              paddingVertical: 10,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: "rgba(255,255,255,0.13)",
              backgroundColor: "rgba(255,255,255,0.10)",
            }}
          >
            <TextInput
              value={input}
              onChangeText={(value) => {
                setInput(value)
                setSuggestionIndex(0)
              }}
              onKeyPress={handleComposerKeyPress}
              editable={!sendDisabled}
              placeholder={sendDisabled ? sendDisabledMessage : `Escribí en #${channel?.name ?? ""}`}
              placeholderTextColor="#7F9DA1"
              style={{ flex: 1, color: "#E6F3F3", fontSize: 12, opacity: sendDisabled ? 0.5 : 1 }}
              onSubmitEditing={() =>
                mentionSuggestions.length > 0 ? applySuggestion(mentionSuggestions[selectedSuggestion]) : handleSend()
              }
              returnKeyType="send"
            />
            <PressableScale
              onPress={handleSend}
              pressedScale={sendDisabled || messageTooLong ? 1 : 0.92}
              style={{
                paddingHorizontal: 6,
                paddingVertical: 2,
                borderRadius: 6,
                opacity: sendDisabled || messageTooLong ? 0.4 : 1,
              }}
              hoverStyle={{ backgroundColor: "rgba(55,214,192,0.12)" }}
            >
              <Text style={{ color: "#37D6C0", fontWeight: "600", fontSize: 11 }}>Enviar</Text>
            </PressableScale>
          </View>
          {/* CA3: explicación cuando no puede enviar. CA4: contador y aviso de largo. */}
          {sendDisabled || messageLength >= MESSAGE_COUNTER_FROM ? (
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                marginTop: 4,
                paddingHorizontal: 4,
                gap: 8,
              }}
            >
              <Text style={{ color: sendDisabled || messageTooLong ? "#FF9B8A" : "#8DA8AC", fontSize: 11, flexShrink: 1 }}>
                {sendDisabled
                  ? sendDisabledMessage
                  : messageTooLong
                    ? `Máximo ${MESSAGE_MAX} caracteres`
                    : ""}
              </Text>
              {!sendDisabled && messageLength >= MESSAGE_COUNTER_FROM ? (
                <Text style={{ color: messageTooLong ? "#FF6B6B" : "#8DA8AC", fontSize: 11 }}>
                  {messageLength}/{MESSAGE_MAX}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
      </View>

      {/* Members panel: a column on wide screens, a sheet over the content on
          phones (tap outside to close). */}
      {showMembers && isNarrow && !activeSuspended ? (
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => setShowMembers(false)}
          accessibilityLabel="Cerrar miembros"
          style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, backgroundColor: "rgba(3,10,14,0.6)", zIndex: 30 }}
        />
      ) : null}
      {showMembers && !activeSuspended && (
        <View
          style={
            isNarrow
              ? {
                  position: "absolute",
                  top: 0,
                  bottom: 0,
                  right: 0,
                  width: Math.min(300, windowWidth - 48),
                  zIndex: 31,
                  backgroundColor: "#0E1C26",
                  borderLeftWidth: 1,
                  borderLeftColor: "rgba(255,255,255,0.10)",
                }
              : {
                  width: 216,
                  backgroundColor: "rgba(255,255,255,0.03)",
                  borderLeftWidth: 1,
                  borderLeftColor: "rgba(255,255,255,0.10)",
                }
          }
        >
          {/* Panel header */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 14,
              paddingVertical: 13,
              borderBottomWidth: 1,
              borderBottomColor: "rgba(255,255,255,0.08)",
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text style={{ color: "#E6F3F3", fontWeight: "800", fontSize: 13 }}>Miembros</Text>
              <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 9999, backgroundColor: "rgba(255,255,255,0.06)" }}>
                <Text style={{ color: "#8DA8AC", fontSize: 11, fontWeight: "700" }}>
                  {roles.reduce((n, r) => n + r.members.length, 0)}
                </Text>
              </View>
            </View>
            <TouchableOpacity
              onPress={() => setShowMembers(false)}
              accessibilityLabel="Cerrar miembros"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={{ width: 26, height: 26, borderRadius: 8, alignItems: "center", justifyContent: "center" }}
            >
              <Ionicons name="close" size={17} color="#8DA8AC" />
            </TouchableOpacity>
          </View>

          {roles.length === 0 ? (
            <View style={{ alignItems: "center", paddingHorizontal: 20, paddingTop: 44, gap: 8 }}>
              <Ionicons name="people-outline" size={30} color="#7F9DA1" />
              <Text style={{ color: "#E6F3F3", fontSize: 13, fontWeight: "600", textAlign: "center" }}>
                Todavía no hay miembros
              </Text>
              <Text style={{ color: "#8DA8AC", fontSize: 11.5, textAlign: "center", lineHeight: 16 }}>
                Invitá a alguien para empezar a chatear.
              </Text>
            </View>
          ) : (
            <ScrollView contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 12 }}>
              {roles.map((role) => (
                <View key={role.name} style={{ marginTop: 14 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 6, marginBottom: 4 }}>
                    {role.owner ? (
                      <Ionicons name="star" size={10} color={role.color} />
                    ) : (
                      <View style={{ width: 7, height: 7, borderRadius: 9999, backgroundColor: role.color }} />
                    )}
                    <Text style={{ color: role.owner ? role.color : "#8DA8AC", fontWeight: "700", textTransform: "uppercase", fontSize: 11, letterSpacing: 1.1 }}>
                      {role.name}
                    </Text>
                    <Text style={{ color: "#7F9DA1", fontSize: 11, fontWeight: "700", marginLeft: "auto" }}>
                      {role.members.length}
                    </Text>
                  </View>
                  {role.members.map((m) => {
                    const nameColor = role.color === "#8DA8AC" ? "#E6F3F3" : role.color
                    const hovered = hoveredMember === m.id
                    return (
                      <TouchableOpacity
                        key={m.id}
                        onPress={() => router.push(m.id === user?.id ? "/(main)/profile" : `/users/${m.id}`)}
                        accessibilityLabel={`Ver perfil de ${m.name}`}
                        {...(Platform.OS === "web"
                          ? {
                              onMouseEnter: () => setHoveredMember(m.id),
                              onMouseLeave: () => setHoveredMember(null),
                            }
                          : {})}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 9,
                          paddingHorizontal: 6,
                          paddingVertical: isNarrow ? 9 : 5,
                          borderRadius: 8,
                          backgroundColor: hovered ? "rgba(255,255,255,0.05)" : "transparent",
                          opacity: m.status === "offline" ? 0.55 : 1,
                        }}
                      >
                        <View style={{ position: "relative" }}>
                          <Avatar initials={m.avatar} uri={m.avatarUrl} size={26} />
                          <StatusDot status={m.status} />
                        </View>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 5, minWidth: 0 }}>
                            <Text style={{ color: nameColor, fontWeight: "600", fontSize: 12.5, flexShrink: 1 }} numberOfLines={1}>
                              {m.name}
                            </Text>
                            {role.owner ? (
                              <Ionicons name="star" size={11} color={OWNER_COLOR} accessibilityLabel="Dueño del servidor" />
                            ) : null}
                            {(m.extraRoles ?? []).map((extra) => (
                              <View
                                key={extra}
                                style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: "rgba(255,255,255,0.06)" }}
                              >
                                <Text style={{ color: "#8DA8AC", fontSize: 9.5, fontWeight: "700" }} numberOfLines={1}>
                                  {extra}
                                </Text>
                              </View>
                            ))}
                          </View>
                          {/* HU-5 de perfil: el estado personalizado reemplaza la etiqueta de presencia. */}
                          <Text style={{ color: "#8DA8AC", fontSize: 11 }} numberOfLines={1}>
                            {m.customStatus || STATUS_LABELS[m.status]}
                          </Text>
                        </View>
                        {/* Per-member actions (HU-3 roles, HU-7 transfer, HU-25
                            ban) behind a "⋮" menu; it stops the press from opening
                            the profile. */}
                        {(() => {
                          const actions = memberActions(m.id, m.name)
                          return actions.length > 0 ? (
                            <MemberActionsMenu memberName={m.name} actions={actions} />
                          ) : null
                        })()}
                      </TouchableOpacity>
                    )
                  })}
                </View>
              ))}
            </ScrollView>
          )}
        </View>
      )}

      {/* Add server modal: create (HU-1) / join (HU-3) */}
      <ModalShell
        visible={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        title="Agregar servidor"
        subtitle="Creá tu propio espacio o unite a uno con un link de invitación."
      >
        {/* Segmented control */}
        <View
          style={{
            flexDirection: "row",
            padding: 3,
            borderRadius: 10,
            backgroundColor: "rgba(255,255,255,0.05)",
            borderWidth: 1,
            borderColor: "rgba(255,255,255,0.08)",
            marginBottom: 18,
          }}
        >
          {(["create", "join"] as const).map((mode) => {
            const active = addMode === mode
            return (
              <TouchableOpacity
                key={mode}
                onPress={() => setAddMode(mode)}
                style={{
                  flex: 1,
                  paddingVertical: 7,
                  borderRadius: 8,
                  alignItems: "center",
                  backgroundColor: active ? "rgba(55,214,192,0.16)" : "transparent",
                }}
              >
                <Text style={{ color: active ? "#37D6C0" : "#8DA8AC", fontWeight: "700", fontSize: 12.5 }}>
                  {mode === "create" ? "Crear" : "Unirse"}
                </Text>
              </TouchableOpacity>
            )
          })}
        </View>

        {addMode === "create" ? (
          <>
            {createError ? (
              <View style={NOTICE_ERROR}>
                <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{createError}</Text>
              </View>
            ) : null}
            <Text style={LABEL}>Nombre del servidor</Text>
            {/* CA2: no silent cap — let the user exceed the limit and show why,
                with a live counter aligned to the backend's max of 100. */}
            <TextInput
              value={serverName}
              onChangeText={setServerName}
              placeholder="Ej: FIUBA · IS2"
              placeholderTextColor="#7F9DA1"
              style={[FIELD, { marginBottom: 6 }]}
            />
            <Text
              style={{
                color: serverName.trim().length > SERVER_NAME_MAX ? "#FF9E94" : "#7F9DA1",
                fontSize: 11,
                textAlign: "right",
                marginBottom: 16,
              }}
            >
              {serverName.trim().length > SERVER_NAME_MAX
                ? NAME_TOO_LONG_ERROR
                : `${serverName.trim().length}/${SERVER_NAME_MAX}`}
            </Text>
            <Text style={LABEL}>Ícono</Text>
            <TouchableOpacity
              onPress={handlePickIcon}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
                borderRadius: 10,
                paddingHorizontal: 12,
                paddingVertical: 10,
                borderWidth: 1,
                borderStyle: "dashed",
                borderColor: "rgba(255,255,255,0.16)",
                backgroundColor: "rgba(255,255,255,0.04)",
              }}
            >
              <View style={{ width: 30, height: 30, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(55,214,192,0.14)" }}>
                <Text style={{ color: "#37D6C0", fontSize: 16 }}>＋</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ color: "#E6F3F3", fontSize: 12.5, fontWeight: "600" }} numberOfLines={1}>
                  {iconLabel || "Subir una imagen"}
                </Text>
                <Text style={{ color: "#7F9DA1", fontSize: 11 }}>Opcional · PNG o JPG</Text>
              </View>
              {iconLabel ? (
                <TouchableOpacity
                  onPress={() => { setServerIcon(null); setIconLabel("") }}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Text style={{ color: "#8DA8AC", fontSize: 11, fontWeight: "600" }}>Quitar</Text>
                </TouchableOpacity>
              ) : null}
            </TouchableOpacity>
            <PressableScale
              onPress={handleCreateServer}
              disabled={createBusy || serverName.trim().length > SERVER_NAME_MAX}
              style={[
                PRIMARY_BTN,
                {
                  marginTop: 18,
                  opacity: createBusy || serverName.trim().length > SERVER_NAME_MAX ? 0.7 : 1,
                },
              ]}
            >
              {createBusy ? <ActivityIndicator color="#04211D" /> : <Text style={PRIMARY_TXT}>Crear servidor</Text>}
            </PressableScale>
          </>
        ) : (
          <>
            {joinError ? (
              <View style={NOTICE_ERROR}>
                <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{joinError}</Text>
              </View>
            ) : null}
            {joinNotice ? (
              <View style={NOTICE_OK}>
                <Text style={{ color: "#37D6C0", fontSize: 12.5 }}>{joinNotice}</Text>
              </View>
            ) : null}
            <Text style={LABEL}>Código o link de invitación</Text>
            <TextInput
              value={joinInput}
              onChangeText={setJoinInput}
              placeholder="Ej: discordia.app/invite/abc123"
              placeholderTextColor="#7F9DA1"
              autoCapitalize="none"
              style={[FIELD, { marginBottom: 18 }]}
            />
            <PressableScale
              onPress={handleJoin}
              disabled={joinBusy}
              style={[PRIMARY_BTN, { opacity: joinBusy ? 0.7 : 1 }]}
            >
              {joinBusy ? <ActivityIndicator color="#04211D" /> : <Text style={PRIMARY_TXT}>Unirse</Text>}
            </PressableScale>
          </>
        )}
      </ModalShell>

      {/* Invite panel (HU-2) */}
      <ModalShell
        visible={inviteOpen}
        onClose={() => setInviteOpen(false)}
        title="Invitar al servidor"
        subtitle={`Compartí este link para sumar gente a ${servers.find((s) => s.id === activeServer)?.name ?? "este servidor"}.`}
      >
        {!isRealServerId(activeServer) ? (
          <View style={NOTICE_ERROR}>
            <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{inviteError || MOCK_SERVER_NOTICE}</Text>
          </View>
        ) : (
          <ScrollView style={{ maxHeight: 460 }} showsVerticalScrollIndicator={false}>
            {/* CA1: configurable expiration + usage limit */}
            <Text style={LABEL}>Expiración</Text>
            {renderInvitePills(INVITE_EXPIRY_OPTIONS, inviteExpires, setInviteExpires)}
            <Text style={LABEL}>Usos máximos</Text>
            {renderInvitePills(INVITE_MAX_USES_OPTIONS, inviteMaxUses, setInviteMaxUses)}

            <PressableScale
              onPress={handleCreateInvite}
              disabled={inviteBusy}
              style={[PRIMARY_BTN, { marginBottom: 14, opacity: inviteBusy ? 0.7 : 1 }]}
            >
              {inviteBusy ? (
                <ActivityIndicator color="#04211D" />
              ) : (
                <Text style={PRIMARY_TXT}>{invite ? "Generar otra" : "Generar invitación"}</Text>
              )}
            </PressableScale>

            {inviteError ? (
              <View style={NOTICE_ERROR}>
                <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{inviteError}</Text>
              </View>
            ) : null}

            {invite ? (
              <>
                <Text style={LABEL}>Link de invitación</Text>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    borderRadius: 10,
                    paddingLeft: 12,
                    paddingRight: 6,
                    paddingVertical: 5,
                    backgroundColor: "rgba(255,255,255,0.06)",
                    borderWidth: 1,
                    borderColor: "rgba(255,255,255,0.10)",
                    marginBottom: 8,
                  }}
                >
                  <Text
                    selectable
                    numberOfLines={1}
                    style={{ flex: 1, color: "#E6F3F3", fontSize: 13 }}
                  >
                    {invite.url}
                  </Text>
                  <PressableScale
                    onPress={handleCopyInvite}
                    hitSlop={8}
                    accessibilityLabel="Copiar link de invitación"
                    style={{
                      marginLeft: 8,
                      width: 32,
                      height: 32,
                      borderRadius: 8,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: "rgba(255,255,255,0.06)",
                    }}
                  >
                    <Ionicons
                      name={copied ? "checkmark" : "copy-outline"}
                      size={16}
                      color={copied ? "#4FD69C" : "#8DA8AC"}
                    />
                  </PressableScale>
                </View>
                <Text style={{ color: "#8DA8AC", fontSize: 11.5, marginBottom: 12 }}>
                  {`${formatInviteExpiry(invite.expiresAt)} · ${
                    invite.maxUses == null ? "usos ilimitados" : `hasta ${invite.maxUses} usos`
                  }`}
                </Text>
                <PressableScale onPress={handleCopyInvite} style={PRIMARY_BTN}>
                  <Text style={PRIMARY_TXT}>{copied ? "¡Copiado!" : "Copiar link"}</Text>
                </PressableScale>
              </>
            ) : null}

            {/* CA4: active invites with revoke */}
            <View
              style={{
                marginTop: 18,
                paddingTop: 16,
                borderTopWidth: 1,
                borderTopColor: "rgba(255,255,255,0.08)",
              }}
            >
              <Text style={LABEL}>Invitaciones activas</Text>
              {invitesLoading ? (
                <View style={{ paddingVertical: 16, alignItems: "center" }}>
                  <ActivityIndicator color="#37D6C0" />
                </View>
              ) : invitesError ? (
                <View style={NOTICE_ERROR}>
                  <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{invitesError}</Text>
                </View>
              ) : activeInvites.length === 0 ? (
                <Text style={{ color: "#8DA8AC", fontSize: 12, lineHeight: 17 }}>
                  Todavía no hay invitaciones activas.
                </Text>
              ) : (
                activeInvites.map((inv) => (
                  <View
                    key={inv.id}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      paddingHorizontal: 10,
                      paddingVertical: 9,
                      borderRadius: 10,
                      marginBottom: 6,
                      borderWidth: 1,
                      borderColor: "rgba(255,255,255,0.10)",
                      backgroundColor: "rgba(255,255,255,0.04)",
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={{ color: "#E6F3F3", fontSize: 12.5, fontWeight: "700" }} numberOfLines={1}>
                        {inv.code}
                      </Text>
                      <Text style={{ color: "#8DA8AC", fontSize: 11 }} numberOfLines={1}>
                        {`${formatInviteUses(inv)} · ${formatInviteExpiry(inv.expiresAt)}`}
                      </Text>
                    </View>
                    <PressableScale
                      onPress={() => handleRevokeInvite(inv.id)}
                      disabled={revokingId === inv.id}
                      accessibilityLabel={`Revocar invitación ${inv.code}`}
                      hoverStyle={{ backgroundColor: "rgba(255,127,114,0.14)" }}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 5,
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 8,
                        backgroundColor: "rgba(255,127,114,0.10)",
                        opacity: revokingId === inv.id ? 0.6 : 1,
                      }}
                    >
                      {revokingId === inv.id ? (
                        <ActivityIndicator color="#FF9E94" size="small" />
                      ) : (
                        <>
                          <Ionicons name="trash-outline" size={13} color="#FF9E94" />
                          <Text style={{ color: "#FF9E94", fontSize: 11.5, fontWeight: "700" }}>Revocar</Text>
                        </>
                      )}
                    </PressableScale>
                  </View>
                ))
              )}
            </View>
          </ScrollView>
        )}
      </ModalShell>

      {/* Join-voice confirmation (HU-17) */}
      <ModalShell
        visible={voiceJoinTarget !== null}
        onClose={() => {
          if (!voiceJoinBusy) setVoiceJoinTarget(null)
        }}
        title="Unirte al canal de voz"
      >
        <Text style={{ color: "#8DA8AC", fontSize: 13, lineHeight: 19, marginBottom: 18 }}>
          Vas a entrar a{" "}
          <Text style={{ color: "#E6F3F3", fontWeight: "700" }}>{voiceJoinTarget?.name ?? "este canal"}</Text>
          {activeServerName ? ` en ${activeServerName}` : ""}. Tu micrófono se va a activar y los demás te
          van a escuchar.
          {voice.channel && voice.status !== "idle" && voice.channel.id !== voiceJoinTarget?.id ? (
            <Text>
              {" "}Te vas a desconectar de{" "}
              <Text style={{ color: "#E6F3F3", fontWeight: "700" }}>{voice.channel.name}</Text>.
            </Text>
          ) : null}
        </Text>

        {voiceJoinError ? (
          <View style={NOTICE_ERROR}>
            <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{voiceJoinError}</Text>
          </View>
        ) : null}

        <View style={{ flexDirection: "row", gap: 8 }}>
          <PressableScale
            onPress={() => setVoiceJoinTarget(null)}
            disabled={voiceJoinBusy}
            hoverStyle={{ backgroundColor: "rgba(255,255,255,0.10)" }}
            style={{
              flex: 1,
              borderRadius: 10,
              paddingVertical: 12,
              alignItems: "center",
              borderWidth: 1,
              borderColor: "rgba(255,255,255,0.10)",
              backgroundColor: "rgba(255,255,255,0.06)",
            }}
          >
            <Text style={{ color: "#E6F3F3", fontWeight: "700", fontSize: 14 }}>Cancelar</Text>
          </PressableScale>
          <PressableScale
            onPress={handleJoinVoice}
            disabled={voiceJoinBusy || !isRealServerId(activeServer) || !voice.supported}
            hoverStyle={{ backgroundColor: "#2BC4AF" }}
            style={{
              ...PRIMARY_BTN,
              flex: 1,
              width: undefined,
              flexDirection: "row",
              justifyContent: "center",
              gap: 8,
              opacity: voiceJoinBusy || !isRealServerId(activeServer) || !voice.supported ? 0.6 : 1,
            }}
          >
            {voiceJoinBusy ? <ActivityIndicator size="small" color="#04211D" /> : null}
            <Text style={PRIMARY_TXT}>{voiceJoinBusy ? "Conectando" : "Unirme"}</Text>
          </PressableScale>
        </View>
      </ModalShell>

      {/* Delete-channel confirmation */}
      <ModalShell
        visible={deleteChOpen}
        onClose={() => setDeleteChOpen(false)}
        title="Eliminar canal"
      >
        <Text style={{ color: "#8DA8AC", fontSize: 13, lineHeight: 19, marginBottom: 18 }}>
          ¿Seguro que querés eliminar{" "}
          <Text style={{ color: "#E6F3F3", fontWeight: "700" }}>
            #{deleteChTarget?.name ?? "este canal"}
          </Text>
          ? Se perderá todo su historial de mensajes de forma permanente.
        </Text>

        {deleteChError ? (
          <View style={NOTICE_ERROR}>
            <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{deleteChError}</Text>
          </View>
        ) : null}

        <View style={{ flexDirection: "row", gap: 8 }}>
          <PressableScale
            onPress={() => setDeleteChOpen(false)}
            disabled={deleteChBusy}
            hoverStyle={{ backgroundColor: "rgba(255,255,255,0.10)" }}
            style={{
              flex: 1,
              borderRadius: 10,
              paddingVertical: 12,
              alignItems: "center",
              borderWidth: 1,
              borderColor: "rgba(255,255,255,0.10)",
              backgroundColor: "rgba(255,255,255,0.06)",
            }}
          >
            <Text style={{ color: "#E6F3F3", fontWeight: "700", fontSize: 14 }}>Cancelar</Text>
          </PressableScale>
          <PressableScale
            onPress={handleDeleteChannel}
            disabled={deleteChBusy}
            style={{
              flex: 1,
              borderRadius: 10,
              paddingVertical: 12,
              alignItems: "center",
              backgroundColor: "#FF7F72",
              opacity: deleteChBusy ? 0.7 : 1,
            }}
          >
            {deleteChBusy ? (
              <ActivityIndicator color="#04211D" />
            ) : (
              <Text style={{ fontWeight: "700", fontSize: 14, color: "#04211D" }}>Eliminar</Text>
            )}
          </PressableScale>
        </View>
      </ModalShell>

      {/* Edit-channel modal */}
      <ModalShell
        visible={editChOpen}
        onClose={() => setEditChOpen(false)}
        title="Editar canal"
      >
        {editChError ? (
          <View style={NOTICE_ERROR}>
            <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{editChError}</Text>
          </View>
        ) : null}

        <Text style={LABEL}>Nombre</Text>
        <TextInput
          value={editChName}
          onChangeText={setEditChName}
          placeholder="nombre-del-canal"
          placeholderTextColor="#7F9DA1"
          maxLength={100}
          autoCapitalize="none"
          style={[FIELD, { marginBottom: 14 }]}
        />

        <Text style={LABEL}>Tema (opcional)</Text>
        <TextInput
          value={editChTopic}
          onChangeText={setEditChTopic}
          placeholder="¿De qué se habla en este canal?"
          placeholderTextColor="#7F9DA1"
          maxLength={256}
          autoCapitalize="none"
          style={[FIELD, { marginBottom: 14 }]}
        />

        {/* HU-4: category selector — move channel between categories */}
        <Text style={LABEL}>Categoría</Text>
        {(() => {
          const effectiveCatId = editChCategoryId === "UNSET" ? (editChTarget?.categoryId ?? null) : editChCategoryId
          const noneSelected = effectiveCatId === null
          const realCats = categories.filter((c) => UUID_RE.test(c.id))
          return (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 18 }}>
              <View style={{ flexDirection: "row", gap: 6 }}>
                <PressableScale
                  onPress={() => setEditChCategoryId(null)}
                  style={{
                    paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1.5,
                    borderColor: noneSelected ? "#37D6C0" : "#1A3A3A",
                    backgroundColor: noneSelected ? "rgba(55,214,192,0.12)" : "transparent",
                  }}
                >
                  <Text style={{ color: noneSelected ? "#E6F3F3" : "#8DA8AC", fontSize: 12, fontWeight: "600" }}>Sin categoría</Text>
                </PressableScale>
                {realCats.map((c) => {
                  const sel = effectiveCatId === c.id
                  return (
                    <PressableScale
                      key={c.id}
                      onPress={() => setEditChCategoryId(c.id)}
                      style={{
                        paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1.5,
                        borderColor: sel ? "#37D6C0" : "#1A3A3A",
                        backgroundColor: sel ? "rgba(55,214,192,0.12)" : "transparent",
                      }}
                    >
                      <Text style={{ color: sel ? "#E6F3F3" : "#8DA8AC", fontSize: 12, fontWeight: "600" }}>{c.name}</Text>
                    </PressableScale>
                  )
                })}
              </View>
            </ScrollView>
          )
        })()}

        <PressableScale
          onPress={handleEditChannel}
          disabled={editChBusy || !editChName.trim()}
          style={[PRIMARY_BTN, { opacity: editChBusy || !editChName.trim() ? 0.5 : 1 }]}
        >
          {editChBusy ? (
            <ActivityIndicator color="#04211D" />
          ) : (
            <Text style={PRIMARY_TXT}>Guardar</Text>
          )}
        </PressableScale>

        {/* HU-7: per-channel role permission overrides. Admin-only (same
            canAdministrate gate as the role manager); opens its own modal for the
            channel being edited so this one never grows a big inline editor. */}
        {canAdministrate && editChTarget ? (
          <PressableScale
            onPress={openChannelPerms}
            accessibilityLabel="Configurar permisos por rol de este canal"
            hoverStyle={{ backgroundColor: "rgba(55,214,192,0.22)" }}
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              paddingVertical: 11,
              borderRadius: 10,
              marginTop: 10,
              backgroundColor: "rgba(55,214,192,0.12)",
            }}
          >
            <Ionicons name="options-outline" size={16} color="#37D6C0" />
            <Text style={{ color: "#37D6C0", fontSize: 13, fontWeight: "700" }}>Permisos por rol</Text>
          </PressableScale>
        ) : null}
      </ModalShell>

      {/* Create-channel modal */}
      <ModalShell
        visible={createChOpen}
        onClose={() => setCreateChOpen(false)}
        title="Crear canal"
      >
        {createChError ? (
          <View style={NOTICE_ERROR}>
            <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{createChError}</Text>
          </View>
        ) : null}

        <Text style={LABEL}>Nombre</Text>
        <TextInput
          value={createChName}
          onChangeText={setCreateChName}
          placeholder="nombre-del-canal"
          placeholderTextColor="#7F9DA1"
          maxLength={100}
          autoCapitalize="none"
          style={[FIELD, { marginBottom: 14 }]}
        />

        <Text style={LABEL}>Tipo</Text>
        <View style={{ flexDirection: "row", gap: 8, marginBottom: 18 }}>
          <PressableScale
            onPress={() => setCreateChType("text")}
            style={{
              flex: 1,
              paddingVertical: 10,
              borderRadius: 8,
              borderWidth: 1.5,
              borderColor: createChType === "text" ? "#37D6C0" : "#1A3A3A",
              backgroundColor: createChType === "text" ? "rgba(55,214,192,0.12)" : "transparent",
              alignItems: "center",
            }}
          >
            <Text style={{ color: createChType === "text" ? "#37D6C0" : "#8DA8AC", fontWeight: "700", fontSize: 15 }}>#</Text>
            <Text style={{ color: createChType === "text" ? "#E6F3F3" : "#8DA8AC", fontSize: 11, marginTop: 2 }}>Texto</Text>
          </PressableScale>
          <PressableScale
            onPress={() => setCreateChType("voice")}
            style={{
              flex: 1,
              paddingVertical: 10,
              borderRadius: 8,
              borderWidth: 1.5,
              borderColor: createChType === "voice" ? "#37D6C0" : "#1A3A3A",
              backgroundColor: createChType === "voice" ? "rgba(55,214,192,0.12)" : "transparent",
              alignItems: "center",
            }}
          >
            <Text style={{ color: createChType === "voice" ? "#37D6C0" : "#8DA8AC", fontWeight: "700", fontSize: 15 }}>♪</Text>
            <Text style={{ color: createChType === "voice" ? "#E6F3F3" : "#8DA8AC", fontSize: 11, marginTop: 2 }}>Voz</Text>
          </PressableScale>
        </View>

        {/* HU-4: category selector for new channel */}
        <Text style={LABEL}>Categoría</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 18 }}>
          <View style={{ flexDirection: "row", gap: 6 }}>
            <PressableScale
              onPress={() => setCreateChCategoryId(null)}
              style={{
                paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1.5,
                borderColor: createChCategoryId === null ? "#37D6C0" : "#1A3A3A",
                backgroundColor: createChCategoryId === null ? "rgba(55,214,192,0.12)" : "transparent",
              }}
            >
              <Text style={{ color: createChCategoryId === null ? "#E6F3F3" : "#8DA8AC", fontSize: 12, fontWeight: "600" }}>Sin categoría</Text>
            </PressableScale>
            {categories.filter((c) => UUID_RE.test(c.id)).map((c) => {
              const sel = createChCategoryId === c.id
              return (
                <PressableScale
                  key={c.id}
                  onPress={() => setCreateChCategoryId(c.id)}
                  style={{
                    paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1.5,
                    borderColor: sel ? "#37D6C0" : "#1A3A3A",
                    backgroundColor: sel ? "rgba(55,214,192,0.12)" : "transparent",
                  }}
                >
                  <Text style={{ color: sel ? "#E6F3F3" : "#8DA8AC", fontSize: 12, fontWeight: "600" }}>{c.name}</Text>
                </PressableScale>
              )
            })}
          </View>
        </ScrollView>

        <View style={{ flexDirection: "row", gap: 8 }}>
          <PressableScale
            onPress={() => setCreateChOpen(false)}
            style={{
              flex: 1,
              alignItems: "center",
              paddingVertical: 12,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: "rgba(255,255,255,0.10)",
              backgroundColor: "rgba(255,255,255,0.06)",
            }}
          >
            <Text style={{ color: "#E6F3F3", fontWeight: "700", fontSize: 14 }}>Cancelar</Text>
          </PressableScale>
          <PressableScale
            onPress={handleCreateChannel}
            disabled={createChBusy || !createChName.trim()}
            style={[PRIMARY_BTN, { flex: 1, opacity: createChBusy || !createChName.trim() ? 0.5 : 1 }]}
          >
            {createChBusy ? (
              <ActivityIndicator color="#04211D" />
            ) : (
              <Text style={PRIMARY_TXT}>Crear canal</Text>
            )}
          </PressableScale>
        </View>
      </ModalShell>

      {/* Leave-server confirmation (HU-5) */}
      <ModalShell
        visible={leaveOpen}
        onClose={() => setLeaveOpen(false)}
        title="Abandonar servidor"
      >
        {/* CA (HU-5): the owner is blocked from leaving — explain the only two
            ways out (transfer or delete) instead of offering the destructive
            action. Non-owners get the normal confirmation flow. */}
        {isOwner ? (
          <>
            <View style={NOTICE_ERROR}>
              <Text style={{ color: "#FF9E94", fontSize: 12.5, lineHeight: 18 }}>
                {OWNER_LEAVE_NOTICE}
              </Text>
            </View>
            <PressableScale
              onPress={() => setLeaveOpen(false)}
              hoverStyle={{ backgroundColor: "rgba(255,255,255,0.10)" }}
              style={{
                borderRadius: 10,
                paddingVertical: 12,
                alignItems: "center",
                borderWidth: 1,
                borderColor: "rgba(255,255,255,0.10)",
                backgroundColor: "rgba(255,255,255,0.06)",
              }}
            >
              <Text style={{ color: "#E6F3F3", fontWeight: "700", fontSize: 14 }}>Entendido</Text>
            </PressableScale>
          </>
        ) : (
          <>
            <Text style={{ color: "#8DA8AC", fontSize: 13, lineHeight: 19, marginBottom: 18 }}>
              ¿Seguro que querés abandonar{" "}
              <Text style={{ color: "#E6F3F3", fontWeight: "700" }}>
                {servers.find((s) => s.id === activeServer)?.name ?? "este servidor"}
              </Text>
              ? Vas a perder el acceso a sus canales.
            </Text>

            {leaveError ? (
              <View style={NOTICE_ERROR}>
                <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{leaveError}</Text>
              </View>
            ) : null}

            <View style={{ flexDirection: "row", gap: 8 }}>
              <PressableScale
                onPress={() => setLeaveOpen(false)}
                disabled={leaveBusy}
                hoverStyle={{ backgroundColor: "rgba(255,255,255,0.10)" }}
                style={{
                  flex: 1,
                  borderRadius: 10,
                  paddingVertical: 12,
                  alignItems: "center",
                  borderWidth: 1,
                  borderColor: "rgba(255,255,255,0.10)",
                  backgroundColor: "rgba(255,255,255,0.06)",
                }}
              >
                <Text style={{ color: "#E6F3F3", fontWeight: "700", fontSize: 14 }}>Cancelar</Text>
              </PressableScale>
              <PressableScale
                onPress={handleLeaveServer}
                disabled={leaveBusy}
                style={{
                  flex: 1,
                  borderRadius: 10,
                  paddingVertical: 12,
                  alignItems: "center",
                  backgroundColor: "#FF7F72",
                  opacity: leaveBusy ? 0.7 : 1,
                }}
              >
                {leaveBusy ? (
                  <ActivityIndicator color="#04211D" />
                ) : (
                  <Text style={{ fontWeight: "700", fontSize: 14, color: "#04211D" }}>Abandonar</Text>
                )}
              </PressableScale>
            </View>
          </>
        )}
      </ModalShell>

      {/* Delete-server confirmation (HU-6 / #97) */}
      <ReportModal target={reportTarget} onClose={() => setReportTarget(null)} />
      {/* HU-4/HU-5 en mobile: el long press sobre un mensaje abre sus acciones. */}
      <ModalShell
        visible={!!messageActionsTarget}
        onClose={() => setMessageActionsTarget(null)}
        title="Acciones del mensaje"
        maxWidth={360}
      >
        <View style={{ gap: 8 }}>
          {messageActionsTarget && canEditMessage(messageActionsTarget) ? (
            <PressableScale
              onPress={() => startEditMessage(messageActionsTarget)}
              accessibilityLabel="Editar mensaje"
              style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderRadius: 10, backgroundColor: "rgba(255,255,255,0.06)" }}
            >
              <Ionicons name="create-outline" size={16} color="#8DE9DC" />
              <Text style={{ color: "#E6F3F3", fontSize: 13, fontWeight: "700" }}>Editar</Text>
            </PressableScale>
          ) : null}
          {messageActionsTarget && canDeleteMessage(messageActionsTarget) ? (
            <PressableScale
              onPress={() => askDeleteMessage(messageActionsTarget)}
              accessibilityLabel="Eliminar mensaje"
              style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderRadius: 10, backgroundColor: "rgba(255,127,114,0.10)" }}
            >
              <Ionicons name="trash-outline" size={16} color="#FF9E94" />
              <Text style={{ color: "#FF9E94", fontSize: 13, fontWeight: "700" }}>Eliminar</Text>
            </PressableScale>
          ) : null}
          {messageActionsTarget && canReportMessage(messageActionsTarget) ? (
            <PressableScale
              onPress={() => {
                const target = messageActionsTarget
                setMessageActionsTarget(null)
                reportMessage(target)
              }}
              accessibilityLabel="Reportar mensaje"
              style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderRadius: 10, backgroundColor: "rgba(255,255,255,0.06)" }}
            >
              <Ionicons name="flag-outline" size={16} color="#FF9E94" />
              <Text style={{ color: "#E6F3F3", fontSize: 13, fontWeight: "700" }}>Reportar</Text>
            </PressableScale>
          ) : null}
        </View>
      </ModalShell>
      <ModalShell
        visible={!!deleteTarget}
        onClose={() => {
          if (!deleteBusy) setDeleteTarget(null)
        }}
        title="Eliminar mensaje"
        subtitle={
          deleteTarget && deleteTarget.authorId !== user?.id
            ? `Vas a eliminar un mensaje de ${deleteTarget.author}. Deja de verse para todos.`
            : "El mensaje deja de verse para todos. No se puede deshacer."
        }
        maxWidth={420}
      >
        {deleteTarget ? (
          <View style={{ padding: 10, borderRadius: 8, backgroundColor: "rgba(255,255,255,0.05)", marginBottom: 12 }}>
            <Text style={{ color: "#8DA8AC", fontSize: 11, fontWeight: "700", marginBottom: 2 }}>{deleteTarget.author}</Text>
            <Text style={{ color: "#E6F3F3", fontSize: 12.5 }} numberOfLines={4}>
              {deleteTarget.text}
            </Text>
          </View>
        ) : null}
        {deleteError ? <Text style={{ color: "#FF9E94", fontSize: 12, marginBottom: 10 }}>{deleteError}</Text> : null}
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
          <PressableScale
            onPress={() => setDeleteTarget(null)}
            disabled={deleteBusy}
            accessibilityLabel="Cancelar"
            style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, backgroundColor: "rgba(255,255,255,0.08)" }}
          >
            <Text style={{ color: "#E6F3F3", fontSize: 12.5, fontWeight: "700" }}>Cancelar</Text>
          </PressableScale>
          <PressableScale
            onPress={() => void confirmDeleteMessage()}
            disabled={deleteBusy}
            accessibilityLabel="Confirmar eliminación"
            style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, backgroundColor: "#FF7F72", opacity: deleteBusy ? 0.6 : 1 }}
          >
            {deleteBusy ? (
              <ActivityIndicator size="small" color="#0B1822" />
            ) : (
              <Text style={{ color: "#0B1822", fontSize: 12.5, fontWeight: "800" }}>Eliminar</Text>
            )}
          </PressableScale>
        </View>
      </ModalShell>
      <ServerReportsModal
        visible={serverReportsOpen}
        serverId={activeServer}
        serverName={activeServerName}
        nameOf={(id) => roles.flatMap((r) => r.members).find((m) => m.id === id)?.name ?? null}
        channelNameOf={(id) => categories.flatMap((c) => c.channels).find((c) => c.id === id)?.name ?? null}
        canDeleteMessages={canDeleteReportedMessages}
        canManageWords={canMute}
        onClose={() => setServerReportsOpen(false)}
        onChanged={refreshPendingReports}
      />
      <ServerMetricsModal
        visible={serverMetricsOpen}
        serverId={activeServer}
        serverName={activeServerName}
        onClose={() => setServerMetricsOpen(false)}
      />

      <DeleteServerModal
        visible={deleteSrvOpen}
        serverName={activeServerName}
        busy={deleteSrvBusy}
        error={deleteSrvError}
        onClose={() => setDeleteSrvOpen(false)}
        onConfirm={handleDeleteServer}
      />

      {/* HU-4 (#95): server settings — banner */}
      <ServerSettingsModal
        visible={settingsOpen}
        serverName={activeServerName}
        currentIconUrl={activeServerIconUrl}
        currentBannerUrl={activeServerBannerUrl}
        busy={settingsBusy}
        error={settingsError}
        onClose={() => setSettingsOpen(false)}
        onSave={handleSaveSettings}
      />

      {/* HU-5 (#92): role manager */}
      <RolesModal
        visible={rolesOpen}
        roles={rolesList}
        defaultRoleId={defaultRoleId}
        loading={rolesLoading}
        error={rolesError}
        busyRoleId={roleBusyId}
        defaultBusyId={roleDefaultBusyId}
        canManageRoles={canManageRoles}
        createBusy={roleCreateBusy}
        reorderBusy={roleReorderBusy}
        isOwner={isOwner}
        ownRolePosition={ownRolePosition}
        onClose={() => setRolesOpen(false)}
        onDelete={handleDeleteRole}
        onSetDefault={handleSetDefaultRole}
        onCreate={handleCreateRole}
        onEditPermissions={openRolePermissions}
        onReorder={handleReorderRoles}
        onViewMembers={openRoleMembers}
      />

      {/* HU-2: dedicated permission editor (drill-in from a role row) */}
      <RolePermissionsModal
        visible={rolePermsOpen}
        roleName={rolePermsTarget?.name ?? ""}
        role={rolePermsTarget}
        busy={roleUpdateBusy}
        error={rolesError}
        onClose={() => setRolePermsOpen(false)}
        onSave={handleUpdateRolePermissions}
      />

      {/* HU-8: read-only list of members with a given role */}
      <RoleMembersModal
        visible={roleMembersOpen}
        roleName={roleMembersTarget?.name ?? ""}
        members={roleMembersList}
        loading={roleMembersLoading}
        error={roleMembersError}
        onClose={() => setRoleMembersOpen(false)}
      />

      {/* HU-3: per-member role assignment */}
      <MemberRolesModal
        visible={memberRolesOpen}
        memberName={memberRolesTarget?.name ?? ""}
        roles={memberRolesList}
        assignedRoleIds={memberAssignedIds}
        loading={memberRolesLoading}
        error={memberRolesError}
        busyRoleId={memberRoleBusyId}
        onClose={() => setMemberRolesOpen(false)}
        onToggle={handleToggleMemberRole}
      />

      {/* HU-7: per-channel role permission overrides */}
      <ChannelPermissionsModal
        visible={channelPermsOpen}
        channelName={channelPermsTarget?.name ?? ""}
        roles={channelPermsList}
        overwrites={channelOverwrites}
        loading={channelPermsLoading}
        error={channelPermsError}
        busyRoleId={channelPermsBusyId}
        canAdministrate={canAdministrate}
        onClose={() => setChannelPermsOpen(false)}
        onSave={handleSaveChannelOverwrite}
        onRemove={handleRemoveChannelOverwrite}
      />

      {/* Transfer ownership (HU-7) */}
      <ModalShell
        visible={transferOpen}
        onClose={() => setTransferOpen(false)}
        title="Transferir propiedad"
        subtitle={`Vas a pasarle la propiedad de ${activeServerName || "este servidor"}. Es una acción definitiva.`}
      >
        {transferError ? (
          <View style={NOTICE_ERROR}>
            <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{transferError}</Text>
          </View>
        ) : null}

        <Text style={LABEL}>Nuevo propietario</Text>
        <View
          style={{
            borderRadius: 10,
            paddingHorizontal: 12,
            paddingVertical: 12,
            marginBottom: 16,
            backgroundColor: "rgba(55,214,192,0.10)",
            borderWidth: 1,
            borderColor: "rgba(55,214,192,0.30)",
          }}
        >
          <Text style={{ color: "#E6F3F3", fontSize: 13.5, fontWeight: "700" }} numberOfLines={1}>
            {transferTargetName}
          </Text>
        </View>

        <Text style={LABEL}>Escribí el nombre del servidor para confirmar</Text>
        <TextInput
          value={transferConfirmName}
          onChangeText={setTransferConfirmName}
          placeholder={activeServerName}
          placeholderTextColor="#7F9DA1"
          autoCapitalize="none"
          style={[FIELD, { marginBottom: 18 }]}
        />

        <PressableScale
          onPress={handleTransfer}
          disabled={!canTransfer || transferBusy}
          style={[PRIMARY_BTN, { opacity: !canTransfer || transferBusy ? 0.5 : 1 }]}
        >
          {transferBusy ? (
            <ActivityIndicator color="#04211D" />
          ) : (
            <Text style={PRIMARY_TXT}>Transferir</Text>
          )}
        </PressableScale>
      </ModalShell>

      {/* Temporary mute (HU-60) */}
      <ModalShell
        visible={!!muteTarget}
        onClose={() => setMuteTarget(null)}
        title="Silenciar miembro"
        subtitle="No va a poder enviar mensajes ni hablar en los canales de voz del servidor hasta que termine el silencio. Sigue siendo miembro y puede leer y escuchar."
      >
        <Text style={{ color: "#8DA8AC", fontSize: 13, lineHeight: 19, marginBottom: 12 }}>
          ¿Por cuánto tiempo querés silenciar a{" "}
          <Text style={{ color: "#E6F3F3", fontWeight: "700" }}>{muteTarget?.name ?? ""}</Text>?
        </Text>

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 14 }}>
          {MUTE_DURATIONS.map((option) => {
            const selected = option.seconds === muteSeconds
            return (
              <PressableScale
                key={option.seconds}
                onPress={() => setMuteSeconds(option.seconds)}
                disabled={muteBusy}
                style={{
                  borderRadius: 9999,
                  paddingHorizontal: 12,
                  paddingVertical: 7,
                  borderWidth: 1,
                  borderColor: selected ? "#37D6C0" : "rgba(255,255,255,0.12)",
                  backgroundColor: selected ? "rgba(55,214,192,0.16)" : "rgba(255,255,255,0.04)",
                }}
              >
                <Text style={{ color: selected ? "#E6F3F3" : "#8DA8AC", fontSize: 12.5, fontWeight: "600" }}>
                  {option.label}
                </Text>
              </PressableScale>
            )
          })}
        </View>

        {muteError ? (
          <View style={NOTICE_ERROR}>
            <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{muteError}</Text>
          </View>
        ) : null}

        <Text style={LABEL}>Motivo (opcional)</Text>
        <TextInput
          value={muteReason}
          onChangeText={setMuteReason}
          placeholder="Por ejemplo: spam"
          placeholderTextColor="#7F9DA1"
          maxLength={500}
          style={[FIELD, { marginBottom: 18 }]}
        />

        <View style={{ flexDirection: "row", gap: 8 }}>
          <PressableScale
            onPress={() => setMuteTarget(null)}
            disabled={muteBusy}
            hoverStyle={{ backgroundColor: "rgba(255,255,255,0.10)" }}
            style={{
              flex: 1,
              borderRadius: 10,
              paddingVertical: 12,
              alignItems: "center",
              borderWidth: 1,
              borderColor: "rgba(255,255,255,0.10)",
              backgroundColor: "rgba(255,255,255,0.06)",
            }}
          >
            <Text style={{ color: "#E6F3F3", fontWeight: "700", fontSize: 14 }}>Cancelar</Text>
          </PressableScale>
          <PressableScale
            onPress={handleMute}
            disabled={muteBusy}
            style={{
              flex: 1,
              borderRadius: 10,
              paddingVertical: 12,
              alignItems: "center",
              backgroundColor: "#F5C26B",
              opacity: muteBusy ? 0.7 : 1,
            }}
          >
            {muteBusy ? (
              <ActivityIndicator color="#04211D" />
            ) : (
              <Text style={{ fontWeight: "700", fontSize: 14, color: "#04211D" }}>Silenciar</Text>
            )}
          </PressableScale>
        </View>
      </ModalShell>

      {/* Kick confirmation (HU-59) */}
      <ModalShell
        visible={!!kickTarget}
        onClose={() => setKickTarget(null)}
        title="Expulsar miembro"
        subtitle="Va a perder el acceso al servidor y a sus canales, pero puede volver a unirse con una nueva invitación."
      >
        <Text style={{ color: "#8DA8AC", fontSize: 13, lineHeight: 19, marginBottom: 16 }}>
          ¿Seguro que querés expulsar a{" "}
          <Text style={{ color: "#E6F3F3", fontWeight: "700" }}>{kickTarget?.name ?? ""}</Text> de{" "}
          <Text style={{ color: "#E6F3F3", fontWeight: "700" }}>{activeServerName || "este servidor"}</Text>?
        </Text>

        {kickError ? (
          <View style={NOTICE_ERROR}>
            <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{kickError}</Text>
          </View>
        ) : null}

        <View style={{ flexDirection: "row", gap: 8 }}>
          <PressableScale
            onPress={() => setKickTarget(null)}
            disabled={kickBusy}
            hoverStyle={{ backgroundColor: "rgba(255,255,255,0.10)" }}
            style={{
              flex: 1,
              borderRadius: 10,
              paddingVertical: 12,
              alignItems: "center",
              borderWidth: 1,
              borderColor: "rgba(255,255,255,0.10)",
              backgroundColor: "rgba(255,255,255,0.06)",
            }}
          >
            <Text style={{ color: "#E6F3F3", fontWeight: "700", fontSize: 14 }}>Cancelar</Text>
          </PressableScale>
          <PressableScale
            onPress={handleKick}
            disabled={kickBusy}
            style={{
              flex: 1,
              borderRadius: 10,
              paddingVertical: 12,
              alignItems: "center",
              backgroundColor: "#FF7F72",
              opacity: kickBusy ? 0.7 : 1,
            }}
          >
            {kickBusy ? (
              <ActivityIndicator color="#04211D" />
            ) : (
              <Text style={{ fontWeight: "700", fontSize: 14, color: "#04211D" }}>Expulsar</Text>
            )}
          </PressableScale>
        </View>
      </ModalShell>

      {/* Ban confirmation (HU-25) */}
      <ModalShell
        visible={!!banTarget}
        onClose={() => setBanTarget(null)}
        title="Banear miembro"
        subtitle="No va a poder volver a unirse con ninguna invitación hasta que se revoque el baneo."
      >
        <Text style={{ color: "#8DA8AC", fontSize: 13, lineHeight: 19, marginBottom: 16 }}>
          ¿Seguro que querés banear a{" "}
          <Text style={{ color: "#E6F3F3", fontWeight: "700" }}>{banTarget?.name ?? ""}</Text> de{" "}
          <Text style={{ color: "#E6F3F3", fontWeight: "700" }}>{activeServerName || "este servidor"}</Text>?
        </Text>

        {banError ? (
          <View style={NOTICE_ERROR}>
            <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{banError}</Text>
          </View>
        ) : null}

        <Text style={LABEL}>Motivo (opcional)</Text>
        <TextInput
          value={banReason}
          onChangeText={setBanReason}
          placeholder="Por ejemplo: spam"
          placeholderTextColor="#7F9DA1"
          maxLength={500}
          style={[FIELD, { marginBottom: 18 }]}
        />

        <View style={{ flexDirection: "row", gap: 8 }}>
          <PressableScale
            onPress={() => setBanTarget(null)}
            disabled={banBusy}
            hoverStyle={{ backgroundColor: "rgba(255,255,255,0.10)" }}
            style={{
              flex: 1,
              borderRadius: 10,
              paddingVertical: 12,
              alignItems: "center",
              borderWidth: 1,
              borderColor: "rgba(255,255,255,0.10)",
              backgroundColor: "rgba(255,255,255,0.06)",
            }}
          >
            <Text style={{ color: "#E6F3F3", fontWeight: "700", fontSize: 14 }}>Cancelar</Text>
          </PressableScale>
          <PressableScale
            onPress={handleBan}
            disabled={banBusy}
            style={{
              flex: 1,
              borderRadius: 10,
              paddingVertical: 12,
              alignItems: "center",
              backgroundColor: "#FF7F72",
              opacity: banBusy ? 0.7 : 1,
            }}
          >
            {banBusy ? (
              <ActivityIndicator color="#04211D" />
            ) : (
              <Text style={{ fontWeight: "700", fontSize: 14, color: "#04211D" }}>Banear</Text>
            )}
          </PressableScale>
        </View>
      </ModalShell>

      {/* Bans list with revoke (HU-26) */}
      <ModalShell
        visible={bansOpen}
        onClose={() => setBansOpen(false)}
        title="Miembros baneados"
        subtitle={`Usuarios baneados de ${activeServerName || "este servidor"}. Al revocar, pueden volver a unirse con una invitación.`}
      >
        {bansError ? (
          <View style={NOTICE_ERROR}>
            <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{bansError}</Text>
          </View>
        ) : null}

        {bansLoading ? (
          <ActivityIndicator color="#37D6C0" style={{ marginVertical: 18 }} />
        ) : bans.length === 0 && !bansError ? (
          <Text style={{ color: "#8DA8AC", fontSize: 12.5, textAlign: "center", marginVertical: 18 }}>
            No hay usuarios baneados.
          </Text>
        ) : (
          <ScrollView style={{ maxHeight: 320 }} contentContainerStyle={{ gap: 8 }}>
            {bans.map((ban) => (
              <View
                key={ban.userId}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                  padding: 10,
                  borderRadius: 10,
                  backgroundColor: "rgba(255,255,255,0.04)",
                  borderWidth: 1,
                  borderColor: "rgba(255,255,255,0.08)",
                }}
              >
                <Avatar initials={ban.avatar} size={28} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ color: "#E6F3F3", fontWeight: "700", fontSize: 13 }} numberOfLines={1}>
                    {ban.name}
                  </Text>
                  <Text style={{ color: "#8DA8AC", fontSize: 11 }} numberOfLines={2}>
                    {ban.reason ? `${ban.reason} · ` : ""}por {ban.bannedByName} ·{" "}
                    {new Date(ban.createdAt).toLocaleDateString()}
                  </Text>
                </View>
                <PressableScale
                  onPress={() => handleUnban(ban.userId)}
                  disabled={unbanningId === ban.userId}
                  accessibilityLabel={`Revocar baneo de ${ban.name}`}
                  hoverStyle={{ backgroundColor: "rgba(55,214,192,0.22)" }}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: 8,
                    backgroundColor: "rgba(55,214,192,0.12)",
                    opacity: unbanningId === ban.userId ? 0.6 : 1,
                  }}
                >
                  {unbanningId === ban.userId ? (
                    <ActivityIndicator size="small" color="#37D6C0" />
                  ) : (
                    <Text style={{ color: "#37D6C0", fontSize: 11.5, fontWeight: "700" }}>Revocar</Text>
                  )}
                </PressableScale>
              </View>
            ))}
          </ScrollView>
        )}
      </ModalShell>

      {/* HU-4: Create-category modal */}
      <ModalShell
        visible={catCreateOpen}
        onClose={() => setCatCreateOpen(false)}
        title="Crear categoría"
      >
        {catCreateError ? (
          <View style={NOTICE_ERROR}>
            <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{catCreateError}</Text>
          </View>
        ) : null}

        <Text style={LABEL}>Nombre</Text>
        <TextInput
          value={catCreateName}
          onChangeText={setCatCreateName}
          placeholder="nombre-de-categoría"
          placeholderTextColor="#7F9DA1"
          maxLength={100}
          autoCapitalize="none"
          style={[FIELD, { marginBottom: 18 }]}
        />

        <View style={{ flexDirection: "row", gap: 8 }}>
          <PressableScale
            onPress={() => setCatCreateOpen(false)}
            style={{
              flex: 1, alignItems: "center", paddingVertical: 12, borderRadius: 10,
              borderWidth: 1, borderColor: "rgba(255,255,255,0.10)", backgroundColor: "rgba(255,255,255,0.06)",
            }}
          >
            <Text style={{ color: "#E6F3F3", fontWeight: "700", fontSize: 14 }}>Cancelar</Text>
          </PressableScale>
          <PressableScale
            onPress={handleCreateCategory}
            disabled={catCreateBusy || !catCreateName.trim()}
            style={[PRIMARY_BTN, { flex: 1, opacity: catCreateBusy || !catCreateName.trim() ? 0.5 : 1 }]}
          >
            {catCreateBusy ? (
              <ActivityIndicator color="#04211D" />
            ) : (
              <Text style={PRIMARY_TXT}>Crear</Text>
            )}
          </PressableScale>
        </View>
      </ModalShell>

      {/* HU-4: Edit-category modal */}
      <ModalShell
        visible={catEditOpen}
        onClose={() => setCatEditOpen(false)}
        title="Editar categoría"
      >
        {catEditError ? (
          <View style={NOTICE_ERROR}>
            <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{catEditError}</Text>
          </View>
        ) : null}

        <Text style={LABEL}>Nombre</Text>
        <TextInput
          value={catEditName}
          onChangeText={setCatEditName}
          placeholder="nombre-de-categoría"
          placeholderTextColor="#7F9DA1"
          maxLength={100}
          autoCapitalize="none"
          style={[FIELD, { marginBottom: 18 }]}
        />

        <PressableScale
          onPress={handleEditCategory}
          disabled={catEditBusy || !catEditName.trim()}
          style={[PRIMARY_BTN, { opacity: catEditBusy || !catEditName.trim() ? 0.5 : 1 }]}
        >
          {catEditBusy ? (
            <ActivityIndicator color="#04211D" />
          ) : (
            <Text style={PRIMARY_TXT}>Guardar</Text>
          )}
        </PressableScale>
      </ModalShell>

      {/* HU-4: Delete-category confirmation modal */}
      <ModalShell
        visible={catDeleteOpen}
        onClose={() => setCatDeleteOpen(false)}
        title="Eliminar categoría"
      >
        <Text style={{ color: "#8DA8AC", fontSize: 13, lineHeight: 19, marginBottom: 18 }}>
          ¿Seguro que querés eliminar la categoría{" "}
          <Text style={{ color: "#E6F3F3", fontWeight: "700" }}>
            {catDeleteTarget?.name ?? ""}
          </Text>
          ? Los canales dentro de esta categoría pasarán a la sección general.
        </Text>

        {catDeleteError ? (
          <View style={NOTICE_ERROR}>
            <Text style={{ color: "#FF9E94", fontSize: 12.5 }}>{catDeleteError}</Text>
          </View>
        ) : null}

        <View style={{ flexDirection: "row", gap: 8 }}>
          <PressableScale
            onPress={() => setCatDeleteOpen(false)}
            style={{
              flex: 1, alignItems: "center", paddingVertical: 12, borderRadius: 10,
              borderWidth: 1, borderColor: "rgba(255,255,255,0.10)", backgroundColor: "rgba(255,255,255,0.06)",
            }}
          >
            <Text style={{ color: "#E6F3F3", fontWeight: "700", fontSize: 14 }}>Cancelar</Text>
          </PressableScale>
          <PressableScale
            onPress={handleDeleteCategory}
            disabled={catDeleteBusy}
            style={{
              flex: 1, alignItems: "center", paddingVertical: 12, borderRadius: 10,
              backgroundColor: "rgba(255,127,114,0.18)", opacity: catDeleteBusy ? 0.5 : 1,
            }}
          >
            {catDeleteBusy ? (
              <ActivityIndicator color="#FF7F72" />
            ) : (
              <Text style={{ color: "#FF7F72", fontWeight: "700", fontSize: 14 }}>Eliminar</Text>
            )}
          </PressableScale>
        </View>
      </ModalShell>

      {/* Lost access to a server (HU-25 banned, HU-59 kicked) */}
      <ModalShell
        visible={!!accessLostNotice}
        onClose={() => setAccessLostNotice("")}
        title="Perdiste el acceso"
      >
        <Text style={{ color: "#8DA8AC", fontSize: 13, lineHeight: 19, marginBottom: 18 }}>
          {accessLostNotice}
        </Text>
        <PressableScale onPress={() => setAccessLostNotice("")} style={PRIMARY_BTN}>
          <Text style={PRIMARY_TXT}>Entendido</Text>
        </PressableScale>
      </ModalShell>
    </View>
  )
}
