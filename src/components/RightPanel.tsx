import { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  Download,
  FileJson,
  FileText,
  History,
  Loader2,
  Play,
  ServerOff,
  X,
} from 'lucide-react';
import type {
  AnalysisResponse,
  AnalysisResult,
  AnalysisTaskType,
  InputMode,
  WorkflowStep,
} from '@/types/satquery';
import {
  SUGGESTED_QUESTIONS,
  downloadBackendReportPdf,
  downloadReportPdf,
  downloadTextFile,
  formatReportMarkdown,
} from '@/services/api';
import type { OverlayVisibility } from './MapCanvas';

interface RightPanelProps {
  activeStep: WorkflowStep;
  onSelectStep: (step: WorkflowStep) => void;
  mode: InputMode;
  onChangeMode: (mode: InputMode) => void;
  task: AnalysisTaskType;
  onChangeTask: (task: AnalysisTaskType) => void;
  question: string;
  onChangeQuestion: (q: string) => void;
  running: boolean;
  lastResponse: AnalysisResponse | null;
  activeResult: AnalysisResult | null;
  history: AnalysisResult[];
  onRunAnalysis: () => void;
  onViewDemoResult: (simulateLowConfidence: boolean) => void;
  onSelectHistoryItem: (item: AnalysisResult) => void;
  overlays: OverlayVisibility;
  onToggleOverlay: (key: keyof OverlayVisibility) => void;
  onCloseMobile?: () => void;
}

const TASK_OPTIONS: Array<{ value: AnalysisTaskType; label: string }> = [
  { value: 'auto', label: 'Auto-detect from question & mode' },
  { value: 'vqa', label: 'Visual Question Answering (VQA)' },
  { value: 'captioning', label: 'Scene Captioning' },
  { value: 'grounding', label: 'Text-Guided Grounding' },
  { value: 'change_vqa', label: 'Change Description / VQA' },
  { value: 'optical_sar', label: 'Optical + SAR Joint Analysis' },
];

