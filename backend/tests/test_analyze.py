"""Tests for SatQuery analysis engine across all 5 task types (with Gemini mocked)."""

from __future__ import annotations

import base64
import io
import json
import re
import zlib
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import httpx
import numpy as np
import pytest
import rasterio
from fastapi.testclient import TestClient
from PIL import Image
from rasterio.transform import from_bounds

from app.config import Settings
from app.main import create_app
from app.schemas import GeminiBoundingBox, GeminiEOOutput


def _make_settings(tmp_path: Path) -> Settings:
    return Settings(
        gemini_api_key="test-secret-key-never-exposed",
        gemini_model="gemini-3.8-flash",
        gemini_timeout_seconds=10.0,
        frontend_origin="http://localhost:8443",
        max_upload_bytes=5 * 1024 * 1024,
        max_clip_side_px=512,
        allowed_asset_hosts=frozenset(
            {
                "sentinel-cogs.s3.us-west-2.amazonaws.com",
                "sentinel1euwest.blob.core.windows.net",
                "planetarycomputer.microsoft.com",
                "earth-search.aws.element84.com",
            }
        ),
        reports_dir=tmp_path / "reports",
    )


def _make_geotiff_bytes(bbox: tuple[float, float, float, float] = (77.15, 28.58, 77.25, 28.66)) -> bytes:
    w, s, e, n = bbox
    arr = np.full((3, 64, 64), 120, dtype=np.uint8)
    arr[0, 10:30, 10:30] = 220
    arr[2, 35:55, 35:55] = 240
    transform = from_bounds(w, s, e, n, 64, 64)
    buf = io.BytesIO()
    with rasterio.open(
        buf,
        "w",
        driver="GTiff",
        height=64,
        width=64,
        count=3,
        dtype="uint8",
        crs="EPSG:4326",
        transform=transform,
    ) as dst:
        dst.write(arr)
    return buf.getvalue()


def _make_png_bytes() -> bytes:
    img = Image.new("RGB", (64, 64), color=(40, 110, 90))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _sample_aoi(bbox: list[float] | None = None) -> dict:
    b = bbox or [77.16, 28.59, 77.24, 28.65]
    w, s, e, n = b
    return {
        "bbox": b,
        "polygon": {
            "type": "Feature",
            "properties": {},
            "geometry": {
                "type": "Polygon",
                "coordinates": [[[w, s], [e, s], [e, n], [w, n], [w, s]]],
            },
        },
        "areaKm2": 52.1,
        "centroid": [(s + n) / 2.0, (w + e) / 2.0],
        "label": "Delhi Test",
        "exceedsLimit": False,
        "belowMinLimit": False,
    }


def _upload_slot(
    slot_key: str,
    label: str,
    file_name: str,
    file_bytes: bytes,
    *,
    format_kind: str = "geotiff",
    modality: str = "optical",
    date: str = "2026-01-10",
    benchmark_approved: bool = False,
) -> dict:
    ext = file_name.split(".")[-1].lower()
    return {
        "slotKey": slot_key,
        "label": label,
        "source": "upload",
        "upload": {
            "id": f"up-{slot_key}",
            "fileName": file_name,
            "fileSizeBytes": len(file_bytes),
            "mimeType": "image/tiff" if format_kind == "geotiff" else "image/png",
            "extension": ext,
            "formatKind": format_kind,
            "modality": modality,
            "acquisitionDate": date,
            "canBrowserPreview": format_kind == "benchmark_raster",
            "benchmarkModeApproved": benchmark_approved,
            "bbox": [77.15, 28.58, 77.25, 28.66],
        },
    }


def _mock_gemini_client(output: GeminiEOOutput) -> MagicMock:
    mock_client = MagicMock()
    mock_client.models.generate_content.return_value = SimpleNamespace(
        parsed=output,
        text=output.model_dump_json(),
    )
    return mock_client


