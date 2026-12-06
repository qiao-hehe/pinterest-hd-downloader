/**
 * Pinterest 高清原图抓取助手 v2.0 - 页面内容脚本
 * 负责：
 * 1. 支持 Pinterest 及花瓣/ArtStation/Behance/通用网页的图片、GIF 动图与 MP4 视频识别
 * 2. 独立悬浮双按钮条（下原图/动图/视频 + 一键以图搜图），支持按住 Alt 悬停秒下
 * 3. MutationObserver 持续采集并自动提取当前画板名/站点名用于归档
 */
(function initUniversalMediaContentScript() {
  'use strict';

  if (window.__pphdContentInitialized) {
    return;
  }
  window.__pphdContentInitialized = true;

  const utils = window.PinImgUtils;
  if (!utils) {
    return;
  }

  const STORAGE_SETTINGS_KEY = 'userSettings';
  const siteKind = utils.detectSiteKind(window.location.hostname);

  /** @type {Map<string, object>} */
  const collectedPins = new Map();
  const altCooldownMap = new Map();

  let settings = {
    altHoverDownload: true,
    searchEngine: 'lens',
    enableHoverOnGeneric: false
  };

  let floatingBar = null;
  let floatingBtn = null;
  let searchBtn = null;
  let toastContainer = null;
  let autoScrollBanner = null;
  let currentHoverEl = null;
  let currentHoverPin = null;
  let isPointerOverBar = false;
  let isDownloadingHover = false;
  let hoverResetTimer = null;
  let rafScheduled = false;
  let lastMouseEvent = null;
  let scanTimer = null;

  // 自动滚动状态
  let autoScrollTimer = null;
  let autoScrollRunning = false;
  let stagnantRounds = 0;
  let lastScrollHeight = 0;
  let lastRouteKey = getRouteKey();

  const DOWNLOAD_ICON_SVG =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>';
  const SPINNER_ICON_SVG =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>';
  const CHECK_ICON_SVG =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
  const SEARCH_ICON_SVG =
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>';

  /**
   * 同步用户设置
   */
  function loadLocalSettings() {
    if (!chrome.storage || !chrome.storage.local) return;
    chrome.storage.local.get(STORAGE_SETTINGS_KEY, (data) => {
      if (data && data[STORAGE_SETTINGS_KEY]) {
        settings = { ...settings, ...data[STORAGE_SETTINGS_KEY] };
      }
    });
  }

  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes) => {
      if (changes[STORAGE_SETTINGS_KEY] && changes[STORAGE_SETTINGS_KEY].newValue) {
        settings = { ...settings, ...changes[STORAGE_SETTINGS_KEY].newValue };
      }
    });
  }
  loadLocalSettings();

  /**
   * 获取当前列表级路由标识（用于检测是否切换了画板或搜索关键词）
   * @returns {string}
   */
  function getRouteKey() {
    const { pathname, search } = window.location;
    if (siteKind === 'pinterest' && /^\/pin\/\d+/i.test(pathname)) {
      return lastRouteKey || `${pathname}${search}`;
    }
    return `${pathname}${search}`;
  }

  /**
   * 提取当前画板名或网站名（用于按画板自动归档子目录）
   * @returns {string}
   */
  function getBoardOrSiteFolder() {
    if (siteKind === 'pinterest') {
      const { pathname } = window.location;
      if (
        pathname !== '/' &&
        !/^\/(search|ideas|today|settings|pin)\b/i.test(pathname)
      ) {
        const h1 = document.querySelector('h1');
        const h1Text = h1 ? (h1.textContent || '').trim() : '';
        if (h1Text && h1Text.length <= 40) {
          return h1Text;
        }
        const cleanedTitle = (document.title || '')
          .replace(/\s*[-|·]\s*Pinterest.*$/i, '')
          .trim();
        if (cleanedTitle && cleanedTitle.toLowerCase() !== 'pinterest') {
          return cleanedTitle;
        }
      }
      return '';
    }

    const siteMap = {
      huaban: '花瓣',
      artstation: 'ArtStation',
      behance: 'Behance',
      pixiv: 'Pixiv'
    };
    if (siteMap[siteKind]) {
      return siteMap[siteKind];
    }
    return window.location.hostname.replace(/^www\./i, '');
  }

  /**
   * 判断当前站点是否启用悬浮按钮
   * @returns {boolean}
   */
  function isHoverAllowedOnCurrentSite() {
    if (siteKind !== 'generic') {
      return true;
    }
    return Boolean(settings.enableHoverOnGeneric);
  }

  /**
   * 提取某个元素所属的 Pin ID
   * @param {Element} el
   * @returns {string}
   */
  function extractPinIdFromElement(el) {
    const anchor = el.closest('a[href*="/pin/"]');
    if (anchor) {
      const match = anchor.getAttribute('href').match(/\/pin\/(\d+)/i);
      if (match) {
        return match[1];
      }
    }
    const wrapper = el.closest('[data-test-pin-id], [data-pin-id]');
    if (wrapper) {
      const attrVal = wrapper.getAttribute('data-test-pin-id') || wrapper.getAttribute('data-pin-id');
      if (attrVal) {
        return attrVal;
      }
    }
    const locMatch = window.location.pathname.match(/\/pin\/(\d+)/i);
    if (locMatch) {
      return locMatch[1];
    }
    return '';
  }

  /**
   * 检测所在卡片是否为 GIF 动图或包含直链短视频
   * @param {Element} el
   * @returns {{isGif: boolean, videoUrl: string}}
   */
  function inspectCardMediaHints(el) {
    let isGif = false;
    let videoUrl = '';

    const container = el.closest(
      '[data-test-id="pin"], [data-test-id="pinWrapper"], [data-test-id="closeup-image"], [data-test-id="visual-content-container"], [data-test-id="story-pin-image-block"], a[href*="/pin/"]'
    );
    const scope = container || el.parentElement;

    if (scope) {
      // 检查 GIF 角标文字
      const badges = scope.querySelectorAll('span, div');
      for (let i = 0; i < Math.min(badges.length, 24); i += 1) {
        const txt = (badges[i].textContent || '').trim();
        if (txt === 'GIF' || txt === 'Gif') {
          isGif = true;
          break;
        }
      }

      // 检查同卡片内的 video 标签
      const video = scope.querySelector('video');
      if (video) {
        const src =
          video.currentSrc ||
          video.src ||
          (video.querySelector('source') && video.querySelector('source').src) ||
          '';
        if (src && /^https?:\/\//i.test(src) && !/^blob:/i.test(src)) {
          videoUrl = src;
        }
      }
    }

    // 在详情页兜底从页面资源记录里找最近加载的 Pinterest mp4 视频流
    if (!videoUrl && /^\/pin\/\d+/i.test(window.location.pathname) && scope && scope.querySelector('video')) {
      const resEntries = performance.getEntriesByType('resource');
      for (let i = resEntries.length - 1; i >= 0; i -= 1) {
        const name = resEntries[i].name || '';
        if (/^https?:\/\/[^/]*pinimg\.com\/videos\/.+\.mp4/i.test(name)) {
          videoUrl = name;
          break;
        }
      }
    }

    return { isGif, videoUrl };
  }

  /**
   * 从 img 或 video 元素构造并校验媒体元数据
   * @param {Element} el
   * @returns {object | null}
   */
  function extractMediaFromElement(el) {
    if (el instanceof HTMLVideoElement) {
      const videoSrc =
        el.currentSrc ||
        el.src ||
        (el.querySelector('source') && el.querySelector('source').src) ||
        '';
      const poster = el.poster || '';
      if ((!videoSrc || /^blob:/i.test(videoSrc)) && !poster) {
        return null;
      }
      const rect = el.getBoundingClientRect();
      const width = Math.max(el.videoWidth || 0, Math.round(rect.width || 0));
      const height = Math.max(el.videoHeight || 0, Math.round(rect.height || 0));
      if (width < 120 && height < 120) {
        return null;
      }
      const bestUrl = /^https?:\/\//i.test(videoSrc) ? videoSrc : poster;
      const hash = utils.extractPinHash(bestUrl);
      if (!hash) return null;

      return {
        hash,
        url: poster || bestUrl,
        videoUrl: /^https?:\/\//i.test(videoSrc) ? videoSrc : '',
        srcset: '',
        previewUrl: poster || bestUrl,
        pinId: extractPinIdFromElement(el),
        title: (el.getAttribute('aria-label') || '').trim(),
        width,
        height,
        isGif: false,
        mediaType: /^https?:\/\//i.test(videoSrc) ? 'video' : 'image',
        siteKind,
        boardName: siteKind === 'pinterest' ? getBoardOrSiteFolder() : '',
        siteFolder: siteKind !== 'pinterest' ? getBoardOrSiteFolder() : '',
        collectedAt: Date.now()
      };
    }

    if (!(el instanceof HTMLImageElement)) {
      return null;
    }

    const rawUrl = el.currentSrc || el.src || el.getAttribute('src') || el.dataset.src || '';
    const srcset = el.getAttribute('srcset') || '';

    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
      return null;
    }

    if (siteKind === 'pinterest') {
      if (!utils.isPinimgUrl(rawUrl)) {
        return null;
      }
    }

    const rect = el.getBoundingClientRect();
    const width = Math.max(el.naturalWidth || 0, Math.round(rect.width || 0));
    const height = Math.max(el.naturalHeight || 0, Math.round(rect.height || 0));

    if (utils.isAvatarOrTinyUrl(rawUrl, width, height)) {
      return null;
    }

    // 非 Pinterest 页面过滤过小图标或占位图
    if (siteKind !== 'pinterest' && width < 160 && height < 160) {
      return null;
    }

    const hash = utils.extractPinHash(rawUrl);
    if (!hash) {
      return null;
    }

    const hints = siteKind === 'pinterest' ? inspectCardMediaHints(el) : { isGif: false, videoUrl: '' };
    const isGif = hints.isGif || /\.gif(?:[?#]|$)/i.test(rawUrl);
    const mediaType = hints.videoUrl ? 'video' : isGif ? 'gif' : 'image';
    const pinId = extractPinIdFromElement(el);
    const title = (el.alt || el.getAttribute('aria-label') || '').trim();
    const previewUrl = utils.pickPreviewUrl(rawUrl, srcset);

    return {
      hash,
      url: rawUrl,
      videoUrl: hints.videoUrl,
      srcset,
      previewUrl,
      pinId,
      title,
      width,
      height,
      isGif,
      mediaType,
      siteKind,
      boardName: siteKind === 'pinterest' ? getBoardOrSiteFolder() : '',
      siteFolder: siteKind !== 'pinterest' ? getBoardOrSiteFolder() : '',
      collectedAt: Date.now()
    };
  }

  /**
   * 合并单条媒体信息进收集表
   * @param {object} pin
   */
  function upsertPin(pin) {
    if (!pin || !pin.hash) {
      return;
    }
    const existing = collectedPins.get(pin.hash);
    if (!existing) {
      collectedPins.set(pin.hash, pin);
      return;
    }
    if (!existing.pinId && pin.pinId) existing.pinId = pin.pinId;
    if (!existing.videoUrl && pin.videoUrl) {
      existing.videoUrl = pin.videoUrl;
      existing.mediaType = 'video';
    }
    if (pin.isGif && !existing.isGif) {
      existing.isGif = true;
      if (existing.mediaType === 'image') existing.mediaType = 'gif';
    }
    if ((!existing.title || existing.title.length < pin.title.length) && pin.title) {
      existing.title = pin.title;
    }
    if ((pin.srcset || '').length > (existing.srcset || '').length) {
      existing.srcset = pin.srcset;
    }
    if (pin.width > existing.width) existing.width = pin.width;
    if (pin.height > existing.height) existing.height = pin.height;
    if (/\/originals\/|\/1200x\/|\/736x\/|\/4k\//i.test(pin.url)) {
      existing.url = pin.url;
    }
  }

  /**
   * 扫描当前页面所有图片与视频并更新收集集合
   * @returns {number}
   */
  function scanPageImages() {
    const newRouteKey = getRouteKey();
    if (newRouteKey !== lastRouteKey) {
      lastRouteKey = newRouteKey;
      collectedPins.clear();
    }

    const mediaEls = document.querySelectorAll('img, video');
    for (const el of mediaEls) {
      const pin = extractMediaFromElement(el);
      if (pin) {
        upsertPin(pin);
      }
    }
    updateAutoScrollBannerText();
    return collectedPins.size;
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanPageImages();
    }, 320);
  }

  /**
   * 展示页面右上角轻量通知 Toast
   * @param {string} message
   * @param {'info'|'success'|'error'} [level='info']
   */
  function showToast(message, level = 'info') {
    if (!toastContainer) {
      toastContainer = document.createElement('div');
      toastContainer.id = 'pphd-toast-container';
      document.body.appendChild(toastContainer);
    }

    const el = document.createElement('div');
    el.className = `pphd-toast pphd-toast-${level}`;
    el.textContent = message;
    toastContainer.appendChild(el);

    requestAnimationFrame(() => {
      el.classList.add('pphd-show');
    });

    setTimeout(() => {
      el.classList.remove('pphd-show');
      setTimeout(() => el.remove(), 240);
    }, 2600);
  }

  /**
   * 确保独立悬浮操作条（下原图 + 一键以图搜图）已创建
   * @returns {HTMLDivElement}
   */
  function ensureFloatingBar() {
    if (floatingBar && document.body.contains(floatingBar)) {
      return floatingBar;
    }

    floatingBar = document.createElement('div');
    floatingBar.id = 'pphd-floating-bar';

    floatingBtn = document.createElement('button');
    floatingBtn.id = 'pphd-floating-btn';
    floatingBtn.type = 'button';
    floatingBtn.title = '自动嗅探并下载高清原图 / 动图 / 视频（按住 Alt 悬停可秒下）';

    searchBtn = document.createElement('button');
    searchBtn.id = 'pphd-search-btn';
    searchBtn.type = 'button';
    searchBtn.title = '一键以图搜图 / 找原站更高清图源';
    searchBtn.innerHTML = SEARCH_ICON_SVG;

    setFloatingBtnVisual('idle', '下原图');

    floatingBar.addEventListener('mouseenter', () => {
      isPointerOverBar = true;
    });
    floatingBar.addEventListener('mouseleave', () => {
      isPointerOverBar = false;
    });

    floatingBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      handleFloatingDownloadClick();
    });

    searchBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      handleSearchOriginalClick();
    });

    floatingBar.appendChild(floatingBtn);
    floatingBar.appendChild(searchBtn);
    document.body.appendChild(floatingBar);
    return floatingBar;
  }

  /**
   * 更新悬浮按钮视觉状态
   * @param {'idle'|'loading'|'success'|'error'} state
   * @param {string} label
   */
  function setFloatingBtnVisual(state, label) {
    if (!floatingBtn) return;
    floatingBtn.classList.remove('pphd-loading', 'pphd-success', 'pphd-error');

    let iconSvg = DOWNLOAD_ICON_SVG;
    if (state === 'loading') {
      floatingBtn.classList.add('pphd-loading');
      iconSvg = SPINNER_ICON_SVG;
    } else if (state === 'success') {
      floatingBtn.classList.add('pphd-success');
      iconSvg = CHECK_ICON_SVG;
    } else if (state === 'error') {
      floatingBtn.classList.add('pphd-error');
    }

    floatingBtn.innerHTML = `<span class="pphd-icon">${iconSvg}</span><span>${label}</span>`;
  }

  /**
   * 获取媒体类型对应的默认按钮文案
   * @param {object} pin
   * @returns {string}
   */
  function getIdleLabel(pin) {
    if (!pin) return '下原图';
    if (pin.mediaType === 'video' || pin.videoUrl) return '下视频';
    if (pin.isGif || pin.mediaType === 'gif') return '下动图';
    return '下原图';
  }

  /**
   * 将悬浮条定位到目标元素左下角
   * @param {Element} el
   */
  function positionFloatingBar(el) {
    const bar = ensureFloatingBar();
    const rect = el.getBoundingClientRect();

    if (rect.width < 110 || rect.height < 110 || rect.bottom < 0 || rect.top > window.innerHeight) {
      hideFloatingBar();
      return;
    }

    const left = Math.max(8, Math.min(rect.left + 10, window.innerWidth - 165));
    const top = Math.max(8, Math.min(rect.bottom - 42, window.innerHeight - 44));

    bar.style.left = `${Math.round(left)}px`;
    bar.style.top = `${Math.round(top)}px`;
    bar.classList.add('pphd-visible');
  }

  function hideFloatingBar() {
    if (floatingBar && !isDownloadingHover) {
      floatingBar.classList.remove('pphd-visible');
    }
    if (!isDownloadingHover) {
      currentHoverEl = null;
      currentHoverPin = null;
    }
  }

  /**
   * 查找指针下方有效图片/视频元素
   * @param {MouseEvent} event
   * @returns {Element | null}
   */
  function findMediaUnderPointer(event) {
    const target = event.target;
    if (!(target instanceof Element)) {
      return null;
    }

    if (target instanceof HTMLImageElement || target instanceof HTMLVideoElement) {
      return extractMediaFromElement(target) ? target : null;
    }

    const container = target.closest(
      '[data-test-id="pin"], [data-test-id="pinWrapper"], [data-test-id="closeup-image"], [data-test-id="visual-content-container"], a[href*="/pin/"]'
    );
    if (container) {
      const candidates = container.querySelectorAll('video, img');
      for (const node of candidates) {
        const rect = node.getBoundingClientRect();
        if (
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom
        ) {
          if (extractMediaFromElement(node)) {
            return node;
          }
        }
      }
    }

    const stack = document.elementsFromPoint(event.clientX, event.clientY);
    for (const el of stack) {
      if (
        (el instanceof HTMLImageElement || el instanceof HTMLVideoElement) &&
        extractMediaFromElement(el)
      ) {
        return el;
      }
    }

    return null;
  }

  /**
   * 触发单张下载
   */
  async function handleFloatingDownloadClick() {
    if (isDownloadingHover || !currentHoverPin) {
      return;
    }
    const targetPin = { ...currentHoverPin };
    isDownloadingHover = true;
    clearTimeout(hoverResetTimer);
    setFloatingBtnVisual('loading', '探测原档...');

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'DOWNLOAD_SINGLE_PIN',
        pin: targetPin
      });

      if (response && response.ok) {
        const tag =
          response.mediaType === 'video'
            ? '原画视频'
            : response.mediaType === 'gif'
              ? 'GIF 动图'
              : response.isOriginal
                ? '高清原图'
                : '最高清版本';
        const label = response.sizeText ? `已存 ${response.sizeText}` : '已存原档';
        setFloatingBtnVisual('success', label);
        showToast(
          `已开始下载${tag}${response.sizeText ? `（${response.sizeText}）` : ''}`,
          'success'
        );
      } else {
        setFloatingBtnVisual('error', '下载失败');
        showToast(`下载失败：${(response && response.error) || '未知错误'}`, 'error');
      }
    } catch (err) {
      setFloatingBtnVisual('error', '通信失败');
      showToast(`插件通信异常：${err.message || '请刷新页面后重试'}`, 'error');
    } finally {
      hoverResetTimer = setTimeout(() => {
        isDownloadingHover = false;
        setFloatingBtnVisual('idle', getIdleLabel(currentHoverPin));
        if (!isPointerOverBar && !currentHoverEl) {
          hideFloatingBar();
        }
      }, 1600);
    }
  }

  /**
   * 触发一键以图搜图 / 找原站出处
   */
  function handleSearchOriginalClick() {
    if (!currentHoverPin) return;
    const candidates = utils.buildOriginalCandidates(
      currentHoverPin.url,
      currentHoverPin.srcset || ''
    );
    const targetImageUrl = candidates[0] || currentHoverPin.previewUrl || currentHoverPin.url;
    if (!targetImageUrl) return;
    const searchUrl = utils.buildSearchByImageUrl(
      targetImageUrl,
      settings.searchEngine || 'lens'
    );
    window.open(searchUrl, '_blank', 'noopener,noreferrer');
  }

  /**
   * 处理鼠标移动：定位悬浮条，并在按住 Alt 键时触发悬停秒下
   */
  function processMouseMove() {
    rafScheduled = false;
    if (!lastMouseEvent || isPointerOverBar || isDownloadingHover) {
      return;
    }
    if (!isHoverAllowedOnCurrentSite()) {
      hideFloatingBar();
      return;
    }

    const el = findMediaUnderPointer(lastMouseEvent);
    if (!el) {
      hideFloatingBar();
      return;
    }

    const pin = extractMediaFromElement(el);
    if (!pin) {
      hideFloatingBar();
      return;
    }

    upsertPin(pin);
    currentHoverEl = el;
    currentHoverPin = pin;
    setFloatingBtnVisual('idle', getIdleLabel(pin));
    positionFloatingBar(el);

    if (settings.altHoverDownload && lastMouseEvent.altKey) {
      const now = Date.now();
      const lastTrigger = altCooldownMap.get(pin.hash) || 0;
      if (now - lastTrigger > 2600) {
        altCooldownMap.set(pin.hash, now);
        handleFloatingDownloadClick();
      }
    }
  }

  document.addEventListener(
    'mousemove',
    (event) => {
      lastMouseEvent = event;
      if (!rafScheduled) {
        rafScheduled = true;
        requestAnimationFrame(processMouseMove);
      }
    },
    { passive: true }
  );

  // 支持悬停时按下 Alt+D 快捷下载当前图片
  document.addEventListener('keydown', (event) => {
    if (
      settings.altHoverDownload &&
      event.altKey &&
      (event.key === 'd' || event.key === 'D') &&
      currentHoverPin
    ) {
      event.preventDefault();
      handleFloatingDownloadClick();
    }
  });

  window.addEventListener(
    'scroll',
    () => {
      if (currentHoverEl && !isDownloadingHover) {
        positionFloatingBar(currentHoverEl);
      }
      scheduleScan();
    },
    { passive: true }
  );

  /**
   * 自动滚动采集提示条
   */
  function ensureAutoScrollBanner() {
    if (autoScrollBanner && document.body.contains(autoScrollBanner)) {
      return autoScrollBanner;
    }
    autoScrollBanner = document.createElement('div');
    autoScrollBanner.id = 'pphd-autoscroll-banner';
    autoScrollBanner.innerHTML =
      '<span class="pphd-dot"></span><span id="pphd-autoscroll-text">正在自动下滑攒图...</span><button type="button" id="pphd-autoscroll-stop">停止</button>';

    autoScrollBanner.querySelector('#pphd-autoscroll-stop').addEventListener('click', () => {
      stopAutoScroll('已手动停止自动攒图');
    });

    document.body.appendChild(autoScrollBanner);
    return autoScrollBanner;
  }

  function updateAutoScrollBannerText() {
    if (!autoScrollBanner || !autoScrollRunning) {
      return;
    }
    const textEl = autoScrollBanner.querySelector('#pphd-autoscroll-text');
    if (textEl) {
      textEl.textContent = `自动下滑攒图中 · 已收集 ${collectedPins.size} 个媒体`;
    }
  }

  function startAutoScroll() {
    if (autoScrollRunning) return;
    autoScrollRunning = true;
    stagnantRounds = 0;
    lastScrollHeight = document.documentElement.scrollHeight;

    const banner = ensureAutoScrollBanner();
    banner.classList.add('pphd-visible');
    updateAutoScrollBannerText();

    autoScrollTimer = setInterval(() => {
      const step = Math.max(480, Math.round(window.innerHeight * 0.78));
      window.scrollBy({ top: step, behavior: 'smooth' });
      scanPageImages();

      const currentHeight = document.documentElement.scrollHeight;
      const atBottom = window.scrollY + window.innerHeight >= currentHeight - 40;
      if (atBottom && currentHeight === lastScrollHeight) {
        stagnantRounds += 1;
      } else {
        stagnantRounds = 0;
        lastScrollHeight = currentHeight;
      }

      if (stagnantRounds >= 6) {
        stopAutoScroll(`已滚到页面底部，共收集 ${collectedPins.size} 个媒体`);
      }
    }, 750);
  }

  function stopAutoScroll(toastMessage) {
    if (!autoScrollRunning) return;
    autoScrollRunning = false;
    if (autoScrollTimer) {
      clearInterval(autoScrollTimer);
      autoScrollTimer = null;
    }
    if (autoScrollBanner) {
      autoScrollBanner.classList.remove('pphd-visible');
    }
    if (toastMessage) {
      showToast(toastMessage, 'success');
    }
  }

  const observer = new MutationObserver(() => {
    scheduleScan();
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true
  });

  scanPageImages();

  /**
   * 响应 Background 与 Popup 消息
   */
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') {
      return false;
    }

    if (message.type === 'GET_COLLECTED_PINS') {
      scanPageImages();
      const items = Array.from(collectedPins.values()).sort((a, b) => b.collectedAt - a.collectedAt);
      sendResponse({
        ok: true,
        items,
        autoScrolling: autoScrollRunning,
        pageTitle: document.title || '',
        boardOrSiteFolder: getBoardOrSiteFolder(),
        siteKind
      });
      return false;
    }

    if (message.type === 'CLEAR_COLLECTED_PINS') {
      collectedPins.clear();
      scanPageImages();
      const items = Array.from(collectedPins.values()).sort((a, b) => b.collectedAt - a.collectedAt);
      sendResponse({ ok: true, items });
      return false;
    }

    if (message.type === 'START_AUTO_SCROLL') {
      startAutoScroll();
      sendResponse({ ok: true, autoScrolling: true });
      return false;
    }

    if (message.type === 'STOP_AUTO_SCROLL') {
      stopAutoScroll('已停止自动下滑攒图');
      sendResponse({ ok: true, autoScrolling: false });
      return false;
    }

    if (message.type === 'LOOKUP_PIN_BY_URL') {
      const hash = utils.extractPinHash(message.url || '');
      let pin = hash ? collectedPins.get(hash) : null;
      if (!pin) {
        scanPageImages();
        pin = hash ? collectedPins.get(hash) : null;
      }
      sendResponse({ ok: true, pin: pin || null });
      return false;
    }

    if (message.type === 'SHOW_TOAST') {
      showToast(message.message || '', message.level || 'info');
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });
})();
