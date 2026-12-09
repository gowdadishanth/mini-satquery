"""Pydantic schemas matching src/types/satquery.ts and Gemini structured output."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

InputMode = Literal["single", "optical_sar", "before_after"]
SensorModality = Literal["optical", "sar"]
AnalysisTaskType = Literal[
    "auto",
    "vqa",
    "captioning",
    "grounding",
    "change_vqa",
    "optical_sar",
]
ResolvedTaskType = Literal[
    "vqa",
    "captioning",
    "grounding",
    "change_vqa",
    "optical_sar",
]


class AOIGeometry(BaseModel):
    bbox: list[float] = Field(..., min_length=4, max_length=4)
    polygon: dict[str, Any]
    areaKm2: float
    centroid: list[float] = Field(..., min_length=2, max_length=2)
    label: str | None = None
    exceedsLimit: bool = False
    belowMinLimit: bool = False


class StacAsset(BaseModel):
    href: str
    type: str | None = None


class SentinelScene(BaseModel):
    id: str
    collection: Literal["sentinel-2-l2a", "sentinel-1-grd"]
    modality: SensorModality
    datetime: str
    platform: str
    cloudCover: float | None = None
    polarizations: list[str] | None = None
    orbitState: str | None = None
    epsg: int | None = None
    bbox: list[float] = Field(..., min_length=4, max_length=4)
    geometry: dict[str, Any]
    thumbnailUrl: str | None = None
    previewUrl: str | None = None
    stacSelfUrl: str | None = None
    assets: dict[str, StacAsset] | None = None


class ImageDimensions(BaseModel):
    width: int
    height: int


class ManualUploadedScene(BaseModel):
    id: str
    fileName: str
    fileSizeBytes: int
    mimeType: str
    extension: str
    formatKind: Literal["geotiff", "benchmark_raster", "unsupported"]
    modality: SensorModality
    acquisitionDate: str
    previewUrl: str | None = None
    canBrowserPreview: bool = False
    previewNotice: str | None = None
    dimensions: ImageDimensions | None = None
    hasTiffHeader: bool | None = None
    benchmarkModeApproved: bool = False
    bbox: list[float] | None = None


class SceneInputSlot(BaseModel):
    slotKey: Literal["primary", "optical", "sar", "before", "after"]
    label: str
    source: Literal["catalogue", "upload"]
    scene: SentinelScene | None = None
    upload: ManualUploadedScene | None = None


class CompatibilityCheckItem(BaseModel):
    id: Literal[
        "count",
        "modality",
        "format",
        "metadata",
        "same_area",
        "coregistration",
        "dates",
    ]
    label: str
    status: Literal["pass", "fail", "needs_backend_verification"]
    detail: str
    howToFix: str | None = None


class CompatibilityReport(BaseModel):
    overall: Literal["pass", "fail", "needs_backend_verification"]
    canRun: bool
    checks: list[CompatibilityCheckItem] = Field(default_factory=list)


class AnalysisRequestPayload(BaseModel):
    mode: InputMode
    task: AnalysisTaskType
    question: str
    aoi: AOIGeometry | None = None
    inputs: list[SceneInputSlot]
    compatibility: CompatibilityReport | None = None


class AgentStepSummary(BaseModel):
    id: str
    name: str
    tool: str
    status: Literal["completed", "skipped", "warning"]
    durationMs: int
    outputSummary: str


class AgentOutputsSummary(BaseModel):
    boundingBoxes: int
    masks: int
    changePolygons: int


class AgentExecutionSummary(BaseModel):
    selectedTask: ResolvedTaskType
    taskLabel: str
    modelsAndTools: list[str]
    permittedParameters: dict[str, str | int | float | bool]
    steps: list[AgentStepSummary]
    outputsSummary: AgentOutputsSummary


class ResultBoundingBox(BaseModel):
    id: str
    label: str
    category: Literal["water", "built_up", "vegetation", "infrastructure", "change"]
    confidence: float
    bbox: list[float] = Field(..., min_length=4, max_length=4)
    areaKm2: float


class ResultMaskFeature(BaseModel):
    id: str
    label: str
    category: Literal["water", "built_up", "vegetation", "agriculture", "barren"]
    confidence: float
    areaKm2: float
    coveragePct: float
    geometry: dict[str, Any]


class ResultChangePolygon(BaseModel):
    id: str
    label: str
    changeType: Literal["expansion", "loss", "seasonal_shift"]
    confidence: float
    areaKm2: float
    summary: str
    geometry: dict[str, Any]


class AnalysisMetric(BaseModel):
    label: str
    value: str
    delta: str | None = None
    isWarning: bool | None = None


class AnalysisResult(BaseModel):
    id: str
    timestamp: str
    isSampleData: bool = False
    mode: InputMode
    question: str
    answer: str
    shortAnswer: str
    detailedNarrative: str
    findings: list[str]
    uncertainties: list[str]
    confidenceBasis: str
    reportUrl: str
    metrics: list[AnalysisMetric]
    confidence: float
    lowConfidenceWarning: str | None = None
    agentSummary: AgentExecutionSummary
    boundingBoxes: list[ResultBoundingBox]
    masks: list[ResultMaskFeature]
    changePolygons: list[ResultChangePolygon]
    aoiSnapshot: AOIGeometry | None = None
    sceneSummary: list[str]


class GeminiBoundingBox(BaseModel):
    """Normalized [0..1000] image bounding box returned by Gemini."""

    label: str = Field(..., description="Short descriptive region label without fabricating precision.")
    category: Literal["water", "built_up", "vegetation", "infrastructure", "change"]
    ymin: int = Field(..., ge=0, le=1000)
    xmin: int = Field(..., ge=0, le=1000)
    ymax: int = Field(..., ge=0, le=1000)
    xmax: int = Field(..., ge=0, le=1000)


class GeminiEOOutput(BaseModel):
    """Structured JSON output schema enforced on the Gemini API call."""

    short_answer: str = Field(..., description="Concise direct answer (1-3 sentences).")
    detailed_narrative: str = Field(
        ...,
        description="Detailed narrative grounded strictly in observed imagery features.",
    )
    findings: list[str] = Field(
        ...,
        description="Bullet-ready factual observations directly supported by the imagery.",
    )
    uncertainties: list[str] = Field(
        ...,
        description="Sensor limitations, cloud/speckle ambiguity, resolution limits, and unverified details.",
    )
    bounding_boxes: list[GeminiBoundingBox] = Field(
        default_factory=list,
        description=(
            "Approximate [ymin, xmin, ymax, xmax] (0-1000) regions only when relevant and "
            "visually identifiable; empty list if localization is not requested or unreliable."
        ),
    )
    confidence_level: Literal["high", "medium", "low"] = Field(
        ...,
        description="Qualitative confidence rating grounded in imagery clarity and task fit.",
    )
    confidence_basis: str = Field(
        ...,
        description="Truthful explanation of what supports or limits the qualitative confidence.",
    )
