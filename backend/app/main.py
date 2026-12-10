"""FastAPI entrypoint for SatQuery analysis engine."""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import re
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

from app.config import ENGINE_DISPLAY_NAME, Settings, get_settings
from app.gemini_client import GeminiInferenceError, run_gemini_analysis
from app.imagery import (
    ImageryReadError,
    PreparedImage,
    prepare_slot_images,
    render_overlay_image,
)
from app.pdf_report import generate_pdf_report
from app.schemas import (
    AgentExecutionSummary,
    AgentOutputsSummary,
    AgentStepSummary,
    AnalysisMetric,
    AnalysisRequestPayload,
    AnalysisResult,
    GeminiEOOutput,
    ResolvedTaskType,
    ResultBoundingBox,
)
from app.validation import (
    TASK_LABELS,
    ValidationError,
    classify_task,
    compute_bbox_area_km2,
    validate_request,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("satquery.api")

_REPORT_ID_RE = re.compile(r"^rep-[a-zA-Z0-9_-]{6,64}$")

_CONFIDENCE_LEVEL_SCORE = {
    "high": 0.85,
    "medium": 0.65,
    "low": 0.42,
}


def create_app(settings_override: Settings | None = None) -> FastAPI:
    """Create configured FastAPI application."""
    app_settings = settings_override or get_settings()

    app = FastAPI(
        title=ENGINE_DISPLAY_NAME,
        version="1.0.0",
        docs_url="/docs",
        redoc_url=None,
    )

    origins = [
        origin.strip()
        for origin in app_settings.frontend_origin.split(",")
        if origin.strip() and origin.strip() != "*"
    ]
    for env_key in ("VERCEL_URL", "VERCEL_PROJECT_PRODUCTION_URL"):
        host = os.getenv(env_key, "").strip()
        if host:
            origin = host if host.startswith("https://") else f"https://{host}"
            if origin not in origins:
                origins.append(origin)
    if os.getenv("VERCEL") and "https://satya-dristi.vercel.app" not in origins:
        origins.append("https://satya-dristi.vercel.app")
    if not origins:
        origins = ["http://localhost:8443"]

    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type"],
    )

    def resolve_settings() -> Settings:
        return settings_override or get_settings()

    @app.exception_handler(HTTPException)
    async def http_exception_handler(_request: Request, exc: HTTPException) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "status": "error",
                "engine": ENGINE_DISPLAY_NAME,
                "message": str(exc.detail),
            },
        )

    @app.get("/api/v1/health")
    def health_check() -> dict[str, str]:
        return {"status": "ok", "engine": ENGINE_DISPLAY_NAME}

    class _RequestBodyTooLarge(Exception):
        pass

    async def _parse_analyze_request(
        request: Request,
        settings: Settings,
    ) -> tuple[AnalysisRequestPayload, dict[str, tuple[str, bytes]]]:
        content_type = (request.headers.get("content-type") or "").lower()
        uploaded_files: dict[str, tuple[str, bytes]] = {}
        # Permit up to 2 full upload files plus 1 MB JSON/multipart overhead
        max_total_request_bytes = (2 * settings.max_upload_bytes) + (1024 * 1024)

        raw_content_length = request.headers.get("content-length")
        if raw_content_length:
            try:
                if int(raw_content_length) > max_total_request_bytes:
                    max_mb = settings.max_upload_bytes // (1024 * 1024)
                    raise HTTPException(
                        status_code=413,
                        detail=f"{ENGINE_DISPLAY_NAME}: Request exceeds maximum upload size ({max_mb} MB per file).",
                    )
            except ValueError:
                pass

        if "multipart/form-data" in content_type:
            received_bytes = 0
            orig_receive = request.receive

            async def _bounded_receive() -> dict[str, Any]:
                nonlocal received_bytes
                message = await orig_receive()
                if message.get("type") == "http.request":
                    received_bytes += len(message.get("body", b""))
                    if received_bytes > max_total_request_bytes:
                        raise _RequestBodyTooLarge()
                return message

            bounded_request = Request(request.scope, receive=_bounded_receive)
            try:
                form = await bounded_request.form()
            except _RequestBodyTooLarge as exc:
                max_mb = settings.max_upload_bytes // (1024 * 1024)
                raise HTTPException(
                    status_code=413,
                    detail=f"{ENGINE_DISPLAY_NAME}: Request exceeds maximum upload size ({max_mb} MB per file).",
                ) from exc

            raw_payload = form.get("payload")
            if not isinstance(raw_payload, str):
                raise HTTPException(
                    status_code=400,
                    detail=f"{ENGINE_DISPLAY_NAME}: Missing JSON 'payload' field in multipart request.",
                )
            try:
                payload = AnalysisRequestPayload.model_validate_json(raw_payload)
            except Exception as exc:
                raise HTTPException(
                    status_code=400,
                    detail=f"{ENGINE_DISPLAY_NAME}: Invalid request payload: {exc}",
                ) from exc

            for key, value in form.multi_items():
                if key.startswith("file_") and hasattr(value, "read"):
                    slot_key = key[len("file_") :]
                    chunks: list[bytes] = []
                    total = 0
                    while True:
                        chunk = await value.read(1024 * 1024)
                        if not chunk:
                            break
                        total += len(chunk)
                        if total > settings.max_upload_bytes:
                            max_mb = settings.max_upload_bytes // (1024 * 1024)
                            raise HTTPException(
                                status_code=413,
                                detail=f"{ENGINE_DISPLAY_NAME}: Uploaded file exceeds {max_mb} MB limit.",
                            )
                        chunks.append(chunk)
                    uploaded_files[slot_key] = (getattr(value, "filename", "upload"), b"".join(chunks))
            return payload, uploaded_files

        try:
            body: Any = await request.json()
            payload = AnalysisRequestPayload.model_validate(body)
        except Exception as exc:
            raise HTTPException(
                status_code=400,
                detail=f"{ENGINE_DISPLAY_NAME}: Invalid JSON request body: {exc}",
            ) from exc

        return payload, uploaded_files

    def _map_boxes(
        gemini_out: GeminiEOOutput,
        target_image: PreparedImage,
        confidence_score: float,
    ) -> list[ResultBoundingBox]:
        if not target_image.bbox or not gemini_out.bounding_boxes:
            return []
        w, s, e, n = target_image.bbox
        dx = e - w
        dy = n - s
        if dx <= 0 or dy <= 0:
            return []

        mapped: list[ResultBoundingBox] = []
        for idx, box in enumerate(gemini_out.bounding_boxes, start=1):
            xmin, xmax = min(box.xmin, box.xmax), max(box.xmin, box.xmax)
            ymin, ymax = min(box.ymin, box.ymax), max(box.ymin, box.ymax)
            if xmax <= xmin or ymax <= ymin:
                continue
            bw = round(w + (xmin / 1000.0) * dx, 6)
            be = round(w + (xmax / 1000.0) * dx, 6)
            bn = round(n - (ymin / 1000.0) * dy, 6)
            bs = round(n - (ymax / 1000.0) * dy, 6)
            if be <= bw or bn <= bs:
                continue
            label = box.label.strip() or f"Region {idx}"
            if "approximate" not in label.lower():
                label = f"{label} (approximate)"
            mapped.append(
                ResultBoundingBox(
                    id=f"bbox-{idx}",
                    label=label,
                    category=box.category,
                    confidence=confidence_score,
                    bbox=[bw, bs, be, bn],
                    areaKm2=compute_bbox_area_km2([bw, bs, be, bn]),
                )
            )
        return mapped

    def _build_metrics(
        payload: AnalysisRequestPayload,
        boxes: list[ResultBoundingBox],
    ) -> list[AnalysisMetric]:
        metrics: list[AnalysisMetric] = []
        if payload.aoi is not None:
            metrics.append(
                AnalysisMetric(
                    label="AOI Extent",
                    value=f"{payload.aoi.areaKm2:.2f} km²",
                )
            )
        metrics.append(
            AnalysisMetric(
                label="Approx. Regions",
                value=str(len(boxes)),
            )
        )
        cloud_vals = [
            s.scene.cloudCover
            for s in payload.inputs
            if s.source == "catalogue" and s.scene and s.scene.cloudCover is not None
        ]
        if cloud_vals:
            max_cloud = max(cloud_vals)
            metrics.append(
                AnalysisMetric(
                    label="Scene Cloud",
                    value=f"{max_cloud:.1f}%",
                    isWarning=max_cloud > 35.0,
                )
            )
        return metrics

    @app.post("/api/v1/analyze", response_model=AnalysisResult)
    async def analyze(
        request: Request,
        settings: Settings = Depends(resolve_settings),
    ) -> AnalysisResult:
        payload, uploaded_files = await _parse_analyze_request(request, settings)
        steps: list[AgentStepSummary] = []

        # Step 1: Validation
        t0 = time.perf_counter()
        try:
            validation_warnings = validate_request(payload, uploaded_files, settings)
        except ValidationError as exc:
            raise HTTPException(
                status_code=400,
                detail=f"{ENGINE_DISPLAY_NAME}: {exc}",
            ) from exc
        t_val_ms = int(round((time.perf_counter() - t0) * 1000))
        steps.append(
            AgentStepSummary(
                id="step-1",
                name="Input validation",
                tool="SatQuery Input Validator",
                status="warning" if validation_warnings else "completed",
                durationMs=t_val_ms,
                outputSummary=(
                    f"Validated {len(payload.inputs)} input(s)"
                    + (f" ({validation_warnings[0]})" if validation_warnings else "")
                ),
            )
        )

        # Step 2: Task Classification
        t0 = time.perf_counter()
        try:
            resolved_task: ResolvedTaskType = classify_task(payload)
        except ValidationError as exc:
            raise HTTPException(
                status_code=400,
                detail=f"{ENGINE_DISPLAY_NAME}: {exc}",
            ) from exc
        t_task_ms = int(round((time.perf_counter() - t0) * 1000))
        steps.append(
            AgentStepSummary(
                id="step-2",
                name="Query interpretation",
                tool="SatQuery Task Classifier",
                status="completed",
                durationMs=t_task_ms,
                outputSummary=f"Classified intent as {TASK_LABELS[resolved_task]}",
            )
        )

        # Step 3: Imagery retrieval & AOI clipping (offloaded off event loop)
        t0 = time.perf_counter()
        try:
            prepared_images = await asyncio.to_thread(
                prepare_slot_images,
                payload.inputs,
                uploaded_files,
                payload.aoi,
                settings,
            )
        except (ImageryReadError, ValidationError) as exc:
            raise HTTPException(
                status_code=422,
                detail=f"{ENGINE_DISPLAY_NAME}: {exc}",
            ) from exc
        t_clip_ms = int(round((time.perf_counter() - t0) * 1000))
        steps.append(
            AgentStepSummary(
                id="step-3",
                name="Retrieving scene",
                tool="SatQuery Raster Clipper",
                status="completed",
                durationMs=t_clip_ms,
                outputSummary="; ".join(img.source_detail for img in prepared_images),
            )
        )

        # Build verified context notes for Gemini
        metadata_notes: list[str] = list(validation_warnings)
        if payload.aoi is not None:
            metadata_notes.append(
                f"AOI bbox (WGS84): {payload.aoi.bbox}, extent {payload.aoi.areaKm2:.4f} km²"
            )
        for slot in payload.inputs:
            if slot.source == "catalogue" and slot.scene:
                sc = slot.scene
                cloud_note = f", cloudCover={sc.cloudCover}%" if sc.cloudCover is not None else ""
                pol_note = f", polarizations={','.join(sc.polarizations)}" if sc.polarizations else ""
                metadata_notes.append(
                    f"{slot.label}: {sc.platform} {sc.id} ({sc.datetime[:10]}{cloud_note}{pol_note})"
                )
            elif slot.source == "upload" and slot.upload:
                up = slot.upload
                metadata_notes.append(
                    f"{slot.label}: {up.fileName} ({up.formatKind}, {up.modality}, {up.acquisitionDate})"
                )

        # Step 4: Single model call (+ at most 1 retry, offloaded off event loop)
        t0 = time.perf_counter()
        try:
            gemini_out = await asyncio.to_thread(
                run_gemini_analysis,
                settings=settings,
                task=resolved_task,
                mode=payload.mode,
                question=payload.question.strip(),
                images=prepared_images,
                metadata_notes=metadata_notes,
            )
        except GeminiInferenceError as exc:
            raise HTTPException(
                status_code=502,
                detail=str(exc),
            ) from exc
        t_inf_ms = int(round((time.perf_counter() - t0) * 1000))
        steps.append(
            AgentStepSummary(
                id="step-4",
                name="Model inference",
                tool=ENGINE_DISPLAY_NAME,
                status="completed",
                durationMs=t_inf_ms,
                outputSummary=f"Structured inference completed by {ENGINE_DISPLAY_NAME}",
            )
        )

        # Step 5: Qualitative confidence & coordinate mapping
        t0 = time.perf_counter()
        base_conf = _CONFIDENCE_LEVEL_SCORE[gemini_out.confidence_level]
        has_high_cloud = any(
            s.source == "catalogue"
            and s.scene
            and s.scene.cloudCover is not None
            and s.scene.cloudCover > 35.0
            for s in payload.inputs
        )
        has_benchmark = any(
            s.source == "upload" and s.upload and s.upload.formatKind == "benchmark_raster"
            for s in payload.inputs
        )
        if (validation_warnings or has_high_cloud or has_benchmark) and base_conf > 0.65:
            base_conf = 0.64

        confidence_basis = (
            f"Qualitative rating ({gemini_out.confidence_level.title()}): "
            f"{gemini_out.confidence_basis}"
        )
        low_conf_warning = None
        if base_conf < 0.65:
            low_conf_warning = (
                f"Low/moderate qualitative confidence ({round(base_conf * 100)}%): "
                f"{gemini_out.confidence_basis}"
            )

        target_img = prepared_images[-1]
        boxes = _map_boxes(gemini_out, target_img, base_conf)
        combined_uncertainties = list(gemini_out.uncertainties) + validation_warnings
        t_conf_ms = int(round((time.perf_counter() - t0) * 1000))
        steps.append(
            AgentStepSummary(
                id="step-5",
                name="Confidence estimation",
                tool="SatQuery Spatial & Confidence Calibrator",
                status="warning" if base_conf < 0.65 else "completed",
                durationMs=t_conf_ms,
                outputSummary=f"{gemini_out.confidence_level.title()} qualitative confidence; {len(boxes)} approximate region(s)",
            )
        )

        # Step 6: Overlay image + PDF generation + final payload (offloaded off event loop)
        t0_pdf = time.perf_counter()
        report_id = f"rep-{uuid.uuid4().hex[:12]}"
        overlay_png = await asyncio.to_thread(render_overlay_image, target_img, boxes, use_evidence=False)
        pdf_path = settings.reports_dir / f"{report_id}.pdf"
        report_url = f"/api/v1/reports/{report_id}.pdf"

        scene_summary = [
            f"{s.label}: {s.scene.id} ({s.scene.datetime[:10]})"
            if s.source == "catalogue" and s.scene
            else f"{s.label}: {s.upload.fileName if s.upload else 'Uploaded file'}"
            for s in payload.inputs
        ]

        # Build result first with placeholder Step 6 duration, then update Step 6 duration before PDF save?
        # Even cleaner: render PDF after measuring serialization, or build PDF with measured clip+inference
        # and append final step timing! Here we record generation timing accurately after writing PDF.
        placeholder_step6 = AgentStepSummary(
            id="step-6",
            name="Result generation",
            tool="SatQuery ReportLab Generator",
            status="completed",
            durationMs=0,
            outputSummary="Generated structured JSON, overlay visual, and PDF report",
        )

        result = AnalysisResult(
            id=report_id,
            timestamp=datetime.now(timezone.utc).isoformat(),
            isSampleData=False,
            mode=payload.mode,
            question=payload.question.strip(),
            answer=gemini_out.short_answer,
            shortAnswer=gemini_out.short_answer,
            detailedNarrative=gemini_out.detailed_narrative,
            findings=gemini_out.findings,
            uncertainties=combined_uncertainties,
            confidenceBasis=confidence_basis,
            reportUrl=report_url,
            metrics=_build_metrics(payload, boxes),
            confidence=base_conf,
            lowConfidenceWarning=low_conf_warning,
            agentSummary=AgentExecutionSummary(
                selectedTask=resolved_task,
                taskLabel=TASK_LABELS[resolved_task],
                modelsAndTools=[
                    ENGINE_DISPLAY_NAME,
                    "Rasterio COG/GeoTIFF Clipper",
                    "ReportLab PDF Builder",
                ],
                permittedParameters={
                    "mode": payload.mode,
                    "task": resolved_task,
                    "max_clip_px": settings.max_clip_side_px,
                    "aoi_km2": round(payload.aoi.areaKm2, 4) if payload.aoi else 0.0,
                },
                steps=[*steps, placeholder_step6],
                outputsSummary=AgentOutputsSummary(
                    boundingBoxes=len(boxes),
                    masks=0,
                    changePolygons=0,
                ),
            ),
            boundingBoxes=boxes,
            masks=[],
            changePolygons=[],
            aoiSnapshot=payload.aoi,
            sceneSummary=scene_summary,
        )

        await asyncio.to_thread(generate_pdf_report, result, prepared_images, overlay_png, pdf_path)
        if os.getenv("VERCEL") and pdf_path.is_file():
            pdf_bytes = pdf_path.read_bytes()
            if len(pdf_bytes) <= 2_500_000:
                result.reportUrl = (
                    "data:application/pdf;base64," + base64.b64encode(pdf_bytes).decode("ascii")
                )
        t_pdf_ms = int(round((time.perf_counter() - t0_pdf) * 1000))
        result.agentSummary.steps[-1].durationMs = t_pdf_ms

        return result

    @app.get("/api/v1/reports/{report_filename}")
    def download_report(
        report_filename: str,
        settings: Settings = Depends(resolve_settings),
    ) -> FileResponse:
        if not report_filename.endswith(".pdf"):
            raise HTTPException(status_code=404, detail=f"{ENGINE_DISPLAY_NAME}: Report not found.")
        report_id = report_filename[:-4]
        if not _REPORT_ID_RE.match(report_id):
            raise HTTPException(status_code=400, detail=f"{ENGINE_DISPLAY_NAME}: Invalid report ID.")

        pdf_path = (settings.reports_dir / f"{report_id}.pdf").resolve()
        reports_root = settings.reports_dir.resolve()
        if pdf_path.parent != reports_root or not pdf_path.is_file():
            raise HTTPException(status_code=404, detail=f"{ENGINE_DISPLAY_NAME}: Report not found.")

        return FileResponse(
            path=pdf_path,
            media_type="application/pdf",
            filename=f"satyadristi-report-{report_id}.pdf",
        )

    return app


app = create_app()
