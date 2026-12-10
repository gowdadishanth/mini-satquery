import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  GeoJSON,
  ImageOverlay,
  MapContainer,
  Rectangle,
  TileLayer,
  Tooltip,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import L from 'leaflet';
import * as turf from '@turf/turf';
import {
  Crosshair,
  Eye,
  Layers,
  Minus,
  Plus,
  SlidersHorizontal,
  SquareDashedMousePointer,
  X,
} from 'lucide-react';
import type {
  AOIGeometry,
  AnalysisResult,
  InputMode,
  SceneInputSlot,
  SelectedInputs,
} from '@/types/satquery';

export const MAX_AOI_KM2 = 10000;
export const MIN_AOI_KM2 = 0.01;

export interface OverlayVisibility {
  boundingBoxes: boolean;
  masks: boolean;
  changeMap: boolean;
  sceneFootprints: boolean;
  scenePreviews: boolean;
}

export interface MapTargetCommand {
  lat: number;
  lon: number;
  zoom?: number;
  bounds?: [[number, number], [number, number]];
  nonce: number;
}

interface MapCanvasProps {
  aoi: AOIGeometry | null;
  onAoiChange: (aoi: AOIGeometry | null) => void;
  isDrawingAoi: boolean;
  onSetDrawingAoi: (drawing: boolean) => void;
  mode: InputMode;
  selectedInputs: SelectedInputs;
  activeSlots: SceneInputSlot[];
  analysisResult: AnalysisResult | null;
  overlays: OverlayVisibility;
  onToggleOverlay: (key: keyof OverlayVisibility) => void;
  mapCommand: MapTargetCommand | null;
  swipePercent: number;
  onSwipePercentChange: (pct: number) => void;
  swipeEnabled: boolean;
  onToggleSwipe: () => void;
  nextActionLabel: string;
  nextActionCta?: string;
  onNextAction?: () => void;
}

export function buildAoiFromBounds(
  west: number,
  south: number,
  east: number,
  north: number,
  label?: string,
): AOIGeometry {
  const bbox: [number, number, number, number] = [
    Math.min(west, east),
    Math.min(south, north),
    Math.max(west, east),
    Math.max(south, north),
  ];
  const polygon = turf.bboxPolygon(bbox);
  const areaKm2 = Math.round((turf.area(polygon) / 1e6) * 10000) / 10000;
  const center = turf.centroid(polygon);
  const [cLon, cLat] = center.geometry.coordinates;
  return {
    bbox,
    polygon,
    areaKm2,
    centroid: [Math.round(cLat * 10000) / 10000, Math.round(cLon * 10000) / 10000],
    label,
    exceedsLimit: areaKm2 > MAX_AOI_KM2,
    belowMinLimit: areaKm2 < MIN_AOI_KM2,
  };
}

