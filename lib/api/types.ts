export type PresenceStatus = "online" | "away" | "dnd" | "offline"

export type UserStatus = "online" | "away" | "dnd" | "invisible"

export interface User {
  id: string
  name: string
  email: string
  avatar: string
  avatarUrl?: string | null
  bio?: string | null
  // HU-5 de perfil: texto corto (hasta 64) junto al nombre. null = sin estado.
  customStatus?: string | null
  status?: UserStatus
  createdAt?: string
  hasPassword?: boolean
  emailVerified?: boolean
  passwordChangedAt?: string | null
  twoFactorEnabled?: boolean
}

// Another user's PUBLIC profile. Explicitly carries no private data (no email,
// no createdAt): the backend endpoint that feeds this type only returns fields
// that are safe to show to anyone.
export interface PublicUser {
  id: string
  name: string
  bio?: string | null
  customStatus?: string | null
  avatarUrl?: string | null
  status: PresenceStatus
  createdAt?: string | null
}

export interface AuthResponse {
  token: string
  user: User
}

export interface Server {
  id: string
  name: string
  abbr: string
  color: string
  unread?: boolean
  mention?: number
  iconUrl?: string | null
  bannerUrl?: string | null
  ownerId?: string
  suspended?: boolean
}

// A real role from the servers backend (GET /servers/{id}/roles), distinct from
// `RoleGroup` (the demo roster grouping). `permissions` is the backend's own
// free-form permission list; the admin permission is the string `administrator`.
// `isDefault` is resolved client-side against the server's default role so the
// UI can block its deletion (HU-5 / #92), which the backend rejects with 409.
export interface ServerRole {
  id: string
  serverId: string
  name: string
  permissions: string[]
  position: number
  isDefault?: boolean
}

// A real server member, from the servers backend (user id + role) hydrated with
// the public name/avatar from the auth service. Distinct from `Member`, which is
// the mock roster shape used by the demo UI.
export interface ServerMember {
  userId: string
  role: "owner" | "member"
  name: string
  avatar: string
  avatarUrl: string | null
  status: PresenceStatus
  customStatus: string | null
  joinedAt: string
}

// HU-7: a per-channel permission overwrite for a role. `allow`/`deny` carry the
// backend's own permission tokens; a permission listed in neither is inherited
// (the role's normal server-level permission applies). `roleId` maps the
// backend's snake_case `role_id`.
export interface ChannelOverwrite {
  roleId: string
  allow: string[]
  deny: string[]
}

// HU-25/26: an active ban. Names come from the auth service, like members.
export interface ServerBan {
  userId: string
  name: string
  avatar: string
  avatarUrl: string | null
  bannedBy: string
  bannedByName: string
  reason: string | null
  createdAt: string
}

// What the current user may do in a server. `permissions` are the backend's
// lowercase names ("ban_members", ...). Only used to hide actions that would
// fail: the backend checks every action again.
export interface MyServerPermissions {
  isOwner: boolean
  permissions: string[]
  // HU-60: ISO date when a moderator's mute on the caller ends, or null.
  mutedUntil: string | null
}

// HU-60: whether `mutedUntil` is still in the future at `now`.
export function isMutedAt(mutedUntil: string | null | undefined, now: number = Date.now()): boolean {
  if (!mutedUntil) return false
  const end = Date.parse(mutedUntil)
  return Number.isFinite(end) && end > now
}

// HU-60: the end of a mute as the user reads it, e.g. "21:10" today or
// "12/11 21:10" another day.
export function formatMuteEnd(mutedUntil: string, now: Date = new Date()): string {
  const end = new Date(mutedUntil)
  const time = end.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" })
  if (end.toDateString() === now.toDateString()) return time
  const day = end.toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit" })
  return `${day} ${time}`
}

export function hasServerPermission(perms: MyServerPermissions | null, name: string): boolean {
  if (!perms) return false
  return perms.isOwner || perms.permissions.includes("administrator") || perms.permissions.includes(name)
}

// What the current user may do in a specific text channel. `canSend` already
// folds in SEND_MESSAGES with the per-channel overrides the backend applied
// (HU-7), so the UI reads the boolean directly instead of recomputing it.
export interface MyChannelPermissions {
  isOwner: boolean
  permissions: string[]
  canSend: boolean
  canMentionEveryone: boolean
  // HU-5 de mensajería: puede eliminar mensajes de otros miembros en este canal.
  canManageMessages: boolean
}

