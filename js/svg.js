import { expandStroke } from "./stroke.js";
import { WEIGHT_DEFAULT } from "./constants.js";

const IDENTITY = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const FLATTEN_TOLERANCE = 0.02;
const SKIP_TAGS = new Set([
  "defs",
  "symbol",
  "clippath",
  "mask",
  "pattern",
  "marker",
  "style",
  "title",
  "desc",
  "metadata",
  "lineargradient",
  "radialgradient",
  "filter",
  "script",
]);

function defaultStyle() {
  return {
    fill: "#000000",
    stroke: "none",
    "stroke-width": "1",
    "stroke-linecap": "butt",
    "stroke-linejoin": "miter",
    "stroke-miterlimit": "4",
    "fill-rule": "nonzero",
    "fill-opacity": "1",
    "stroke-opacity": "1",
    opacity: "1",
    display: "inline",
    visibility: "visible",
  };
}

function multiply(a, b) {
  return {
    a: a.a * b.a + a.c * b.b,
    b: a.b * b.a + a.d * b.b,
    c: a.a * b.c + a.c * b.d,
    d: a.b * b.c + a.d * b.d,
    e: a.a * b.e + a.c * b.f + a.e,
    f: a.b * b.e + a.d * b.f + a.f,
  };
}

function translate(x, y) {
  return { a: 1, b: 0, c: 0, d: 1, e: x, f: y };
}

function rotate(degrees, cx = 0, cy = 0) {
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rotation = { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
  return multiply(multiply(translate(cx, cy), rotation), translate(-cx, -cy));
}

function parseTransform(text) {
  if (!text) return IDENTITY;
  let matrix = IDENTITY;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  for (const match of text.matchAll(re)) {
    const args = match[2]
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number);
    let next = IDENTITY;
    if (match[1] === "matrix" && args.length >= 6) {
      next = { a: args[0], b: args[1], c: args[2], d: args[3], e: args[4], f: args[5] };
    } else if (match[1] === "translate") {
      next = translate(args[0] || 0, args[1] || 0);
    } else if (match[1] === "scale") {
      const sx = args[0] || 1;
      const sy = args.length > 1 ? args[1] : sx;
      next = { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 };
    } else if (match[1] === "rotate") {
      next = rotate(args[0] || 0, args[1] || 0, args[2] || 0);
    } else if (match[1] === "skewX") {
      next = { a: 1, b: 0, c: Math.tan(((args[0] || 0) * Math.PI) / 180), d: 1, e: 0, f: 0 };
    } else if (match[1] === "skewY") {
      next = { a: 1, b: Math.tan(((args[0] || 0) * Math.PI) / 180), c: 0, d: 1, e: 0, f: 0 };
    }
    matrix = multiply(matrix, next);
  }
  return matrix;
}

function applyMatrix(matrix, point) {
  return {
    x: matrix.a * point.x + matrix.c * point.y + matrix.e,
    y: matrix.b * point.x + matrix.d * point.y + matrix.f,
  };
}

function matrixScale(matrix) {
  const sx = Math.hypot(matrix.a, matrix.b);
  const sy = Math.hypot(matrix.c, matrix.d);
  return (sx + sy) / 2 || 1;
}

function elementStyle(el, parent) {
  const style = { ...parent };
  for (const key of Object.keys(style)) {
    const attr = el.getAttribute(key);
    if (attr != null && attr !== "") style[key] = attr.trim();
  }
  const inline = el.getAttribute("style");
  if (inline) {
    for (const part of inline.split(";")) {
      const splitAt = part.indexOf(":");
      if (splitAt < 0) continue;
      const key = part.slice(0, splitAt).trim().toLowerCase();
      const value = part.slice(splitAt + 1).trim();
      if (key && value && key in style) style[key] = value;
    }
  }
  return style;
}

