import { File as NativeFile } from "expo-file-system"
import { getUsersBatch } from "./auth"
import { api, apiUpload, ApiError, RequestTimeoutError } from "./client"
import type {
  Server,
  Category,
  RoleGroup,
  ServerRole,
  Invite,
  ServerMember,
  OwnershipTransfer,
  ChannelOverwrite,
  ServerBan,
  MyServerPermissions,
  MyChannelPermissions,
} from "./types"

// The backend's admin permission string, surfaced in each RoleOut.permissions[].
// The UI reads it to decide whether to show admin-only actions (banner config,
// role management); it is the backend's own vocabulary, not invented here.
export const ADMIN_PERMISSION = "administrator"

// The backend's "manage roles" permission string. A member who holds it (even
// without ADMINISTRATOR) may administer roles, so the UI reads it to decide
// whether to surface role management.
export const MANAGE_ROLES_PERMISSION = "manage_roles"

// The backend's "create invite" permission string. A member needs it (or
// ADMINISTRATOR, or being the owner) to generate invitations; the backend
// enforces it on POST /servers/{id}/invites, and the UI reads it to decide
// whether to show the "Invitar" action.
export const CREATE_INVITE_PERMISSION = "create_invite"

export const MENTION_EVERYONE_PERMISSION = "mention_everyone"

// HU-5 de mensajería: borrar mensajes ajenos en los canales de texto.
export const MANAGE_MESSAGES_PERMISSION = "manage_messages"

// The backend's "manage channels" permission string. A member who holds it (or
// ADMINISTRATOR, or being the owner) may manage channels and categories.
export const MANAGE_CHANNELS_PERMISSION = "manage_channels"

// Reads always stay mocked: the backend does NOT expose GET /servers,
// GET categories, or GET roles endpoints yet, so there is nothing to call.
const READ_USE_MOCK = false
// Writes hit the real backend whenever an API URL is configured.
const WRITE_USE_MOCK = !process.env.EXPO_PUBLIC_API_URL

// The single example server. Everything else the user sees in the rail is a
// server they created or joined.
export const MOCK_SERVER_ID = "1"

const MOCK_SERVERS: Server[] = [
  { id: MOCK_SERVER_ID, name: "FIUBA · IS2", abbr: "FI", color: "#37D6C0", mention: 2 },
]

// Channels + demo messages only belong to the example server.
const MOCK_CATEGORIES: Category[] = [
  {
    id: "general",
    name: "General",
    position: 0,
    channels: [
      { id: "anuncios", name: "anuncios", type: "text" },
      { id: "general", name: "general", type: "text" },
      { id: "checkpoint-2", name: "checkpoint-2", type: "text", unread: true, mention: 3 },
      { id: "recursos", name: "recursos", type: "text", unread: true },
    ],
  },
  {
    id: "voz",
    name: "Voz",
    position: 1,
    channels: [
      { id: "sala-1", name: "Sala 1", type: "voice" },
      { id: "sala-2", name: "Sala 2", type: "voice" },
    ],
  },
]

// A fresh, empty starter layout for any server the user creates or joins.
// Channel ids are namespaced per server so their messages never collide with
// (or inherit from) the example server or another new server.
function starterCategories(serverId: string): Category[] {
  return [
    {
      id: `${serverId}:cat-general`,
      name: "General",
      position: 0,
      channels: [{ id: `${serverId}:general`, name: "general", type: "text" }],
    },
    {
      id: `${serverId}:cat-voz`,
      name: "Voz",
      position: 1,
      channels: [{ id: `${serverId}:sala-1`, name: "Sala 1", type: "voice" }],
    },
  ]
}

const MOCK_ROLES: RoleGroup[] = [
  {
    name: "Owner",
    color: "#37D6C0",
    members: [{ id: "1", name: "Mora B.", avatar: "MB", color: "#37D6C0", status: "online" }],
  },
  {
    name: "Moderación",
    color: "#F0C24B",
    members: [
      { id: "2", name: "Juanpi", avatar: "JP", color: "#F0C24B", status: "online" },
      { id: "3", name: "Lucía R.", avatar: "LR", color: "#A093FF", status: "away" },
    ],
  },
  {
    name: "Miembros",
    color: "#8DA8AC",
    members: [
      { id: "4", name: "Facundo", avatar: "FA", color: "#37D6C0", status: "online" },
      { id: "5", name: "Tomás S.", avatar: "TS", color: "#4FD69C", status: "online" },
      { id: "6", name: "Nadia V.", avatar: "NV", color: "#FF7F72", status: "offline" },
    ],
  },
]

// getServers now reads REAL data: the backend exposes GET /servers (the user's own
// memberships), so servers created or joined persist across reloads. Only when no API
// URL is configured (pure offline/mock mode) does it fall back to the example server.
// getCategories/getRoles stay mocked because those endpoints still don't exist.
export async function getServers(): Promise<Server[]> {
  if (WRITE_USE_MOCK) return MOCK_SERVERS
  const res = await api<BackendServerSummary[]>("/servers")
  return res.map(toServer)
}

