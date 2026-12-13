// Mirrors the FastAPI Pydantic schemas in backend/app/schemas.

export type ObservationSource = "manual" | "mock_demo" | "vision";
export type ComponentStatus = "connected" | "error" | "not_configured";

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Observation {
  id: string;
  object_id: string;
  object_name: string | null;
  frame_id: string;
  location_description: string | null;
  nearby_objects: string[];
  bounding_box: BoundingBox | null;
  confidence: number;
  source: ObservationSource;
  observed_at: string;
  created_at: string;
  image_url: string | null;
}

export interface Frame {
  id: string;
  captured_at: string;
  location_name: string | null;
  width: number;
  height: number;
  processing_status: string;
  metadata: Record<string, unknown>;
  created_at: string;
  image_url: string | null;
  observations: Observation[];
}

export interface MemoryPage {
  items: Frame[];
  total: number;
  limit: number;
  offset: number;
}

export interface RecallObject {
  id: string;
  name: string;
  category: string | null;
  color: string | null;
  description: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  observation_count: number;
  latest_observation: Observation | null;
}

export interface ObjectList {
  items: RecallObject[];
  total: number;
}

export interface ObjectHistory {
  object: RecallObject;
  observations: Observation[];
}

/** A stay in one place (consecutive sightings by one camera). */
export interface JourneyStop {
  id: string;
  device_id: string | null;
  camera_name: string | null;
  location: string | null;
  first_seen: string;
  last_seen: string;
  /** When the camera recorded it as gone; null if no camera saw it leave. */
  left_at: string | null;
  sightings: number;
  look_alikes: number;
  observation: Observation;
}

export interface ObjectJourney {
  object: RecallObject;
  stops: JourneyStop[];
}

export interface CaptureResponse {
  frame: Frame;
  scene_description: string | null;
  vision_mode: string;
  analysis_note: string;
  observations_created: number;
}

export interface SearchResponse {
  query: string;
  found: boolean;
  answer: string;
  object_id: string | null;
  object_name: string | null;
  /** The sighting the answer is based on. */
  observation_id: string | null;
  last_seen: string | null;
  location: string | null;
  /** The named place alone, without the position in the picture. */
  place: string | null;
  nearby: string[];
  /** The camera that took the picture, even when it is off now. */
  camera_name: string | null;
  confidence: number | null;
  /** A weak detection nobody confirmed yet. */
  uncertain: boolean;
  frame_id: string | null;
  image_url: string | null;
  bounding_box: BoundingBox | null;
  source: ObservationSource | null;
  keywords: string[];
  matched_by: "name" | "meaning" | null;
  llm_mode: string;
  related_observations: Observation[];
  camera: SightingCamera | null;
  /** Set when the question named a time ("yesterday", "2 hours ago"); `found` is within it. */
  time_range: SearchTimeRange | null;
}

/** "window": sightings between start and end. "as_of": the latest sighting at or before end. */
export interface SearchTimeRange {
  label: string;
  kind: "window" | "as_of";
  start: string | null;
  end: string;
}

/** An alerted item moved or disappeared on a camera. */
export interface AlertEvent {
  id: string;
  object_name: string;
  kind: "disappeared" | "moved";
  location: string | null;
  previous_location: string | null;
  camera_name: string | null;
  location_name: string | null;
  frame_id: string;
  at: string;
}

export interface AlertFeed {
  rules: string[];
  events: AlertEvent[];
  cursor: string | null;
}

/** One reference photo of an item the user taught Recall. */
export interface ItemSample {
  id: string;
  image_url: string;
  source: "photo" | "correction";
  created_at: string;
}

export interface Item {
  name: string;
  samples: ItemSample[];
}

export interface ItemList {
  status: "ready" | "not_loaded" | "error" | "disabled";
  items: Item[];
}

