'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { WIKI_CATEGORY_LABEL, WikiGraphData, WikiGraphNode, WikiGraphNodeCategory } from '@/lib/wiki';
import {
  DEFAULT_FORCE_PARAMS,
  LOCAL_FORCE_PARAMS,
  WikiForceParams,
  WikiForceSimulation,
  createForceSimulation,
  filterWikiGraph,
  layoutWikiGraph,
  nodeRadius,
} from '@/lib/wikiGraph';

interface Props {
  mode: 'global' | 'local';
  graph: WikiGraphData;
  activePath?: string | null;
  searchHighlight?: string;
  onOpenPage: (path: string) => void;
  onExpandToGlobal?: () => void;
}

type DragState =
  | {
      kind: 'pan';
      pointerId: number;
      startClientX: number;
      startClientY: number;
      startTx: number;
      startTy: number;
      moved: boolean;
    }
  | {
      kind: 'node';
      pointerId: number;
      nodeId: string;
      startClientX: number;
      startClientY: number;
      nodeStartX: number;
      nodeStartY: number;
      moved: boolean;
    };

const NODE_CATEGORY_ORDER: WikiGraphNodeCategory[] = [
  'life',
  'topics',
  'sources',
  'synthesis',
  'meta',
  'unresolved',
];

const NODE_FILL_CLASS: Record<WikiGraphNodeCategory, string> = {
  life: 'fill-accent stroke-white dark:stroke-stone-900',
  topics: 'fill-emerald-600 dark:fill-emerald-500 stroke-white dark:stroke-stone-900',
  sources: 'fill-amber-600 dark:fill-amber-500 stroke-white dark:stroke-stone-900',
  synthesis: 'fill-indigo-600 dark:fill-indigo-400 stroke-white dark:stroke-stone-900',
  meta: 'fill-stone-500 dark:fill-stone-400 stroke-white dark:stroke-stone-900',
  unresolved: 'fill-surface stroke-text-muted',
};

const NODE_HALO_CLASS: Record<WikiGraphNodeCategory, string> = {
  life: 'fill-accent/20',
  topics: 'fill-emerald-500/20',
  sources: 'fill-amber-500/20',
  synthesis: 'fill-indigo-500/20',
  meta: 'fill-stone-400/20',
  unresolved: 'fill-stone-400/15',
};

const NODE_DOT_CLASS: Record<WikiGraphNodeCategory, string> = {
  life: 'bg-accent',
  topics: 'bg-emerald-600 dark:bg-emerald-500',
  sources: 'bg-amber-600 dark:bg-amber-500',
  synthesis: 'bg-indigo-600 dark:bg-indigo-400',
  meta: 'bg-stone-500 dark:bg-stone-400',
  unresolved: 'border border-dashed border-text-muted bg-surface',
};

const CATEGORY_TEXT: Record<WikiGraphNodeCategory, string> = {
  ...WIKI_CATEGORY_LABEL,
  unresolved: '미작성',
};

const FORCE_SLIDERS: Array<{
  key: keyof WikiForceParams;
  label: string;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
}> = [
  {
    key: 'centerForce',
    label: '중심 인력',
    min: 0.005,
    max: 0.1,
    step: 0.005,
    format: (v) => v.toFixed(3),
  },
  {
    key: 'repelForce',
    label: '반발력',
    min: 120,
    max: 1200,
    step: 20,
    format: (v) => String(Math.round(v)),
  },
  {
    key: 'linkForce',
    label: '링크 장력',
    min: 0.04,
    max: 0.4,
    step: 0.02,
    format: (v) => v.toFixed(2),
  },
  {
    key: 'linkDistance',
    label: '링크 거리',
    min: 60,
    max: 220,
    step: 5,
    format: (v) => `${Math.round(v)}px`,
  },
];

function clampTransformScale(scale: number): number {
  return Math.round(Math.max(0.35, Math.min(2.8, scale)) * 1000) / 1000;
}

