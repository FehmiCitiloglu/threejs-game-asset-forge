import { deflateSync } from 'node:zlib';

/**
 * Lightweight, zero-native-dependency browser polyfills for running Three.js `GLTFExporter`
 * in headless Node.js (`npm run export`), including full PNG encoding for procedural `DataTexture`s!
 */

// Precompute IEEE 802.3 CRC32 table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return chunk;
}

/** Encodes raw RGBA8 pixel bytes into a standards-compliant PNG file buffer. */
export function encodeRGBA8ToPNG(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // Color type 6: Truecolor with alpha (RGBA)
  ihdr[10] = 0; // Compression
  ihdr[11] = 0; // Filter
  ihdr[12] = 0; // Interlace

  // Prepend filter byte 0 (None) to each scanline
  const stride = width * 4;
  const rawScanlines = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const dstOffset = y * (stride + 1);
    rawScanlines[dstOffset] = 0;
    rawScanlines.set(rgba.subarray(y * stride, (y + 1) * stride), dstOffset + 1);
  }

  const compressed = deflateSync(rawScanlines, { level: 6 });
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', new Uint8Array(compressed));
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(
    signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length
  );
  let offset = 0;
  out.set(signature, offset);
  offset += signature.length;
  out.set(ihdrChunk, offset);
  offset += ihdrChunk.length;
  out.set(idatChunk, offset);
  offset += idatChunk.length;
  out.set(iendChunk, offset);
  return out;
}

class NodeImageData {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;

  constructor(dataOrWidth: Uint8ClampedArray | number, widthOrHeight: number, maybeHeight?: number) {
    if (typeof dataOrWidth === 'number') {
      this.width = dataOrWidth;
      this.height = widthOrHeight;
      this.data = new Uint8ClampedArray(this.width * this.height * 4);
    } else {
      this.data = dataOrWidth;
      this.width = widthOrHeight;
      this.height = maybeHeight ?? Math.floor(dataOrWidth.length / (widthOrHeight * 4));
    }
  }
}

class NodeCanvas2DContext {
  fillStyle = '#000000';
  private flipY = false;
  private readonly canvas: NodeOffscreenCanvas;

  constructor(canvas: NodeOffscreenCanvas) {
    this.canvas = canvas;
  }

  translate(_x: number, _y: number): void {}

  scale(_sx: number, sy: number): void {
    if (sy < 0) {
      this.flipY = !this.flipY;
    }
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    const hex = this.fillStyle.replace('#', '');
    const num = parseInt(hex.length === 6 ? hex : '000000', 16);
    const r = (num >> 16) & 0xff;
    const g = (num >> 8) & 0xff;
    const b = num & 0xff;

    const maxX = Math.min(this.canvas.width, x + w);
    const maxY = Math.min(this.canvas.height, y + h);
    for (let py = Math.max(0, y); py < maxY; py++) {
      for (let px = Math.max(0, x); px < maxX; px++) {
        const idx = (py * this.canvas.width + px) * 4;
        this.canvas._pixels[idx] = r;
        this.canvas._pixels[idx + 1] = g;
        this.canvas._pixels[idx + 2] = b;
        this.canvas._pixels[idx + 3] = 255;
      }
    }
  }

  getImageData(_x: number, _y: number, w: number, h: number): NodeImageData {
    const copy = new Uint8ClampedArray(w * h * 4);
    copy.set(this.canvas._pixels.subarray(0, copy.length));
    return new NodeImageData(copy, w, h);
  }

  putImageData(imgData: NodeImageData, _dx: number, _dy: number): void {
    // HTML5 Canvas 2D spec: putImageData is unaffected by the current transformation matrix
    const len = Math.min(this.canvas._pixels.length, imgData.data.length);
    this.canvas._pixels.set(imgData.data.subarray(0, len));
  }