/** A camera that saved memories (device_id null = manual captures). */
export interface MemorySource {
  device_id: string | null;
  name: string | null;
  frames: number;
  last_captured_at: string | null;
}

/** Camera whose frame holds the latest sighting, and what it sees right now. */
export interface SightingCamera {
  device_id: string;
  name: string | null;
  location_name: string | null;
  online: boolean;
  /** true: in view now · false: camera looked since and it's gone · null: unknown */
  still_in_view: boolean | null;
}

export interface HealthResponse {
  status: "healthy" | "degraded";
  app_name: string;
  version: string;
  environment: string;
  database: ComponentStatus;
  storage: ComponentStatus;
  storage_mode: string;
  vision_mode: string;
  llm_mode: string;
  vision_status: "not_loaded" | "loading" | "ready" | "error";
  vision_error: string | null;
  semantic_search: "off" | "not_loaded" | "ready" | "error";
  item_recognition: "off" | "not_loaded" | "ready" | "error";
  dev_auth: boolean;
  errors: string[];
}

export interface Stats {
  objects: number;
  frames: number;
}

export type WatchPhase = "baseline" | "idle" | "motion" | "settling" | "analyzed" | "busy";
export type ChangeKind = "appeared" | "moved" | "disappeared";

export interface ChangeEvent {
  source?: FrameSource | null;
  kind: ChangeKind;
  object_name: string;
  location: string | null;
  previous_location: string | null;
  confidence: number | null;
  bounding_box: BoundingBox | null;
}

export interface TrackedObject {
  source?: FrameSource | null;
  name: string;
  confidence: number;
  location: string | null;
  bounding_box: BoundingBox;
}

export type CameraRole = "camera_a" | "camera_b" | "camera_c";

export interface FrameSource {
  device_id: string;
  capture_session_id: string | null;
  frame_sequence: number | null;
  captured_at: string | null;
  received_at: string;
  frame_width: number;
  frame_height: number;
  environment_id: string | null;
  camera_role: CameraRole | null;
  calibration_ref: string | null;
  calibration_status: "uncalibrated";
  screen_angle_deg: number | null;
  rig_config?: string | null;
}

/** Multipart text fields emitted by the browser capture loop. */
export interface CaptureMetadata {
  clock_rtt_ms?: string;
  clock_offset_ms?: string;
  clock_uncertainty_ms?: string;
  capture_session_id: string;
  frame_sequence: string;
  captured_at: string;
  frame_width: string;
  frame_height: string;
  camera_role?: CameraRole;
  environment_id?: string;
  calibration_ref?: string;
  screen_angle_deg?: string;
  rig_config?: string;
}

export interface SpatialObservation {
  source: FrameSource;
  label: string;
  confidence: number;
  bounding_box: BoundingBox;
}

interface FrameState {
  latest_received: FrameSource | null;
  latest_analyzed: FrameSource | null;
  latest_stored: FrameSource | null;
  spatial_observations: SpatialObservation[];
  analysis_error: string | null;
}

export interface WatchFrameResponse extends FrameState {
  device_id: string;
  phase: WatchPhase;
  motion: number;
  analyzed: boolean;
  stored: boolean;
  person_present: boolean;
  changes: ChangeEvent[];
  scene: TrackedObject[];
  frame: Frame | null;
  vision_mode: string;
  vision_status: string;
  message: string;
  live_viewer: boolean;
}

export interface CaptureInput {
  image: Blob;
  filename?: string;
  locationName?: string;
  objectLabel?: string;
  capturedAt?: Date;
  includeDemoDetections?: boolean;
}

export interface CameraInfo extends FrameState {
  analysis_busy: boolean;
  analysis_stale: boolean;
  device_id: string;
  name: string | null;
  location_name: string | null;
  online: boolean;
  phase: WatchPhase | null;
  last_seen: string | null;
  last_analysis: string | null;
  last_change: string | null;
  frames_received: number;
  changes_stored: number;
  person_present: boolean;
  scene: TrackedObject[];
  has_preview: boolean;
}