export function WikiGraphView({
  mode,
  graph,
  activePath,
  searchHighlight = '',
  onOpenPage,
  onExpandToGlobal,
}: Props) {
  const isLocal = mode === 'local';
  const viewWidth = isLocal ? 360 : 780;
  const viewHeight = isLocal ? 270 : 480;

  const uid = useId().replace(/:/g, '');
  const gridPatternId = `wiki-grid-${uid}`;
  const arrowMarkerId = `wiki-arrow-${uid}`;

  const [includeUnresolved, setIncludeUnresolved] = useState(false);
  const [hideMetaIndex, setHideMetaIndex] = useState(() => !isLocal);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [transform, setTransform] = useState({ x: 0, y: 0, scale: 1 });
  const [forceParams, setForceParams] = useState<WikiForceParams>(DEFAULT_FORCE_PARAMS);
  const [showPhysics, setShowPhysics] = useState(false);
  const [expandedCanvas, setExpandedCanvas] = useState(false);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const simRef = useRef<WikiForceSimulation | null>(null);
  const livePositionsRef = useRef<Record<string, { x: number; y: number }>>({});
  const hasMountedSimRef = useRef(false);
  const forceParamsRef = useRef<WikiForceParams>(DEFAULT_FORCE_PARAMS);
  const nodeElsRef = useRef<Map<string, SVGGElement>>(new Map());
  const edgeElsRef = useRef<Map<string, SVGLineElement>>(new Map());
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(false);
  const wakeLoopRef = useRef<(() => void) | null>(null);

  const filtered = useMemo(
    () =>
      filterWikiGraph(graph, {
        centerId: isLocal ? activePath : null,
        depth: isLocal ? 2 : undefined,
        showUnresolved: includeUnresolved,
        hideMeta: isLocal ? false : hideMetaIndex,
      }),
    [graph, isLocal, activePath, includeUnresolved, hideMetaIndex],
  );

  // 첫 프레임 및 SSR/하이드레이션용 순수 초기 좌표 (렌더 중 ref 접근 없음)
  const initialPositions = useMemo(
    () =>
      layoutWikiGraph(filtered.nodes, filtered.edges, {
        width: viewWidth,
        height: viewHeight,
        centerId: isLocal ? activePath : undefined,
      }),
    [filtered, viewWidth, viewHeight, isLocal, activePath],
  );

  const neighborMap = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const node of filtered.nodes) {
      map.set(node.id, new Set([node.id]));
    }
    for (const edge of filtered.edges) {
      map.get(edge.source)?.add(edge.target);
      map.get(edge.target)?.add(edge.source);
    }
    return map;
  }, [filtered]);

  const applyPositionsToDom = useCallback(
    (positions: Record<string, { x: number; y: number }>) => {
      livePositionsRef.current = positions;
      for (const [id, el] of nodeElsRef.current.entries()) {
        const pos = positions[id];
        if (pos) {
          el.setAttribute('transform', `translate(${pos.x}, ${pos.y})`);
        }
      }
      for (const edge of filtered.edges) {
        const el = edgeElsRef.current.get(`${edge.source}->${edge.target}`);
        const p1 = positions[edge.source];
        const p2 = positions[edge.target];
        if (el && p1 && p2) {
          el.setAttribute('x1', String(p1.x));
          el.setAttribute('y1', String(p1.y));
          el.setAttribute('x2', String(p2.x));
          el.setAttribute('y2', String(p2.y));
        }
      }
    },
    [filtered.edges],
  );

  const bindNodeEl = useCallback(
    (id: string, el: SVGGElement | null) => {
      if (!el) {
        nodeElsRef.current.delete(id);
        return;
      }
      nodeElsRef.current.set(id, el);
      const pos = livePositionsRef.current[id] ?? initialPositions[id];
      if (pos) {
        el.setAttribute('transform', `translate(${pos.x}, ${pos.y})`);
      }
    },
    [initialPositions],
  );

  const bindEdgeEl = useCallback(
    (key: string, source: string, target: string, el: SVGLineElement | null) => {
      if (!el) {
        edgeElsRef.current.delete(key);
        return;
      }
      edgeElsRef.current.set(key, el);
      const p1 = livePositionsRef.current[source] ?? initialPositions[source];
      const p2 = livePositionsRef.current[target] ?? initialPositions[target];
      if (p1 && p2) {
        el.setAttribute('x1', String(p1.x));
        el.setAttribute('y1', String(p1.y));
        el.setAttribute('x2', String(p2.x));
        el.setAttribute('y2', String(p2.y));
      }
    },
    [initialPositions],
  );

  // 60fps 실시간 force-directed 루프 관리
  useEffect(() => {
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const sim = createForceSimulation(filtered.nodes, filtered.edges, {
      width: viewWidth,
      height: viewHeight,
      centerId: isLocal ? activePath : null,
      params: isLocal ? LOCAL_FORCE_PARAMS : forceParamsRef.current,
      previousPositions: hasMountedSimRef.current ? livePositionsRef.current : undefined,
      bloomFromCenter: !isLocal && !hasMountedSimRef.current && !reducedMotion,
    });
    hasMountedSimRef.current = true;
    simRef.current = sim;

    if (reducedMotion) {
      for (let i = 0; i < 160; i++) {
        if (!sim.tick()) break;
      }
      applyPositionsToDom(sim.getPositions());
      wakeLoopRef.current = () => {
        for (let i = 0; i < 60; i++) {
          if (!sim.tick()) break;
        }
        applyPositionsToDom(sim.getPositions());
      };
      return () => {
        wakeLoopRef.current = null;
      };
    }

    let rafId: number | null = null;
    const step = () => {
      const keepGoing = sim.tick();
      applyPositionsToDom(sim.getPositions());
      if (keepGoing) {
        rafId = window.requestAnimationFrame(step);
      } else {
        rafId = null;
      }
    };

    const wake = () => {
      applyPositionsToDom(sim.getPositions());
      if (rafId === null) {
        rafId = window.requestAnimationFrame(step);
      }
    };

    wakeLoopRef.current = wake;
    applyPositionsToDom(sim.getPositions());
    rafId = window.requestAnimationFrame(step);

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      wakeLoopRef.current = null;
    };
  }, [filtered, viewWidth, viewHeight, isLocal, activePath, applyPositionsToDom]);

  // 전체 그래프에서 마우스 휠로 커서 기준 부드러운 확대/축소 (passive: false)
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || isLocal) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const svgX = ((e.clientX - rect.left) / rect.width) * viewWidth;
      const svgY = ((e.clientY - rect.top) / rect.height) * viewHeight;
      const factor = e.deltaY < 0 ? 1.12 : 0.89;

      setTransform((prev) => {
        const nextScale = clampTransformScale(prev.scale * factor);
        const ratio = nextScale / prev.scale;
        return {
          scale: nextScale,
          x: Math.round((svgX - (svgX - prev.x) * ratio) * 10) / 10,
          y: Math.round((svgY - (svgY - prev.y) * ratio) * 10) / 10,
        };
      });
    };

    svg.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      svg.removeEventListener('wheel', handleWheel);
    };
  }, [isLocal, viewWidth, viewHeight]);

  const effectiveSelectedId = useMemo(() => {
    if (!selectedId) return null;
    return filtered.nodes.some((n) => n.id === selectedId) ? selectedId : null;
  }, [selectedId, filtered.nodes]);

  const selectedNode: WikiGraphNode | null = useMemo(
    () => filtered.nodes.find((n) => n.id === effectiveSelectedId) ?? null,
    [filtered.nodes, effectiveSelectedId],
  );

  const normalizedSearch = searchHighlight.trim().toLowerCase();
  const focusId = hoveredId ?? effectiveSelectedId ?? (isLocal ? activePath ?? null : null);
  const focusNeighbors = focusId ? neighborMap.get(focusId) : undefined;
  const activeFlowId = hoveredId ?? effectiveSelectedId;

  const clientToSvgDelta = useCallback(
    (dxClient: number, dyClient: number) => {
      const rect = svgRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        return { dx: dxClient, dy: dyClient };
      }
      return {
        dx: (dxClient / rect.width) * viewWidth,
        dy: (dyClient / rect.height) * viewHeight,
      };
    },
    [viewWidth, viewHeight],
  );

  const handleSvgPointerDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (isLocal || e.button !== 0) return;
      dragRef.current = {
        kind: 'pan',
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startTx: transform.x,
        startTy: transform.y,
        moved: false,
      };
    },
    [isLocal, transform.x, transform.y],
  );

  const handleNodePointerDown = useCallback(
    (e: React.PointerEvent<SVGGElement>, nodeId: string) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const pos = livePositionsRef.current[nodeId] ?? initialPositions[nodeId] ?? { x: 0, y: 0 };
      dragRef.current = {
        kind: 'node',
        pointerId: e.pointerId,
        nodeId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        nodeStartX: pos.x,
        nodeStartY: pos.y,
        moved: false,
      };
    },
    [initialPositions],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;

      const rawDist = Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY);
      if (!drag.moved) {
        if (rawDist < 5) return;
        drag.moved = true;
        // 5px 이상 이동 시에만 포인터 캡처 — 일반 클릭의 <g onClick> 전달 보장
        try {
          svgRef.current?.setPointerCapture?.(e.pointerId);
        } catch {
          // ignore
        }
      }

      const { dx, dy } = clientToSvgDelta(
        e.clientX - drag.startClientX,
        e.clientY - drag.startClientY,
      );

      if (drag.kind === 'pan') {
        setTransform((prev) => ({
          ...prev,
          x: drag.startTx + dx,
          y: drag.startTy + dy,
        }));
      } else {
        const nextX = drag.nodeStartX + dx / transform.scale;
        const nextY = drag.nodeStartY + dy / transform.scale;
        simRef.current?.pin(drag.nodeId, nextX, nextY);
        wakeLoopRef.current?.();
      }
    },
    [clientToSvgDelta, transform.scale],
  );

  const handlePointerEnd = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    if (drag.moved) {
      try {
        if (svgRef.current?.hasPointerCapture?.(e.pointerId)) {
          svgRef.current.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      if (drag.kind === 'node') {
        suppressClickRef.current = true;
        simRef.current?.unpin(drag.nodeId);
        wakeLoopRef.current?.();
      }
    }
    dragRef.current = null;
  }, []);

  const handleForceSliderChange = useCallback((key: keyof WikiForceParams, value: number) => {
    setForceParams((prev) => {
      const next = { ...prev, [key]: value };
      forceParamsRef.current = next;
      return next;
    });
    simRef.current?.updateParams({ [key]: value });
    wakeLoopRef.current?.();
  }, []);

  const handleResetForceParams = useCallback(() => {
    setForceParams(DEFAULT_FORCE_PARAMS);
    forceParamsRef.current = DEFAULT_FORCE_PARAMS;
    simRef.current?.updateParams(DEFAULT_FORCE_PARAMS);
    wakeLoopRef.current?.();
  }, []);

  const handleScatter = useCallback(() => {
    simRef.current?.scatter();
    wakeLoopRef.current?.();
  }, []);

  const handleFitView = useCallback(() => {
    if (!simRef.current) {
      setTransform({ x: 0, y: 0, scale: 1 });
      return;
    }
    setTransform(simRef.current.computeFitTransform(viewWidth, viewHeight));
  }, [viewWidth, viewHeight]);

  const adjustZoom = useCallback(
    (delta: number) => {
      setTransform((prev) => {
        const nextScale = clampTransformScale(prev.scale + delta);
        const ratio = nextScale / prev.scale;
        const cx = viewWidth / 2;
        const cy = viewHeight / 2;
        return {
          scale: nextScale,
          x: Math.round((cx - (cx - prev.x) * ratio) * 10) / 10,
          y: Math.round((cy - (cy - prev.y) * ratio) * 10) / 10,
        };
      });
    },
    [viewWidth, viewHeight],
  );

  if (filtered.nodes.length === 0) {
    return (
      <div className="rounded-lg border border-border/70 bg-surface/60 px-4 py-6 text-center text-xs text-text-muted">
        {isLocal ? '이 문서에 연결된 위키 링크가 아직 없습니다.' : '표시할 위키 그래프가 없습니다.'}
      </div>
    );
  }

  const canvasHeightClass = isLocal
    ? 'h-[230px]'
    : expandedCanvas
      ? 'h-[460px] sm:h-[600px]'
      : 'h-[340px] sm:h-[440px]';

  return (
    <div className="space-y-2">
      {/* 컨트롤 바 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {!isLocal && (
            <>
              <button
                type="button"
                onClick={() => setHideMetaIndex((prev) => !prev)}
                aria-pressed={hideMetaIndex}
                className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                  hideMetaIndex
                    ? 'border-accent/40 bg-accent/10 text-accent'
                    : 'border-border bg-surface text-text-secondary hover:bg-surface-secondary'
                }`}
              >
                index.md 숨기기
              </button>
              <button
                type="button"
                onClick={() => setShowPhysics((prev) => !prev)}
                aria-pressed={showPhysics}
                className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                  showPhysics
                    ? 'border-accent/40 bg-accent/10 text-accent'
                    : 'border-border bg-surface text-text-secondary hover:bg-surface-secondary'
                }`}
              >
                물리 설정
              </button>
              <button
                type="button"
                onClick={handleScatter}
                className="cursor-pointer rounded-md border border-border bg-surface px-2 py-1 text-[11px] font-medium text-text-secondary transition-colors hover:bg-surface-secondary"
              >
                흔들기
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setIncludeUnresolved((prev) => !prev)}
            aria-pressed={includeUnresolved}
            className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
              includeUnresolved
                ? 'border-accent/40 bg-accent/10 text-accent'
                : 'border-border bg-surface text-text-secondary hover:bg-surface-secondary'
            }`}
          >
            미작성 링크
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!isLocal && (
            <>
              <span className="text-[11px] text-text-muted">
                노드 {filtered.nodes.length} · 연결 {filtered.edges.length}
              </span>
              <button
                type="button"
                aria-label="그래프 축소"
                onClick={() => adjustZoom(-0.2)}
                className="cursor-pointer rounded-md border border-border bg-surface px-2 py-0.5 text-xs text-text-secondary hover:bg-surface-secondary"
              >
                -
              </button>
              <button
                type="button"
                aria-label="화면 맞춤"
                onClick={handleFitView}
                className="cursor-pointer rounded-md border border-border bg-surface px-2 py-0.5 text-[11px] text-text-secondary hover:bg-surface-secondary"
              >
                맞춤
              </button>
              <button
                type="button"
                aria-label="그래프 확대"
                onClick={() => adjustZoom(0.2)}
                className="cursor-pointer rounded-md border border-border bg-surface px-2 py-0.5 text-xs text-text-secondary hover:bg-surface-secondary"
              >
                +
              </button>
              <button
                type="button"
                onClick={() => setExpandedCanvas((prev) => !prev)}
                aria-pressed={expandedCanvas}
                className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  expandedCanvas
                    ? 'border-accent/40 bg-accent/10 text-accent'
                    : 'border-border bg-surface text-text-secondary hover:bg-surface-secondary'
                }`}
              >
                {expandedCanvas ? '기본 크기' : '넓게 보기'}
              </button>
            </>
          )}
          {isLocal && onExpandToGlobal && (
            <button
              type="button"
              onClick={onExpandToGlobal}
              className="cursor-pointer rounded-md border border-border bg-surface px-2 py-0.5 text-[11px] font-medium text-text-secondary hover:bg-surface-secondary"
            >
              전체 그래프
            </button>
          )}
        </div>
      </div>

      {/* 옵시디언 스타일 실시간 물리 파라미터 패널 */}
      {!isLocal && showPhysics && (
        <div
          aria-label="그래프 물리 설정"
          className="rounded-xl border border-border bg-surface px-3 py-2.5 shadow-sm"
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold text-text-primary">
              물리 엔진 실시간 조절
            </span>
            <button
              type="button"
              onClick={handleResetForceParams}
              className="cursor-pointer rounded border border-border bg-surface-secondary/70 px-2 py-0.5 text-[11px] text-text-secondary hover:bg-surface-secondary"
            >
              기본값
            </button>
          </div>
          <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
            {FORCE_SLIDERS.map((slider) => {
              const val = forceParams[slider.key];
              return (
                <label key={slider.key} className="block space-y-1 text-[11px]">
                  <div className="flex items-center justify-between text-text-secondary">
                    <span>{slider.label}</span>
                    <span className="font-mono text-[10px] text-text-muted">
                      {slider.format(val)}
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label={slider.label}
                    min={slider.min}
                    max={slider.max}
                    step={slider.step}
                    value={val}
                    onChange={(e) =>
                      handleForceSliderChange(slider.key, Number(e.target.value))
                    }
                    className="h-1.5 w-full cursor-pointer accent-accent"
                  />
                </label>
              );
            })}
          </div>
        </div>
      )}

      {/* SVG 캔버스 */}
      <div className="relative overflow-hidden rounded-xl border border-border bg-surface-secondary/35">
        <svg
          ref={svgRef}
          role="img"
          aria-label={isLocal ? '현재 문서 로컬 그래프' : '위키 연결 그래프'}
          viewBox={`0 0 ${viewWidth} ${viewHeight}`}
          onPointerDown={handleSvgPointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          onClick={() => setSelectedId(null)}
          className={`block w-full select-none touch-none ${canvasHeightClass} ${
            isLocal ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
          }`}
        >
          <defs>
            <pattern id={gridPatternId} width={28} height={28} patternUnits="userSpaceOnUse">
              <circle cx={1.5} cy={1.5} r={1} className="fill-border/75" />
            </pattern>
            <marker
              id={arrowMarkerId}
              viewBox="0 0 8 8"
              markerUnits="userSpaceOnUse"
              refX={17}
              refY={4}
              markerWidth={7}
              markerHeight={7}
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 8 4 L 0 7 z" className="fill-accent/85" />
            </marker>
          </defs>

          <g transform={`translate(${transform.x}, ${transform.y}) scale(${transform.scale})`}>
            {/* 공간감 도트 격자 배경 */}
            <rect
              x={-2000}
              y={-2000}
              width={4800}
              height={4800}
              fill={`url(#${gridPatternId})`}
              pointerEvents="none"
            />

            {/* 연결선 레이어 */}
            <g>
              {filtered.edges.map((edge) => {
                const key = `${edge.source}->${edge.target}`;
                const isIncidentFocus =
                  focusId !== null && (edge.source === focusId || edge.target === focusId);
                const isIncidentFlow =
                  activeFlowId !== null &&
                  (edge.source === activeFlowId || edge.target === activeFlowId);
                const dimmed = focusId !== null && !isIncidentFocus;
                return (
                  <line
                    key={key}
                    ref={(el) => bindEdgeEl(key, edge.source, edge.target, el)}
                    markerEnd={isIncidentFlow && edge.resolved ? `url(#${arrowMarkerId})` : undefined}
                    strokeDasharray={!edge.resolved && !isIncidentFlow ? '4 4' : undefined}
                    className={`transition-opacity duration-150 ${
                      isIncidentFlow
                        ? 'stroke-accent/85 stroke-[1.9] wiki-edge-flow'
                        : isIncidentFocus
                          ? 'stroke-accent/75 stroke-[1.7]'
                          : edge.resolved
                            ? 'stroke-border stroke-[1.2]'
                            : 'stroke-text-muted/45 stroke-[1]'
                    }`}
                    opacity={dimmed ? 0.16 : 0.92}
                  />
                );
              })}
            </g>

            {/* 노드 레이어 */}
            <g>
              {filtered.nodes.map((node) => {
                const isActiveDoc = Boolean(activePath && node.id === activePath);
                const r = nodeRadius(node.degree, isLocal && isActiveDoc);
                const isSelected = node.id === effectiveSelectedId;
                const isHovered = node.id === hoveredId;
                const isSearchMatch =
                  normalizedSearch.length > 0 &&
                  (node.label.toLowerCase().includes(normalizedSearch) ||
                    node.tags.some((t) => t.toLowerCase().includes(normalizedSearch)));
                const isNeighbor = focusNeighbors ? focusNeighbors.has(node.id) : true;
                const dimmed =
                  (focusId !== null && !isNeighbor) ||
                  (normalizedSearch.length > 0 && !isSearchMatch && focusId === null);
                const showLabel =
                  isLocal ||
                  filtered.nodes.length <= 24 ||
                  node.degree >= 2 ||
                  isHovered ||
                  isSelected ||
                  isActiveDoc ||
                  isSearchMatch;

                return (
                  <g
                    key={node.id}
                    ref={(el) => bindNodeEl(node.id, el)}
                    role="button"
                    tabIndex={0}
                    aria-label={`${node.label} (${CATEGORY_TEXT[node.category]}, 연결 ${node.degree})`}
                    onPointerDown={(e) => handleNodePointerDown(e, node.id)}
                    onPointerEnter={() => setHoveredId(node.id)}
                    onPointerLeave={() =>
                      setHoveredId((prev) => (prev === node.id ? null : prev))
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      if (suppressClickRef.current) {
                        suppressClickRef.current = false;
                        return;
                      }
                      setSelectedId(node.id);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      if (!node.unresolved) onOpenPage(node.id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedId(node.id);
                      }
                    }}
                    opacity={dimmed ? 0.24 : 1}
                    className="cursor-pointer outline-none transition-opacity duration-150"
                  >
                    {/* 외곽 글로우 링 */}
                    {(isHovered || isSelected || isActiveDoc || isSearchMatch || node.degree >= 2) && (
                      <circle
                        r={r + (isHovered || isSelected || isSearchMatch ? 7 : 3.5)}
                        className={NODE_HALO_CLASS[node.category]}
                      />
                    )}
                    {(isActiveDoc || isSelected || isSearchMatch) && (
                      <circle
                        r={r + 4}
                        className="fill-none stroke-accent stroke-[1.75]"
                        opacity={0.9}
                      />
                    )}
                    <circle
                      r={isHovered ? r + 1.5 : r}
                      strokeDasharray={node.unresolved ? '3 2' : undefined}
                      className={`${NODE_FILL_CLASS[node.category]} stroke-[1.6] transition-all duration-150`}
                    />
                    {showLabel && (
                      <text
                        y={r + 12}
                        textAnchor="middle"
                        paintOrder="stroke"
                        strokeWidth={3}
                        strokeLinejoin="round"
                        className={`pointer-events-none select-none stroke-surface text-[10px] ${
                          isHovered || isSelected || isActiveDoc
                            ? 'fill-text-primary font-semibold'
                            : 'fill-text-secondary'
                        }`}
                      >
                        {node.label.length > 18 ? `${node.label.slice(0, 17)}…` : node.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          </g>
        </svg>

        {/* 선택한 노드 미리보기 카드 */}
        {selectedNode && (
          <div
            aria-label="선택한 그래프 노드 정보"
            className="border-t border-border bg-surface/95 px-3 py-2.5 backdrop-blur-xs"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={`inline-block h-2 w-2 rounded-full ${NODE_DOT_CLASS[selectedNode.category]}`} />
                  <span className="truncate text-xs font-semibold text-text-primary">
                    {selectedNode.label}
                  </span>
                  <span className="rounded bg-surface-secondary px-1.5 py-0.5 text-[10px] text-text-muted">
                    {CATEGORY_TEXT[selectedNode.category]}
                  </span>
                  {selectedNode.unresolved && (
                    <span className="rounded border border-dashed border-border px-1.5 py-0.5 text-[10px] text-text-muted">
                      미작성
                    </span>
                  )}
                </div>
                {selectedNode.summary && (
                  <p className="line-clamp-2 text-[11px] leading-relaxed text-text-secondary">
                    {selectedNode.summary}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2 text-[10px] text-text-muted">
                  <span>
                    연결 {selectedNode.degree} · 백링크 {selectedNode.backlinkCount} · 링크{' '}
                    {selectedNode.outgoingCount}
                  </span>
                  {selectedNode.tags.slice(0, 4).map((tag) => (
                    <span key={tag} className="rounded bg-surface-secondary px-1 py-0.5">
                      #{tag}
                    </span>
                  ))}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {!selectedNode.unresolved && (
                  <button
                    type="button"
                    onClick={() => onOpenPage(selectedNode.id)}
                    className="cursor-pointer rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90"
                  >
                    문서 열기
                  </button>
                )}
                <button
                  type="button"
                  aria-label="선택 노드 닫기"
                  onClick={() => setSelectedId(null)}
                  className="cursor-pointer rounded-md border border-border px-2 py-1 text-[11px] text-text-secondary hover:bg-surface-secondary"
                >
                  닫기
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 카테고리 범례 및 사용 팁 */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-text-muted">
        <div className="flex flex-wrap items-center gap-2.5">
          {NODE_CATEGORY_ORDER.filter((cat) =>
            filtered.nodes.some((n) => n.category === cat),
          ).map((cat) => (
            <span key={cat} className="inline-flex items-center gap-1">
              <span className={`inline-block h-2 w-2 rounded-full ${NODE_DOT_CLASS[cat]}`} />
              {CATEGORY_TEXT[cat]}
            </span>
          ))}
        </div>
        {!isLocal && (
          <span className="hidden sm:inline">
            노드 드래그로 탄성 이동 · 배경 드래그·휠 확대/축소 · 더블클릭으로 문서 열기
          </span>
        )}
      </div>
    </div>
  );
}