export async function getCategories(serverId: string): Promise<Category[]> {
  if (READ_USE_MOCK) {
    return serverId === MOCK_SERVER_ID ? MOCK_CATEGORIES : starterCategories(serverId)
  }

  const [channels, backendCategories] = await Promise.all([
    api<BackendChannel[]>(`/servers/${serverId}/channels`),
    api<BackendCategory[]>(`/servers/${serverId}/categories`),
  ])

  // Channels without a category go into a synthetic "General" section shown first.
  const uncategorized = channels.filter((ch) => !ch.category_id)
  const result: Category[] = []

  if (uncategorized.length > 0) {
    result.push({
      id: `${serverId}:general`,
      name: "General",
      position: -1,
      channels: uncategorized.map(toFrontendChannel),
    })
  }

  // Real categories, ordered by position from the backend.
  for (const cat of backendCategories) {
    const catChannels = channels.filter((ch) => ch.category_id === cat.id)
    result.push({
      id: cat.id,
      name: cat.name,
      position: cat.position,
      channels: catChannels.map(toFrontendChannel),
    })
  }

  return result
}

function toFrontendChannel(ch: BackendChannel) {
  return {
    id: ch.id,
    name: ch.name,
    type: ch.type,
    topic: ch.topic,
    categoryId: ch.category_id ?? null,
  }
}

export async function getRoles(serverId: string): Promise<RoleGroup[]> {
  // Only the example server ships with demo members. Servers the user makes or
  // joins start without a roster so they don't look pre-populated.
  if (READ_USE_MOCK) {
    return serverId === MOCK_SERVER_ID ? MOCK_ROLES : []
  }
  return api<RoleGroup[]>(`/servers/${serverId}/roles`)
}

// ---- Writes (real backend, gated by WRITE_USE_MOCK) --------------------------

const PALETTE = ["#37D6C0", "#FF7F72", "#4FD69C", "#F0C24B", "#A093FF"]

function mockDelay(ms = 700) {
  return new Promise((r) => setTimeout(r, ms))
}

// Deterministic color pick from the palette based on a simple hash of the id.
function colorFor(id: string): string {
  let hash = 0
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0
  }
  return PALETTE[hash % PALETTE.length]
}

// Initials: first letter of up to 2 words; for a single word, its first 2 chars.
function abbrFor(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return "?"
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase()
  }
  return words
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("")
}

interface BackendChannel {
  id: string
  name: string
  type: "text" | "voice"
  topic?: string | null
  category_id?: string | null
}

interface BackendCategory {
  id: string
  name: string
  position: number
}

// A server as returned by GET /servers (the sidebar list): no channels.
interface BackendServerSummary {
  id: string
  name: string
  icon_url: string | null
  banner_url: string | null
  owner_id: string
  created_at: string
  suspended?: boolean
}

// A server as returned by create/join: the summary plus its channels.
interface BackendServerOut extends BackendServerSummary {
  channels: BackendChannel[]
}

interface BackendJoinedServerOut extends BackendServerOut {
  role: "owner" | "member"
  joined: boolean
}

interface BackendInviteOut {
  id: string
  code: string
  url: string
  server_id: string
  created_by: string
  expires_at: string | null
  max_uses: number | null
  uses: number
  revoked_at: string | null
  created_at: string
}

// Builds the shareable invite URL from the CURRENT origin, so the link matches
// where the app is actually running: localhost in dev, the real domain in prod.
// On native there is no `window`, so we fall back to the configured web URL
// (EXPO_PUBLIC_WEB_URL) which must match the Android App Links host so the link
// opens the app. The backend's own `url` is ignored because it hardcodes its host.
const WEB_URL = process.env.EXPO_PUBLIC_WEB_URL ?? "https://discordia-cliente-web.vercel.app"

function inviteUrl(code: string): string {
  const origin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : WEB_URL
  return `${origin}/invite/${code}`
}

// Maps a backend ServerOut/JoinedServerOut into the rail-friendly Server shape.
function toServer(backend: BackendServerSummary): Server {
  return {
    id: backend.id,
    name: backend.name,
    abbr: abbrFor(backend.name),
    color: colorFor(backend.id),
    iconUrl: backend.icon_url ?? null,
    bannerUrl: backend.banner_url ?? null,
    ownerId: backend.owner_id,
    suspended: backend.suspended ?? false,
  }
}

function toInvite(backend: BackendInviteOut): Invite {
  return {
    id: backend.id,
    code: backend.code,
    url: inviteUrl(backend.code),
    serverId: backend.server_id,
    expiresAt: backend.expires_at,
    maxUses: backend.max_uses,
    uses: backend.uses,
    createdAt: backend.created_at,
  }
}

// HU-1: create a server. `icon` may be a web Blob or a native file descriptor.
export async function createServer(
  name: string,
  icon?: Blob | { uri: string; name: string; type: string } | null,
): Promise<Server> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    const id = "srv-" + Math.random().toString(36).slice(2, 10)
    return {
      id,
      name,
      abbr: abbrFor(name),
      color: colorFor(id),
      iconUrl: null,
    }
  }

  const fd = new FormData()
  fd.append("name", name)
  if (icon) {
    if (icon instanceof Blob) {
      fd.append("icon", icon, "icon")
    } else {
      fd.append("icon", new NativeFile(icon.uri) as any)
    }
  }
  const res = await apiUpload<BackendServerOut>("/servers", fd)
  return toServer(res)
}

// HU-2: create an invite for a server. Returns a ready-to-copy invite URL.
export async function createInvite(
  serverId: string,
  opts?: { expiresInSeconds?: number | null; maxUses?: number | null },
): Promise<Invite> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    const code = Math.random().toString(36).slice(2, 10)
    return {
      id: "inv-" + Math.random().toString(36).slice(2, 10),
      code,
      url: inviteUrl(code),
      serverId,
      expiresAt: null,
      maxUses: opts?.maxUses ?? null,
      uses: 0,
      createdAt: new Date().toISOString(),
    }
  }

  const res = await api<BackendInviteOut>(`/servers/${serverId}/invites`, {
    method: "POST",
    body: JSON.stringify({
      expires_in_seconds: opts?.expiresInSeconds ?? null,
      max_uses: opts?.maxUses ?? null,
    }),
  })
  return toInvite(res)
}

