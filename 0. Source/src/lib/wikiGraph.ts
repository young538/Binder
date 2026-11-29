import type {
  WikiGraphData,
  WikiGraphEdge,
  WikiGraphNode,
  WikiGraphNodeCategory,
} from './wiki';

const SECTOR_ANGLE: Record<WikiGraphNodeCategory, number> = {
  life: -Math.PI * 0.75,
  topics: -Math.PI * 0.25,
  sources: Math.PI * 0.25,
  synthesis: Math.PI * 0.75,
  meta: -Math.PI * 0.5,
  unresolved: Math.PI * 0.5,
};

export function computeNeighborhood(
  centerId: string,
  edges: WikiGraphEdge[],
  depth: 1 | 2,
): Set<string> {
  const visited = new Set<string>([centerId]);
  let frontier = new Set<string>([centerId]);

  for (let hop = 0; hop < depth; hop++) {
    const next = new Set<string>();
    for (const edge of edges) {
      if (frontier.has(edge.source) && !visited.has(edge.target)) {
        visited.add(edge.target);
        next.add(edge.target);
      } else if (frontier.has(edge.target) && !visited.has(edge.source)) {
        visited.add(edge.source);
        next.add(edge.source);
      }
    }
    frontier = next;
    if (frontier.size === 0) break;
  }

  return visited;
}

export function filterWikiGraph(
  graph: WikiGraphData,
  options: {
    hideMeta: boolean;
    showUnresolved: boolean;
    hiddenCategories?: ReadonlySet<WikiGraphNodeCategory>;
    centerId?: string | null;
    depth?: 1 | 2;
  },
): WikiGraphData {
  const centerId = options.centerId ?? null;
  const hidden = options.hiddenCategories;

  let nodes = graph.nodes.filter(node => {
    if (centerId && node.id === centerId) return true;
    if (options.hideMeta && node.category === 'meta') return false;
    if (!options.showUnresolved && node.category === 'unresolved') return false;
    if (hidden?.has(node.category)) return false;
    return true;
  });

  const allowedIds = new Set(nodes.map(n => n.id));
  let edges = graph.edges.filter(
    edge =>
      allowedIds.has(edge.source) &&
      allowedIds.has(edge.target) &&
      (options.showUnresolved || edge.resolved),
  );

  if (centerId && allowedIds.has(centerId)) {
    const neighborhood = computeNeighborhood(centerId, edges, options.depth ?? 1);
    nodes = nodes.filter(node => neighborhood.has(node.id));
    const localIds = new Set(nodes.map(n => n.id));
    edges = edges.filter(
      edge => localIds.has(edge.source) && localIds.has(edge.target),
    );
  }

  const degMap = new Map<string, number>();
  for (const edge of edges) {
    degMap.set(edge.source, (degMap.get(edge.source) ?? 0) + 1);
    degMap.set(edge.target, (degMap.get(edge.target) ?? 0) + 1);
  }

  return {
    nodes: nodes.map(node => ({ ...node, degree: degMap.get(node.id) ?? 0 })),
    edges,
  };
}

export function nodeRadius(degree: number, isCenter = false): number {
  return isCenter ? 15 : Math.min(18, 7 + Math.sqrt(Math.max(0, degree)) * 2.5);
}