function MapController({
  mapCommand,
  onZoomChange,
  onCursorChange,
  onMapReady,
}: {
  mapCommand: MapTargetCommand | null;
  onZoomChange: (z: number) => void;
  onCursorChange: (pos: [number, number] | null) => void;
  onMapReady: (map: L.Map) => void;
}) {
  const map = useMap();

  useEffect(() => {
    onMapReady(map);
    onZoomChange(map.getZoom());
  }, [map, onMapReady, onZoomChange]);

  useEffect(() => {
    const container = map.getContainer();
    const observer = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [map]);

  useEffect(() => {
    if (!mapCommand) return;
    if (mapCommand.bounds) {
      map.fitBounds(mapCommand.bounds, { padding: [48, 48], maxZoom: 14, animate: true });
    } else {
      map.flyTo([mapCommand.lat, mapCommand.lon], mapCommand.zoom ?? 11, {
        duration: 1.0,
      });
    }
  }, [map, mapCommand]);

  useMapEvents({
    zoomend: () => onZoomChange(map.getZoom()),
    mousemove: (e) => {
      onCursorChange([
        Math.round(e.latlng.lat * 10000) / 10000,
        Math.round(e.latlng.lng * 10000) / 10000,
      ]);
    },
    mouseout: () => onCursorChange(null),
  });

  return null;
}

function AoiDrawInteraction({
  active,
  onComplete,
  onCancel,
}: {
  active: boolean;
  onComplete: (aoi: AOIGeometry) => void;
  onCancel: () => void;
}) {
  const map = useMap();
  const [draftBounds, setDraftBounds] = useState<[[number, number], [number, number]] | null>(null);
  const [draftArea, setDraftArea] = useState<number>(0);
  const startLatLngRef = useRef<L.LatLng | null>(null);
  const currentLatLngRef = useRef<L.LatLng | null>(null);

  useEffect(() => {
    const container = map.getContainer();
    if (!active) {
      map.dragging.enable();
      map.doubleClickZoom.enable();
      container.classList.remove('sq-drawing-cursor');
      container.style.touchAction = '';
      setDraftBounds(null);
      startLatLngRef.current = null;
      currentLatLngRef.current = null;
      return;
    }

    map.dragging.disable();
    map.doubleClickZoom.disable();
    container.classList.add('sq-drawing-cursor');
    container.style.touchAction = 'none';

    const getLatLngFromPointer = (ev: PointerEvent): L.LatLng => {
      const rect = container.getBoundingClientRect();
      const pt = L.point(ev.clientX - rect.left, ev.clientY - rect.top);
      return map.containerPointToLatLng(pt);
    };

    const onPointerDown = (ev: PointerEvent) => {
      if (ev.button !== 0 && ev.pointerType === 'mouse') return;
      const target = ev.target as HTMLElement | null;
      if (target && target.closest('[data-map-hud="true"]')) return;
      ev.preventDefault();
      try {
        container.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      const ll = getLatLngFromPointer(ev);
      startLatLngRef.current = ll;
      currentLatLngRef.current = ll;
      setDraftBounds([
        [ll.lat, ll.lng],
        [ll.lat, ll.lng],
      ]);
      setDraftArea(0);
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (!startLatLngRef.current) return;
      ev.preventDefault();
      const ll = getLatLngFromPointer(ev);
      currentLatLngRef.current = ll;
      const s = startLatLngRef.current;
      const south = Math.min(s.lat, ll.lat);
      const north = Math.max(s.lat, ll.lat);
      const west = Math.min(s.lng, ll.lng);
      const east = Math.max(s.lng, ll.lng);
      setDraftBounds([
        [south, west],
        [north, east],
      ]);
      const poly = turf.bboxPolygon([west, south, east, north]);
      setDraftArea(Math.round((turf.area(poly) / 1e6) * 10000) / 10000);
    };

    const finishDraw = () => {
      if (!startLatLngRef.current || !currentLatLngRef.current) return;
      const s = startLatLngRef.current;
      const e = currentLatLngRef.current;
      startLatLngRef.current = null;
      currentLatLngRef.current = null;
      setDraftBounds(null);

      if (Math.abs(s.lat - e.lat) < 0.0005 || Math.abs(s.lng - e.lng) < 0.0005) {
        return;
      }
      const newAoi = buildAoiFromBounds(s.lng, s.lat, e.lng, e.lat);
      onComplete(newAoi);
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        startLatLngRef.current = null;
        currentLatLngRef.current = null;
        setDraftBounds(null);
        onCancel();
      }
    };

    container.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finishDraw);
    window.addEventListener('pointercancel', finishDraw);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      map.dragging.enable();
      map.doubleClickZoom.enable();
      container.classList.remove('sq-drawing-cursor');
      container.style.touchAction = '';
      container.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishDraw);
      window.removeEventListener('pointercancel', finishDraw);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [active, map, onCancel, onComplete]);

  if (!draftBounds) return null;
  const exceeds = draftArea > MAX_AOI_KM2;

  return (
    <Rectangle
      bounds={draftBounds}
      pathOptions={{
        color: exceeds ? '#E8913A' : '#3BA7A0',
        weight: 2,
        dashArray: '6 4',
        fillColor: exceeds ? '#E8913A' : '#3BA7A0',
        fillOpacity: 0.18,
      }}
    >
      <Tooltip permanent direction="center" className="sq-map-tooltip">
        {draftArea.toLocaleString(undefined, { maximumFractionDigits: 3 })} km²
        {exceeds ? ` (limit ${MAX_AOI_KM2.toLocaleString()} km²)` : ''}
      </Tooltip>
    </Rectangle>
  );
}

