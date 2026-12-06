/**
 * Pinterest 高清原图抓取助手 v2.0 - 后台 Service Worker
 * 负责：右键菜单、多后缀/动图/视频探测、下载历史与去重、WebP 格式转换、批量限速/ZIP打包下载
 */
importScripts('utils/pinimg.js', 'utils/zip.js');

const {
  isPinimgUrl,
  isPinVideoUrl,
  extractPinHash,
  buildOriginalCandidates,
  buildDownloadFilename,
  sanitizeFilenameSegment,
  sanitizeFolderName,
  inferExtension,
  formatFileSize
} = self.PinImgUtils;

const { createZipBytes } = self.PinZipUtils;

const CONTEXT_MENU_ID = 'pinterest-hd-download-original';
const STORAGE_FOLDER_KEY = 'downloadFolder';
const STORAGE_SETTINGS_KEY = 'userSettings';
const STORAGE_HISTORY_KEY = 'downloadHistory';
const STORAGE_HASHES_KEY = 'downloadedHashes';

const DEFAULT_SETTINGS = {
  downloadFolder: 'Pinterest',
  autoBoardFolder: true,
  skipDuplicates: true,
  preferGif: true,
  convertWebpTo: 'keep',
  minWidth: 0,
  minSizeKB: 0,
  orientation: 'all',
  altHoverDownload: true,
  searchEngine: 'lens',
  enableHoverOnGeneric: false
};

const MAX_HISTORY_ITEMS = 300;
const MAX_HASH_RECORDS = 5000;
const BATCH_CONCURRENCY = 3;
const BATCH_DELAY_MS = 180;
const MAX_ZIP_CHUNK_BYTES = 35 * 1024 * 1024;

/**
 * 当前批量下载状态（用于弹窗关闭重开时恢复显示进度）
 */
const batchState = {
  running: false,
  cancelled: false,
  zipMode: false,
  total: 0,
  completed: 0,
  succeeded: 0,
  skipped: 0,
  failed: 0,
  lastError: ''
};

let storageWriteQueue = Promise.resolve();

/**
 * 串行化写入 chrome.storage.local，防止并发 worker 覆盖历史记录
 * @param {() => Promise<any>} task
 * @returns {Promise<any>}
 */
function enqueueStorageWrite(task) {
  const run = storageWriteQueue.then(task, task);
  storageWriteQueue = run.catch(() => {});
  return run;
}