@pytest.mark.parametrize(
    ("mode", "task_input", "expected_task", "question", "use_benchmark"),
    [
        ("single", "vqa", "vqa", "Is there surface water visible in the AOI?", False),
        ("single", "auto", "captioning", "Describe the land cover and major objects.", True),
        ("single", "auto", "grounding", "Highlight the water body in this region.", False),
        ("before_after", "auto", "change_vqa", "What changed between these two dates?", False),
        ("optical_sar", "auto", "optical_sar", "Identify built-up and water regions using optical and SAR.", False),
    ],
)
def test_all_five_task_types_with_mocked_gemini(
    tmp_path: Path,
    mode: str,
    task_input: str,
    expected_task: str,
    question: str,
    use_benchmark: bool,
) -> None:
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)

    tiff_bytes = _make_geotiff_bytes()
    png_bytes = _make_png_bytes()

    if mode == "single":
        if use_benchmark:
            slots = [
                _upload_slot(
                    "primary",
                    "Primary Scene",
                    "bench.png",
                    png_bytes,
                    format_kind="benchmark_raster",
                    benchmark_approved=True,
                )
            ]
            files = {"file_primary": ("bench.png", png_bytes, "image/png")}
        else:
            slots = [_upload_slot("primary", "Primary Scene", "scene.tif", tiff_bytes)]
            files = {"file_primary": ("scene.tif", tiff_bytes, "image/tiff")}
    elif mode == "before_after":
        slots = [
            _upload_slot("before", "Before (T1)", "before.tif", tiff_bytes, date="2025-01-15"),
            _upload_slot("after", "After (T2)", "after.tif", tiff_bytes, date="2026-01-15"),
        ]
        files = {
            "file_before": ("before.tif", tiff_bytes, "image/tiff"),
            "file_after": ("after.tif", tiff_bytes, "image/tiff"),
        }
    else:  # optical_sar
        slots = [
            _upload_slot("optical", "Optical (S2)", "opt.tif", tiff_bytes, modality="optical", date="2026-01-10"),
            _upload_slot("sar", "SAR Radar (S1)", "sar.tif", tiff_bytes, modality="sar", date="2026-01-12"),
        ]
        files = {
            "file_optical": ("opt.tif", tiff_bytes, "image/tiff"),
            "file_sar": ("sar.tif", tiff_bytes, "image/tiff"),
        }

    payload = {
        "mode": mode,
        "task": task_input,
        "question": question,
        "aoi": _sample_aoi(),
        "inputs": slots,
    }

    fake_boxes = (
        [
            GeminiBoundingBox(
                label="Water channel",
                category="water" if expected_task != "change_vqa" else "change",
                ymin=100,
                xmin=150,
                ymax=500,
                xmax=650,
            )
        ]
        if expected_task in {"grounding", "change_vqa", "optical_sar"}
        else []
    )

    mock_out = GeminiEOOutput(
        short_answer=f"Observed features for {expected_task}.",
        detailed_narrative=f"Detailed narrative grounded in clipped imagery for {expected_task}.",
        findings=["Primary water feature observed in clipped raster."],
        uncertainties=["No ground truth survey available; visual interpretation only."],
        bounding_boxes=fake_boxes,
        confidence_level="medium",
        confidence_basis="Qualitative estimate based on clear visual contrast without field validation.",
    )
    mock_client = _mock_gemini_client(mock_out)

    with patch("app.gemini_client.genai.Client", return_value=mock_client), patch(
        "app.gemini_client.time.sleep"
    ):
        resp = client.post(
            "/api/v1/analyze",
            data={"payload": json.dumps(payload)},
            files=files,
        )

    assert resp.status_code == 200, resp.text
    data = resp.json()

    # Single model call per request
    assert mock_client.models.generate_content.call_count == 1

    # Contract fields & task classification
    assert data["agentSummary"]["selectedTask"] == expected_task
    assert data["shortAnswer"] == mock_out.short_answer
    assert data["detailedNarrative"] == mock_out.detailed_narrative
    assert data["findings"] == mock_out.findings
    assert data["uncertainties"] == mock_out.uncertainties
    assert "Qualitative" in data["confidenceBasis"]
    assert data["masks"] == []
    assert data["changePolygons"] == []
    assert all(step["durationMs"] >= 0 for step in data["agentSummary"]["steps"])

    # Branding & secret hygiene: no vendor/model names or API key in response
    dumped = json.dumps(data).lower()
    assert "gemini" not in dumped
    assert "google" not in dumped
    assert "test-secret-key" not in dumped
    assert "satquery analysis engine" in dumped

    if fake_boxes:
        assert len(data["boundingBoxes"]) == 1
        assert "approximate" in data["boundingBoxes"][0]["label"].lower()

    # PDF generation & download check
    pdf_resp = client.get(data["reportUrl"])
    assert pdf_resp.status_code == 200
    assert pdf_resp.headers["content-type"] == "application/pdf"
    assert pdf_resp.content.startswith(b"%PDF-")
    assert b"satquery ai" not in pdf_resp.content.lower()
    assert b"gemini" not in pdf_resp.content.lower()

    # Decompress non-image ReportLab content streams and verify zero standalone 'AI' wording in PDF
    stream_texts: list[bytes] = []
    for m in re.finditer(rb"<<(.*?)>>\s*stream\r?\n(.*?)endstream", pdf_resp.content, flags=re.DOTALL):
        header, payload = m.group(1), m.group(2).strip()
        if b"/Subtype /Image" in header:
            continue
        if payload.endswith(b"~>"):
            try:
                stream_texts.append(zlib.decompress(base64.a85decode(payload[:-2], adobe=False)))
            except Exception:
                pass
        else:
            try:
                stream_texts.append(zlib.decompress(payload))
            except Exception:
                stream_texts.append(payload)
    assert stream_texts, "Expected at least one decoded PDF page content stream"
    full_pdf_text = b"\n".join(stream_texts)
    assert re.search(rb"\bAI\b", full_pdf_text) is None
    assert b"Model Narrative" in full_pdf_text
    assert b"OBSERVATIONS" in full_pdf_text


