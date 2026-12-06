/**
 * 多站点图片/动图/视频 URL 解析与高清原图候选构造工具
 * 同时兼容浏览器环境（Content Script / Service Worker / Popup）与 Node.js 测试环境
 */
(function initPinImgUtils(globalScope) {
  'use strict';

  /**
   * 匹配标准 Pinterest 图片 CDN 地址：
   * 例如：https://i.pinimg.com/564x/aa/bb/cc/aabbcc123456.jpg
   * 或：https://i.pinimg.com/originals/aa/bb/cc/aabbcc123456.png
   */
  const PINIMG_PATH_REGEX =
    /^(https?:\/\/[^/]*pinimg\.com)\/((?:\d+x(?:\d+)?(?:_[A-Za-z0-9]+)?)|originals)\/([0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{2}\/([0-9a-f]+))\.([a-z0-9]+)(?:[?#].*)?$/i;

  /**
   * 匹配 Pinterest 视频 CDN 地址（v.pinimg.com / v1.pinimg.com）
   */
  const PIN_VIDEO_REGEX =
    /^https?:\/\/[^/]*pinimg\.com\/videos\/.+\.(mp4|m3u8|webm)(?:[?#].*)?$/i;

  /**
   * 匹配明显的头像或极小缩略图路径
   */
  const AVATAR_SIZE_REGEX = /\/(?:30x30|40x40|50x50|60x60|75x75|140x140)(?:_[A-Za-z0-9]+)?\//i;

  /**
   * 原图常见后缀探测优先级（静态图默认顺序 / 动图优先顺序）
   */
  const ORIGINAL_EXTENSIONS = ['jpg', 'png', 'webp', 'gif', 'jpeg'];
  const GIF_FIRST_EXTENSIONS = ['gif', 'webp', 'png', 'jpg', 'jpeg'];

  /**
   * 判断 URL 是否属于 Pinterest 图片资源（i.pinimg.com）
   * @param {string} url 待检测的图片链接
   * @returns {boolean}
   */
  function isPinimgUrl(url) {
    if (typeof url !== 'string' || !url.trim()) {
      return false;
    }
    try {
      const parsed = new URL(url.trim());
      return /(^|\.)pinimg\.com$/i.test(parsed.hostname) && PINIMG_PATH_REGEX.test(parsed.href);
    } catch {
      return false;
    }
  }

  /**
   * 判断 URL 是否属于 Pinterest 视频直链
   * @param {string} url
   * @returns {boolean}
   */
  function isPinVideoUrl(url) {
    if (typeof url !== 'string' || !url.trim()) {
      return false;
    }
    return PIN_VIDEO_REGEX.test(url.trim());
  }

  /**
   * 识别当前网页所属站点类型
   * @param {string} urlOrHost 页面 URL 或 hostname
   * @returns {'pinterest'|'huaban'|'artstation'|'behance'|'pixiv'|'generic'}
   */
  function detectSiteKind(urlOrHost) {
    if (typeof urlOrHost !== 'string' || !urlOrHost.trim()) {
      return 'generic';
    }
    let hostname = urlOrHost.trim().toLowerCase();
    try {
      if (hostname.includes('://')) {
        hostname = new URL(hostname).hostname.toLowerCase();
      }
    } catch {
      return 'generic';
    }
    if (/(^|\.)pinterest\.[a-z.]+$/i.test(hostname) || /(^|\.)pinimg\.com$/i.test(hostname)) {
      return 'pinterest';
    }
    if (/(^|\.)huaban\.com$/i.test(hostname) || /(^|\.)huabanimg\.com$/i.test(hostname)) {
      return 'huaban';
    }
    if (/(^|\.)artstation\.com$/i.test(hostname)) {
      return 'artstation';
    }
    if (/(^|\.)behance\.net$/i.test(hostname)) {
      return 'behance';
    }
    if (/(^|\.)pixiv\.net$/i.test(hostname) || /(^|\.)pximg\.net$/i.test(hostname)) {
      return 'pixiv';
    }
    return 'generic';
  }

  /**
   * 判断是否为头像、默认占位图或过小的非内容图
   * @param {string} url 图片地址
   * @param {number} [width] 图片渲染或自然宽度
   * @param {number} [height] 图片渲染或自然高度
   * @returns {boolean}
   */
  function isAvatarOrTinyUrl(url, width, height) {
    if (typeof url !== 'string' || !url) {
      return true;
    }
    if (/^(data:image\/svg\+xml|blob:)/i.test(url.trim())) {
      return true;
    }
    if (AVATAR_SIZE_REGEX.test(url)) {
      return true;
    }
    if (/\/avatars?\/|user_avatar|default_profile|\/rs\/|favicon|sprite|emoji/i.test(url)) {
      return true;
    }
    if (
      typeof width === 'number' &&
      typeof height === 'number' &&
      width > 0 &&
      height > 0 &&
      width < 110 &&
      height < 110
    ) {
      return true;
    }
    return false;
  }

  /**
   * 解析单条 pinimg URL 的结构化字段
   * @param {string} url 图片链接
   * @returns {{origin: string, sizeToken: string, pathWithoutExt: string, hash: string, ext: string, normalizedUrl: string} | null}
   */
  function parsePinimgUrl(url) {
    if (typeof url !== 'string') {
      return null;
    }
    const clean = url.trim();
    const match = clean.match(PINIMG_PATH_REGEX);
    if (!match) {
      return null;
    }
    return {
      origin: match[1],
      sizeToken: match[2],
      pathWithoutExt: match[3],
      hash: match[4].toLowerCase(),
      ext: match[5].toLowerCase(),
      normalizedUrl: `${match[1]}/${match[2]}/${match[3]}.${match[5].toLowerCase()}`
    };
  }

  /**
   * 生成通用字符串短指纹（用于非 Pinterest 图片的去重与历史记录）
   * @param {string} input
   * @returns {string}
   */
  function hashString(input) {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < input.length; i += 1) {
      const ch = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (
      (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0')
    );
  }

  /**
   * 提取媒体唯一 hash（Pinterest 使用 CDN 内容 hash；其他站点基于去参数后的标准路径生成稳定指纹）
   * @param {string} url 媒体链接
   * @returns {string | null}
   */
  function extractPinHash(url) {
    const parsed = parsePinimgUrl(url);
    if (parsed) {
      return parsed.hash;
    }
    if (typeof url !== 'string' || !url.trim()) {
      return null;
    }
    try {
      const u = new URL(url.trim());
      if (!/^https?:$/i.test(u.protocol)) {
        return null;
      }
      const canonical = normalizeCanonicalKey(u);
      return hashString(canonical);
    } catch {
      return null;
    }
  }

  /**
   * 为通用站点构造去分辨率后缀的标准键（减少不同缩略图尺寸造成的重复）
   * @param {URL} u
   * @returns {string}
   */
  function normalizeCanonicalKey(u) {
    let path = u.pathname;
    if (/huaban|huabanimg/i.test(u.hostname)) {
      path = path.replace(/_(fw|sq|w)\d+.*$/i, '');
    } else if (/artstation\.com/i.test(u.hostname)) {
      path = path.replace(/\/(smaller_square|micro_square|small|medium|large|4k)\//i, '/IMAGE_SIZE/');
    }
    if (/twimg\.com$/i.test(u.hostname)) {
      return `${u.origin}${path}`;
    }
    return `${u.origin}${path}${u.search}`;
  }

  /**
   * 解析 HTML img 元素的 srcset 属性，并按倍率/宽度从大到小排序
   * @param {string} srcset img 的 srcset 字符串
   * @param {boolean} [allowGeneric=false] 是否允许非 pinimg 的 HTTP(S) 链接
   * @returns {string[]} 按清晰度降序排列的 URL 数组
   */
  function parseSrcsetDescending(srcset, allowGeneric = false) {
    if (typeof srcset !== 'string' || !srcset.trim()) {
      return [];
    }
    const entries = srcset
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => {
        const parts = item.split(/\s+/);
        const url = parts[0];
        const descriptor = parts[1] || '1x';
        let weight = 1;
        if (descriptor.endsWith('w')) {
          weight = parseFloat(descriptor) || 1;
        } else if (descriptor.endsWith('x')) {
          weight = (parseFloat(descriptor) || 1) * 1000;
        }
        const parsed = parsePinimgUrl(url);
        if (parsed) {
          if (parsed.sizeToken.toLowerCase() === 'originals') {
            weight = 999999;
          } else {
            const widthMatch = parsed.sizeToken.match(/^(\d+)x/i);
            if (widthMatch) {
              weight = Math.max(weight, parseInt(widthMatch[1], 10));
            }
          }
        }
        return { url, weight };
      })
      .filter((entry) => (allowGeneric ? /^https?:\/\//i.test(entry.url) : isPinimgUrl(entry.url)));

    entries.sort((a, b) => b.weight - a.weight);

    const seen = new Set();
    const result = [];
    for (const entry of entries) {
      if (!seen.has(entry.url)) {
        seen.add(entry.url);
        result.push(entry.url);
      }
    }
    return result;
  }

  /**
   * 为花瓣 / ArtStation / Twitter / 通用站点构造高清原图候选
   * @param {string} url
   * @param {string} [srcset]
   * @returns {string[]}
   */
  function buildSiteSpecificCandidates(url, srcset) {
    const candidates = [];
    const seen = new Set();
    const addCandidate = (u) => {
      if (typeof u === 'string' && /^https?:\/\//i.test(u.trim()) && !seen.has(u.trim())) {
        seen.add(u.trim());
        candidates.push(u.trim());
      }
    };

    const srcsetUrls = parseSrcsetDescending(srcset || '', true);
    const cleanUrl = typeof url === 'string' ? url.trim() : '';

    if (cleanUrl) {
      try {
        const u = new URL(cleanUrl);
        // 花瓣网：去除 _fw658 / _sq320 / /format,webp 等压缩后缀
        if (/huaban|huabanimg/i.test(u.hostname)) {
          const stripped = cleanUrl
            .replace(/_(fw|sq|w)\d+[^?#]*/i, '')
            .replace(/\/(format|resize),[^/]+/gi, '');
          addCandidate(stripped);
        }

        // ArtStation：尝试 4k -> large -> 原链接
        if (/artstation\.com$/i.test(u.hostname)) {
          if (/\/(smaller_square|micro_square|small|medium|large)\//i.test(cleanUrl)) {
            addCandidate(cleanUrl.replace(/\/(smaller_square|micro_square|small|medium|large)\//i, '/4k/'));
            addCandidate(cleanUrl.replace(/\/(smaller_square|micro_square|small|medium)\//i, '/large/'));
          }
        }

        // X (Twitter) pbs.twimg.com：优先请求 name=orig
        if (/pbs\.twimg\.com$/i.test(u.hostname) && /\/media\//i.test(u.pathname)) {
          const origUrl = new URL(cleanUrl);
          origUrl.searchParams.set('name', 'orig');
          addCandidate(origUrl.toString());
        }

        // Behance：尝试将缩略图路径升级为原图路径
        if (/behance\.net$/i.test(u.hostname) && /\/project_modules\/[^/]+\//i.test(cleanUrl)) {
          addCandidate(cleanUrl.replace(/\/project_modules\/[^/]+\//i, '/project_modules/source/'));
          addCandidate(cleanUrl.replace(/\/project_modules\/[^/]+\//i, '/project_modules/fs/'));
        }
      } catch {
        // 忽略 URL 解析错误
      }
    }

    for (const sUrl of srcsetUrls) {
      addCandidate(sUrl);
    }
    addCandidate(cleanUrl);
    return candidates;
  }

  /**
   * 构造高清原图探测候选列表：
   * 1. Pinterest 链接：优先 /originals/ + 原后缀（或动图模式优先 gif），其次常见格式，最后 srcset 兜底
   * 2. 跨站媒体 / 视频链接：按站点高清规则与 srcset 降序生成候选
   * @param {string} url 当前媒体 URL
   * @param {string} [srcset] 可选的 img srcset 字符串
   * @param {{preferGif?: boolean, videoUrl?: string}} [options]
   * @returns {string[]} 去重后的候选 URL 列表
   */
  function buildOriginalCandidates(url, srcset, options = {}) {
    const candidates = [];
    const seen = new Set();

    const addCandidate = (candidateUrl) => {
      if (candidateUrl && !seen.has(candidateUrl)) {
        seen.add(candidateUrl);
        candidates.push(candidateUrl);
      }
    };

    if (options && options.videoUrl && /^https?:\/\//i.test(options.videoUrl)) {
      addCandidate(options.videoUrl.trim());
    }
    if (isPinVideoUrl(url)) {
      addCandidate(url.trim());
      return candidates;
    }

    const srcsetUrls = parseSrcsetDescending(srcset || '', false);
    const primaryUrl = isPinimgUrl(url) ? url.trim() : srcsetUrls[0] || '';
    const parsed = parsePinimgUrl(primaryUrl);

    if (parsed) {
      const preferGif = Boolean(options && options.preferGif);
      const extOrder = preferGif ? GIF_FIRST_EXTENSIONS : ORIGINAL_EXTENSIONS;

      if (preferGif) {
        addCandidate(`${parsed.origin}/originals/${parsed.pathWithoutExt}.gif`);
      } else {
        addCandidate(`${parsed.origin}/originals/${parsed.pathWithoutExt}.${parsed.ext}`);
      }

      for (const ext of extOrder) {
        addCandidate(`${parsed.origin}/originals/${parsed.pathWithoutExt}.${ext}`);
      }

      for (const fallbackUrl of srcsetUrls) {
        addCandidate(fallbackUrl);
      }
      if (typeof url === 'string' && url.trim()) {
        addCandidate(url.trim());
      }
      return candidates;
    }

    // 非 pinimg 的通用站点图片处理
    return buildSiteSpecificCandidates(url, srcset);
  }

  /**
   * 挑选最适合在弹窗里展示的高清缩略图地址（不大于 736x 以兼顾加载速度与清晰度）
   * @param {string} url 当前图片 URL
   * @param {string} [srcset] 可选的 srcset 字符串
   * @returns {string}
   */
  function pickPreviewUrl(url, srcset) {
    const srcsetUrls = parseSrcsetDescending(srcset || '', true);
    const parsed = parsePinimgUrl(url) || parsePinimgUrl(srcsetUrls[0] || '');
    if (parsed) {
      return `${parsed.origin}/474x/${parsed.pathWithoutExt}.${parsed.ext}`;
    }
    return url || srcsetUrls[0] || '';
  }

  /**
   * 清理文件名中的非法字符（兼容 Windows / macOS / Linux）
   * @param {string} rawName 原始文本
   * @param {number} [maxLength=48] 最大保留长度
   * @returns {string}
   */
  function sanitizeFilenameSegment(rawName, maxLength = 48) {
    if (typeof rawName !== 'string') {
      return '';
    }
    return rawName
      .replace(/[<>:"/\\|?*\u0000-\u001F]/g, ' ')
      .replace(/\s+/g, '_')
      .replace(/^[._]+|[._]+$/g, '')
      .slice(0, maxLength);
  }

  /**
   * 清理保存目录路径（去除前导斜杠、相对跳转 .. 等不安全路径片段）
   * @param {string} folderName 用户输入的子目录名
   * @returns {string}
   */
  function sanitizeFolderName(folderName) {
    if (typeof folderName !== 'string') {
      return 'Pinterest';
    }
    const segments = folderName
      .split(/[\\/]+/)
      .map((seg) => sanitizeFilenameSegment(seg, 40))
      .filter((seg) => seg && seg !== '.' && seg !== '..');
    return segments.length > 0 ? segments.join('/') : 'Pinterest';
  }

  /**
   * 根据响应 Content-Type 或最终命中 URL 推断扩展名
   * @param {string} resolvedUrl 实际下载的 URL
   * @param {string} [contentType] HTTP 响应的 Content-Type
   * @returns {string}
   */
  function inferExtension(resolvedUrl, contentType) {
    const ct = (contentType || '').toLowerCase();
    if (ct.includes('video/mp4')) return 'mp4';
    if (ct.includes('video/webm')) return 'webm';
    if (ct.includes('image/png')) return 'png';
    if (ct.includes('image/webp')) return 'webp';
    if (ct.includes('image/gif')) return 'gif';
    if (ct.includes('image/avif')) return 'avif';
    if (ct.includes('image/jpeg') || ct.includes('image/jpg')) return 'jpg';

    const parsed = parsePinimgUrl(resolvedUrl);
    if (parsed && parsed.ext) {
      return parsed.ext === 'jpeg' ? 'jpg' : parsed.ext;
    }

    if (typeof resolvedUrl === 'string') {
      try {
        const u = new URL(resolvedUrl);
        const match = u.pathname.match(/\.([a-z0-9]{2,5})$/i);
        if (match) {
          const ext = match[1].toLowerCase();
          if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'mp4', 'webm'].includes(ext)) {
            return ext === 'jpeg' ? 'jpg' : ext;
          }
        }
        const fmt = (u.searchParams.get('format') || '').toLowerCase();
        if (['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(fmt)) {
          return fmt === 'jpeg' ? 'jpg' : fmt;
        }
      } catch {
        // 忽略 URL 解析错误
      }
    }
    return 'jpg';
  }

  /**
   * 构造最终传递给 chrome.downloads.download 或 ZIP 打包的相对路径文件名
   * @param {{pinId?: string, title?: string, hash?: string, mediaType?: string}} pinInfo 媒体元数据
   * @param {string} resolvedUrl 最终探测成功的原图/视频 URL
   * @param {string} [folderName='Pinterest'] 保存子目录
   * @param {string} [contentType] 可选 MIME 类型
   * @returns {string}
   */
  function buildDownloadFilename(pinInfo, resolvedUrl, folderName = 'Pinterest', contentType = '') {
    const safeFolder = sanitizeFolderName(folderName);
    const parsed = parsePinimgUrl(resolvedUrl);
    const hash = (pinInfo && pinInfo.hash) || (parsed ? parsed.hash : '') || String(Date.now());
    const shortHash = hash.slice(0, 10);
    const pinId = sanitizeFilenameSegment(pinInfo && pinInfo.pinId ? String(pinInfo.pinId) : '', 24);
    const title = sanitizeFilenameSegment(pinInfo && pinInfo.title ? String(pinInfo.title) : '', 36);
    const ext = inferExtension(resolvedUrl, contentType);

    const prefix =
      ext === 'mp4' || ext === 'webm' || (pinInfo && pinInfo.mediaType === 'video')
        ? 'vid'
        : isPinimgUrl(resolvedUrl) || pinId
          ? 'pin'
          : 'img';

    const parts = [];
    if (pinId) {
      parts.push(`${prefix}_${pinId}`);
    } else {
      parts.push(prefix);
    }
    if (title) {
      parts.push(title);
    }
    parts.push(shortHash);

    return `${safeFolder}/${parts.join('_')}.${ext}`;
  }

  /**
   * 构造“一键以图搜图 / 找原站出处”链接
   * @param {string} imageUrl 图片链接
   * @param {'lens'|'yandex'|'saucenao'} [engine='lens'] 搜索引擎
   * @returns {string}
   */
  function buildSearchByImageUrl(imageUrl, engine = 'lens') {
    const encoded = encodeURIComponent(imageUrl || '');
    if (engine === 'yandex') {
      return `https://yandex.com/images/search?rpt=imageview&url=${encoded}`;
    }
    if (engine === 'saucenao') {
      return `https://saucenao.com/search.php?url=${encoded}`;
    }
    return `https://lens.google.com/uploadbyurl?url=${encoded}`;
  }

  /**
   * 将字节数格式化为人类可读的大小文本
   * @param {number} bytes 文件字节数
   * @returns {string}
   */
  function formatFileSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) {
      return '';
    }
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  const exportedApi = {
    isPinimgUrl,
    isPinVideoUrl,
    detectSiteKind,
    isAvatarOrTinyUrl,
    parsePinimgUrl,
    extractPinHash,
    parseSrcsetDescending,
    buildSiteSpecificCandidates,
    buildOriginalCandidates,
    pickPreviewUrl,
    sanitizeFilenameSegment,
    sanitizeFolderName,
    inferExtension,
    buildDownloadFilename,
    buildSearchByImageUrl,
    formatFileSize
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportedApi;
  }
  if (globalScope) {
    globalScope.PinImgUtils = exportedApi;
  }
})(typeof self !== 'undefined' ? self : globalThis);
