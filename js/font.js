import { Bin, checksum, f2dot14, fixed16 } from "./bin.js?v=2";
import { ASCENT, DESCENT, formatAxis, UPM } from "./constants.js?v=2";

const ON_CURVE = 0x01;
const X_SHORT = 0x02;
const Y_SHORT = 0x04;
const X_SAME_OR_POSITIVE = 0x10;
const Y_SAME_OR_POSITIVE = 0x20;
const PRIVATE_POINT_NUMBERS = 0x2000;
const EMBEDDED_TUPLE_COORD = 0x8000;
const INTERMEDIATE_TUPLE = 0x4000;
const DELTAS_ARE_ZERO = 0x80;
const DELTAS_ARE_WORDS = 0x40;

function utf16be(text) {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out[i * 2] = (code >> 8) & 0xff;
    out[i * 2 + 1] = code & 0xff;
  }
  return out;
}

function macTime(date) {
  return Math.floor(date.getTime() / 1000) + 2082844800;
}

function postScriptName(family) {
  const cleaned = family.replace(/[^A-Za-z0-9]/g, "") || "MyIcons";
  return cleaned.slice(0, 63);
}

function cmapSearch(segCount) {
  let power = 1;
  let entrySelector = 0;
  while (power * 2 <= segCount) {
    power *= 2;
    entrySelector += 1;
  }
  const searchRange = 2 * power;
  return { searchRange, entrySelector, rangeShift: 2 * segCount - searchRange };
}

function buildCmap(glyphs) {
  const segments = glyphs
    .map((glyph, index) => ({ code: glyph.codepoint, glyphId: index + 1 }))
    .sort((a, b) => a.code - b.code);
  segments.push({ code: 0xffff, glyphId: 0 });
  const segCount = segments.length;
  const search = cmapSearch(segCount);
  const bin = new Bin();
  bin.u16(0);
  bin.u16(2);
  bin.u16(0);
  bin.u16(3);
  bin.u32(20);
  bin.u16(3);
  bin.u16(1);
  bin.u32(20);
  const sub = new Bin();
  sub.u16(4);
  sub.u16(16 + segCount * 8);
  sub.u16(0);
  sub.u16(segCount * 2);
  sub.u16(search.searchRange);
  sub.u16(search.entrySelector);
  sub.u16(search.rangeShift);
  for (const segment of segments) sub.u16(segment.code);
  sub.u16(0);
  for (const segment of segments) sub.u16(segment.code);
  for (const segment of segments) {
    let delta = (segment.glyphId - segment.code) & 0xffff;
    if (delta >= 0x8000) delta -= 0x10000;
    sub.i16(delta);
  }
  for (let i = 0; i < segCount; i += 1) sub.u16(0);
  bin.bytes(sub.toUint8Array());
  return bin.toUint8Array();
}

function encodeDelta(delta, shortFlag, positiveFlag) {
  if (delta === 0) return { flag: positiveFlag, bytes: [] };
  if (delta >= -255 && delta <= 255) {
    if (delta > 0) return { flag: shortFlag | positiveFlag, bytes: [delta] };
    return { flag: shortFlag, bytes: [-delta] };
  }
  const bin = new Bin();
  bin.i16(delta);
  return { flag: 0, bytes: [...bin.toUint8Array()] };
}

function buildSimpleGlyph(contours) {
  const ends = [];
  const points = [];
  for (const contour of contours) {
    for (const point of contour) points.push(point);
    ends.push(points.length - 1);
  }
  let xMin = Infinity;
  let yMin = Infinity;
  let xMax = -Infinity;
  let yMax = -Infinity;
  for (const point of points) {
    xMin = Math.min(xMin, point.x);
    yMin = Math.min(yMin, point.y);
    xMax = Math.max(xMax, point.x);
    yMax = Math.max(yMax, point.y);
  }
  const flags = [];
  const xBytes = [];
  const yBytes = [];
  let prevX = 0;
  let prevY = 0;
  for (const point of points) {
    const xEnc = encodeDelta(point.x - prevX, X_SHORT, X_SAME_OR_POSITIVE);
    const yEnc = encodeDelta(point.y - prevY, Y_SHORT, Y_SAME_OR_POSITIVE);
    flags.push(ON_CURVE | xEnc.flag | yEnc.flag);
    xBytes.push(...xEnc.bytes);
    yBytes.push(...yEnc.bytes);
    prevX = point.x;
    prevY = point.y;
  }
  const bin = new Bin();
  bin.i16(contours.length);
  bin.i16(xMin);
  bin.i16(yMin);
  bin.i16(xMax);
  bin.i16(yMax);
  for (const end of ends) bin.u16(end);
  bin.u16(0);
  bin.bytes(flags);
  bin.bytes(xBytes);
  bin.bytes(yBytes);
  if (bin.length % 2) bin.u8(0);
  return {
    bytes: bin.toUint8Array(),
    xMin,
    yMin,
    xMax,
    yMax,
    pointCount: points.length,
    contourCount: contours.length,
  };
}