export function layoutWikiGraph(
  nodes: WikiGraphNode[],
  edges: WikiGraphEdge[],
  options?: {
    width?: number;
    height?: number;
    centerId?: string | null;
    iterations?: number;
  },
): Record<string, { x: number; y: number }> {
  const width = options?.width ?? 760;
  const height = options?.height ?? 500;
  const centerId = options?.centerId ?? null;
  const iterations = options?.iterations ?? 160;
  const cx = width / 2;
  const cy = height / 2;
  const padX = Math.min(64, width * 0.1);
  const padY = Math.min(48, height * 0.12);

  if (nodes.length === 0) return {};
  if (nodes.length === 1) {
    return { [nodes[0].id]: { x: cx, y: cy } };
  }

  const ordered = [...nodes].sort((a, b) => a.id.localeCompare(b.id));
  const indexById = new Map<string, number>();
  ordered.forEach((n, idx) => indexById.set(n.id, idx));

  const catTotals = new Map<WikiGraphNodeCategory, number>();
  const catSeen = new Map<WikiGraphNodeCategory, number>();
  for (const n of ordered) {
    catTotals.set(n.category, (catTotals.get(n.category) ?? 0) + 1);
  }

  const baseRadius = Math.min(width, height) * (centerId ? 0.32 : 0.28);
  const pos = ordered.map((n, i) => {
    if (centerId && n.id === centerId) {
      return { x: cx, y: cy };
    }
    const idxInCat = catSeen.get(n.category) ?? 0;
    catSeen.set(n.category, idxInCat + 1);
    const totalInCat = catTotals.get(n.category) ?? 1;
    const baseAngle = SECTOR_ANGLE[n.category] ?? 0;
    const spread = Math.PI * 0.65;
    const offset =
      totalInCat === 1 ? 0 : ((idxInCat / (totalInCat - 1)) - 0.5) * spread;
    const angle = baseAngle + offset;
    const ringFactor = 0.72 + ((i % 3) * 0.16);
    return {
      x: cx + Math.cos(angle) * baseRadius * ringFactor,
      y: cy + Math.sin(angle) * baseRadius * ringFactor,
    };
  });

  const edgePairs: [number, number][] = [];
  for (const e of edges) {
    const si = indexById.get(e.source);
    const ti = indexById.get(e.target);
    if (si !== undefined && ti !== undefined && si !== ti) {
      edgePairs.push([si, ti]);
    }
  }

  const area = width * height;
  const k = Math.sqrt(area / ordered.length) * (centerId ? 0.62 : 0.78);
  let temp = Math.min(width, height) * 0.14;
  const cooling = temp / Math.max(1, iterations);

  for (let iter = 0; iter < iterations; iter++) {
    const dispX = new Float64Array(ordered.length);
    const dispY = new Float64Array(ordered.length);

    // Repulsive forces
    for (let i = 0; i < ordered.length; i++) {
      for (let j = i + 1; j < ordered.length; j++) {
        let dx = pos[i].x - pos[j].x;
        let dy = pos[i].y - pos[j].y;
        let distSq = dx * dx + dy * dy;
        if (distSq < 1) {
          dx = ((i + 1) % 3) - 1 || 0.7;
          dy = ((j + 1) % 3) - 1 || -0.7;
          distSq = dx * dx + dy * dy;
        }
        const dist = Math.sqrt(distSq);
        const force = (k * k) / dist;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        dispX[i] += fx;
        dispY[i] += fy;
        dispX[j] -= fx;
        dispY[j] -= fy;
      }
    }

    // Attractive edge spring forces
    for (const [si, ti] of edgePairs) {
      const dx = pos[si].x - pos[ti].x;
      const dy = pos[si].y - pos[ti].y;
      const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const force = (dist * dist) / (k * 1.15);
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      dispX[si] -= fx;
      dispY[si] -= fy;
      dispX[ti] += fx;
      dispY[ti] += fy;
    }

    // Gentle center gravity (stronger for orphans so they cluster cleanly)
    for (let i = 0; i < ordered.length; i++) {
      const pull = ordered[i].isOrphan ? 0.09 : 0.045;
      dispX[i] += (cx - pos[i].x) * pull;
      dispY[i] += (cy - pos[i].y) * pull;
    }

    // Apply bounded displacement
    for (let i = 0; i < ordered.length; i++) {
      if (centerId && ordered[i].id === centerId) {
        pos[i].x = cx;
        pos[i].y = cy;
        continue;
      }
      const dx = dispX[i];
      const dy = dispY[i];
      const mag = Math.sqrt(dx * dx + dy * dy);
      if (mag > 0) {
        const step = Math.min(mag, temp);
        pos[i].x += (dx / mag) * step;
        pos[i].y += (dy / mag) * step;
      }
      pos[i].x = Math.max(padX, Math.min(width - padX, pos[i].x));
      pos[i].y = Math.max(padY, Math.min(height - padY, pos[i].y));
    }

    temp = Math.max(0.5, temp - cooling);
  }

  const out: Record<string, { x: number; y: number }> = {};
  ordered.forEach((n, idx) => {
    out[n.id] = {
      x: Math.round(pos[idx].x * 10) / 10,
      y: Math.round(pos[idx].y * 10) / 10,
    };
  });
  return out;
}