export interface CameraList {
  cameras: CameraInfo[];
  online_seconds: number;
}

// --- Membership plans (Whop) -------------------------------------------------

/** trial = the free Business-level trial every new account gets; free = the smaller plan after it; home/pro = paid monthly plans. */
export type TierId = "free" | "trial" | "home" | "pro";
export type PaidTier = Exclude<TierId, "trial" | "free">;
export type AccessState = "trial" | "free" | "active" | "locked";

export interface Plan {
  id: TierId;
  level: number;
  name: string;
  tagline: string;
  price_monthly: string | null;
  /** A Whop plan is configured, so it can be bought now. */
  purchasable: boolean;
  features: string[];
  highlights: string[];
}

export interface BillingStatus {
  /** free = the trial is over and no paid plan is active, so the Free plan applies.
   *  locked = the same, on a server with the Free plan turned off: the app is closed until a plan is picked. */
  state: AccessState;
  plan: Plan | null;
  trial_days: number;
  trial_ends_at: string;
  membership: {
    id: string;
    source: "whop" | "dev" | "bilt";
    status: string;
    current_period_end: string | null;
    cancel_at_period_end: boolean;
    manage_url: string | null;
  } | null;
  enforced: boolean;
  whop_configured: boolean;
  dev_override: boolean;
  features: Record<string, string>;
  coming_soon: string[];
}

export interface PlaceholderFeature {
  feature: string;
  status: string;
  message: string;
  objects: { name: string; location: string | null; box: BoundingBox | null; last_seen: string | null }[];
}

/** Live 3D model. Meters, y up, floor (or lowest surface) at y = 0. */
export type Vec3 = [number, number, number];

export interface SpaceCamera {
  camera_role?: string | null;
  environment_id?: string | null;
  online?: boolean;
  receiving?: boolean;
  resolution?: [number, number] | null;
  sequence?: number | null;
  frame_sequence?: number | null;
  captured_at?: string | null;
  age_s?: number | null;
  alignment_error?: number | null;
  calibration?: string | null;
  depth_scale?: number | null;
  scale_mad?: number | null;
  scale_change?: number | null;
  cross_error?: number | null;
  pose_error_px?: number | null;
  triangles?: number;
  tracking?: boolean;
  /** Automatic mode: why it isn't placed, and what to do about it. */
  hint?: string | null;
  device_id: string;
  name: string | null;
  location_name: string | null;
  /** Its position in the model is known and verified. */
  placed: boolean;
  matched_with: string[];
  position: Vec3 | null;
  right: Vec3 | null;
  up: Vec3 | null;
  forward: Vec3 | null;
  fov_y: number | null;
  aspect: number | null;
  moving: boolean;
}

export interface SpaceObject {
  id: number;
  name: string;
  kind: "person" | "furniture" | "item";
  /** Center of its base. */
  position: Vec3;
  /** Width, height, depth. */
  size: Vec3;
  /** Radians around y; the front faces +z at 0. */
  yaw: number;
  velocity: Vec3;
  confidence: number;
  /** False: in no camera's view now; shown where it was last seen. */
  visible: boolean;
  cameras: string[];
  seconds_since_seen: number;
  /** Its main color, #rrggbb. */
  color?: string | null;
  /** Version of its picture; 0 or missing: none. */
  paint?: number;
  paint_face?: "top" | "front" | null;
  /** What it stands on: floor, table, bookshelf..., wall, hand, or surface (not recognized). */
  on?: string | null;
}

/** The tidy room read out of the scan: what the "Model" view draws. */
export interface SpaceLayout {
  /** Heading of the room's walls, radians around y. */
  yaw: number;
  floor_center: [number, number];
  floor_color?: string | null;
  floor_size: [number, number];
  walls: { id: number; start: [number, number]; end: [number, number] }[];
  /** Tabletops no detected table accounts for. */
  tables: { id: number; position: Vec3; size: Vec3; yaw: number; color?: string | null; inferred?: boolean }[];
}