function pushDeltaRun(out, header, values) {
  let remaining = values;
  while (remaining.length > 64) {
    pushDeltaRun(out, header, remaining.slice(0, 64));
    remaining = remaining.slice(64);
  }
  if (!remaining.length) return;
  out.push(header | (remaining.length - 1));
  for (const value of remaining) {
    if (header & DELTAS_ARE_WORDS) {
      const word = value < 0 ? value + 65536 : value;
      out.push((word >> 8) & 0xff, word & 0xff);
    } else if (!(header & DELTAS_ARE_ZERO)) {
      out.push(value < 0 ? value + 256 : value);
    }
  }
}

function encodeDeltas(deltas) {
  const out = [];
  let index = 0;
  while (index < deltas.length) {
    const value = deltas[index];
    if (value === 0) {
      let end = index;
      while (end < deltas.length && deltas[end] === 0 && end - index < 64) end += 1;
      pushDeltaRun(out, DELTAS_ARE_ZERO, deltas.slice(index, end));
      index = end;
      continue;
    }
    if (value >= -128 && value <= 127) {
      let end = index;
      while (end < deltas.length && end - index < 64) {
        const next = deltas[end];
        if (next < -128 || next > 127) break;
        if (next === 0 && end + 1 < deltas.length && deltas[end + 1] === 0) break;
        end += 1;
      }
      pushDeltaRun(out, 0, deltas.slice(index, end));
      index = end;
      continue;
    }
    if (value < -32768 || value > 32767) {
      throw new Error("Variation offset does not fit in the font");
    }
    let end = index;
    while (end < deltas.length && end - index < 64) {
      const next = deltas[end];
      if (next < -32768 || next > 32767 || next === 0) break;
      if (next >= -128 && next <= 127 && end + 1 < deltas.length) {
        const after = deltas[end + 1];
        if (after >= -128 && after <= 127) break;
      }
      end += 1;
    }
    pushDeltaRun(out, DELTAS_ARE_WORDS, deltas.slice(index, end));
    index = end;
  }
  return out;
}

function variationDeltas(base, other) {
  const dx = [];
  const dy = [];
  for (let i = 0; i < base.length; i += 1) {
    dx.push(other[i].x - base[i].x);
    dy.push(other[i].y - base[i].y);
  }
  for (let i = 0; i < 4; i += 1) {
    dx.push(0);
    dy.push(0);
  }
  return { dx, dy, used: dx.some((value, i) => value !== 0 || dy[i] !== 0) };
}

function quantizeNorm(value) {
  return f2dot14(value) / 16384;
}

function normalizeWeight(weight, axis) {
  if (Math.abs(weight - axis.default) <= 0.0005) return 0;
  if (weight < axis.default) {
    const span = axis.default - axis.min;
    return span === 0 ? 0 : quantizeNorm((weight - axis.default) / span);
  }
  const span = axis.max - axis.default;
  return span === 0 ? 0 : quantizeNorm((weight - axis.default) / span);
}

function regionsForSide(list) {
  if (list.length <= 1) return list.map((item) => ({ ...item, intermediate: null }));
  return list.map((item, index) => {
    const start = item.norm < 0
      ? (index === 0 ? item.norm : list[index - 1].norm)
      : (index === 0 ? 0 : list[index - 1].norm);
    const end = item.norm < 0
      ? (index === list.length - 1 ? 0 : list[index + 1].norm)
      : (index === list.length - 1 ? item.norm : list[index + 1].norm);
    return { ...item, intermediate: { start, end } };
  });
}

