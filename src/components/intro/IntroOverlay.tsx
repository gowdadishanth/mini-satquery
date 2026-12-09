import { useCallback, useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';

interface IntroOverlayProps {
  onFinished: () => void;
}

const VIDEO_SRC = '/intro/satyadristi-intro-16s.mp4';
const MAX_INTRO_SECONDS = 16.0;
const FADE_TAIL_SECONDS = 1.4;

export default function IntroOverlay({ onFinished }: IntroOverlayProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const doneCalledRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  const [ready, setReady] = useState(false);
  const [muted, setMuted] = useState(true);
  const [elapsed, setElapsed] = useState(0);
  const [effectiveDuration, setEffectiveDuration] = useState(MAX_INTRO_SECONDS);
  const [exiting, setExiting] = useState(false);

  const cleanupAndFinish = useCallback(() => {
    if (doneCalledRef.current) return;
    doneCalledRef.current = true;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.removeAttribute('src');
      v.load();
    }
    onFinished();
  }, [onFinished]);

  const triggerSmoothSkip = useCallback(() => {
    if (doneCalledRef.current || exiting) return;
    setExiting(true);
    window.setTimeout(() => {
      cleanupAndFinish();
    }, 520);
  }, [cleanupAndFinish, exiting]);

  // Esc key allows silent keyboard skip without rendering intrusive prompts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') triggerSmoothSkip();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [triggerSmoothSkip]);

  // Force immediate muted autoplay on mount and recover silently if needed
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = true;
    v.defaultMuted = true;
    v.currentTime = 0;

    const tryPlay = () => {
      const p = v.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          // Browser policy fallback: ensure muted and retry on next frame / pointer interaction
          v.muted = true;
        });
      }
    };

    tryPlay();
    const onInteract = () => {
      if (v.paused && !doneCalledRef.current) tryPlay();
    };
    window.addEventListener('pointerdown', onInteract, { once: true });

    return () => {
      window.removeEventListener('pointerdown', onInteract);
      v.pause();
    };
  }, []);

  // 60fps monitor for strict 16.0s cap and smooth crossfade into live map underneath
  useEffect(() => {
    let lastUiSync = 0;

    const tick = () => {
      if (doneCalledRef.current) return;
      const v = videoRef.current;
      const container = containerRef.current;

      if (v) {
        const rawDur =
          v.duration && Number.isFinite(v.duration) && v.duration > 0
            ? Math.min(MAX_INTRO_SECONDS, v.duration)
            : MAX_INTRO_SECONDS;
        const t = v.currentTime;

        if (t >= rawDur) {
          cleanupAndFinish();
          return;
        }

        const remaining = Math.max(0, rawDur - t);
        if (!exiting && container) {
          if (remaining <= FADE_TAIL_SECONDS) {
            const linear = Math.max(0, Math.min(1, remaining / FADE_TAIL_SECONDS));
            // Smooth cubic ease for seamless handoff into the live map
            const easedOpacity = linear * linear * (3 - 2 * linear);
            const zoomScale = 1 + (1 - easedOpacity) * 0.04;
            container.style.opacity = String(easedOpacity);
            v.style.transform = `scale(${zoomScale.toFixed(4)})`;
            container.style.pointerEvents = easedOpacity < 0.08 ? 'none' : 'auto';
          } else {
            container.style.opacity = '1';
            v.style.transform = 'scale(1)';
          }
        }

        const now = performance.now();
        if (now - lastUiSync > 80) {
          lastUiSync = now;
          setElapsed(Math.min(rawDur, t));
          setEffectiveDuration(rawDur);
        }
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [cleanupAndFinish, exiting]);

  const handleToggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    const next = !muted;
    v.muted = next;
    setMuted(next);
  };

  const progressPct =
    effectiveDuration > 0 ? Math.min(100, (elapsed / effectiveDuration) * 100) : 0;

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label="SatyaDristi intro sequence"
      className="fixed inset-0 z-50 overflow-hidden select-none"
      style={{
        backgroundColor: '#060B16',
        opacity: exiting ? 0 : 1,
        transition: exiting ? 'opacity 500ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none',
        pointerEvents: exiting ? 'none' : 'auto',
      }}
    >
      {!ready && (
        <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[#060B16]">
          <div className="text-sm font-semibold tracking-tight text-[#E6EAF2]">
            SatyaDristi
          </div>
          <div className="w-44 h-1 rounded bg-[#121A2B] border border-[#243049] overflow-hidden">
            <div
              className="h-full w-1/2 animate-pulse"
              style={{ backgroundColor: '#3BA7A0' }}
            />
          </div>
        </div>
      )}

      <video
        ref={videoRef}
        src={VIDEO_SRC}
        muted={muted}
        playsInline
        autoPlay
        preload="auto"
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          if (Number.isFinite(v.duration) && v.duration > 0) {
            setEffectiveDuration(Math.min(MAX_INTRO_SECONDS, v.duration));
          }
          void v.play().catch(() => {});
        }}
        onCanPlay={(e) => {
          setReady(true);
          const v = e.currentTarget;
          if (v.paused && !doneCalledRef.current) {
            void v.play().catch(() => {});
          }
        }}
        onEnded={cleanupAndFinish}
        onError={cleanupAndFinish}
        className="h-full w-full object-cover will-change-transform"
        style={{
          transform: exiting ? 'scale(1.04)' : 'scale(1)',
          transition: exiting ? 'transform 500ms ease-out' : 'none',
        }}
      />

      {/* Minimal Top-Left Brand Marker */}
      <div className="pointer-events-none absolute top-4 left-4 z-20 inline-flex items-center gap-2 px-2.5 py-1 rounded border border-[#243049] bg-[#0B1220]/85">
        <span className="w-1.5 h-1.5 rounded-full bg-[#3BA7A0]" />
        <span className="text-xs font-semibold tracking-tight text-[#E6EAF2]">
          SatyaDristi
        </span>
      </div>

      {/* Subtle Audio Mute/Unmute Toggle */}
      <button
        type="button"
        onClick={handleToggleMute}
        aria-label={muted ? 'Unmute intro audio' : 'Mute intro audio'}
        className="absolute top-4 right-4 z-20 h-8 w-8 rounded border border-[#243049] bg-[#121A2B]/85 text-[#E6EAF2] flex items-center justify-center hover:border-[#3BA7A0] transition-colors cursor-pointer"
        title={muted ? 'Unmute audio' : 'Mute audio'}
      >
        {muted ? (
          <VolumeX className="w-3.5 h-3.5" />
        ) : (
          <Volume2 className="w-3.5 h-3.5 text-[#3BA7A0]" />
        )}
      </button>

      {/* Subtle 16s Progress Bar */}
      {ready && (
        <div className="pointer-events-none absolute bottom-5 left-6 right-6 z-20 flex items-center justify-between gap-4">
          <div className="text-[11px] font-mono text-[#A1B0C8]">
            {effectiveDuration - elapsed <= FADE_TAIL_SECONDS
              ? 'Entering live map...'
              : 'SatyaDristi'}
          </div>
          <div className="flex-1 max-w-xs h-1 rounded bg-[#121A2B] border border-[#243049] overflow-hidden">
            <div
              className="h-full"
              style={{
                width: `${progressPct}%`,
                backgroundColor: '#3BA7A0',
              }}
            />
          </div>
          <div className="text-[11px] font-mono text-[#7688A6] tabular-nums">
            {elapsed.toFixed(1)}s / {effectiveDuration.toFixed(1)}s
          </div>
        </div>
      )}
    </div>
  );
}
