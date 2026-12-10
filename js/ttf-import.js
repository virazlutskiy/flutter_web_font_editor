const ON_CURVE = 0x01;
const X_SHORT = 0x02;
const Y_SHORT = 0x04;
const REPEAT = 0x08;
const X_SAME = 0x10;
const Y_SAME = 0x20;
const ARG_WORDS = 0x0001;
const ARGS_XY = 0x0002;
const ROUND_XY = 0x0004;
const WE_HAVE_SCALE = 0x0008;
const MORE_COMPONENTS = 0x0020;
const WE_HAVE_XY_SCALE = 0x0040;
const WE_HAVE_2X2 = 0x0080;
const MAX_GLYPHS = 500;

class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  u8(offset) {
    return this.view.getUint8(offset);
  }

  i8(offset) {
    return this.view.getInt8(offset);
  }

  u16(offset) {
    return this.view.getUint16(offset);
  }

  i16(offset) {
    return this.view.getInt16(offset);
  }

  u32(offset) {
    return this.view.getUint32(offset);
  }

  i32(offset) {
    return this.view.getInt32(offset);
  }

  tag(offset) {
    return String.fromCharCode(this.u8(offset), this.u8(offset + 1), this.u8(offset + 2), this.u8(offset + 3));
  }

  f2dot14(offset) {
    return this.i16(offset) / 16384;
  }
}

function tablesOf(reader) {
  const scaler = reader.tag(0);
  if (scaler === "OTTO") {
    throw new Error("This is a CFF font. A TTF with glyf outlines is required.");
  }
  if (scaler === "ttcf") {
    throw new Error("TTC collections are not supported yet. A single TTF is required.");
  }
  if (scaler !== "\u0000\u0001\u0000\u0000" && scaler !== "true") {
    throw new Error("This file does not look like a TTF.");
  }
  const count = reader.u16(4);
  const tables = new Map();
  for (let index = 0; index < count; index += 1) {
    const at = 12 + index * 16;
    tables.set(reader.tag(at), { offset: reader.u32(at + 8), length: reader.u32(at + 12) });
  }
  return tables;
}

function requireTable(tables, tag) {
  const table = tables.get(tag);
  if (!table) throw new Error(`The font is missing the ${tag} table.`);
  return table;
}

function readCmap4(reader, pos) {
  const segCount = reader.u16(pos + 6) / 2;
  let cursor = pos + 14;
  const end = [];
  const start = [];
  const delta = [];
  const rangeOffset = [];
  const rangePos = [];
  for (let index = 0; index < segCount; index += 1) end.push(reader.u16(cursor + index * 2));
  cursor += segCount * 2 + 2;
  for (let index = 0; index < segCount; index += 1) start.push(reader.u16(cursor + index * 2));
  cursor += segCount * 2;
  for (let index = 0; index < segCount; index += 1) delta.push(reader.i16(cursor + index * 2));
  cursor += segCount * 2;
  for (let index = 0; index < segCount; index += 1) {
    rangePos.push(cursor + index * 2);
    rangeOffset.push(reader.u16(cursor + index * 2));
  }
  const map = new Map();
  for (let index = 0; index < segCount && map.size < 3000; index += 1) {
    for (let code = start[index]; code <= end[index] && map.size < 3000; code += 1) {
      if (code === 0xffff) break;
      let glyphId = 0;
      if (rangeOffset[index] === 0) glyphId = (code + delta[index]) & 0xffff;
      else {
        const at = rangePos[index] + rangeOffset[index] + (code - start[index]) * 2;
        glyphId = reader.u16(at);
        if (glyphId !== 0) glyphId = (glyphId + delta[index]) & 0xffff;
      }
      if (glyphId !== 0 && !map.has(glyphId)) map.set(glyphId, code);
    }
  }
  return map;
}

function readCmap12(reader, pos) {
  const groups = reader.u32(pos + 12);
  const map = new Map();
  let cursor = pos + 16;
  for (let index = 0; index < groups && map.size < 3000; index += 1) {
    const start = reader.u32(cursor);
    const end = reader.u32(cursor + 4);
    let glyphId = reader.u32(cursor + 8);
    cursor += 12;
    for (let code = start; code <= end && map.size < 3000; code += 1) {
      if (!map.has(glyphId)) map.set(glyphId, code);
      glyphId += 1;
    }
  }
  return map;
}