function buildRichVariation(basePoints, samples) {
  const deltas = [];
  for (const sample of samples) {
    if (Math.abs(sample.norm) <= 0.0005) continue;
    const delta = variationDeltas(basePoints, sample.points);
    if (!delta.used) continue;
    if (deltas.some((item) => Math.abs(item.norm - sample.norm) <= 0.00001)) continue;
    deltas.push({ norm: sample.norm, ...delta });
  }
  if (!deltas.length) return new Uint8Array();
  const ordered = [
    ...regionsForSide(deltas.filter((item) => item.norm < 0).sort((a, b) => a.norm - b.norm)),
    ...regionsForSide(deltas.filter((item) => item.norm > 0).sort((a, b) => a.norm - b.norm)),
  ];
  const headers = ordered.map((tuple) => {
    const packed = [0, ...encodeDeltas(tuple.dx), ...encodeDeltas(tuple.dy)];
    const embed = Boolean(tuple.intermediate) || Math.abs(Math.abs(tuple.norm) - 1) > 0.0005;
    let index = PRIVATE_POINT_NUMBERS;
    if (embed) index |= EMBEDDED_TUPLE_COORD;
    else index |= tuple.norm < 0 ? 0 : 1;
    if (tuple.intermediate) index |= INTERMEDIATE_TUPLE;
    return { packed, index, tuple, embed };
  });
  const headerBytes = headers.reduce((sum, header) => {
    let size = 4;
    if (header.embed) size += 2;
    if (header.tuple.intermediate) size += 4;
    return sum + size;
  }, 0);
  const bin = new Bin();
  bin.u16(headers.length);
  bin.u16(4 + headerBytes);
  for (const header of headers) {
    bin.u16(header.packed.length);
    bin.u16(header.index);
    if (header.embed) bin.i16(f2dot14(header.tuple.norm));
    if (header.tuple.intermediate) {
      bin.i16(f2dot14(header.tuple.intermediate.start));
      bin.i16(f2dot14(header.tuple.intermediate.end));
    }
  }
  for (const header of headers) bin.bytes(header.packed);
  return bin.toUint8Array();
}

function buildGlyphVariation(basePoints, thinPoints, boldPoints) {
  const tuples = [];
  const thin = variationDeltas(basePoints, thinPoints);
  const bold = variationDeltas(basePoints, boldPoints);
  if (thin.used) tuples.push({ index: 0, ...thin });
  if (bold.used) tuples.push({ index: 1, ...bold });
  if (!tuples.length) return new Uint8Array();

  const headers = [];
  const data = [];
  for (const tuple of tuples) {
    const packed = [0, ...encodeDeltas(tuple.dx), ...encodeDeltas(tuple.dy)];
    headers.push({ size: packed.length, index: tuple.index | PRIVATE_POINT_NUMBERS });
    data.push(...packed);
  }
  const bin = new Bin();
  bin.u16(tuples.length);
  bin.u16(4 + headers.length * 4);
  for (const header of headers) {
    bin.u16(header.size);
    bin.u16(header.index);
  }
  bin.bytes(data);
  return bin.toUint8Array();
}

function buildGvar(variations, axisCount) {
  const glyphCount = variations.length;
  const sharedTuples = new Bin();
  sharedTuples.i16(f2dot14(-1));
  sharedTuples.i16(f2dot14(1));
  const offsetBytes = 20 + (glyphCount + 1) * 4;
  const sharedOffset = offsetBytes;
  const dataOffset = sharedOffset + sharedTuples.length;
  const offsets = [0];
  const body = new Bin();
  for (const variation of variations) {
    body.bytes(variation);
    offsets.push(body.length);
  }
  const bin = new Bin();
  bin.u16(1);
  bin.u16(0);
  bin.u16(axisCount);
  bin.u16(2);
  bin.u32(sharedOffset);
  bin.u16(glyphCount);
  bin.u16(1);
  bin.u32(dataOffset);
  for (const offset of offsets) bin.u32(offset);
  bin.bytes(sharedTuples.toUint8Array());
  bin.bytes(body.toUint8Array());
  return bin.toUint8Array();
}

function buildFvar(axis) {
  const bin = new Bin();
  bin.u16(1);
  bin.u16(0);
  bin.u16(16);
  bin.u16(2);
  bin.u16(1);
  bin.u16(20);
  bin.u16(3);
  bin.u16(8);
  bin.ascii("wght");
  bin.i32(fixed16(axis.min));
  bin.i32(fixed16(axis.default));
  bin.i32(fixed16(axis.max));
  bin.u16(0);
  bin.u16(256);
  const instances = [
    [257, axis.min],
    [2, axis.default],
    [259, axis.max],
  ];
  for (const [nameId, weight] of instances) {
    bin.u16(nameId);
    bin.u16(0);
    bin.i32(fixed16(weight));
  }
  return bin.toUint8Array();
}