export interface WikiForceParams {
  /** 중심으로 당기는 힘 (0.005 ~ 0.10) */
  centerForce: number;
  /** 노드 간 반발력 계수 (120 ~ 1200) */
  repelForce: number;
  /** 연결선 탄성 계수 (0.04 ~ 0.40) */
  linkForce: number;
  /** 연결선 목표 길이(px, 60 ~ 220) */
  linkDistance: number;
}

export const DEFAULT_FORCE_PARAMS: WikiForceParams = {
  centerForce: 0.03,
  repelForce: 500,
  linkForce: 0.14,
  linkDistance: 120,
};

export const LOCAL_FORCE_PARAMS: WikiForceParams = {
  centerForce: 0.04,
  repelForce: 260,
  linkForce: 0.18,
  linkDistance: 84,
};

export interface WikiForceSimulationOptions {
  width: number;
  height: number;
  centerId?: string | null;
  params?: Partial<WikiForceParams>;
  previousPositions?: Record<string, { x: number; y: number }>;
  bloomFromCenter?: boolean;
}

export interface WikiForceSimulation {
  /** 한 프레임을 계산한다. 계속 애니메이션이 필요하면 true, 수렴하면 false를 반환한다. */
  tick: () => boolean;
  reheat: (alpha?: number) => void;
  scatter: () => void;
  pin: (id: string, x: number, y: number) => void;
  unpin: (id: string) => void;
  updateParams: (partial: Partial<WikiForceParams>) => void;
  getPositions: () => Record<string, { x: number; y: number }>;
  computeFitTransform: (viewWidth?: number, viewHeight?: number) => {
    x: number;
    y: number;
    scale: number;
  };
}

const GOLDEN_ANGLE = 2.399963229728653;

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function sanitizeParams(input?: Partial<WikiForceParams>): WikiForceParams {
  return {
    centerForce: clampNumber(input?.centerForce ?? DEFAULT_FORCE_PARAMS.centerForce, 0.005, 0.15),
    repelForce: clampNumber(input?.repelForce ?? DEFAULT_FORCE_PARAMS.repelForce, 100, 1400),
    linkForce: clampNumber(input?.linkForce ?? DEFAULT_FORCE_PARAMS.linkForce, 0.03, 0.5),
    linkDistance: clampNumber(input?.linkDistance ?? DEFAULT_FORCE_PARAMS.linkDistance, 50, 240),
  };
}

/**
 * 60fps requestAnimationFrame에서 구동되는 실시간 force-directed 물리 시뮬레이션.
 * 드래그(pin/unpin), 필터 전환 시 위치 계승, 중심 개화(bloom), 흔들기(scatter),
 * 슬라이더 실시간 파라미터 조정을 지원하며, 충분히 수렴하면 자동 휴면한다.
 */