/**
 * 简易异步延时函数
 * @param {number} ms 毫秒数
 * @returns {Promise<void>}
 */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 读取并合并用户配置（兼容 v1.0 旧的 downloadFolder 存储键）
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
async function getSettings() {
  try {
    const data = await chrome.storage.local.get([STORAGE_SETTINGS_KEY, STORAGE_FOLDER_KEY]);
    const saved = data[STORAGE_SETTINGS_KEY] || {};
    const folder = sanitizeFolderName(
      saved.downloadFolder || data[STORAGE_FOLDER_KEY] || DEFAULT_SETTINGS.downloadFolder
    );
    return {
      ...DEFAULT_SETTINGS,
      ...saved,
      downloadFolder: folder
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/**
 * 保存用户配置
 * @param {Partial<typeof DEFAULT_SETTINGS>} patch
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
async function saveSettings(patch) {
  return enqueueStorageWrite(async () => {
    const current = await getSettings();
    const next = {
      ...current,
      ...(patch || {})
    };
    next.downloadFolder = sanitizeFolderName(next.downloadFolder || DEFAULT_SETTINGS.downloadFolder);
    await chrome.storage.local.set({
      [STORAGE_SETTINGS_KEY]: next,
      [STORAGE_FOLDER_KEY]: next.downloadFolder
    });
    return next;
  });
}

/**
 * 读取下载历史与已下载 hash 索引
 * @returns {Promise<{history: Array<object>, hashes: Record<string, number>}>}
 */
async function getHistoryData() {
  try {
    const data = await chrome.storage.local.get([STORAGE_HISTORY_KEY, STORAGE_HASHES_KEY]);
    const history = Array.isArray(data[STORAGE_HISTORY_KEY]) ? data[STORAGE_HISTORY_KEY] : [];
    const hashes =
      data[STORAGE_HASHES_KEY] && typeof data[STORAGE_HASHES_KEY] === 'object'
        ? data[STORAGE_HASHES_KEY]
        : {};
    return { history, hashes };
  } catch {
    return { history: [], hashes: {} };
  }
}

/**
 * 记录一条成功下载的媒体记录并写入去重索引
 * @param {object} entry
 */
async function recordDownloadSuccess(entry) {
  if (!entry) return;
  return enqueueStorageWrite(async () => {
    const { history, hashes } = await getHistoryData();
    const now = Date.now();
    const hash = entry.hash || extractPinHash(entry.resolvedUrl);
    if (hash) {
      hashes[hash] = now;
      const keys = Object.keys(hashes);
      if (keys.length > MAX_HASH_RECORDS) {
        keys.sort((a, b) => (hashes[a] || 0) - (hashes[b] || 0));
        const removeCount = keys.length - MAX_HASH_RECORDS;
        for (let i = 0; i < removeCount; i += 1) {
          delete hashes[keys[i]];
        }
      }
    }

    const record = {
      id: `${now}_${Math.random().toString(36).slice(2, 7)}`,
      hash: hash || '',
      pinId: entry.pinId || '',
      title: entry.title || '',
      filename: entry.filename || '',
      resolvedUrl: entry.resolvedUrl || '',
      previewUrl: entry.previewUrl || entry.resolvedUrl || '',
      mediaType: entry.mediaType || 'image',
      sizeText: entry.sizeText || '',
      sourceSite: entry.sourceSite || 'pinterest',
      downloadId: entry.downloadId || null,
      downloadedAt: now
    };

    const nextHistory = [record, ...history.filter((h) => !hash || h.hash !== hash)].slice(
      0,
      MAX_HISTORY_ITEMS
    );

    await chrome.storage.local.set({
      [STORAGE_HISTORY_KEY]: nextHistory,
      [STORAGE_HASHES_KEY]: hashes
    });
  });
}

/**
 * 清空下载历史与去重索引
 */
async function clearHistoryData() {
  return enqueueStorageWrite(async () => {
    await chrome.storage.local.set({
      [STORAGE_HISTORY_KEY]: [],
      [STORAGE_HASHES_KEY]: {}
    });
  });
}

/**
 * 根据基础目录、自动画板开关与条目上下文计算最终保存子目录
 * @param {typeof DEFAULT_SETTINGS} settings
 * @param {object} item
 * @param {string} [overrideFolder]
 * @returns {string}
 */
function resolveTargetFolder(settings, item, overrideFolder) {
  const base = sanitizeFolderName(
    typeof overrideFolder === 'string' && overrideFolder.trim()
      ? overrideFolder
      : settings.downloadFolder
  );
  if (!settings.autoBoardFolder) {
    return base;
  }
  const subRaw = (item && (item.boardName || item.siteFolder)) || '';
  const sub = sanitizeFilenameSegment(subRaw, 36);
  if (!sub || sub.toLowerCase() === base.toLowerCase()) {
    return base;
  }
  return sanitizeFolderName(`${base}/${sub}`);
}

/**
 * 探测单个候选 URL 是否真实存在且为有效图片或视频
 * @param {string} url 候选媒体链接
 * @returns {Promise<{ok: boolean, url: string, contentType: string, contentLength: number}>}
 */
async function probeImageUrl(url) {
  try {
    const headResp = await fetch(url, {
      method: 'HEAD',
      cache: 'no-store'
    });

    if (headResp.ok) {
      const contentType = headResp.headers.get('content-type') || '';
      const contentLength = parseInt(headResp.headers.get('content-length') || '0', 10) || 0;
      const lowerCt = contentType.toLowerCase();
      if (!lowerCt || lowerCt.startsWith('image/') || lowerCt.startsWith('video/')) {
        return {
          ok: true,
          url: headResp.url || url,
          contentType,
          contentLength
        };
      }
    }

    if (headResp.status === 405 || headResp.status === 403 || headResp.status === 400) {
      const controller = new AbortController();
      try {
        const getResp = await fetch(url, {
          method: 'GET',
          cache: 'no-store',
          signal: controller.signal
        });
        const contentType = getResp.headers.get('content-type') || '';
        const contentLength = parseInt(getResp.headers.get('content-length') || '0', 10) || 0;
        const finalUrl = getResp.url || url;
        controller.abort();

        const lowerCt = contentType.toLowerCase();
        if (getResp.ok && (!lowerCt || lowerCt.startsWith('image/') || lowerCt.startsWith('video/'))) {
          return {
            ok: true,
            url: finalUrl,
            contentType,
            contentLength
          };
        }
      } catch {
        controller.abort();
      }
    }
  } catch {
    // 忽略单次探测失败，继续尝试下一个候选链接
  }

  return { ok: false, url, contentType: '', contentLength: 0 };
}

/**
 * 从候选列表中按优先级探测出第一个可用的高清原图/视频地址
 * @param {string[]} candidates 候选 URL 数组
 * @returns {Promise<{url: string, contentType: string, contentLength: number, isOriginal: boolean}>}
 */
async function resolveBestImageUrl(candidates) {
  for (const candidate of candidates) {
    const probed = await probeImageUrl(candidate);
    if (probed.ok) {
      return {
        url: probed.url,
        contentType: probed.contentType,
        contentLength: probed.contentLength,
        isOriginal: /\/originals\//i.test(probed.url) || isPinVideoUrl(probed.url)
      };
    }
  }

  const fallbackUrl = candidates[candidates.length - 1] || candidates[0] || '';
  return {
    url: fallbackUrl,
    contentType: '',
    contentLength: 0,
    isOriginal: /\/originals\//i.test(fallbackUrl) || isPinVideoUrl(fallbackUrl)
  };
}

/**
 * 将 Blob 安全转换为 Base64 Data URL（兼容无 URL.createObjectURL 的 MV3 Service Worker）
 * @param {Blob|Uint8Array} input
 * @param {string} [mimeType]
 * @returns {Promise<string>}
 */
async function toDataUrl(input, mimeType = 'application/octet-stream') {
  const bytes =
    input instanceof Uint8Array
      ? input
      : new Uint8Array(await input.arrayBuffer());
  const resolvedMime = input instanceof Blob && input.type ? input.type : mimeType;

  const chunkSize = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode.apply(null, slice));
  }
  return `data:${resolvedMime};base64,${btoa(parts.join(''))}`;
}

/**
 * 如有需要，将 WebP（非动图）在离屏画布转为 PNG / JPG
 * @param {ArrayBuffer} buffer 原始图片字节
 * @param {string} sourceExt 原始后缀
 * @param {'keep'|'png'|'jpg'} convertTarget
 * @returns {Promise<{bytes: Uint8Array, ext: string, mime: string}>}
 */
async function maybeConvertImageBytes(buffer, sourceExt, convertTarget) {
  const rawBytes = new Uint8Array(buffer);
  const rawMime =
    sourceExt === 'png'
      ? 'image/png'
      : sourceExt === 'webp'
        ? 'image/webp'
        : sourceExt === 'gif'
          ? 'image/gif'
          : sourceExt === 'mp4'
            ? 'video/mp4'
            : 'image/jpeg';

  if (
    convertTarget === 'keep' ||
    sourceExt !== 'webp' ||
    typeof OffscreenCanvas === 'undefined' ||
    typeof createImageBitmap === 'undefined'
  ) {
    return { bytes: rawBytes, ext: sourceExt, mime: rawMime };
  }

  try {
    const srcBlob = new Blob([rawBytes], { type: 'image/webp' });
    const bitmap = await createImageBitmap(srcBlob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    const targetMime = convertTarget === 'png' ? 'image/png' : 'image/jpeg';
    const targetExt = convertTarget === 'png' ? 'png' : 'jpg';

    if (targetExt === 'jpg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, bitmap.width, bitmap.height);
    }
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();

    const outBlob = await canvas.convertToBlob({
      type: targetMime,
      quality: targetExt === 'jpg' ? 0.94 : undefined
    });
    const outBytes = new Uint8Array(await outBlob.arrayBuffer());
    return { bytes: outBytes, ext: targetExt, mime: targetMime };
  } catch {
    return { bytes: rawBytes, ext: sourceExt, mime: rawMime };
  }
}

/**
 * 替换路径后缀
 * @param {string} filename
 * @param {string} newExt
 * @returns {string}
 */
function replaceExt(filename, newExt) {
  return filename.replace(/\.[^.]+$/, `.${newExt}`);
}

/**
 * 执行单张原图/动图/视频探测与下载（支持去重、体积过滤与 WebP 转码）
 * @param {object} item 媒体描述对象
 * @param {{respectFilters?: boolean, settings?: typeof DEFAULT_SETTINGS, hashes?: Record<string, number>}} [options]
 * @returns {Promise<object>}
 */
async function downloadSinglePin(item, options = {}) {
  if (!item || (!item.url && !item.videoUrl)) {
    return { ok: false, error: '缺少有效的媒体地址' };
  }

  const settings = options.settings || (await getSettings());
  const itemHash = item.hash || extractPinHash(item.videoUrl || item.url);

  if (options.respectFilters && settings.skipDuplicates && itemHash) {
    const hashes = options.hashes || (await getHistoryData()).hashes;
    if (hashes[itemHash]) {
      return { ok: false, skipped: true, reason: '已下载过，已跳过' };
    }
  }

  const preferGif = Boolean(item.isGif) || (settings.preferGif && /\.gif(?:[?#]|$)/i.test(item.url || ''));
  const candidates = buildOriginalCandidates(item.url || item.videoUrl, item.srcset || '', {
    preferGif,
    videoUrl: item.videoUrl || ''
  });

  if (candidates.length === 0) {
    return { ok: false, error: '无法解析媒体地址' };
  }

  const resolved = await resolveBestImageUrl(candidates);
  if (!resolved.url) {
    return { ok: false, error: '未找到可用的原图链接' };
  }

  const minBytes = (Number(settings.minSizeKB) || 0) * 1024;
  if (
    options.respectFilters &&
    minBytes > 0 &&
    resolved.contentLength > 0 &&
    resolved.contentLength < minBytes
  ) {
    return { ok: false, skipped: true, reason: `体积小于 ${settings.minSizeKB} KB` };
  }

  const targetFolder = resolveTargetFolder(settings, item, item.folderName);
  let filename = buildDownloadFilename(item, resolved.url, targetFolder, resolved.contentType);
  let downloadUrl = resolved.url;
  let finalSize = resolved.contentLength;
  const sourceExt = inferExtension(resolved.url, resolved.contentType);

  // 若启用 WebP 转存且当前命中静态 WebP，则拉取并本地转码后下载
  if (settings.convertWebpTo !== 'keep' && sourceExt === 'webp') {
    try {
      const resp = await fetch(resolved.url, { cache: 'no-store' });
      if (resp.ok) {
        const buf = await resp.arrayBuffer();
        const converted = await maybeConvertImageBytes(buf, sourceExt, settings.convertWebpTo);
        if (converted.ext !== sourceExt) {
          filename = replaceExt(filename, converted.ext);
          downloadUrl = await toDataUrl(converted.bytes, converted.mime);
          finalSize = converted.bytes.byteLength;
        }
      }
    } catch {
      // 转码失败时自动回退原始直链下载
    }
  }

  try {
    const downloadId = await chrome.downloads.download({
      url: downloadUrl,
      filename,
      conflictAction: 'uniquify',
      saveAs: false
    });

    const sizeText = formatFileSize(finalSize);
    const detectedMediaType =
      sourceExt === 'mp4' || sourceExt === 'webm'
        ? 'video'
        : sourceExt === 'gif'
          ? 'gif'
          : item.mediaType || 'image';

    await recordDownloadSuccess({
      hash: itemHash,
      pinId: item.pinId || '',
      title: item.title || '',
      filename,
      resolvedUrl: resolved.url,
      previewUrl: item.previewUrl || resolved.url,
      mediaType: detectedMediaType,
      sizeText,
      sourceSite: item.siteKind || 'pinterest',
      downloadId
    });

    return {
      ok: true,
      downloadId,
      resolvedUrl: resolved.url,
      filename,
      sizeText,
      mediaType: detectedMediaType,
      isOriginal: resolved.isOriginal
    };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : '浏览器下载任务启动失败'
    };
  }
}

/**
 * 广播当前批量下载进度到所有已打开的弹窗页面
 */
function broadcastBatchState() {
  chrome.runtime
    .sendMessage({
      type: 'BATCH_PROGRESS',
      state: { ...batchState }
    })
    .catch(() => {});
}

/**
 * 格式化 ZIP 包名称
 * @param {string} folderName
 * @param {number} [partIndex]
 * @returns {string}
 */
function buildZipFilename(folderName, partIndex) {
  const safeBase = sanitizeFolderName(folderName);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(
    now.getHours()
  )}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const suffix = partIndex ? `_part${partIndex}` : '';
  return `${safeBase}/Bundle_${stamp}${suffix}.zip`;
}

/**
 * 将收集到的字节条目分卷打包并触发 Chrome 下载
 * @param {Array<{name: string, data: Uint8Array}>} entries
 * @param {string} baseFolder
 */
async function flushZipEntries(entries, baseFolder) {
  if (!entries || entries.length === 0) return;

  const chunks = [];
  let current = [];
  let currentBytes = 0;

  for (const entry of entries) {
    if (current.length > 0 && currentBytes + entry.data.byteLength > MAX_ZIP_CHUNK_BYTES) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(entry);
    currentBytes += entry.data.byteLength;
  }
  if (current.length > 0) {
    chunks.push(current);
  }

  for (let i = 0; i < chunks.length; i += 1) {
    const zipBytes = createZipBytes(chunks[i]);
    const zipDataUrl = await toDataUrl(zipBytes, 'application/zip');
    const zipFilename = buildZipFilename(baseFolder, chunks.length > 1 ? i + 1 : 0);
    await chrome.downloads.download({
      url: zipDataUrl,
      filename: zipFilename,
      conflictAction: 'uniquify',
      saveAs: false
    });
  }
}

/**
 * 限速并发批量下载多张媒体（支持普通直存与 ZIP 打包模式）
 * @param {Array<object>} items 待下载列表
 * @param {string} [folderName] 保存子目录
 * @param {boolean} [zipMode=false] 是否打包为 ZIP
 */
async function startBatchDownload(items, folderName, zipMode = false) {
  if (batchState.running) {
    return { ok: false, error: '当前已有批量下载任务正在执行中' };
  }
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, error: '没有可下载的媒体' };
  }

  const settings = await saveSettings({
    downloadFolder: sanitizeFolderName(folderName || DEFAULT_SETTINGS.downloadFolder)
  });
  const { hashes } = await getHistoryData();

  batchState.running = true;
  batchState.cancelled = false;
  batchState.zipMode = Boolean(zipMode);
  batchState.total = items.length;
  batchState.completed = 0;
  batchState.succeeded = 0;
  batchState.skipped = 0;
  batchState.failed = 0;
  batchState.lastError = '';
  broadcastBatchState();

  const zipEntries = [];
  let cursor = 0;

  async function worker() {
    while (cursor < items.length && !batchState.cancelled) {
      const currentIndex = cursor++;
      const target = items[currentIndex];

      if (!zipMode) {
        const result = await downloadSinglePin(
          { ...target, folderName: settings.downloadFolder },
          { respectFilters: true, settings, hashes }
        );
        batchState.completed += 1;
        if (result.ok) {
          batchState.succeeded += 1;
        } else if (result.skipped) {
          batchState.skipped += 1;
        } else {
          batchState.failed += 1;
          batchState.lastError = result.error || '下载失败';
        }
      } else {
        // ZIP 打包模式：拉取字节并在完成后统一生成压缩包
        try {
          const itemHash = target.hash || extractPinHash(target.videoUrl || target.url);
          if (settings.skipDuplicates && itemHash && hashes[itemHash]) {
            batchState.completed += 1;
            batchState.skipped += 1;
          } else {
            const preferGif =
              Boolean(target.isGif) ||
              (settings.preferGif && /\.gif(?:[?#]|$)/i.test(target.url || ''));
            const candidates = buildOriginalCandidates(
              target.url || target.videoUrl,
              target.srcset || '',
              { preferGif, videoUrl: target.videoUrl || '' }
            );
            const resolved = await resolveBestImageUrl(candidates);
            const resp = await fetch(resolved.url, { cache: 'no-store' });
            if (!resp.ok) {
              throw new Error(`HTTP ${resp.status}`);
            }
            const buf = await resp.arrayBuffer();
            const minBytes = (Number(settings.minSizeKB) || 0) * 1024;
            if (minBytes > 0 && buf.byteLength > 0 && buf.byteLength < minBytes) {
              batchState.completed += 1;
              batchState.skipped += 1;
            } else {
              const sourceExt = inferExtension(resolved.url, resolved.contentType);
              const converted = await maybeConvertImageBytes(
                buf,
                sourceExt,
                settings.convertWebpTo
              );
              const targetFolder = resolveTargetFolder(settings, target, settings.downloadFolder);
              let filename = buildDownloadFilename(
                target,
                resolved.url,
                targetFolder,
                resolved.contentType
              );
              if (converted.ext !== sourceExt) {
                filename = replaceExt(filename, converted.ext);
              }
              zipEntries.push({ name: filename, data: converted.bytes });
              await recordDownloadSuccess({
                hash: itemHash,
                pinId: target.pinId || '',
                title: target.title || '',
                filename,
                resolvedUrl: resolved.url,
                previewUrl: target.previewUrl || resolved.url,
                mediaType: converted.ext === 'mp4' ? 'video' : converted.ext === 'gif' ? 'gif' : 'image',
                sizeText: formatFileSize(converted.bytes.byteLength),
                sourceSite: target.siteKind || 'pinterest'
              });
              batchState.completed += 1;
              batchState.succeeded += 1;
            }
          }
        } catch (err) {
          batchState.completed += 1;
          batchState.failed += 1;
          batchState.lastError = (err && err.message) || 'ZIP 资源抓取失败';
        }
      }

      broadcastBatchState();
      if (!batchState.cancelled && cursor < items.length) {
        await delay(BATCH_DELAY_MS);
      }
    }
  }

  const workerCount = Math.min(BATCH_CONCURRENCY, items.length);
  const workers = Array.from({ length: workerCount }, () => worker());
  await Promise.all(workers);

  if (zipMode && zipEntries.length > 0 && !batchState.cancelled) {
    try {
      await flushZipEntries(zipEntries, settings.downloadFolder);
    } catch (err) {
      batchState.lastError = (err && err.message) || '生成 ZIP 压缩包失败';
    }
  }

  batchState.running = false;
  broadcastBatchState();

  return {
    ok: true,
    state: { ...batchState }
  };
}

/**
 * 注册浏览器右键菜单（全站图片与视频均支持右键一键抓原档）
 */
function registerContextMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: '下载高清原图 / 动图视频',
      contexts: ['image', 'video'],
      documentUrlPatterns: ['https://*/*', 'http://*/*']
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenu();
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenu();
});

/**
 * 响应右键菜单点击事件
 */
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID || !info.srcUrl) {
    return;
  }

  let extraMeta = {};
  if (tab && tab.id) {
    try {
      const metaResp = await chrome.tabs.sendMessage(tab.id, {
        type: 'LOOKUP_PIN_BY_URL',
        url: info.srcUrl
      });
      if (metaResp && metaResp.pin) {
        extraMeta = metaResp.pin;
      }
    } catch {
      // 未注入页面脚本时直接使用 srcUrl 下载
    }

    chrome.tabs
      .sendMessage(tab.id, {
        type: 'SHOW_TOAST',
        level: 'info',
        message: '正在嗅探最高清原档...'
      })
      .catch(() => {});
  }

  const res = await downloadSinglePin({
    ...extraMeta,
    url: info.srcUrl,
    videoUrl: info.mediaType === 'video' ? info.srcUrl : extraMeta.videoUrl || ''
  });

  if (tab && tab.id) {
    const suffix = res.sizeText ? `（${res.sizeText}）` : '';
    const qualityTag =
      res.mediaType === 'video'
        ? '原画视频'
        : res.mediaType === 'gif'
          ? 'GIF 动图'
          : res.isOriginal
            ? '高清原图'
            : '最高清版本';
    chrome.tabs
      .sendMessage(tab.id, {
        type: 'SHOW_TOAST',
        level: res.ok ? 'success' : 'error',
        message: res.ok ? `已开始下载${qualityTag}${suffix}` : `下载失败：${res.error}`
      })
      .catch(() => {});
  }
});

