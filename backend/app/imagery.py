"""Imagery fetching, AOI clipping, SAR handling, and overlay rendering."""

from __future__ import annotations

import io
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from dataclasses import dataclass
from typing import Any

import httpx
import numpy as np
import rasterio
from PIL import Image, ImageDraw, ImageEnhance, ImageFont
from rasterio.enums import Resampling
from rasterio.io import MemoryFile
from rasterio.vrt import WarpedVRT
from rasterio.warp import transform_bounds
from rasterio.windows import from_bounds
from shapely.geometry import box as shapely_box

from app.config import Settings
from app.schemas import AOIGeometry, ResultBoundingBox, SceneInputSlot
from app.validation import ValidationError, validate_asset_url

PLANETARY_COMPUTER_STAC_ITEM_URL = (
    "https://planetarycomputer.microsoft.com/api/stac/v1/collections/sentinel-1-grd/items"
)
PLANETARY_COMPUTER_STAC_SEARCH_URL = (
    "https://planetarycomputer.microsoft.com/api/stac/v1/search"
)
PLANETARY_COMPUTER_SAS_URL = (
    "https://planetarycomputer.microsoft.com/api/sas/v1/token/sentinel-1-grd"
)


class ImageryReadError(Exception):
    """Raised when satellite imagery cannot be fetched, decoded, or clipped to AOI."""


@dataclass
class PreparedImage:
    """Clipped raster ready for multimodal inference and PDF reporting."""

    slot_key: str
    label: str
    modality: str
    png_bytes: bytes
    width: int
    height: int
    bbox: list[float] | None  # [west, south, east, north] in EPSG:4326
    source_detail: str
    evidence_png_bytes: bytes | None = None
    evidence_bbox: list[float] | None = None