export type TransferStatus = "pending" | "accepted" | "rejected" | "cancelled"

// HU-7: an ownership transfer between the current owner (from) and a member (to).
export interface OwnershipTransfer {
  id: string
  serverId: string
  fromUserId: string
  toUserId: string
  status: TransferStatus
  createdAt: string
  resolvedAt: string | null
}

export interface Invite {
  id: string
  code: string
  url: string
  serverId: string
  expiresAt?: string | null
  maxUses?: number | null
  uses: number
  createdAt: string
}

export interface Channel {
  id: string
  name: string
  type: "text" | "voice"
  topic?: string | null
  categoryId?: string | null
  unread?: boolean
  mention?: number
}

export interface Category {
  id: string
  name: string
  position: number
  channels: Channel[]
}

export interface Member {
  id: string
  name: string
  avatar: string
  avatarUrl?: string | null
  color: string
  status: PresenceStatus
  customStatus?: string | null
  // Other server roles the member holds besides the one their group shows.
  extraRoles?: { name: string; color: string }[]
}

export interface RoleGroup {
  name: string
  color: string
  members: Member[]
  // The server owner's group: the member panel marks it with a crown.
  owner?: boolean
}

export interface Message {
  id: string
  author: string
  // Public id of the author, when known. Used to open their public profile.
  // Mock messages don't carry it, so their authors aren't tappable yet.
  authorId?: string
  color: string
  time: string
  // Raw ISO timestamp from the backend, when known. Used to page history with
  // `before` and to merge realtime/polled messages deterministically. Mock
  // messages don't carry it.
  createdAt?: string
  text: string
  // Ids de los usuarios mencionados (incluye a los miembros de un rol mencionado) y si el mensaje
  // menciona a @everyone. El cliente resalta los mensajes que mencionan al usuario actual.
  mentionedUserIds?: string[]
  mentionsEveryone?: boolean
  edited?: boolean
  system?: boolean
  role?: string
  roleColor?: string
  mentionUser?: string
  mentionRole?: string
  reactions?: { emoji: string; count: number; mine?: boolean }[]
}


// HU-17: what POST /voice/channels/{id}/join hands back. `url` is the LiveKit
// server (wss://...) and `token` a short-lived JWT scoped to that one room.
export interface VoiceJoinResponse {
  url: string
  token: string
}

// HU-20: one entry of GET /voice/channels/{id}/participants and of the
// realtime `voice.participants` snapshot. Names come from /auth/users/batch.
export interface VoicePresenceParticipant {
  user_id: string
  microphone_muted: boolean
  joined_at: string
}

export interface UnreadCounts {
  unread: number
  mentions: number
  serverId?: string
}

// Una entrada del centro de notificaciones: una mención al usuario, con lo necesario para abrir la
// conversación. `kind`: "mention" lo nombraron (directo o por un rol), "everyone" fue @everyone.
export interface AppNotification {
  id: string
  channelId: string
  serverId: string
  authorId: string
  author: string
  content: string
  kind: "mention" | "everyone"
  // Todavía no leyó el canal hasta ese mensaje.
  unread: boolean
  createdAt: string
}

// Qué actividad notifica un canal o servidor: todos los mensajes, solo menciones o ninguna.
export type NotificationLevel = "all" | "mentions" | "none"

// Lo que el usuario configuró (lo que no figura no tiene configuración propia).
export interface NotificationPrefs {
  servers: Record<string, NotificationLevel>
  channels: Record<string, NotificationLevel>
}

export interface UnreadSummary {
  channels: Record<string, UnreadCounts>
  servers: Record<string, UnreadCounts>
}

// HU-50: private 1-on-1 call signaling messages from the voice realtime WebSocket.
export interface CallIncoming {
  type: "call.incoming"
  call_id: string
  // The caller (the backend sends the other party as peer_id).
  peer_id: string
  peer_name?: string
}

export interface CallAccepted {
  type: "call.accepted"
  call_id: string
  peer_id: string
  url: string
  token: string
}

export interface CallRejected {
  type: "call.rejected"
  call_id: string
}

export interface CallEnded {
  type: "call.ended"
  call_id: string
}

export interface CallMissed {
  type: "call.missed"
  call_id: string
}

export type CallSignalingMessage =
  | CallIncoming
  | CallAccepted
  | CallRejected
  | CallEnded
  | CallMissed
