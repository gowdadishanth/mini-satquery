"""Official Google GenAI SDK wrapper with task prompts, structured schema, timeout & 1 retry."""

from __future__ import annotations

import json
import logging
import time
from typing import Any

from google import genai
from google.genai import errors as genai_errors
from google.genai import types

from app.config import Settings
from app.imagery import PreparedImage
from app.schemas import GeminiEOOutput, InputMode, ResolvedTaskType

logger = logging.getLogger("satquery.gemini")


class GeminiInferenceError(Exception):
    """Sanitized inference failure safe to surface without leaking vendor/model names."""


_TASK_INSTRUCTIONS: dict[ResolvedTaskType, str] = {
    "vqa": (
        "Task: Earth Observation Visual Question Answering (VQA). "
        "Answer the user's question directly from visible features in the clipped satellite imagery. "
        "Return bounding_boxes only if specific localized objects/regions directly support the answer."
    ),
    "captioning": (
        "Task: Scene Captioning & Land Cover Overview. "
        "Summarize the observable land cover classes, spatial layout, and major visible infrastructure. "
        "Do not fabricate area percentages or counts that cannot be visually verified."
    ),
    "grounding": (
        "Task: Text-Guided Object Grounding. "
        "Locate the requested features in the image using approximate [ymin, xmin, ymax, xmax] "
        "coordinates in [0, 1000]. Only return regions that are genuinely visible."
    ),
    "change_vqa": (
        "Task: Bi-Temporal Change Analysis (Before T1 vs After T2). "
        "Compare Image 1 (Before / T1) and Image 2 (After / T2) side-by-side over the same AOI. "
        "Carefully inspect for land clearing, vegetation loss/regrowth, new built-up structures, "
        "bare soil exposure, or water boundary shifts. Distinguish real surface/structural changes "
        "from minor seasonal hue shifts, and return approximate bounding_boxes (category='change') "
        "around each clearly observed changed region."
    ),
    "optical_sar": (
        "Task: Optical + SAR Joint Analysis. "
        "Synthesize observations across Image 1 (Optical) and Image 2 (SAR radar backscatter). "
        "Note radar speckle, cloud penetration benefits, and any temporal gap between sensors."
    ),
}

_SYSTEM_PROMPT = (
    "You are the SatQuery analysis engine for Earth-observation imagery.\n"
    "Rules you MUST obey:\n"
    "1. Base every claim strictly on the supplied imagery and metadata. Never invent metrics, "
    "areas, masks, or sensor details that are not directly observable.\n"
    "2. Express uncertainty honestly whenever cloud cover, haze, SAR speckle, coarse resolution, "
    "or lack of ground truth limits certainty.\n"
    "3. Bounding boxes are always approximate visual localizations (0-1000 normalized to image "
    "dimensions: [ymin, xmin, ymax, xmax]). Leave bounding_boxes empty if localization is irrelevant "
    "or unsupported.\n"
    "4. confidence_level must be qualitative ('high', 'medium', or 'low'), and confidence_basis "
    "must truthfully state why.\n"
    "5. Do not mention vendor or model names in your output, and avoid the standalone term 'AI'."
)


def build_task_prompt(
    task: ResolvedTaskType,
    mode: InputMode,
    question: str,
    images: list[PreparedImage],
    metadata_notes: list[str],
) -> str:
    """Build the task-specific multimodal prompt."""
    img_desc = "\n".join(
        f"- Image {idx + 1} ({img.slot_key} / {img.modality}): {img.source_detail}"
        for idx, img in enumerate(images)
    )
    meta_block = "\n".join(f"- {m}" for m in metadata_notes) if metadata_notes else "- None"
    return (
        f"{_TASK_INSTRUCTIONS[task]}\n\n"
        f"Mode: {mode}\n"
        f"User Question: {question}\n\n"
        f"Supplied Imagery:\n{img_desc}\n\n"
        f"Verified Context Metadata:\n{meta_block}\n\n"
        "Respond strictly matching the required JSON schema."
    )


