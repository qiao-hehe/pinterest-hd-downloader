/**
 * 零依赖 PNG 图标生成脚本（支持 4x 超采样抗锯齿）
 * 生成 Chrome 扩展所需的 16x16 / 48x48 / 128x128 图标
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ICON_SIZES = [16, 48, 128];
const OUTPUT_DIR = path.resolve(process.cwd(), 'icons');

/**
 * 计算 CRC32 校验码
 * @param {Buffer} buf
 * @returns {number}
 */
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * 构造 PNG 数据块
 * @param {string} type 4 字节块类型
 * @param {Buffer} data 块载荷
 * @returns {Buffer}
 */
function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crcBuf]);
}

/**
 * 将 RGBA 像素缓冲区编码为标准 PNG 文件字节
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} rgba
 * @returns {Buffer}
 */
function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 位深 8
  ihdr[9] = 6; // 颜色类型 RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // 滤波器类型 None
    for (let x = 0; x < stride; x++) {
      raw[rowStart + 1 + x] = rgba[y * stride + x];
    }
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

/**
 * 点到线段的最短距离（用于绘制圆角粗线条）
 */
function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

/**
 * 圆角矩形有符号距离函数（归一化坐标 [0, 1]）
 */
function sdfRoundedRect(x, y, cx, cy, halfW, halfH, radius) {
  const qx = Math.abs(x - cx) - halfW + radius;
  const qy = Math.abs(y - cy) - halfH + radius;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

/**
 * 采样归一化坐标 (u, v) 处的 RGBA 颜色
 * 造型：圆角红渐变底 + 白色居中下载箭头与底座横线 + 右上角高光小菱星
 */
function sampleIcon(u, v) {
  const bgSdf = sdfRoundedRect(u, v, 0.5, 0.5, 0.45, 0.45, 0.22);
  if (bgSdf > 0) {
    return [0, 0, 0, 0];
  }

  // 红底左上到右下顺滑渐变
  const t = Math.max(0, Math.min(1, (u + v) * 0.55));
  let r = Math.round(244 - 38 * t);
  let g = Math.round(28 - 28 * t);
  let b = Math.round(58 - 22 * t);

  // 白色下载图标：竖杆 + V 形箭头 + 底部横线
  const stroke = 0.056;
  const dShaft = distToSegment(u, v, 0.5, 0.24, 0.5, 0.61);
  const dLeft = distToSegment(u, v, 0.32, 0.46, 0.5, 0.63);
  const dRight = distToSegment(u, v, 0.68, 0.46, 0.5, 0.63);
  const dTray = distToSegment(u, v, 0.27, 0.76, 0.73, 0.76);

  // 右上角极简四芒星点缀（象征高清原图）
  const sx = Math.abs(u - 0.76);
  const sy = Math.abs(v - 0.24);
  const isStar = sx + sy < 0.085 && Math.min(sx, sy) < 0.024;

  const isIconFg = Math.min(dShaft, dLeft, dRight, dTray) <= stroke || isStar;
  if (isIconFg) {
    r = 255;
    g = 255;
    b = 255;
  }

  return [r, g, b, 255];
}

/**
 * 使用 4x4 超采样渲染指定尺寸的 RGBA 图标
 * @param {number} size
 * @returns {Uint8Array}
 */
function renderIcon(size) {
  const rgba = new Uint8Array(size * size * 4);
  const samples = 4;
  const invSamples = 1 / (samples * samples);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;

      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const u = (x + (sx + 0.5) / samples) / size;
          const v = (y + (sy + 0.5) / samples) / size;
          const [r, g, b, a] = sampleIcon(u, v);
          rAcc += r * (a / 255);
          gAcc += g * (a / 255);
          bAcc += b * (a / 255);
          aAcc += a;
        }
      }

      const avgA = aAcc * invSamples;
      const idx = (y * size + x) * 4;
      if (avgA > 0.5) {
        const factor = 255 / (aAcc / samples / samples);
        rgba[idx] = Math.min(255, Math.round(rAcc * invSamples * factor));
        rgba[idx + 1] = Math.min(255, Math.round(gAcc * invSamples * factor));
        rgba[idx + 2] = Math.min(255, Math.round(bAcc * invSamples * factor));
        rgba[idx + 3] = Math.min(255, Math.round(avgA));
      }
    }
  }

  return rgba;
}

fs.mkdirSync(OUTPUT_DIR, { recursive: true });
for (const size of ICON_SIZES) {
  const rgba = renderIcon(size);
  const pngBuffer = encodePng(size, size, rgba);
  const outPath = path.join(OUTPUT_DIR, `icon${size}.png`);
  fs.writeFileSync(outPath, pngBuffer);
  console.log(`已生成图标: ${outPath} (${pngBuffer.length} bytes)`);
}
