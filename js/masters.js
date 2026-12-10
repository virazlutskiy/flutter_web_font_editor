import { contoursAtWeight } from "./svg.js?v=2";

function area(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const point = points[i];
    const next = points[(i + 1) % points.length];
    sum += point.x * next.y - next.x * point.y;
  }
  return sum / 2;
}

function centroid(points) {
  let x = 0;
  let y = 0;
  for (const point of points) {
    x += point.x;
    y += point.y;
  }
  return { x: x / points.length, y: y / points.length };
}

function prepareContour(points) {
  const clean = [];
  for (const point of points) {
    const previous = clean[clean.length - 1];
    if (previous && Math.hypot(previous.x - point.x, previous.y - point.y) < 1e-4) continue;
    clean.push({ x: point.x, y: point.y, on: true });
  }
  if (clean.length >= 2 && Math.hypot(clean[0].x - clean[clean.length - 1].x, clean[0].y - clean[clean.length - 1].y) < 1e-4) {
    clean.pop();
  }
  return clean.length >= 3 ? clean : null;
}

function rotateTo(points, index) {
  return points.slice(index).concat(points.slice(0, index));
}

function rotateToLeftmost(points) {
  let best = 0;
  for (let i = 1; i < points.length; i += 1) {
    const point = points[i];
    const current = points[best];
    if (point.x < current.x - 1e-4 || (Math.abs(point.x - current.x) <= 1e-4 && point.y < current.y)) best = i;
  }
  return rotateTo(points, best);
}

function alignStart(points, target) {
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < points.length; i += 1) {
    const distance = Math.hypot(points[i].x - target.x, points[i].y - target.y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i;
    }
  }
  return rotateTo(points, best);
}

function arcInfo(points) {
  const seg = [];
  let total = 0;
  for (let i = 0; i < points.length; i += 1) {
    const point = points[i];
    const next = points[(i + 1) % points.length];
    const length = Math.hypot(next.x - point.x, next.y - point.y);
    seg.push(length);
    total += length;
  }
  const ts = [];
  let walked = 0;
  for (let i = 0; i < points.length; i += 1) {
    ts.push(total === 0 ? 0 : walked / total);
    walked += seg[i];
  }
  return { points, seg, total, ts };
}

function pointAt(info, t) {
  if (t <= 0 || info.total === 0) return { x: info.points[0].x, y: info.points[0].y, on: true };
  let dist = Math.min(t, 0.999999) * info.total;
  for (let i = 0; i < info.points.length; i += 1) {
    const length = info.seg[i];
    if (dist <= length || i === info.points.length - 1) {
      const u = length === 0 ? 0 : Math.min(1, dist / length);
      const point = info.points[i];
      const next = info.points[(i + 1) % info.points.length];
      return { x: point.x + (next.x - point.x) * u, y: point.y + (next.y - point.y) * u, on: true };
    }
    dist -= length;
  }
  return { x: info.points[0].x, y: info.points[0].y, on: true };
}

function unifyTs(groups) {
  const all = groups.flat().filter((t) => t > 0 && t < 1).sort((a, b) => a - b);
  const out = [0];
  for (const t of all) {
    if (t - out[out.length - 1] >= 0.004) out.push(t);
  }
  return out;
}

function matchScore(reference, contour) {
  const from = centroid(reference);
  const to = centroid(contour);
  const distance = Math.hypot(from.x - to.x, from.y - to.y);
  const referenceArea = Math.abs(area(reference));
  const contourArea = Math.abs(area(contour));
  const scale = Math.max(referenceArea, contourArea, 1);
  return distance / Math.max(Math.sqrt(scale), 1) + (Math.abs(referenceArea - contourArea) / scale) * 5;
}

function matchTo(reference, contours) {
  const used = new Set();
  return reference.map((contour) => {
    let best = -1;
    let bestScore = Infinity;
    contours.forEach((candidate, index) => {
      if (used.has(index)) return;
      const score = matchScore(contour, candidate);
      if (score < bestScore) {
        bestScore = score;
        best = index;
      }
    });
    used.add(best);
    return contours[best];
  });
}

function resampleByArc(contours) {
  const infos = contours.map(arcInfo);
  const ts = unifyTs(infos.map((info) => info.ts));
  return infos.map((info) => ts.map((t) => pointAt(info, t)));
}

