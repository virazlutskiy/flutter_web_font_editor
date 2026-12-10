/** Big-endian byte buffer for OpenType tables. */
export class Bin {
  constructor() {
    this.parts = [];
    this.length = 0;
  }

  u8(value) {
    this.parts.push(new Uint8Array([value & 0xff]));
    this.length += 1;
    return this;
  }

  u16(value) {
    const v = value & 0xffff;
    this.parts.push(new Uint8Array([(v >> 8) & 0xff, v & 0xff]));
    this.length += 2;
    return this;
  }

  i16(value) {
    if (value < -32768 || value > 32767) {
      throw new Error(`Coordinate ${value} does not fit in int16`);
    }
    return this.u16(value < 0 ? value + 65536 : value);
  }

  u32(value) {
    const v = value >>> 0;
    this.parts.push(
      new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]),
    );
    this.length += 4;
    return this;
  }

  i32(value) {
    return this.u32(value | 0);
  }

  /** 64-bit signed seconds, used by the head table. */
  i64(value) {
    const big = BigInt(value);
    const hi = Number((big >> 32n) & 0xffffffffn);
    const lo = Number(big & 0xffffffffn);
    this.u32(hi);
    this.u32(lo);
    return this;
  }

  bytes(data) {
    const chunk = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.parts.push(chunk);
    this.length += chunk.length;
    return this;
  }

  ascii(text) {
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
    return this.bytes(out);
  }

  pad4() {
    while (this.length % 4 !== 0) this.u8(0);
    return this;
  }

  toUint8Array() {
    const out = new Uint8Array(this.length);
    let offset = 0;
    for (const part of this.parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }
}

export function checksum(data) {
  let sum = 0;
  const padded = data.length + ((4 - (data.length % 4)) % 4);
  for (let i = 0; i < padded; i += 4) {
    const word =
      ((data[i] || 0) << 24) |
      ((data[i + 1] || 0) << 16) |
      ((data[i + 2] || 0) << 8) |
      (data[i + 3] || 0);
    sum = (sum + word) >>> 0;
  }
  return sum >>> 0;
}

export function fixed16(value) {
  return Math.round(value * 65536);
}

export function f2dot14(value) {
  return Math.max(-32768, Math.min(32767, Math.round(value * 16384)));
}