export default function RightPanel({
  activeStep,
  onSelectStep,
  mode,
  onChangeMode,
  task,
  onChangeTask,
  question,
  onChangeQuestion,
  running,
  lastResponse,
  activeResult,
  history,
  onRunAnalysis,
  onViewDemoResult,
  onSelectHistoryItem,
  overlays,
  onToggleOverlay,
  onCloseMobile,
}: RightPanelProps) {
  const [tab, setTab] = useState<'results' | 'history'>('results');
  const [simulateLowConfidence, setSimulateLowConfidence] = useState(false);

  const handleRunClick = () => {
    setTab('results');
    onRunAnalysis();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      handleRunClick();
    }
  };

  const [pdfError, setPdfError] = useState<string | null>(null);

  const handleExportJson = () => {
    if (!activeResult) return;
    downloadTextFile(
      `satquery-report-${activeResult.id}.json`,
      JSON.stringify(activeResult, null, 2),
      'application/json',
    );
  };

  const handleExportMarkdown = () => {
    if (!activeResult) return;
    downloadTextFile(
      `satquery-report-${activeResult.id}.md`,
      formatReportMarkdown(activeResult),
      'text/markdown',
    );
  };

  const handleExportPdf = async () => {
    if (!activeResult) return;
    setPdfError(null);
    if (activeResult.reportUrl) {
      try {
        await downloadBackendReportPdf(activeResult.reportUrl, activeResult.id);
      } catch (err) {
        setPdfError(err instanceof Error ? err.message : 'Unable to download PDF report.');
      }
      return;
    }
    downloadReportPdf(activeResult);
  };

  const isLowConfidence = activeResult ? activeResult.confidence < 0.65 : false;

  return (
    <aside
      aria-label="Question, agent summary, and analysis results"
      className="h-full w-full flex flex-col border-l overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-panel)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div
        className="h-10 shrink-0 px-3 flex items-center justify-between border-b"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <span
          className="text-xs font-semibold tracking-wide uppercase font-mono"
          style={{ color: 'var(--text-secondary)' }}
        >
          4–5 · Query &amp; Results
        </span>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close analysis panel"
            className="lg:hidden p-1 rounded cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto sq-scroll p-3 space-y-4">
        {/* STEP 4: QUESTION & TASK */}
        <section
          aria-labelledby="step-4-heading"
          className="rounded border p-3 space-y-3"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor:
              activeStep === 4 ? 'var(--accent-teal)' : 'var(--border-subtle)',
          }}
          onClick={() => activeStep !== 4 && activeStep !== 5 && onSelectStep(4)}
        >
          <div className="flex items-center justify-between">
            <h2
              id="step-4-heading"
              className="text-xs font-semibold flex items-center gap-2"
            >
              <span
                className="w-5 h-5 rounded-full text-[11px] font-mono flex items-center justify-center"
                style={{
                  backgroundColor: question.trim()
                    ? 'var(--accent-teal)'
                    : 'var(--accent-teal-dim)',
                  color: question.trim() ? '#0B1220' : 'var(--accent-teal)',
                }}
              >
                4
              </span>
              <span>Ask a Question</span>
            </h2>
            <span
              className="text-[10px] font-mono"
              style={{ color: 'var(--text-muted)' }}
            >
              Ctrl+Enter
            </span>
          </div>

          <div>
            <label
              htmlFor="task-select"
              className="text-[11px] block mb-1"
              style={{ color: 'var(--text-muted)' }}
            >
              Analysis Task
            </label>
            <select
              id="task-select"
              value={task}
              onChange={(e) => onChangeTask(e.target.value as AnalysisTaskType)}
              className="w-full h-8 px-2 rounded border text-xs"
              style={{
                backgroundColor: 'var(--bg-panel)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              {TASK_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="question-textarea"
              className="text-[11px] block mb-1"
              style={{ color: 'var(--text-muted)' }}
            >
              Plain-language satellite query
            </label>
            <textarea
              id="question-textarea"
              rows={3}
              value={question}
              onChange={(e) => onChangeQuestion(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Ask about land cover, water bodies, urban expansion, or changes across dates..."
              className="w-full p-2.5 rounded border text-xs leading-relaxed resize-none"
              style={{
                backgroundColor: 'var(--bg-panel)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          <div className="space-y-1.5">
            <div
              className="text-[11px] font-medium"
              style={{ color: 'var(--text-muted)' }}
            >
              Suggested questions
            </div>
            <div className="flex flex-col gap-1">
              {SUGGESTED_QUESTIONS.map((sq) => {
                const isSelected = question === sq.text;
                const modeMatches = sq.recommendedMode === mode;
                return (
                  <button
                    key={sq.text}
                    type="button"
                    onClick={() => {
                      onChangeQuestion(sq.text);
                      onChangeTask(sq.task);
                      if (!modeMatches) {
                        onChangeMode(sq.recommendedMode);
                      }
                    }}
                    className="text-left px-2.5 py-1.5 rounded border text-[11px] leading-snug transition-colors cursor-pointer flex items-center justify-between gap-2"
                    style={{
                      backgroundColor: isSelected
                        ? 'var(--accent-teal-dim)'
                        : 'var(--bg-panel)',
                      borderColor: isSelected
                        ? 'var(--accent-teal)'
                        : 'var(--border-subtle)',
                      color: isSelected
                        ? 'var(--text-primary)'
                        : 'var(--text-secondary)',
                    }}
                  >
                    <span>{sq.text}</span>
                    <span
                      className="text-[9px] font-mono uppercase shrink-0 px-1 py-0.5 rounded"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      {sq.recommendedMode === 'single'
                        ? 'Single'
                        : sq.recommendedMode === 'optical_sar'
                          ? 'Opt+SAR'
                          : 'T1/T2'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Primary Run + Separate Sample Demo Result Button */}
          <div className="space-y-2 pt-1">
            <button
              type="button"
              disabled={running || !question.trim()}
              onClick={handleRunClick}
              className="w-full h-9 px-3 rounded text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
              style={{
                backgroundColor: 'var(--accent-teal)',
                color: '#0B1220',
              }}
            >
              {running ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Running Analysis...</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  <span>Run Analysis</span>
                </>
              )}
            </button>
          </div>
        </section>

        {/* STEP 5: AGENT EXECUTION SUMMARY, RESULTS & HISTORY */}
        <section
          aria-labelledby="step-5-heading"
          className="rounded border p-3 space-y-3"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor:
              activeStep === 5 ? 'var(--accent-teal)' : 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center justify-between">
            <h2
              id="step-5-heading"
              className="text-xs font-semibold flex items-center gap-2"
            >
              <span
                className="w-5 h-5 rounded-full text-[11px] font-mono flex items-center justify-center"
                style={{
                  backgroundColor: activeResult
                    ? 'var(--accent-teal)'
                    : 'var(--accent-teal-dim)',
                  color: activeResult ? '#0B1220' : 'var(--accent-teal)',
                }}
              >
                5
              </span>
              <span>Agent &amp; Results</span>
            </h2>

            <div
              className="flex rounded border p-0.5 text-[11px]"
              style={{
                backgroundColor: 'var(--bg-panel)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <button
                type="button"
                onClick={() => setTab('results')}
                className="px-2 py-0.5 rounded font-medium cursor-pointer"
                style={{
                  backgroundColor:
                    tab === 'results' ? 'var(--accent-teal-dim)' : 'transparent',
                  color: tab === 'results' ? 'var(--accent-teal)' : 'var(--text-muted)',
                }}
              >
                Output
              </button>
              <button
                type="button"
                onClick={() => setTab('history')}
                className="px-2 py-0.5 rounded font-medium flex items-center gap-1 cursor-pointer"
                style={{
                  backgroundColor:
                    tab === 'history' ? 'var(--accent-teal-dim)' : 'transparent',
                  color: tab === 'history' ? 'var(--accent-teal)' : 'var(--text-muted)',
                }}
              >
                <History className="w-3 h-3" />
                <span>{history.length}</span>
              </button>
            </div>
          </div>

          {tab === 'history' ? (
            history.length === 0 ? (
              <div
                className="rounded border p-4 text-center text-xs"
                style={{
                  backgroundColor: 'var(--bg-panel)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-muted)',
                }}
              >
                No past analyses yet. Run a query or load a sample result to populate history.
              </div>
            ) : (
              <ul className="space-y-1.5">
                {history.map((item) => {
                  const isCurrent = activeResult?.id === item.id;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => {
                          onSelectHistoryItem(item);
                          setTab('results');
                        }}
                        className="w-full text-left rounded border p-2.5 space-y-1 cursor-pointer"
                        style={{
                          backgroundColor: isCurrent
                            ? 'var(--accent-teal-dim)'
                            : 'var(--bg-panel)',
                          borderColor: isCurrent
                            ? 'var(--accent-teal)'
                            : 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                          <span style={{ color: 'var(--text-muted)' }}>
                            {new Date(item.timestamp).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}{' '}
                            · {item.agentSummary.selectedTask}
                          </span>
                          {item.isSampleData && (
                            <span style={{ color: 'var(--accent-saffron)' }}>
                              SAMPLE DATA
                            </span>
                          )}
                        </div>
                        <div className="text-xs font-medium line-clamp-2">
                          {item.question}
                        </div>
                        <div
                          className="text-[10px] font-mono"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          Confidence: {Math.round(item.confidence * 100)}%
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )
          ) : (
            <div className="space-y-3">
              {/* Backend not connected / API error banner from runAnalysis() */}
              {lastResponse && lastResponse.status === 'backend_not_connected' && (
                <div
                  role="status"
                  className="rounded border p-3 space-y-2"
                  style={{
                    backgroundColor: 'var(--bg-panel)',
                    borderColor: 'var(--accent-saffron)',
                  }}
                >
                  <div
                    className="flex items-center gap-2 text-xs font-semibold"
                    style={{ color: 'var(--accent-saffron)' }}
                  >
                    <ServerOff className="w-4 h-4 shrink-0" />
                    <span>{lastResponse.message}</span>
                  </div>
                  <p
                    className="text-[11px] leading-relaxed"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <code className="font-mono">runAnalysis()</code> is wired to{' '}
                    <code className="font-mono">POST {lastResponse.endpoint}</code> in{' '}
                    <code className="font-mono">src/services/api.ts</code>. Configure{' '}
                    <code className="font-mono">VITE_SATQUERY_API_URL</code> to connect your
                    inference backend, or preview the results layout with Sample data.
                  </p>
                  <div className="flex items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={handleRunClick}
                      className="h-7 px-2.5 rounded border text-[11px] font-medium cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      Retry
                    </button>
                    <button
                      type="button"
                      onClick={() => onViewDemoResult(simulateLowConfidence)}
                      className="h-7 px-2.5 rounded border text-[11px] font-medium cursor-pointer"
                      style={{
                        backgroundColor: 'var(--accent-saffron-dim)',
                        borderColor: 'var(--accent-saffron)',
                        color: 'var(--accent-saffron)',
                      }}
                    >
                      View demo result (Sample data)
                    </button>
                  </div>
                </div>
              )}

              {lastResponse && lastResponse.status === 'error' && (
                <div
                  role="alert"
                  className="rounded border p-3 space-y-2"
                  style={{
                    backgroundColor: 'var(--status-error-dim)',
                    borderColor: 'var(--status-error)',
                  }}
                >
                  <div
                    className="flex items-center gap-2 text-xs font-semibold"
                    style={{ color: 'var(--status-error)' }}
                  >
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>Analysis request failed</span>
                  </div>
                  <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    {lastResponse.message}
                  </p>
                  <button
                    type="button"
                    onClick={handleRunClick}
                    className="h-7 px-2.5 rounded border text-[11px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-panel)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    Retry
                  </button>
                </div>
              )}

              {/* Empty state when no result loaded */}
              {!activeResult ? (
                <div
                  className="rounded border p-4 text-center space-y-1.5"
                  style={{
                    backgroundColor: 'var(--bg-panel)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <Cpu
                    className="w-5 h-5 mx-auto"
                    style={{ color: 'var(--text-muted)' }}
                  />
                  <div className="text-xs font-medium">No analysis output yet</div>
                  <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Select imagery and run an analysis, or click{' '}
                    <strong>View demo result (Sample data)</strong> to inspect text answers,
                    bounding boxes, masks, and change maps.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {/* Explicit Sample Data Banner */}
                  {activeResult.isSampleData && (
                    <div
                      className="rounded border px-2.5 py-1.5 flex items-center justify-between text-[11px] font-mono"
                      style={{
                        backgroundColor: 'var(--accent-saffron-dim)',
                        borderColor: 'var(--accent-saffron)',
                        color: 'var(--accent-saffron)',
                      }}
                    >
                      <span className="font-semibold">SAMPLE DATA · DEMO PREVIEW</span>
                      <span>Not live inference</span>
                    </div>
                  )}

                  {/* Low confidence alert */}
                  {(isLowConfidence || activeResult.lowConfidenceWarning) && (
                    <div
                      role="alert"
                      className="rounded border p-2.5 flex items-start gap-2 text-[11px]"
                      style={{
                        backgroundColor: 'var(--accent-saffron-dim)',
                        borderColor: 'var(--accent-saffron)',
                        color: 'var(--accent-saffron)',
                      }}
                    >
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>
                        {activeResult.lowConfidenceWarning ||
                          'Low confidence score detected. Verify imagery cloud cover and spatial alignment before operational use.'}
                      </span>
                    </div>
                  )}

                  {/* Answer Card */}
                  <div
                    className="rounded border p-3 space-y-2.5"
                    style={{
                      backgroundColor: 'var(--bg-panel)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="text-[10px] font-mono uppercase tracking-wider"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        Answer
                      </span>
                      <div className="flex items-center gap-1.5 text-[11px] font-mono">
                        <span style={{ color: 'var(--text-muted)' }}>Confidence</span>
                        <span
                          className="font-semibold"
                          style={{
                            color: isLowConfidence
                              ? 'var(--accent-saffron)'
                              : 'var(--accent-teal)',
                          }}
                        >
                          {Math.round(activeResult.confidence * 100)}%
                        </span>
                      </div>
                    </div>

                    {/* Confidence bar */}
                    <div
                      className="h-1.5 w-full rounded overflow-hidden"
                      style={{ backgroundColor: 'var(--bg-surface)' }}
                    >
                      <div
                        className="h-full rounded transition-all"
                        style={{
                          width: `${Math.round(activeResult.confidence * 100)}%`,
                          backgroundColor: isLowConfidence
                            ? 'var(--accent-saffron)'
                            : 'var(--accent-teal)',
                        }}
                      />
                    </div>

                    <p
                      className="text-xs leading-relaxed"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {activeResult.shortAnswer || activeResult.answer}
                    </p>

                    {activeResult.confidenceBasis && (
                      <div
                        className="text-[11px] leading-snug rounded border px-2 py-1.5"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <span className="font-mono uppercase text-[10px] mr-1.5" style={{ color: 'var(--text-muted)' }}>
                          Confidence basis:
                        </span>
                        {activeResult.confidenceBasis}
                      </div>
                    )}

                    {activeResult.detailedNarrative && (
                      <div className="space-y-1 pt-1">
                        <div
                          className="text-[10px] font-mono uppercase tracking-wider"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          Detailed Narrative
                        </div>
                        <p
                          className="text-xs leading-relaxed whitespace-pre-line"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {activeResult.detailedNarrative}
                        </p>
                      </div>
                    )}

                    {activeResult.findings && activeResult.findings.length > 0 && (
                      <div className="space-y-1 pt-1">
                        <div
                          className="text-[10px] font-mono uppercase tracking-wider"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          Findings
                        </div>
                        <ul
                          className="list-disc pl-4 space-y-0.5 text-xs leading-relaxed"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {activeResult.findings.map((finding, idx) => (
                            <li key={idx}>{finding}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {activeResult.uncertainties && activeResult.uncertainties.length > 0 && (
                      <div
                        className="rounded border p-2 space-y-1"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div
                          className="text-[10px] font-mono uppercase tracking-wider"
                          style={{ color: 'var(--accent-saffron)' }}
                        >
                          Uncertainties &amp; Sensor Limits
                        </div>
                        <ul
                          className="list-disc pl-4 space-y-0.5 text-[11px] leading-relaxed"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {activeResult.uncertainties.map((item, idx) => (
                            <li key={idx}>{item}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {/* Metrics */}
                    <div className="grid grid-cols-3 gap-1.5 pt-1">
                      {activeResult.metrics.map((m) => (
                        <div
                          key={m.label}
                          className="rounded border p-2"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: m.isWarning
                              ? 'var(--accent-saffron)'
                              : 'var(--border-subtle)',
                          }}
                        >
                          <div
                            className="text-[10px] truncate"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {m.label}
                          </div>
                          <div
                            className="text-xs font-mono font-semibold mt-0.5"
                            style={{
                              color: m.isWarning
                                ? 'var(--accent-saffron)'
                                : 'var(--text-primary)',
                            }}
                          >
                            {m.value}
                          </div>
                          {m.delta && (
                            <div
                              className="text-[10px] font-mono"
                              style={{
                                color: m.isWarning
                                  ? 'var(--accent-saffron)'
                                  : 'var(--accent-teal)',
                              }}
                            >
                              {m.delta}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Spatial Overlays Control Card */}
                  <div
                    className="rounded border p-2.5 space-y-2"
                    style={{
                      backgroundColor: 'var(--bg-panel)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div
                      className="text-[10px] font-mono uppercase tracking-wider"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Map Overlays
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        onClick={() => onToggleOverlay('boundingBoxes')}
                        className="py-1.5 px-2 rounded border text-[11px] font-medium cursor-pointer"
                        style={{
                          backgroundColor: overlays.boundingBoxes
                            ? 'var(--accent-teal-dim)'
                            : 'var(--bg-surface)',
                          borderColor: overlays.boundingBoxes
                            ? 'var(--accent-teal)'
                            : 'var(--border-subtle)',
                          color: overlays.boundingBoxes
                            ? 'var(--accent-teal)'
                            : 'var(--text-muted)',
                        }}
                      >
                        Boxes ({activeResult.boundingBoxes.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleOverlay('masks')}
                        className="py-1.5 px-2 rounded border text-[11px] font-medium cursor-pointer"
                        style={{
                          backgroundColor: overlays.masks
                            ? 'var(--accent-teal-dim)'
                            : 'var(--bg-surface)',
                          borderColor: overlays.masks
                            ? 'var(--accent-teal)'
                            : 'var(--border-subtle)',
                          color: overlays.masks
                            ? 'var(--accent-teal)'
                            : 'var(--text-muted)',
                        }}
                      >
                        Masks ({activeResult.masks.length})
                      </button>
                      <button
                        type="button"
                        disabled={activeResult.changePolygons.length === 0}
                        onClick={() => onToggleOverlay('changeMap')}
                        className="py-1.5 px-2 rounded border text-[11px] font-medium cursor-pointer disabled:opacity-40"
                        style={{
                          backgroundColor:
                            overlays.changeMap && activeResult.changePolygons.length > 0
                              ? 'var(--accent-saffron-dim)'
                              : 'var(--bg-surface)',
                          borderColor:
                            overlays.changeMap && activeResult.changePolygons.length > 0
                              ? 'var(--accent-saffron)'
                              : 'var(--border-subtle)',
                          color:
                            overlays.changeMap && activeResult.changePolygons.length > 0
                              ? 'var(--accent-saffron)'
                              : 'var(--text-muted)',
                        }}
                      >
                        Change ({activeResult.changePolygons.length})
                      </button>
                    </div>
                  </div>

                  {/* Structured Agent Execution Summary (no internal reasoning text) */}
                  <div
                    className="rounded border p-2.5 space-y-2.5"
                    style={{
                      backgroundColor: 'var(--bg-panel)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className="text-[10px] font-mono uppercase tracking-wider"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        Agent Execution Summary
                      </span>
                      <span
                        className="text-[10px] font-mono px-1.5 py-0.5 rounded"
                        style={{
                          backgroundColor: 'var(--accent-teal-dim)',
                          color: 'var(--accent-teal)',
                        }}
                      >
                        {activeResult.agentSummary.taskLabel}
                      </span>
                    </div>

                    {/* Models & Tools */}
                    <div className="space-y-1">
                      <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        Models &amp; Tools
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {activeResult.agentSummary.modelsAndTools.map((tool) => (
                          <span
                            key={tool}
                            className="px-1.5 py-0.5 rounded border text-[10px] font-mono"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            {tool}
                          </span>
                        ))}
                      </div>
                    </div>

                    {/* Permitted Parameters */}
                    <div className="space-y-1">
                      <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        Permitted Parameters
                      </div>
                      <div
                        className="rounded border p-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[10px] font-mono"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        {Object.entries(activeResult.agentSummary.permittedParameters).map(
                          ([k, v]) => (
                            <div key={k} className="flex justify-between gap-1 truncate">
                              <span style={{ color: 'var(--text-muted)' }}>{k}:</span>
                              <span style={{ color: 'var(--text-primary)' }}>
                                {String(v)}
                              </span>
                            </div>
                          ),
                        )}
                      </div>
                    </div>

                    {/* Pipeline Step Status */}
                    <ol className="space-y-1.5">
                      {activeResult.agentSummary.steps.map((step) => (
                        <li
                          key={step.id}
                          className="rounded border p-2 text-[11px] space-y-0.5"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium flex items-center gap-1.5">
                              {step.status === 'warning' ? (
                                <AlertTriangle
                                  className="w-3 h-3 shrink-0"
                                  style={{ color: 'var(--accent-saffron)' }}
                                />
                              ) : (
                                <CheckCircle2
                                  className="w-3 h-3 shrink-0"
                                  style={{ color: 'var(--accent-teal)' }}
                                />
                              )}
                              <span>{step.name}</span>
                            </span>
                            <span
                              className="text-[10px] font-mono flex items-center gap-1 shrink-0"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              <Clock className="w-2.5 h-2.5" />
                              {step.durationMs}ms
                            </span>
                          </div>
                          <div
                            className="pl-4.5 text-[10px]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            <span className="font-mono">{step.tool}</span> —{' '}
                            {step.outputSummary}
                          </div>
                        </li>
                      ))}
                    </ol>
                  </div>

                  {/* Downloadable Reports */}
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => void handleExportPdf()}
                      className="w-full h-9 px-3 rounded text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors"
                      style={{
                        backgroundColor: 'var(--accent-teal)',
                        color: '#0B1220',
                      }}
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download PDF Report</span>
                    </button>
                    {pdfError && (
                      <p className="text-[11px]" style={{ color: 'var(--status-error)' }}>
                        {pdfError}
                      </p>
                    )}
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={handleExportMarkdown}
                        className="h-8 px-2.5 rounded border text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                        style={{
                          backgroundColor: 'var(--bg-panel)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <FileText className="w-3.5 h-3.5" style={{ color: 'var(--accent-teal)' }} />
                        <span>Report (.md)</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleExportJson}
                        className="h-8 px-2.5 rounded border text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                        style={{
                          backgroundColor: 'var(--bg-panel)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <FileJson className="w-3.5 h-3.5" style={{ color: 'var(--accent-teal)' }} />
                        <span>Export JSON</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
