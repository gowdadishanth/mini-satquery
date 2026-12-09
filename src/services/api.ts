import * as turf from '@turf/turf';
import { jsPDF } from 'jspdf';
import type {
  AOIGeometry,
  AnalysisRequestPayload,
  AnalysisResponse,
  AnalysisResult,
  AnalysisTaskType,
  CityPreset,
  InputMode,
  NominatimPlace,
  ResultBoundingBox,
  ResultChangePolygon,
  ResultMaskFeature,
  SceneInputSlot,
  SentinelScene,
  SentinelSearchParams,
} from '@/types/satquery';

export const BACKEND_API_BASE_URL =
  (import.meta.env.VITE_SATQUERY_API_URL as string | undefined) ||
  (import.meta.env.VITE_SATYADRISTI_API_URL as string | undefined) ||
  '';

const uploadedFilesInMemory = new Map<string, File>();

export function registerUploadedFile(uploadId: string, file: File): void {
  uploadedFilesInMemory.set(uploadId, file);
}

export function unregisterUploadedFile(uploadId: string): void {
  uploadedFilesInMemory.delete(uploadId);
}

export function resolveBackendUrl(pathOrUrl: string): string {
  if (/^(https?:|data:|blob:)/i.test(pathOrUrl)) return pathOrUrl;
  const base = BACKEND_API_BASE_URL.replace(/\/$/, '');
  if (!base) return pathOrUrl;
  return `${base}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
}

export const STAC_SEARCH_ENDPOINT = 'https://earth-search.aws.element84.com/v1/search';
export const PC_DATA_PREVIEW_ENDPOINT =
  'https://planetarycomputer.microsoft.com/api/data/v1/item/preview.png';
export const NOMINATIM_SEARCH_ENDPOINT = 'https://nominatim.openstreetmap.org/search';

export const INDIAN_CITY_PRESETS: CityPreset[] = [
  {
    id: 'delhi',
    name: 'Delhi NCR',
    region: 'Yamuna Floodplain & Urban Core',
    lat: 28.6139,
    lon: 77.209,
    zoom: 11,
    note: 'Dense urban sprawl and Yamuna river corridor',
  },
  {
    id: 'mumbai',
    name: 'Mumbai',
    region: 'Thane Creek & Coastal Belt',
    lat: 19.076,
    lon: 72.8777,
    zoom: 11,
    note: 'Coastal port, mangroves, and monsoon SAR utility',
  },
  {
    id: 'bengaluru',
    name: 'Bengaluru',
    region: 'Urban Lakes & Peri-urban Growth',
    lat: 12.9716,
    lon: 77.5946,
    zoom: 11,
    note: 'Bellandur / Varthur lakes and rapid built-up change',
  },
  {
    id: 'hyderabad',
    name: 'Hyderabad',
    region: 'Hussain Sagar & IT Corridor',
    lat: 17.385,
    lon: 78.4867,
    zoom: 11,
    note: 'Reservoirs and western suburban expansion',
  },
  {
    id: 'sundarbans',
    name: 'Sundarbans',
    region: 'Ganga-Brahmaputra Delta',
    lat: 21.9497,
    lon: 89.1833,
    zoom: 10,
    note: 'Mangrove canopy, tidal channels, cloud-prone SAR target',
  },
  {
    id: 'chilika',
    name: 'Chilika Lake',
    region: 'Odisha Coastal Lagoon',
    lat: 19.7179,
    lon: 85.3206,
    zoom: 10,
    note: 'Brackish lagoon hydrology and shoreline dynamics',
  },
  {
    id: 'ahmedabad',
    name: 'Ahmedabad',
    region: 'Sabarmati Riverfront',
    lat: 23.0225,
    lon: 72.5714,
    zoom: 11,
    note: 'Semi-arid urban fabric and riverfront infrastructure',
  },
  {
    id: 'leh',
    name: 'Leh-Ladakh',
    region: 'Indus Valley High Altitude',
    lat: 34.1526,
    lon: 77.5771,
    zoom: 11,
    note: 'Glacial meltwater, snow cover, arid terrain',
  },
];

export const SUGGESTED_QUESTIONS: Array<{
  text: string;
  recommendedMode: InputMode;
  task: Exclude<AnalysisTaskType, 'auto'>;
}> = [
  {
    text: 'Describe the land cover and major objects.',
    recommendedMode: 'single',
    task: 'captioning',
  },
  {
    text: 'Highlight the water body.',
    recommendedMode: 'single',
    task: 'grounding',
  },
  {
    text: 'What changed between these dates, and where?',
    recommendedMode: 'before_after',
    task: 'change_vqa',
  },
  {
    text: 'Identify built-up and water regions using optical and SAR.',
    recommendedMode: 'optical_sar',
    task: 'optical_sar',
  },
  {
    text: 'Has built-up area increased, decreased or stayed unchanged?',
    recommendedMode: 'before_after',
    task: 'change_vqa',
  },
];

interface RawStacFeature {
  id: string;
  collection: string;
  bbox: [number, number, number, number];
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon;
  properties: {
    datetime?: string;
    platform?: string;
    'eo:cloud_cover'?: number;
    'sar:polarizations'?: string[];
    'sat:orbit_state'?: string;
    'proj:epsg'?: number;
    'proj:code'?: string;
  };
  assets?: Record<string, { href?: string; type?: string }>;
  links?: Array<{ rel?: string; href?: string }>;
}

function parseEpsg(props: RawStacFeature['properties']): number | undefined {
  if (typeof props['proj:epsg'] === 'number') return props['proj:epsg'];
  if (typeof props['proj:code'] === 'string' && props['proj:code'].startsWith('EPSG:')) {
    const num = Number(props['proj:code'].slice(5));
    if (!Number.isNaN(num)) return num;
  }
  return undefined;
}

function isHttpUrl(url?: string | null): url is string {
  return Boolean(url && /^https?:\/\//i.test(url));
}

function buildSentinel1LivePreviewUrl(
  sceneId: string,
  polarizations?: string[],
  maxSize = 1024,
): string {
  const primaryPol = (polarizations?.[0] || 'vv').toLowerCase();
  const params = new URLSearchParams({
    collection: 'sentinel-1-grd',
    item: sceneId,
    assets: primaryPol,
    rescale: '0,400',
    format: 'png',
    max_size: String(maxSize),
  });
  return `${PC_DATA_PREVIEW_ENDPOINT}?${params.toString()}`;
}

/**
 * Queries Element84 Earth Search STAC API v1 for real Sentinel-2 L2A and Sentinel-1 GRD scenes.
 * Supports AbortController cancellation so stale requests never overwrite fresh results.
 */
export async function searchSentinelScenes(
  params: SentinelSearchParams,
  signal?: AbortSignal,
): Promise<SentinelScene[]> {
  const { aoi, collections, year, maxCloudCover, limit = 20 } = params;

  const datetime =
    year === 'all'
      ? undefined
      : `${year}-01-01T00:00:00Z/${year}-12-31T23:59:59Z`;

  const fetchCollection = async (
    collection: 'sentinel-2-l2a' | 'sentinel-1-grd',
    perLimit: number,
  ): Promise<SentinelScene[]> => {
    const queryWindow = async (windowDatetime: string | undefined, winLimit: number) => {
      const body: Record<string, unknown> = {
        collections: [collection],
        intersects: aoi.polygon.geometry,
        limit: winLimit,
        sortby: [{ field: 'properties.datetime', direction: 'desc' }],
      };
      if (windowDatetime) {
        body.datetime = windowDatetime;
      }
      if (collection === 'sentinel-2-l2a' && maxCloudCover < 100) {
        body.query = {
          'eo:cloud_cover': { lte: maxCloudCover },
        };
      }

      const res = await fetch(STAC_SEARCH_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/geo+json, application/json',
        },
        body: JSON.stringify(body),
        signal,
      });

      if (!res.ok) {
        throw new Error(`Earth Search STAC returned HTTP ${res.status}`);
      }

      const data = (await res.json()) as { features?: RawStacFeature[] };
      return Array.isArray(data.features) ? data.features : [];
    };

    let features: RawStacFeature[];
    if (year === 'all') {
      // Sample across the last 4 years so multi-year change comparisons see older baselines too
      const curYear = new Date().getFullYear();
      const years = [curYear, curYear - 1, curYear - 2, curYear - 3];
      const perYear = Math.max(3, Math.ceil(perLimit / years.length));
      const yearlyResults = await Promise.all(
        years.map((yr) =>
          queryWindow(`${yr}-01-01T00:00:00Z/${yr}-12-31T23:59:59Z`, perYear).catch(
            () => [] as RawStacFeature[],
          ),
        ),
      );
      const seen = new Set<string>();
      features = yearlyResults
        .flat()
        .filter((f) => {
          if (seen.has(f.id)) return false;
          seen.add(f.id);
          return true;
        });
    } else {
      features = await queryWindow(datetime, perLimit);
    }

    return features.map((f): SentinelScene => {
      const isOptical = collection === 'sentinel-2-l2a';
      const rawThumb =
        f.assets?.thumbnail?.href || f.assets?.rendered_preview?.href || null;
      const rawPreview =
        f.assets?.rendered_preview?.href || f.assets?.thumbnail?.href || null;
      const pols = f.properties?.['sar:polarizations'];

      // Element84 returns public HTTPS previews for Sentinel-2, while Sentinel-1 GRD thumbnails
      // use s3:// URIs that browsers cannot render directly; resolve live HTTPS SAR previews.
      const thumb = isHttpUrl(rawThumb)
        ? rawThumb
        : !isOptical
          ? buildSentinel1LivePreviewUrl(f.id, pols, 256)
          : null;
      const preview = isHttpUrl(rawPreview)
        ? rawPreview
        : !isOptical
          ? buildSentinel1LivePreviewUrl(f.id, pols, 1024)
          : null;
      const selfLink = f.links?.find((l) => l.rel === 'self')?.href;

      return {
        id: f.id,
        collection,
        modality: isOptical ? 'optical' : 'sar',
        datetime: f.properties?.datetime || new Date().toISOString(),
        platform: (f.properties?.platform || (isOptical ? 'sentinel-2' : 'sentinel-1'))
          .toUpperCase()
          .replace('SENTINEL-', 'Sentinel-'),
        cloudCover:
          isOptical && typeof f.properties?.['eo:cloud_cover'] === 'number'
            ? Math.round(f.properties['eo:cloud_cover'] * 10) / 10
            : null,
        polarizations: pols,
        orbitState: f.properties?.['sat:orbit_state'],
        epsg: parseEpsg(f.properties || {}),
        bbox: f.bbox,
        geometry: f.geometry,
        thumbnailUrl: thumb,
        previewUrl: preview,
        stacSelfUrl: selfLink,
        assets: f.assets
          ? Object.fromEntries(
              Object.entries(f.assets)
                .filter(([, asset]) => typeof asset?.href === 'string' && asset.href.length > 0)
                .map(([key, asset]) => [
                  key,
                  { href: asset.href as string, ...(asset.type ? { type: asset.type } : {}) },
                ]),
            )
          : undefined,
      };
    });
  };

  const uniqueCols = Array.from(new Set(collections));
  if (uniqueCols.length === 0) return [];

  const perCollectionLimit = uniqueCols.length > 1 ? Math.ceil(limit * 0.6) : limit;
  const settled = await Promise.allSettled(
    uniqueCols.map((col) => fetchCollection(col, perCollectionLimit)),
  );

  const fulfilled = settled
    .filter((r): r is PromiseFulfilledResult<SentinelScene[]> => r.status === 'fulfilled')
    .flatMap((r) => r.value);

  if (fulfilled.length === 0) {
    const firstRejected = settled.find(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    if (firstRejected) {
      throw firstRejected.reason instanceof Error
        ? firstRejected.reason
        : new Error(String(firstRejected.reason));
    }
  }

  return fulfilled
    .sort((a, b) => new Date(b.datetime).getTime() - new Date(a.datetime).getTime())
    .slice(0, limit);
}

/**
 * Place search via OpenStreetMap Nominatim (invoked strictly on user submit).
 */
export async function searchPlaceNominatim(
  query: string,
  signal?: AbortSignal,
): Promise<NominatimPlace[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const url = `${NOMINATIM_SEARCH_ENDPOINT}?format=json&limit=5&q=${encodeURIComponent(trimmed)}`;
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
    },
    signal,
  });
  if (!res.ok) {
    throw new Error(`Place search failed (HTTP ${res.status})`);
  }
  return (await res.json()) as NominatimPlace[];
}

/**
 * Backend Analysis Contract.
 * Until VITE_SATYADRISTI_API_URL is configured and connected, returns a structured
 * "Backend not connected" response without fabricating live inference.
 */
export async function runAnalysis(
  payload: AnalysisRequestPayload,
  signal?: AbortSignal,
): Promise<AnalysisResponse> {
  const endpoint = BACKEND_API_BASE_URL
    ? `${BACKEND_API_BASE_URL.replace(/\/$/, '')}/api/v1/analyze`
    : '/api/v1/analyze';

  if (!BACKEND_API_BASE_URL) {
    await new Promise((resolve) => setTimeout(resolve, 350));
    return {
      status: 'backend_not_connected',
      message: 'Backend not connected',
      endpoint,
      requestPreview: {
        mode: payload.mode,
        task: payload.task,
        question: payload.question,
        inputCount: payload.inputs.length,
        hasAoi: Boolean(payload.aoi),
      },
    };
  }

  try {
    const uploadSlots = payload.inputs.filter(
      (slot) => slot.source === 'upload' && slot.upload,
    );
    let res: Response;

    if (uploadSlots.length > 0) {
      const formData = new FormData();
      formData.append('payload', JSON.stringify(payload));
      for (const slot of uploadSlots) {
        const uploadId = slot.upload?.id;
        const file = uploadId ? uploadedFilesInMemory.get(uploadId) : undefined;
        if (file) {
          formData.append(`file_${slot.slotKey}`, file, file.name);
        }
      }
      res = await fetch(endpoint, {
        method: 'POST',
        body: formData,
        signal,
      });
    } else {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
      });
    }

    if (!res.ok) {
      let errorMessage = `Backend returned HTTP ${res.status}`;
      try {
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          const errJson = (await res.json()) as {
            detail?: unknown;
            message?: unknown;
            error?: unknown;
          };
          const rawMsg = errJson.message ?? errJson.detail ?? errJson.error;
          if (typeof rawMsg === 'string' && rawMsg.trim()) {
            errorMessage = rawMsg.trim();
          } else if (Array.isArray(rawMsg) && rawMsg.length > 0) {
            errorMessage = rawMsg
              .map((item) =>
                typeof item === 'object' && item && 'msg' in item
                  ? String((item as { msg: unknown }).msg)
                  : String(item),
              )
              .join('; ');
          }
        } else {
          const errText = (await res.text()).trim();
          if (errText) errorMessage = errText;
        }
      } catch {
        // Keep HTTP status fallback if error body cannot be parsed
      }
      return {
        status: 'error',
        message: errorMessage,
      };
    }
    const data = (await res.json()) as AnalysisResult;
    return { status: 'ok', result: data };
  } catch (err) {
    return {
      status: 'error',
      message: err instanceof Error ? err.message : 'Unable to reach SatQuery analysis engine',
    };
  }
}

export function inferTaskFromQuestion(
  question: string,
  mode: InputMode,
  selectedTask: AnalysisTaskType,
): Exclude<AnalysisTaskType, 'auto'> {
  if (selectedTask !== 'auto') return selectedTask;
  const q = question.toLowerCase();
  if (mode === 'before_after' || /change|increase|decrease|between|diff|shift|expansion/.test(q)) {
    return 'change_vqa';
  }
  if (mode === 'optical_sar' || /sar|radar|optical.*sar|fusion/.test(q)) {
    return 'optical_sar';
  }
  if (/highlight|locate|find|where is|segment|mask|bounding|detect/.test(q)) {
    return 'grounding';
  }
  if (/describe|summarize|caption|overview|land cover/.test(q)) {
    return 'captioning';
  }
  return 'vqa';
}

export const TASK_LABELS: Record<Exclude<AnalysisTaskType, 'auto'>, string> = {
  vqa: 'Visual Question Answering (VQA)',
  captioning: 'Scene Captioning & Land Cover',
  grounding: 'Text-Guided Object Grounding',
  change_vqa: 'Bi-Temporal Change Analysis',
  optical_sar: 'Optical + SAR Joint Analysis',
};

/**
 * Generates clearly labelled SAMPLE DATA anchored inside the user's current AOI
 * (or Delhi NCR fallback) so users can inspect the full results UI before connecting a backend.
 */
export function buildDemoAnalysisResult(options: {
  mode: InputMode;
  task: AnalysisTaskType;
  question: string;
  aoi: AOIGeometry | null;
  inputs: SceneInputSlot[];
  simulateLowConfidence?: boolean;
}): AnalysisResult {
  const { mode, task, question, aoi, inputs, simulateLowConfidence = false } = options;
  const resolvedTask = inferTaskFromQuestion(question, mode, task);

  const bbox: [number, number, number, number] = aoi
    ? aoi.bbox
    : [77.14, 28.56, 77.3, 28.68];
  const [w, s, e, n] = bbox;
  const dx = e - w;
  const dy = n - s;

  const makeSubBBox = (
    fx0: number,
    fy0: number,
    fx1: number,
    fy1: number,
  ): [number, number, number, number] => [
    w + dx * fx0,
    s + dy * fy0,
    w + dx * fx1,
    s + dy * fy1,
  ];

  const makePoly = (coords: Array<[number, number]>): GeoJSON.Polygon => {
    const ring = coords.map(([fx, fy]) => [w + dx * fx, s + dy * fy]);
    ring.push(ring[0]);
    return { type: 'Polygon', coordinates: [ring] };
  };

  const boxArea = (b: [number, number, number, number]) =>
    Math.round((turf.area(turf.bboxPolygon(b)) / 1e6) * 100) / 100;
  const polyArea = (p: GeoJSON.Polygon) =>
    Math.round((turf.area(turf.feature(p)) / 1e6) * 100) / 100;

  const waterBBox = makeSubBBox(0.54, 0.14, 0.84, 0.78);
  const builtUpBBox = makeSubBBox(0.12, 0.24, 0.48, 0.68);
  const infraBBox = makeSubBBox(0.28, 0.7, 0.64, 0.88);

  const waterPoly = makePoly([
    [0.58, 0.16],
    [0.74, 0.2],
    [0.82, 0.46],
    [0.76, 0.74],
    [0.62, 0.76],
    [0.56, 0.48],
  ]);
  const builtUpPoly = makePoly([
    [0.14, 0.26],
    [0.44, 0.28],
    [0.47, 0.54],
    [0.39, 0.66],
    [0.16, 0.62],
  ]);
  const vegPoly = makePoly([
    [0.14, 0.68],
    [0.46, 0.72],
    [0.52, 0.88],
    [0.18, 0.86],
  ]);

  const changePoly1 = makePoly([
    [0.2, 0.3],
    [0.36, 0.32],
    [0.38, 0.48],
    [0.22, 0.45],
  ]);
  const changePoly2 = makePoly([
    [0.6, 0.5],
    [0.74, 0.52],
    [0.72, 0.68],
    [0.59, 0.64],
  ]);

  const totalArea = aoi
    ? aoi.areaKm2
    : Math.round((turf.area(turf.bboxPolygon(bbox)) / 1e6) * 100) / 100;
  const waterArea = polyArea(waterPoly);
  const builtUpArea = polyArea(builtUpPoly);
  const vegArea = polyArea(vegPoly);
  const changeArea1 = polyArea(changePoly1);
  const changeArea2 = polyArea(changePoly2);

  const boundingBoxes: ResultBoundingBox[] = [
    {
      id: 'bbox-water-1',
      label: 'Primary water channel / basin',
      category: 'water',
      confidence: simulateLowConfidence ? 0.58 : 0.91,
      bbox: waterBBox,
      areaKm2: boxArea(waterBBox),
    },
    {
      id: 'bbox-builtup-1',
      label: 'High-density built-up cluster',
      category: 'built_up',
      confidence: simulateLowConfidence ? 0.54 : 0.88,
      bbox: builtUpBBox,
      areaKm2: boxArea(builtUpBBox),
    },
    {
      id: 'bbox-infra-1',
      label: 'Transport & vegetation corridor',
      category: 'infrastructure',
      confidence: simulateLowConfidence ? 0.49 : 0.82,
      bbox: infraBBox,
      areaKm2: boxArea(infraBBox),
    },
  ];

  const masks: ResultMaskFeature[] = [
    {
      id: 'mask-water',
      label: 'Surface Water Mask',
      category: 'water',
      confidence: simulateLowConfidence ? 0.56 : 0.92,
      areaKm2: waterArea,
      coveragePct: Math.min(100, Math.round((waterArea / Math.max(0.01, totalArea)) * 100)),
      geometry: waterPoly,
    },
    {
      id: 'mask-builtup',
      label: 'Built-up Urban Mask',
      category: 'built_up',
      confidence: simulateLowConfidence ? 0.52 : 0.87,
      areaKm2: builtUpArea,
      coveragePct: Math.min(100, Math.round((builtUpArea / Math.max(0.01, totalArea)) * 100)),
      geometry: builtUpPoly,
    },
    {
      id: 'mask-veg',
      label: 'Vegetation / Green Cover',
      category: 'vegetation',
      confidence: simulateLowConfidence ? 0.61 : 0.84,
      areaKm2: vegArea,
      coveragePct: Math.min(100, Math.round((vegArea / Math.max(0.01, totalArea)) * 100)),
      geometry: vegPoly,
    },
  ];

  const changePolygons: ResultChangePolygon[] =
    resolvedTask === 'change_vqa' || mode === 'before_after'
      ? [
          {
            id: 'chg-1',
            label: 'New built-up expansion',
            changeType: 'expansion',
            confidence: simulateLowConfidence ? 0.55 : 0.89,
            areaKm2: changeArea1,
            summary: 'Conversion from bare soil / peri-urban parcels to impervious structures.',
            geometry: changePoly1,
          },
          {
            id: 'chg-2',
            label: 'Water surface fluctuation',
            changeType: 'seasonal_shift',
            confidence: simulateLowConfidence ? 0.48 : 0.81,
            areaKm2: changeArea2,
            summary: 'Shoreline recession along eastern bank between T1 and T2.',
            geometry: changePoly2,
          },
        ]
      : [];

  let answer = '';
  let metrics: AnalysisResult['metrics'] = [];

  if (resolvedTask === 'change_vqa') {
    answer = `Sample preview: Across the ${totalArea.toFixed(1)} km² AOI, built-up footprint increased by approximately ${changeArea1.toFixed(2)} km² (+14.2%) in the western quadrant, while the eastern water channel shows a seasonal shoreline shift of ${changeArea2.toFixed(2)} km². Change polygons are highlighted in saffron on the map.`;
    metrics = [
      {
        label: 'Built-up Change',
        value: `+${changeArea1.toFixed(2)} km²`,
        delta: '+14.2%',
        isWarning: true,
      },
      {
        label: 'Water Shift',
        value: `${changeArea2.toFixed(2)} km²`,
        delta: 'Seasonal',
        isWarning: true,
      },
      {
        label: 'Unchanged Area',
        value: `${Math.max(0, totalArea - changeArea1 - changeArea2).toFixed(1)} km²`,
      },
    ];
  } else if (resolvedTask === 'optical_sar') {
    answer = `Sample preview: Joint Optical (NDWI / NDBI) and SAR (VV/VH backscatter) analysis identifies ${waterArea.toFixed(2)} km² of low-backscatter open water on the eastern flank and ${builtUpArea.toFixed(2)} km² of strong double-bounce built-up structures on the western sector. Radar coherence resolves urban edges even beneath thin cloud haze.`;
    metrics = [
      { label: 'Water (Low VV/VH)', value: `${waterArea.toFixed(2)} km²` },
      { label: 'Built-up (Double-Bounce)', value: `${builtUpArea.toFixed(2)} km²` },
      { label: 'Vegetation Cover', value: `${vegArea.toFixed(2)} km²` },
    ];
  } else if (resolvedTask === 'grounding') {
    answer = `Sample preview: Grounded the primary surface water feature spanning ${waterArea.toFixed(2)} km² (${masks[0].coveragePct}% of AOI) in the eastern portion of the region, alongside two adjacent urban and transport reference features. Toggle bounding boxes and segmentation masks to inspect spatial alignment.`;
    metrics = [
      { label: 'Grounded Water Area', value: `${waterArea.toFixed(2)} km²` },
      { label: 'Detected Boxes', value: `${boundingBoxes.length}` },
      { label: 'Mask Polygons', value: `${masks.length}` },
    ];
  } else {
    answer = `Sample preview: The ${totalArea.toFixed(1)} km² study area contains a dense built-up urban core (${builtUpArea.toFixed(2)} km², ${masks[1].coveragePct}%), an elongated surface water body along the eastern corridor (${waterArea.toFixed(2)} km², ${masks[0].coveragePct}%), and a vegetated perimeter (${vegArea.toFixed(2)} km², ${masks[2].coveragePct}%).`;
    metrics = [
      { label: 'Built-up Cover', value: `${builtUpArea.toFixed(2)} km²`, delta: `${masks[1].coveragePct}%` },
      { label: 'Surface Water', value: `${waterArea.toFixed(2)} km²`, delta: `${masks[0].coveragePct}%` },
      { label: 'Vegetation', value: `${vegArea.toFixed(2)} km²`, delta: `${masks[2].coveragePct}%` },
    ];
  }

  const confidence = simulateLowConfidence ? 0.54 : 0.87;

  const tools =
    resolvedTask === 'change_vqa'
      ? ['STAC-Tile-Loader', 'CoRegistration-Check', 'BiTemporal-CDNet-v2', 'EO-VLM-Summarizer', 'GeoJSON-Vectorizer']
      : resolvedTask === 'optical_sar'
        ? ['S2-Band-Normalizer', 'S1-Speckle-LeeFilter', 'CrossModal-FusionNet', 'EO-VLM-Summarizer']
        : ['STAC-Tile-Loader', 'Spectral-Index-Extractor', 'EO-Grounding-VLM', 'GeoJSON-Vectorizer'];

  return {
    id: `sample-${Date.now()}`,
    timestamp: new Date().toISOString(),
    isSampleData: true,
    mode,
    question: question.trim() || 'Describe the land cover and major objects.',
    answer,
    metrics,
    confidence,
    lowConfidenceWarning: simulateLowConfidence
      ? 'Low confidence (< 65%): Partial cloud haze or coarse spatial resolution in the AOI may reduce boundary precision. Consider selecting a clearer Sentinel-2 acquisition or pairing with Sentinel-1 SAR.'
      : undefined,
    agentSummary: {
      selectedTask: resolvedTask,
      taskLabel: TASK_LABELS[resolvedTask],
      modelsAndTools: tools,
      permittedParameters: {
        mode,
        aoi_area_km2: Number(totalArea.toFixed(2)),
        resolution_m: 10,
        confidence_threshold: 0.45,
        vectorize_masks: true,
      },
      steps: [
        {
          id: 'step-1',
          name: 'Input validation & AOI clipping',
          tool: tools[0],
          status: 'completed',
          durationMs: 420,
          outputSummary: `Clipped ${Math.max(1, inputs.length)} scene(s) to ${totalArea.toFixed(2)} km² AOI`,
        },
        {
          id: 'step-2',
          name:
            resolvedTask === 'optical_sar'
              ? 'Optical-SAR radiometric alignment'
              : resolvedTask === 'change_vqa'
                ? 'Bi-temporal grid co-registration'
                : 'Spectral band normalization (B02/B03/B04/B08)',
          tool: tools[1],
          status: simulateLowConfidence ? 'warning' : 'completed',
          durationMs: 680,
          outputSummary: simulateLowConfidence
            ? 'Completed with elevated haze variance flag'
            : 'Surface reflectance & alignment within tolerance',
        },
        {
          id: 'step-3',
          name: 'Vision-language inference & spatial grounding',
          tool: tools[2],
          status: 'completed',
          durationMs: 1140,
          outputSummary: `Extracted ${boundingBoxes.length} boxes, ${masks.length} masks${changePolygons.length ? `, ${changePolygons.length} change zones` : ''}`,
        },
        {
          id: 'step-4',
          name: 'GeoJSON serialization & confidence calibration',
          tool: tools[tools.length - 1],
          status: 'completed',
          durationMs: 190,
          outputSummary: `Calibrated score ${(confidence * 100).toFixed(0)}% (Sample Data)`,
        },
      ],
      outputsSummary: {
        boundingBoxes: boundingBoxes.length,
        masks: masks.length,
        changePolygons: changePolygons.length,
      },
    },
    boundingBoxes,
    masks,
    changePolygons,
    aoiSnapshot: aoi,
    sceneSummary:
      inputs.length > 0
        ? inputs.map((slot) =>
            slot.source === 'catalogue' && slot.scene
              ? `${slot.label}: ${slot.scene.id} (${slot.scene.datetime.slice(0, 10)})`
              : `${slot.label}: ${slot.upload?.fileName || 'Uploaded file'}`,
          )
        : ['No live scene bound — previewing with sample footprint'],
  };
}

export function formatReportMarkdown(result: AnalysisResult): string {
  const lines = [
    `# SatQuery AI Analysis Report${result.isSampleData ? ' (SAMPLE DATA)' : ''}`,
    '',
    `- **Engine**: SatQuery analysis engine`,
    `- **Generated**: ${result.timestamp}`,
    `- **Mode**: ${result.mode}`,
    `- **Task**: ${result.agentSummary.taskLabel}`,
    `- **Confidence**: ${Math.round(result.confidence * 100)}%${result.confidenceBasis ? ` (${result.confidenceBasis})` : ''}`,
    `- **Question**: ${result.question}`,
    '',
    '## Inputs',
    ...result.sceneSummary.map((s) => `- ${s}`),
    '',
    '## Answer',
    result.shortAnswer || result.answer,
    ...(result.detailedNarrative ? ['', '## Detailed Narrative', result.detailedNarrative] : []),
    ...(result.findings && result.findings.length > 0
      ? ['', '## Grounded Findings', ...result.findings.map((f) => `- ${f}`)]
      : []),
    ...(result.uncertainties && result.uncertainties.length > 0
      ? ['', '## Uncertainties & Sensor Limits', ...result.uncertainties.map((u) => `- ${u}`)]
      : []),
    '',
    '## Quantitative Metrics',
    ...result.metrics.map((m) => `- **${m.label}**: ${m.value}${m.delta ? ` (${m.delta})` : ''}`),
    '',
    '## Agent Execution Summary',
    `- **Tools**: ${result.agentSummary.modelsAndTools.join(', ')}`,
    ...result.agentSummary.steps.map(
      (s, i) => `${i + 1}. ${s.name} [${s.tool}] — ${s.status} (${s.durationMs}ms): ${s.outputSummary}`,
    ),
    '',
    '## Spatial Outputs',
    `- Bounding boxes: ${result.boundingBoxes.length}`,
    `- Segmentation masks: ${result.masks.length}`,
    `- Change polygons: ${result.changePolygons.length}`,
  ];
  return lines.join('\n');
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function downloadBackendReportPdf(
  reportUrl: string,
  resultId: string,
): Promise<void> {
  const targetUrl = resolveBackendUrl(reportUrl);
  const res = await fetch(targetUrl);
  if (!res.ok) {
    throw new Error(`Failed to download PDF report (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `satyadristi-report-${resultId}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function downloadReportPdf(result: AnalysisResult) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 42;
  const contentW = pageW - margin * 2;
  let y = 0;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageH - 54) {
      doc.addPage();
      y = 48;
    }
  };

  // Top scientific header banner
  doc.setFillColor(11, 18, 32);
  doc.rect(0, 0, pageW, 74, 'F');
  doc.setFillColor(59, 167, 160);
  doc.rect(0, 74, pageW, 3, 'F');

  doc.setTextColor(230, 234, 242);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text('SatyaDristi — Earth Observation Analysis Report', margin, 34);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(161, 176, 200);
  doc.text(
    `Generated: ${new Date(result.timestamp).toUTCString()}   |   Task: ${result.agentSummary.taskLabel}   |   Confidence: ${Math.round(result.confidence * 100)}%`,
    margin,
    54,
  );

  if (result.isSampleData) {
    doc.setFillColor(232, 145, 58);
    doc.roundedRect(pageW - margin - 92, 18, 92, 18, 3, 3, 'F');
    doc.setTextColor(11, 18, 32);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text('SAMPLE DATA', pageW - margin - 46, 30, { align: 'center' });
  }

  y = 100;

  const drawSectionTitle = (title: string) => {
    ensureSpace(34);
    doc.setTextColor(30, 130, 123);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text(title.toUpperCase(), margin, y);
    doc.setDrawColor(213, 223, 236);
    doc.setLineWidth(0.75);
    doc.line(margin, y + 4, pageW - margin, y + 4);
    y += 18;
  };

  const drawWrapped = (
    text: string,
    opts?: { fontSize?: number; bold?: boolean; color?: [number, number, number]; indent?: number },
  ) => {
    const fontSize = opts?.fontSize ?? 10;
    const indent = opts?.indent ?? 0;
    const [r, g, b] = opts?.color ?? [15, 23, 42];
    doc.setFont('helvetica', opts?.bold ? 'bold' : 'normal');
    doc.setFontSize(fontSize);
    doc.setTextColor(r, g, b);
    const lines = doc.splitTextToSize(text, contentW - indent) as string[];
    const lineH = fontSize * 1.4;
    ensureSpace(lines.length * lineH + 4);
    doc.text(lines, margin + indent, y);
    y += lines.length * lineH + 4;
  };

  // Question & Answer
  drawSectionTitle('Query & Findings');
  drawWrapped(`Question: ${result.question}`, { fontSize: 10.5, bold: true });
  drawWrapped(result.answer, { fontSize: 10, color: [35, 48, 70] });

  if (result.lowConfidenceWarning) {
    ensureSpace(36);
    doc.setFillColor(253, 243, 232);
    doc.setDrawColor(232, 145, 58);
    const warnLines = doc.splitTextToSize(result.lowConfidenceWarning, contentW - 16) as string[];
    const boxH = warnLines.length * 13 + 14;
    doc.roundedRect(margin, y - 4, contentW, boxH, 3, 3, 'FD');
    doc.setTextColor(176, 94, 18);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text(warnLines, margin + 8, y + 10);
    y += boxH + 10;
  }

  // Quantitative Metrics
  if (result.metrics.length > 0) {
    drawSectionTitle('Quantitative Metrics');
    const colW = (contentW - 12 * (result.metrics.length - 1)) / result.metrics.length;
    ensureSpace(52);
    result.metrics.forEach((m, idx) => {
      const x = margin + idx * (colW + 12);
      doc.setFillColor(246, 248, 252);
      doc.setDrawColor(m.isWarning ? 232 : 213, m.isWarning ? 145 : 223, m.isWarning ? 58 : 236);
      doc.roundedRect(x, y - 6, colW, 44, 3, 3, 'FD');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(96, 115, 143);
      doc.text(m.label, x + 8, y + 8);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.setTextColor(m.isWarning ? 200 : 15, m.isWarning ? 113 : 23, m.isWarning ? 29 : 42);
      doc.text(`${m.value}${m.delta ? ` (${m.delta})` : ''}`, x + 8, y + 26);
    });
    y += 54;
  }

  // Study Area & Inputs
  drawSectionTitle('Area of Interest & Inputs');
  if (result.aoiSnapshot) {
    drawWrapped(
      `AOI Area: ${result.aoiSnapshot.areaKm2.toLocaleString()} km²   |   Centroid: ${result.aoiSnapshot.centroid[0].toFixed(4)}°N, ${result.aoiSnapshot.centroid[1].toFixed(4)}°E   |   Mode: ${result.mode}`,
      { fontSize: 9.5, color: [59, 76, 102] },
    );
  } else {
    drawWrapped(`Mode: ${result.mode}`, { fontSize: 9.5, color: [59, 76, 102] });
  }
  result.sceneSummary.forEach((s) => {
    drawWrapped(`• ${s}`, { fontSize: 9.5, indent: 8, color: [35, 48, 70] });
  });
  y += 4;

  // Agent Execution Summary
  drawSectionTitle('Agent Execution Summary');
  drawWrapped(`Models & Tools: ${result.agentSummary.modelsAndTools.join(', ')}`, {
    fontSize: 9.5,
    color: [59, 76, 102],
  });
  const paramPairs = Object.entries(result.agentSummary.permittedParameters)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join('   |   ');
  drawWrapped(`Parameters: ${paramPairs}`, { fontSize: 9, color: [96, 115, 143] });
  result.agentSummary.steps.forEach((step, idx) => {
    drawWrapped(
      `${idx + 1}. ${step.name} [${step.tool}] — ${step.status.toUpperCase()} (${step.durationMs}ms): ${step.outputSummary}`,
      { fontSize: 9, indent: 8, color: [35, 48, 70] },
    );
  });
  y += 4;

  // Spatial Outputs
  drawSectionTitle('Spatial Outputs');
  drawWrapped(
    `Bounding Boxes: ${result.boundingBoxes.length}   |   Segmentation Masks: ${result.masks.length}   |   Change Polygons: ${result.changePolygons.length}`,
    { fontSize: 9.5, bold: true },
  );
  result.masks.forEach((m) => {
    drawWrapped(
      `• Mask — ${m.label}: ${m.areaKm2} km² (${m.coveragePct}% of AOI, confidence ${Math.round(m.confidence * 100)}%)`,
      { fontSize: 9, indent: 8, color: [35, 48, 70] },
    );
  });
  result.changePolygons.forEach((c) => {
    drawWrapped(
      `• Change — ${c.label}: ${c.areaKm2} km² (${c.summary})`,
      { fontSize: 9, indent: 8, color: [176, 94, 18] },
    );
  });

  // Page footers
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(213, 223, 236);
    doc.line(margin, pageH - 36, pageW - margin, pageH - 36);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(96, 115, 143);
    doc.text('SatyaDristi · SatQuery analysis engine', margin, pageH - 22);
    doc.text(`Page ${p} of ${totalPages}`, pageW - margin, pageH - 22, { align: 'right' });
  }

  doc.save(`satyadristi-report-${result.id}.pdf`);
}