function readCmap(reader, table) {
  const start = table.offset;
  const count = reader.u16(start + 2);
  let best = null;
  for (let index = 0; index < count; index += 1) {
    const platform = reader.u16(start + 4 + index * 8);
    const encoding = reader.u16(start + 6 + index * 8);
    const offset = reader.u32(start + 8 + index * 8);
    const format = reader.u16(start + offset);
    let score = 0;
    if (format === 12 && platform === 3 && encoding === 10) score = 4;
    else if (format === 4 && platform === 3 && encoding === 1) score = 3;
    else if ((format === 4 || format === 12) && platform === 0) score = 2;
    else if (format === 4 || format === 12) score = 1;
    if (!best || score > best.score) best = { score, format, pos: start + offset };
  }
  if (!best || best.score === 0) return new Map();
  return best.format === 12 ? readCmap12(reader, best.pos) : readCmap4(reader, best.pos);
}

function readName(reader, table) {
  if (!table) return "";
  const start = table.offset;
  const count = reader.u16(start + 2);
  const stringOffset = reader.u16(start + 4);
  let fallback = "";
  for (let index = 0; index < count; index += 1) {
    const at = start + 6 + index * 12;
    const platform = reader.u16(at);
    const nameId = reader.u16(at + 6);
    const length = reader.u16(at + 8);
    const offset = reader.u16(at + 10);
    if (nameId !== 16 && nameId !== 1) continue;
    if (platform !== 3 && platform !== 0) continue;
    let text = "";
    const from = start + stringOffset + offset;
    for (let byte = 0; byte < length; byte += 2) {
      text += String.fromCharCode(reader.u16(from + byte));
    }
    if (nameId === 16 && text.trim()) return text.trim();
    if (!fallback && text.trim()) fallback = text.trim();
  }
  return fallback;
}

function readPostNames(reader, table, glyphCount) {
  const names = new Array(glyphCount).fill("");
  if (!table) return names;
  const format = reader.u32(table.offset);
  if (format !== 0x00020000) return names;
  const count = Math.min(reader.u16(table.offset + 32), glyphCount);
  const indexes = [];
  for (let index = 0; index < count; index += 1) indexes.push(reader.u16(table.offset + 34 + index * 2));
  const strings = [];
  let cursor = table.offset + 34 + count * 2;
  const end = table.offset + table.length;
  while (cursor < end) {
    const length = reader.u8(cursor);
    let text = "";
    for (let byte = 0; byte < length && cursor + 1 + byte < end; byte += 1) {
      text += String.fromCharCode(reader.u8(cursor + 1 + byte));
    }
    strings.push(text);
    cursor += 1 + length;
  }
  indexes.forEach((nameIndex, glyphId) => {
    if (nameIndex >= 258) names[glyphId] = strings[nameIndex - 258] || "";
  });
  return names;
}

function readAxes(reader, table) {
  if (!table || table.length < 16) return [];
  const start = table.offset;
  const axisCount = reader.u16(start + 8);
  const axisSize = reader.u16(start + 10);
  const array = start + reader.u16(start + 4);
  const axes = [];
  for (let index = 0; index < axisCount; index += 1) {
    const at = array + index * axisSize;
    axes.push({
      tag: reader.tag(at),
      min: reader.i32(at + 4) / 65536,
      default: reader.i32(at + 8) / 65536,
      max: reader.i32(at + 12) / 65536,
    });
  }
  return axes;
}

function flattenQuad(start, control, end, out) {
  const dx = start.x - 2 * control.x + end.x;
  const dy = start.y - 2 * control.y + end.y;
  if (dx * dx + dy * dy <= 4) {
    out.push({ x: end.x, y: end.y, on: true });
    return;
  }
  const a = { x: (start.x + control.x) / 2, y: (start.y + control.y) / 2 };
  const b = { x: (control.x + end.x) / 2, y: (control.y + end.y) / 2 };
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  flattenQuad(start, a, mid, out);
  flattenQuad(mid, b, end, out);
}

