import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NormalizedCaptureRect } from '@shared/types';
import { createRequestId, ipcClient } from '@/lib/ipcClient';

export interface SnipperOverlayProps {
  displayId?: number;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

export function SnipperOverlay({ displayId }: SnipperOverlayProps) {
  const [dragging, setDragging] = useState(false);
  const [captured, setCaptured] = useState(false);
  const [startX, setStartX] = useState(0);
  const [startY, setStartY] = useState(0);
  const [currentX, setCurrentX] = useState(0);
  const [currentY, setCurrentY] = useState(0);

  const [activeDisplayId, setActiveDisplayId] = useState<number | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);

  useEffect(() => {
    return ipcClient.onSnipperDisplay?.((id) => {
      if (typeof id === 'number' && Number.isFinite(id)) {
        setActiveDisplayId(id);
      }
    });
  }, []);

  const resolvedDisplayId = useMemo(() => {
    if (activeDisplayId !== null) {
      return activeDisplayId;
    }
    if (typeof displayId === 'number' && Number.isFinite(displayId)) {
      return displayId;
    }
    if (typeof window !== 'undefined') {
      const raw = new URLSearchParams(window.location.search).get('displayId');
      if (raw) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) return parsed;
      }
    }
    return 0;
  }, [activeDisplayId, displayId]);

  const selection = useMemo(() => {
    const x = Math.min(startX, currentX);
    const y = Math.min(startY, currentY);
    const width = Math.abs(currentX - startX);
    const height = Math.abs(currentY - startY);
    return { x, y, width, height };
  }, [currentX, currentY, startX, startY]);

  const releasePointer = useCallback(() => {
    const el = overlayRef.current;
    const pid = activePointerIdRef.current;
    if (el && pid !== null) {
      try {
        if (el.hasPointerCapture?.(pid)) {
          el.releasePointerCapture(pid);
        }
      } catch {
        // ignore
      }
    }
    activePointerIdRef.current = null;
  }, []);

  const cancelSnip = useCallback(() => {
    releasePointer();
    setDragging(false);
    setCaptured(false);
    void ipcClient.closeSnipper();
  }, [releasePointer]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelSnip();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cancelSnip]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
      activePointerIdRef.current = e.pointerId;
    } catch {
      // ignore synthetic events
    }
    setCaptured(false);
    setDragging(true);
    setStartX(e.clientX);
    setCurrentX(e.clientX);
    setStartY(e.clientY);
    setCurrentY(e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setCurrentX(e.clientX);
    setCurrentY(e.clientY);
  };

  const handlePointerUp = async () => {
    if (!dragging) return;
    setDragging(false);
    releasePointer();

    if (selection.width < 12 || selection.height < 12) {
      setCaptured(false);
      await ipcClient.closeSnipper();
      return;
    }

    const viewportW = Math.max(1, window.innerWidth || overlayRef.current?.clientWidth || 1);
    const viewportH = Math.max(1, window.innerHeight || overlayRef.current?.clientHeight || 1);

    const rect: NormalizedCaptureRect = {
      displayId: resolvedDisplayId,
      nx: clamp01(selection.x / viewportW),
      ny: clamp01(selection.y / viewportH),
      nw: clamp01(selection.width / viewportW),
      nh: clamp01(selection.height / viewportH),
    };

    setCaptured(true);
    try {
      await ipcClient.closeSnipper();
      await ipcClient.snapAndSolve({
        requestId: createRequestId('snip'),
        rect,
      });
    } catch {
      setCaptured(false);
    }
  };

  if (captured) return null;

  const badgeNearBottom =
    typeof window !== 'undefined' &&
    selection.y + selection.height > window.innerHeight - 32;

  return (
    <div
      ref={overlayRef}
      data-testid="snipper-overlay"
      aria-label="Region snip overlay"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={() => void handlePointerUp()}
      onPointerCancel={cancelSnip}
      onContextMenu={(e) => {
        e.preventDefault();
        cancelSnip();
      }}
      className="fixed inset-0 bg-black/35 cursor-crosshair select-none touch-none"
    >
      <div className="fixed top-4 left-1/2 -translate-x-1/2 rounded-full border border-white/15 bg-[#0b0d12]/90 px-4 py-1.5 text-[11px] font-mono text-slate-200 pointer-events-none shadow-lg">
        Drag across region to capture &amp; solve · Esc or Right-Click to cancel
      </div>

      {dragging && selection.width > 4 && selection.height > 4 && (
        <div
          data-testid="snipper-selection-box"
          className="fixed border-2 border-emerald-400 bg-emerald-400/10 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)] pointer-events-none"
          style={{
            left: `${selection.x}px`,
            top: `${selection.y}px`,
            width: `${selection.width}px`,
            height: `${selection.height}px`,
          }}
        >
          <span
            className={`absolute left-0 rounded bg-[#0b0d12]/90 px-1.5 py-0.5 text-[10px] font-mono text-emerald-300 ${
              badgeNearBottom ? '-top-6' : '-bottom-6'
            }`}
          >
            {Math.round(selection.width)} × {Math.round(selection.height)}
          </span>
        </div>
      )}
    </div>
  );
}