function buildStat(axis) {
  const headerSize = 20;
  const axisSize = 8;
  const valueOffsetsAt = headerSize + axisSize;
  const valuesAt = valueOffsetsAt + 6;
  const records = [
    { nameId: 257, value: axis.min, flags: 0 },
    { nameId: 2, value: axis.default, flags: 0x0002 },
    { nameId: 259, value: axis.max, flags: 0 },
  ];
  const bin = new Bin();
  bin.u16(1);
  bin.u16(1);
  bin.u16(axisSize);
  bin.u16(1);
  bin.u32(headerSize);
  bin.u16(records.length);
  bin.u32(valueOffsetsAt);
  bin.u16(2);
  bin.ascii("wght");
  bin.u16(256);
  bin.u16(0);
  records.forEach((_, index) => bin.u16(valuesAt + index * 12));
  for (const record of records) {
    bin.u16(1);
    bin.u16(0);
    bin.u16(record.flags);
    bin.u16(record.nameId);
    bin.i32(fixed16(record.value));
  }
  return bin.toUint8Array();
}

function buildName(family, axis) {
  const ps = postScriptName(family);
  const usual = formatAxis(axis.default);
  const records = [
    [0, "Generated by web font editor"],
    [1, family],
    [2, usual],
    [3, `${ps} ${usual}`],
    [4, `${family} ${usual}`],
    [5, "Version 1.000"],
    [6, ps],
    [16, family],
    [17, usual],
    [25, ps],
    [256, "Weight"],
    [257, formatAxis(axis.min)],
    [259, formatAxis(axis.max)],
  ];
  const strings = records.map(([, value]) => utf16be(value));
  const bin = new Bin();
  bin.u16(0);
  bin.u16(records.length);
  bin.u16(6 + records.length * 12);
  let offset = 0;
  for (let i = 0; i < records.length; i += 1) {
    bin.u16(3);
    bin.u16(1);
    bin.u16(0x0409);
    bin.u16(records[i][0]);
    bin.u16(strings[i].length);
    bin.u16(offset);
    offset += strings[i].length;
  }
  for (const string of strings) bin.bytes(string);
  return bin.toUint8Array();
}

function buildHead(created, xMin, yMin, xMax, yMax) {
  const bin = new Bin();
  bin.u32(0x00010000);
  bin.u32(0x00010000);
  bin.u32(0);
  bin.u32(0x5f0f3cf5);
  bin.u16(0);
  bin.u16(UPM);
  bin.i64(macTime(created));
  bin.i64(macTime(created));
  bin.i16(xMin);
  bin.i16(yMin);
  bin.i16(xMax);
  bin.i16(yMax);
  bin.u16(0);
  bin.u16(8);
  bin.i16(2);
  bin.i16(1);
  bin.i16(0);
  return bin.toUint8Array();
}

function buildHhea(advance, minLsb, minRsb, xMaxExtent, glyphCount) {
  const bin = new Bin();
  bin.u16(1);
  bin.u16(0);
  bin.i16(ASCENT);
  bin.i16(DESCENT);
  bin.i16(0);
  bin.u16(advance);
  bin.i16(minLsb);
  bin.i16(minRsb);
  bin.i16(xMaxExtent);
  bin.i16(1);
  bin.i16(0);
  bin.i16(0);
  bin.i16(0);
  bin.i16(0);
  bin.i16(0);
  bin.i16(0);
  bin.i16(0);
  bin.u16(glyphCount);
  return bin.toUint8Array();
}

function buildHmtx(glyphs) {
  const bin = new Bin();
  bin.u16(UPM);
  bin.i16(0);
  for (const glyph of glyphs) {
    bin.u16(UPM);
    bin.i16(glyph.xMin);
  }
  return bin.toUint8Array();
}

function buildMaxp(glyphCount, maxPoints, maxContours) {
  const bin = new Bin();
  bin.u32(0x00010000);
  bin.u16(glyphCount);
  bin.u16(maxPoints);
  bin.u16(maxContours);
  bin.u16(0);
  bin.u16(0);
  bin.u16(2);
  bin.u16(0);
  bin.u16(0);
  bin.u16(0);
  bin.u16(0);
  bin.u16(0);
  bin.u16(0);
  bin.u16(0);
  bin.u16(0);
  return bin.toUint8Array();
}