def _draw_aoi_outline(
    png_bytes: bytes,
    frame_bbox: list[float],
    aoi_bbox: list[float],
) -> bytes:
    """Draw a crisp teal AOI boundary rectangle on a context-framed evidence image."""
    img = Image.open(io.BytesIO(png_bytes)).convert("RGB")
    draw = ImageDraw.Draw(img)
    fw, fs, fe, fn = frame_bbox
    aw, as_, ae, an = aoi_bbox
    dx = max(1e-9, fe - fw)
    dy = max(1e-9, fn - fs)
    x0 = max(1, min(img.width - 2, int(round(((aw - fw) / dx) * img.width))))
    x1 = max(1, min(img.width - 2, int(round(((ae - fw) / dx) * img.width))))
    y0 = max(1, min(img.height - 2, int(round(((fn - an) / dy) * img.height))))
    y1 = max(1, min(img.height - 2, int(round(((fn - as_) / dy) * img.height))))
    if x1 > x0 and y1 > y0:
        draw.rectangle([x0, y0, x1, y1], outline=(59, 167, 160), width=max(2, img.width // 220))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _compute_out_shape(
    width: float,
    height: float,
    max_side: int,
    min_side: int = 640,
) -> tuple[int, int]:
    if width <= 0 or height <= 0:
        raise ImageryReadError("Clipped raster window has zero width or height.")
    longest = max(width, height)
    if longest > max_side:
        scale = max_side / longest
    elif longest < min_side:
        scale = min(max_side / longest, min_side / longest)
    else:
        scale = 1.0
    out_w = max(64, min(max_side, int(round(width * scale))))
    out_h = max(64, min(max_side, int(round(height * scale))))
    return out_h, out_w


def _stretch_to_uint8(arr: np.ndarray) -> np.ndarray:
    """Stretch numeric band array cleanly to uint8 using 2-98th percentiles."""
    valid = arr[np.isfinite(arr) & (arr > 0)]
    if valid.size == 0:
        raise ImageryReadError("Clipped AOI raster contains no valid non-zero pixels.")
    lo, hi = np.percentile(valid, [2.0, 98.0])
    if hi <= lo:
        hi = float(valid.max())
        lo = float(valid.min())
    if hi <= lo:
        return np.zeros(arr.shape, dtype=np.uint8)
    scaled = np.clip((arr.astype(np.float32) - lo) / (hi - lo), 0.0, 1.0)
    return (scaled * 255.0).astype(np.uint8)


def _stretch_16bit_rgb(bands: list[np.ndarray]) -> np.ndarray:
    """Convert 16-bit RGB reflectance bands into natural perceptual uint8 RGB."""
    rgb = np.stack([b.astype(np.float32) for b in bands], axis=-1)
    valid = rgb[np.isfinite(rgb) & (rgb > 0)]
    if valid.size == 0:
        raise ImageryReadError("Clipped 16-bit RGB bands contain no valid non-zero pixels.")
    lo, hi = np.percentile(valid, [0.5, 99.5])
    if hi <= lo:
        return np.zeros(rgb.shape, dtype=np.uint8)
    norm = np.clip((rgb - lo) / (hi - lo), 0.0, 1.0)
    # Perceptual gamma lift preserves snow/bright terrain detail and natural shadows
    gamma = np.power(norm, 1.0 / 1.8) * 255.0
    return np.moveaxis(gamma.astype(np.uint8), -1, 0)


def _enhance_visual_clarity(
    img: Image.Image,
    target_w: int | None = None,
    target_h: int | None = None,
    *,
    is_true_color_tci: bool = False,
) -> Image.Image:
    """Keep true-color imagery natural; only gently lift shadows on very dim scenes and resize cleanly."""
    if is_true_color_tci:
        arr = np.asarray(img, dtype=np.float32)
        if arr.size > 0:
            p98 = float(np.percentile(arr, 98.0))
            p50 = float(np.percentile(arr, 50.0))
            # Only lift very dark scenes without clipping highlights
            if p98 < 165.0 and p50 < 65.0:
                norm = np.clip(arr / max(1.0, p98), 0.0, 1.0)
                img = Image.fromarray((np.power(norm, 1.0 / 1.25) * 255.0).astype(np.uint8), mode="RGB")
        img = ImageEnhance.Sharpness(img).enhance(1.2)
    else:
        img = ImageEnhance.Sharpness(img).enhance(1.2)

    if target_w and target_h and (img.width != target_w or img.height != target_h):
        img = img.resize((target_w, target_h), Image.Resampling.BICUBIC)
    return img


def _array_to_png_bytes(
    rgb_or_gray: np.ndarray,
    *,
    enhance: bool = True,
    target_w: int | None = None,
    target_h: int | None = None,
    is_true_color_tci: bool = False,
) -> tuple[bytes, int, int]:
    if rgb_or_gray.ndim == 2:
        img = Image.fromarray(rgb_or_gray, mode="L").convert("RGB")
    elif rgb_or_gray.ndim == 3 and rgb_or_gray.shape[0] >= 3:
        hwc = np.moveaxis(rgb_or_gray[:3], 0, -1)
        img = Image.fromarray(hwc, mode="RGB")
    elif rgb_or_gray.ndim == 3 and rgb_or_gray.shape[0] == 1:
        img = Image.fromarray(rgb_or_gray[0], mode="L").convert("RGB")
    else:
        raise ImageryReadError(f"Unsupported raster band shape: {rgb_or_gray.shape}.")
    if enhance:
        img = _enhance_visual_clarity(
            img,
            target_w=target_w,
            target_h=target_h,
            is_true_color_tci=is_true_color_tci,
        )
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue(), img.width, img.height


def _resolve_s2_urls(slot: SceneInputSlot, settings: Settings) -> tuple[str | None, list[str] | None]:
    scene = slot.scene
    assert scene is not None
    assets = scene.assets or {}

    visual_url: str | None = None
    rgb_urls: list[str] | None = None

    if "visual" in assets and assets["visual"].href.startswith("https://"):
        validate_asset_url(assets["visual"].href, settings.allowed_asset_hosts)
        visual_url = assets["visual"].href

    if all(k in assets and assets[k].href.startswith("https://") for k in ("red", "green", "blue")):
        for k in ("red", "green", "blue"):
            validate_asset_url(assets[k].href, settings.allowed_asset_hosts)
        rgb_urls = [assets["red"].href, assets["green"].href, assets["blue"].href]

    if visual_url or rgb_urls:
        return visual_url, rgb_urls

    # Fallback to fetching STAC item JSON if stacSelfUrl was provided without assets
    if scene.stacSelfUrl:
        validate_asset_url(scene.stacSelfUrl, settings.allowed_asset_hosts)
        try:
            with httpx.Client(timeout=15.0) as client:
                resp = client.get(scene.stacSelfUrl)
                resp.raise_for_status()
                item_assets = resp.json().get("assets", {})
        except Exception as exc:
            raise ImageryReadError(
                f"Failed to retrieve STAC metadata for Sentinel-2 scene {scene.id}: {exc}"
            ) from exc
        vis_href = item_assets.get("visual", {}).get("href")
        if isinstance(vis_href, str) and vis_href.startswith("https://"):
            validate_asset_url(vis_href, settings.allowed_asset_hosts)
            visual_url = vis_href
        if all(
            isinstance(item_assets.get(k, {}).get("href"), str)
            and item_assets[k]["href"].startswith("https://")
            for k in ("red", "green", "blue")
        ):
            rgb_urls = [item_assets[k]["href"] for k in ("red", "green", "blue")]
            for u in rgb_urls:
                validate_asset_url(u, settings.allowed_asset_hosts)
        if visual_url or rgb_urls:
            return visual_url, rgb_urls

    raise ImageryReadError(
        f"Sentinel-2 scene '{scene.id}' has no accessible HTTPS COG asset (visual/RGB)."
    )


def _read_s2_16bit_rgb(
    rgb_urls: list[str],
    aoi: AOIGeometry,
    settings: Settings,
    env_opts: dict[str, str],
) -> tuple[np.ndarray, list[float], int, int]:
    """Read 16-bit B04/B03/B02 COGs in parallel to avoid TCI.tif highlight clipping on snow/bright terrain."""

    def _read_band(band_url: str) -> tuple[np.ndarray, list[float], int, int]:
        with rasterio.Env(**env_opts):
            with rasterio.open(band_url) as src:
                if src.crs is None:
                    raise ImageryReadError("Sentinel-2 band asset lacks CRS metadata.")
                dst_bounds = transform_bounds("EPSG:4326", src.crs, *aoi.bbox)
                inter_left = max(dst_bounds[0], src.bounds.left)
                inter_bottom = max(dst_bounds[1], src.bounds.bottom)
                inter_right = min(dst_bounds[2], src.bounds.right)
                inter_top = min(dst_bounds[3], src.bounds.top)
                if inter_right <= inter_left or inter_top <= inter_bottom:
                    raise ImageryReadError("Sentinel-2 band does not overlap the AOI raster extent.")
                win = from_bounds(inter_left, inter_bottom, inter_right, inter_top, transform=src.transform)
                out_h, out_w = _compute_out_shape(win.width, win.height, settings.max_clip_side_px)
                if max(win.width, win.height) <= settings.max_clip_side_px:
                    band = src.read(1, window=win.round_offsets().round_lengths())
                else:
                    band = src.read(1, window=win, out_shape=(out_h, out_w), resampling=Resampling.bilinear)
                wgs84 = list(
                    transform_bounds(src.crs, "EPSG:4326", inter_left, inter_bottom, inter_right, inter_top)
                )
                return band, wgs84, out_h, out_w

    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(_read_band, rgb_urls))

    bands = [r[0] for r in results]
    clipped_wgs84 = results[0][1]
    out_h, out_w = results[0][2], results[0][3]
    return _stretch_16bit_rgb(bands), clipped_wgs84, out_h, out_w


