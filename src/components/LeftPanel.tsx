import { useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  Cloud,
  Download,
  FileImage,
  Globe,
  Layers,
  Loader2,
  MapPin,
  Radar,
  RefreshCw,
  RotateCcw,
  Search,
  SquareDashedMousePointer,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AOIGeometry,
  CityPreset,
  InputMode,
  ManualUploadedScene,
  NominatimPlace,
  SceneInputSlot,
  SelectedInputs,
  SensorModality,
  SentinelScene,
  WorkflowStep,
} from '@/types/satquery';
import {
  INDIAN_CITY_PRESETS,
  downloadTextFile,
  registerUploadedFile,
  searchPlaceNominatim,
} from '@/services/api';
import { MAX_AOI_KM2, buildAoiFromBounds } from './MapCanvas';
import SwipePreviewCard from './SwipePreviewCard';

interface LeftPanelProps {
  activeStep: WorkflowStep;
  onSelectStep: (step: WorkflowStep) => void;
  mode: InputMode;
  onChangeMode: (mode: InputMode) => void;
  aoi: AOIGeometry | null;
  onAoiChange: (aoi: AOIGeometry | null) => void;
  isDrawingAoi: boolean;
  onSetDrawingAoi: (drawing: boolean) => void;
  onFlyTo: (lat: number, lon: number, zoom?: number) => void;
  scenes: SentinelScene[];
  scenesLoading: boolean;
  scenesError: string | null;
  onRetryScenes: () => void;
  searchYear: number | 'all';
  onChangeSearchYear: (year: number | 'all') => void;
  maxCloudCover: number;
  onChangeMaxCloudCover: (val: number) => void;
  sensorFilter: 'auto' | 'optical' | 'sar' | 'both';
  onChangeSensorFilter: (val: 'auto' | 'optical' | 'sar' | 'both') => void;
  selectedInputs: SelectedInputs;
  onAssignCatalogueScene: (
    slotKey: SceneInputSlot['slotKey'],
    scene: SentinelScene,
  ) => void;
  onAssignUpload: (
    slotKey: SceneInputSlot['slotKey'],
    upload: ManualUploadedScene,
  ) => void;
  onClearSlot: (slotKey: SceneInputSlot['slotKey']) => void;
  onSwapBeforeAfter: () => void;
  hasRequiredScenes: boolean;
  swipePercent: number;
  onSwipePercentChange: (pct: number) => void;
  swipeEnabled: boolean;
  onToggleSwipe: () => void;
  onCloseMobile?: () => void;
}

const CURRENT_YEAR = new Date().getFullYear();
const YEAR_OPTIONS: Array<number | 'all'> = [
  CURRENT_YEAR,
  CURRENT_YEAR - 1,
  CURRENT_YEAR - 2,
  CURRENT_YEAR - 3,
  CURRENT_YEAR - 4,
  CURRENT_YEAR - 5,
  'all',
];

const MODE_OPTIONS: Array<{
  id: InputMode;
  title: string;
  subtitle: string;
  slots: string;
}> = [
  {
    id: 'single',
    title: 'Single Image',
    subtitle: 'Optical/Multispectral or SAR',
    slots: '1 scene',
  },
  {
    id: 'optical_sar',
    title: 'Optical + SAR',
    subtitle: 'Cross-modal Sentinel-2 & 1',
    slots: '2 scenes',
  },
  {
    id: 'before_after',
    title: 'Before + After',
    subtitle: 'Change detection & swipe',
    slots: '2 dates',
  },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function SceneThumbnail({ scene }: { scene: SentinelScene }) {
  const [failed, setFailed] = useState(false);

  if (!scene.thumbnailUrl || failed) {
    return (
      <div
        className="w-16 h-16 rounded border shrink-0 flex flex-col items-center justify-center gap-1"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-muted)',
        }}
      >
        {scene.modality === 'sar' ? (
          <Radar className="w-4 h-4" style={{ color: 'var(--accent-saffron)' }} />
        ) : (
          <Globe className="w-4 h-4" style={{ color: 'var(--accent-teal)' }} />
        )}
        <span className="text-[9px] font-mono uppercase">
          {scene.modality === 'sar' ? 'SAR' : 'S2'}
        </span>
      </div>
    );
  }

  return (
    <img
      src={scene.thumbnailUrl}
      alt={`${scene.platform} preview ${scene.datetime.slice(0, 10)}`}
      loading="lazy"
      onError={() => setFailed(true)}
      className="w-16 h-16 rounded border object-cover shrink-0 bg-[#08101d]"
      style={{ borderColor: 'var(--border-subtle)' }}
    />
  );
}

