"""ReportLab PDF report generator matching the sample report structure and section order."""

from __future__ import annotations

import io
import re
from datetime import datetime, timezone
from pathlib import Path
from xml.sax.saxutils import escape

from PIL import Image as PILImage
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.platypus import (
    HRFlowable,
    Image as RLImage,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

from app.config import ENGINE_DISPLAY_NAME, EXPORT_BRAND_NAME
from app.imagery import PreparedImage
from app.schemas import AnalysisResult

_NAVY = colors.HexColor("#1E293B")
_SLATE = colors.HexColor("#475569")
_MUTED = colors.HexColor("#64748B")
_BORDER = colors.HexColor("#CBD5E1")
_BG_LIGHT = colors.HexColor("#F8FAFC")
_BG_LABEL = colors.HexColor("#F1F5F9")
_ACCENT_TEAL = colors.HexColor("#0F766E")


def _strip_ai_wording(text: str) -> str:
    """Ensure standalone 'AI' never appears in generated PDF report copy."""
    return re.sub(r"\bAI\b", "model", text)


def _fit_rl_image(png_bytes: bytes, max_w: float, max_h: float) -> RLImage:
    with PILImage.open(io.BytesIO(png_bytes)) as im:
        w, h = im.size
        jpg_buf = io.BytesIO()
        im.convert("RGB").save(jpg_buf, format="JPEG", quality=95, subsampling=0, optimize=True)
    scale = min(max_w / max(1, w), max_h / max(1, h))
    jpg_buf.seek(0)
    return RLImage(jpg_buf, width=w * scale, height=h * scale)


def generate_pdf_report(
    result: AnalysisResult,
    prepared_images: list[PreparedImage],
    overlay_png: bytes,
    output_path: Path,
) -> Path:
    """Render an A4 PDF matching the attached sample's section order without vendor/model names."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    styles = getSampleStyleSheet()

    title_style = ParagraphStyle(
        "SatQueryTitle",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=19,
        leading=22,
        textColor=_NAVY,
    )
    subtitle_style = ParagraphStyle(
        "SatQuerySubtitle",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=9,
        leading=12,
        textColor=_SLATE,
    )
    meta_right_style = ParagraphStyle(
        "MetaRight",
        parent=styles["Normal"],
        fontName="Courier",
        fontSize=8.5,
        leading=11,
        alignment=2,  # right
        textColor=_SLATE,
    )
    section_heading = ParagraphStyle(
        "SectionHeading",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=10.5,
        leading=14,
        textColor=_NAVY,
        spaceBefore=10,
        spaceAfter=6,
    )
    label_style = ParagraphStyle(
        "CellLabel",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=8.5,
        leading=12,
        textColor=_SLATE,
    )
    body_style = ParagraphStyle(
        "CellBody",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=8.8,
        leading=12.5,
        textColor=_NAVY,
    )
    body_bold = ParagraphStyle(
        "CellBodyBold",
        parent=body_style,
        fontName="Helvetica-Bold",
    )
    caption_style = ParagraphStyle(
        "ImgCaption",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=8,
        leading=10,
        alignment=1,
        textColor=_SLATE,
    )
    bullet_style = ParagraphStyle(
        "FindingBullet",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=8.8,
        leading=12.5,
        leftIndent=12,
        textColor=_NAVY,
        spaceAfter=2,
    )
    uncertainty_style = ParagraphStyle(
        "UncertaintyBox",
        parent=styles["Normal"],
        fontName="Courier",
        fontSize=8.2,
        leading=11.5,
        textColor=_NAVY,
    )
    footer_style = ParagraphStyle(
        "FooterNotice",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=7.5,
        leading=10.5,
        textColor=_MUTED,
    )

    doc = SimpleDocTemplate(
        str(output_path),
        pagesize=A4,
        leftMargin=36,
        rightMargin=36,
        topMargin=32,
        bottomMargin=32,
        title=f"{EXPORT_BRAND_NAME} Report {result.id}",
        author=EXPORT_BRAND_NAME,
    )
    content_w = A4[0] - 72

    try:
        dt = datetime.fromisoformat(result.timestamp.replace("Z", "+00:00"))
        date_str = dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    except Exception:
        date_str = result.timestamp

    story = []

    # 0. Top Header Banner
    header_table = Table(
        [
            [
                [
                    Paragraph("SATYA DRISTI", title_style),
                    Spacer(1, 3),
                    Paragraph("Multimodal Earth Observation Intelligence Platform", subtitle_style),
                ],
                [
                    Paragraph(f"<b>REPORT:</b> {escape(result.id.upper())}", meta_right_style),
                    Paragraph(f"Date: {escape(date_str)}", meta_right_style),
                ],
            ]
        ],
        colWidths=[content_w * 0.62, content_w * 0.38],
    )
    header_table.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    story.append(header_table)
    story.append(HRFlowable(width="100%", thickness=1.5, color=_NAVY, spaceAfter=10))

    # 1. QUERY & EXECUTIVE RESULT
    story.append(Paragraph("QUERY &amp; EXECUTIVE RESULT", section_heading))
    q_table = Table(
        [
            [Paragraph("Query:", label_style), Paragraph(f'"{escape(result.question)}"', body_style)],
            [Paragraph("Task:", label_style), Paragraph(f"<b>{escape(result.agentSummary.taskLabel)}</b>", body_style)],
            [Paragraph("Answer:", label_style), Paragraph(escape(_strip_ai_wording(result.shortAnswer)), body_bold)],
            [Paragraph("Model Narrative:", label_style), Paragraph(escape(_strip_ai_wording(result.detailedNarrative)), body_style)],
        ],
        colWidths=[content_w * 0.18, content_w * 0.82],
    )
    q_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (0, -1), _BG_LIGHT),
                ("GRID", (0, 0), (-1, -1), 0.5, _BORDER),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 7),
                ("RIGHTPADDING", (0, 0), (-1, -1), 7),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story.append(q_table)
    story.append(Spacer(1, 8))

    # 2. OBSERVED VISUAL EVIDENCE
    story.append(Paragraph("OBSERVED VISUAL EVIDENCE", section_heading))
    evidence_cells: list[tuple[bytes, str]] = []
    if result.mode == "before_after" and len(prepared_images) == 2:
        evidence_cells = [
            (prepared_images[0].evidence_png_bytes or prepared_images[0].png_bytes, "Pre-Observation (Baseline)"),
            (prepared_images[1].evidence_png_bytes or prepared_images[1].png_bytes, "Post-Observation (Target)"),
            (overlay_png, "Bi-Temporal Overlay (Approximate)"),
        ]
    elif result.mode == "optical_sar" and len(prepared_images) == 2:
        evidence_cells = [
            (prepared_images[0].evidence_png_bytes or prepared_images[0].png_bytes, "Optical Observation"),
            (prepared_images[1].evidence_png_bytes or prepared_images[1].png_bytes, "SAR Radar Observation"),
            (overlay_png, "Overlay Map (Approximate)"),
        ]
    elif prepared_images:
        evidence_cells = [
            (prepared_images[0].evidence_png_bytes or prepared_images[0].png_bytes, f"AOI Observation ({prepared_images[0].modality.upper()})"),
            (overlay_png, "Spatial Overlay (Approximate)"),
        ]

    if evidence_cells:
        n_cols = len(evidence_cells)
        cell_w = content_w / n_cols
        img_w = cell_w - 10
        img_h = 162
        row_imgs = [_fit_rl_image(img_b, img_w, img_h) for img_b, _ in evidence_cells]
        row_caps = [Paragraph(escape(cap), caption_style) for _, cap in evidence_cells]
        ev_table = Table([row_imgs, row_caps], colWidths=[cell_w] * n_cols)
        ev_table.setStyle(
            TableStyle(
                [
                    ("BOX", (0, 0), (-1, -1), 0.5, _BORDER),
                    ("ALIGN", (0, 0), (-1, -1), "CENTER"),
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("TOPPADDING", (0, 0), (-1, 0), 8),
                    ("BOTTOMPADDING", (0, 0), (-1, 0), 4),
                    ("BOTTOMPADDING", (0, 1), (-1, 1), 6),
                ]
            )
        )
        story.append(ev_table)
        story.append(Spacer(1, 8))

    # 3. OBSERVATIONS & GROUNDED FINDINGS
    story.append(Paragraph("OBSERVATIONS &amp; GROUNDED FINDINGS", section_heading))
    for item in result.findings:
        story.append(Paragraph(f"&bull; {escape(_strip_ai_wording(item))}", bullet_style))

    story.append(Spacer(1, 5))
    raw_uncertainty = " ".join(result.uncertainties) if result.uncertainties else "No additional sensor limitations reported."
    uncertainty_text = _strip_ai_wording(raw_uncertainty)
    unc_box = Table(
        [
            [
                Paragraph(
                    f"<b>Uncertainty &amp; Sensor Limits:</b> {escape(uncertainty_text)}",
                    uncertainty_style,
                )
            ]
        ],
        colWidths=[content_w],
    )
    unc_box.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), _BG_LIGHT),
                ("BOX", (0, 0), (-1, -1), 0.5, _BORDER),
                ("LEFTPADDING", (0, 0), (-1, -1), 8),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ("TOPPADDING", (0, 0), (-1, -1), 6),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
            ]
        )
    )
    story.append(unc_box)
    story.append(Spacer(1, 8))

    # 4. ANALYSIS TELEMETRY & CONFIDENCE
    story.append(Paragraph("ANALYSIS TELEMETRY &amp; CONFIDENCE", section_heading))
    if result.aoiSnapshot:
        aoi_str = "[" + ", ".join(f"{v:.4f}" for v in result.aoiSnapshot.bbox) + "]"
        extent_str = f"{result.aoiSnapshot.areaKm2:.4f} sq km"
    else:
        aoi_str = "Pixel coordinates (non-georeferenced)"
        extent_str = "Not georeferenced"

    total_ms = sum(s.durationMs for s in result.agentSummary.steps)
    conf_pct = round(result.confidence * 100)
    conf_label = f"{conf_pct}% — {_strip_ai_wording(result.confidenceBasis)}"

    telemetry_table = Table(
        [
            [
                Paragraph("<b>Area of Interest (AOI):</b>", label_style),
                Paragraph(escape(aoi_str), body_style),
                Paragraph("<b>Confidence Rating:</b>", label_style),
                Paragraph(escape(conf_label), body_style),
            ],
            [
                Paragraph("<b>Ground Extent:</b>", label_style),
                Paragraph(escape(extent_str), body_style),
                Paragraph("<b>Analysis Engine:</b>", label_style),
                Paragraph(escape(ENGINE_DISPLAY_NAME), body_style),
            ],
            [
                Paragraph("<b>Input Summary:</b>", label_style),
                Paragraph(escape("; ".join(result.sceneSummary)), body_style),
                Paragraph("<b>Total Latency:</b>", label_style),
                Paragraph(f"{total_ms / 1000.0:.2f}s", body_style),
            ],
        ],
        colWidths=[content_w * 0.19, content_w * 0.31, content_w * 0.19, content_w * 0.31],
    )
    telemetry_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (0, -1), _BG_LIGHT),
                ("BACKGROUND", (2, 0), (2, -1), _BG_LIGHT),
                ("GRID", (0, 0), (-1, -1), 0.5, _BORDER),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story.append(telemetry_table)
    story.append(Spacer(1, 8))

    # 5. AUDITABLE EXECUTION TRACE
    story.append(Paragraph("AUDITABLE EXECUTION TRACE", section_heading))
    trace_rows = [
        [
            Paragraph("<b>Stage</b>", body_bold),
            Paragraph("<b>Observable Detail</b>", body_bold),
            Paragraph("<b>Duration</b>", body_bold),
        ]
    ]
    for step in result.agentSummary.steps:
        trace_rows.append(
            [
                Paragraph(escape(step.name), body_style),
                Paragraph(escape(step.outputSummary), body_style),
                Paragraph(f"{step.durationMs / 1000.0:.2f}s", body_style),
            ]
        )

    trace_table = Table(
        trace_rows,
        colWidths=[content_w * 0.25, content_w * 0.61, content_w * 0.14],
    )
    trace_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), _BG_LABEL),
                ("GRID", (0, 0), (-1, -1), 0.5, _BORDER),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    story.append(trace_table)
    story.append(Spacer(1, 10))

    # 6. Notice & Limitations footer
    story.append(
        Paragraph(
            f"<b>Notice &amp; Limitations:</b> This document was generated automatically by the "
            f"{escape(EXPORT_BRAND_NAME)} Earth-Observation intelligence system ({escape(ENGINE_DISPLAY_NAME)}). "
            f"Findings are derived from satellite imagery analysis and represent decision-support telemetry "
            f"rather than definitive cadastral survey determinations.",
            footer_style,
        )
    )

    doc.build(story)
    return output_path