// HU-2 (CA4): list a server's active invites so the owner can review and revoke.
export async function listInvites(serverId: string): Promise<Invite[]> {
  if (WRITE_USE_MOCK) {
    await mockDelay(400)
    return []
  }

  const res = await api<BackendInviteOut[]>(`/servers/${serverId}/invites`)
  return res.map(toInvite)
}

// HU-2 (CA4): revoke an invite. Backend returns 204 No Content on success.
export async function revokeInvite(serverId: string, inviteId: string): Promise<void> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return
  }

  await api<void>(`/servers/${serverId}/invites/${inviteId}`, { method: "DELETE" })
}

// HU-3: join a server via an invite code. `joined` is false if already a member.
export async function joinServer(
  code: string,
): Promise<{ server: Server; joined: boolean }> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    const id = "srv-" + Math.random().toString(36).slice(2, 10)
    return {
      server: {
        id,
        name: "Servidor " + code.slice(0, 4).toUpperCase(),
        abbr: abbrFor(code),
        color: colorFor(id),
        iconUrl: null,
      },
      joined: true,
    }
  }

  const known = await getServers()
    .then((list) => new Set(list.map((s) => s.id)))
    .catch(() => null)
  let failedTransiently = false
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await api<BackendJoinedServerOut>(
        `/invites/${encodeURIComponent(code)}/join`,
        { method: "POST" },
      )
      return { server: toServer(res), joined: res.joined }
    } catch (err) {
      const transient = isTransientFailure(err)
      failedTransiently ||= transient
      if (failedTransiently && known) {
        const joined = await getServers()
          .then((list) => list.find((s) => !known.has(s.id)))
          .catch(() => undefined)
        if (joined) return { server: joined, joined: true }
      }
      if (!transient || attempt >= JOIN_RETRY_DELAYS_MS.length) throw err
      await new Promise((resolve) => setTimeout(resolve, JOIN_RETRY_DELAYS_MS[attempt]))
    }
  }
}

const JOIN_RETRY_DELAYS_MS = [1_500, 3_000]

function isTransientFailure(err: unknown): boolean {
  return (err instanceof ApiError && err.status >= 500) || err instanceof RequestTimeoutError || err instanceof TypeError
}

// HU-5: leave a server. Backend returns 204 No Content on success.
// Errors (403/404/409) arrive as ApiError whose `message` carries the backend detail.
export async function leaveServer(serverId: string): Promise<void> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return
  }

  await api<void>("/servers/" + serverId + "/members/me", { method: "DELETE" })
}

export async function deleteServer(serverId: string, confirmationName: string): Promise<void> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return
  }

  await api<void>("/servers/" + serverId, {
    method: "DELETE",
    body: JSON.stringify({ confirmation_name: confirmationName }),
  })
}

// HU-4 (#95): edit a server's banner. Admin-only — the backend answers 403 when
// the caller lacks admin permissions (CA2), and 422 when the image's format or
// size is unsupported, saving nothing in that case (CA3). Sent as a multipart
// PATCH with a single `banner` file field, mirroring how createServer uploads
// the icon. Returns the updated server so the new banner shows for everyone once
// it persists (CA1). `banner` is a web Blob or a native file descriptor.
type ServerImageUpload = Blob | { uri: string; name: string; type: string }

// HU-4: edit the server's general settings (name, icon and/or banner) in a
// single PATCH. Only the fields that are passed get sent; the backend rejects
// an empty patch with 422, so the caller must send at least one.
export async function updateServer(
  serverId: string,
  fields: { name?: string; icon?: ServerImageUpload; banner?: ServerImageUpload },
): Promise<Server> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    const existing = MOCK_SERVERS.find((s) => s.id === serverId)
    const name = fields.name ?? existing?.name ?? "Servidor"
    const blobUrl = (img?: ServerImageUpload) =>
      img && typeof URL !== "undefined" && img instanceof Blob ? URL.createObjectURL(img) : null
    return {
      id: serverId,
      name,
      abbr: abbrFor(name),
      color: colorFor(serverId),
      iconUrl: blobUrl(fields.icon) ?? existing?.iconUrl ?? null,
      bannerUrl: blobUrl(fields.banner) ?? existing?.bannerUrl ?? null,
    }
  }

  const fd = new FormData()
  if (fields.name !== undefined) fd.append("name", fields.name)
  const appendImage = (field: string, img?: ServerImageUpload) => {
    if (!img) return
    if (img instanceof Blob) fd.append(field, img, field)
    else fd.append(field, new NativeFile(img.uri) as any)
  }
  appendImage("icon", fields.icon)
  appendImage("banner", fields.banner)
  const res = await apiUpload<BackendServerSummary>("/servers/" + serverId, fd, "PATCH")
  return toServer(res)
}

// Optional preview of an invite before joining (HU-3 optional).
export async function resolveInvite(code: string): Promise<Invite> {
  if (WRITE_USE_MOCK) {
    await mockDelay(400)
    return {
      id: "inv-preview",
      code,
      url: inviteUrl(code),
      serverId: "srv-preview",
      expiresAt: null,
      maxUses: null,
      uses: 0,
      createdAt: new Date().toISOString(),
    }
  }

  const res = await api<BackendInviteOut>(`/invites/${encodeURIComponent(code)}`)
  return toInvite(res)
}