/** Which directions around the room's middle have been scanned. */
export interface SpaceCoverage {
  /** x, z of the room's middle. */
  center: [number, number];
  /** Equal slices; slice i spans bearings i..i+1 times 2π / length, a bearing
   * being the angle from +x toward +z. */
  seen: boolean[];
  /** Meters from the middle to the room's edge, mid-slice. */
  reach: number[];
  /** Share of slices seen, 0-1. */
  scanned: number;
  /** Middle of the widest unseen stretch, radians. */
  gap_bearing: number | null;
  gap_slices: number;
}

/** An Inventory shelf, where its camera sees it. */
export interface SpaceShelf {
  id: string;
  product: string;
  /** Null until first measured. */
  status: StockStatus | null;
  level: number | null;
  state: Shelf["state"];
  /** Top left, top right, bottom right, bottom left as its camera sees it. */
  corners: [Vec3, Vec3, Vec3, Vec3];
}

export type RigAction = "resume" | "save" | "restart" | "discard" | "status" | "lens" | "reset_lens" | "pose" | "start" | "handheld";

export interface RigStatus {
  revision: number;
  draft_id?: string | null;
  updated?: string | null;
  draft_error?: string | null;
  height?: number | null;
  environment: string;
  rounds: number;
  cameras: {
    device: string; role: string; version?: string; size: number[]; samples: number; mismatch: boolean;
    lens: { k: number[][]; rms_px: number; distortion: number[] } | null;
    pose: { c2w: number[][]; worst_px: number; height: number } | null;
  }[];
}

export type SyncMode = "best" | "synchronized" | "strict";
export interface RigTiming {
  upload_Bps?: number;
  performance?: {reused:boolean; process_cpu_pct:number; process_peak_mib?:number; gpu_pct?:number; buffer_bytes:number;
    rectify_ms?:number; detection_ms?:number; depth_ms?:number; fusion_ms?:number; end_to_end_ms?:number};
  references?: Record<string,{state:string; points?:number; inliers?:number; held_out_px?:number; rotation_deg?:number; translation_m?:number; reason?:string}>;
  geometry?: {matches: {name:string; views:number; points:number; score:number; initial_px:number; final_px:number; rejected:number; angle_deg:number; depth_delta_m:number}[]; reasons:Record<string, number>; unmatched?:number};
  mode: SyncMode; fps: number; last_valid_age_s: number | null; quality?: string;
  capture_skew_ms?: number; receipt_skew_ms?: number; upper_ms?: number;
  group_id?: string; capacity?: number; warning?: string; waiting?: string; missing?: string[];
  rejected?: { capture_skew_ms?: number; receipt_skew_ms?: number; upper_ms?: number };
  buffers?: Record<string, {role: string; count: number; dropped: number; bytes: number}>;
  frames?: Record<string, {session?: string; seq: number; age_ms: number; offset_ms?: number; uncertainty_ms?: number;
    transport_ms?: number; rtt_ms?: number; version: string; bytes: number; role: string}>;
}
export interface Distances {
  pairs: Record<string, {m: number; cm: number; signed_m: number | null; abs_m: number | null; relative_pct: number | null}>;
  n: number; mae_m: number | null; rmse_m: number | null; max_m: number | null;
}
export interface SpaceState {
  distances?: Distances;
  experiment?: { experiment_id: string; samples: number; limit: number; ended?: string; distances: Distances;
    mean_error_m?: number; mean_step_m?: number; duplicate_rate?: number };
  timing?: RigTiming | null;
  mode?: string;
  environment_id?: string | null;
  scale_factor?: number | null;
  scale_objects?: string[];
  world_up?: Vec3 | null;
  floor_level?: number | null;
  keyframes?: number;
  placed_count?: number;
  map_ms?: number | null;
  supports?: SpaceLayout["tables"];
  status: "off" | "loading" | "no_cameras" | "searching" | "live" | "error";
  message: string;
  map_version: number;
  scale_source: "objects" | "assumed" | "board" | "landmarks" | "measured";
  scale_references: number;
  /** Automatic mode: cameras' measured heights above the floor; the scale follows their median. */
  camera_heights?: { device_id: string; height_m: number }[];
  update_ms: number | null;
  cameras: SpaceCamera[];
  objects: SpaceObject[];
  /** Missing from older backends. */
  shelves?: SpaceShelf[];
  layout: SpaceLayout | null;
  /** Missing from older backends. */
  coverage?: SpaceCoverage | null;
}