function parseNumberList(text) {
  const numbers = [];
  const re = /[+-]?(?:\d+\.\d+|\d+|\.\d+)(?:[eE][+-]?\d+)?/g;
  for (const match of String(text).matchAll(re)) numbers.push(Number(match[0]));
  return numbers;
}

function attrNumber(el, name, fallback = 0) {
  const value = el.getAttribute(name);
  if (value == null || value === "") return fallback;
  const number = parseFloat(value);
  return Number.isFinite(number) ? number : fallback;
}

function readViewBox(svg) {
  const raw = svg.getAttribute("viewBox");
  if (raw) {
    const [x, y, w, h] = parseNumberList(raw);
    if (w > 0 && h > 0) return { x: x || 0, y: y || 0, w, h };
  }
  const w = parseFloat(svg.getAttribute("width"));
  const h = parseFloat(svg.getAttribute("height"));
  if (w > 0 && h > 0) return { x: 0, y: 0, w, h };
  return { x: 0, y: 0, w: 24, h: 24 };
}

function paintOn(value, opacity) {
  if (opacity != null && Number(opacity) === 0) return false;
  if (!value) return false;
  const paint = value.trim().toLowerCase();
  return paint !== "none" && paint !== "transparent";
}

function lengthValue(value, warnings) {
  const text = String(value ?? "").trim();
  const number = parseFloat(text);
  if (!Number.isFinite(number)) return null;
  if (/%|em|ex|pt|cm|mm|in|pc/i.test(text)) {
    warnings.push(`Unit "${text}" is not supported. Stroke width was read as a bare number.`);
  }
  return number;
}