interface BackendServerMember {
  user_id: string
  role: "owner" | "member"
  joined_at: string
}

// Lists a server's members (HU-7 support: lets the owner pick who to transfer
// ownership to). The servers backend only stores ids + roles, so names and
// avatars are hydrated from the auth service in a single batch call and merged.
// A member whose public profile can't be resolved still appears, with a neutral
// fallback name, so the roster is never silently short.
export async function getCommonServers(userId: string): Promise<Server[]> {
  if (WRITE_USE_MOCK) {
    await mockDelay(400)
    return []
  }

  const res = await api<BackendServerSummary[]>(`/servers/common/${userId}`)
  return res.map(toServer)
}

// Hydrates a list of backend member rows (user id + role + joined_at) into the
// UI `ServerMember` shape: names, avatars and statuses come from the auth
// service in a single batch call and are merged by id. A member whose public
// profile can't be resolved still appears, with a neutral fallback name, so the
// list is never silently short. Shared by getServerMembers and getRoleMembers
// so both resolve profiles identically and preserve the backend's order.
async function toServerMembers(rows: BackendServerMember[]): Promise<ServerMember[]> {
  const profiles = await getUsersBatch(rows.map((row) => row.user_id))
  const byId = new Map(profiles.map((profile) => [profile.id, profile]))

  return rows.map((row) => {
    const profile = byId.get(row.user_id)
    const name = profile?.name ?? "Usuario"
    return {
      userId: row.user_id,
      role: row.role,
      name,
      avatar: abbrFor(name),
      avatarUrl: profile?.avatarUrl ?? null,
      status: profile?.status ?? "offline",
      customStatus: profile?.customStatus ?? null,
      joinedAt: row.joined_at,
    }
  })
}

export async function getServerMembers(serverId: string): Promise<ServerMember[]> {
  if (WRITE_USE_MOCK) {
    await mockDelay(500)
    return []
  }

  const rows = await api<BackendServerMember[]>(`/servers/${serverId}/members`)
  return toServerMembers(rows)
}

// HU-8: lists the members that have a given role, so an admin can audit who has
// access to what. The backend returns the same member shape and order as the
// server members list (owner first, then by join date), so profiles are
// resolved identically via toServerMembers. The backend answers 403 when the
// caller isn't a member or lacks MANAGE_ROLES, and 404 when the server or role
// doesn't exist (or the role belongs to another server). Empty array when
// nobody has the role.
export async function getRoleMembers(serverId: string, roleId: string): Promise<ServerMember[]> {
  if (WRITE_USE_MOCK) {
    await mockDelay(500)
    return []
  }

  const rows = await api<BackendServerMember[]>(`/servers/${serverId}/roles/${roleId}/members`)
  return toServerMembers(rows)
}

// ---- Channels: delete + update -----------------------------------------------

// Delete a channel. Backend returns 204 No Content on success.
export async function deleteChannel(serverId: string, channelId: string): Promise<void> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return
  }
  await api<void>(`/servers/${serverId}/channels/${channelId}`, { method: "DELETE" })
}

// Update a channel's name, topic and/or category. Returns the updated channel.
export async function updateChannel(
  serverId: string,
  channelId: string,
  data: { name?: string; topic?: string | null; category_id?: string | null },
): Promise<BackendChannel> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return { id: channelId, name: data.name ?? "canal", type: "text", topic: data.topic ?? null, category_id: data.category_id ?? null }
  }
  return api<BackendChannel>(`/servers/${serverId}/channels/${channelId}`, {
    method: "PATCH",
    body: JSON.stringify(data),
  })
}

// Create a channel inside a server. Returns the new channel.
export async function createChannel(
  serverId: string,
  data: { name: string; type: "text" | "voice"; category_id?: string | null },
): Promise<BackendChannel> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    const id = "ch-" + Math.random().toString(36).slice(2, 10)
    return { id, name: data.name, type: data.type, topic: null, category_id: data.category_id ?? null }
  }
  return api<BackendChannel>(`/servers/${serverId}/channels`, {
    method: "POST",
    body: JSON.stringify(data),
  })
}

// ---- HU-7: per-channel role permission overrides ----------------------------

// A channel overwrite as returned by the backend (snake_case `role_id`).
interface BackendChannelOverwrite {
  role_id: string
  allow: string[]
  deny: string[]
}

function toChannelOverwrite(backend: BackendChannelOverwrite): ChannelOverwrite {
  return { roleId: backend.role_id, allow: backend.allow, deny: backend.deny }
}

// HU-7: list every role's permission overwrite for a channel. A role with no
// overwrite simply isn't in the list (its permissions are fully inherited).
// `channelId` is the real backend channel id (the same one updateChannel uses).
export async function getChannelOverwrites(
  serverId: string,
  channelId: string,
): Promise<ChannelOverwrite[]> {
  if (WRITE_USE_MOCK) {
    await mockDelay(400)
    return []
  }
  const res = await api<BackendChannelOverwrite[]>(
    `/servers/${serverId}/channels/${channelId}/overwrites`,
  )
  return res.map(toChannelOverwrite)
}