function contourScale(points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  return Math.max(maxX - minX, maxY - minY, 1);
}

function turnAngle(previous, current, next) {
  const ax = current.x - previous.x;
  const ay = current.y - previous.y;
  const bx = next.x - current.x;
  const by = next.y - current.y;
  const left = Math.hypot(ax, ay);
  const right = Math.hypot(bx, by);
  if (left < 1e-6 || right < 1e-6) return 0;
  return Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by));
}

function cornerIndices(points) {
  const found = [];
  const count = points.length;
  for (let index = 0; index < count; index += 1) {
    const angle = turnAngle(points[(index - 1 + count) % count], points[index], points[(index + 1) % count]);
    if (angle >= 0.4) found.push(index);
  }
  return found;
}

function alignCornerSequences(reference, other, referenceIndex, otherIndex, skip) {
  const countA = referenceIndex.length;
  const countB = otherIndex.length;
  const infinite = 1e12;
  const cost = Array.from({ length: countA + 1 }, () => Array(countB + 1).fill(infinite));
  const step = Array.from({ length: countA + 1 }, () => Array(countB + 1).fill(""));
  const first = Math.hypot(
    reference[referenceIndex[0]].x - other[otherIndex[0]].x,
    reference[referenceIndex[0]].y - other[otherIndex[0]].y,
  );
  cost[1][1] = first;
  for (let i = 1; i <= countA; i += 1) {
    for (let j = 1; j <= countB; j += 1) {
      if (i === 1 && j === 1) continue;
      const options = [];
      if (i > 1 && j > 1 && cost[i - 1][j - 1] < infinite) {
        const distance = Math.hypot(
          reference[referenceIndex[i - 1]].x - other[otherIndex[j - 1]].x,
          reference[referenceIndex[i - 1]].y - other[otherIndex[j - 1]].y,
        );
        options.push([cost[i - 1][j - 1] + distance, "match"]);
      }
      if (i > 1 && cost[i - 1][j] < infinite) options.push([cost[i - 1][j] + skip, "skipA"]);
      if (j > 1 && cost[i][j - 1] < infinite) options.push([cost[i][j - 1] + skip, "skipB"]);
      if (!options.length) continue;
      options.sort((left, right) => left[0] - right[0]);
      cost[i][j] = options[0][0];
      step[i][j] = options[0][1];
    }
  }
  if (cost[countA][countB] >= infinite) return null;
  const pairs = [];
  let i = countA;
  let j = countB;
  while (i > 0 && j > 0) {
    if (i === 1 && j === 1) {
      pairs.push([referenceIndex[0], otherIndex[0]]);
      break;
    }
    const how = step[i][j];
    if (how === "match") {
      pairs.push([referenceIndex[i - 1], otherIndex[j - 1]]);
      i -= 1;
      j -= 1;
    } else if (how === "skipA") {
      i -= 1;
    } else if (how === "skipB") {
      j -= 1;
    } else {
      return null;
    }
  }
  pairs.reverse();
  return pairs.length >= 3 ? pairs : null;
}

function matchCorners(reference, other) {
  const referenceIndex = cornerIndices(reference);
  const otherIndex = cornerIndices(other);
  if (referenceIndex.length < 3 || otherIndex.length < 3) return null;
  const scale = contourScale(reference);
  const skip = scale * 0.45;
  let best = null;
  let bestCost = Infinity;
  for (let shift = 0; shift < otherIndex.length; shift += 1) {
    const rotated = otherIndex.slice(shift).concat(otherIndex.slice(0, shift));
    const pairs = alignCornerSequences(reference, other, referenceIndex, rotated, skip);
    if (!pairs) continue;
    const total = pairs.reduce(
      (sum, [left, right]) => sum + Math.hypot(reference[left].x - other[right].x, reference[left].y - other[right].y),
      0,
    );
    if (total < bestCost) {
      bestCost = total;
      best = pairs;
    }
  }
  if (!best) return null;
  const average = bestCost / best.length;
  if (average > scale * 0.35) return null;
  return best.sort((left, right) => left[0] - right[0]);
}

