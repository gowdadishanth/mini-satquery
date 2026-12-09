# SatQuery Analysis Engine Backend

Stateless FastAPI backend for the SatQuery AI Earth-Observation workbench.

## Features
- **Strict input validation**: input count per mode, file format/magic-bytes & size limits, acquisition date ordering (`T2 > T1` for `before_after`), WGS84 AOI area bounds (`0.05–10,000 km²`), CRS/EPSG checks, spatial overlap verification, and an HTTPS host allowlist for STAC asset URLs.
- **Task classification**: `vqa`, `captioning`, `grounding`, `change_vqa`, and `optical_sar`.
- **Real raster clipping**:
  - **Sentinel-2 L2A**: clips public HTTPS Cloud-Optimized GeoTIFFs (`visual` / RGB bands) to the AOI via `rasterio`.
  - **Sentinel-1 GRD**: handled separately via Planetary Computer STAC + anonymous SAS token + `WarpedVRT` (using GCPs) and log-stretched radar backscatter. Never falls back to thumbnails silently; returns an explicit error if the SAR GeoTIFF cannot be accessed.
  - **Manual uploads**: supports `multipart/form-data` for GeoTIFF/TIFF (CRS-validated and clipped to AOI) and approved benchmark PNG/JPEG rasters.
- **Single-call structured inference**: uses the official `google-genai` SDK with task-specific prompts, structured JSON schema, configurable timeout, and at most one retry on transient failures.
- **PDF reporting**: generates an A4 ReportLab PDF matching the reference report section order, including Before/After/Overlay (or Optical/SAR/Overlay) visual evidence with only returned regions labeled `(approximate)`.

## Setup

1. Create a Python 3.11+ (tested on Python 3.13 & 3.15) virtual environment inside `backend/`:
   ```powershell
   cd backend
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   pip install -r requirements.txt
   ```
2. Copy `.env.example` to `.env` in `backend/` and set `GEMINI_API_KEY`:
   ```env
   GEMINI_API_KEY=your_gemini_api_key_here
   GEMINI_MODEL=gemini-3.8-flash
   FRONTEND_ORIGIN=http://localhost:8443
   ```
3. In the frontend root `.env`, set:
   ```env
   VITE_SATQUERY_API_URL=http://localhost:8000
   ```
4. Run the backend:
   ```powershell
   uvicorn app.main:app --host 0.0.0.0 --port 8000
   ```
5. Run tests:
   ```powershell
   pytest -v
   ```

## Known Constraints / Notes
- Element84 Earth Search `sentinel-1-grd` items list `s3://sentinel-s1-l1c/...` requester-pays URIs. The backend resolves matching `sentinel-1-grd` items via Microsoft Planetary Computer's public STAC + SAS API (by item ID or exact acquisition window over the AOI) and GCP-warps `iw-vv.tiff`. If Planetary Computer lacks the scene or is unreachable, the API returns a clear 422 error without thumbnail substitution.
- Compatible with Python 3.11 through 3.15 (`requirements.txt` uses `>=` constraints with prebuilt wheels).