// HU-7: create or replace a role's overwrite for a channel. The backend replaces
// the whole allow/deny pair, so the COMPLETE desired lists are always sent. When
// BOTH lists are empty the backend deletes the overwrite (the role goes back to
// fully inheriting). Admin-only — the backend answers 403 when the caller lacks
// permission (or grants/denies a permission they don't hold), 404 when the
// channel or role no longer exists, and 422 when a permission isn't valid for a
// channel. The response body (the stored overwrite) isn't read back: the caller
// already holds the computed allow/deny it just sent.
export async function setChannelOverwrite(
  serverId: string,
  channelId: string,
  roleId: string,
  allow: string[],
  deny: string[],
): Promise<void> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return
  }
  await api<void>(`/servers/${serverId}/channels/${channelId}/overwrites/${roleId}`, {
    method: "PUT",
    body: JSON.stringify({ allow, deny }),
  })
}

// HU-7: remove a role's overwrite for a channel (DELETE → 204, idempotent). The
// role goes back to fully inheriting its server-level permissions. Same admin/403
// rules as setChannelOverwrite.
export async function deleteChannelOverwrite(
  serverId: string,
  channelId: string,
  roleId: string,
): Promise<void> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return
  }
  await api<void>(`/servers/${serverId}/channels/${channelId}/overwrites/${roleId}`, {
    method: "DELETE",
  })
}

// ---- Channels: reorder ------------------------------------------------------

// Reorder all channels in a server. `channelIds` is the full list in the desired order.
export async function reorderChannels(
  serverId: string,
  channelIds: string[],
): Promise<BackendChannel[]> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return channelIds.map((id, i) => ({ id, name: `ch-${i}`, type: "text" as const, topic: null }))
  }
  return api<BackendChannel[]>(`/servers/${serverId}/channels/reorder`, {
    method: "PUT",
    body: JSON.stringify({ channel_ids: channelIds }),
  })
}

// ---- HU-7: ownership transfer -----------------------------------------------

interface BackendOwnershipTransfer {
  id: string
  server_id: string
  from_user_id: string
  to_user_id: string
  status: "pending" | "accepted" | "rejected" | "cancelled"
  created_at: string
  resolved_at: string | null
}

function toOwnershipTransfer(backend: BackendOwnershipTransfer): OwnershipTransfer {
  return {
    id: backend.id,
    serverId: backend.server_id,
    fromUserId: backend.from_user_id,
    toUserId: backend.to_user_id,
    status: backend.status,
    createdAt: backend.created_at,
    resolvedAt: backend.resolved_at,
  }
}

// Synthetic transfer used in mock mode so the flow is exercisable offline.
function mockTransfer(
  serverId: string,
  toUserId: string,
  status: OwnershipTransfer["status"],
): OwnershipTransfer {
  return {
    id: "tr-" + Math.random().toString(36).slice(2, 10),
    serverId,
    fromUserId: "mock-owner",
    toUserId,
    status,
    createdAt: new Date().toISOString(),
    resolvedAt: status === "pending" ? null : new Date().toISOString(),
  }
}

// Owner starts a transfer of the server's ownership to another member.
export async function startOwnershipTransfer(
  serverId: string,
  toUserId: string,
): Promise<OwnershipTransfer> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return mockTransfer(serverId, toUserId, "pending")
  }

  const res = await api<BackendOwnershipTransfer>(
    `/servers/${serverId}/ownership-transfer`,
    { method: "POST", body: JSON.stringify({ to_user_id: toUserId }) },
  )
  return toOwnershipTransfer(res)
}

// Returns the pending transfer relevant to the caller (as sender or recipient),
// or null when there is none. The backend answers 404 for "no pending transfer",
// which is a normal empty state here, not an error to surface.
export async function getPendingTransfer(
  serverId: string,
): Promise<OwnershipTransfer | null> {
  if (WRITE_USE_MOCK) {
    await mockDelay(400)
    return null
  }

  try {
    const res = await api<BackendOwnershipTransfer>(
      `/servers/${serverId}/ownership-transfer`,
    )
    return toOwnershipTransfer(res)
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null
    throw err
  }
}

// Recipient accepts the pending transfer: they become the new owner.
export async function acceptOwnershipTransfer(
  serverId: string,
): Promise<OwnershipTransfer> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return mockTransfer(serverId, "mock-recipient", "accepted")
  }

  const res = await api<BackendOwnershipTransfer>(
    `/servers/${serverId}/ownership-transfer/accept`,
    { method: "POST" },
  )
  return toOwnershipTransfer(res)
}

// Recipient rejects the pending transfer: ownership stays with the sender.
export async function rejectOwnershipTransfer(
  serverId: string,
): Promise<OwnershipTransfer> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return mockTransfer(serverId, "mock-recipient", "rejected")
  }

  const res = await api<BackendOwnershipTransfer>(
    `/servers/${serverId}/ownership-transfer/reject`,
    { method: "POST" },
  )
  return toOwnershipTransfer(res)
}

// ---- HU-5 (#92): roles -------------------------------------------------------

// A real role as returned by the roles endpoints (RoleOut).
interface BackendRole {
  id: string
  server_id: string
  name: string
  permissions: string[]
  position: number
  created_at: string
}

function toServerRole(backend: BackendRole): ServerRole {
  return {
    id: backend.id,
    serverId: backend.server_id,
    name: backend.name,
    permissions: backend.permissions,
    position: backend.position,
  }
}

// The server's real role list (GET /servers/{id}/roles). Distinct from getRoles,
// which returns the member roster grouped for the sidebar; this feeds the role
// manager. Ordered by the backend's `position`.
export async function getServerRoles(serverId: string): Promise<ServerRole[]> {
  if (WRITE_USE_MOCK) {
    await mockDelay(400)
    return []
  }
  const res = await api<BackendRole[]>(`/servers/${serverId}/roles`)
  return res.map(toServerRole)
}

