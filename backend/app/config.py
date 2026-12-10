"""Configuration loader for SatQuery analysis engine."""

from __future__ import annotations

import os
import tempfile
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

BACKEND_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(BACKEND_ROOT / ".env")

ENGINE_DISPLAY_NAME = "SatQuery analysis engine"
EXPORT_BRAND_NAME = "SatyaDristi"

DEFAULT_ALLOWED_ASSET_HOSTS = frozenset(
    {
        "sentinel-cogs.s3.us-west-2.amazonaws.com",
        "sentinel1euwest.blob.core.windows.net",
        "planetarycomputer.microsoft.com",
        "earth-search.aws.element84.com",
        "services.arcgisonline.com",
        "wayback.maptiles.arcgis.com",
    }
)


@dataclass(frozen=True)
class Settings:
    """Application settings loaded from environment variables."""

    gemini_api_key: str
    gemini_model: str
    gemini_timeout_seconds: float
    frontend_origin: str
    max_upload_bytes: int
    max_clip_side_px: int
    allowed_asset_hosts: frozenset[str]
    reports_dir: Path
    gemini_fallback_model: str = ""


def get_settings() -> Settings:
    """Load runtime settings from environment with safe defaults."""
    max_upload_mb = float(os.getenv("MAX_UPLOAD_MB", "25"))
    extra_hosts_raw = os.getenv("ALLOWED_ASSET_HOSTS", "")
    extra_hosts = {h.strip().lower() for h in extra_hosts_raw.split(",") if h.strip()}
    if os.getenv("VERCEL"):
        reports_dir = Path(tempfile.gettempdir()) / "satquery_reports"
    else:
        reports_dir = BACKEND_ROOT / "reports"
    reports_dir.mkdir(parents=True, exist_ok=True)

    return Settings(
        gemini_api_key=os.getenv("GEMINI_API_KEY", "").strip(),
        gemini_model=os.getenv("GEMINI_MODEL", "gemini-3.8-flash").strip() or "gemini-3.8-flash",
        gemini_fallback_model=os.getenv("GEMINI_FALLBACK_MODEL", "").strip(),
        gemini_timeout_seconds=float(os.getenv("GEMINI_TIMEOUT_SECONDS", "45")),
        frontend_origin=os.getenv("FRONTEND_ORIGIN", "http://localhost:8443").strip(),
        max_upload_bytes=int(max_upload_mb * 1024 * 1024),
        max_clip_side_px=int(os.getenv("MAX_CLIP_SIDE_PX", "1024")),
        allowed_asset_hosts=DEFAULT_ALLOWED_ASSET_HOSTS | extra_hosts,
        reports_dir=reports_dir,
    )