/**
 * 统一消息总线
 */
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') {
    return false;
  }

  if (message.type === 'DOWNLOAD_SINGLE_PIN') {
    downloadSinglePin(message.pin)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || '下载异常' }));
    return true;
  }

  if (message.type === 'DOWNLOAD_BATCH_PINS') {
    startBatchDownload(message.items, message.folderName, Boolean(message.zipMode))
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || '批量下载异常' }));
    return true;
  }

  if (message.type === 'CANCEL_BATCH_DOWNLOAD') {
    batchState.cancelled = true;
    broadcastBatchState();
    sendResponse({ ok: true, state: { ...batchState } });
    return false;
  }

  if (message.type === 'GET_BATCH_STATE') {
    sendResponse({ ok: true, state: { ...batchState } });
    return false;
  }

  if (message.type === 'GET_SETTINGS') {
    getSettings()
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch(() => sendResponse({ ok: true, settings: { ...DEFAULT_SETTINGS } }));
    return true;
  }

  if (message.type === 'SAVE_SETTINGS') {
    saveSettings(message.patch)
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'GET_HISTORY') {
    getHistoryData()
      .then(({ history, hashes }) => sendResponse({ ok: true, history, hashes }))
      .catch(() => sendResponse({ ok: true, history: [], hashes: {} }));
    return true;
  }

  if (message.type === 'CLEAR_HISTORY') {
    clearHistoryData()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'SHOW_DOWNLOAD_FILE') {
    if (message.downloadId && chrome.downloads && chrome.downloads.show) {
      try {
        chrome.downloads.show(message.downloadId);
        sendResponse({ ok: true });
      } catch {
        sendResponse({ ok: false });
      }
    } else {
      sendResponse({ ok: false });
    }
    return false;
  }

  if (message.type === 'PROBE_PIN_PREVIEW') {
    const candidates = buildOriginalCandidates(message.url, message.srcset || '', {
      preferGif: Boolean(message.isGif)
    });
    resolveBestImageUrl(candidates)
      .then((res) => sendResponse({ ok: true, ...res, sizeText: formatFileSize(res.contentLength) }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  return false;
});