// The id of the server's default role (the one assigned to new members), or null
// when none is set. The UI uses it to block deletion of that role, which the
// backend rejects with 409 (a default role can't be deleted).
export async function getDefaultRoleId(serverId: string): Promise<string | null> {
  if (WRITE_USE_MOCK) {
    await mockDelay(300)
    return null
  }
  const res = await api<{ server_id: string; role: BackendRole | null }>(
    `/servers/${serverId}/default-role`,
  )
  return res.role?.id ?? null
}

// HU-4 (#95): set the server's default role (the one new members auto-receive).
// Admin-only — the backend answers 403 when the caller lacks
// MANAGE_ROLES/ADMINISTRATOR, or tries to set a role whose permissions they
// don't hold themselves. Sent as PUT with a single `role_id` field, and the
// response mirrors GET /default-role (`{ server_id, role }`), so the new default
// role id is read back the same way getDefaultRoleId reads it.
export async function setDefaultRole(serverId: string, roleId: string): Promise<string | null> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return roleId
  }
  const res = await api<{ server_id: string; role: BackendRole | null }>(
    `/servers/${serverId}/default-role`,
    {
      method: "PUT",
      body: JSON.stringify({ role_id: roleId }),
    },
  )
  return res.role?.id ?? roleId
}

// HU-5 (#92): permanently delete a role. Admin-only — the backend answers 403
// when the caller lacks admin permissions (CA2), and 409 when the role is the
// server's default role or an `administrator` role the caller holds. On success
// (204) the members that had the role lose its permissions (CA1).
export async function deleteRole(serverId: string, roleId: string): Promise<void> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return
  }
  await api<void>(`/servers/${serverId}/roles/${roleId}`, { method: "DELETE" })
}

// HU-1: create a role in a server. Admin-only — the backend assigns the default
// permissions and position, so the frontend only sends the name. The backend
// answers 403 when the caller lacks MANAGE_ROLES/ADMINISTRATOR (CA2), 409 when a
// role with that name already exists, and 422 when the name is empty or longer
// than 100 chars. On success (201) it returns the created role (same RoleOut
// shape as the roles listed by getServerRoles).
export async function createRole(serverId: string, name: string): Promise<ServerRole> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    const id = "role-" + Math.random().toString(36).slice(2, 10)
    return { id, serverId, name, permissions: [], position: 0 }
  }
  const res = await api<BackendRole>(`/servers/${serverId}/roles`, {
    method: "POST",
    body: JSON.stringify({ name }),
  })
  return toServerRole(res)
}

// HU-2: edit a role's permissions. Admin-only. The backend REPLACES the whole
// permission mask, so the COMPLETE desired list is always sent (an empty array
// clears every permission). It answers 403 when the caller lacks
// MANAGE_ROLES/ADMINISTRATOR or tries to grant/remove a permission they don't
// hold themselves (CA3), 409 when removing `administrator` from the caller's own
// role (CA2; the owner is exempt), and 422 when a permission name is invalid. On
// success (200) it returns the updated role (same RoleOut shape as getServerRoles).
export async function updateRolePermissions(
  serverId: string,
  roleId: string,
  permissions: string[],
): Promise<ServerRole> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return { id: roleId, serverId, name: "Rol", permissions, position: 0 }
  }
  const res = await api<BackendRole>(`/servers/${serverId}/roles/${roleId}`, {
    method: "PATCH",
    body: JSON.stringify({ permissions }),
  })
  return toServerRole(res)
}

// HU-6: reorder the server's role hierarchy. `roleIds` is the COMPLETE list of
// the server's roles, each exactly once, in the desired order (first = position
// 1 = top). Admin-only — the backend answers 403 when the caller lacks
// MANAGE_ROLES/ADMINISTRATOR or the new order would place a role at/above the
// caller's own level (hierarchy violation; the owner is exempt), 404 when the
// server doesn't exist, and 422 when the list is empty, has duplicates, carries
// ids from another server, or is incomplete. On success (200) it returns the
// already-reordered role list (position 1..N), mapped like getServerRoles so the
// modal can replace its list in place without a reload.
export async function reorderRoles(serverId: string, roleIds: string[]): Promise<ServerRole[]> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return roleIds.map((id, i) => ({ id, serverId, name: `Rol ${i + 1}`, permissions: [], position: i + 1 }))
  }
  const res = await api<BackendRole[]>(`/servers/${serverId}/roles/reorder`, {
    method: "PUT",
    body: JSON.stringify({ role_ids: roleIds }),
  })
  return res.map(toServerRole)
}

// ---- HU-3: assign/remove a role to/from a member ----------------------------

// A member's roles (GET /servers/{id}/members/{userId}/roles → MemberRolesOut,
// the same shape getMemberPermissions reads). Mapped through toServerRole so the
// role selector can pre-check the ones the member already has. Ordered by the
// backend's `position`, like getServerRoles.
export async function getMemberRoles(serverId: string, userId: string): Promise<ServerRole[]> {
  if (WRITE_USE_MOCK) {
    await mockDelay(300)
    return []
  }
  const res = await api<{ user_id: string; roles: BackendRole[] }>(
    `/servers/${serverId}/members/${userId}/roles`,
  )
  return res.roles.map(toServerRole)
}

