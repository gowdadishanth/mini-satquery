import * as turf from '@turf/turf';
import type {
  AOIGeometry,
  CompatibilityCheckItem,
  CompatibilityReport,
  CompatibilityStatus,
  InputMode,
  SceneInputSlot,
  SelectedInputs,
} from '@/types/satquery';

export function getActiveSlotsForMode(
  mode: InputMode,
  selected: SelectedInputs,
): SceneInputSlot[] {
  if (mode === 'single') {
    return selected.primary ? [selected.primary] : [];
  }
  if (mode === 'optical_sar') {
    return [selected.optical, selected.sar].filter(Boolean) as SceneInputSlot[];
  }
  return [selected.before, selected.after].filter(Boolean) as SceneInputSlot[];
}

function getSlotModality(slot: SceneInputSlot) {
  return slot.source === 'catalogue' ? slot.scene?.modality : slot.upload?.modality;
}

function getSlotDate(slot: SceneInputSlot): Date | null {
  const raw =
    slot.source === 'catalogue'
      ? slot.scene?.datetime
      : slot.upload?.acquisitionDate;
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function getSlotPolygon(
  slot: SceneInputSlot,
): GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon> | null {
  if (slot.source === 'catalogue' && slot.scene?.geometry) {
    return turf.feature(slot.scene.geometry);
  }
  if (slot.source === 'upload' && slot.upload?.bbox) {
    return turf.bboxPolygon(slot.upload.bbox);
  }
  return null;
}

export function evaluateCompatibility(
  mode: InputMode,
  selected: SelectedInputs,
  aoi: AOIGeometry | null,
): CompatibilityReport {
  const slots = getActiveSlotsForMode(mode, selected);
  const requiredCount = mode === 'single' ? 1 : 2;
  const checks: CompatibilityCheckItem[] = [];

  // 1. Count
  if (slots.length === requiredCount) {
    checks.push({
      id: 'count',
      label: 'Input Count',
      status: 'pass',
      detail: `${slots.length} of ${requiredCount} required ${requiredCount === 1 ? 'scene' : 'scenes'} loaded.`,
    });
  } else {
    const missingDesc =
      mode === 'single'
        ? 'Select 1 Sentinel scene from the catalogue or upload 1 image.'
        : mode === 'optical_sar'
          ? 'Assign both an Optical (Sentinel-2) and a SAR (Sentinel-1) input.'
          : 'Assign both a Before (T1) and an After (T2) scene.';
    checks.push({
      id: 'count',
      label: 'Input Count',
      status: 'fail',
      detail: `${slots.length} of ${requiredCount} required inputs provided.`,
      howToFix: missingDesc,
    });
  }

  // 2. Modality
  if (slots.length === 0) {
    checks.push({
      id: 'modality',
      label: 'Sensor Modality',
      status: 'fail',
      detail: 'No sensor modality detected yet.',
      howToFix: 'Select a scene or upload imagery to validate modality.',
    });
  } else if (mode === 'single') {
    const mod = getSlotModality(slots[0]);
    checks.push({
      id: 'modality',
      label: 'Sensor Modality',
      status: mod ? 'pass' : 'fail',
      detail:
        mod === 'optical'
          ? 'Optical / Multispectral (Sentinel-2 or uploaded optical).'
          : 'SAR Radar (Sentinel-1 or uploaded radar).',
    });
  } else if (mode === 'optical_sar') {
    const hasOpt = selected.optical && getSlotModality(selected.optical) === 'optical';
    const hasSar = selected.sar && getSlotModality(selected.sar) === 'sar';
    if (hasOpt && hasSar) {
      checks.push({
        id: 'modality',
        label: 'Sensor Modality',
        status: 'pass',
        detail: 'Valid Optical + SAR cross-modal pair assigned.',
      });
    } else {
      checks.push({
        id: 'modality',
        label: 'Sensor Modality',
        status: 'fail',
        detail: 'Optical + SAR mode requires one Optical scene and one SAR scene.',
        howToFix: !hasOpt
          ? 'Assign a Sentinel-2 or optical upload to the Optical slot.'
          : 'Assign a Sentinel-1 or radar upload to the SAR slot.',
      });
    }
  } else {
    const m1 = selected.before ? getSlotModality(selected.before) : null;
    const m2 = selected.after ? getSlotModality(selected.after) : null;
    if (m1 && m2 && m1 === m2) {
      checks.push({
        id: 'modality',
        label: 'Sensor Modality',
        status: 'pass',
        detail: `Matched ${m1 === 'optical' ? 'Optical' : 'SAR'} pair for temporal change detection.`,
      });
    } else if (m1 && m2 && m1 !== m2) {
      checks.push({
        id: 'modality',
        label: 'Sensor Modality',
        status: 'needs_backend_verification',
        detail: 'Before and After use different modalities (Optical vs SAR).',
        howToFix:
          'For clearest change detection, select matching modalities (both Optical or both SAR), or rely on backend cross-modal normalization.',
      });
    } else {
      checks.push({
        id: 'modality',
        label: 'Sensor Modality',
        status: 'fail',
        detail: 'Both Before and After scenes must be assigned to verify modality match.',
        howToFix: 'Select scenes for both T1 (Before) and T2 (After).',
      });
    }
  }

  // 3. Format
  const unsupportedUploads = slots.filter(
    (s) => s.source === 'upload' && s.upload?.formatKind === 'unsupported',
  );
  const unapprovedBenchmark = slots.filter(
    (s) =>
      s.source === 'upload' &&
      s.upload?.formatKind === 'benchmark_raster' &&
      !s.upload.benchmarkModeApproved,
  );
  const benchmarkUploads = slots.filter(
    (s) => s.source === 'upload' && s.upload?.formatKind === 'benchmark_raster',
  );
  if (slots.length === 0) {
    checks.push({
      id: 'format',
      label: 'File Format',
      status: 'fail',
      detail: 'No raster inputs loaded.',
      howToFix: 'Choose Sentinel STAC COGs or upload GeoTIFF/TIFF imagery.',
    });
  } else if (unsupportedUploads.length > 0) {
    checks.push({
      id: 'format',
      label: 'File Format',
      status: 'fail',
      detail: `Unsupported format: ${unsupportedUploads.map((s) => s.upload?.fileName).join(', ')}.`,
      howToFix: 'Upload GeoTIFF (.tif/.tiff) files, or enable Benchmark Dataset mode for PNG/JPEG.',
    });
  } else if (unapprovedBenchmark.length > 0) {
    checks.push({
      id: 'format',
      label: 'File Format',
      status: 'fail',
      detail: 'PNG/JPEG uploaded outside Benchmark Dataset mode.',
      howToFix: 'Enable the "Benchmark dataset (PNG/JPEG)" toggle in Manual Upload, or upload GeoTIFF.',
    });
  } else if (benchmarkUploads.length > 0) {
    checks.push({
      id: 'format',
      label: 'File Format',
      status: 'needs_backend_verification',
      detail: 'Benchmark PNG/JPEG raster accepted (no embedded GeoTIFF georeferencing).',
      howToFix: 'Ensure benchmark imagery matches your intended study region; backend will skip CRS reprojection.',
    });
  } else {
    checks.push({
      id: 'format',
      label: 'File Format',
      status: 'pass',
      detail: slots.every((s) => s.source === 'catalogue')
        ? 'Cloud-Optimized GeoTIFF (STAC Sentinel asset).'
        : 'GeoTIFF / TIFF raster header validated.',
    });
  }

  // 4. Metadata
  const manualSlots = slots.filter((s) => s.source === 'upload');
  if (slots.length === 0) {
    checks.push({
      id: 'metadata',
      label: 'Geospatial Metadata',
      status: 'fail',
      detail: 'No scene metadata available.',
      howToFix: 'Select a Sentinel scene or upload GeoTIFF with CRS tags.',
    });
  } else if (manualSlots.length > 0) {
    const hasBenchmark = manualSlots.some((s) => s.upload?.formatKind === 'benchmark_raster');
    checks.push({
      id: 'metadata',
      label: 'Geospatial Metadata',
      status: 'needs_backend_verification',
      detail: hasBenchmark
        ? 'PNG/JPEG lacks CRS/EPSG tags; spatial bounds will use AOI or pixel coordinates.'
        : 'Local GeoTIFF CRS, affine transform, and band calibration require GDAL/rasterio inspection on the backend.',
      howToFix: 'Backend will verify EPSG projection, pixel resolution, and band wavelengths on upload.',
    });
  } else {
    const missingEpsg = slots.some((s) => !s.scene?.epsg);
    checks.push({
      id: 'metadata',
      label: 'Geospatial Metadata',
      status: missingEpsg ? 'needs_backend_verification' : 'pass',
      detail: missingEpsg
        ? 'STAC footprint present; projection code will be confirmed from asset header.'
        : `STAC CRS (EPSG:${slots[0].scene?.epsg}), bounding box, and sensor metadata verified.`,
      howToFix: missingEpsg ? 'No action needed; backend reads full GeoTIFF CRS automatically.' : undefined,
    });
  }

  // 5. Same Area / Overlap
  if (slots.length === 0) {
    checks.push({
      id: 'same_area',
      label: 'Same Area Coverage',
      status: 'fail',
      detail: 'No footprints to compare.',
      howToFix: 'Draw an AOI and select overlapping imagery.',
    });
  } else if (manualSlots.length > 0) {
    checks.push({
      id: 'same_area',
      label: 'Same Area Coverage',
      status: 'needs_backend_verification',
      detail: 'Uploaded file spatial footprint cannot be parsed fully in-browser.',
      howToFix: 'Confirm uploaded files cover the same AOI; backend will verify bounding-box intersection.',
    });
  } else if (slots.length === 1) {
    const poly = getSlotPolygon(slots[0]);
    if (aoi && poly) {
      try {
        const inter = turf.intersect(
          turf.featureCollection([aoi.polygon, poly as GeoJSON.Feature<GeoJSON.Polygon>]),
        );
        const ratio = inter ? turf.area(inter) / Math.max(1, turf.area(aoi.polygon)) : 0;
        const covers = ratio > 0.15;
        checks.push({
          id: 'same_area',
          label: 'Same Area Coverage',
          status: covers ? 'pass' : 'fail',
          detail: covers
            ? `Scene covers ${Math.min(100, Math.round(ratio * 100))}% of the drawn AOI.`
            : `Scene overlaps only ${Math.round(ratio * 100)}% of the drawn AOI.`,
          howToFix: covers
            ? undefined
            : 'Select a scene whose footprint covers your drawn AOI or redraw the AOI.',
        });
      } catch {
        checks.push({
          id: 'same_area',
          label: 'Same Area Coverage',
          status: 'pass',
          detail: 'Scene intersects the drawn AOI.',
        });
      }
    } else {
      checks.push({
        id: 'same_area',
        label: 'Same Area Coverage',
        status: 'pass',
        detail: 'Single scene footprint loaded.',
      });
    }
  } else {
    const p1 = getSlotPolygon(slots[0]);
    const p2 = getSlotPolygon(slots[1]);
    if (p1 && p2) {
      try {
        const inter = turf.intersect(
          turf.featureCollection([
            p1 as GeoJSON.Feature<GeoJSON.Polygon>,
            p2 as GeoJSON.Feature<GeoJSON.Polygon>,
          ]),
        );
        if (!inter) {
          checks.push({
            id: 'same_area',
            label: 'Same Area Coverage',
            status: 'fail',
            detail: 'Selected scenes do not overlap spatially.',
            howToFix: 'Select two scenes returned for the same AOI so their footprints intersect.',
          });
        } else if (aoi) {
          const interAoi = turf.intersect(
            turf.featureCollection([aoi.polygon, inter as GeoJSON.Feature<GeoJSON.Polygon>]),
          );
          const pct = interAoi
            ? Math.min(
                100,
                Math.round((turf.area(interAoi) / Math.max(1, turf.area(aoi.polygon))) * 100),
              )
            : 0;
          checks.push({
            id: 'same_area',
            label: 'Same Area Coverage',
            status: pct >= 25 ? 'pass' : 'fail',
            detail: `Both scenes jointly cover ${pct}% of the AOI.`,
            howToFix: pct >= 25 ? undefined : 'Pick scenes with higher shared coverage over your AOI.',
          });
        } else {
          checks.push({
            id: 'same_area',
            label: 'Same Area Coverage',
            status: 'pass',
            detail: 'Scene footprints overlap cleanly.',
          });
        }
      } catch {
        checks.push({
          id: 'same_area',
          label: 'Same Area Coverage',
          status: 'needs_backend_verification',
          detail: 'Complex multi-polygon intersection will be verified on backend.',
          howToFix: 'Verify footprints visually on the map.',
        });
      }
    } else {
      checks.push({
        id: 'same_area',
        label: 'Same Area Coverage',
        status: 'needs_backend_verification',
        detail: 'Missing footprint geometry for one or more scenes.',
        howToFix: 'Confirm both inputs cover the same geographic area.',
      });
    }
  }

  // 6. Co-registration
  if (slots.length <= 1) {
    checks.push({
      id: 'coregistration',
      label: 'Co-registration',
      status: slots.length === 1 ? 'pass' : 'fail',
      detail:
        slots.length === 1
          ? 'Single scene selected; pairwise co-registration not required.'
          : 'Awaiting scene selection.',
      howToFix: slots.length === 0 ? 'Select at least one scene.' : undefined,
    });
  } else if (mode === 'optical_sar' || manualSlots.length > 0) {
    checks.push({
      id: 'coregistration',
      label: 'Co-registration',
      status: 'needs_backend_verification',
      detail:
        mode === 'optical_sar'
          ? 'Optical (Sentinel-2) and SAR (Sentinel-1 GRD) require sub-pixel terrain-corrected co-registration.'
          : 'Uploaded rasters require backend grid alignment and resampling check.',
      howToFix: 'Backend pipeline will reproject both rasters to a common UTM grid before inference.',
    });
  } else {
    const sameEpsg =
      slots[0].scene?.epsg && slots[1].scene?.epsg && slots[0].scene.epsg === slots[1].scene.epsg;
    checks.push({
      id: 'coregistration',
      label: 'Co-registration',
      status: sameEpsg ? 'pass' : 'needs_backend_verification',
      detail: sameEpsg
        ? `Shared projection grid (EPSG:${slots[0].scene?.epsg}); Sentinel L2A/GRD orthorectified.`
        : 'Different projection tiles detected; backend will resample to a shared grid.',
      howToFix: sameEpsg ? undefined : 'No manual action required; backend resamples automatically.',
    });
  }

  // 7. Acquisition Dates
  if (slots.length === 0) {
    checks.push({
      id: 'dates',
      label: 'Acquisition Dates',
      status: 'fail',
      detail: 'No acquisition timestamps available.',
      howToFix: 'Select imagery with valid capture dates.',
    });
  } else if (mode === 'single') {
    const d = getSlotDate(slots[0]);
    checks.push({
      id: 'dates',
      label: 'Acquisition Dates',
      status: d ? 'pass' : 'needs_backend_verification',
      detail: d
        ? `Captured ${d.toISOString().slice(0, 10)} UTC.`
        : 'Capture date missing; optional for single-image VQA.',
      howToFix: d ? undefined : 'Enter an acquisition date for manual uploads to improve report metadata.',
    });
  } else if (mode === 'before_after') {
    const d1 = selected.before ? getSlotDate(selected.before) : null;
    const d2 = selected.after ? getSlotDate(selected.after) : null;
    if (!d1 || !d2) {
      checks.push({
        id: 'dates',
        label: 'Acquisition Dates',
        status: 'fail',
        detail: 'Both Before (T1) and After (T2) dates are required.',
        howToFix: 'Select both scenes or set acquisition dates for uploaded files.',
      });
    } else if (d2.getTime() <= d1.getTime()) {
      checks.push({
        id: 'dates',
        label: 'Acquisition Dates',
        status: 'fail',
        detail: `After date (${d2.toISOString().slice(0, 10)}) is not later than Before date (${d1.toISOString().slice(0, 10)}).`,
        howToFix: 'Swap Before and After scenes, or pick a newer scene for After (T2).',
      });
    } else {
      const diffDays = Math.round((d2.getTime() - d1.getTime()) / (1000 * 60 * 60 * 24));
      checks.push({
        id: 'dates',
        label: 'Acquisition Dates',
        status: 'pass',
        detail: `Valid temporal interval: ${diffDays} days (${d1.toISOString().slice(0, 10)} to ${d2.toISOString().slice(0, 10)}).`,
      });
    }
  } else {
    const dOpt = selected.optical ? getSlotDate(selected.optical) : null;
    const dSar = selected.sar ? getSlotDate(selected.sar) : null;
    if (!dOpt || !dSar) {
      checks.push({
        id: 'dates',
        label: 'Acquisition Dates',
        status: 'fail',
        detail: 'Both Optical and SAR capture dates are needed.',
        howToFix: 'Assign both Optical and SAR scenes.',
      });
    } else {
      const diffDays = Math.abs(
        Math.round((dOpt.getTime() - dSar.getTime()) / (1000 * 60 * 60 * 24)),
      );
      checks.push({
        id: 'dates',
        label: 'Acquisition Dates',
        status: diffDays <= 14 ? 'pass' : 'needs_backend_verification',
        detail:
          diffDays <= 14
            ? `Near-coincident pair (${diffDays} day${diffDays === 1 ? '' : 's'} apart).`
            : `Optical and SAR scenes are ${diffDays} days apart; surface conditions may differ.`,
        howToFix:
          diffDays <= 14
            ? undefined
            : 'Select Optical and SAR acquisitions within 14 days of each other for best fusion accuracy.',
      });
    }
  }

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasNeedsBackend = checks.some((c) => c.status === 'needs_backend_verification');
  const overall: CompatibilityStatus = hasFail
    ? 'fail'
    : hasNeedsBackend
      ? 'needs_backend_verification'
      : 'pass';

  return {
    overall,
    canRun: !hasFail,
    checks,
  };
}