def test_disallowed_host_rejected(tmp_path: Path) -> None:
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)

    payload = {
        "mode": "single",
        "task": "vqa",
        "question": "Describe the area.",
        "aoi": _sample_aoi(),
        "inputs": [
            {
                "slotKey": "primary",
                "label": "Primary Scene",
                "source": "catalogue",
                "scene": {
                    "id": "S2_TEST_1",
                    "collection": "sentinel-2-l2a",
                    "modality": "optical",
                    "datetime": "2026-01-10T05:00:00Z",
                    "platform": "Sentinel-2B",
                    "cloudCover": 5.0,
                    "epsg": 32643,
                    "bbox": [77.0, 28.0, 78.0, 29.0],
                    "geometry": _sample_aoi([77.0, 28.0, 78.0, 29.0])["polygon"]["geometry"],
                    "assets": {"visual": {"href": "https://evil.example.com/TCI.tif"}},
                },
            }
        ],
    }

    resp = client.post("/api/v1/analyze", json=payload)
    assert resp.status_code == 400
    body = resp.json()
    assert "SatQuery analysis engine" in body["message"]
    assert "allowed" in body["message"].lower()


def test_sentinel1_never_falls_back_to_thumbnail(tmp_path: Path) -> None:
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)

    payload = {
        "mode": "single",
        "task": "vqa",
        "question": "Identify water extent.",
        "aoi": _sample_aoi(),
        "inputs": [
            {
                "slotKey": "primary",
                "label": "Primary Scene",
                "source": "catalogue",
                "scene": {
                    "id": "S1A_IW_GRDH_MISSING",
                    "collection": "sentinel-1-grd",
                    "modality": "sar",
                    "datetime": "2026-01-10T05:00:00Z",
                    "platform": "Sentinel-1A",
                    "polarizations": ["VV", "VH"],
                    "bbox": [77.0, 28.0, 78.0, 29.0],
                    "geometry": _sample_aoi([77.0, 28.0, 78.0, 29.0])["polygon"]["geometry"],
                    "thumbnailUrl": "https://planetarycomputer.microsoft.com/api/data/v1/item/preview.png",
                    "assets": {"vv": {"href": "s3://sentinel-s1-l1c/GRD/test/iw-vv.tiff"}},
                },
            }
        ],
    }

    fake_404 = httpx.Response(status_code=404, request=httpx.Request("GET", "https://planetarycomputer.microsoft.com"))
    fake_empty_search = httpx.Response(
        status_code=200,
        json={"features": []},
        request=httpx.Request("POST", "https://planetarycomputer.microsoft.com"),
    )
    mock_http_client = MagicMock()
    mock_http_client.__enter__.return_value = mock_http_client
    mock_http_client.get.return_value = fake_404
    mock_http_client.post.return_value = fake_empty_search

    with patch("app.imagery.httpx.Client", return_value=mock_http_client):
        resp = client.post("/api/v1/analyze", json=payload)

    assert resp.status_code == 422
    msg = resp.json()["message"]
    assert "SatQuery analysis engine" in msg
    assert "thumbnail" in msg.lower()