function polygonFrom(raw) {
  if (!raw.length) return [];
  if (raw.every((point) => point.on)) return raw.map((point) => ({ x: point.x, y: point.y, on: true }));
  const points = raw.slice();
  if (!points[0].on) {
    const last = points[points.length - 1];
    if (last.on) points.unshift(points.pop());
    else {
      points.unshift({
        x: (points[0].x + last.x) / 2,
        y: (points[0].y + last.y) / 2,
        on: true,
      });
    }
  }
  const polygon = [{ x: points[0].x, y: points[0].y, on: true }];
  let index = 1;
  while (index < points.length) {
    if (points[index].on) {
      polygon.push({ x: points[index].x, y: points[index].y, on: true });
      index += 1;
      continue;
    }
    const control = points[index];
    let end;
    if (index + 1 < points.length && points[index + 1].on) {
      end = points[index + 1];
      index += 2;
    } else if (index + 1 < points.length) {
      end = {
        x: (control.x + points[index + 1].x) / 2,
        y: (control.y + points[index + 1].y) / 2,
        on: true,
      };
      index += 1;
    } else {
      end = points[0];
      index += 1;
    }
    flattenQuad(polygon[polygon.length - 1], control, end, polygon);
  }
  return polygon;
}

function readSimple(reader, offset, glyphEnd) {
  const contours = reader.i16(offset);
  let cursor = offset + 10;
  const ends = [];
  for (let index = 0; index < contours; index += 1) {
    ends.push(reader.u16(cursor));
    cursor += 2;
  }
  const instructionLength = reader.u16(cursor);
  cursor += 2 + instructionLength;
  const pointCount = ends.length ? ends[ends.length - 1] + 1 : 0;
  const flags = [];
  while (flags.length < pointCount) {
    if (cursor >= glyphEnd) break;
    const flag = reader.u8(cursor);
    cursor += 1;
    let times = 1;
    if (flag & REPEAT) {
      times += reader.u8(cursor);
      cursor += 1;
    }
    for (let index = 0; index < times && flags.length < pointCount; index += 1) flags.push(flag);
  }
  let x = 0;
  const xs = [];
  for (const flag of flags) {
    if (flag & X_SHORT) {
      const delta = reader.u8(cursor);
      cursor += 1;
      x += flag & X_SAME ? delta : -delta;
    } else if (flag & X_SAME) {
      x += 0;
    } else {
      x += reader.i16(cursor);
      cursor += 2;
    }
    xs.push(x);
  }
  let y = 0;
  const raw = [];
  for (let index = 0; index < flags.length; index += 1) {
    const flag = flags[index];
    if (flag & Y_SHORT) {
      const delta = reader.u8(cursor);
      cursor += 1;
      y += flag & Y_SAME ? delta : -delta;
    } else if (flag & Y_SAME) {
      y += 0;
    } else {
      y += reader.i16(cursor);
      cursor += 2;
    }
    raw.push({ x: xs[index], y, on: Boolean(flag & ON_CURVE) });
  }
  const result = [];
  let from = 0;
  for (const end of ends) {
    const contour = raw.slice(from, end + 1);
    if (contour.length) result.push(contour);
    from = end + 1;
  }
  return result;
}

function readGlyph(reader, glyf, loca, index, stack, warnings) {
  const start = loca[index];
  const end = loca[index + 1];
  if (end <= start) return { simple: true, contours: [] };
  const offset = glyf.offset + start;
  const glyphEnd = glyf.offset + end;
  const contours = reader.i16(offset);
  if (contours >= 0) return { simple: true, contours: readSimple(reader, offset, glyphEnd) };
  if (stack.has(index) || stack.size > 8) return { simple: false, contours: [] };
  stack.add(index);
  const collected = [];
  let cursor = offset + 10;
  let more = true;
  while (more && cursor + 4 <= glyphEnd) {
    const flags = reader.u16(cursor);
    const component = reader.u16(cursor + 2);
    cursor += 4;
    let dx = 0;
    let dy = 0;
    if (flags & ARG_WORDS) {
      dx = reader.i16(cursor);
      dy = reader.i16(cursor + 2);
      cursor += 4;
    } else {
      dx = reader.i8(cursor);
      dy = reader.i8(cursor + 1);
      cursor += 2;
    }
    let xx = 1;
    let xy = 0;
    let yx = 0;
    let yy = 1;
    if (flags & WE_HAVE_SCALE) {
      xx = yy = reader.f2dot14(cursor);
      cursor += 2;
    } else if (flags & WE_HAVE_XY_SCALE) {
      xx = reader.f2dot14(cursor);
      yy = reader.f2dot14(cursor + 2);
      cursor += 4;
    } else if (flags & WE_HAVE_2X2) {
      xx = reader.f2dot14(cursor);
      xy = reader.f2dot14(cursor + 2);
      yx = reader.f2dot14(cursor + 4);
      yy = reader.f2dot14(cursor + 6);
      cursor += 8;
    }
    if (flags & ROUND_XY) {
      dx = Math.round(dx);
      dy = Math.round(dy);
    }
    if (flags & ARGS_XY) {
      const parts = readGlyph(reader, glyf, loca, component, stack, warnings);
      for (const part of parts.contours) {
        collected.push(part.map((point) => ({
          x: xx * point.x + xy * point.y + dx,
          y: yx * point.x + yy * point.y + dy,
          on: point.on,
        })));
      }
    } else if (!warnings.includes("compound-match")) {
      warnings.push("compound-match");
    }
    more = Boolean(flags & MORE_COMPONENTS);
  }
  stack.delete(index);
  return { simple: false, contours: collected };
}