/** Normalized box on a camera's image (0-1). */
export type Zone = { x: number; y: number; width: number; height: number };
export type StockStatus = "ok" | "low" | "empty";
export type PhotoKind = "full" | "empty";

/** One product's area on a camera's view. */
export interface Shelf {
  id: string;
  product: string;
  device_id: string;
  camera_name: string | null;
  zone: Zone;
  /** Low when this percent full or less. */
  low_at: number;
  has_full: boolean;
  has_empty: boolean;
  /** What the check is doing now; `status` and `level` are the last known stock. */
  state: "setup" | "checking" | "live" | "blocked" | "view_changed" | "offline" | "unavailable";
  status: StockStatus | null;
  level: number | null;
  checked_at: string | null;
}

export interface Inventory {
  recognition: "not_loaded" | "ready" | "error" | "disabled";
  shelves: Shelf[];
}

export interface StockEvent {
  id: string;
  shelf_id: string;
  product: string;
  camera_name: string | null;
  /** "ok" means restocked. */
  status: StockStatus;
  level: number;
  at: string;
}

export interface StockEvents {
  events: StockEvent[];
  cursor: string | null;
}

// --- Suggestions (Pro) -------------------------------------------------------

export type SuggestionRunStatus = "profiling" | "browsing" | "scoring" | "linking" | "done" | "failed";
export type SuggestionSourceStatus = "queued" | "searching" | "browsing" | "extracting" | "done" | "failed" | "skipped";
export type SuggestionRelation = "complement" | "substitute" | "unrelated";

export interface CategoryShare {
  name: string;
  share: number;
  items: string[];
}

export interface ShopProfile {
  store_type: string;
  categories: CategoryShare[];
  price_band: string | null;
  stocked: string[];
  coarse_labels: string[];
  confidence: number;
  summary: string;
  source: SuggestionShelfSource;
  store_name: string | null;
  fast_movers: string[];
  restock: Restock[];
}

export type SuggestionShelfSource = "cameras" | "simulator";

/** Something the shop already sells that is running low. */
export interface Restock {
  name: string;
  category: string | null;
  stock: number | null;
  max: number | null;
  sold_share: number;
  shop_price: number | null;
  margin: number | null;
  /** e.g. "#3 on amazon.com" */
  trending: string | null;
  reason: string;
  buy: BuyLink | null;
  wholesale: BuyLink | null;
}

export interface SuggestionShelfProduct {
  name: string;
  category?: string | null;
  price?: number | null;
  stock?: number | null;
  max?: number | null;
}

/** restock: buy links for items selling out; trending: new products from bestseller lists. */
export type SuggestionMode = "all" | "restock" | "trending";
/** How far back Recall's own rank history counts when judging what's climbing. */
export type SuggestionWindow = "week" | "month";
/** best_sellers: updated hourly; movers: biggest climbers in the last 24 h; new_releases: Amazon Hot New Releases. */
export type SuggestionListKind = "best_sellers" | "movers" | "new_releases" | "trending";

export interface SuggestionRequest {
  source: SuggestionShelfSource;
  mode?: SuggestionMode;
  window?: SuggestionWindow;
  store_name?: string | null;
  products: SuggestionShelfProduct[];
}