def _clip_sentinel2_optical(
    slot: SceneInputSlot,
    aoi: AOIGeometry,
    settings: Settings,
) -> PreparedImage:
    scene = slot.scene
    assert scene is not None
    visual_url, rgb_urls = _resolve_s2_urls(slot, settings)

    env_opts = {
        "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
        "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif,.tiff",
        "GDAL_HTTP_TIMEOUT": "30",
        "GDAL_HTTP_MAX_RETRY": "3",
        "GDAL_HTTP_RETRY_DELAY": "1",
        "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES": "YES",
        "CPL_VSIL_CURL_CHUNK_SIZE": "1048576",
    }

    out_h = out_w = None
    used_16bit = False
    evidence_png: bytes | None = None
    evidence_wgs84: list[float] | None = None
    min_evidence_px = 160
    try:
        with rasterio.Env(**env_opts):
            if visual_url is not None:
                try:
                    with rasterio.open(visual_url) as src:
                        if src.crs is None:
                            raise ImageryReadError(f"Sentinel-2 asset for {scene.id} lacks CRS metadata.")
                        dst_bounds = transform_bounds("EPSG:4326", src.crs, *aoi.bbox)
                        inter_left = max(dst_bounds[0], src.bounds.left)
                        inter_bottom = max(dst_bounds[1], src.bounds.bottom)
                        inter_right = min(dst_bounds[2], src.bounds.right)
                        inter_top = min(dst_bounds[3], src.bounds.top)
                        if inter_right <= inter_left or inter_top <= inter_bottom:
                            raise ImageryReadError(
                                f"Sentinel-2 scene {scene.id} does not overlap the AOI raster extent."
                            )
                        win = from_bounds(inter_left, inter_bottom, inter_right, inter_top, transform=src.transform)
                        out_h, out_w = _compute_out_shape(win.width, win.height, settings.max_clip_side_px)
                        band_indexes = [1, 2, 3] if src.count >= 3 else [1]
                        if max(win.width, win.height) <= settings.max_clip_side_px:
                            win_int = win.round_offsets().round_lengths()
                            data = src.read(band_indexes, window=win_int)
                        else:
                            data = src.read(
                                band_indexes,
                                window=win,
                                out_shape=(len(band_indexes), out_h, out_w),
                                resampling=Resampling.bilinear,
                            )
                        if data.dtype != np.uint8:
                            data = np.stack([_stretch_to_uint8(data[i]) for i in range(data.shape[0])], axis=0)
                        elif int(data.max()) == 0:
                            raise ImageryReadError(
                                f"Clipped AOI in Sentinel-2 scene {scene.id} contains only empty/nodata pixels."
                            )
                        clipped_wgs84 = list(
                            transform_bounds(src.crs, "EPSG:4326", inter_left, inter_bottom, inter_right, inter_top)
                        )

                        # For tiny AOIs (< 160 native pixels), also build a wider context-framed view
                        # with the exact AOI outlined in teal so PDF evidence is crisp and interpretable.
                        if min(win.width, win.height) < min_evidence_px:
                            px_x = abs(src.res[0])
                            px_y = abs(src.res[1])
                            ctx_cx = (inter_left + inter_right) / 2.0
                            ctx_cy = (inter_bottom + inter_top) / 2.0
                            ctx_hw = max((inter_right - inter_left) / 2.0, (min_evidence_px / 2.0) * px_x)
                            ctx_hh = max((inter_top - inter_bottom) / 2.0, (min_evidence_px / 2.0) * px_y)
                            c_left = max(src.bounds.left, ctx_cx - ctx_hw)
                            c_bottom = max(src.bounds.bottom, ctx_cy - ctx_hh)
                            c_right = min(src.bounds.right, ctx_cx + ctx_hw)
                            c_top = min(src.bounds.top, ctx_cy + ctx_hh)
                            c_win = from_bounds(c_left, c_bottom, c_right, c_top, transform=src.transform).round_offsets().round_lengths()
                            c_data = src.read(band_indexes, window=c_win)
                            if c_data.dtype != np.uint8:
                                c_data = np.stack([_stretch_to_uint8(c_data[i]) for i in range(c_data.shape[0])], axis=0)
                            evidence_wgs84 = list(
                                transform_bounds(src.crs, "EPSG:4326", c_left, c_bottom, c_right, c_top)
                            )
                            c_sat = float(np.mean(np.all(c_data[:3] >= 250, axis=0))) if c_data.shape[0] >= 3 else 0.0
                            if c_sat > 0.12 and rgb_urls is not None:
                                ctx_aoi = AOIGeometry(
                                    bbox=evidence_wgs84,
                                    polygon=aoi.polygon,
                                    areaKm2=aoi.areaKm2,
                                    centroid=aoi.centroid,
                                )
                                c_data, evidence_wgs84, c_oh, c_ow = _read_s2_16bit_rgb(
                                    rgb_urls, ctx_aoi, settings, env_opts
                                )
                                raw_ev_png, _, _ = _array_to_png_bytes(
                                    c_data, target_w=c_ow, target_h=c_oh, is_true_color_tci=False
                                )
                            else:
                                c_oh, c_ow = _compute_out_shape(c_win.width, c_win.height, settings.max_clip_side_px)
                                raw_ev_png, _, _ = _array_to_png_bytes(
                                    c_data, target_w=c_ow, target_h=c_oh, is_true_color_tci=True
                                )
                            evidence_png = _draw_aoi_outline(raw_ev_png, evidence_wgs84, clipped_wgs84)

                    # If TCI.tif is highlight-saturated (e.g., snow/glaciers/bright sand >= 255),
                    # switch to 16-bit B04/B03/B02 bands to recover full unclipped natural terrain detail.
                    saturated_fraction = float(np.mean(np.all(data[:3] >= 250, axis=0))) if data.shape[0] >= 3 else 0.0
                    if saturated_fraction > 0.12 and rgb_urls is not None:
                        data, clipped_wgs84, out_h, out_w = _read_s2_16bit_rgb(
                            rgb_urls, aoi, settings, env_opts
                        )
                        used_16bit = True
                except ImageryReadError:
                    raise
                except Exception:
                    if rgb_urls is None:
                        raise
                    # TCI.tif tile read failed (e.g., transient HTTP tile truncation); fall back to B04/B03/B02
                    data, clipped_wgs84, out_h, out_w = _read_s2_16bit_rgb(
                        rgb_urls, aoi, settings, env_opts
                    )
                    used_16bit = True
                    if evidence_png is None:
                        w_span = max(1e-6, clipped_wgs84[2] - clipped_wgs84[0])
                        h_span = max(1e-6, clipped_wgs84[3] - clipped_wgs84[1])
                        # Estimate native 10m pixel count (~111km/deg) and build context frame if small
                        approx_px = min(w_span, h_span) * 11100.0
                        if approx_px < min_evidence_px:
                            ctx_hw_deg = max(w_span / 2.0, 0.008)
                            ctx_hh_deg = max(h_span / 2.0, 0.008)
                            cx = (clipped_wgs84[0] + clipped_wgs84[2]) / 2.0
                            cy = (clipped_wgs84[1] + clipped_wgs84[3]) / 2.0
                            ctx_bbox = [cx - ctx_hw_deg, cy - ctx_hh_deg, cx + ctx_hw_deg, cy + ctx_hh_deg]
                            ctx_aoi = AOIGeometry(
                                bbox=ctx_bbox,
                                polygon=aoi.polygon,
                                areaKm2=aoi.areaKm2,
                                centroid=aoi.centroid,
                            )
                            c_data, evidence_wgs84, c_oh, c_ow = _read_s2_16bit_rgb(
                                rgb_urls, ctx_aoi, settings, env_opts
                            )
                            raw_ev_png, _, _ = _array_to_png_bytes(
                                c_data, target_w=c_ow, target_h=c_oh, is_true_color_tci=False
                            )
                            evidence_png = _draw_aoi_outline(raw_ev_png, evidence_wgs84, clipped_wgs84)
            else:
                assert rgb_urls is not None
                data, clipped_wgs84, out_h, out_w = _read_s2_16bit_rgb(
                    rgb_urls, aoi, settings, env_opts
                )
                used_16bit = True

        png_bytes, width, height = _array_to_png_bytes(
            data,
            target_w=out_w,
            target_h=out_h,
            is_true_color_tci=(not used_16bit),
        )
    except ImageryReadError:
        raise
    except Exception as exc:
        raise ImageryReadError(
            f"Unable to read and clip Sentinel-2 scene '{scene.id}' to AOI due to a remote raster read error ({exc}). Please retry."
        ) from exc

    return PreparedImage(
        slot_key=slot.slotKey,
        label=slot.label,
        modality="optical",
        png_bytes=png_bytes,
        width=width,
        height=height,
        bbox=clipped_wgs84,
        source_detail=f"Sentinel-2 L2A COG ({scene.id}) clipped to AOI",
        evidence_png_bytes=evidence_png,
        evidence_bbox=evidence_wgs84,
    )