function SwipeImageLayer({
  beforeUrl,
  beforeBounds,
  afterUrl,
  afterBounds,
  swipePercent,
  opacity,
}: {
  beforeUrl: string;
  beforeBounds: [[number, number], [number, number]];
  afterUrl: string;
  afterBounds: [[number, number], [number, number]];
  swipePercent: number;
  opacity: number;
}) {
  const map = useMap();
  const afterRef = useRef<L.ImageOverlay | null>(null);

  const updateClip = useCallback(() => {
    const overlay = afterRef.current;
    if (!overlay) return;
    const el = overlay.getElement();
    if (!el) return;
    const mapRect = map.getContainer().getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    if (elRect.width <= 0) return;
    const splitScreenX = mapRect.left + (mapRect.width * swipePercent) / 100;
    const leftPx = Math.max(0, Math.min(elRect.width, splitScreenX - elRect.left));
    const leftPct = (leftPx / elRect.width) * 100;
    el.style.clipPath = `inset(0 0 0 ${leftPct}%)`;
  }, [map, swipePercent]);

  useEffect(() => {
    updateClip();
    map.on('move zoom moveend zoomend resize', updateClip);
    return () => {
      map.off('move zoom moveend zoomend resize', updateClip);
    };
  }, [map, updateClip]);

  return (
    <>
      <ImageOverlay url={beforeUrl} bounds={beforeBounds} opacity={opacity} zIndex={220} />
      <ImageOverlay
        ref={afterRef}
        url={afterUrl}
        bounds={afterBounds}
        opacity={opacity}
        zIndex={225}
        eventHandlers={{ load: updateClip }}
      />
    </>
  );
}