// HU-3: assign a role to a member (PUT, no body, idempotent). Admin-only — the
// backend answers 403 when the caller lacks MANAGE_ROLES/ADMINISTRATOR or tries
// to assign a role whose permissions they don't hold themselves. The response
// carries no meaningful body, so nothing is mapped. Member permissions are the
// backend-computed union of their roles; the frontend computes nothing.
export async function assignRoleToMember(
  serverId: string,
  userId: string,
  roleId: string,
): Promise<void> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return
  }
  await api<void>(`/servers/${serverId}/members/${userId}/roles/${roleId}`, { method: "PUT" })
}

// HU-3: remove a role from a member (DELETE → 204, idempotent). Same admin/403
// rules as assignRoleToMember. On success (204) the client returns undefined.
export async function removeRoleFromMember(
  serverId: string,
  userId: string,
  roleId: string,
): Promise<void> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return
  }
  await api<void>(`/servers/${serverId}/members/${userId}/roles/${roleId}`, { method: "DELETE" })
}

// The permission strings the current user holds in a server, flattened across
// all their roles (GET /servers/{id}/members/{id}/roles → MemberRolesOut). Lets
// the UI surface admin-only actions without inventing any permission logic: it
// reads the backend's own `permissions` arrays. Returns [] on any failure, so a
// caller that can't confirm admin simply falls back to owner-only gating.
export async function getMemberPermissions(
  serverId: string,
  userId: string,
): Promise<string[]> {
  if (WRITE_USE_MOCK) {
    await mockDelay(300)
    return []
  }
  try {
    const res = await api<{ user_id: string; roles: BackendRole[] }>(
      `/servers/${serverId}/members/${userId}/roles`,
    )
    const permissions = new Set<string>()
    for (const role of res.roles) {
      for (const permission of role.permissions) permissions.add(permission)
    }
    return Array.from(permissions)
  } catch {
    return []
  }
}

// ---- Moderation: bans (HU-25 / HU-26) -----------------------------------------

interface BackendBan {
  user_id: string
  banned_by: string
  reason: string | null
  created_at: string
}

interface BackendMyPermissions {
  server_id: string
  is_owner: boolean
  permissions: string[]
  muted_until?: string | null
}

// The caller's effective permissions in a server, to show only the actions
// that will succeed.
export async function getMyServerPermissions(serverId: string): Promise<MyServerPermissions> {
  if (WRITE_USE_MOCK) {
    await mockDelay(300)
    return { isOwner: true, permissions: [], mutedUntil: null }
  }

  const res = await api<BackendMyPermissions>(`/servers/${serverId}/members/me/permissions`)
  return { isOwner: res.is_owner, permissions: res.permissions, mutedUntil: res.muted_until ?? null }
}

interface BackendMyChannelPermissions {
  server_id: string
  channel_id: string
  is_owner: boolean
  permissions: string[]
  can_send: boolean
}

// The caller's effective permissions in a specific text channel (HU-7 overrides
// applied). `canSend` is the backend's own SEND_MESSAGES verdict, used to gate
// the composer. The backend re-checks on POST, so this only hides a field that
// would fail anyway. A non-403/423 failure is the caller's to handle (it must
// NOT disable the composer on a transient error).
export async function getMyChannelPermissions(
  serverId: string,
  channelId: string,
): Promise<MyChannelPermissions> {
  if (WRITE_USE_MOCK) {
    await mockDelay(300)
    return { isOwner: true, permissions: [], canSend: true, canMentionEveryone: true, canManageMessages: true }
  }

  const res = await api<BackendMyChannelPermissions>(
    `/servers/${serverId}/channels/${channelId}/members/me/permissions`,
  )
  return {
    isOwner: res.is_owner,
    permissions: res.permissions,
    canSend: res.can_send,
    canMentionEveryone:
      res.is_owner ||
      res.permissions.includes(ADMIN_PERMISSION) ||
      res.permissions.includes(MENTION_EVERYONE_PERMISSION),
    canManageMessages:
      res.is_owner ||
      res.permissions.includes(ADMIN_PERMISSION) ||
      res.permissions.includes(MANAGE_MESSAGES_PERMISSION),
  }
}

// HU-25: ban a user. Banning someone already banned is idempotent (200 with the
// existing ban). 403 covers missing permission, the owner and an equal or
// higher role; the backend detail says which.
export async function banMember(serverId: string, userId: string, reason?: string): Promise<void> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return
  }

  const trimmed = reason?.trim()
  await api<BackendBan>(`/servers/${serverId}/bans/${userId}`, {
    method: "PUT",
    body: JSON.stringify({ reason: trimmed ? trimmed : null }),
  })
}

// HU-26: the server's active bans, most recent first, with names resolved.
export async function listBans(serverId: string): Promise<ServerBan[]> {
  if (WRITE_USE_MOCK) {
    await mockDelay(400)
    return []
  }

  const rows = await api<BackendBan[]>(`/servers/${serverId}/bans`)
  const ids = Array.from(new Set(rows.flatMap((row) => [row.user_id, row.banned_by])))
  const profiles = ids.length > 0 ? await getUsersBatch(ids) : []
  const byId = new Map(profiles.map((profile) => [profile.id, profile]))

  return rows.map((row) => {
    const profile = byId.get(row.user_id)
    const name = profile?.name ?? "Usuario"
    return {
      userId: row.user_id,
      name,
      avatar: abbrFor(name),
      avatarUrl: profile?.avatarUrl ?? null,
      bannedBy: row.banned_by,
      bannedByName: byId.get(row.banned_by)?.name ?? "Usuario",
      reason: row.reason,
      createdAt: row.created_at,
    }
  })
}

