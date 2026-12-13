import type {
  AlertFeed,
  BillingStatus,
  BiltStatus,
  RestockOrder,
  RestockState,
  CameraList,
  CaptureInput,
  CaptureMetadata,
  CaptureResponse,
  Frame,
  HealthResponse,
  Inventory,
  ItemList,
  ItemSample,
  MemoryPage,
  MemorySource,
  ObjectHistory,
  ObjectJourney,
  ObjectList,
  PhotoKind,
  PlaceholderFeature,
  Plan,
  SearchResponse,
  Shelf,
  SpaceState,
  RigAction,
  RigStatus,
  Stats,
  StockEvents,
  SuggestionProfile,
  SuggestionMode,
  SuggestionRequest,
  SuggestionRun,
  PaidTier,
  TierId,
  WatchFrameResponse,
  Zone,
} from "@/types";

// Empty = same origin: requests go to /api/* and Next proxies them to the
// backend (see next.config.ts). Set NEXT_PUBLIC_API_URL to call a backend directly.
export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/$/, "");

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Set on 402 (feature not in the plan): the plan that unlocks it. */
    readonly requiredTier: TierId | null = null,
    /** Backend error code, e.g. "upgrade_required" or "plan_required" (trial over). */
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "ApiError";
  }

  get isUpgrade(): boolean {
    return this.status === 402;
  }
}

/** Fired on window for every 402 so one banner can offer the upgrade anywhere. */
export const UPGRADE_EVENT = "recall:upgrade";
export interface UpgradeEventDetail {
  message: string;
  requiredTier: TierId | null;
  /** "plan_required": the trial is over and the app is locked until a plan is picked. */
  code: string | null;
}

interface ErrorBody {
  detail?: string | { msg: string; loc?: (string | number)[] }[];
  required_tier?: TierId | null;
  error?: string;
}

function messageFrom(body: ErrorBody | null, status: number): string {
  const detail = body?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail) && detail.length > 0) {
    return detail.map((d) => `${d.loc?.slice(1).join(".") || "request"}: ${d.msg}`).join("; ");
  }
  return `Request failed with status ${status}`;
}

const NETWORK_ERROR = "Can’t reach Recall. Check that this device is on the same Wi-Fi or hotspot.";

// Signed-in user's access token (set by AuthProvider; null in local dev).
let accessToken: string | null = null;
let onUnauthorized: (() => void) | null = null;

export function setAccessToken(token: string | null) {
  accessToken = token;
}

export function setUnauthorizedHandler(handler: (() => void) | null) {
  onUnauthorized = handler;
}

/** API URLs used directly by <img> (frames, item photos, live stream) can't
 *  send headers, so the token goes in the query string (GET only). */
export function withToken(url: string): string {
  const isApi = url.startsWith(`${API_URL}/api/`) || url.startsWith("/api/");
  if (!accessToken || !isApi) return url;
  return `${url}${url.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(accessToken)}`;
}

const UNREACHABLE = "Recall isn’t answering. Trying again…";

function authFetch(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  return fetch(`${API_URL}${path}`, { cache: "no-store", ...init, headers });
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await authFetch(path, init);
  } catch {
    if (init?.signal?.aborted) throw new ApiError("Upload interrupted or timed out. Retrying…", 0);
    throw new ApiError(NETWORK_ERROR, 0);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ErrorBody | null;
    // The dev proxy answers 500 with a non-JSON body when FastAPI is down.
    if (!body && res.status >= 500) throw new ApiError(UNREACHABLE, res.status);
    if (res.status === 401 && accessToken) onUnauthorized?.();
    const error = new ApiError(messageFrom(body, res.status), res.status, body?.required_tier ?? null, body?.error ?? null);
    if (error.isUpgrade && typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent<UpgradeEventDetail>(UPGRADE_EVENT, {
          detail: { message: error.message, requiredTier: error.requiredTier, code: error.code },
        }),
      );
    }
    throw error;
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