function flattenContours(contours) {
  return contours.map((contour) => polygonFrom(contour)).filter((contour) => contour.length >= 3);
}

function readEmBox(reader, tables, unitsPerEm) {
  let ascent = unitsPerEm;
  let descent = 0;
  const hhea = tables.get("hhea");
  if (hhea && hhea.length >= 8) {
    ascent = reader.i16(hhea.offset + 4);
    descent = reader.i16(hhea.offset + 6);
  }
  const os2 = tables.get("OS/2");
  if (os2 && os2.length >= 72 && (reader.u16(os2.offset + 62) & 0x80)) {
    ascent = reader.i16(os2.offset + 68);
    descent = reader.i16(os2.offset + 70);
  }
  if (!(ascent > descent)) return { ascent: unitsPerEm, descent: 0 };
  return { ascent, descent };
}

function toSvgContours(contours, unitsPerEm, ascent, descent) {
  const span = ascent - descent;
  return contours
    .map((contour) => contour.map((point) => ({
      x: point.x,
      y: span ? ((ascent - point.y) / span) * unitsPerEm : unitsPerEm - point.y,
      on: true,
    })))
    .filter((contour) => contour.length >= 3);
}

function readGvar(reader, table) {
  if (!table || table.length < 20) return null;
  const start = table.offset;
  const axisCount = reader.u16(start + 4);
  const sharedCount = reader.u16(start + 6);
  const sharedAt = start + reader.u32(start + 8);
  const glyphCount = reader.u16(start + 12);
  const longOffsets = Boolean(reader.u16(start + 14) & 1);
  const dataArray = start + reader.u32(start + 16);
  const offsets = [];
  for (let index = 0; index <= glyphCount; index += 1) {
    offsets.push(longOffsets ? reader.u32(start + 20 + index * 4) : reader.u16(start + 20 + index * 2) * 2);
  }
  const shared = [];
  for (let index = 0; index < sharedCount; index += 1) {
    const tuple = [];
    for (let axis = 0; axis < axisCount; axis += 1) tuple.push(reader.f2dot14(sharedAt + (index * axisCount + axis) * 2));
    shared.push(tuple);
  }
  return { axisCount, shared, offsets, dataArray };
}

function readPointNumbers(reader, offset) {
  let cursor = offset;
  let count = reader.u8(cursor);
  cursor += 1;
  if (count & 0x80) {
    count = ((count & 0x7f) << 8) | reader.u8(cursor);
    cursor += 1;
  }
  if (count === 0) return { points: null, cursor };
  const raw = [];
  while (raw.length < count) {
    const header = reader.u8(cursor);
    cursor += 1;
    const run = (header & 0x7f) + 1;
    const words = Boolean(header & 0x80);
    for (let index = 0; index < run && raw.length < count; index += 1) {
      raw.push(words ? reader.u16(cursor) : reader.u8(cursor));
      cursor += words ? 2 : 1;
    }
  }
  const points = [];
  let current = 0;
  for (const delta of raw) {
    current += delta;
    points.push(current);
  }
  return { points, cursor };
}

