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
  last_seen: string | null;
  location: string | null;
  confidence: number | null;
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
}

/** Multipart text fields emitted by the browser capture loop. */
export interface CaptureMetadata {
  capture_session_id: string;
  frame_sequence: string;
  captured_at: string;
  frame_width: string;
  frame_height: string;
  camera_role?: CameraRole;
  environment_id?: string;
  calibration_ref?: string;
  screen_angle_deg?: string;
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

export type TierId = "free" | "home" | "pro";
export type BillingPeriod = "monthly" | "yearly";

export interface Plan {
  id: TierId;
  level: number;
  name: string;
  tagline: string;
  price_monthly: string | null;
  price_yearly: string | null;
  /** Periods with a Whop plan configured (can be bought now). */
  purchasable: BillingPeriod[];
  max_cameras: number | null;
  max_objects: number | null;
  questions_per_day: number | null;
  questions_per_week: number | null;
  history_days: number | null;
  manual_watchlist: boolean;
  features: string[];
  highlights: string[];
}

export interface BillingStatus {
  plan: Plan;
  membership: {
    id: string;
    source: "whop" | "dev";
    status: string;
    current_period_end: string | null;
    cancel_at_period_end: boolean;
    manage_url: string | null;
  } | null;
  questions: {
    today: number;
    this_week: number;
    day_limit: number | null;
    week_limit: number | null;
    next_reset: string | null;
  };
  watchlist: string[];
  watchlist_limit: number | null;
  enforced: boolean;
  whop_configured: boolean;
  dev_override: boolean;
  features: Record<string, string>;
  coming_soon: string[];
}

export interface Watchlist {
  names: string[];
  limit: number | null;
  manual: boolean;
  suggestions: string[];
}

export interface PlaceholderFeature {
  feature: string;
  status: string;
  message: string;
  objects: { name: string; location: string | null; box: BoundingBox | null; last_seen: string | null }[];
}