export interface SuggestionSource {
  /** trend: reading a bestseller page; link: finding where to buy one suggestion (category = product). */
  kind: "trend" | "link";
  source: string;
  category: string;
  query: string;
  list_kind?: SuggestionListKind | null;
  status: SuggestionSourceStatus;
  page_url: string | null;
  watch_url: string | null;
  offers: number;
  error: string | null;
}

export interface SuggestionEvidence {
  source: string;
  url: string | null;
  rank: number | null;
  rank_category: string | null;
  rank_change: number | null;
  list_kind?: SuggestionListKind;
  price: number | null;
  fetched_at: string;
}

export interface BuyLink {
  /** product: the item's own page; search: the store's search results (fallback). */
  kind: "product" | "search";
  source: string;
  url: string;
  title: string | null;
  price: number | null;
  currency: string | null;
  in_stock: boolean | null;
  /** String opened the page and it shows this product. */
  verified: boolean;
  checked_at: string | null;
}

export interface Suggestion {
  key: string;
  name: string;
  brand: string | null;
  category: string | null;
  price: number | null;
  currency: string | null;
  margin: number | null;
  relation: SuggestionRelation;
  pairs_with: string[];
  score: number;
  scores: Record<"trend" | "fit" | "margin" | "demand", number>;
  stores: number;
  trend_reason: string;
  climbing?: boolean;
  fit_reason: string;
  evidence: SuggestionEvidence[];
  buy: BuyLink | null;
  wholesale: BuyLink | null;
}

export interface SuggestionRun {
  id: string;
  status: SuggestionRunStatus;
  llm: string;
  mode: SuggestionMode;
  window?: SuggestionWindow;
  profile: ShopProfile | null;
  sources: SuggestionSource[];
  suggestions: Suggestion[];
  restock: Restock[];
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface SuggestionProfile {
  profile: ShopProfile;
  llm: string;
  string_configured: boolean;
  max_browsers: number;
}

// --- Bilt: free with a Bilt Card, Restock with Bilt Checkout ------------------

export interface BiltMemberPart {
  tool: string;
  text?: string;
  error?: string;
}

export interface BiltStatus {
  connected: boolean;
  connected_at: string | null;
  card: {
    /** true = a Bilt Card was found; false = checked, none; null = not checked or Bilt couldn't say. */
    has_card: boolean | null;
    checked_at: string | null;
    tool: string | null;
    evidence: string | null;
    /** The demo switch "act as a Bilt Cardholder" is on. */
    demo: boolean;
  };
  /** Home and Business are free until then (each successful card check adds free_days). */
  free_until: string | null;
  free_source: "bilt_card" | "bilt_demo" | null;
  free_days: number;
  whop_active: boolean;
  whop_manage_url: string | null;
  member: { fetched_at: number; points?: BiltMemberPart; home?: BiltMemberPart; offers?: BiltMemberPart } | null;
  checkout_configured: boolean;
  demo_allowed: boolean;
}

export type RestockStatus = "ok" | "low" | "out" | "unknown";

export interface RestockItem {
  id: string;
  name: string;
  unit: string;
  /** Placeholder prices for now. */
  price_cents: number;
  status: RestockStatus;
  days_left: number | null;
  lifetime_days: number;
  packs_used: number;
  running_low: boolean;
  in_cart: boolean;
}

export interface RestockState {
  items: RestockItem[];
  lead_days: number;
  checkout_configured: boolean;
  prices_are_placeholders: boolean;
}

export interface RestockOrder {
  session_id: string;
  order_id: string;
  status: string;
  source: "camera" | "simulator";
  total_cents: number;
  created_at: string;
  items: { id: string; name: string; quantity: number }[];
  /** Bilt's checkout page (launch code in the fragment); null on a replay whose launch was used. */
  url?: string | null;
}