  drawImage(
    source: { width: number; height: number; data?: Uint8Array; _pixels?: Uint8Array },
    _dx: number,
    _dy: number,
    dw?: number,
    dh?: number
  ): void {
    const srcPixels = source._pixels ?? source.data;
    if (!srcPixels) return;

    const dstW = dw ?? this.canvas.width;
    const dstH = dh ?? this.canvas.height;
    const srcW = source.width;
    const srcH = source.height;

    for (let y = 0; y < dstH; y++) {
      const targetY = this.flipY ? dstH - 1 - y : y;
      const sy = Math.min(srcH - 1, Math.floor((y / dstH) * srcH));
      for (let x = 0; x < dstW; x++) {
        const sx = Math.min(srcW - 1, Math.floor((x / dstW) * srcW));
        const srcIdx = (sy * srcW + sx) * 4;
        const dstIdx = (targetY * this.canvas.width + x) * 4;
        this.canvas._pixels[dstIdx] = srcPixels[srcIdx];
        this.canvas._pixels[dstIdx + 1] = srcPixels[srcIdx + 1];
        this.canvas._pixels[dstIdx + 2] = srcPixels[srcIdx + 2];
        this.canvas._pixels[dstIdx + 3] = srcPixels[srcIdx + 3];
      }
    }
  }
}

class NodeOffscreenCanvas {
  private _w: number;
  private _h: number;
  _pixels: Uint8Array;

  constructor(width = 1, height = 1) {
    this._w = Math.max(1, width);
    this._h = Math.max(1, height);
    this._pixels = new Uint8Array(this._w * this._h * 4);
  }

  get width(): number {
    return this._w;
  }

  set width(w: number) {
    this._w = Math.max(1, w);
    this._pixels = new Uint8Array(this._w * this._h * 4);
  }

  get height(): number {
    return this._h;
  }

  set height(h: number) {
    this._h = Math.max(1, h);
    this._pixels = new Uint8Array(this._w * this._h * 4);
  }

  getContext(type: string): NodeCanvas2DContext | null {
    if (type === '2d') {
      return new NodeCanvas2DContext(this);
    }
    return null;
  }

  async convertToBlob(options?: { type?: string }): Promise<Blob> {
    const mime = options?.type ?? 'image/png';
    const pngBytes = encodeRGBA8ToPNG(this._w, this._h, this._pixels);
    return new Blob([new Uint8Array(pngBytes)], { type: mime });
  }

  toBlob(callback: (blob: Blob) => void, mimeType = 'image/png'): void {
    this.convertToBlob({ type: mimeType }).then(callback);
  }

  toDataURL(mimeType = 'image/png'): string {
    const pngBytes = encodeRGBA8ToPNG(this._w, this._h, this._pixels);
    const b64 = Buffer.from(pngBytes).toString('base64');
    return `data:${mimeType};base64,${b64}`;
  }
}

class NodeFileReader {
  result: ArrayBuffer | string | null = null;
  onloadend: (() => void) | null = null;
  onerror: ((err: unknown) => void) | null = null;

  readAsArrayBuffer(blob: Blob): void {
    blob
      .arrayBuffer()
      .then((ab) => {
        this.result = ab;
        this.onloadend?.();
      })
      .catch((err) => this.onerror?.(err));
  }

  readAsDataURL(blob: Blob): void {
    blob
      .arrayBuffer()
      .then((ab) => {
        const mime = blob.type || 'application/octet-stream';
        const b64 = Buffer.from(ab).toString('base64');
        this.result = `data:${mime};base64,${b64}`;
        this.onloadend?.();
      })
      .catch((err) => this.onerror?.(err));
  }
}

export function installNodeGLTFPolyfills(): void {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.FileReader === 'undefined') {
    g.FileReader = NodeFileReader;
  }
  if (typeof g.ImageData === 'undefined') {
    g.ImageData = NodeImageData;
  }
  if (typeof g.OffscreenCanvas === 'undefined') {
    g.OffscreenCanvas = NodeOffscreenCanvas;
  }
}
