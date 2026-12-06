import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pinimg = require('../src/utils/pinimg.js');

test('isPinimgUrl 正确识别标准 Pinterest CDN 链接并过滤外部链接', () => {
  assert.equal(
    pinimg.isPinimgUrl('https://i.pinimg.com/564x/aa/bb/cc/aabbcc1122334455.jpg'),
    true
  );
  assert.equal(
    pinimg.isPinimgUrl('https://i.pinimg.com/originals/01/23/45/012345abcdef.png'),
    true
  );
  assert.equal(
    pinimg.isPinimgUrl('https://i.pinimg.com/75x75_RS/ab/cd/ef/abcdef123456.jpg'),
    true
  );
  assert.equal(pinimg.isPinimgUrl('https://example.com/image.jpg'), false);
  assert.equal(pinimg.isPinimgUrl(''), false);
});

test('isAvatarOrTinyUrl 正确过滤用户头像与极小装饰图标', () => {
  assert.equal(
    pinimg.isAvatarOrTinyUrl('https://i.pinimg.com/75x75_RS/ab/cd/ef/abcdef123456.jpg', 75, 75),
    true
  );
  assert.equal(
    pinimg.isAvatarOrTinyUrl('https://i.pinimg.com/236x/ab/cd/ef/abcdef123456.jpg', 48, 48),
    true
  );
  assert.equal(
    pinimg.isAvatarOrTinyUrl('https://i.pinimg.com/564x/ab/cd/ef/abcdef123456.jpg', 564, 800),
    false
  );
});

test('buildOriginalCandidates 优先生成 originals 多后缀探测序列并附带 srcset 降序兜底', () => {
  const url = 'https://i.pinimg.com/236x/12/34/56/1234567890abcdef.jpg';
  const srcset = [
    'https://i.pinimg.com/236x/12/34/56/1234567890abcdef.jpg 1x',
    'https://i.pinimg.com/474x/12/34/56/1234567890abcdef.jpg 2x',
    'https://i.pinimg.com/736x/12/34/56/1234567890abcdef.jpg 3x',
    'https://i.pinimg.com/1200x/12/34/56/1234567890abcdef.jpg 4x'
  ].join(', ');

  const candidates = pinimg.buildOriginalCandidates(url, srcset);

  assert.equal(candidates[0], 'https://i.pinimg.com/originals/12/34/56/1234567890abcdef.jpg');
  assert.equal(candidates[1], 'https://i.pinimg.com/originals/12/34/56/1234567890abcdef.png');
  assert.equal(candidates[2], 'https://i.pinimg.com/originals/12/34/56/1234567890abcdef.webp');
  assert.equal(candidates[3], 'https://i.pinimg.com/originals/12/34/56/1234567890abcdef.gif');
  assert.equal(candidates[4], 'https://i.pinimg.com/originals/12/34/56/1234567890abcdef.jpeg');
  assert.equal(candidates[5], 'https://i.pinimg.com/1200x/12/34/56/1234567890abcdef.jpg');
  assert.equal(candidates[6], 'https://i.pinimg.com/736x/12/34/56/1234567890abcdef.jpg');
  assert.equal(new Set(candidates).size, candidates.length);
});

test('buildOriginalCandidates 开启 preferGif 时将 .gif 排在首位', () => {
  const url = 'https://i.pinimg.com/564x/aa/bb/cc/aabbcc1122334455.jpg';
  const candidates = pinimg.buildOriginalCandidates(url, '', { preferGif: true });
  assert.equal(candidates[0], 'https://i.pinimg.com/originals/aa/bb/cc/aabbcc1122334455.gif');
});

test('buildOriginalCandidates 支持花瓣、ArtStation 与 Twitter 跨站原图升级', () => {
  const huaban = pinimg.buildOriginalCandidates('https://gd-hbimg.huaban.com/abcdef123456_fw658webp');
  assert.equal(huaban[0], 'https://gd-hbimg.huaban.com/abcdef123456');

  const artstation = pinimg.buildOriginalCandidates(
    'https://cdna.artstation.com/p/assets/images/images/001/234/567/medium/artwork.jpg'
  );
  assert.equal(
    artstation[0],
    'https://cdna.artstation.com/p/assets/images/images/001/234/567/4k/artwork.jpg'
  );
  assert.equal(
    artstation[1],
    'https://cdna.artstation.com/p/assets/images/images/001/234/567/large/artwork.jpg'
  );

  const twimg = pinimg.buildOriginalCandidates(
    'https://pbs.twimg.com/media/Fabc123?format=jpg&name=small'
  );
  assert.ok(twimg[0].includes('name=orig'));
});

test('extractPinHash 对不同分辨率同一张图返回一致 hash（含通用站点）', () => {
  const h1 = pinimg.extractPinHash('https://i.pinimg.com/236x/aa/bb/cc/DeadBeef1234.jpg');
  const h2 = pinimg.extractPinHash('https://i.pinimg.com/originals/aa/bb/cc/deadbeef1234.png');
  assert.equal(h1, 'deadbeef1234');
  assert.equal(h1, h2);

  const tw1 = pinimg.extractPinHash('https://pbs.twimg.com/media/TestImg?format=jpg&name=small');
  const tw2 = pinimg.extractPinHash('https://pbs.twimg.com/media/TestImg?format=png&name=orig');
  assert.ok(tw1);
  assert.equal(tw1, tw2);
});

test('buildDownloadFilename 安全清理非法路径字符并依据 Content-Type 确定扩展名', () => {
  const filename = pinimg.buildDownloadFilename(
    {
      pinId: '987654321',
      title: '赛博朋克/角色设计:概念图*高清?',
      hash: 'abcdef1234567890'
    },
    'https://i.pinimg.com/originals/ab/cd/ef/abcdef1234567890.jpg',
    '../Pinterest/角色参考',
    'image/png'
  );

  assert.equal(filename, 'Pinterest/角色参考/pin_987654321_赛博朋克_角色设计_概念图_高清_abcdef1234.png');
  assert.ok(!filename.includes('..'));
  assert.ok(!/[<>:"\\|?*]/.test(filename));

  const videoFilename = pinimg.buildDownloadFilename(
    { pinId: '112233', mediaType: 'video', hash: 'aabbccddeeff' },
    'https://v1.pinimg.com/videos/mc/720p/aa/bb/cc/test.mp4',
    'Pinterest',
    'video/mp4'
  );
  assert.equal(videoFilename, 'Pinterest/vid_112233_aabbccddee.mp4');
});

test('buildSearchByImageUrl 正确构造各搜图引擎链接', () => {
  const u = 'https://i.pinimg.com/originals/aa/bb/cc/test.jpg';
  assert.ok(pinimg.buildSearchByImageUrl(u, 'lens').startsWith('https://lens.google.com/'));
  assert.ok(pinimg.buildSearchByImageUrl(u, 'yandex').startsWith('https://yandex.com/images/'));
  assert.ok(pinimg.buildSearchByImageUrl(u, 'saucenao').startsWith('https://saucenao.com/'));
});

test('formatFileSize 正确格式化 B / KB / MB', () => {
  assert.equal(pinimg.formatFileSize(0), '');
  assert.equal(pinimg.formatFileSize(512), '512 B');
  assert.equal(pinimg.formatFileSize(20480), '20.0 KB');
  assert.equal(pinimg.formatFileSize(2.5 * 1024 * 1024), '2.50 MB');
});
