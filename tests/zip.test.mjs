import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const zipUtils = require('../src/utils/zip.js');

test('crc32 与标准 IEEE 802.3 校验值一致', () => {
  const bytes = new TextEncoder().encode('123456789');
  assert.equal(zipUtils.crc32(bytes), 0xcbf43926);
});

test('createZipBytes 生成合法 ZIP 二进制结构并自动去重同名文件', () => {
  const buf = zipUtils.createZipBytes([
    { name: 'Pinterest/测试图.jpg', data: new Uint8Array([1, 2, 3, 4]) },
    { name: 'Pinterest/测试图.jpg', data: new Uint8Array([5, 6, 7]) }
  ]);

  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // Local File Header signature PK\x03\x04
  assert.equal(view.getUint32(0, true), 0x04034b50);
  // End of Central Directory signature PK\x05\x06 at tail
  assert.equal(view.getUint32(buf.length - 22, true), 0x06054b50);
  // Total entries = 2
  assert.equal(view.getUint16(buf.length - 12, true), 2);

  const ascii = new TextDecoder('utf-8').decode(buf);
  assert.ok(ascii.includes('Pinterest/测试图.jpg'));
  assert.ok(ascii.includes('Pinterest/测试图_2.jpg'));
});