async function upload<T>(path: string, body: FormData, run?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (run?.aborted) cancel();
  run?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 30_000);
  try {
    return await request<T>(path, { method: "POST", body, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    run?.removeEventListener("abort", cancel);
  }
}

/** Local-mode image URLs are relative API paths; Supabase signed URLs are absolute. */
export function resolveImageUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  return url.startsWith("/") ? withToken(`${API_URL}${url}`) : url;
}

export const api = {
  deleteAccount: () => request<void>("/api/account", { method: "DELETE" }),
  health: () => request<HealthResponse>("/api/health"),
  stats: () => request<Stats>("/api/stats"),

  /** device: a camera's device_id, "manual", or undefined for everything. */
  listMemories: (limit = 20, offset = 0, device?: string, objectId?: string) =>
    request<MemoryPage>(
      `/api/memories?limit=${limit}&offset=${offset}${device ? `&device=${encodeURIComponent(device)}` : ""}${objectId ? `&object_id=${objectId}` : ""}`,
    ),
  /** "Yes, that's it": the sighting is no longer a guess. */
  confirmSighting: (observationId: string) => request<void>(`/api/observations/${observationId}/confirm`, { method: "POST" }),
  /** "That's not it": forget the sighting, keep the picture. */
  removeSighting: (observationId: string) => request<void>(`/api/observations/${observationId}`, { method: "DELETE" }),
  memorySources: () => request<MemorySource[]>("/api/memories/sources"),

  // Alerts (an item moved or disappeared)
  alertEvents: (since?: string | null) =>
    request<AlertFeed>(`/api/alerts/events${since ? `?since=${encodeURIComponent(since)}` : ""}`),
  addAlertRule: (name: string) =>
    request<void>(`/api/alerts/rules/${encodeURIComponent(name)}`, { method: "PUT" }),
  removeAlertRule: (name: string) =>
    request<void>(`/api/alerts/rules/${encodeURIComponent(name)}`, { method: "DELETE" }),

  // Inventory (shelf areas and how full they are)
  inventory: () => request<Inventory>("/api/inventory"),
  addShelf: (shelf: { device_id: string; product: string; zone: Zone; low_at: number }) =>
    request<Shelf>("/api/inventory", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(shelf),
    }),
  editShelf: (id: string, values: { product: string; low_at: number }) =>
    request<Shelf>(`/api/inventory/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    }),
  deleteShelf: (id: string) => request<void>(`/api/inventory/${id}`, { method: "DELETE" }),
  /** Use the camera's current view as the shelf's full or empty photo. */
  takeShelfPhoto: (id: string, kind: PhotoKind) =>
    request<Shelf>(`/api/inventory/${id}/photos/${kind}`, { method: "POST" }),
  shelfPhotoUrl: (id: string, kind: PhotoKind, version: string | number) =>
    withToken(`${API_URL}/api/inventory/${id}/photos/${kind}?v=${encodeURIComponent(String(version))}`),
  /** Without `since`: the latest events. With it: only newer ones. */
  stockEvents: (since?: string | null) =>
    request<StockEvents>(`/api/inventory/events${since ? `?since=${encodeURIComponent(since)}` : ""}`),

  // My items (recognizing the user's own things)
  listItems: () => request<ItemList>("/api/items"),
  addItemPhoto: (name: string, image: Blob) => {
    const form = new FormData();
    form.append("name", name);
    form.append("image", image, "item.jpg");
    return request<ItemSample>("/api/items/photos", { method: "POST", body: form });
  },
  itemFromObservation: (observationId: string, name: string) =>
    request<ItemSample>("/api/items/from-observation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ observation_id: observationId, name }),
    }),
  deleteItemSample: (id: string) => request<void>(`/api/items/samples/${id}`, { method: "DELETE" }),
  deleteItem: (name: string) => request<void>(`/api/items/${encodeURIComponent(name)}`, { method: "DELETE" }),
  /** Item sample image URLs come back relative to the API. */
  itemImageUrl: (path: string) => withToken(`${API_URL}${path}`),
  getMemory: (id: string) => request<Frame>(`/api/memories/${id}`),
  deleteMemory: (id: string) => request<void>(`/api/memories/${id}`, { method: "DELETE" }),

  listObjects: () => request<ObjectList>("/api/objects"),

  getObjectHistory: (id: string) => request<ObjectHistory>(`/api/objects/${id}/history`),
  getObjectJourney: (id: string) => request<ObjectJourney>(`/api/objects/${id}/journey`),

  search: (query: string) =>
    request<SearchResponse>("/api/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // The browser's time zone, so "today" or "this morning" follow the user's clock.
      body: JSON.stringify({ query, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
    }),

  // Membership plans (Whop)
  plans: () => request<Plan[]>("/api/billing/plans"),
  billing: () => request<BillingStatus>("/api/billing/me"),
  /** Returns the Whop checkout URL to open. */
  checkout: (tier: PaidTier) =>
    request<{ url: string }>("/api/billing/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tier }),
    }),
  syncMembership: (membershipId: string) =>
    request<BillingStatus>("/api/billing/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ membership_id: membershipId }),
    }),
  /** Not in production: restart the trial, end it now, or fake a paid plan (demo). */
  setDevTier: (tier: "trial" | "locked" | PaidTier) =>
    request<BillingStatus>("/api/billing/dev-tier", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tier }),
    }),
  // Bilt: free with a Bilt Card (Member MCP) and Restock with Bilt Checkout
  biltStatus: () => request<BiltStatus>("/api/bilt/status"),
  /** Bilt sign-in page to open; Bilt sends the browser back to /plan?bilt=connected. */
  biltConnect: () => request<{ url: string }>("/api/bilt/connect", { method: "POST" }),
  biltCheckCard: () => request<BiltStatus>("/api/bilt/check-card", { method: "POST" }),
  biltRefreshMember: () => request<BiltStatus>("/api/bilt/member", { method: "POST" }),
  biltDisconnect: () => request<BiltStatus>("/api/bilt/disconnect", { method: "POST" }),
  /** Not in production: act as a Bilt Cardholder (demo). */
  biltDemoCardholder: (on: boolean) =>
    request<BiltStatus>("/api/bilt/demo-cardholder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ on }),
    }),
  restock: () => request<RestockState>("/api/restock"),
  setRunningLow: (item: string, low: boolean) =>
    request<{ items: RestockState["items"] }>("/api/restock/running-low", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ item, low }),
    }),
  restockCheckout: (items: { id: string; quantity: number }[], source: "camera" | "simulator") =>
    request<RestockOrder>("/api/restock/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items, source }),
    }),
  restockOrders: () => request<RestockOrder[]>("/api/restock/orders"),
  restockOrder: (sessionId: string) => request<RestockOrder>(`/api/restock/orders/${encodeURIComponent(sessionId)}`),
  room3d: () => request<PlaceholderFeature>("/api/features/room-3d"),
  theftCheck: () => request<PlaceholderFeature>("/api/features/theft-check"),
  guideMe: () => request<PlaceholderFeature>("/api/features/guide-me"),
  /** Pro: what kind of shop the cameras think this is. */
  suggestionProfile: (body?: SuggestionRequest) =>
    body
      ? request<SuggestionProfile>("/api/suggestions/profile", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      : request<SuggestionProfile>("/api/suggestions/profile"),
  /** Pro: start a run (String browsers read store bestseller pages); poll suggestionRun. */
  startSuggestions: (body?: SuggestionRequest) =>
    request<SuggestionRun>("/api/suggestions/run", {
      method: "POST",
      ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    }),
  suggestionRun: (id: string) => request<SuggestionRun>(`/api/suggestions/${encodeURIComponent(id)}`),
  latestSuggestions: (mode?: SuggestionMode) =>
    request<SuggestionRun | null>(`/api/suggestions/latest${mode ? `?mode=${mode}` : ""}`),
  exportUrl: () => withToken(`${API_URL}/api/export`),

  /** kind: "browser" (Camera page) or "station" (phone-as-camera); informational. */
  cameraClock: (signal: AbortSignal) => request<{server_ms: number}>("/api/watch/clock", {signal, cache: "no-store"}),
  watchFrame: (image: Blob, deviceId: string, locationName?: string, cameraName?: string,
    metadata?: CaptureMetadata, run?: AbortSignal, kind: "browser" | "station" = "browser") => {
    const form = new FormData();
    form.append("image", image, "frame.jpg");
    form.append("device_id", deviceId);
    form.append("camera_kind", kind);
    if (locationName?.trim()) form.append("location_name", locationName.trim());
    if (cameraName?.trim()) form.append("camera_name", cameraName.trim());
    for (const [key, value] of Object.entries(metadata ?? {})) form.set(key, value);
    return upload<WatchFrameResponse>("/api/watch/frame", form, run);
  },
  /** Extra small frame for the live view while someone watches (not analyzed or stored). */
  watchLiveFrame: (image: Blob, deviceId: string, run?: AbortSignal) => {
    const form = new FormData();
    form.append("image", image, "live.jpg");
    form.append("device_id", deviceId);
    return upload<{ live_viewer: boolean }>("/api/watch/live-frame", form, run);
  },
  /** MJPEG stream URL of a camera's live view (play it in an <img>). */
  cameraStreamUrl: (deviceId: string) => withToken(`${API_URL}/api/watch/cameras/${encodeURIComponent(deviceId)}/stream`),
  listCameras: () => request<CameraList>("/api/watch/cameras"),
  forgetCamera: (deviceId: string) =>
    request<void>(`/api/watch/cameras/${encodeURIComponent(deviceId)}`, { method: "DELETE" }),
  /** `version` busts the browser cache when the preview changes. */
  cameraPreviewUrl: (deviceId: string, version: string | number, sourceTime?: string) =>
    withToken(`${API_URL}/api/watch/cameras/${encodeURIComponent(deviceId)}/preview?v=${encodeURIComponent(String(version))}${sourceTime ? `&source_received_at=${encodeURIComponent(sourceTime)}` : ""}`),

  /** One current frame. */
  cameraLiveUrl: (deviceId: string, version: string | number) =>
    withToken(`${API_URL}/api/watch/cameras/${encodeURIComponent(deviceId)}/live?v=${encodeURIComponent(String(version))}`),

  // 3D space (polling the state keeps the model updating)
  rig: (action: RigAction, environment_id: string, height_m: number, device_id?: string, revision?: number, sync_mode?: import("@/types").SyncMode) =>
    request<RigStatus>("/api/space/rig", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, environment_id, height_m, device_id, revision, sync_mode }),
    }),
  benchmark: <T,>(action: string, args: object = {}) => request<T>("/api/space/benchmark", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({action, ...args}),
  }),
  spaceState: () => request<SpaceState>("/api/space"),
  spaceSurface: async (): Promise<{ version: number; data: ArrayBuffer }> => {
    const res = await authFetch("/api/space/surface");
    if (!res.ok) throw new ApiError(UNREACHABLE, res.status);
    return { version: Number(res.headers.get("X-Map-Version") ?? 0), data: await res.arrayBuffer() };
  },
  /** Picture of one thing in the 3D space. */
  spacePaint: async (id: number): Promise<Blob | null> => {
    const res = await authFetch(`/api/space/objects/${id}/paint`).catch(() => null);
    return res?.ok ? res.blob() : null;
  },
  resetSpace: () => request<void>("/api/space", { method: "DELETE" }),
  /** Automatic mode: a camera's height above the floor sets the room's size; null forgets it. */
  setCameraHeight: (device_id: string | null, height_m: number | null) =>
    request<void>("/api/space/camera-height", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ device_id, height_m }),
    }),

  resetWatch: (deviceId: string) =>
    request<void>(`/api/watch/state?device_id=${encodeURIComponent(deviceId)}`, { method: "DELETE" }),

  capture: (input: CaptureInput) => {
    const form = new FormData();
    form.append("image", input.image, input.filename ?? "capture.jpg");
    if (input.locationName?.trim()) form.append("location_name", input.locationName.trim());
    if (input.objectLabel?.trim()) form.append("object_label", input.objectLabel.trim());
    form.append("captured_at", (input.capturedAt ?? new Date()).toISOString());
    if (input.includeDemoDetections) form.append("include_demo_detections", "true");
    return request<CaptureResponse>("/api/camera/capture", { method: "POST", body: form });
  },
};