function mid(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function flattenCubic(p0, p1, p2, p3, tolerance, out, depth) {
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const len = Math.hypot(dx, dy) || 1;
  const d1 = Math.abs((p1.x - p0.x) * dy - (p1.y - p0.y) * dx) / len;
  const d2 = Math.abs((p2.x - p0.x) * dy - (p2.y - p0.y) * dx) / len;
  if (depth > 12 || Math.max(d1, d2) <= tolerance) {
    out.push(p3);
    return;
  }
  const a = mid(p0, p1);
  const b = mid(p1, p2);
  const c = mid(p2, p3);
  const d = mid(a, b);
  const e = mid(b, c);
  const f = mid(d, e);
  flattenCubic(p0, a, d, f, tolerance, out, depth + 1);
  flattenCubic(f, e, c, p3, tolerance, out, depth + 1);
}

function flattenQuad(p0, p1, p2, tolerance, out, depth) {
  const dx = p2.x - p0.x;
  const dy = p2.y - p0.y;
  const len = Math.hypot(dx, dy) || 1;
  const deviation = Math.abs((p1.x - p0.x) * dy - (p1.y - p0.y) * dx) / len;
  if (depth > 12 || deviation <= tolerance) {
    out.push(p2);
    return;
  }
  const a = mid(p0, p1);
  const b = mid(p1, p2);
  const c = mid(a, b);
  flattenQuad(p0, a, c, tolerance, out, depth + 1);
  flattenQuad(c, b, p2, tolerance, out, depth + 1);
}

function angleBetween(ux, uy, vx, vy) {
  const dot = ux * vx + uy * vy;
  const len = Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1;
  let angle = Math.acos(Math.min(1, Math.max(-1, dot / len)));
  if (ux * vy - uy * vx < 0) angle = -angle;
  return angle;
}

function sampleArc(x0, y0, rx, ry, rotation, large, sweep, x, y, tolerance) {
  if (Math.hypot(x - x0, y - y0) < 1e-9) return [];
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (rx < 1e-9 || ry < 1e-9) return [{ x, y }];

  const phi = (rotation * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx = (x0 - x) / 2;
  const dy = (y0 - y) / 2;
  const x1 = cosPhi * dx + sinPhi * dy;
  const y1 = -sinPhi * dx + cosPhi * dy;
  let rx2 = rx * rx;
  let ry2 = ry * ry;
  const x12 = x1 * x1;
  const y12 = y1 * y1;
  const lambda = x12 / rx2 + y12 / ry2;
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
    rx2 = rx * rx;
    ry2 = ry * ry;
  }
  const sign = large === sweep ? -1 : 1;
  const sq = Math.max(0, (rx2 * ry2 - rx2 * y12 - ry2 * x12) / (rx2 * y12 + ry2 * x12));
  const coef = sign * Math.sqrt(sq);
  const cx1 = coef * ((rx * y1) / ry);
  const cy1 = coef * (-(ry * x1) / rx);
  const cx = cosPhi * cx1 - sinPhi * cy1 + (x0 + x) / 2;
  const cy = sinPhi * cx1 + cosPhi * cy1 + (y0 + y) / 2;
  const theta1 = angleBetween(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let delta = angleBetween((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!sweep && delta > 0) delta -= Math.PI * 2;
  if (sweep && delta < 0) delta += Math.PI * 2;
  const steps = Math.max(2, Math.ceil(Math.abs(delta) * Math.sqrt(Math.max(rx, ry) / (8 * tolerance))));
  const points = [];
  for (let i = 1; i <= steps; i += 1) {
    const t = theta1 + (delta * i) / steps;
    const ex = Math.cos(t) * rx;
    const ey = Math.sin(t) * ry;
    points.push({
      x: cosPhi * ex - sinPhi * ey + cx,
      y: sinPhi * ex + cosPhi * ey + cy,
    });
  }
  points[points.length - 1] = { x, y };
  return points;
}

function pathCommands(d) {
  const tokens = [];
  const re = /[a-zA-Z]|[+-]?(?:\d+\.\d+|\d+|\.\d+)(?:[eE][+-]?\d+)?/g;
  for (const match of String(d).matchAll(re)) tokens.push(match[0]);
  return tokens;
}

function subpathsFromPath(d, tolerance) {
  const tokens = pathCommands(d);
  const subpaths = [];
  let i = 0;
  let command = "";
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let prevCtrl = null;
  let current = null;

  function read() {
    const value = Number(tokens[i]);
    i += 1;
    return value;
  }
  function start(x, y) {
    if (current && current.points.length) subpaths.push(current);
    current = { points: [{ x, y }], closed: false };
    cx = x;
    cy = y;
    sx = x;
    sy = y;
    prevCtrl = null;
  }
  function line(x, y) {
    if (!current) start(cx, cy);
    current.points.push({ x, y });
    cx = x;
    cy = y;
    prevCtrl = null;
  }
  function curve(c1, c2, end) {
    if (!current) start(cx, cy);
    const points = [];
    flattenCubic({ x: cx, y: cy }, c1, c2, end, tolerance, points, 0);
    current.points.push(...points);
    prevCtrl = c2;
    cx = end.x;
    cy = end.y;
  }
  function quad(control, end) {
    if (!current) start(cx, cy);
    const points = [];
    flattenQuad({ x: cx, y: cy }, control, end, tolerance, points, 0);
    current.points.push(...points);
    prevCtrl = control;
    cx = end.x;
    cy = end.y;
  }

  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i])) {
      command = tokens[i];
      i += 1;
    }
    if (!command) break;
    const relative = command === command.toLowerCase();
    const code = command.toUpperCase();
    if (code === "M") {
      const x = read() + (relative ? cx : 0);
      const y = read() + (relative ? cy : 0);
      start(x, y);
      command = relative ? "l" : "L";
    } else if (code === "L") {
      line(read() + (relative ? cx : 0), read() + (relative ? cy : 0));
    } else if (code === "H") {
      line(read() + (relative ? cx : 0), cy);
    } else if (code === "V") {
      line(cx, read() + (relative ? cy : 0));
    } else if (code === "C") {
      const c1 = { x: read() + (relative ? cx : 0), y: read() + (relative ? cy : 0) };
      const c2 = { x: read() + (relative ? cx : 0), y: read() + (relative ? cy : 0) };
      const end = { x: read() + (relative ? cx : 0), y: read() + (relative ? cy : 0) };
      curve(c1, c2, end);
    } else if (code === "S") {
      const c1 = prevCtrl
        ? { x: cx * 2 - prevCtrl.x, y: cy * 2 - prevCtrl.y }
        : { x: cx, y: cy };
      const c2 = { x: read() + (relative ? cx : 0), y: read() + (relative ? cy : 0) };
      const end = { x: read() + (relative ? cx : 0), y: read() + (relative ? cy : 0) };
      curve(c1, c2, end);
    } else if (code === "Q") {
      const control = { x: read() + (relative ? cx : 0), y: read() + (relative ? cy : 0) };
      const end = { x: read() + (relative ? cx : 0), y: read() + (relative ? cy : 0) };
      quad(control, end);
    } else if (code === "T") {
      const control = prevCtrl
        ? { x: cx * 2 - prevCtrl.x, y: cy * 2 - prevCtrl.y }
        : { x: cx, y: cy };
      const end = { x: read() + (relative ? cx : 0), y: read() + (relative ? cy : 0) };
      quad(control, end);
    } else if (code === "A") {
      const rx = read();
      const ry = read();
      const rotation = read();
      const large = read() !== 0;
      const sweep = read() !== 0;
      const x = read() + (relative ? cx : 0);
      const y = read() + (relative ? cy : 0);
      if (!current) start(cx, cy);
      current.points.push(...sampleArc(cx, cy, rx, ry, rotation, large, sweep, x, y, tolerance));
      cx = x;
      cy = y;
      prevCtrl = null;
    } else if (code === "Z") {
      if (current) {
        current.closed = true;
        if (current.points.length) {
          const first = current.points[0];
          const last = current.points[current.points.length - 1];
          if (Math.hypot(first.x - last.x, first.y - last.y) > 1e-6) {
            current.points.push({ x: sx, y: sy });
          }
        }
        subpaths.push(current);
        current = null;
      }
      cx = sx;
      cy = sy;
      prevCtrl = null;
    } else {
      break;
    }
  }
  if (current && current.points.length) subpaths.push(current);
  return subpaths;
}

