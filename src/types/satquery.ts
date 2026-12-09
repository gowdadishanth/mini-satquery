export type ThemeMode = 'dark' | 'light';

export type InputMode = 'single' | 'optical_sar' | 'before_after';

export type SensorModality = 'optical' | 'sar';

export type WorkflowStep = 1 | 2 | 3 | 4 | 5;

export type AnalysisTaskType =
  | 'auto'
  | 'vqa'
  | 'captioning'
  | 'grounding'
  | 'change_vqa'
  | 'optical_sar';

export interface AOIGeometry {
  bbox: [number, number, number, number]; // [west, south, east, north]
  polygon: GeoJSON.Feature<GeoJSON.Polygon>;
  areaKm2: number;
  centroid: [number, number]; // [lat, lon]
  label?: string;
  exceedsLimit: boolean;
  belowMinLimit: boolean;
}

export interface SentinelScene {
  id: string;
  collection: 'sentinel-2-l2a' | 'sentinel-1-grd';
  modality: SensorModality;
  datetime: string;
  platform: string;
  cloudCover: number | null;
  polarizations?: string[];
  orbitState?: string;
  epsg?: number;
  bbox: [number, number, number, number];
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon;
  thumbnailUrl: string | null;
  previewUrl: string | null;
  stacSelfUrl?: string;
  assets?: Record<string, { href: string; type?: string }>;
}

export type UploadFormatKind = 'geotiff' | 'benchmark_raster' | 'unsupported';

export interface ManualUploadedScene {
  id: string;
  fileName: string;
  fileSizeBytes: number;
  mimeType: string;
  extension: string;
  formatKind: UploadFormatKind;
  modality: SensorModality;
  acquisitionDate: string;
  previewUrl: string | null;
  canBrowserPreview: boolean;
  previewNotice?: string;
  dimensions?: { width: number; height: number };
  hasTiffHeader?: boolean;
  benchmarkModeApproved: boolean;
  bbox?: [number, number, number, number];
}

export interface SceneInputSlot {
  slotKey: 'primary' | 'optical' | 'sar' | 'before' | 'after';
  label: string;
  source: 'catalogue' | 'upload';
  scene?: SentinelScene;
  upload?: ManualUploadedScene;
}

export interface SelectedInputs {
  primary: SceneInputSlot | null;
  optical: SceneInputSlot | null;
  sar: SceneInputSlot | null;
  before: SceneInputSlot | null;
  after: SceneInputSlot | null;
}

export type CompatibilityStatus = 'pass' | 'fail' | 'needs_backend_verification';

export interface CompatibilityCheckItem {
  id:
    | 'count'
    | 'modality'
    | 'format'
    | 'metadata'
    | 'same_area'
    | 'coregistration'
    | 'dates';
  label: string;
  status: CompatibilityStatus;
  detail: string;
  howToFix?: string;
}

export interface CompatibilityReport {
  overall: CompatibilityStatus;
  canRun: boolean;
  checks: CompatibilityCheckItem[];
}

export interface AgentStepSummary {
  id: string;
  name: string;
  tool: string;
  status: 'completed' | 'skipped' | 'warning';
  durationMs: number;
  outputSummary: string;
}

export interface AgentExecutionSummary {
  selectedTask: Exclude<AnalysisTaskType, 'auto'>;
  taskLabel: string;
  modelsAndTools: string[];
  permittedParameters: Record<string, string | number | boolean>;
  steps: AgentStepSummary[];
  outputsSummary: {
    boundingBoxes: number;
    masks: number;
    changePolygons: number;
  };
}

export interface ResultBoundingBox {
  id: string;
  label: string;
  category: 'water' | 'built_up' | 'vegetation' | 'infrastructure' | 'change';
  confidence: number;
  bbox: [number, number, number, number];
  areaKm2: number;
}

export interface ResultMaskFeature {
  id: string;
  label: string;
  category: 'water' | 'built_up' | 'vegetation' | 'agriculture' | 'barren';
  confidence: number;
  areaKm2: number;
  coveragePct: number;
  geometry: GeoJSON.Polygon;
}

export interface ResultChangePolygon {
  id: string;
  label: string;
  changeType: 'expansion' | 'loss' | 'seasonal_shift';
  confidence: number;
  areaKm2: number;
  summary: string;
  geometry: GeoJSON.Polygon;
}

export interface AnalysisResult {
  id: string;
  timestamp: string;
  isSampleData: boolean;
  mode: InputMode;
  question: string;
  answer: string;
  shortAnswer?: string;
  detailedNarrative?: string;
  findings?: string[];
  uncertainties?: string[];
  confidenceBasis?: string;
  reportUrl?: string;
  metrics: Array<{ label: string; value: string; delta?: string; isWarning?: boolean }>;
  confidence: number;
  lowConfidenceWarning?: string;
  agentSummary: AgentExecutionSummary;
  boundingBoxes: ResultBoundingBox[];
  masks: ResultMaskFeature[];
  changePolygons: ResultChangePolygon[];
  aoiSnapshot: AOIGeometry | null;
  sceneSummary: string[];
}

export interface AnalysisRequestPayload {
  mode: InputMode;
  task: AnalysisTaskType;
  question: string;
  aoi: AOIGeometry | null;
  inputs: SceneInputSlot[];
  compatibility: CompatibilityReport;
}

export type AnalysisResponse =
  | {
      status: 'ok';
      result: AnalysisResult;
    }
  | {
      status: 'backend_not_connected';
      message: string;
      endpoint: string;
      requestPreview: {
        mode: InputMode;
        task: AnalysisTaskType;
        question: string;
        inputCount: number;
        hasAoi: boolean;
      };
    }
  | {
      status: 'error';
      message: string;
    };

export interface SentinelSearchParams {
  aoi: AOIGeometry;
  collections: Array<'sentinel-2-l2a' | 'sentinel-1-grd'>;
  year: number | 'all';
  maxCloudCover: number;
  limit?: number;
}

export interface NominatimPlace {
  place_id: number;
  display_name: string;
  lat: string;
  lon: string;
  boundingbox?: [string, string, string, string];
}

export interface CityPreset {
  id: string;
  name: string;
  region: string;
  lat: number;
  lon: number;
  zoom: number;
  note: string;
}