function openSlice(points, from, to) {
  const slice = [];
  const count = points.length;
  let guard = 0;
  for (let index = from; ; index = (index + 1) % count) {
    slice.push(points[index]);
    guard += 1;
    if (index === to || guard > count) break;
  }
  return slice;
}

function segmentInfo(points) {
  const seg = [];
  let total = 0;
  for (let index = 0; index < points.length - 1; index += 1) {
    const length = Math.hypot(points[index + 1].x - points[index].x, points[index + 1].y - points[index].y);
    seg.push(length);
    total += length;
  }
  const ts = points.map((_, index) => {
    if (index === points.length - 1) return 1;
    let walked = 0;
    for (let cursor = 0; cursor < index; cursor += 1) walked += seg[cursor];
    return total === 0 ? 0 : walked / total;
  });
  return { points, seg, total, ts };
}

function pointOnSegment(info, t) {
  const first = info.points[0];
  const last = info.points[info.points.length - 1];
  if (t <= 0 || info.total === 0) return { x: first.x, y: first.y, on: true };
  if (t >= 1) return { x: last.x, y: last.y, on: true };
  let dist = t * info.total;
  for (let index = 0; index < info.seg.length; index += 1) {
    const length = info.seg[index];
    if (dist <= length || index === info.seg.length - 1) {
      const u = length === 0 ? 0 : Math.min(1, dist / length);
      const start = info.points[index];
      const end = info.points[index + 1];
      return { x: start.x + (end.x - start.x) * u, y: start.y + (end.y - start.y) * u, on: true };
    }
    dist -= length;
  }
  return { x: last.x, y: last.y, on: true };
}

function unifyLocal(groups) {
  const all = groups.flat().filter((t) => t > 0 && t < 1).sort((a, b) => a - b);
  const out = [0];
  for (const t of all) {
    if (t - out[out.length - 1] >= 0.012) out.push(t);
  }
  out.push(1);
  return out;
}

function sampleByAnchors(contours, anchors) {
  const count = anchors[0].length;
  const built = contours.map(() => []);
  for (let index = 0; index < count; index += 1) {
    const next = (index + 1) % count;
    const slices = contours.map((points, stop) => openSlice(points, anchors[stop][index], anchors[stop][next]));
    if (slices.some((slice) => slice.length < 2)) return null;
    const infos = slices.map(segmentInfo);
    const ts = unifyLocal(infos.map((info) => info.ts));
    infos.forEach((info, stop) => {
      const samples = ts.map((t) => pointOnSegment(info, t));
      if (built[stop].length) samples.shift();
      built[stop].push(...samples);
    });
  }
  return built.map((points) => {
    if (points.length >= 2) {
      const start = points[0];
      const end = points[points.length - 1];
      if (Math.hypot(start.x - end.x, start.y - end.y) < 1e-4) points.pop();
    }
    return points.length >= 3 ? points : null;
  });
}

function resampleChain(contours) {
  const referenceArea = area(contours[0]);
  const aligned = contours.map((contour, index) => {
    let next = contour;
    if (index > 0 && Math.sign(area(next)) !== Math.sign(referenceArea) && Math.sign(referenceArea) !== 0) {
      next = [...next].reverse();
    }
    return next;
  });
  const reference = rotateToLeftmost(aligned[0]);
  const synced = [reference, ...aligned.slice(1).map((contour) => alignStart(contour, reference[0]))];
  const pairs = synced.slice(1).map((contour) => matchCorners(reference, contour));
  if (!pairs.length) return synced;
  if (pairs.some((pair) => !pair)) return resampleByArc(synced);
  let common = pairs[0].map(([index]) => index);
  for (const pair of pairs.slice(1)) {
    const have = new Set(pair.map(([index]) => index));
    common = common.filter((index) => have.has(index));
  }
  if (common.length < 3) return resampleByArc(synced);
  const anchors = [
    common,
    ...pairs.map((pair) => {
      const map = new Map(pair);
      return common.map((index) => map.get(index));
    }),
  ];
  const sampled = sampleByAnchors(synced, anchors);
  if (sampled.some((contour) => !contour)) return resampleByArc(synced);
  return sampled;
}