def _is_retryable_exception(exc: Exception) -> bool:
    if isinstance(exc, TimeoutError):
        return True
    if isinstance(exc, genai_errors.APIError):
        code = getattr(exc, "code", None)
        return code in {408, 429, 500, 502, 503, 504}
    msg = str(exc).lower()
    return any(tok in msg for tok in ("timeout", "timed out", "503", "504", "429", "temporarily"))


def _is_high_demand_error(exc: Exception | None) -> bool:
    if exc is None:
        return False
    if isinstance(exc, genai_errors.APIError):
        if getattr(exc, "code", None) in {429, 503}:
            return True
    msg = str(exc).lower()
    return any(tok in msg for tok in ("503", "429", "high demand", "unavailable", "resource_exhausted"))


def run_gemini_analysis(
    settings: Settings,
    task: ResolvedTaskType,
    mode: InputMode,
    question: str,
    images: list[PreparedImage],
    metadata_notes: list[str],
) -> GeminiEOOutput:
    """Execute one Gemini structured-output call (with at most one retry on transient errors)."""
    if not settings.gemini_api_key:
        raise GeminiInferenceError(
            "SatQuery analysis engine is not configured with an API key on the server."
        )

    logger.info("Dispatching SatQuery analysis using model=%s task=%s", settings.gemini_model, task)

    client = genai.Client(
        api_key=settings.gemini_api_key,
        http_options=types.HttpOptions(
            timeout=int(settings.gemini_timeout_seconds * 1000),
            # Disable hidden multi-attempt SDK retries so we enforce strictly 1 call + 1 retry
            retry_options=types.HttpRetryOptions(attempts=1),
        ),
    )

    prompt_text = build_task_prompt(task, mode, question, images, metadata_notes)
    contents: list[Any] = [
        types.Part.from_bytes(data=img.png_bytes, mime_type="image/png")
        for img in images
    ]
    contents.append(prompt_text)

    config = types.GenerateContentConfig(
        system_instruction=_SYSTEM_PROMPT,
        response_mime_type="application/json",
        response_schema=GeminiEOOutput,
        temperature=0.2,
        automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
    )

    last_exc: Exception | None = None
    for attempt in range(2):  # 1 initial call + at most 1 retry
        model_for_attempt = settings.gemini_model
        if (
            attempt == 1
            and last_exc is not None
            and (_is_high_demand_error(last_exc) or _is_retryable_exception(last_exc))
            and settings.gemini_fallback_model
            and settings.gemini_fallback_model != settings.gemini_model
        ):
            model_for_attempt = settings.gemini_fallback_model
            logger.info("Retrying with fallback model=%s", model_for_attempt)

        try:
            response = client.models.generate_content(
                model=model_for_attempt,
                contents=contents,
                config=config,
            )
            parsed = getattr(response, "parsed", None)
            if isinstance(parsed, GeminiEOOutput):
                return parsed
            raw_text = getattr(response, "text", None)
            if isinstance(raw_text, str) and raw_text.strip():
                return GeminiEOOutput.model_validate(json.loads(raw_text))
            raise GeminiInferenceError(
                "SatQuery analysis engine returned an empty or unreadable structured response."
            )
        except GeminiInferenceError:
            raise
        except Exception as exc:
            last_exc = exc
            logger.warning(
                "Model call attempt %d failed (%s): %s",
                attempt + 1,
                model_for_attempt,
                exc,
            )
            if attempt == 0 and _is_retryable_exception(exc):
                time.sleep(1.0)
                continue
            break

    logger.error("SatQuery inference failed after retries: %s", last_exc)
    if _is_high_demand_error(last_exc):
        raise GeminiInferenceError(
            "SatQuery analysis engine is temporarily experiencing high upstream demand. "
            "Please wait a few seconds and click Retry."
        )
    raise GeminiInferenceError(
        "SatQuery analysis engine could not complete imagery inference within timeout/retry limits."
    )