function buildOs2(first, last, xAvg, axisDefault, yMin, yMax) {
  const cssWeight = axisDefault >= 50 && axisDefault <= 1000 ? Math.round(axisDefault) : 400;
  const bin = new Bin();
  bin.u16(4);
  bin.i16(xAvg);
  bin.u16(cssWeight);
  bin.u16(5);
  bin.u16(0);
  bin.i16(UPM / 2);
  bin.i16(UPM / 2);
  bin.i16(0);
  bin.i16(UPM / 10);
  bin.i16(UPM / 2);
  bin.i16(UPM / 2);
  bin.i16(0);
  bin.i16(UPM / 2);
  bin.i16(50);
  bin.i16(UPM / 3);
  bin.i16(0);
  bin.bytes(new Uint8Array(10));
  bin.u32(0);
  bin.u32(1 << 28);
  bin.u32(0);
  bin.u32(0);
  bin.ascii("ICON");
  bin.u16(0x00c0);
  bin.u16(first);
  bin.u16(last);
  bin.i16(ASCENT);
  bin.i16(DESCENT);
  bin.i16(0);
  bin.u16(Math.max(ASCENT, yMax));
  bin.u16(Math.max(-DESCENT, -yMin));
  bin.u32(0);
  bin.u32(0);
  bin.i16(0);
  bin.i16(ASCENT);
  bin.u16(0);
  bin.u16(32);
  bin.u16(0);
  return bin.toUint8Array();
}

function buildPost() {
  const bin = new Bin();
  bin.u32(0x00030000);
  bin.i32(0);
  bin.i16(-100);
  bin.i16(50);
  bin.u32(1);
  bin.u32(0);
  bin.u32(0);
  bin.u32(0);
  bin.u32(0);
  return bin.toUint8Array();
}

function toFontContours(contours, viewBox) {
  return contours.map((contour) =>
    contour.map((point) => ({
      x: Math.round(((point.x - viewBox.x) / viewBox.w) * UPM),
      y: Math.round(ASCENT - ((point.y - viewBox.y) / viewBox.h) * UPM),
    })),
  );
}

function sameTopology(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].length !== b[i].length) return false;
  }
  return true;
}

function linearPoints(contours) {
  const points = [];
  for (const contour of contours) points.push(...contour);
  return points;
}

function assemble(tables) {
  const sorted = [...tables].sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  const numTables = sorted.length;
  let power = 1;
  let entrySelector = 0;
  while (power * 2 <= numTables) {
    power *= 2;
    entrySelector += 1;
  }
  const searchRange = power * 16;
  const rangeShift = numTables * 16 - searchRange;
  const records = [];
  let offset = 12 + numTables * 16;
  const chunks = [];
  for (const table of sorted) {
    const aligned = (offset + 3) & ~3;
    const gap = aligned - offset;
    if (gap) chunks.push(new Uint8Array(gap));
    offset = aligned;
    records.push({ tag: table.tag, checksum: checksum(table.bytes), offset, length: table.bytes.length });
    chunks.push(table.bytes);
    offset += table.bytes.length;
  }
  const dir = new Bin();
  dir.u32(0x00010000);
  dir.u16(numTables);
  dir.u16(searchRange);
  dir.u16(entrySelector);
  dir.u16(rangeShift);
  for (const record of records) {
    dir.ascii(record.tag);
    dir.u32(record.checksum);
    dir.u32(record.offset);
    dir.u32(record.length);
  }
  const file = new Uint8Array(offset);
  file.set(dir.toUint8Array(), 0);
  let cursor = 12 + numTables * 16;
  for (const chunk of chunks) {
    file.set(chunk, cursor);
    cursor += chunk.length;
  }
  const head = records.find((record) => record.tag === "head");
  const adjustment = (0xb1b0afba - checksum(file)) >>> 0;
  file[head.offset + 8] = (adjustment >>> 24) & 0xff;
  file[head.offset + 9] = (adjustment >>> 16) & 0xff;
  file[head.offset + 10] = (adjustment >>> 8) & 0xff;
  file[head.offset + 11] = adjustment & 0xff;
  if (checksum(file) !== 0xb1b0afba) {
    throw new Error("Font checksum did not match");
  }
  return file;
}

function variationWeights(icon, axis) {
  const weights = [axis.min, axis.max, ...(icon.masterWeights || [])];
  const unique = [];
  for (const weight of weights.sort((a, b) => a - b)) {
    if (Math.abs(weight - axis.default) <= 0.0005) continue;
    if (unique.some((have) => Math.abs(have - weight) <= 0.0005)) continue;
    unique.push(weight);
  }
  return unique;
}