def test_invalid_before_after_dates_rejected(tmp_path: Path) -> None:
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    tiff_bytes = _make_geotiff_bytes()

    payload = {
        "mode": "before_after",
        "task": "change_vqa",
        "question": "What changed?",
        "aoi": _sample_aoi(),
        "inputs": [
            _upload_slot("before", "Before (T1)", "b.tif", tiff_bytes, date="2026-05-10"),
            _upload_slot("after", "After (T2)", "a.tif", tiff_bytes, date="2026-01-10"),
        ],
    }
    resp = client.post(
        "/api/v1/analyze",
        data={"payload": json.dumps(payload)},
        files={
            "file_before": ("b.tif", tiff_bytes, "image/tiff"),
            "file_after": ("a.tif", tiff_bytes, "image/tiff"),
        },
    )
    assert resp.status_code == 400
    assert "After date" in resp.json()["message"]


def test_cross_modal_before_after_rejected(tmp_path: Path) -> None:
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    tiff_bytes = _make_geotiff_bytes()

    payload = {
        "mode": "before_after",
        "task": "change_vqa",
        "question": "What changed?",
        "aoi": _sample_aoi(),
        "inputs": [
            _upload_slot("before", "Before (T1)", "b.tif", tiff_bytes, modality="sar", date="2023-12-29"),
            _upload_slot("after", "After (T2)", "a.tif", tiff_bytes, modality="optical", date="2026-11-23"),
        ],
    }
    resp = client.post(
        "/api/v1/analyze",
        data={"payload": json.dumps(payload)},
        files={
            "file_before": ("b.tif", tiff_bytes, "image/tiff"),
            "file_after": ("a.tif", tiff_bytes, "image/tiff"),
        },
    )
    assert resp.status_code == 400
    assert "different modalities" in resp.json()["message"].lower()


def test_arbitrary_s3_bucket_rejected(tmp_path: Path) -> None:
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)

    payload = {
        "mode": "single",
        "task": "vqa",
        "question": "Check area.",
        "aoi": _sample_aoi(),
        "inputs": [
            {
                "slotKey": "primary",
                "label": "Primary Scene",
                "source": "catalogue",
                "scene": {
                    "id": "S2_EVIL_S3",
                    "collection": "sentinel-2-l2a",
                    "modality": "optical",
                    "datetime": "2026-01-10T05:00:00Z",
                    "platform": "Sentinel-2B",
                    "bbox": [77.0, 28.0, 78.0, 29.0],
                    "geometry": _sample_aoi([77.0, 28.0, 78.0, 29.0])["polygon"]["geometry"],
                    "assets": {"visual": {"href": "s3://evil-private-bucket/secret.tif"}},
                },
            }
        ],
    }
    resp = client.post("/api/v1/analyze", json=payload)
    assert resp.status_code == 400
    assert "allowed sentinel bucket" in resp.json()["message"].lower()


def test_missing_after_slot_gives_clear_message(tmp_path: Path) -> None:
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    tiff_bytes = _make_geotiff_bytes()

    payload = {
        "mode": "before_after",
        "task": "change_vqa",
        "question": "What changed?",
        "aoi": _sample_aoi(),
        "inputs": [_upload_slot("before", "Before (T1)", "b.tif", tiff_bytes, date="2023-01-10")],
    }
    resp = client.post(
        "/api/v1/analyze",
        data={"payload": json.dumps(payload)},
        files={"file_before": ("b.tif", tiff_bytes, "image/tiff")},
    )
    assert resp.status_code == 400
    assert "Missing: After (T2)" in resp.json()["message"]


def test_mixed_naive_and_utc_dates_handled(tmp_path: Path) -> None:
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    tiff_bytes = _make_geotiff_bytes()

    # Mix naive YYYY-MM-DD (before) and offset-aware ISO timestamp (after) where after <= before
    payload = {
        "mode": "before_after",
        "task": "change_vqa",
        "question": "What changed?",
        "aoi": _sample_aoi(),
        "inputs": [
            _upload_slot("before", "Before (T1)", "b.tif", tiff_bytes, date="2026-05-10"),
            _upload_slot("after", "After (T2)", "a.tif", tiff_bytes, date="2026-01-10T05:00:00Z"),
        ],
    }
    resp = client.post(
        "/api/v1/analyze",
        data={"payload": json.dumps(payload)},
        files={
            "file_before": ("b.tif", tiff_bytes, "image/tiff"),
            "file_after": ("a.tif", tiff_bytes, "image/tiff"),
        },
    )
    assert resp.status_code == 400
    assert "After date" in resp.json()["message"]