function primitivePath(el) {
  const tag = el.tagName.toLowerCase();
  if (tag === "path") return el.getAttribute("d") || "";
  if (tag === "line") {
    return `M ${attrNumber(el, "x1")} ${attrNumber(el, "y1")} L ${attrNumber(el, "x2")} ${attrNumber(el, "y2")}`;
  }
  if (tag === "polyline" || tag === "polygon") {
    const nums = parseNumberList(el.getAttribute("points") || "");
    if (nums.length < 4) return "";
    let d = `M ${nums[0]} ${nums[1]}`;
    for (let i = 2; i < nums.length - 1; i += 2) d += ` L ${nums[i]} ${nums[i + 1]}`;
    if (tag === "polygon") d += " Z";
    return d;
  }
  if (tag === "rect") {
    const x = attrNumber(el, "x");
    const y = attrNumber(el, "y");
    const w = attrNumber(el, "width");
    const h = attrNumber(el, "height");
    if (!(w > 0) || !(h > 0)) return "";
    let rx = el.hasAttribute("rx") ? attrNumber(el, "rx") : NaN;
    let ry = el.hasAttribute("ry") ? attrNumber(el, "ry") : NaN;
    if (!Number.isFinite(rx)) rx = Number.isFinite(ry) ? ry : 0;
    if (!Number.isFinite(ry)) ry = rx;
    rx = Math.min(Math.max(rx, 0), w / 2);
    ry = Math.min(Math.max(ry, 0), h / 2);
    if (rx <= 0 || ry <= 0) return `M ${x} ${y} H ${x + w} V ${y + h} H ${x} Z`;
    return [
      `M ${x + rx} ${y}`,
      `H ${x + w - rx}`,
      `A ${rx} ${ry} 0 0 1 ${x + w} ${y + ry}`,
      `V ${y + h - ry}`,
      `A ${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}`,
      `H ${x + rx}`,
      `A ${rx} ${ry} 0 0 1 ${x} ${y + h - ry}`,
      `V ${y + ry}`,
      `A ${rx} ${ry} 0 0 1 ${x + rx} ${y} Z`,
    ].join(" ");
  }
  if (tag === "circle" || tag === "ellipse") {
    const cx = attrNumber(el, "cx");
    const cy = attrNumber(el, "cy");
    const rx = tag === "circle" ? attrNumber(el, "r") : attrNumber(el, "rx");
    const ry = tag === "circle" ? rx : attrNumber(el, "ry");
    if (!(rx > 0) || !(ry > 0)) return "";
    return `M ${cx + rx} ${cy} A ${rx} ${ry} 0 1 1 ${cx - rx} ${cy} A ${rx} ${ry} 0 1 1 ${cx + rx} ${cy} Z`;
  }
  return "";
}