export function createForceSimulation(
  nodes: WikiGraphNode[],
  edges: WikiGraphEdge[],
  options: WikiForceSimulationOptions,
): WikiForceSimulation {
  const { width, height, centerId = null, previousPositions, bloomFromCenter = false } = options;
  let params = sanitizeParams(options.params);

  const ordered = [...nodes].sort((a, b) => a.id.localeCompare(b.id));
  const n = ordered.length;
  const cx = width / 2;
  const cy = height / 2;

  const idToIndex = new Map<string, number>();
  ordered.forEach((node, idx) => idToIndex.set(node.id, idx));

  const posX = new Float64Array(n);
  const posY = new Float64Array(n);
  const velX = new Float64Array(n);
  const velY = new Float64Array(n);

  const initBaseRadius = Math.min(width, height) * 0.28;
  ordered.forEach((node, idx) => {
    const prev = previousPositions?.[node.id];
    if (prev && Number.isFinite(prev.x) && Number.isFinite(prev.y) && !bloomFromCenter) {
      posX[idx] = prev.x;
      posY[idx] = prev.y;
      return;
    }

    const sectorAngle = SECTOR_ANGLE[node.category] ?? 0;
    const spreadAngle = sectorAngle + (((idx % 7) - 3) * 0.28) + idx * 0.11;

    if (bloomFromCenter) {
      if (node.id === centerId) {
        posX[idx] = cx;
        posY[idx] = cy;
      } else {
        const seedR = 6 + (idx % 6) * 3.5;
        posX[idx] = cx + Math.cos(spreadAngle) * seedR;
        posY[idx] = cy + Math.sin(spreadAngle) * seedR;
        const kick = 5 + (idx % 5) * 1.8;
        velX[idx] = Math.cos(spreadAngle) * kick;
        velY[idx] = Math.sin(spreadAngle) * kick;
      }
      return;
    }

    if (node.id === centerId) {
      posX[idx] = cx;
      posY[idx] = cy;
      return;
    }

    const ring = 0.3 + ((idx % 5) / 5) * 0.65;
    const radius = Math.max(36, initBaseRadius * ring);
    posX[idx] = cx + Math.cos(spreadAngle) * radius;
    posY[idx] = cy + Math.sin(spreadAngle) * radius;
  });

  const indexedEdges: Array<{ a: number; b: number; resolved: boolean }> = [];
  for (const edge of edges) {
    const a = idToIndex.get(edge.source);
    const b = idToIndex.get(edge.target);
    if (a !== undefined && b !== undefined && a !== b) {
      indexedEdges.push({ a, b, resolved: edge.resolved });
    }
  }

  let alpha = n === 0 ? 0 : bloomFromCenter ? 1.0 : 0.72;
  let pinnedIdx: number | null = null;
  let tickCount = 0;

  const minBoundX = -width * 0.75;
  const maxBoundX = width * 1.75;
  const minBoundY = -height * 0.75;
  const maxBoundY = height * 1.75;

  const aspect = width > 0 && height > 0 ? width / height : 1;
  const pullXScale = aspect > 1.15 ? 0.72 : 1;
  const pullYScale = aspect > 1.15 ? 1.15 : 1;
  const labelPad = Math.min(width, height) < 320 ? 34 : 52;

  function reheat(nextAlpha = 0.65): void {
    if (n === 0) return;
    alpha = Math.max(alpha, clampNumber(nextAlpha, 0.05, 1.0));
  }

  function tick(): boolean {
    if (n === 0) return false;
    if (alpha <= 0.004) {
      alpha = 0;
      return false;
    }

    tickCount += 1;
    const forceX = new Float64Array(n);
    const forceY = new Float64Array(n);

    // 1. 중심 인력 (가로가 넓은 캔버스에서는 수평 퍼짐을 허용하고, 초점 노드는 중앙에 고정)
    for (let i = 0; i < n; i++) {
      if (ordered[i].id === centerId) {
        const focalPull = Math.max(0.28, params.centerForce * 3);
        forceX[i] += (cx - posX[i]) * focalPull * alpha;
        forceY[i] += (cy - posY[i]) * focalPull * alpha;
      } else {
        forceX[i] += (cx - posX[i]) * params.centerForce * pullXScale * alpha;
        forceY[i] += (cy - posY[i]) * params.centerForce * pullYScale * alpha;
      }
    }

    // 2. 노드 간 1/dist 반발력 + 라벨 포함 최소 간격 충돌 분리
    for (let i = 0; i < n; i++) {
      const ri = nodeRadius(ordered[i].degree);
      for (let j = i + 1; j < n; j++) {
        let dx = posX[j] - posX[i];
        let dy = posY[j] - posY[i];
        let dist = Math.hypot(dx, dy);
        if (dist < 1) {
          const fallbackAngle = (i * GOLDEN_ANGLE + j) % (Math.PI * 2);
          dx = Math.cos(fallbackAngle) * 2;
          dy = Math.sin(fallbackAngle) * 2;
          dist = 2;
        }

        const rj = nodeRadius(ordered[j].degree);
        const minSep = ri + rj + labelPad;
        const degScale = 1 + Math.min(ordered[i].degree + ordered[j].degree, 12) * 0.05;
        let rep = (params.repelForce * 0.25 * degScale * alpha) / Math.max(dist, 24);

        if (dist < minSep) {
          rep += (minSep - dist) * 0.42 * Math.max(alpha, 0.2);
        }

        const rx = (dx / dist) * rep;
        const ry = (dy / dist) * rep;
        forceX[i] -= rx;
        forceY[i] -= ry;
        forceX[j] += rx;
        forceY[j] += ry;
      }
    }

    // 3. 연결선 스프링 장력
    for (const edge of indexedEdges) {
      const dx = posX[edge.b] - posX[edge.a];
      const dy = posY[edge.b] - posY[edge.a];
      const dist = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
      const targetLen = params.linkDistance * (edge.resolved ? 1 : 1.18);
      const spring = ((dist - targetLen) / dist) * params.linkForce * (edge.resolved ? 1 : 0.72) * alpha;
      const sx = dx * spring;
      const sy = dy * spring;
      forceX[edge.a] += sx;
      forceY[edge.a] += sy;
      forceX[edge.b] -= sx;
      forceY[edge.b] -= sy;
    }

    // 4. 속도 감쇠·적분 및 안정화 클램프
    const damping = 0.8;
    const maxSpeed = 18;
    for (let i = 0; i < n; i++) {
      if (i === pinnedIdx) {
        velX[i] = 0;
        velY[i] = 0;
        continue;
      }
      velX[i] = (velX[i] + forceX[i]) * damping;
      velY[i] = (velY[i] + forceY[i]) * damping;

      const speed = Math.hypot(velX[i], velY[i]);
      if (speed > maxSpeed) {
        const scale = maxSpeed / speed;
        velX[i] *= scale;
        velY[i] *= scale;
      }

      posX[i] = clampNumber(posX[i] + velX[i], minBoundX, maxBoundX);
      posY[i] = clampNumber(posY[i] + velY[i], minBoundY, maxBoundY);
    }

    alpha *= pinnedIdx !== null ? 0.985 : 0.968;
    return alpha > 0.004;
  }

  function scatter(): void {
    if (n === 0) return;
    const phase = tickCount * 0.73 + 1.1;
    for (let i = 0; i < n; i++) {
      if (i === pinnedIdx) continue;
      const angle = i * GOLDEN_ANGLE + phase;
      const impulse = 14 + (i % 5) * 4.5;
      velX[i] += Math.cos(angle) * impulse;
      velY[i] += Math.sin(angle) * impulse;
    }
    reheat(0.95);
  }

  function pin(id: string, x: number, y: number): void {
    const idx = idToIndex.get(id);
    if (idx === undefined) return;
    pinnedIdx = idx;
    posX[idx] = clampNumber(x, minBoundX, maxBoundX);
    posY[idx] = clampNumber(y, minBoundY, maxBoundY);
    velX[idx] = 0;
    velY[idx] = 0;
    reheat(0.55);
  }

  function unpin(id: string): void {
    const idx = idToIndex.get(id);
    if (idx === undefined || pinnedIdx !== idx) return;
    pinnedIdx = null;
    reheat(0.32);
  }

  function updateParams(partial: Partial<WikiForceParams>): void {
    params = sanitizeParams({ ...params, ...partial });
    reheat(0.62);
  }

  function getPositions(): Record<string, { x: number; y: number }> {
    const out: Record<string, { x: number; y: number }> = {};
    for (let i = 0; i < n; i++) {
      out[ordered[i].id] = {
        x: Math.round(posX[i] * 10) / 10,
        y: Math.round(posY[i] * 10) / 10,
      };
    }
    return out;
  }

  function computeFitTransform(
    viewWidth = width,
    viewHeight = height,
  ): { x: number; y: number; scale: number } {
    if (n === 0) return { x: 0, y: 0, scale: 1 };
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const pad = nodeRadius(ordered[i].degree) + 34;
      if (posX[i] - pad < minX) minX = posX[i] - pad;
      if (posX[i] + pad > maxX) maxX = posX[i] + pad;
      if (posY[i] - pad < minY) minY = posY[i] - pad;
      if (posY[i] + pad > maxY) maxY = posY[i] + pad;
    }
    const spanX = Math.max(maxX - minX, 140);
    const spanY = Math.max(maxY - minY, 140);
    const scale = clampNumber(
      Math.min((viewWidth * 0.88) / spanX, (viewHeight * 0.88) / spanY),
      0.45,
      1.35,
    );
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    return {
      x: Math.round((viewWidth / 2 - midX * scale) * 10) / 10,
      y: Math.round((viewHeight / 2 - midY * scale) * 10) / 10,
      scale: Math.round(scale * 1000) / 1000,
    };
  }

  return {
    tick,
    reheat,
    scatter,
    pin,
    unpin,
    updateParams,
    getPositions,
    computeFitTransform,
  };
}
