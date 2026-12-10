const JOIN_EPS = 1e-3;
const ARC_STEP = Math.PI / 12;
const ROUND_CAP_STEPS = 12;

function add(a, b) {
  return { x: a.x + b.x, y: a.y + b.y };
}

function sub(a, b) {
  return { x: a.x - b.x, y: a.y - b.y };
}

function scale(v, k) {
  return { x: v.x * k, y: v.y * k };
}

function unit(v) {
  const len = Math.hypot(v.x, v.y);
  if (len < 1e-12) return { x: 0, y: 0 };
  return { x: v.x / len, y: v.y / len };
}

function leftNormal(dir) {
  return { x: -dir.y, y: dir.x };
}

function signedArea(points) {
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    area += p.x * q.y - q.x * p.y;
  }
  return area / 2;
}

function lineIntersection(point, direction, otherPoint, otherDirection) {
  const cross = direction.x * otherDirection.y - direction.y * otherDirection.x;
  if (Math.abs(cross) < 1e-8) return null;
  const dx = otherPoint.x - point.x;
  const dy = otherPoint.y - point.y;
  const t = (dx * otherDirection.y - dy * otherDirection.x) / cross;
  return { x: point.x + direction.x * t, y: point.y + direction.y * t };
}

function cleanPoints(points, closed) {
  const out = [];
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    const last = out[out.length - 1];
    if (last && Math.hypot(point.x - last.x, point.y - last.y) < 1e-6) continue;
    out.push(point);
  }
  if (closed && out.length > 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-6) out.pop();
  }
  return out;
}

function arcPoints(origin, fromNormal, toNormal, side, radius) {
  const from = scale(fromNormal, side);
  const to = scale(toNormal, side);
  const a0 = Math.atan2(from.y, from.x);
  let sweep = Math.atan2(to.y, to.x) - a0;
  while (sweep <= -Math.PI) sweep += Math.PI * 2;
  while (sweep > Math.PI) sweep -= Math.PI * 2;
  const steps = Math.max(1, Math.ceil(Math.abs(sweep) / ARC_STEP));
  const points = [];
  for (let i = 0; i <= steps; i += 1) {
    const angle = a0 + (sweep * i) / steps;
    points.push({
      x: origin.x + Math.cos(angle) * radius,
      y: origin.y + Math.sin(angle) * radius,
    });
  }
  return points;
}

function corner(prev, curr, next, distance, join, miterLimit) {
  const inDir = unit(sub(curr, prev));
  const outDir = unit(sub(next, curr));
  if ((inDir.x === 0 && inDir.y === 0) || (outDir.x === 0 && outDir.y === 0)) {
    return [curr];
  }
  const cross = inDir.x * outDir.y - inDir.y * outDir.x;
  const dot = inDir.x * outDir.x + inDir.y * outDir.y;
  const turn = Math.atan2(cross, dot);
  const n0 = leftNormal(inDir);
  const n1 = leftNormal(outDir);
  const side = Math.sign(distance) || 1;
  const radius = Math.abs(distance);
  const incoming = add(curr, scale(n0, distance));
  const outgoing = add(curr, scale(n1, distance));
  if (Math.abs(turn) < JOIN_EPS) return [incoming];

  const outer = side * cross > 0;
  if (!outer) {
    return [lineIntersection(incoming, inDir, outgoing, outDir) || incoming];
  }
  if (join === "round") return arcPoints(curr, n0, n1, side, radius);
  if (join === "miter") {
    const hit = lineIntersection(incoming, inDir, outgoing, outDir);
    if (hit) {
      const miterLength = Math.hypot(hit.x - curr.x, hit.y - curr.y);
      if (miterLength <= miterLimit * radius + 1e-6) return [hit];
    }
  }
  return [incoming, outgoing];
}

function offsetOpen(points, distance, join, miterLimit) {
  const result = [];
  const startDir = unit(sub(points[1], points[0]));
  result.push(add(points[0], scale(leftNormal(startDir), distance)));
  for (let i = 1; i < points.length - 1; i += 1) {
    result.push(...corner(points[i - 1], points[i], points[i + 1], distance, join, miterLimit));
  }
  const endDir = unit(sub(points[points.length - 1], points[points.length - 2]));
  result.push(add(points[points.length - 1], scale(leftNormal(endDir), distance)));
  return result;
}

function offsetClosed(points, distance, join, miterLimit) {
  const result = [];
  const count = points.length;
  for (let i = 0; i < count; i += 1) {
    const prev = points[(i - 1 + count) % count];
    const next = points[(i + 1) % count];
    result.push(...corner(prev, points[i], next, distance, join, miterLimit));
  }
  return result;
}

function capPoints(origin, outward, radius, cap) {
  if (cap === "butt" || radius <= 0) return [];
  const left = leftNormal(outward);
  if (cap === "square") {
    const extended = scale(outward, radius);
    return [
      add(add(origin, scale(left, radius)), extended),
      add(add(origin, scale(left, -radius)), extended),
    ];
  }
  const points = [];
  for (let i = 1; i < ROUND_CAP_STEPS; i += 1) {
    const t = (i / ROUND_CAP_STEPS) * Math.PI;
    points.push(
      add(origin, add(scale(left, Math.cos(t) * radius), scale(outward, Math.sin(t) * radius))),
    );
  }
  return points;
}

function orientRing(first, second) {
  const areaA = signedArea(first);
  const areaB = signedArea(second);
  const outer = Math.abs(areaA) >= Math.abs(areaB) ? first : second;
  let inner = Math.abs(areaA) >= Math.abs(areaB) ? second : first;
  const outerArea = signedArea(outer);
  if (outerArea !== 0 && Math.sign(signedArea(inner)) === Math.sign(outerArea)) {
    inner = inner.slice().reverse();
  }
  return [outer, inner];
}

/**
 * Expand a centerline into filled contours.
 * Point counts stay the same at every width, so the outlines can interpolate.
 */
export function expandStroke(points, closed, width, cap, join, miterLimit) {
  if (!(width > 0)) return [];
  const cleaned = cleanPoints(points, closed);
  if (closed) {
    if (cleaned.length < 3) return [];
    const left = offsetClosed(cleaned, width / 2, join, miterLimit);
    const right = offsetClosed(cleaned, -width / 2, join, miterLimit);
    if (left.length < 3 || right.length < 3) return [];
    return orientRing(left, right);
  }
  if (cleaned.length < 2) return [];
  const radius = width / 2;
  const left = offsetOpen(cleaned, radius, join, miterLimit);
  const right = offsetOpen(cleaned, -radius, join, miterLimit);
  const endOut = unit(sub(cleaned[cleaned.length - 1], cleaned[cleaned.length - 2]));
  const startOut = unit(sub(cleaned[0], cleaned[1]));
  const contour = [
    ...left,
    ...capPoints(cleaned[cleaned.length - 1], endOut, radius, cap),
    ...right.slice().reverse(),
    ...capPoints(cleaned[0], startOut, radius, cap),
  ];
  return contour.length >= 3 ? [contour] : [];
}

export function contourPointCount(contours) {
  return contours.reduce((sum, contour) => sum + contour.length, 0);
}