function transformSubpaths(subpaths, matrix) {
  return subpaths.map((subpath) => ({
    closed: subpath.closed,
    points: subpath.points.map((point) => applyMatrix(matrix, point)),
  }));
}

function once(warnings, message) {
  if (!warnings.includes(message)) warnings.push(message);
}

function addShape(shapes, warnings, style, subpaths, matrix) {
  const transformed = transformSubpaths(subpaths, matrix).map((subpath) => {
    const first = subpath.points[0];
    const last = subpath.points[subpath.points.length - 1];
    const closed =
      subpath.closed ||
      (first && last && subpath.points.length > 2 && Math.hypot(first.x - last.x, first.y - last.y) < 1e-4);
    return { ...subpath, closed };
  });
  const fill = paintOn(style.fill, style["fill-opacity"]) && paintOn(style.fill, style.opacity);
  const stroke = paintOn(style.stroke, style["stroke-opacity"]) && paintOn(style.stroke, style.opacity);
  if (fill && /url\(/i.test(style.fill)) {
    once(warnings, "Gradients and patterns become a solid fill. Color is not stored in the font.");
  }
  if (stroke && /url\(/i.test(style.stroke)) {
    once(warnings, "Gradients and patterns become a solid fill. Color is not stored in the font.");
  }
  if (fill) {
    if (style["fill-rule"] === "evenodd") {
      once(warnings, "fill-rule: evenodd may not match the font fill.");
    }
    const contours = transformed
      .filter((subpath) => subpath.closed && subpath.points.length >= 3)
      .map((subpath) => {
        const points = subpath.points.slice();
        const first = points[0];
        const last = points[points.length - 1];
        if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-4) points.pop();
        return points;
      })
      .filter((points) => points.length >= 3);
    if (contours.length) shapes.push({ kind: "fill", contours });
  }
  if (stroke) {
    const width = lengthValue(style["stroke-width"], warnings);
    const scaled = (width == null ? 1 : width) * matrixScale(matrix);
    if (scaled > 0) {
      const cap = ["round", "square", "butt"].includes(style["stroke-linecap"])
        ? style["stroke-linecap"]
        : "butt";
      const join = ["round", "bevel", "miter"].includes(style["stroke-linejoin"])
        ? style["stroke-linejoin"]
        : "miter";
      const miterLimit = Number(style["stroke-miterlimit"]);
      shapes.push({
        kind: "stroke",
        width: scaled,
        cap,
        join,
        miterLimit: Number.isFinite(miterLimit) ? miterLimit : 4,
        subpaths: transformed.filter((subpath) => subpath.points.length >= (subpath.closed ? 3 : 2)),
      });
    }
  }
}

function walk(el, parentStyle, parentMatrix, shapes, warnings, doc, stack) {
  const tag = el.tagName.toLowerCase();
  if (SKIP_TAGS.has(tag)) return;
  const style = elementStyle(el, parentStyle);
  if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return;
  const matrix = multiply(parentMatrix, parseTransform(el.getAttribute("transform")));

  if (tag === "use") {
    const href = el.getAttribute("href") || el.getAttribute("xlink:href") || "";
    if (!href.startsWith("#")) {
      once(warnings, "External use references were skipped.");
      return;
    }
    const id = href.slice(1);
    if (stack.has(id)) return;
    const ref = doc.getElementById(id);
    if (!ref) {
      once(warnings, `Element #${id} was not found.`);
      return;
    }
    stack.add(id);
    const used = multiply(matrix, translate(attrNumber(el, "x"), attrNumber(el, "y")));
    if (ref.tagName.toLowerCase() === "symbol" || ref.tagName.toLowerCase() === "svg") {
      const childStyle = elementStyle(ref, style);
      for (const child of ref.children) walk(child, childStyle, used, shapes, warnings, doc, stack);
    } else {
      walk(ref, style, used, shapes, warnings, doc, stack);
    }
    stack.delete(id);
    return;
  }

  if (tag === "image" || tag === "text" || tag === "foreignobject") {
    once(warnings, "Text and images inside the SVG are skipped.");
    return;
  }

  if (tag === "g" || tag === "a" || tag === "svg") {
    for (const child of el.children) walk(child, style, matrix, shapes, warnings, doc, stack);
    return;
  }

  const d = primitivePath(el);
  if (!d) return;
  const subpaths = subpathsFromPath(d, FLATTEN_TOLERANCE / Math.max(matrixScale(matrix), 1e-6));
  if (subpaths.length) addShape(shapes, warnings, style, subpaths, matrix);
}

export function extractSvgs(text) {
  const found = [];
  const re = /<svg\b[^>]*>[\s\S]*?<\/svg>/gi;
  for (const match of String(text).matchAll(re)) found.push(match[0]);
  return found;
}

export function parseSvg(svgText) {
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  if (doc.querySelector("parsererror")) throw new Error("Could not parse the SVG");
  const svg = doc.querySelector("svg");
  if (!svg) throw new Error("The data has no SVG");
  const warnings = [];
  if (svg.querySelector("style")) {
    warnings.push("CSS inside the SVG is ignored. Use fill, stroke, and stroke-width attributes.");
  }
  const shapes = [];
  const rootStyle = elementStyle(svg, defaultStyle());
  for (const child of svg.children) {
    walk(child, rootStyle, IDENTITY, shapes, warnings, doc, new Set());
  }
  if (!shapes.length) throw new Error("The SVG has no outlines that can go into a font");
  const hasStroke = shapes.some((shape) => shape.kind === "stroke");
  const hasFill = shapes.some((shape) => shape.kind === "fill");
  const strokeWidths = [
    ...new Set(
      shapes
        .filter((shape) => shape.kind === "stroke")
        .map((shape) => Math.round(shape.width * 1000) / 1000),
    ),
  ];
  return { viewBox: readViewBox(svg), shapes, warnings, hasStroke, hasFill, strokeWidths };
}

export function contoursAtWeight(geometry, weight = WEIGHT_DEFAULT) {
  const width = Number(weight);
  const contours = [];
  for (const shape of geometry.shapes) {
    if (shape.kind === "fill") {
      for (const contour of shape.contours) contours.push(contour.map((point) => ({ ...point })));
      continue;
    }
    for (const subpath of shape.subpaths) {
      contours.push(
        ...expandStroke(subpath.points, subpath.closed, width, shape.cap, shape.join, shape.miterLimit),
      );
    }
  }
  return contours.filter((contour) => contour.length >= 3);
}

export function contourBounds(contours) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const contour of contours) {
    for (const point of contour) {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY };
}

export function contoursToPath(contours) {
  return contours
    .map((contour) => {
      const body = contour
        .map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(3)} ${point.y.toFixed(3)}`)
        .join("");
      return `${body}Z`;
    })
    .join("");
}