def test_pairwise_overlap_checked_without_aoi(tmp_path: Path) -> None:
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    tiff1 = _make_geotiff_bytes((77.0, 28.0, 77.1, 28.1))
    tiff2 = _make_geotiff_bytes((78.0, 29.0, 78.1, 29.1))

    s1 = _upload_slot("before", "Before (T1)", "b.tif", tiff1, date="2025-01-10")
    s1["upload"]["bbox"] = [77.0, 28.0, 77.1, 28.1]
    s2 = _upload_slot("after", "After (T2)", "a.tif", tiff2, date="2026-01-10")
    s2["upload"]["bbox"] = [78.0, 29.0, 78.1, 29.1]

    payload = {
        "mode": "before_after",
        "task": "change_vqa",
        "question": "What changed?",
        "aoi": None,
        "inputs": [s1, s2],
    }
    resp = client.post(
        "/api/v1/analyze",
        data={"payload": json.dumps(payload)},
        files={
            "file_before": ("b.tif", tiff1, "image/tiff"),
            "file_after": ("a.tif", tiff2, "image/tiff"),
        },
    )
    assert resp.status_code == 400
    assert "overlap" in resp.json()["message"].lower()


def test_oversized_multipart_rejected_early(tmp_path: Path) -> None:
    tiny_settings = _make_settings(tmp_path)
    from dataclasses import replace

    tiny_settings = replace(tiny_settings, max_upload_bytes=1024)
    app = create_app(tiny_settings)
    client = TestClient(app)
    big_bytes = b"II*\x00" + (b"\x00" * 5000)

    payload = {
        "mode": "single",
        "task": "vqa",
        "question": "Describe.",
        "aoi": _sample_aoi(),
        "inputs": [_upload_slot("primary", "Primary", "big.tif", big_bytes)],
    }
    resp = client.post(
        "/api/v1/analyze",
        data={"payload": json.dumps(payload)},
        files={"file_primary": ("big.tif", big_bytes, "image/tiff")},
    )
    assert resp.status_code == 413
    assert "SatQuery analysis engine" in resp.json()["message"]


def test_gemini_retries_once_on_timeout_then_succeeds(tmp_path: Path) -> None:
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    tiff_bytes = _make_geotiff_bytes()

    payload = {
        "mode": "single",
        "task": "vqa",
        "question": "Check water bodies.",
        "aoi": _sample_aoi(),
        "inputs": [_upload_slot("primary", "Primary Scene", "s.tif", tiff_bytes)],
    }

    ok_out = GeminiEOOutput(
        short_answer="Recovered on retry.",
        detailed_narrative="Narrative after retry.",
        findings=["Observed surface feature."],
        uncertainties=["Single-date imagery."],
        bounding_boxes=[],
        confidence_level="low",
        confidence_basis="Qualitative estimate limited by single acquisition.",
    )
    mock_client = MagicMock()
    mock_client.models.generate_content.side_effect = [
        TimeoutError("transient timeout"),
        SimpleNamespace(parsed=ok_out, text=ok_out.model_dump_json()),
    ]

    with patch("app.gemini_client.genai.Client", return_value=mock_client), patch(
        "app.gemini_client.time.sleep"
    ):
        resp = client.post(
            "/api/v1/analyze",
            data={"payload": json.dumps(payload)},
            files={"file_primary": ("s.tif", tiff_bytes, "image/tiff")},
        )

    assert resp.status_code == 200
    assert mock_client.models.generate_content.call_count == 2
    assert resp.json()["shortAnswer"] == "Recovered on retry."


