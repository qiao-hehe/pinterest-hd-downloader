/**
 * 轻量级零依赖 ZIP 打包工具（Store 无压缩模式，兼容 Chrome Extension SW / 浏览器 / Node.js）
 * 适合图片、动图与 MP4 等本身已高度压缩的媒体批量打包，速度极快且支持 UTF-8 中文文件名
 */
(function initZipUtils(globalScope) {
  'use strict';

  const textEncoder = new TextEncoder();

  /**
   * 预计算标准 IEEE 802.3 CRC32 查找表
   */
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  /**
   * 计算 Uint8Array 的 CRC32 校验值
   * @param {Uint8Array} bytes
   * @returns {number}
   */
  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  /**
   * 构造 DOS 格式日期与时间（用于 ZIP 文件头）
   * @param {Date} [date]
   * @returns {{dosTime: number, dosDate: number}}
   */
  function toDosDateTime(date = new Date()) {
    const year = Math.max(1980, date.getFullYear());
    const dosTime =
      ((date.getHours() & 0x1f) << 11) |
      ((date.getMinutes() & 0x3f) << 5) |
      ((date.getSeconds() >> 1) & 0x1f);
    const dosDate =
      (((year - 1980) & 0x7f) << 9) |
      (((date.getMonth() + 1) & 0x0f) << 5) |
      (date.getDate() & 0x1f);
    return { dosTime, dosDate };
  }

  /**
   * 避免 ZIP 内部出现重复路径导致解压冲突
   * @param {string} rawPath
   * @param {Set<string>} usedNames
   * @returns {string}
   */
  function deduplicateEntryPath(rawPath, usedNames) {
    const normalized = String(rawPath || 'file.bin').replace(/^\/+/, '');
    if (!usedNames.has(normalized)) {
      usedNames.add(normalized);
      return normalized;
    }
    const dotIdx = normalized.lastIndexOf('.');
    const base = dotIdx > 0 ? normalized.slice(0, dotIdx) : normalized;
    const ext = dotIdx > 0 ? normalized.slice(dotIdx) : '';
    let idx = 2;
    while (usedNames.has(`${base}_${idx}${ext}`)) {
      idx += 1;
    }
    const unique = `${base}_${idx}${ext}`;
    usedNames.add(unique);
    return unique;
  }

  /**
   * 将多个二进制条目打包为标准 ZIP 字节数组
   * @param {Array<{name: string, data: Uint8Array|ArrayBuffer, date?: Date}>} entries
   * @returns {Uint8Array}
   */
  function createZipBytes(entries) {
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new Error('ZIP 打包条目不能为空');
    }

    const usedNames = new Set();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
      const name = deduplicateEntryPath(entry.name, usedNames);
      const nameBytes = textEncoder.encode(name);
      const dataBytes =
        entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data || 0);
      const crc = crc32(dataBytes);
      const { dosTime, dosDate } = toDosDateTime(entry.date || new Date());

      // Local File Header (30 bytes + filename)
      const localHeader = new Uint8Array(30 + nameBytes.length);
      const lView = new DataView(localHeader.buffer);
      lView.setUint32(0, 0x04034b50, true); // Local file header signature
      lView.setUint16(4, 20, true); // Version needed (2.0)
      lView.setUint16(6, 0x0800, true); // General purpose bit flag: UTF-8 filename
      lView.setUint16(8, 0, true); // Compression method: 0 (STORE)
      lView.setUint16(10, dosTime, true);
      lView.setUint16(12, dosDate, true);
      lView.setUint32(14, crc, true);
      lView.setUint32(18, dataBytes.length, true); // Compressed size
      lView.setUint32(22, dataBytes.length, true); // Uncompressed size
      lView.setUint16(26, nameBytes.length, true);
      lView.setUint16(28, 0, true); // Extra field length
      localHeader.set(nameBytes, 30);

      localParts.push(localHeader, dataBytes);

      // Central Directory Header (46 bytes + filename)
      const centralHeader = new Uint8Array(46 + nameBytes.length);
      const cView = new DataView(centralHeader.buffer);
      cView.setUint32(0, 0x02014b50, true); // Central directory signature
      cView.setUint16(4, 20, true); // Version made by
      cView.setUint16(6, 20, true); // Version needed
      cView.setUint16(8, 0x0800, true); // UTF-8 flag
      cView.setUint16(10, 0, true); // STORE
      cView.setUint16(12, dosTime, true);
      cView.setUint16(14, dosDate, true);
      cView.setUint32(16, crc, true);
      cView.setUint32(20, dataBytes.length, true);
      cView.setUint32(24, dataBytes.length, true);
      cView.setUint16(28, nameBytes.length, true);
      cView.setUint16(30, 0, true); // Extra field length
      cView.setUint16(32, 0, true); // File comment length
      cView.setUint16(34, 0, true); // Disk number start
      cView.setUint16(36, 0, true); // Internal file attributes
      cView.setUint32(38, 0, true); // External file attributes
      cView.setUint32(42, offset, true); // Relative offset of local header
      centralHeader.set(nameBytes, 46);

      centralParts.push(centralHeader);
      offset += localHeader.length + dataBytes.length;
    }

    let centralSize = 0;
    for (const part of centralParts) {
      centralSize += part.length;
    }

    // End of Central Directory Record (22 bytes)
    const eocd = new Uint8Array(22);
    const eView = new DataView(eocd.buffer);
    eView.setUint32(0, 0x06054b50, true);
    eView.setUint16(4, 0, true);
    eView.setUint16(6, 0, true);
    eView.setUint16(8, entries.length, true);
    eView.setUint16(10, entries.length, true);
    eView.setUint32(12, centralSize, true);
    eView.setUint32(16, offset, true);
    eView.setUint16(20, 0, true);

    const totalSize = offset + centralSize + eocd.length;
    const result = new Uint8Array(totalSize);
    let cursor = 0;
    for (const part of localParts) {
      result.set(part, cursor);
      cursor += part.length;
    }
    for (const part of centralParts) {
      result.set(part, cursor);
      cursor += part.length;
    }
    result.set(eocd, cursor);
    return result;
  }

  /**
   * 直接生成 ZIP Blob 对象
   * @param {Array<{name: string, data: Uint8Array|ArrayBuffer, date?: Date}>} entries
   * @returns {Blob}
   */
  function createZipBlob(entries) {
    const bytes = createZipBytes(entries);
    return new Blob([bytes], { type: 'application/zip' });
  }

  const exportedApi = {
    crc32,
    createZipBytes,
    createZipBlob
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportedApi;
  }
  if (globalScope) {
    globalScope.PinZipUtils = exportedApi;
  }
})(typeof self !== 'undefined' ? self : globalThis);