export default function LeftPanel({
  activeStep,
  onSelectStep,
  mode,
  onChangeMode,
  aoi,
  onAoiChange,
  isDrawingAoi,
  onSetDrawingAoi,
  onFlyTo,
  scenes,
  scenesLoading,
  scenesError,
  onRetryScenes,
  searchYear,
  onChangeSearchYear,
  maxCloudCover,
  onChangeMaxCloudCover,
  sensorFilter,
  onChangeSensorFilter,
  selectedInputs,
  onAssignCatalogueScene,
  onAssignUpload,
  onClearSlot,
  onSwapBeforeAfter,
  hasRequiredScenes,
  swipePercent,
  onSwipePercentChange,
  swipeEnabled,
  onToggleSwipe,
  onCloseMobile,
}: LeftPanelProps) {
  const [placeQuery, setPlaceQuery] = useState('');
  const [placeLoading, setPlaceLoading] = useState(false);
  const [placeError, setPlaceError] = useState<string | null>(null);
  const [placeResults, setPlaceResults] = useState<NominatimPlace[]>([]);
  const [latLonInput, setLatLonInput] = useState('');
  const [latLonError, setLatLonError] = useState<string | null>(null);
  const nominatimAbortRef = useRef<AbortController | null>(null);

  const [sceneSourceTab, setSceneSourceTab] = useState<'catalogue' | 'upload'>('catalogue');
  const [benchmarkMode, setBenchmarkMode] = useState(false);
  const [uploadModality, setUploadModality] = useState<SensorModality>('optical');
  const [uploadDate, setUploadDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [uploadSlotTarget, setUploadSlotTarget] =
    useState<SceneInputSlot['slotKey']>('primary');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const effectiveUploadSlot: SceneInputSlot['slotKey'] =
    mode === 'single'
      ? 'primary'
      : mode === 'optical_sar'
        ? uploadSlotTarget === 'sar'
          ? 'sar'
          : 'optical'
        : uploadSlotTarget === 'after'
          ? 'after'
          : 'before';

  const handlePlaceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = placeQuery.trim();
    if (!q) return;
    nominatimAbortRef.current?.abort();
    const controller = new AbortController();
    nominatimAbortRef.current = controller;
    setPlaceLoading(true);
    setPlaceError(null);
    try {
      const res = await searchPlaceNominatim(q, controller.signal);
      setPlaceResults(res);
      if (res.length === 0) {
        setPlaceError('No matching location found.');
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setPlaceError(err instanceof Error ? err.message : 'Location search failed.');
    } finally {
      setPlaceLoading(false);
    }
  };

  const handleSelectPlace = (place: NominatimPlace) => {
    const lat = Number(place.lat);
    const lon = Number(place.lon);
    if (!Number.isNaN(lat) && !Number.isNaN(lon)) {
      onFlyTo(lat, lon, 11);
      setPlaceResults([]);
    }
  };

  const handleLatLonSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setLatLonError(null);
    const parts = latLonInput
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length !== 2) {
      setLatLonError('Enter coordinates as "lat, lon" (e.g. 28.6139, 77.2090).');
      return;
    }
    const lat = Number(parts[0]);
    const lon = Number(parts[1]);
    if (
      Number.isNaN(lat) ||
      Number.isNaN(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      setLatLonError('Latitude must be -90..90 and longitude -180..180.');
      return;
    }
    onFlyTo(lat, lon, 12);
  };

  const handlePresetClick = (preset: CityPreset) => {
    onFlyTo(preset.lat, preset.lon, preset.zoom);
    const delta = 0.08;
    const presetAoi = buildAoiFromBounds(
      preset.lon - delta,
      preset.lat - delta,
      preset.lon + delta,
      preset.lat + delta,
      preset.name,
    );
    onAoiChange(presetAoi);
  };

  const handleExportGeoJson = () => {
    if (!aoi) return;
    const fc: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          ...aoi.polygon,
          properties: {
            name: aoi.label || 'SatyaDristi AOI',
            area_km2: aoi.areaKm2,
            centroid_lat: aoi.centroid[0],
            centroid_lon: aoi.centroid[1],
            exported_at: new Date().toISOString(),
          },
        },
      ],
    };
    downloadTextFile(
      `satyadristi-aoi-${Date.now()}.geojson`,
      JSON.stringify(fc, null, 2),
      'application/geo+json',
    );
  };

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    setUploadError(null);

    const name = file.name;
    const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
    const isTiff = ext === 'tif' || ext === 'tiff' || ext === 'geotiff';
    const isBenchmarkImg = ext === 'png' || ext === 'jpg' || ext === 'jpeg';

    if (!isTiff && !isBenchmarkImg) {
      setUploadError(
        `Unsupported file ".${ext || 'unknown'}". Upload GeoTIFF/TIFF (.tif, .tiff), or PNG/JPEG in benchmark dataset mode.`,
      );
      return;
    }

    if (isBenchmarkImg && !benchmarkMode) {
      setUploadError(
        'PNG/JPEG files are restricted to benchmark datasets. Enable "Benchmark dataset mode (PNG/JPEG)" below or upload a GeoTIFF/TIFF.',
      );
      return;
    }

    let hasTiffHeader: boolean | undefined;
    if (isTiff) {
      try {
        const headerBuf = await file.slice(0, 4).arrayBuffer();
        const view = new Uint8Array(headerBuf);
        const littleEndian = view[0] === 0x49 && view[1] === 0x49 && view[2] === 42 && view[3] === 0;
        const bigEndian = view[0] === 0x4d && view[1] === 0x4d && view[2] === 0 && view[3] === 42;
        const bigTiff =
          (view[0] === 0x49 && view[1] === 0x49 && view[2] === 43) ||
          (view[0] === 0x4d && view[1] === 0x4d && view[3] === 43);
        hasTiffHeader = littleEndian || bigEndian || bigTiff;
      } catch {
        hasTiffHeader = undefined;
      }
    }

    let previewUrl: string | null = null;
    let dimensions: { width: number; height: number } | undefined;
    let canBrowserPreview = false;
    let previewNotice: string | undefined;

    if (isBenchmarkImg) {
      previewUrl = URL.createObjectURL(file);
      canBrowserPreview = true;
      try {
        dimensions = await new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
          img.onerror = reject;
          img.src = previewUrl!;
        });
      } catch {
        dimensions = undefined;
      }
    } else {
      canBrowserPreview = false;
      previewNotice =
        'This browser cannot natively preview raw GeoTIFF/TIFF rasters. Header validated; backend tiling will render full bands.';
    }

    const inferredModality: SensorModality =
      mode === 'optical_sar'
        ? effectiveUploadSlot === 'sar'
          ? 'sar'
          : 'optical'
        : uploadModality;

    const uploadRecord: ManualUploadedScene = {
      id: `upload-${Date.now()}`,
      fileName: name,
      fileSizeBytes: file.size,
      mimeType: file.type || (isTiff ? 'image/tiff' : 'image/png'),
      extension: ext,
      formatKind: isTiff ? 'geotiff' : 'benchmark_raster',
      modality: inferredModality,
      acquisitionDate: uploadDate,
      previewUrl,
      canBrowserPreview,
      previewNotice,
      dimensions,
      hasTiffHeader,
      benchmarkModeApproved: isBenchmarkImg ? benchmarkMode : true,
      bbox: aoi?.bbox,
    };

    registerUploadedFile(uploadRecord.id, file);
    onAssignUpload(effectiveUploadSlot, uploadRecord);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const isSarOnlyFilter = sensorFilter === 'sar';

  const beforeSlot = selectedInputs.before;
  const afterSlot = selectedInputs.after;
  const beforePreview =
    beforeSlot?.source === 'catalogue'
      ? beforeSlot.scene?.previewUrl
      : beforeSlot?.upload?.previewUrl;
  const afterPreview =
    afterSlot?.source === 'catalogue'
      ? afterSlot.scene?.previewUrl
      : afterSlot?.upload?.previewUrl;

  const isSceneAssigned = (sceneId: string): string | null => {
    if (mode === 'single' && selectedInputs.primary?.scene?.id === sceneId) return 'Selected';
    if (mode === 'optical_sar') {
      if (selectedInputs.optical?.scene?.id === sceneId) return 'Optical';
      if (selectedInputs.sar?.scene?.id === sceneId) return 'SAR';
    }
    if (mode === 'before_after') {
      if (selectedInputs.before?.scene?.id === sceneId) return 'Before';
      if (selectedInputs.after?.scene?.id === sceneId) return 'After';
    }
    return null;
  };

  const activeModeSlotEntries: Array<{
    key: SceneInputSlot['slotKey'];
    title: string;
    slot: SceneInputSlot | null;
  }> =
    mode === 'single'
      ? [{ key: 'primary', title: 'Primary Scene', slot: selectedInputs.primary }]
      : mode === 'optical_sar'
        ? [
            { key: 'optical', title: 'Optical (S2)', slot: selectedInputs.optical },
            { key: 'sar', title: 'SAR Radar (S1)', slot: selectedInputs.sar },
          ]
        : [
            { key: 'before', title: 'Before (T1)', slot: selectedInputs.before },
            { key: 'after', title: 'After (T2)', slot: selectedInputs.after },
          ];

  return (
    <aside
      aria-label="Workflow setup and scene catalogue"
      className="h-full w-full flex flex-col border-r overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-panel)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div
        className="h-10 shrink-0 px-3 flex items-center justify-between border-b"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <span
          className="text-xs font-semibold tracking-wide uppercase font-mono"
          style={{ color: 'var(--text-secondary)' }}
        >
          1–3 · Inputs &amp; Imagery
        </span>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close panel"
            className="lg:hidden p-1 rounded cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto sq-scroll p-3 space-y-4">
        <section
          aria-labelledby="step-1-heading"
          className="rounded border p-3 space-y-2.5"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor:
              activeStep === 1 ? 'var(--accent-teal)' : 'var(--border-subtle)',
          }}
          onClick={() => activeStep !== 1 && onSelectStep(1)}
        >
          <div className="flex items-center justify-between">
            <h2
              id="step-1-heading"
              className="text-xs font-semibold flex items-center gap-2"
            >
              <span
                className="w-5 h-5 rounded-full text-[11px] font-mono flex items-center justify-center"
                style={{
                  backgroundColor: 'var(--accent-teal-dim)',
                  color: 'var(--accent-teal)',
                }}
              >
                1
              </span>
              <span>Analysis Mode</span>
            </h2>
            <span
              className="text-[10px] font-mono uppercase"
              style={{ color: 'var(--text-muted)' }}
            >
              {MODE_OPTIONS.find((m) => m.id === mode)?.slots}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Input mode">
            {MODE_OPTIONS.map((opt) => {
              const selected = mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={(e) => {
                    e.stopPropagation();
                    onChangeMode(opt.id);
                  }}
                  className="text-left p-2 rounded border transition-colors cursor-pointer"
                  style={{
                    backgroundColor: selected
                      ? 'var(--accent-teal-dim)'
                      : 'var(--bg-panel)',
                    borderColor: selected
                      ? 'var(--accent-teal)'
                      : 'var(--border-subtle)',
                  }}
                >
                  <div
                    className="text-xs font-semibold leading-tight"
                    style={{
                      color: selected ? 'var(--text-primary)' : 'var(--text-secondary)',
                    }}
                  >
                    {opt.title}
                  </div>
                  <div
                    className="text-[10px] leading-snug mt-0.5"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {opt.subtitle}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        <section
          aria-labelledby="step-2-heading"
          className="rounded border p-3 space-y-3"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor:
              activeStep === 2 ? 'var(--accent-teal)' : 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center justify-between">
            <h2
              id="step-2-heading"
              className="text-xs font-semibold flex items-center gap-2"
            >
              <span
                className="w-5 h-5 rounded-full text-[11px] font-mono flex items-center justify-center"
                style={{
                  backgroundColor: aoi ? 'var(--accent-teal)' : 'var(--accent-teal-dim)',
                  color: aoi ? '#0B1220' : 'var(--accent-teal)',
                }}
              >
                2
              </span>
              <span>Area of Interest (AOI)</span>
            </h2>
            {aoi && (
              <span
                className="text-[11px] font-mono"
                style={{
                  color: aoi.exceedsLimit
                    ? 'var(--accent-saffron)'
                    : 'var(--accent-teal)',
                }}
              >
                {aoi.areaKm2.toLocaleString()} km²
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              onSelectStep(2);
              onSetDrawingAoi(!isDrawingAoi);
            }}
            className="w-full h-9 px-3 rounded border text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            style={{
              backgroundColor: isDrawingAoi ? 'var(--accent-teal)' : 'var(--bg-panel)',
              borderColor: 'var(--accent-teal)',
              color: isDrawingAoi ? '#0B1220' : 'var(--accent-teal)',
            }}
          >
            <SquareDashedMousePointer className="w-4 h-4" />
            <span>
              {isDrawingAoi
                ? 'Drawing on Map (Click & Drag · Esc cancels)'
                : aoi
                  ? 'Redraw AOI Rectangle'
                  : 'Draw AOI on Map'}
            </span>
          </button>

          <form onSubmit={handlePlaceSubmit} className="space-y-1.5">
            <label
              htmlFor="place-search-input"
              className="text-[11px] font-medium block"
              style={{ color: 'var(--text-muted)' }}
            >
              Place search (press Enter)
            </label>
            <div className="flex gap-1.5">
              <div className="relative flex-1">
                <Search
                  className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: 'var(--text-muted)' }}
                />
                <input
                  id="place-search-input"
                  type="text"
                  value={placeQuery}
                  onChange={(e) => setPlaceQuery(e.target.value)}
                  placeholder="e.g. Chilika Lake, Pune, Kaziranga"
                  className="w-full h-8 pl-8 pr-2.5 rounded border text-xs"
                  style={{
                    backgroundColor: 'var(--bg-panel)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
              <button
                type="submit"
                disabled={placeLoading}
                className="h-8 px-2.5 rounded border text-xs font-medium cursor-pointer disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                {placeLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Go'}
              </button>
            </div>
            {placeError && (
              <p className="text-[11px]" style={{ color: 'var(--accent-saffron)' }}>
                {placeError}
              </p>
            )}
            {placeResults.length > 0 && (
              <ul
                className="rounded border divide-y max-h-32 overflow-y-auto sq-scroll"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                {placeResults.map((p) => (
                  <li key={p.place_id}>
                    <button
                      type="button"
                      onClick={() => handleSelectPlace(p)}
                      className="w-full text-left px-2.5 py-1.5 text-[11px] hover:opacity-90 flex items-start gap-1.5 cursor-pointer"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      <MapPin
                        className="w-3 h-3 mt-0.5 shrink-0"
                        style={{ color: 'var(--accent-teal)' }}
                      />
                      <span className="line-clamp-2">{p.display_name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </form>

          <form onSubmit={handleLatLonSubmit} className="space-y-1">
            <label
              htmlFor="latlon-input"
              className="text-[11px] font-medium block"
              style={{ color: 'var(--text-muted)' }}
            >
              Coordinates (lat, lon)
            </label>
            <div className="flex gap-1.5">
              <input
                id="latlon-input"
                type="text"
                value={latLonInput}
                onChange={(e) => setLatLonInput(e.target.value)}
                placeholder="28.6139, 77.2090"
                className="flex-1 h-8 px-2.5 rounded border text-xs font-mono"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
              <button
                type="submit"
                className="h-8 px-2.5 rounded border text-xs font-medium cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                Jump
              </button>
            </div>
            {latLonError && (
              <p className="text-[11px]" style={{ color: 'var(--accent-saffron)' }}>
                {latLonError}
              </p>
            )}
          </form>

          <div className="space-y-1.5">
            <div
              className="text-[11px] font-medium"
              style={{ color: 'var(--text-muted)' }}
            >
              Indian presets (fly &amp; set sample AOI)
            </div>
            <div className="flex flex-wrap gap-1.5">
              {INDIAN_CITY_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handlePresetClick(preset)}
                  title={`${preset.region} — ${preset.note}`}
                  className="px-2 py-1 rounded border text-[11px] transition-colors cursor-pointer"
                  style={{
                    backgroundColor:
                      aoi?.label === preset.name
                        ? 'var(--accent-teal-dim)'
                        : 'var(--bg-panel)',
                    borderColor:
                      aoi?.label === preset.name
                        ? 'var(--accent-teal)'
                        : 'var(--border-subtle)',
                    color:
                      aoi?.label === preset.name
                        ? 'var(--accent-teal)'
                        : 'var(--text-secondary)',
                  }}
                >
                  {preset.name}
                </button>
              ))}
            </div>
          </div>

          {aoi && (
            <div
              className="rounded border p-2.5 space-y-2"
              style={{
                backgroundColor: 'var(--bg-panel)',
                borderColor: aoi.exceedsLimit
                  ? 'var(--accent-saffron)'
                  : 'var(--border-subtle)',
              }}
            >
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div>
                  <div style={{ color: 'var(--text-muted)' }}>Area</div>
                  <div className="font-mono font-semibold">
                    {aoi.areaKm2.toLocaleString()} km²
                  </div>
                </div>
                <div>
                  <div style={{ color: 'var(--text-muted)' }}>Centroid</div>
                  <div className="font-mono">
                    {aoi.centroid[0].toFixed(3)}°, {aoi.centroid[1].toFixed(3)}°
                  </div>
                </div>
              </div>

              {aoi.exceedsLimit && (
                <div
                  className="flex items-start gap-1.5 p-2 rounded text-[11px]"
                  style={{
                    backgroundColor: 'var(--accent-saffron-dim)',
                    color: 'var(--accent-saffron)',
                  }}
                >
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>
                    AOI exceeds the {MAX_AOI_KM2.toLocaleString()} km² analysis limit. Draw
                    a smaller box for accurate Sentinel queries.
                  </span>
                </div>
              )}

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleExportGeoJson}
                  className="flex-1 h-7 px-2 rounded border text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <Download className="w-3 h-3" />
                  <span>Export GeoJSON</span>
                </button>
                <button
                  type="button"
                  onClick={() => onAoiChange(null)}
                  className="h-7 px-2.5 rounded border text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset</span>
                </button>
              </div>
            </div>
          )}
        </section>

        <section
          aria-labelledby="step-3-heading"
          className="rounded border p-3 space-y-3"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor:
              activeStep === 3 ? 'var(--accent-teal)' : 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center justify-between">
            <h2
              id="step-3-heading"
              className="text-xs font-semibold flex items-center gap-2"
            >
              <span
                className="w-5 h-5 rounded-full text-[11px] font-mono flex items-center justify-center"
                style={{
                  backgroundColor: hasRequiredScenes
                    ? 'var(--accent-teal)'
                    : 'var(--accent-teal-dim)',
                  color: hasRequiredScenes ? '#0B1220' : 'var(--accent-teal)',
                }}
              >
                3
              </span>
              <span>Sentinel Scenes &amp; Uploads</span>
            </h2>
            {mode === 'before_after' && selectedInputs.before && selectedInputs.after && (
              <button
                type="button"
                onClick={onSwapBeforeAfter}
                className="text-[11px] flex items-center gap-1 px-1.5 py-0.5 rounded border cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
                title="Swap Before and After scenes"
              >
                <ArrowLeftRight className="w-3 h-3" />
                <span>Swap</span>
              </button>
            )}
          </div>

          <div className="space-y-1.5">
            {activeModeSlotEntries.map(({ key, title, slot }) => (
              <div
                key={key}
                className="rounded border px-2.5 py-2 flex items-center justify-between gap-2"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: slot ? 'var(--accent-teal)' : 'var(--border-subtle)',
                }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span
                      className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded"
                      style={{
                        backgroundColor: slot
                          ? 'var(--accent-teal-dim)'
                          : 'var(--bg-surface)',
                        color: slot ? 'var(--accent-teal)' : 'var(--text-muted)',
                      }}
                    >
                      {title}
                    </span>
                    {slot && (
                      <span
                        className="text-[10px] font-mono"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {slot.source === 'catalogue'
                          ? slot.scene?.datetime.slice(0, 10)
                          : slot.upload?.acquisitionDate}
                      </span>
                    )}
                  </div>
                  <div
                    className="text-[11px] font-mono truncate mt-1"
                    style={{
                      color: slot ? 'var(--text-primary)' : 'var(--text-muted)',
                    }}
                  >
                    {slot
                      ? slot.source === 'catalogue'
                        ? slot.scene?.id
                        : slot.upload?.fileName
                      : 'Empty — select below or upload'}
                  </div>
                  {slot?.source === 'upload' && slot.upload?.previewNotice && (
                    <div
                      className="text-[10px] mt-1 leading-snug"
                      style={{ color: 'var(--accent-saffron)' }}
                    >
                      {slot.upload.previewNotice}
                    </div>
                  )}
                </div>
                {slot && (
                  <button
                    type="button"
                    onClick={() => onClearSlot(key)}
                    aria-label={`Remove ${title}`}
                    className="p-1 rounded hover:opacity-80 shrink-0 cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>

          {mode === 'before_after' && beforePreview && afterPreview && (
            <SwipePreviewCard
              beforeUrl={beforePreview}
              afterUrl={afterPreview}
              beforeLabel={
                beforeSlot?.source === 'catalogue'
                  ? `T1 · ${beforeSlot.scene?.datetime.slice(0, 10)}`
                  : `T1 · ${beforeSlot?.upload?.acquisitionDate || 'Before'}`
              }
              afterLabel={
                afterSlot?.source === 'catalogue'
                  ? `T2 · ${afterSlot.scene?.datetime.slice(0, 10)}`
                  : `T2 · ${afterSlot?.upload?.acquisitionDate || 'After'}`
              }
              swipePercent={swipePercent}
              onSwipePercentChange={onSwipePercentChange}
              onEnableMapSwipe={onToggleSwipe}
              mapSwipeEnabled={swipeEnabled}
            />
          )}

          <div
            className="grid grid-cols-2 rounded border p-0.5"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <button
              type="button"
              onClick={() => setSceneSourceTab('catalogue')}
              className="h-7 rounded text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              style={{
                backgroundColor:
                  sceneSourceTab === 'catalogue'
                    ? 'var(--accent-teal-dim)'
                    : 'transparent',
                color:
                  sceneSourceTab === 'catalogue'
                    ? 'var(--accent-teal)'
                    : 'var(--text-muted)',
              }}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Sentinel STAC</span>
            </button>
            <button
              type="button"
              onClick={() => setSceneSourceTab('upload')}
              className="h-7 rounded text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              style={{
                backgroundColor:
                  sceneSourceTab === 'upload' ? 'var(--accent-teal-dim)' : 'transparent',
                color:
                  sceneSourceTab === 'upload'
                    ? 'var(--accent-teal)'
                    : 'var(--text-muted)',
              }}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Manual Upload</span>
            </button>
          </div>

          {sceneSourceTab === 'catalogue' ? (
            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label
                    htmlFor="year-select"
                    className="text-[11px] block mb-1"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    Year
                  </label>
                  <select
                    id="year-select"
                    value={String(searchYear)}
                    onChange={(e) =>
                      onChangeSearchYear(
                        e.target.value === 'all' ? 'all' : Number(e.target.value),
                      )
                    }
                    className="w-full h-8 px-2 rounded border text-xs font-mono"
                    style={{
                      backgroundColor: 'var(--bg-panel)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {YEAR_OPTIONS.map((yr) => (
                      <option key={String(yr)} value={String(yr)}>
                        {yr === 'all' ? 'All years' : yr}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="sensor-select"
                    className="text-[11px] block mb-1"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    Collection
                  </label>
                  <select
                    id="sensor-select"
                    value={sensorFilter}
                    onChange={(e) =>
                      onChangeSensorFilter(
                        e.target.value as 'auto' | 'optical' | 'sar' | 'both',
                      )
                    }
                    className="w-full h-8 px-2 rounded border text-xs"
                    style={{
                      backgroundColor: 'var(--bg-panel)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <option value="auto">
                      {mode === 'optical_sar'
                        ? 'Auto (S2 Optical + S1 SAR)'
                        : mode === 'before_after'
                          ? 'Auto (Optical S2 · Matched)'
                          : 'Auto (Optical S2)'}
                    </option>
                    <option value="optical">Sentinel-2 L2A (Optical)</option>
                    <option value="sar">Sentinel-1 GRD (SAR)</option>
                    <option value="both">Both S2 + S1</option>
                  </select>
                </div>
              </div>

              {!isSarOnlyFilter ? (
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span
                      className="flex items-center gap-1"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <Cloud className="w-3 h-3" />
                      Max cloud (Optical S2 only)
                    </span>
                    <span className="font-mono" style={{ color: 'var(--text-primary)' }}>
                      &le; {maxCloudCover}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={maxCloudCover}
                    onChange={(e) => onChangeMaxCloudCover(Number(e.target.value))}
                    className="w-full accent-[#3BA7A0]"
                  />
                </div>
              ) : (
                <div
                  className="text-[11px] px-2 py-1.5 rounded border"
                  style={{
                    backgroundColor: 'var(--bg-panel)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-muted)',
                  }}
                >
                  Cloud cover filter disabled: Sentinel-1 SAR radar penetrates cloud cover.
                </div>
              )}

              {!aoi ? (
                <div
                  className="rounded border p-4 text-center space-y-1.5"
                  style={{
                    backgroundColor: 'var(--bg-panel)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <SquareDashedMousePointer
                    className="w-5 h-5 mx-auto"
                    style={{ color: 'var(--text-muted)' }}
                  />
                  <div className="text-xs font-medium">Draw an AOI to query Sentinel</div>
                  <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Real Sentinel-2 L2A and Sentinel-1 GRD scenes load automatically from
                    Element84 Earth Search STAC.
                  </p>
                </div>
              ) : scenesLoading ? (
                <div className="space-y-2" aria-busy="true">
                  <div
                    className="flex items-center gap-2 text-xs"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <Loader2
                      className="w-3.5 h-3.5 animate-spin"
                      style={{ color: 'var(--accent-teal)' }}
                    />
                    <span>Querying Element84 Earth Search STAC...</span>
                  </div>
                  {[0, 1, 2].map((i) => (
                    <div
                      key={i}
                      className="h-20 rounded border animate-pulse"
                      style={{
                        backgroundColor: 'var(--bg-panel)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    />
                  ))}
                </div>
              ) : scenesError ? (
                <div
                  className="rounded border p-3 space-y-2"
                  style={{
                    backgroundColor: 'var(--status-error-dim)',
                    borderColor: 'var(--status-error)',
                  }}
                >
                  <div
                    className="flex items-start gap-2 text-xs font-medium"
                    style={{ color: 'var(--status-error)' }}
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>STAC search error: {scenesError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={onRetryScenes}
                    className="h-7 px-2.5 rounded border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-panel)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Retry Search</span>
                  </button>
                </div>
              ) : scenes.length === 0 ? (
                <div
                  className="rounded border p-3.5 text-center space-y-2"
                  style={{
                    backgroundColor: 'var(--bg-panel)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="text-xs font-medium">No Sentinel scenes found</div>
                  <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Try raising the cloud cover limit, switching to &ldquo;All years&rdquo;,
                    or including Sentinel-1 SAR radar.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      onChangeSearchYear('all');
                      onChangeMaxCloudCover(80);
                    }}
                    className="h-7 px-2.5 rounded border text-xs font-medium cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--accent-teal)',
                    }}
                  >
                    Widen Filters
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-mono" style={{ color: 'var(--text-muted)' }}>
                      Live: {scenes.filter((s) => s.modality === 'optical').length} S2 ·{' '}
                      {scenes.filter((s) => s.modality === 'sar').length} S1
                    </span>
                    <button
                      type="button"
                      onClick={onRetryScenes}
                      className="inline-flex items-center gap-1 cursor-pointer"
                      style={{ color: 'var(--accent-teal)' }}
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Refresh</span>
                    </button>
                  </div>

                  <div className="space-y-2 max-h-72 overflow-y-auto sq-scroll pr-0.5">
                    {scenes.map((scene) => {
                      const assignedTag = isSceneAssigned(scene.id);
                      const isSar = scene.modality === 'sar';
                      return (
                        <div
                          key={scene.id}
                          className="rounded border p-2 flex gap-2.5 transition-colors"
                          style={{
                            backgroundColor: assignedTag
                              ? 'var(--accent-teal-dim)'
                              : 'var(--bg-panel)',
                            borderColor: assignedTag
                              ? 'var(--accent-teal)'
                              : 'var(--border-subtle)',
                          }}
                        >
                          <SceneThumbnail scene={scene} />
                          <div className="min-w-0 flex-1 flex flex-col justify-between gap-1.5">
                            <div>
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-xs font-mono font-semibold">
                                  {scene.datetime.slice(0, 10)}
                                </span>
                                <span
                                  className="text-[10px] font-mono px-1.5 py-0.5 rounded"
                                  style={{
                                    backgroundColor: isSar
                                      ? 'var(--accent-saffron-dim)'
                                      : 'var(--bg-surface)',
                                    color: isSar
                                      ? 'var(--accent-saffron)'
                                      : 'var(--accent-teal)',
                                  }}
                                >
                                  {isSar
                                    ? `SAR ${scene.polarizations?.join('/') || 'GRD'}`
                                    : `Cloud ${scene.cloudCover ?? '—'}%`}
                                </span>
                              </div>
                              <div
                                className="text-[11px] flex items-center gap-1.5 mt-0.5"
                                style={{ color: 'var(--text-secondary)' }}
                              >
                                <span>{scene.platform}</span>
                                {assignedTag && (
                                  <span
                                    className="text-[10px] font-mono font-semibold"
                                    style={{ color: 'var(--accent-teal)' }}
                                  >
                                    · {assignedTag}
                                  </span>
                                )}
                              </div>
                              <div
                                className="text-[10px] font-mono truncate"
                                title={scene.id}
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {scene.id}
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5">
                              {mode === 'single' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onAssignCatalogueScene('primary', scene)
                                  }
                                  className="flex-1 h-6 px-2 rounded border text-[11px] font-medium cursor-pointer"
                                  style={{
                                    backgroundColor:
                                      assignedTag === 'Selected'
                                        ? 'var(--accent-teal)'
                                        : 'var(--bg-surface)',
                                    borderColor: 'var(--border-subtle)',
                                    color:
                                      assignedTag === 'Selected'
                                        ? '#0B1220'
                                        : 'var(--text-primary)',
                                  }}
                                >
                                  {assignedTag === 'Selected' ? 'Selected' : 'Select Scene'}
                                </button>
                              )}

                              {mode === 'optical_sar' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onAssignCatalogueScene(
                                      isSar ? 'sar' : 'optical',
                                      scene,
                                    )
                                  }
                                  className="flex-1 h-6 px-2 rounded border text-[11px] font-medium cursor-pointer"
                                  style={{
                                    backgroundColor: assignedTag
                                      ? 'var(--accent-teal)'
                                      : 'var(--bg-surface)',
                                    borderColor: 'var(--border-subtle)',
                                    color: assignedTag
                                      ? '#0B1220'
                                      : 'var(--text-primary)',
                                  }}
                                >
                                  {assignedTag
                                    ? `Assigned as ${assignedTag}`
                                    : isSar
                                      ? 'Set as SAR'
                                      : 'Set as Optical'}
                                </button>
                              )}

                              {mode === 'before_after' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onAssignCatalogueScene('before', scene)
                                    }
                                    className="flex-1 h-6 px-2 rounded border text-[11px] font-medium cursor-pointer"
                                    style={{
                                      backgroundColor:
                                        assignedTag === 'Before'
                                          ? 'var(--accent-teal)'
                                          : 'var(--bg-surface)',
                                      borderColor: 'var(--border-subtle)',
                                      color:
                                        assignedTag === 'Before'
                                          ? '#0B1220'
                                          : 'var(--text-primary)',
                                    }}
                                  >
                                    Before (T1)
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onAssignCatalogueScene('after', scene)
                                    }
                                    className="flex-1 h-6 px-2 rounded border text-[11px] font-medium cursor-pointer"
                                    style={{
                                      backgroundColor:
                                        assignedTag === 'After'
                                          ? 'var(--accent-saffron)'
                                          : 'var(--bg-surface)',
                                      borderColor: 'var(--border-subtle)',
                                      color:
                                        assignedTag === 'After'
                                          ? '#0B1220'
                                          : 'var(--text-primary)',
                                    }}
                                  >
                                    After (T2)
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              {mode !== 'single' && (
                <div className="grid grid-cols-2 gap-1.5">
                  {(mode === 'optical_sar'
                    ? ([
                        { key: 'optical', label: 'Upload Optical' },
                        { key: 'sar', label: 'Upload SAR' },
                      ] as const)
                    : ([
                        { key: 'before', label: 'Upload Before (T1)' },
                        { key: 'after', label: 'Upload After (T2)' },
                      ] as const)
                  ).map((btn) => (
                    <button
                      key={btn.key}
                      type="button"
                      onClick={() => setUploadSlotTarget(btn.key)}
                      className="h-7 px-2 rounded border text-[11px] font-medium cursor-pointer"
                      style={{
                        backgroundColor:
                          effectiveUploadSlot === btn.key
                            ? 'var(--accent-teal-dim)'
                            : 'var(--bg-panel)',
                        borderColor:
                          effectiveUploadSlot === btn.key
                            ? 'var(--accent-teal)'
                            : 'var(--border-subtle)',
                        color:
                          effectiveUploadSlot === btn.key
                            ? 'var(--accent-teal)'
                            : 'var(--text-secondary)',
                      }}
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                {mode !== 'optical_sar' && (
                  <div>
                    <label
                      htmlFor="upload-modality"
                      className="text-[11px] block mb-1"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Sensor Modality
                    </label>
                    <select
                      id="upload-modality"
                      value={uploadModality}
                      onChange={(e) =>
                        setUploadModality(e.target.value as SensorModality)
                      }
                      className="w-full h-8 px-2 rounded border text-xs"
                      style={{
                        backgroundColor: 'var(--bg-panel)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <option value="optical">Optical / Multispectral</option>
                      <option value="sar">SAR Radar</option>
                    </select>
                  </div>
                )}

                <div className={mode === 'optical_sar' ? 'col-span-2' : ''}>
                  <label
                    htmlFor="upload-date"
                    className="text-[11px] block mb-1"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    Acquisition Date
                  </label>
                  <input
                    id="upload-date"
                    type="date"
                    value={uploadDate}
                    onChange={(e) => setUploadDate(e.target.value)}
                    className="w-full h-8 px-2 rounded border text-xs font-mono"
                    style={{
                      backgroundColor: 'var(--bg-panel)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
              </div>

              <label
                className="flex items-start gap-2 p-2 rounded border text-[11px] cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: benchmarkMode
                    ? 'var(--accent-saffron)'
                    : 'var(--border-subtle)',
                }}
              >
                <input
                  type="checkbox"
                  checked={benchmarkMode}
                  onChange={(e) => {
                    setBenchmarkMode(e.target.checked);
                    setUploadError(null);
                  }}
                  className="mt-0.5 accent-[#E8913A]"
                />
                <span style={{ color: 'var(--text-secondary)' }}>
                  <strong style={{ color: 'var(--text-primary)' }}>
                    Benchmark dataset mode (PNG/JPEG)
                  </strong>{' '}
                  — Allow non-georeferenced PNG/JPEG images for EO benchmarks. Standard
                  uploads require GeoTIFF/TIFF.
                </span>
              </label>

              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void handleFileSelected(e.dataTransfer.files?.[0]);
                }}
                className="rounded border border-dashed p-4 text-center space-y-2"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                <FileImage
                  className="w-5 h-5 mx-auto"
                  style={{ color: 'var(--accent-teal)' }}
                />
                <div className="text-xs font-medium">
                  Drop {benchmarkMode ? 'GeoTIFF, TIFF, PNG, or JPEG' : 'GeoTIFF / TIFF'}{' '}
                  here
                </div>
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Assigned to{' '}
                  <span className="font-mono uppercase">{effectiveUploadSlot}</span> slot
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={
                    benchmarkMode
                      ? '.tif,.tiff,.geotiff,.png,.jpg,.jpeg'
                      : '.tif,.tiff,.geotiff'
                  }
                  onChange={(e) => void handleFileSelected(e.target.files?.[0])}
                  className="sr-only"
                  id="manual-raster-upload"
                />
                <label
                  htmlFor="manual-raster-upload"
                  className="inline-flex items-center gap-1.5 h-7 px-3 rounded border text-xs font-medium cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--accent-teal)',
                    color: 'var(--accent-teal)',
                  }}
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Choose File</span>
                </label>
              </div>

              {uploadError && (
                <div
                  role="alert"
                  className="rounded border p-2.5 flex items-start gap-2 text-[11px]"
                  style={{
                    backgroundColor: 'var(--status-error-dim)',
                    borderColor: 'var(--status-error)',
                    color: 'var(--status-error)',
                  }}
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{uploadError}</span>
                </div>
              )}

              {activeModeSlotEntries
                .filter((e) => e.slot?.source === 'upload' && e.slot.upload)
                .map(({ key, title, slot }) => {
                  const u = slot!.upload!;
                  return (
                    <div
                      key={`u-meta-${key}`}
                      className="rounded border p-2 text-[11px] space-y-1"
                      style={{
                        backgroundColor: 'var(--bg-panel)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between font-mono">
                        <span className="truncate font-medium">{u.fileName}</span>
                        <span style={{ color: 'var(--text-muted)' }}>
                          {formatBytes(u.fileSizeBytes)}
                        </span>
                      </div>
                      <div style={{ color: 'var(--text-muted)' }}>
                        Slot: {title} · Modality: {u.modality.toUpperCase()}
                        {u.dimensions
                          ? ` · ${u.dimensions.width}x${u.dimensions.height}px`
                          : ''}
                      </div>
                      {u.canBrowserPreview && u.previewUrl ? (
                        <img
                          src={u.previewUrl}
                          alt={u.fileName}
                          className="w-full h-24 object-cover rounded border mt-1"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        />
                      ) : (
                        <div
                          className="p-2 rounded text-[11px] flex items-start gap-1.5 mt-1"
                          style={{
                            backgroundColor: 'var(--accent-saffron-dim)',
                            color: 'var(--accent-saffron)',
                          }}
                        >
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>
                            {u.previewNotice ||
                              'Browser cannot natively preview TIFF rasters.'}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