def test_gemini_retries_with_fallback_model_on_503(tmp_path: Path) -> None:
    from dataclasses import replace
    from google.genai import errors as genai_errors

    settings = replace(_make_settings(tmp_path), gemini_fallback_model="gemini-3.1-flash-lite")
    app = create_app(settings)
    client = TestClient(app)
    tiff_bytes = _make_geotiff_bytes()

    payload = {
        "mode": "single",
        "task": "vqa",
        "question": "Check water bodies.",
        "aoi": _sample_aoi(),
        "inputs": [_upload_slot("primary", "Primary Scene", "s.tif", tiff_bytes)],
    }

    ok_out = GeminiEOOutput(
        short_answer="Recovered via fallback model.",
        detailed_narrative="Narrative after fallback retry.",
        findings=["Observed surface feature."],
        uncertainties=["Single-date imagery."],
        bounding_boxes=[],
        confidence_level="medium",
        confidence_basis="Qualitative estimate.",
    )
    mock_client = MagicMock()
    mock_client.models.generate_content.side_effect = [
        genai_errors.ServerError(503, {"error": {"code": 503, "message": "high demand"}}, None),
        SimpleNamespace(parsed=ok_out, text=ok_out.model_dump_json()),
    ]

    with patch("app.gemini_client.genai.Client", return_value=mock_client), patch(
        "app.gemini_client.time.sleep"
    ):
        resp = client.post(
            "/api/v1/analyze",
            data={"payload": json.dumps(payload)},
            files={"file_primary": ("s.tif", tiff_bytes, "image/tiff")},
        )

    assert resp.status_code == 200
    assert mock_client.models.generate_content.call_count == 2
    first_model = mock_client.models.generate_content.call_args_list[0].kwargs["model"]
    second_model = mock_client.models.generate_content.call_args_list[1].kwargs["model"]
    assert first_model == "gemini-3.8-flash"
    assert second_model == "gemini-3.1-flash-lite"
    assert resp.json()["shortAnswer"] == "Recovered via fallback model."


def test_cors_allows_frontend_origin_only(tmp_path: Path) -> None:
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)

    ok_cors = client.options(
        "/api/v1/analyze",
        headers={
            "Origin": "http://localhost:8443",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert ok_cors.headers.get("access-control-allow-origin") == "http://localhost:8443"

    bad_cors = client.options(
        "/api/v1/analyze",
        headers={
            "Origin": "https://untrusted.example.com",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert "access-control-allow-origin" not in bad_cors.headers


def test_small_aoi_above_001_accepted_and_tiny_rejected(tmp_path: Path) -> None:
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    tiff_bytes = _make_geotiff_bytes()

    # ~0.0434 km2 (below old 0.05 km2 limit, inside default Delhi upload bbox) should pass
    w, s, e, n = 77.1990, 28.6190, 77.2010, 28.6210
    small_aoi = _sample_aoi([w, s, e, n])
    small_aoi["areaKm2"] = 0.0434
    ok_out = GeminiEOOutput(
        short_answer="Small zoomed-in site analyzed.",
        detailed_narrative="Zoomed-in site narrative.",
        findings=["Building footprint visible."],
        uncertainties=["10 m pixel spacing."],
        bounding_boxes=[],
        confidence_level="medium",
        confidence_basis="Qualitative estimate.",
    )
    mock_client = _mock_gemini_client(ok_out)
    with patch("app.gemini_client.genai.Client", return_value=mock_client):
        ok_resp = client.post(
            "/api/v1/analyze",
            data={
                "payload": json.dumps(
                    {
                        "mode": "single",
                        "task": "vqa",
                        "question": "What is here?",
                        "aoi": small_aoi,
                        "inputs": [_upload_slot("primary", "Primary Scene", "s.tif", tiff_bytes)],
                    }
                )
            },
            files={"file_primary": ("s.tif", tiff_bytes, "image/tiff")},
        )
    assert ok_resp.status_code == 200, ok_resp.text

    # Below 0.01 km2 (~0.001 km2) must still be rejected cleanly
    tw, ts, te, tn = 77.1999, 28.6199, 77.2002, 28.6202
    tiny_aoi = _sample_aoi([tw, ts, te, tn])
    tiny_aoi["areaKm2"] = 0.001
    tiny_aoi["belowMinLimit"] = True
    bad_resp = client.post(
        "/api/v1/analyze",
        data={
            "payload": json.dumps(
                {
                    "mode": "single",
                    "task": "vqa",
                    "question": "What is here?",
                    "aoi": tiny_aoi,
                    "inputs": [_upload_slot("primary", "Primary Scene", "s.tif", tiff_bytes)],
                }
            )
        },
        files={"file_primary": ("s.tif", tiff_bytes, "image/tiff")},
    )
    assert bad_resp.status_code == 400
    assert "0.01" in bad_resp.json()["message"]