function harmonize(stops, notes) {
  const prepared = stops.map((stop) => stop.contours.map(prepareContour).filter(Boolean));
  const count = Math.min(...prepared.map((contours) => contours.length));
  if (prepared.some((contours) => contours.length !== count)) {
    notes.push("Variants have different contour counts. Only the shared contours were aligned.");
  }
  if (count === 0) return stops.map((stop) => ({ weight: stop.weight, contours: [] }));
  const reference = prepared[0]
    .slice()
    .sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)) || centroid(a).x - centroid(b).x)
    .slice(0, count);
  const ordered = [reference, ...prepared.slice(1).map((contours) => matchTo(reference, contours))];
  const byStop = ordered.map(() => []);
  for (let index = 0; index < count; index += 1) {
    const sampled = resampleChain(ordered.map((contours) => contours[index]));
    sampled.forEach((contour, stopIndex) => byStop[stopIndex].push(contour));
  }
  return stops.map((stop, index) => ({ weight: stop.weight, contours: byStop[index] }));
}

function cloneContours(contours) {
  return contours.map((contour) => contour.map((point) => ({ x: point.x, y: point.y, on: true })));
}

function interpolate(stops, weight) {
  if (!stops.length) return [];
  if (stops.length === 1 || weight <= stops[0].weight) return cloneContours(stops[0].contours);
  const last = stops[stops.length - 1];
  if (weight >= last.weight) return cloneContours(last.contours);
  let index = 0;
  while (index < stops.length - 2 && stops[index + 1].weight < weight) index += 1;
  const from = stops[index];
  const to = stops[index + 1];
  const span = to.weight - from.weight;
  const t = span === 0 ? 0 : (weight - from.weight) / span;
  return from.contours.map((contour, contourIndex) =>
    contour.map((point, pointIndex) => ({
      x: point.x + (to.contours[contourIndex][pointIndex].x - point.x) * t,
      y: point.y + (to.contours[contourIndex][pointIndex].y - point.y) * t,
      on: true,
    })),
  );
}

function sameBox(a, b) {
  return Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.w - b.w) < 0.01 && Math.abs(a.h - b.h) < 0.01;
}

export function fitContours(contours, from, to) {
  if (sameBox(from, to)) return cloneContours(contours);
  const sx = to.w / from.w;
  const sy = to.h / from.h;
  return contours.map((contour) =>
    contour.map((point) => ({
      x: to.x + (point.x - from.x) * sx,
      y: to.y + (point.y - from.y) * sy,
      on: true,
    })),
  );
}

function isCenterline(geometry) {
  return Boolean(geometry?.hasStroke && !geometry.hasFill);
}

export function prepareIcon(masters, axis, custom = []) {
  const slots = [
    ["min", axis.min],
    ["mid", axis.default],
    ["max", axis.max],
    ...custom.map((slot) => [slot.key, slot.weight]),
  ].sort((a, b) => a[1] - b[1]);
  const explicit = slots.filter(([key]) => masters[key]);
  const notes = [];
  if (!explicit.length) return { viewBox: { x: 0, y: 0, w: 1, h: 1 }, notes, at: () => [] };
  const base = masters.min?.geometry.viewBox || masters[explicit[0][0]].geometry.viewBox;
  if (explicit.length === 1 && isCenterline(masters[explicit[0][0]].geometry)) {
    const geometry = masters[explicit[0][0]].geometry;
    return {
      viewBox: geometry.viewBox,
      notes,
      at(weight) {
        return contoursAtWeight(geometry, weight);
      },
    };
  }
  const baked = explicit.map(([key, weight]) => {
    const geometry = masters[key].geometry;
    if (!sameBox(geometry.viewBox, base)) {
      const box = geometry.viewBox;
      notes.push(
        `Weight ${weight} was drawn in a ${trim(box.w)}×${trim(box.h)} frame and fitted into ${trim(base.w)}×${trim(base.h)}.`,
      );
    }
    return {
      weight,
      contours: fitContours(contoursAtWeight(geometry, weight), geometry.viewBox, base),
    };
  });
  const compatible = harmonize(baked, notes);
  return {
    viewBox: base,
    notes,
    at(weight) {
      return interpolate(compatible, weight);
    },
  };
}

function trim(value) {
  return (Math.round(value * 100) / 100).toString();
}