def _find_pc_sentinel1_item(
    client: httpx.Client,
    scene_id: str,
    scene_datetime: str,
    aoi: AOIGeometry,
    settings: Settings,
) -> dict[str, Any]:
    """Resolve Sentinel-1 GRD item on Planetary Computer by exact ID, or by timestamp+AOI match."""
    item_url = f"{PLANETARY_COMPUTER_STAC_ITEM_URL}/{scene_id}"
    validate_asset_url(item_url, settings.allowed_asset_hosts)
    item_resp = client.get(item_url)
    if item_resp.status_code == 200:
        return item_resp.json()

    if item_resp.status_code != 404:
        item_resp.raise_for_status()

    # If Element84 item ID is not matched verbatim on Planetary Computer, look up the same
    # acquisition window over the AOI (within +/-10 minutes) without ever falling back to thumbnails.
    validate_asset_url(PLANETARY_COMPUTER_STAC_SEARCH_URL, settings.allowed_asset_hosts)
    dt_clean = scene_datetime.strip()
    if dt_clean.endswith("Z"):
        dt_clean = dt_clean[:-1] + "+00:00"
    dt = datetime.fromisoformat(dt_clean)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    else:
        dt = dt.astimezone(timezone.utc)
    start_iso = (dt - timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M:%SZ")
    end_iso = (dt + timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M:%SZ")

    search_resp = client.post(
        PLANETARY_COMPUTER_STAC_SEARCH_URL,
        json={
            "collections": ["sentinel-1-grd"],
            "intersects": aoi.polygon.get("geometry", aoi.polygon),
            "datetime": f"{start_iso}/{end_iso}",
            "limit": 3,
        },
    )
    search_resp.raise_for_status()
    features = search_resp.json().get("features") or []
    if features:
        return features[0]

    raise ImageryReadError(
        f"Sentinel-1 raw S3 asset for '{scene_id}' requires AWS credentials and no "
        "accessible Planetary Computer GRD GeoTIFF item was found (HTTP 404). "
        "No thumbnail fallback was used."
    )


def _clip_sentinel1_sar(
    slot: SceneInputSlot,
    aoi: AOIGeometry,
    settings: Settings,
) -> PreparedImage:
    """Handle Sentinel-1 GRD separately using Planetary Computer SAS-signed GeoTIFF + GCP WarpedVRT.

    Never substitutes thumbnails silently; fails clearly if SAR GeoTIFF data cannot be accessed.
    """
    scene = slot.scene
    assert scene is not None

    validate_asset_url(PLANETARY_COMPUTER_SAS_URL, settings.allowed_asset_hosts)

    try:
        with httpx.Client(timeout=15.0) as client:
            item_data = _find_pc_sentinel1_item(
                client,
                scene.id,
                scene.datetime,
                aoi,
                settings,
            )

            assets = item_data.get("assets", {})
            pol_key = "vv" if "vv" in assets else ("vh" if "vh" in assets else None)
            if not pol_key or not isinstance(assets[pol_key].get("href"), str):
                raise ImageryReadError(
                    f"Sentinel-1 item '{scene.id}' lacks VV/VH GeoTIFF measurement assets."
                )
            sar_href: str = assets[pol_key]["href"]
            validate_asset_url(sar_href, settings.allowed_asset_hosts)

            tok_resp = client.get(PLANETARY_COMPUTER_SAS_URL)
            tok_resp.raise_for_status()
            token = tok_resp.json().get("token")
            if not token:
                raise ImageryReadError("Failed to obtain Planetary Computer SAS token for Sentinel-1 GRD.")
    except ImageryReadError:
        raise
    except Exception as exc:
        raise ImageryReadError(
            f"Sentinel-1 SAR GeoTIFF access failed for '{scene.id}' (no thumbnail fallback used): {exc}"
        ) from exc

    signed_url = f"{sar_href}?{token}"
    env_opts = {
        "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
        "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif,.tiff",
        "GDAL_HTTP_TIMEOUT": "30",
        "GDAL_HTTP_MAX_RETRY": "3",
        "GDAL_HTTP_RETRY_DELAY": "1",
        "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES": "YES",
        "CPL_VSIL_CURL_CHUNK_SIZE": "1048576",
    }

    evidence_png: bytes | None = None
    evidence_wgs84: list[float] | None = None
    min_evidence_px = 160
    try:
        with rasterio.Env(**env_opts):
            with rasterio.open(signed_url) as src:
                gcps, gcp_crs = src.gcps
                if src.crs is None and (not gcps or gcp_crs is None):
                    raise ImageryReadError(
                        f"Sentinel-1 GRD '{scene.id}' lacks both CRS transform and GCP geolocation."
                    )
                with WarpedVRT(src, crs="EPSG:4326", resampling=Resampling.cubic) as vrt:
                    inter_left = max(aoi.bbox[0], vrt.bounds.left)
                    inter_bottom = max(aoi.bbox[1], vrt.bounds.bottom)
                    inter_right = min(aoi.bbox[2], vrt.bounds.right)
                    inter_top = min(aoi.bbox[3], vrt.bounds.top)
                    if inter_right <= inter_left or inter_top <= inter_bottom:
                        raise ImageryReadError(
                            f"Sentinel-1 scene '{scene.id}' does not overlap the AOI."
                        )
                    win = from_bounds(
                        inter_left,
                        inter_bottom,
                        inter_right,
                        inter_top,
                        transform=vrt.transform,
                    )
                    out_h, out_w = _compute_out_shape(win.width, win.height, settings.max_clip_side_px)
                    arr = vrt.read(1, window=win, out_shape=(out_h, out_w), resampling=Resampling.cubic)
                    # Convert SAR amplitude DN to log-backscatter before 2-98% stretch
                    valid_mask = np.isfinite(arr) & (arr > 0)
                    if not np.any(valid_mask):
                        raise ImageryReadError(
                            f"Clipped AOI in Sentinel-1 scene '{scene.id}' contains no valid SAR signal."
                        )
                    log_arr = np.zeros_like(arr, dtype=np.float32)
                    log_arr[valid_mask] = np.log1p(arr[valid_mask].astype(np.float32))
                    stretched = _stretch_to_uint8(log_arr)
                    clipped_wgs84 = [inter_left, inter_bottom, inter_right, inter_top]

                    if min(win.width, win.height) < min_evidence_px:
                        px_x = abs(vrt.res[0])
                        px_y = abs(vrt.res[1])
                        ctx_cx = (inter_left + inter_right) / 2.0
                        ctx_cy = (inter_bottom + inter_top) / 2.0
                        ctx_hw = max((inter_right - inter_left) / 2.0, (min_evidence_px / 2.0) * px_x)
                        ctx_hh = max((inter_top - inter_bottom) / 2.0, (min_evidence_px / 2.0) * px_y)
                        c_left = max(vrt.bounds.left, ctx_cx - ctx_hw)
                        c_bottom = max(vrt.bounds.bottom, ctx_cy - ctx_hh)
                        c_right = min(vrt.bounds.right, ctx_cx + ctx_hw)
                        c_top = min(vrt.bounds.top, ctx_cy + ctx_hh)
                        c_win = from_bounds(c_left, c_bottom, c_right, c_top, transform=vrt.transform)
                        c_oh, c_ow = _compute_out_shape(c_win.width, c_win.height, settings.max_clip_side_px)
                        c_arr = vrt.read(1, window=c_win, out_shape=(c_ow, c_oh)[::-1], resampling=Resampling.cubic)
                        c_valid = np.isfinite(c_arr) & (c_arr > 0)
                        if np.any(c_valid):
                            c_log = np.zeros_like(c_arr, dtype=np.float32)
                            c_log[c_valid] = np.log1p(c_arr[c_valid].astype(np.float32))
                            c_str = _stretch_to_uint8(c_log)
                            evidence_wgs84 = [c_left, c_bottom, c_right, c_top]
                            raw_ev_png, _, _ = _array_to_png_bytes(c_str)
                            evidence_png = _draw_aoi_outline(raw_ev_png, evidence_wgs84, clipped_wgs84)

        png_bytes, width, height = _array_to_png_bytes(stretched)
    except ImageryReadError:
        raise
    except Exception as exc:
        raise ImageryReadError(
            f"Unable to warp and clip Sentinel-1 SAR scene '{scene.id}' to AOI: {exc}"
        ) from exc

    return PreparedImage(
        slot_key=slot.slotKey,
        label=slot.label,
        modality="sar",
        png_bytes=png_bytes,
        width=width,
        height=height,
        bbox=clipped_wgs84,
        source_detail=f"Sentinel-1 GRD {pol_key.upper()} GeoTIFF ({scene.id}) GCP-warped & clipped to AOI",
        evidence_png_bytes=evidence_png,
        evidence_bbox=evidence_wgs84,
    )


def _load_uploaded_image(
    slot: SceneInputSlot,
    raw_bytes: bytes,
    aoi: AOIGeometry | None,
    settings: Settings,
) -> PreparedImage:
    up = slot.upload
    assert up is not None

    if up.formatKind == "geotiff":
        try:
            with MemoryFile(raw_bytes) as memfile:
                with memfile.open() as src:
                    if src.crs is None:
                        raise ImageryReadError(
                            f"Uploaded GeoTIFF '{up.fileName}' does not contain CRS metadata."
                        )
                    src_wgs84 = list(transform_bounds(src.crs, "EPSG:4326", *src.bounds))
                    if aoi is not None:
                        aoi_poly = shapely_box(*aoi.bbox)
                        src_poly = shapely_box(*src_wgs84)
                        if not src_poly.intersects(aoi_poly):
                            raise ImageryReadError(
                                f"Uploaded GeoTIFF '{up.fileName}' bounds do not overlap the drawn AOI."
                            )
                        dst_bounds = transform_bounds("EPSG:4326", src.crs, *aoi.bbox)
                        inter_left = max(dst_bounds[0], src.bounds.left)
                        inter_bottom = max(dst_bounds[1], src.bounds.bottom)
                        inter_right = min(dst_bounds[2], src.bounds.right)
                        inter_top = min(dst_bounds[3], src.bounds.top)
                        win = from_bounds(
                            inter_left, inter_bottom, inter_right, inter_top, transform=src.transform
                        )
                        out_h, out_w = _compute_out_shape(
                            win.width, win.height, settings.max_clip_side_px
                        )
                        bands = [1, 2, 3] if src.count >= 3 else [1]
                        data = src.read(
                            bands,
                            window=win,
                            out_shape=(len(bands), out_h, out_w),
                            resampling=Resampling.cubic,
                        )
                        clipped_bbox = list(
                            transform_bounds(
                                src.crs, "EPSG:4326", inter_left, inter_bottom, inter_right, inter_top
                            )
                        )
                    else:
                        out_h, out_w = _compute_out_shape(
                            src.width, src.height, settings.max_clip_side_px
                        )
                        bands = [1, 2, 3] if src.count >= 3 else [1]
                        data = src.read(
                            bands,
                            out_shape=(len(bands), out_h, out_w),
                            resampling=Resampling.cubic,
                        )
                        clipped_bbox = src_wgs84

                    if data.dtype != np.uint8:
                        data = np.stack(
                            [_stretch_to_uint8(data[i]) for i in range(data.shape[0])], axis=0
                        )
                    png_bytes, width, height = _array_to_png_bytes(data)
        except ImageryReadError:
            raise
        except Exception as exc:
            raise ImageryReadError(
                f"Failed to decode uploaded GeoTIFF '{up.fileName}': {exc}"
            ) from exc

        return PreparedImage(
            slot_key=slot.slotKey,
            label=slot.label,
            modality=up.modality,
            png_bytes=png_bytes,
            width=width,
            height=height,
            bbox=clipped_bbox,
            source_detail=f"Uploaded GeoTIFF ({up.fileName})",
        )

    # Approved benchmark PNG/JPEG
    try:
        img = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
        if max(img.width, img.height) > settings.max_clip_side_px:
            img.thumbnail((settings.max_clip_side_px, settings.max_clip_side_px), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        img.save(buf, format="PNG")
    except Exception as exc:
        raise ImageryReadError(
            f"Failed to decode uploaded image '{up.fileName}': {exc}"
        ) from exc

    return PreparedImage(
        slot_key=slot.slotKey,
        label=slot.label,
        modality=up.modality,
        png_bytes=buf.getvalue(),
        width=img.width,
        height=img.height,
        bbox=aoi.bbox if aoi else up.bbox,
        source_detail=f"Uploaded benchmark image ({up.fileName})",
    )


def prepare_slot_images(
    slots: list[SceneInputSlot],
    uploaded_files: dict[str, tuple[str, bytes]],
    aoi: AOIGeometry | None,
    settings: Settings,
) -> list[PreparedImage]:
    """Prepare and clip all input slots to the AOI."""
    prepared: list[PreparedImage] = []
    for slot in slots:
        if slot.source == "catalogue":
            assert aoi is not None
            assert slot.scene is not None
            if slot.scene.modality == "sar":
                prepared.append(_clip_sentinel1_sar(slot, aoi, settings))
            else:
                prepared.append(_clip_sentinel2_optical(slot, aoi, settings))
        else:
            _, raw_bytes = uploaded_files[slot.slotKey]
            prepared.append(_load_uploaded_image(slot, raw_bytes, aoi, settings))
    return prepared


def render_overlay_image(
    base_image: PreparedImage,
    boxes: list[ResultBoundingBox],
    *,
    use_evidence: bool = False,
) -> bytes:
    """Draw ONLY returned bounding boxes onto the target image and label them 'approximate'."""
    src_bytes = (
        base_image.evidence_png_bytes
        if use_evidence and base_image.evidence_png_bytes is not None
        else base_image.png_bytes
    )
    src_bbox = (
        base_image.evidence_bbox
        if use_evidence and base_image.evidence_bbox is not None
        else base_image.bbox
    )
    img = Image.open(io.BytesIO(src_bytes)).convert("RGB")
    draw = ImageDraw.Draw(img)
    font_size = max(16, min(24, img.width // 28))
    font = ImageFont.load_default(size=font_size)
    stroke_w = max(3, img.width // 180)

    if src_bbox and boxes:
        w, s, e, n = src_bbox
        dx = max(1e-9, e - w)
        dy = max(1e-9, n - s)
        for box in boxes:
            bw, bs, be, bn = box.bbox
            x0 = max(0, min(img.width - 1, int(round(((bw - w) / dx) * img.width))))
            x1 = max(0, min(img.width - 1, int(round(((be - w) / dx) * img.width))))
            y0 = max(0, min(img.height - 1, int(round(((n - bn) / dy) * img.height))))
            y1 = max(0, min(img.height - 1, int(round(((n - bs) / dy) * img.height))))
            if x1 <= x0 or y1 <= y0:
                continue
            color = (232, 145, 58) if box.category == "change" else (59, 167, 160)
            draw.rectangle([x0, y0, x1, y1], outline=color, width=stroke_w)
            tag = box.label if "approximate" in box.label.lower() else f"{box.label} (approximate)"
            if len(tag) > 34:
                tag = tag[:31].rstrip() + "..."
                if "approx" not in tag.lower():
                    tag = tag[:22].rstrip() + " (approx.)"
            tb = draw.textbbox((0, 0), tag, font=font)
            tw, th = tb[2] - tb[0], tb[3] - tb[1]
            pad_x, pad_y = 6, 4
            pill_w = tw + pad_x * 2
            pill_h = th + pad_y * 2
            px0 = max(2, min(img.width - pill_w - 2, x0))
            py0 = max(2, y0 - pill_h - 2) if y0 >= pill_h + 4 else min(img.height - pill_h - 2, y0 + 4)
            draw.rectangle([px0, py0, px0 + pill_w, py0 + pill_h], fill=(11, 18, 32), outline=color, width=1)
            draw.text((px0 + pad_x, py0 + pad_y - tb[1]), tag, fill=(241, 245, 249), font=font)

    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()