function readPackedDeltas(reader, offset, count) {
  const values = [];
  let cursor = offset;
  while (values.length < count) {
    const header = reader.u8(cursor);
    cursor += 1;
    const run = (header & 0x3f) + 1;
    if (header & 0x80) {
      for (let index = 0; index < run && values.length < count; index += 1) values.push(0);
    } else if (header & 0x40) {
      for (let index = 0; index < run && values.length < count; index += 1) {
        values.push(reader.i16(cursor));
        cursor += 2;
      }
    } else {
      for (let index = 0; index < run && values.length < count; index += 1) {
        values.push(reader.i8(cursor));
        cursor += 1;
      }
    }
  }
  return { values, cursor };
}

function readGlyphTuples(reader, gvar, glyphId, pointCount) {
  if (!gvar || glyphId < 0 || glyphId + 1 >= gvar.offsets.length) return [];
  const from = gvar.offsets[glyphId];
  const to = gvar.offsets[glyphId + 1];
  if (to <= from) return [];
  const base = gvar.dataArray + from;
  const rawCount = reader.u16(base);
  const dataOffset = reader.u16(base + 2);
  const count = rawCount & 0x0fff;
  let dataPos = base + dataOffset;
  let sharedPoints = [];
  if (rawCount & 0x8000) {
    const decoded = readPointNumbers(reader, dataPos);
    sharedPoints = decoded.points;
    dataPos = decoded.cursor;
  }
  let headerPos = base + 4;
  const tuples = [];
  for (let index = 0; index < count; index += 1) {
    const dataSize = reader.u16(headerPos);
    const flags = reader.u16(headerPos + 2);
    let cursor = headerPos + 4;
    let peak;
    if (flags & 0x8000) {
      peak = [];
      for (let axis = 0; axis < gvar.axisCount; axis += 1) {
        peak.push(reader.f2dot14(cursor));
        cursor += 2;
      }
    } else {
      peak = gvar.shared[flags & 0x0fff] || new Array(gvar.axisCount).fill(0);
    }
    let start;
    let end;
    if (flags & 0x4000) {
      start = [];
      end = [];
      for (let axis = 0; axis < gvar.axisCount; axis += 1) {
        start.push(reader.f2dot14(cursor));
        cursor += 2;
      }
      for (let axis = 0; axis < gvar.axisCount; axis += 1) {
        end.push(reader.f2dot14(cursor));
        cursor += 2;
      }
    } else {
      start = peak.map((value) => Math.min(value, 0));
      end = peak.map((value) => Math.max(value, 0));
    }
    let points = sharedPoints;
    let at = dataPos;
    if (flags & 0x2000) {
      const decoded = readPointNumbers(reader, at);
      points = decoded.points;
      at = decoded.cursor;
    }
    const indexed = points || Array.from({ length: pointCount }, (_, point) => point);
    const dx = readPackedDeltas(reader, at, indexed.length);
    const dy = readPackedDeltas(reader, dx.cursor, indexed.length);
    const deltas = new Array(pointCount).fill(null);
    indexed.forEach((point, deltaIndex) => {
      if (point >= 0 && point < pointCount) deltas[point] = { x: dx.values[deltaIndex], y: dy.values[deltaIndex] };
    });
    tuples.push({ peak, start, end, deltas });
    headerPos = cursor;
    dataPos += dataSize;
  }
  return tuples;
}

function tupleScalar(tuple, location) {
  let scalar = 1;
  for (let index = 0; index < location.length; index += 1) {
    const peak = tuple.peak[index] || 0;
    const start = tuple.start[index] || 0;
    const end = tuple.end[index] || 0;
    const value = location[index] || 0;
    if (peak === 0 || value === peak) continue;
    if (value <= start || value >= end) return 0;
    if (value < peak) scalar *= (value - start) / (peak - start);
    else scalar *= (end - value) / (end - peak);
  }
  return scalar;
}

function iupSegment(coords, rc1, rd1, rc2, rd2) {
  const out = coords.map(() => ({ x: 0, y: 0 }));
  for (const axis of ["x", "y"]) {
    let x1 = rc1[axis];
    let x2 = rc2[axis];
    let d1 = rd1[axis];
    let d2 = rd2[axis];
    if (x1 === x2) {
      const delta = d1 === d2 ? d1 : 0;
      for (let index = 0; index < coords.length; index += 1) out[index][axis] = delta;
      continue;
    }
    if (x1 > x2) {
      const swapX = x1;
      x1 = x2;
      x2 = swapX;
      const swapD = d1;
      d1 = d2;
      d2 = swapD;
    }
    const scale = (d2 - d1) / (x2 - x1);
    for (let index = 0; index < coords.length; index += 1) {
      const x = coords[index][axis];
      if (x <= x1) out[index][axis] = d1;
      else if (x >= x2) out[index][axis] = d2;
      else out[index][axis] = d1 + (x - x1) * scale;
    }
  }
  return out;
}

