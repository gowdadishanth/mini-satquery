import { SlidersHorizontal } from 'lucide-react';

interface SwipePreviewCardProps {
  beforeUrl: string;
  afterUrl: string;
  beforeLabel: string;
  afterLabel: string;
  swipePercent: number;
  onSwipePercentChange: (pct: number) => void;
  onEnableMapSwipe?: () => void;
  mapSwipeEnabled?: boolean;
}

export default function SwipePreviewCard({
  beforeUrl,
  afterUrl,
  beforeLabel,
  afterLabel,
  swipePercent,
  onSwipePercentChange,
  onEnableMapSwipe,
  mapSwipeEnabled,
}: SwipePreviewCardProps) {
  return (
    <div
      className="rounded border p-2.5 space-y-2"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium">
          <SlidersHorizontal
            className="w-3.5 h-3.5"
            style={{ color: 'var(--accent-saffron)' }}
          />
          <span>Before / After Swipe</span>
        </div>
        {onEnableMapSwipe && (
          <button
            type="button"
            onClick={onEnableMapSwipe}
            className="text-[11px] font-medium px-2 py-0.5 rounded border cursor-pointer"
            style={{
              backgroundColor: mapSwipeEnabled
                ? 'var(--accent-saffron-dim)'
                : 'var(--bg-panel)',
              borderColor: mapSwipeEnabled
                ? 'var(--accent-saffron)'
                : 'var(--border-subtle)',
              color: mapSwipeEnabled ? 'var(--accent-saffron)' : 'var(--text-secondary)',
            }}
          >
            {mapSwipeEnabled ? 'Map Swipe On' : 'Swipe on Map'}
          </button>
        )}
      </div>

      <div
        className="relative h-36 w-full rounded overflow-hidden border select-none"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: '#08101d',
        }}
      >
        <img
          src={beforeUrl}
          alt={beforeLabel}
          className="absolute inset-0 w-full h-full object-cover"
        />
        <img
          src={afterUrl}
          alt={afterLabel}
          className="absolute inset-0 w-full h-full object-cover"
          style={{ clipPath: `inset(0 0 0 ${swipePercent}%)` }}
        />
        <div
          className="absolute top-0 bottom-0 w-0.5 pointer-events-none"
          style={{
            left: `${swipePercent}%`,
            backgroundColor: 'var(--accent-saffron)',
          }}
        />
        <span
          className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded text-[10px] font-mono"
          style={{
            backgroundColor: 'rgba(11, 18, 32, 0.85)',
            color: '#E6EAF2',
          }}
        >
          {beforeLabel}
        </span>
        <span
          className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded text-[10px] font-mono"
          style={{
            backgroundColor: 'rgba(11, 18, 32, 0.85)',
            color: '#E6EAF2',
          }}
        >
          {afterLabel}
        </span>
      </div>

      <div className="flex items-center gap-2">
        <span className="text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
          T1
        </span>
        <input
          type="range"
          min={5}
          max={95}
          value={swipePercent}
          aria-label="Before and after swipe position"
          onChange={(e) => onSwipePercentChange(Number(e.target.value))}
          className="flex-1 accent-[#E8913A]"
        />
        <span className="text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
          T2
        </span>
      </div>
    </div>
  );
}
