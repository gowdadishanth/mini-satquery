"""Input validation, geospatial overlap/CRS checks, and task classification."""

from __future__ import annotations

import re
from datetime import datetime, timezone
from urllib.parse import urlparse

from pyproj import CRS, Geod
from shapely.geometry import box as shapely_box
from shapely.geometry import shape

from app.config import Settings
from app.schemas import AnalysisRequestPayload, ResolvedTaskType, SceneInputSlot

MAX_AOI_KM2 = 10000.0
MIN_AOI_KM2 = 0.01
MAX_QUESTION_LEN = 2000

TASK_LABELS: dict[ResolvedTaskType, str] = {
    "vqa": "Visual Question Answering (VQA)",
    "captioning": "Scene Captioning & Land Cover",
    "grounding": "Text-Guided Object Grounding",
    "change_vqa": "Bi-Temporal Change Analysis",
    "optical_sar": "Optical + SAR Joint Analysis",
}

_GEOD = Geod(ellps="WGS84")


class ValidationError(Exception):
    """Domain validation error mapped to HTTP 400 with a clean message."""


def _parse_iso_datetime(raw: str, label: str) -> datetime:
    """Parse ISO date/timestamp; timezone-free inputs default to UTC and aware timestamps normalize to UTC."""
    cleaned = raw.strip()
    if not cleaned:
        raise ValidationError(f"Missing acquisition date for {label}.")
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(cleaned)
    except ValueError as exc:
        raise ValidationError(f"Invalid acquisition date '{raw}' for {label}.") from exc
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def compute_bbox_area_km2(bbox: list[float]) -> float:
    """Compute geodesic area in km^2 for a [west, south, east, north] WGS84 bbox."""
    w, s, e, n = bbox
    poly = shapely_box(w, s, e, n)
    area_m2, _ = _GEOD.geometry_area_perimeter(poly)
    return round(abs(area_m2) / 1_000_000.0, 4)


ALLOWED_STAC_S3_BUCKETS = frozenset({"sentinel-s1-l1c", "sentinel-s2-l2a"})


def validate_asset_url(url: str, allowed_hosts: frozenset[str], *, allow_s3: bool = False) -> None:
    """Ensure remote STAC/asset URLs use HTTPS and match the configured host allowlist."""
    parsed = urlparse(url)
    scheme = parsed.scheme.lower()
    host = (parsed.hostname or "").lower()
    if allow_s3 and scheme == "s3":
        if host not in ALLOWED_STAC_S3_BUCKETS:
            raise ValidationError(
                f"S3 asset bucket '{host or 'unknown'}' is not in the allowed Sentinel bucket list."
            )
        return
    if scheme != "https":
        raise ValidationError(
            f"Disallowed URL scheme '{parsed.scheme}' for asset '{url}'. Only HTTPS is allowed."
        )
    if not host or host not in allowed_hosts:
        raise ValidationError(
            f"Asset host '{host or 'unknown'}' is not in the allowed STAC host list."
        )


def _validate_upload_magic_bytes(raw: bytes, format_kind: str, filename: str) -> None:
    if format_kind == "geotiff":
        is_tiff = (
            raw.startswith(b"II*\x00")
            or raw.startswith(b"MM\x00*")
            or raw.startswith(b"II+\x00")
            or raw.startswith(b"MM\x00+")
        )
        if not is_tiff:
            raise ValidationError(
                f"Uploaded file '{filename}' does not have a valid TIFF/GeoTIFF header."
            )
    elif format_kind == "benchmark_raster":
        is_png = raw.startswith(b"\x89PNG\r\n\x1a\n")
        is_jpeg = raw.startswith(b"\xff\xd8\xff")
        if not (is_png or is_jpeg):
            raise ValidationError(
                f"Uploaded benchmark file '{filename}' is not a valid PNG or JPEG image."
            )
    else:
        raise ValidationError(f"Unsupported upload format '{format_kind}' for '{filename}'.")


def _validate_crs_code(epsg: int | None, scene_label: str) -> None:
    if epsg is None:
        return
    try:
        CRS.from_epsg(epsg)
    except Exception as exc:
        raise ValidationError(f"Invalid EPSG:{epsg} CRS metadata on {scene_label}.") from exc


def _slot_modality(slot: SceneInputSlot) -> str | None:
    if slot.source == "catalogue" and slot.scene:
        return slot.scene.modality
    if slot.source == "upload" and slot.upload:
        return slot.upload.modality
    return None


def _slot_footprint(slot: SceneInputSlot):
    if slot.source == "catalogue" and slot.scene:
        if slot.scene.geometry:
            return shape(slot.scene.geometry)
        w, s, e, n = slot.scene.bbox
        return shapely_box(w, s, e, n)
    if slot.source == "upload" and slot.upload and slot.upload.bbox and len(slot.upload.bbox) == 4:
        w, s, e, n = slot.upload.bbox
        return shapely_box(w, s, e, n)
    return None