function iupContour(deltas, coords) {
  if (deltas.every((delta) => delta)) return deltas;
  const indices = [];
  deltas.forEach((delta, index) => {
    if (delta) indices.push(index);
  });
  if (!indices.length) return coords.map(() => ({ x: 0, y: 0 }));
  const out = [];
  let start = indices[0];
  if (start !== 0) {
    out.push(...iupSegment(
      coords.slice(0, start),
      coords[start],
      deltas[start],
      coords[indices[indices.length - 1]],
      deltas[indices[indices.length - 1]],
    ));
  }
  out.push(deltas[start]);
  for (let index = 1; index < indices.length; index += 1) {
    const end = indices[index];
    if (end - start > 1) {
      out.push(...iupSegment(coords.slice(start + 1, end), coords[start], deltas[start], coords[end], deltas[end]));
    }
    out.push(deltas[end]);
    start = end;
  }
  if (start !== coords.length - 1) {
    out.push(...iupSegment(coords.slice(start + 1), coords[start], deltas[start], coords[indices[0]], deltas[indices[0]]));
  }
  return out;
}

function iupDelta(deltas, coords, ends) {
  const allEnds = [...ends, coords.length - 4, coords.length - 3, coords.length - 2, coords.length - 1];
  const out = [];
  let start = 0;
  for (const end of allEnds) {
    out.push(...iupContour(deltas.slice(start, end + 1), coords.slice(start, end + 1)));
    start = end + 1;
  }
  return out;
}

function varyContours(contours, tuples, location) {
  const points = contours.flat();
  const ends = [];
  let count = 0;
  for (const contour of contours) {
    count += contour.length;
    ends.push(count - 1);
  }
  const coords = points.map((point) => ({ x: point.x, y: point.y }));
  for (let index = 0; index < 4; index += 1) coords.push({ x: 0, y: 0 });
  const sum = points.map((point) => ({ x: point.x, y: point.y, on: point.on }));
  for (const tuple of tuples) {
    const scalar = tupleScalar(tuple, location);
    if (!scalar) continue;
    const scaled = tuple.deltas.map((delta) => (delta ? { x: delta.x * scalar, y: delta.y * scalar } : null));
    const inferred = iupDelta(scaled, coords, ends);
    for (let index = 0; index < points.length; index += 1) {
      sum[index].x += inferred[index]?.x || 0;
      sum[index].y += inferred[index]?.y || 0;
    }
  }
  const result = [];
  let cursor = 0;
  for (const contour of contours) {
    result.push(sum.slice(cursor, cursor + contour.length).map((point) => ({
      x: Math.round(point.x),
      y: Math.round(point.y),
      on: point.on,
    })));
    cursor += contour.length;
  }
  return result;
}

function contoursEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].length !== b[i].length) return false;
    for (let j = 0; j < a[i].length; j += 1) {
      if (Math.abs(a[i][j].x - b[i][j].x) > 0.49 || Math.abs(a[i][j].y - b[i][j].y) > 0.49) return false;
    }
  }
  return true;
}

function mastersFromGvar(contours, reader, gvar, glyphId, axisCount, wghtIndex) {
  const pointCount = contours.reduce((sum, contour) => sum + contour.length, 0) + 4;
  const tuples = readGlyphTuples(reader, gvar, glyphId, pointCount);
  if (!tuples.length) return { min: null, mid: contours, max: null };
  const at = (weight) => {
    const location = new Array(axisCount).fill(0);
    location[wghtIndex] = weight;
    return varyContours(contours, tuples, location);
  };
  const mid = contours.map((contour) => contour.map((point) => ({
    x: Math.round(point.x),
    y: Math.round(point.y),
    on: point.on,
  })));
  let thin = at(-1);
  let bold = at(1);
  if (contoursEqual(thin, mid)) {
    const peaks = [...new Set(tuples.map((tuple) => tuple.peak[wghtIndex] || 0).filter((peak) => peak < -0.001))].sort((a, b) => a - b);
    for (const peak of peaks) {
      const trial = at(peak);
      if (!contoursEqual(trial, mid)) {
        thin = trial;
        break;
      }
    }
  }
  if (contoursEqual(bold, mid)) {
    const peaks = [...new Set(tuples.map((tuple) => tuple.peak[wghtIndex] || 0).filter((peak) => peak > 0.001))].sort((a, b) => b - a);
    for (const peak of peaks) {
      const trial = at(peak);
      if (!contoursEqual(trial, mid)) {
        bold = trial;
        break;
      }
    }
  }
  return {
    min: contoursEqual(thin, mid) ? null : thin,
    mid,
    max: contoursEqual(bold, mid) ? null : bold,
  };
}