export default function MapCanvas({
  aoi,
  isDrawingAoi,
  onAoiChange,
  onSetDrawingAoi,
  mode,
  selectedInputs,
  activeSlots,
  analysisResult,
  overlays,
  onToggleOverlay,
  mapCommand,
  swipePercent,
  onSwipePercentChange,
  swipeEnabled,
  onToggleSwipe,
  nextActionLabel,
  nextActionCta,
  onNextAction,
}: MapCanvasProps) {
  const [showLabels, setShowLabels] = useState(true);
  const [zoom, setZoom] = useState(5);
  const [cursorPos, setCursorPos] = useState<[number, number] | null>(null);
  const [previewOpacity, setPreviewOpacity] = useState(0.55);
  const [layersMenuOpen, setLayersMenuOpen] = useState(false);
  const mapRef = useRef<L.Map | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const draggingSwipeRef = useRef(false);

  const handleMapReady = useCallback((m: L.Map) => {
    mapRef.current = m;
  }, []);

  const handleAoiComplete = useCallback(
    (newAoi: AOIGeometry) => {
      onAoiChange(newAoi);
      onSetDrawingAoi(false);
    },
    [onAoiChange, onSetDrawingAoi],
  );

  const handleAoiCancel = useCallback(() => {
    onSetDrawingAoi(false);
  }, [onSetDrawingAoi]);

  const swipePair = useMemo(() => {
    if (mode !== 'before_after') return null;
    const b = selectedInputs.before;
    const a = selectedInputs.after;
    if (!b || !a) return null;
    const bUrl = b.source === 'catalogue' ? b.scene?.previewUrl : b.upload?.previewUrl;
    const aUrl = a.source === 'catalogue' ? a.scene?.previewUrl : a.upload?.previewUrl;
    const bBbox = b.source === 'catalogue' ? b.scene?.bbox : b.upload?.bbox || aoi?.bbox;
    const aBbox = a.source === 'catalogue' ? a.scene?.bbox : a.upload?.bbox || aoi?.bbox;
    if (!bUrl || !aUrl || !bBbox || !aBbox) return null;
    return {
      beforeUrl: bUrl,
      beforeBounds: [
        [bBbox[1], bBbox[0]],
        [bBbox[3], bBbox[2]],
      ] as [[number, number], [number, number]],
      beforeLabel:
        b.source === 'catalogue'
          ? `Before · ${b.scene?.datetime.slice(0, 10)}`
          : `Before · ${b.upload?.acquisitionDate || b.upload?.fileName}`,
      afterUrl: aUrl,
      afterBounds: [
        [aBbox[1], aBbox[0]],
        [aBbox[3], aBbox[2]],
      ] as [[number, number], [number, number]],
      afterLabel:
        a.source === 'catalogue'
          ? `After · ${a.scene?.datetime.slice(0, 10)}`
          : `After · ${a.upload?.acquisitionDate || a.upload?.fileName}`,
    };
  }, [mode, selectedInputs, aoi]);

  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      if (!draggingSwipeRef.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      onSwipePercentChange(Math.max(5, Math.min(95, Math.round(pct))));
    };
    const onUp = () => {
      draggingSwipeRef.current = false;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [onSwipePercentChange]);

  const aoiBounds = useMemo(() => {
    if (!aoi) return null;
    return [
      [aoi.bbox[1], aoi.bbox[0]],
      [aoi.bbox[3], aoi.bbox[2]],
    ] as [[number, number], [number, number]];
  }, [aoi]);

  const hasAnyScenePreview = activeSlots.some((s) =>
    s.source === 'catalogue' ? Boolean(s.scene?.previewUrl) : Boolean(s.upload?.previewUrl),
  );

  return (
    <div ref={containerRef} className="relative flex-1 h-full w-full overflow-hidden">
      <MapContainer
        center={[22.5, 79.0]}
        zoom={5}
        minZoom={3}
        maxZoom={18}
        zoomControl={false}
        attributionControl={true}
        className="h-full w-full z-0"
      >
        <TileLayer
          url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
          attribution="Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, USDA, USGS, AeroGRID, IGN"
          maxZoom={18}
        />

        {showLabels && (
          <TileLayer
            url="https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}"
            maxZoom={18}
            opacity={0.9}
          />
        )}

        <MapController
          mapCommand={mapCommand}
          onZoomChange={setZoom}
          onCursorChange={setCursorPos}
          onMapReady={handleMapReady}
        />

        <AoiDrawInteraction
          active={isDrawingAoi}
          onComplete={handleAoiComplete}
          onCancel={handleAoiCancel}
        />

        {overlays.sceneFootprints &&
          activeSlots.map((slot) => {
            if (slot.source !== 'catalogue' || !slot.scene) return null;
            const isSar = slot.scene.modality === 'sar';
            return (
              <GeoJSON
                key={`fp-${slot.slotKey}-${slot.scene.id}`}
                data={slot.scene.geometry}
                style={{
                  color: isSar ? '#E8913A' : '#3BA7A0',
                  weight: 1.5,
                  dashArray: '5 5',
                  fillColor: isSar ? '#E8913A' : '#3BA7A0',
                  fillOpacity: 0.05,
                }}
              >
                <Tooltip sticky className="sq-map-tooltip">
                  {slot.label}: {slot.scene.platform} · {slot.scene.datetime.slice(0, 10)}
                </Tooltip>
              </GeoJSON>
            );
          })}

        {overlays.scenePreviews && swipeEnabled && swipePair ? (
          <SwipeImageLayer
            beforeUrl={swipePair.beforeUrl}
            beforeBounds={swipePair.beforeBounds}
            afterUrl={swipePair.afterUrl}
            afterBounds={swipePair.afterBounds}
            swipePercent={swipePercent}
            opacity={previewOpacity}
          />
        ) : (
          overlays.scenePreviews &&
          activeSlots.map((slot) => {
            const url =
              slot.source === 'catalogue' ? slot.scene?.previewUrl : slot.upload?.previewUrl;
            const bbox =
              slot.source === 'catalogue'
                ? slot.scene?.bbox
                : slot.upload?.bbox || aoi?.bbox;
            if (!url || !bbox) return null;
            return (
              <ImageOverlay
                key={`img-${slot.slotKey}-${slot.scene?.id || slot.upload?.id}`}
                url={url}
                bounds={[
                  [bbox[1], bbox[0]],
                  [bbox[3], bbox[2]],
                ]}
                opacity={previewOpacity}
                zIndex={210}
              />
            );
          })
        )}

        {aoiBounds && aoi && (
          <Rectangle
            bounds={aoiBounds}
            pathOptions={{
              color: aoi.exceedsLimit ? '#E8913A' : '#3BA7A0',
              weight: 2.2,
              fillColor: aoi.exceedsLimit ? '#E8913A' : '#3BA7A0',
              fillOpacity: 0.09,
            }}
          >
            <Tooltip direction="top" className="sq-map-tooltip">
              AOI · {aoi.areaKm2.toLocaleString()} km²
            </Tooltip>
          </Rectangle>
        )}

        {analysisResult &&
          overlays.masks &&
          analysisResult.masks.map((m) => {
            const color =
              m.category === 'water'
                ? '#3BA7A0'
                : m.category === 'built_up'
                  ? '#9FB6D4'
                  : '#5AA469';
            return (
              <GeoJSON
                key={`mask-${analysisResult.id}-${m.id}`}
                data={m.geometry}
                style={{
                  color,
                  weight: 1.5,
                  fillColor: color,
                  fillOpacity: 0.28,
                }}
              >
                <Tooltip sticky className="sq-map-tooltip">
                  {m.label} ({m.areaKm2} km² · {Math.round(m.confidence * 100)}%)
                  {analysisResult.isSampleData ? ' [Sample]' : ''}
                </Tooltip>
              </GeoJSON>
            );
          })}

        {analysisResult &&
          overlays.changeMap &&
          analysisResult.changePolygons.map((chg) => (
            <GeoJSON
              key={`chg-${analysisResult.id}-${chg.id}`}
              data={chg.geometry}
              style={{
                color: '#E8913A',
                weight: 2.2,
                fillColor: '#E8913A',
                fillOpacity: 0.34,
              }}
            >
              <Tooltip sticky className="sq-map-tooltip">
                Change: {chg.label} ({chg.areaKm2} km² · {Math.round(chg.confidence * 100)}%)
                {analysisResult.isSampleData ? ' [Sample]' : ''}
              </Tooltip>
            </GeoJSON>
          ))}

        {analysisResult &&
          overlays.boundingBoxes &&
          analysisResult.boundingBoxes.map((b) => (
            <Rectangle
              key={`bbox-${analysisResult.id}-${b.id}`}
              bounds={[
                [b.bbox[1], b.bbox[0]],
                [b.bbox[3], b.bbox[2]],
              ]}
              pathOptions={{
                color: b.category === 'change' ? '#E8913A' : '#3BA7A0',
                weight: 2,
                dashArray: '4 3',
                fillOpacity: 0.04,
              }}
            >
              <Tooltip permanent direction="top" className="sq-map-tooltip">
                {b.label} · {Math.round(b.confidence * 100)}%
              </Tooltip>
            </Rectangle>
          ))}
      </MapContainer>

      {swipeEnabled && swipePair && overlays.scenePreviews && (
        <div
          className="pointer-events-none absolute inset-0 z-20"
          aria-label="Before and after swipe comparison"
        >
          <div
            className="absolute top-0 bottom-0 w-0.5"
            style={{
              left: `${swipePercent}%`,
              backgroundColor: 'var(--accent-saffron)',
            }}
          >
            <button
              type="button"
              data-map-hud="true"
              aria-label="Drag to compare Before and After imagery"
              aria-valuemin={5}
              aria-valuemax={95}
              aria-valuenow={swipePercent}
              role="slider"
              onPointerDown={(e) => {
                e.stopPropagation();
                draggingSwipeRef.current = true;
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') onSwipePercentChange(Math.max(5, swipePercent - 5));
                if (e.key === 'ArrowRight') onSwipePercentChange(Math.min(95, swipePercent + 5));
              }}
              className="pointer-events-auto absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-10 w-7 rounded flex items-center justify-center border shadow-md cursor-ew-resize"
              style={{
                backgroundColor: 'var(--bg-panel)',
                borderColor: 'var(--accent-saffron)',
                color: 'var(--accent-saffron)',
              }}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>
          </div>
          <div
            className="absolute top-3 left-1/2 -translate-x-1/2 flex items-center gap-2 px-2.5 py-1 rounded border text-[11px] font-mono pointer-events-auto"
            data-map-hud="true"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--accent-saffron)',
              color: 'var(--text-primary)',
            }}
          >
            <span>{swipePair.beforeLabel}</span>
            <span style={{ color: 'var(--accent-saffron)' }}>|</span>
            <span>{swipePair.afterLabel}</span>
            <button
              type="button"
              onClick={onToggleSwipe}
              aria-label="Exit swipe comparison"
              className="ml-1 p-0.5 rounded hover:opacity-80 cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      {isDrawingAoi && (
        <div
          data-map-hud="true"
          className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-3 px-3 py-2 rounded border shadow-lg"
          style={{
            backgroundColor: 'var(--bg-panel)',
            borderColor: 'var(--accent-teal)',
            color: 'var(--text-primary)',
          }}
        >
          <SquareDashedMousePointer
            className="w-4 h-4 shrink-0"
            style={{ color: 'var(--accent-teal)' }}
          />
          <span className="text-xs font-medium">
            Click and drag on the map to draw your Area of Interest. Press{' '}
            <kbd
              className="px-1 py-0.5 rounded font-mono text-[10px] border"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              Esc
            </kbd>{' '}
            to cancel.
          </span>
          <button
            type="button"
            onClick={() => onSetDrawingAoi(false)}
            className="text-xs font-medium px-2 py-1 rounded border cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            Cancel
          </button>
        </div>
      )}

      <div
        data-map-hud="true"
        className="absolute top-3 right-3 z-20 flex flex-col gap-1.5 items-end"
      >
        <div
          className="flex flex-col rounded border overflow-hidden shadow-md"
          style={{
            backgroundColor: 'var(--bg-panel)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <button
            type="button"
            onClick={() => mapRef.current?.zoomIn()}
            aria-label="Zoom in"
            className="h-8 w-8 flex items-center justify-center border-b transition-colors cursor-pointer"
            style={{
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
            title="Zoom in"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => mapRef.current?.zoomOut()}
            aria-label="Zoom out"
            className="h-8 w-8 flex items-center justify-center border-b transition-colors cursor-pointer"
            style={{
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
            title="Zoom out"
          >
            <Minus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => mapRef.current?.flyTo([22.5, 79.0], 5, { duration: 0.9 })}
            aria-label="Reset view to India"
            className="h-8 w-8 flex items-center justify-center transition-colors cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            title="Center map on India"
          >
            <Crosshair className="w-4 h-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => onSetDrawingAoi(!isDrawingAoi)}
          className="h-8 px-2.5 rounded border shadow-md flex items-center gap-1.5 text-xs font-medium cursor-pointer transition-colors"
          style={{
            backgroundColor: isDrawingAoi ? 'var(--accent-teal)' : 'var(--bg-panel)',
            borderColor: isDrawingAoi ? 'var(--accent-teal)' : 'var(--border-subtle)',
            color: isDrawingAoi ? '#0B1220' : 'var(--text-primary)',
          }}
          title="Draw rectangular Area of Interest on map"
        >
          <SquareDashedMousePointer className="w-3.5 h-3.5" />
          <span>{isDrawingAoi ? 'Drawing AOI...' : 'Draw AOI'}</span>
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => setLayersMenuOpen((v) => !v)}
            aria-expanded={layersMenuOpen}
            className="h-8 px-2.5 rounded border shadow-md flex items-center gap-1.5 text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: layersMenuOpen ? 'var(--bg-surface-hover)' : 'var(--bg-panel)',
              borderColor: layersMenuOpen ? 'var(--accent-teal)' : 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <Layers className="w-3.5 h-3.5" style={{ color: 'var(--accent-teal)' }} />
            <span>Layers</span>
          </button>

          {layersMenuOpen && (
            <div
              className="mt-1.5 w-60 rounded border p-3 shadow-lg space-y-2.5"
              style={{
                backgroundColor: 'var(--bg-panel)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div
                className="text-[11px] font-mono uppercase tracking-wider"
                style={{ color: 'var(--text-muted)' }}
              >
                Map Layers
              </div>

              <label className="flex items-center justify-between text-xs cursor-pointer">
                <span>Place & Boundary Labels</span>
                <input
                  type="checkbox"
                  checked={showLabels}
                  onChange={(e) => setShowLabels(e.target.checked)}
                  className="accent-[#3BA7A0]"
                />
              </label>

              <label className="flex items-center justify-between text-xs cursor-pointer">
                <span>Scene Footprints</span>
                <input
                  type="checkbox"
                  checked={overlays.sceneFootprints}
                  onChange={() => onToggleOverlay('sceneFootprints')}
                  className="accent-[#3BA7A0]"
                />
              </label>

              <label className="flex items-center justify-between text-xs cursor-pointer">
                <span>Scene Image Previews</span>
                <input
                  type="checkbox"
                  checked={overlays.scenePreviews}
                  onChange={() => onToggleOverlay('scenePreviews')}
                  className="accent-[#3BA7A0]"
                />
              </label>

              {hasAnyScenePreview && overlays.scenePreviews && (
                <div className="pt-1 space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span style={{ color: 'var(--text-muted)' }}>Preview opacity</span>
                    <span className="font-mono">{Math.round(previewOpacity * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={15}
                    max={100}
                    value={Math.round(previewOpacity * 100)}
                    onChange={(e) => setPreviewOpacity(Number(e.target.value) / 100)}
                    className="w-full accent-[#3BA7A0]"
                  />
                </div>
              )}

              {swipePair && (
                <button
                  type="button"
                  onClick={onToggleSwipe}
                  className="w-full py-1.5 px-2 rounded border text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                  style={{
                    backgroundColor: swipeEnabled
                      ? 'var(--accent-saffron-dim)'
                      : 'var(--bg-surface)',
                    borderColor: swipeEnabled
                      ? 'var(--accent-saffron)'
                      : 'var(--border-subtle)',
                    color: swipeEnabled ? 'var(--accent-saffron)' : 'var(--text-primary)',
                  }}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>{swipeEnabled ? 'Swipe Active' : 'Enable Map Swipe'}</span>
                </button>
              )}

              {analysisResult && (
                <div
                  className="pt-2 border-t space-y-2"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div
                    className="text-[11px] font-mono uppercase tracking-wider flex items-center gap-1.5"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <Eye className="w-3 h-3" />
                    <span>Result Overlays</span>
                  </div>
                  <label className="flex items-center justify-between text-xs cursor-pointer">
                    <span>Bounding Boxes ({analysisResult.boundingBoxes.length})</span>
                    <input
                      type="checkbox"
                      checked={overlays.boundingBoxes}
                      onChange={() => onToggleOverlay('boundingBoxes')}
                      className="accent-[#3BA7A0]"
                    />
                  </label>
                  <label className="flex items-center justify-between text-xs cursor-pointer">
                    <span>Segmentation Masks ({analysisResult.masks.length})</span>
                    <input
                      type="checkbox"
                      checked={overlays.masks}
                      onChange={() => onToggleOverlay('masks')}
                      className="accent-[#3BA7A0]"
                    />
                  </label>
                  {analysisResult.changePolygons.length > 0 && (
                    <label className="flex items-center justify-between text-xs cursor-pointer">
                      <span style={{ color: 'var(--accent-saffron)' }}>
                        Change Map ({analysisResult.changePolygons.length})
                      </span>
                      <input
                        type="checkbox"
                        checked={overlays.changeMap}
                        onChange={() => onToggleOverlay('changeMap')}
                        className="accent-[#E8913A]"
                      />
                    </label>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div
        data-map-hud="true"
        className="absolute bottom-3 left-3 z-20 flex items-center gap-3 px-2.5 py-1.5 rounded border text-[11px] font-mono"
        style={{
          backgroundColor: 'var(--bg-panel)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-secondary)',
        }}
      >
        <span>
          {cursorPos
            ? `${cursorPos[0].toFixed(4)}°N, ${cursorPos[1].toFixed(4)}°E`
            : 'Hover map for coords'}
        </span>
        <span style={{ color: 'var(--border-strong)' }}>|</span>
        <span>Z {zoom}</span>
        {aoi && (
          <>
            <span style={{ color: 'var(--border-strong)' }}>|</span>
            <span
              style={{
                color: aoi.exceedsLimit ? 'var(--accent-saffron)' : 'var(--accent-teal)',
              }}
            >
              AOI {aoi.areaKm2.toLocaleString()} km²
            </span>
          </>
        )}
      </div>

      {!isDrawingAoi && (
        <div
          data-map-hud="true"
          className="hidden sm:flex absolute bottom-9 left-1/2 -translate-x-1/2 z-20 items-center gap-3 px-3 py-1.5 rounded border shadow-md max-w-[90%]"
          style={{
            backgroundColor: 'var(--bg-panel)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: 'var(--accent-teal)' }}
          />
          <span className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
            <strong style={{ color: 'var(--text-primary)' }}>Next:</strong> {nextActionLabel}
          </span>
          {nextActionCta && onNextAction && (
            <button
              type="button"
              onClick={onNextAction}
              className="shrink-0 px-2.5 py-1 rounded text-xs font-medium cursor-pointer transition-colors"
              style={{
                backgroundColor: 'var(--accent-teal)',
                color: '#0B1220',
              }}
            >
              {nextActionCta}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