function simpleEnds(weights, axis) {
  return weights.every((weight) => Math.abs(weight - axis.min) <= 0.0005 || Math.abs(weight - axis.max) <= 0.0005);
}

export function buildVariableFont({ familyName, icons, axis, created = new Date() }) {
  const prepared = icons.map((icon) => {
    const base = toFontContours(icon.contoursAt(axis.default), icon.viewBox);
    const weights = variationWeights(icon, axis);
    const samples = weights.map((weight) => ({
      weight,
      norm: normalizeWeight(weight, axis),
      contours: toFontContours(icon.contoursAt(weight), icon.viewBox),
    }));
    for (const sample of samples) {
      if (!sameTopology(base, sample.contours)) {
        throw new Error(`Icon "${icon.name}": outlines do not match across weights`);
      }
    }
    const thin = toFontContours(icon.contoursAt(axis.min), icon.viewBox);
    const bold = toFontContours(icon.contoursAt(axis.max), icon.viewBox);
    const glyph = base.length ? buildSimpleGlyph(base) : null;
    return { icon, base, thin, bold, samples, simple: simpleEnds(weights, axis), glyph };
  });

  const glyf = new Bin();
  const loca = new Bin();
  const variations = [new Uint8Array()];
  let xMin = 0;
  let yMin = 0;
  let xMax = 0;
  let yMax = 0;
  let maxPoints = 0;
  let maxContours = 0;
  let seen = false;
  loca.u32(0);
  loca.u32(0);
  for (const item of prepared) {
    if (item.glyph) {
      glyf.bytes(item.glyph.bytes);
      variations.push(
        item.simple
          ? buildGlyphVariation(linearPoints(item.base), linearPoints(item.thin), linearPoints(item.bold))
          : buildRichVariation(
              linearPoints(item.base),
              item.samples.map((sample) => ({ norm: sample.norm, points: linearPoints(sample.contours) })),
            ),
      );
    } else {
      variations.push(new Uint8Array());
    }
    loca.u32(glyf.length);
    if (!item.glyph) continue;
    maxPoints = Math.max(maxPoints, item.glyph.pointCount);
    maxContours = Math.max(maxContours, item.glyph.contourCount);
    if (!seen) {
      xMin = item.glyph.xMin;
      yMin = item.glyph.yMin;
      xMax = item.glyph.xMax;
      yMax = item.glyph.yMax;
      seen = true;
    } else {
      xMin = Math.min(xMin, item.glyph.xMin);
      yMin = Math.min(yMin, item.glyph.yMin);
      xMax = Math.max(xMax, item.glyph.xMax);
      yMax = Math.max(yMax, item.glyph.yMax);
    }
  }

  const codes = icons.map((icon) => icon.codepoint).sort((a, b) => a - b);
  const hmtxGlyphs = prepared.map((item) => ({ xMin: item.glyph ? item.glyph.xMin : 0 }));
  const advance = UPM;
  const bearings = [0, ...hmtxGlyphs.map((glyph) => glyph.xMin)];
  const minLsb = Math.min(...bearings);
  const minRsb = Math.min(advance - xMax, advance);
  const xMaxExtent = seen ? xMax : 0;

  return assemble([
    { tag: "cmap", bytes: buildCmap(icons) },
    { tag: "fvar", bytes: buildFvar(axis) },
    { tag: "glyf", bytes: glyf.toUint8Array() },
    { tag: "gvar", bytes: buildGvar(variations, 1) },
    { tag: "head", bytes: buildHead(created, xMin, yMin, xMax, yMax) },
    { tag: "hhea", bytes: buildHhea(advance, minLsb, minRsb, xMaxExtent, icons.length + 1) },
    { tag: "hmtx", bytes: buildHmtx(hmtxGlyphs) },
    { tag: "loca", bytes: loca.toUint8Array() },
    { tag: "maxp", bytes: buildMaxp(icons.length + 1, maxPoints, maxContours) },
    { tag: "name", bytes: buildName(familyName, axis) },
    { tag: "OS/2", bytes: buildOs2(codes[0], codes[codes.length - 1], advance, axis.default, yMin, yMax) },
    { tag: "post", bytes: buildPost() },
    { tag: "STAT", bytes: buildStat(axis) },
  ]);
}