export function parseTtf(bytes) {
  const reader = new Reader(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const tables = tablesOf(reader);
  const head = requireTable(tables, "head");
  const locaTable = requireTable(tables, "loca");
  const glyf = requireTable(tables, "glyf");
  const maxp = requireTable(tables, "maxp");
  const unitsPerEm = reader.u16(head.offset + 18) || 1000;
  const emBox = readEmBox(reader, tables, unitsPerEm);
  const longLoca = reader.i16(head.offset + 50) === 1;
  const glyphCount = reader.u16(maxp.offset + 4);
  const loca = [];
  for (let index = 0; index <= glyphCount; index += 1) {
    loca.push(longLoca ? reader.u32(locaTable.offset + index * 4) : reader.u16(locaTable.offset + index * 2) * 2);
  }
  const cmapTable = requireTable(tables, "cmap");
  const cmap = readCmap(reader, cmapTable);
  const postNames = readPostNames(reader, tables.get("post"), glyphCount);
  const axes = readAxes(reader, tables.get("fvar"));
  const wghtIndex = axes.findIndex((axis) => axis.tag === "wght");
  const gvar = readGvar(reader, tables.get("gvar"));
  const warnings = [];
  const glyphs = [];
  let skipped = 0;
  let truncated = false;
  let seen = 0;
  let compoundVariations = false;
  for (const [glyphId, codepoint] of cmap) {
    seen += 1;
    if (glyphId <= 0 || glyphId >= glyphCount || codepoint < 0x21 || codepoint > 0xfffd || (codepoint >= 0xd800 && codepoint <= 0xdfff)) {
      skipped += 1;
      continue;
    }
    let outline = null;
    try {
      outline = readGlyph(reader, glyf, loca, glyphId, new Set(), warnings);
    } catch {
      skipped += 1;
      continue;
    }
    if (!outline.contours.length) {
      skipped += 1;
      continue;
    }
    let masters = { min: null, mid: outline.contours, max: null };
    if (outline.simple && gvar && wghtIndex >= 0) {
      try {
        masters = mastersFromGvar(outline.contours, reader, gvar, glyphId, axes.length, wghtIndex);
      } catch {
        masters = { min: null, mid: outline.contours, max: null };
      }
    } else if (!outline.simple && gvar && (gvar.offsets[glyphId + 1] || 0) > (gvar.offsets[glyphId] || 0)) {
      compoundVariations = true;
    }
    const paint = (contours) => (contours ? toSvgContours(flattenContours(contours), unitsPerEm, emBox.ascent, emBox.descent) : null);
    const painted = {
      min: paint(masters.min),
      mid: paint(masters.mid),
      max: paint(masters.max),
    };
    if (!painted.mid?.length && !painted.min?.length && !painted.max?.length) {
      skipped += 1;
      continue;
    }
    const custom = (postNames[glyphId] || "").replace(/\0/g, "").trim();
    const name = custom && custom !== ".notdef"
      ? custom
      : `u${codepoint.toString(16).toUpperCase().padStart(4, "0")}`;
    glyphs.push({
      name,
      codepoint,
      viewBox: { x: 0, y: 0, w: unitsPerEm, h: unitsPerEm },
      contours: painted.mid || painted.min || painted.max,
      masters: painted,
    });
    if (glyphs.length >= MAX_GLYPHS) break;
  }
  truncated = seen < cmap.size;
  glyphs.sort((a, b) => a.codepoint - b.codepoint);
  return {
    familyName: readName(reader, tables.get("name")) || "Icons",
    axis: wghtIndex >= 0 ? axes[wghtIndex] : null,
    unitsPerEm,
    glyphs,
    skipped,
    truncated,
    compoundWarning: warnings.includes("compound-match"),
    compoundVariations,
  };
}