def validate_request(
    payload: AnalysisRequestPayload,
    uploaded_files: dict[str, tuple[str, bytes]],
    settings: Settings,
) -> list[str]:
    """Validate input count, formats, sizes, dates, AOI, CRS, and spatial overlap.

    Returns a list of non-fatal warning strings (e.g., wide temporal gap in optical+SAR).
    """
    warnings: list[str] = []

    question = payload.question.strip()
    if not question:
        raise ValidationError("Analysis question must not be empty.")
    if len(question) > MAX_QUESTION_LEN:
        raise ValidationError(f"Question exceeds maximum length of {MAX_QUESTION_LEN} characters.")

    # 1. Input count and slot structure for mode
    expected_count = 1 if payload.mode == "single" else 2
    slot_keys = {s.slotKey for s in payload.inputs}
    if len(payload.inputs) != expected_count:
        if payload.mode == "before_after":
            missing = [
                label
                for key, label in (("before", "Before (T1)"), ("after", "After (T2)"))
                if key not in slot_keys
            ]
            missing_text = ", ".join(missing) if missing else "Before (T1) and After (T2)"
            raise ValidationError(
                f"Before + After mode requires both scenes. Missing: {missing_text}. "
                "Assign the missing scene in Step 3 before running analysis."
            )
        if payload.mode == "optical_sar":
            missing = [
                label
                for key, label in (("optical", "Optical (S2)"), ("sar", "SAR Radar (S1)"))
                if key not in slot_keys
            ]
            missing_text = ", ".join(missing) if missing else "Optical (S2) and SAR Radar (S1)"
            raise ValidationError(
                f"Optical + SAR mode requires both scenes. Missing: {missing_text}. "
                "Assign the missing scene in Step 3 before running analysis."
            )
        raise ValidationError(
            "Single Image mode requires 1 scene. Select a Sentinel scene or upload a raster in Step 3."
        )

    if payload.mode == "optical_sar":
        modalities = {_slot_modality(s) for s in payload.inputs}
        if modalities != {"optical", "sar"}:
            raise ValidationError(
                "Mode 'optical_sar' requires exactly one Optical input and one SAR input."
            )

    if payload.mode == "before_after":
        slot_keys = {s.slotKey for s in payload.inputs}
        if slot_keys != {"before", "after"}:
            raise ValidationError(
                "Mode 'before_after' requires both 'before' (T1) and 'after' (T2) inputs."
            )
        modalities = {_slot_modality(s) for s in payload.inputs}
        if len(modalities) > 1:
            raise ValidationError(
                "Before and After scenes use different modalities (Optical vs SAR), which cannot be "
                "compared reliably for bi-temporal change. Select two Optical scenes or two SAR scenes "
                "(or switch to Optical + SAR mode)."
            )

    # 2. AOI geometry and geodesic area limits
    aoi_poly = None
    if payload.aoi is not None:
        w, s, e, n = payload.aoi.bbox
        if not (-180.0 <= w < e <= 180.0 and -90.0 <= s < n <= 90.0):
            raise ValidationError("AOI bounding box coordinates are out of valid WGS84 bounds.")
        try:
            aoi_poly = shape(payload.aoi.polygon.get("geometry", payload.aoi.polygon))
        except Exception as exc:
            raise ValidationError("AOI polygon GeoJSON could not be parsed.") from exc
        if not aoi_poly.is_valid or aoi_poly.is_empty:
            raise ValidationError("AOI polygon geometry is invalid or empty.")
        area_km2 = compute_bbox_area_km2(payload.aoi.bbox)
        if area_km2 > MAX_AOI_KM2:
            raise ValidationError(
                f"AOI area ({area_km2:.2f} km²) exceeds the {MAX_AOI_KM2:,.0f} km² analysis limit."
            )
        if area_km2 < MIN_AOI_KM2:
            raise ValidationError(
                f"AOI area ({area_km2:.4f} km²) is below the {MIN_AOI_KM2} km² minimum."
            )

    has_catalogue = any(s.source == "catalogue" for s in payload.inputs)
    if has_catalogue and payload.aoi is None:
        raise ValidationError("An Area of Interest (AOI) is required for catalogue scene clipping.")

    # 3. Validate each slot (format, size, CRS, URL host, dates)
    slot_dates: dict[str, datetime] = {}
    footprints = []

    for slot in payload.inputs:
        if slot.source == "catalogue":
            if not slot.scene:
                raise ValidationError(f"Catalogue slot '{slot.slotKey}' is missing scene metadata.")
            scene = slot.scene
            _validate_crs_code(scene.epsg, scene.id)
            if scene.stacSelfUrl:
                validate_asset_url(scene.stacSelfUrl, settings.allowed_asset_hosts)
            if scene.assets:
                for asset in scene.assets.values():
                    # Element84 Sentinel items reference known public/requester-pays s3:// buckets;
                    # restrict S3 scheme strictly to verified Sentinel buckets.
                    validate_asset_url(
                        asset.href,
                        settings.allowed_asset_hosts,
                        allow_s3=True,
                    )
            slot_dates[slot.slotKey] = _parse_iso_datetime(scene.datetime, scene.id)
            fp = _slot_footprint(slot)
            if fp is not None:
                footprints.append((slot.label, fp))
        else:
            if not slot.upload:
                raise ValidationError(f"Upload slot '{slot.slotKey}' is missing upload metadata.")
            up = slot.upload
            if up.formatKind == "unsupported":
                raise ValidationError(f"Unsupported upload file format for '{up.fileName}'.")
            if up.formatKind == "benchmark_raster" and not up.benchmarkModeApproved:
                raise ValidationError(
                    f"PNG/JPEG file '{up.fileName}' requires Benchmark dataset mode approval."
                )
            if up.fileSizeBytes > settings.max_upload_bytes:
                max_mb = settings.max_upload_bytes // (1024 * 1024)
                raise ValidationError(
                    f"Uploaded file '{up.fileName}' exceeds the {max_mb} MB limit."
                )

            # Check actual uploaded bytes
            file_entry = uploaded_files.get(slot.slotKey)
            if file_entry is None:
                raise ValidationError(
                    f"Uploaded file bytes for '{up.fileName}' ({slot.slotKey}) were not received. "
                    "Please re-select the file and run analysis again."
                )
            _, raw_bytes = file_entry
            if len(raw_bytes) == 0:
                raise ValidationError(f"Uploaded file '{up.fileName}' is empty.")
            if len(raw_bytes) > settings.max_upload_bytes:
                max_mb = settings.max_upload_bytes // (1024 * 1024)
                raise ValidationError(
                    f"Uploaded file '{up.fileName}' exceeds the {max_mb} MB limit."
                )
            _validate_upload_magic_bytes(raw_bytes, up.formatKind, up.fileName)

            if up.acquisitionDate:
                slot_dates[slot.slotKey] = _parse_iso_datetime(up.acquisitionDate, up.fileName)
            fp = _slot_footprint(slot)
            if fp is not None and up.formatKind == "geotiff":
                footprints.append((slot.label, fp))

    # 4. Temporal rules
    if payload.mode == "before_after":
        d_before = slot_dates.get("before")
        d_after = slot_dates.get("after")
        if not d_before or not d_after:
            raise ValidationError("Both Before (T1) and After (T2) acquisition dates are required.")
        if d_after <= d_before:
            raise ValidationError(
                f"After date ({d_after.date()}) must be later than Before date ({d_before.date()})."
            )
    elif payload.mode == "optical_sar":
        d_opt = slot_dates.get("optical")
        d_sar = slot_dates.get("sar")
        if d_opt and d_sar:
            delta_days = abs((d_opt.date() - d_sar.date()).days)
            if delta_days > 14:
                warnings.append(
                    f"Optical and SAR acquisitions are {delta_days} days apart; surface conditions may have changed."
                )

    # 5. Spatial overlap checks where metadata exists
    if aoi_poly is not None and footprints:
        for label, fp in footprints:
            if not fp.intersects(aoi_poly):
                raise ValidationError(
                    f"Input '{label}' footprint does not overlap the drawn AOI."
                )
    if len(footprints) == 2:
        fp1_label, fp1 = footprints[0]
        fp2_label, fp2 = footprints[1]
        inter = fp1.intersection(fp2)
        if inter.is_empty or (aoi_poly is not None and not inter.intersects(aoi_poly)):
            raise ValidationError(
                f"'{fp1_label}' and '{fp2_label}' do not share spatial overlap"
                + (" within the AOI." if aoi_poly is not None else ".")
            )

    return warnings


def classify_task(payload: AnalysisRequestPayload) -> ResolvedTaskType:
    """Classify request into one of: vqa, captioning, grounding, change_vqa, optical_sar."""
    if payload.task != "auto":
        if payload.task == "change_vqa" and payload.mode != "before_after":
            raise ValidationError(
                "Task 'change_vqa' requires 'before_after' mode with Before (T1) and After (T2) inputs."
            )
        if payload.task == "optical_sar" and payload.mode != "optical_sar":
            raise ValidationError(
                "Task 'optical_sar' requires 'optical_sar' mode with both Optical and SAR inputs."
            )
        return payload.task

    if payload.mode == "before_after":
        return "change_vqa"
    if payload.mode == "optical_sar":
        return "optical_sar"

    q = payload.question.lower()
    if re.search(r"\b(highlight|locate|find|where is|segment|mask|bounding|detect|box|mark)\b", q):
        return "grounding"
    if re.search(r"\b(describe|summarize|caption|overview|land cover)\b", q):
        return "captioning"
    return "vqa"
