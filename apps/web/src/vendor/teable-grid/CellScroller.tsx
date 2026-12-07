import type { ForwardRefRenderFunction, MutableRefObject } from 'react';
import { forwardRef, useCallback, useImperativeHandle, useRef, useState } from 'react';
import { GRID_DEFAULT } from './configs';
import { useEventListener } from './hooks';
import type { IActiveCellBound } from './interface';
import { getWheelDelta } from './utils/utils';

export interface CellScrollerProps {
  containerRef: MutableRefObject<HTMLDivElement | null>;
  style?: React.CSSProperties;
  scrollEnable?: boolean;
  activeCellBound: IActiveCellBound;
  setCellScrollTop: React.Dispatch<React.SetStateAction<number>>;
}

export interface CellScrollerRef {
  reset: () => void;
}

const { cellScrollBarPaddingY, cellScrollBarMinHeight } = GRID_DEFAULT;

const CellScrollerBase: ForwardRefRenderFunction<CellScrollerRef, CellScrollerProps> = (
  props,
  ref
) => {
  const { containerRef, style, scrollEnable, activeCellBound, setCellScrollTop } = props;
  const { height: containerHeight, totalHeight: scrollHeight, scrollTop } = activeCellBound;

  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragStateRef = useRef<{ startY: number; startScrollTop: number } | null>(null);

  const trackHeight = Math.max(0, containerHeight - cellScrollBarPaddingY * 2);
  const maxScrollTop = Math.max(0, scrollHeight - containerHeight);
  const thumbHeight =
    scrollHeight > 0
      ? Math.max(
          cellScrollBarMinHeight,
          Math.min(trackHeight, Math.round((containerHeight / scrollHeight) * trackHeight))
        )
      : trackHeight;
  const maxThumbTop = Math.max(0, trackHeight - thumbHeight);
  const thumbTop =
    maxScrollTop > 0 ? Math.min(maxThumbTop, (scrollTop / maxScrollTop) * maxThumbTop) : 0;

  useImperativeHandle(ref, () => ({
    reset: () => {
      setCellScrollTop(0);
    },
  }));

  const clampScrollTop = useCallback(
    (next: number) => Math.max(0, Math.min(maxScrollTop, next)),
    [maxScrollTop]
  );

  const onWheel = useCallback(
    (event: Event) => {
      if (!scrollEnable && !trackRef.current?.contains(event.target as Node)) return;
      if (maxScrollTop <= 0) return;
      event.preventDefault();
      event.stopPropagation();
      const [, fixedDeltaY] = getWheelDelta({
        event: event as WheelEvent,
      });
      setCellScrollTop((prev) => clampScrollTop(prev + fixedDeltaY));
    },
    [scrollEnable, maxScrollTop, setCellScrollTop, clampScrollTop]
  );

  useEventListener('wheel', onWheel, containerRef.current, false);

  const handleThumbPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    setDragging(true);
    dragStateRef.current = {
      startY: e.clientY,
      startScrollTop: scrollTop,
    };
  };

  const handleThumbPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || maxThumbTop <= 0 || maxScrollTop <= 0) return;
    e.preventDefault();
    e.stopPropagation();
    const deltaY = e.clientY - drag.startY;
    const scrollDelta = (deltaY / maxThumbTop) * maxScrollTop;
    setCellScrollTop(clampScrollTop(drag.startScrollTop + scrollDelta));
  };

  const handleThumbPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current) return;
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragStateRef.current = null;
    setDragging(false);
  };

  const handleTrackMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!trackRef.current || maxThumbTop <= 0 || maxScrollTop <= 0) return;
    const rect = trackRef.current.getBoundingClientRect();
    const clickY = e.clientY - rect.top - thumbHeight / 2;
    const ratio = Math.max(0, Math.min(1, clickY / maxThumbTop));
    setCellScrollTop(clampScrollTop(ratio * maxScrollTop));
  };

  if (maxScrollTop <= 0 || trackHeight <= 0) return null;

  return (
    <div
      ref={trackRef}
      data-t-grid-scrollbar="cell"
      className="click-outside-ignore absolute z-20 w-[12px] cursor-pointer select-none"
      style={{
        ...style,
        height: trackHeight,
      }}
      onMouseDown={handleTrackMouseDown}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div
        role="scrollbar"
        aria-orientation="vertical"
        aria-valuemin={0}
        aria-valuemax={Math.round(maxScrollTop)}
        aria-valuenow={Math.round(scrollTop)}
        tabIndex={-1}
        onPointerDown={handleThumbPointerDown}
        onPointerMove={handleThumbPointerMove}
        onPointerUp={handleThumbPointerUp}
        onPointerCancel={handleThumbPointerUp}
        onMouseDown={(e) => e.stopPropagation()}
        style={{
          height: thumbHeight,
          transform: `translateY(${thumbTop}px)`,
        }}
        className={
          dragging
            ? 'mx-auto w-[6px] rounded-full bg-zinc-600 transition-colors'
            : 'mx-auto w-[5px] rounded-full bg-zinc-400/80 transition-[width,background-color] hover:w-[6px] hover:bg-zinc-500'
        }
      />
    </div>
  );
};

export const CellScroller = forwardRef(CellScrollerBase);