// HU-26: lift a ban. 204 on success; the user can rejoin with a valid invite.
export async function unbanMember(serverId: string, userId: string): Promise<void> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return
  }

  await api<void>(`/servers/${serverId}/bans/${userId}`, { method: "DELETE" })
}

// HU-59: kick a member. Unlike a ban, nothing is recorded: they can rejoin with a
// new invite. Requires KICK_MEMBERS and outranking the target (checked server-side).
export async function kickMember(serverId: string, userId: string): Promise<void> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return
  }

  await api<void>(`/servers/${serverId}/members/${userId}`, { method: "DELETE" })
}

// ---- Moderation: temporary mutes (HU-60) -------------------------------------

export const MODERATE_MEMBERS_PERMISSION = "moderate_members"

// Durations offered when muting, in seconds. The backend accepts 60 s to 28 days.
export const MUTE_DURATIONS: { label: string; seconds: number }[] = [
  { label: "1 minuto", seconds: 60 },
  { label: "5 minutos", seconds: 5 * 60 },
  { label: "10 minutos", seconds: 10 * 60 },
  { label: "1 hora", seconds: 60 * 60 },
  { label: "1 día", seconds: 24 * 60 * 60 },
  { label: "1 semana", seconds: 7 * 24 * 60 * 60 },
]

interface BackendMute {
  user_id: string
  muted_by: string
  reason: string | null
  created_at: string
  expires_at: string
}

// HU-60: mute a member for `seconds`. Muting someone already muted replaces the
// duration. Requires MODERATE_MEMBERS and outranking the target (server-side).
export async function muteMember(
  serverId: string,
  userId: string,
  seconds: number,
  reason: string,
): Promise<void> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return
  }

  const trimmed = reason.trim()
  await api<BackendMute>(`/servers/${serverId}/members/${userId}/mute`, {
    method: "PUT",
    body: JSON.stringify({ duration_seconds: seconds, reason: trimmed ? trimmed : null }),
  })
}

// HU-60 CA3: lift a mute before it ends.
export async function unmuteMember(serverId: string, userId: string): Promise<void> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return
  }

  await api<void>(`/servers/${serverId}/members/${userId}/mute`, { method: "DELETE" })
}

// HU-60: active mutes, as user id -> ISO end. Only moderators may list them.
export async function listMutes(serverId: string): Promise<Record<string, string>> {
  if (WRITE_USE_MOCK) {
    await mockDelay(300)
    return {}
  }

  const rows = await api<BackendMute[]>(`/servers/${serverId}/mutes`)
  return Object.fromEntries(rows.map((row) => [row.user_id, row.expires_at]))
}

// ---- Moderation: banned words (HU-63) ----------------------------------------

// Mirrored from microservicio-servidores: one word of up to 50 characters, at
// most 100 per server. The backend stores them lowercase and without accents,
// and mensajes rejects (422) any message or edit that contains one.
export const BANNED_WORD_MAX = 50
export const BANNED_WORDS_MAX_PER_SERVER = 100

export interface BannedWord {
  word: string
  createdBy: string
  createdAt: string
}

interface BackendBannedWord {
  word: string
  created_by: string
  created_at: string
}

function toBannedWord(row: BackendBannedWord): BannedWord {
  return { word: row.word, createdBy: row.created_by, createdAt: row.created_at }
}

// HU-63: the server's list, alphabetically. Requires MODERATE_MEMBERS.
export async function listBannedWords(serverId: string): Promise<BannedWord[]> {
  if (WRITE_USE_MOCK) {
    await mockDelay(300)
    return []
  }

  const rows = await api<BackendBannedWord[]>(`/servers/${serverId}/banned-words`)
  return rows.map(toBannedWord)
}

// HU-63: add a word. Adding one that's already there (in any case or accents)
// is a no-op that returns the stored one.
export async function addBannedWord(serverId: string, word: string): Promise<BannedWord> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return { word: word.trim().toLowerCase(), createdBy: "", createdAt: new Date().toISOString() }
  }

  const row = await api<BackendBannedWord>(
    `/servers/${serverId}/banned-words/${encodeURIComponent(word.trim())}`,
    { method: "PUT" },
  )
  return toBannedWord(row)
}

// HU-63: remove a word from the list.
export async function removeBannedWord(serverId: string, word: string): Promise<void> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return
  }

  await api<void>(`/servers/${serverId}/banned-words/${encodeURIComponent(word)}`, { method: "DELETE" })
}

// ---- HU-4: categories --------------------------------------------------------

// Create a category in a server. Requires MANAGE_CHANNELS.
export async function createCategory(
  serverId: string,
  name: string,
): Promise<BackendCategory> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return { id: "cat-" + Math.random().toString(36).slice(2, 10), name, position: 0 }
  }
  return api<BackendCategory>(`/servers/${serverId}/categories`, {
    method: "POST",
    body: JSON.stringify({ name }),
  })
}

// Rename a category. Requires MANAGE_CHANNELS.
export async function updateCategory(
  serverId: string,
  categoryId: string,
  name: string,
): Promise<BackendCategory> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return { id: categoryId, name, position: 0 }
  }
  return api<BackendCategory>(`/servers/${serverId}/categories/${categoryId}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  })
}

// Delete a category. Its channels become uncategorized. Requires MANAGE_CHANNELS.
export async function deleteCategory(
  serverId: string,
  categoryId: string,
): Promise<void> {
  if (WRITE_USE_MOCK) {
    await mockDelay()
    return
  }
  await api<void>(`/servers/${serverId}/categories/${categoryId}`, { method: "DELETE" })
}
