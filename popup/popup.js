/**
 * Pinterest 高清原图抓取助手 v2.0 - 弹窗交互逻辑
 */
(function initPopup() {
  'use strict';

  const utils = window.PinImgUtils;

  const statusSubEl = document.getElementById('statusSub');
  const totalBadgeEl = document.getElementById('totalBadge');
  const rescanBtn = document.getElementById('rescanBtn');

  // Tabs
  const tabBtns = Array.from(document.querySelectorAll('.nav-tab'));
  const panelCollect = document.getElementById('panelCollect');
  const panelHistory = document.getElementById('panelHistory');
  const panelSettings = document.getElementById('panelSettings');
  const historyBadgeEl = document.getElementById('historyBadge');

  // Collect elements
  const toolbarEl = document.getElementById('toolbar');
  const orientationFilter = document.getElementById('orientationFilter');
  const minWidthFilter = document.getElementById('minWidthFilter');
  const skipDupCheckbox = document.getElementById('skipDupCheckbox');
  const selectAllBtn = document.getElementById('selectAllBtn');
  const invertSelectBtn = document.getElementById('invertSelectBtn');
  const clearBtn = document.getElementById('clearBtn');
  const autoScrollBtn = document.getElementById('autoScrollBtn');
  const emptyStateEl = document.getElementById('emptyState');
  const emptyTitleEl = document.getElementById('emptyTitle');
  const emptyDescEl = document.getElementById('emptyDesc');
  const scanGenericBtn = document.getElementById('scanGenericBtn');
  const openPinterestBtn = document.getElementById('openPinterestBtn');
  const pinGridEl = document.getElementById('pinGrid');
  const progressWrapEl = document.getElementById('progressWrap');
  const progressTextEl = document.getElementById('progressText');
  const progressFillEl = document.getElementById('progressFill');
  const cancelBatchBtn = document.getElementById('cancelBatchBtn');
  const downloadSelectedBtn = document.getElementById('downloadSelectedBtn');
  const downloadZipBtn = document.getElementById('downloadZipBtn');

  // History elements
  const historySummaryEl = document.getElementById('historySummary');
  const clearHistoryBtn = document.getElementById('clearHistoryBtn');
  const historyEmptyEl = document.getElementById('historyEmpty');
  const historyListEl = document.getElementById('historyList');

  // Settings elements
  const folderInput = document.getElementById('folderInput');
  const autoBoardToggle = document.getElementById('autoBoardToggle');
  const preferGifToggle = document.getElementById('preferGifToggle');
  const altHoverToggle = document.getElementById('altHoverToggle');
  const genericHoverToggle = document.getElementById('genericHoverToggle');
  const convertWebpSelect = document.getElementById('convertWebpSelect');
  const minSizeSelect = document.getElementById('minSizeSelect');
  const searchEngineSelect = document.getElementById('searchEngineSelect');

  let activeTabId = null;
  let activeTabUrl = '';
  let isWebPage = false;
  let autoScrolling = false;
  let pins = [];
  let downloadedHashes = {};
  let historyItems = [];
  let currentSettings = {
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
  const selectedHashes = new Set();

  /**
   * 切换顶部标签页
   * @param {'collect'|'history'|'settings'} target
   */
  function switchTab(target) {
    for (const btn of tabBtns) {
      btn.classList.toggle('active', btn.dataset.tab === target);
    }
    panelCollect.classList.toggle('hidden', target !== 'collect');
    panelHistory.classList.toggle('hidden', target !== 'history');
    panelSettings.classList.toggle('hidden', target !== 'settings');

    if (target === 'history') {
      loadHistory();
    }
  }

  /**
   * 保存局部设置到后台
   * @param {object} patch
   */
  async function updateSetting(patch) {
    currentSettings = { ...currentSettings, ...patch };
    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'SAVE_SETTINGS',
        patch
      });
      if (resp && resp.settings) {
        currentSettings = resp.settings;
      }
    } catch {
      // 忽略通信失败
    }
  }

  /**
   * 计算过滤后的媒体列表
   * @returns {Array<object>}
   */
  function getFilteredPins() {
    const orient = currentSettings.orientation || 'all';
    const minW = Number(currentSettings.minWidth) || 0;
    const skipDup = Boolean(currentSettings.skipDuplicates);

    return pins.filter((pin) => {
      if (minW > 0 && pin.width > 0 && pin.width < minW) {
        return false;
      }
      if (orient === 'portrait' && pin.width > 0 && pin.height > 0 && pin.height < pin.width) {
        return false;
      }
      if (orient === 'landscape' && pin.width > 0 && pin.height > 0 && pin.width <= pin.height) {
        return false;
      }
      if (orient === 'animated' && !pin.isGif && pin.mediaType !== 'video' && pin.mediaType !== 'gif') {
        return false;
      }
      if (skipDup && downloadedHashes[pin.hash]) {
        return false;
      }
      return true;
    });
  }

  /**
   * 更新选中数量与下载按钮状态
   */
  function updateSelectionUi() {
    const visiblePins = getFilteredPins();
    const visibleSet = new Set(visiblePins.map((p) => p.hash));
    const selectedVisibleCount = Array.from(selectedHashes).filter((h) => visibleSet.has(h)).length;

    totalBadgeEl.textContent = `${visiblePins.length} / ${pins.length}`;
    downloadSelectedBtn.textContent = `下载选中（${selectedVisibleCount}）`;
    downloadSelectedBtn.disabled = selectedVisibleCount === 0;
    downloadZipBtn.disabled = selectedVisibleCount === 0;

    const cards = pinGridEl.querySelectorAll('.pin-card');
    for (const card of cards) {
      const hash = card.dataset.hash;
      const isSelected = selectedHashes.has(hash);
      card.classList.toggle('selected', isSelected);
      const checkEl = card.querySelector('.pin-check');
      if (checkEl) {
        checkEl.textContent = isSelected ? '✓' : '';
      }
    }
  }

  /**
   * 渲染采集网格
   */
  function renderPins() {
    if (!isWebPage) {
      toolbarEl.classList.add('hidden');
      pinGridEl.classList.add('hidden');
      emptyStateEl.classList.remove('hidden');
      emptyTitleEl.textContent = '当前页面不支持扫描';
      emptyDescEl.textContent = '请在普通网页、Pinterest、花瓣或 ArtStation 页面打开插件。';
      scanGenericBtn.classList.add('hidden');
      openPinterestBtn.classList.remove('hidden');
      downloadSelectedBtn.disabled = true;
      downloadZipBtn.disabled = true;
      return;
    }

    toolbarEl.classList.remove('hidden');
    openPinterestBtn.classList.add('hidden');

    const visiblePins = getFilteredPins();

    if (pins.length === 0) {
      pinGridEl.classList.add('hidden');
      emptyStateEl.classList.remove('hidden');
      emptyTitleEl.textContent = '暂未检测到高清图片';
      emptyDescEl.textContent = '如果页面图片还在加载，可以稍微下滑页面，或点击下方「扫描当前网页大图」。';
      scanGenericBtn.classList.remove('hidden');
      updateSelectionUi();
      return;
    }

    if (visiblePins.length === 0) {
      pinGridEl.classList.add('hidden');
      emptyStateEl.classList.remove('hidden');
      emptyTitleEl.textContent = '当前筛选条件下没有匹配图片';
      emptyDescEl.textContent = `共采集到 ${pins.length} 个媒体，可放宽宽度/类型筛选或取消「跳过已存」查看。`;
      scanGenericBtn.classList.add('hidden');
      updateSelectionUi();
      return;
    }

    scanGenericBtn.classList.add('hidden');
    emptyStateEl.classList.add('hidden');
    pinGridEl.classList.remove('hidden');
    pinGridEl.innerHTML = '';

    const fragment = document.createDocumentFragment();
    for (const pin of visiblePins) {
      const card = document.createElement('div');
      card.className = 'pin-card';
      card.dataset.hash = pin.hash;
      card.title = pin.title || `媒体 ${pin.pinId || pin.hash.slice(0, 8)}`;

      const img = document.createElement('img');
      img.src = pin.previewUrl || pin.url;
      img.loading = 'lazy';
      img.alt = pin.title || '媒体预览';

      const check = document.createElement('span');
      check.className = 'pin-check';

      if (downloadedHashes[pin.hash]) {
        const doneTag = document.createElement('span');
        doneTag.className = 'pin-done-tag';
        doneTag.textContent = '已存';
        card.appendChild(doneTag);
      }

      if (pin.mediaType === 'video' || pin.videoUrl) {
        const mediaTag = document.createElement('span');
        mediaTag.className = 'pin-media-tag';
        mediaTag.textContent = 'MP4';
        card.appendChild(mediaTag);
      } else if (pin.isGif || pin.mediaType === 'gif') {
        const mediaTag = document.createElement('span');
        mediaTag.className = 'pin-media-tag';
        mediaTag.textContent = 'GIF';
        card.appendChild(mediaTag);
      }

      const actionsWrap = document.createElement('div');
      actionsWrap.className = 'pin-card-actions';

      const searchBtn = document.createElement('button');
      searchBtn.type = 'button';
      searchBtn.className = 'pin-search-btn';
      searchBtn.title = '以图搜图找原图出处';
      searchBtn.textContent = '搜图';
      searchBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        const candidates = utils.buildOriginalCandidates(pin.url, pin.srcset || '');
        const searchUrl = utils.buildSearchByImageUrl(
          candidates[0] || pin.previewUrl || pin.url,
          currentSettings.searchEngine || 'lens'
        );
        chrome.tabs.create({ url: searchUrl });
      });

      const singleBtn = document.createElement('button');
      singleBtn.type = 'button';
      singleBtn.className = 'pin-single-btn';
      singleBtn.textContent = pin.mediaType === 'video' ? '下视频' : pin.isGif ? '下动图' : '下原图';
      singleBtn.addEventListener('click', async (event) => {
        event.stopPropagation();
        actionsWrap.classList.add('busy');
        singleBtn.textContent = '嗅探中...';
        const resp = await chrome.runtime.sendMessage({
          type: 'DOWNLOAD_SINGLE_PIN',
          pin: { ...pin, folderName: currentSettings.downloadFolder }
        });
        if (resp && resp.ok) {
          singleBtn.textContent = '已下载';
          downloadedHashes[pin.hash] = Date.now();
          loadHistory();
        } else {
          singleBtn.textContent = '失败';
        }
        setTimeout(() => {
          actionsWrap.classList.remove('busy');
          renderPins();
        }, 1200);
      });

      actionsWrap.appendChild(searchBtn);
      actionsWrap.appendChild(singleBtn);

      card.addEventListener('click', () => {
        if (selectedHashes.has(pin.hash)) {
          selectedHashes.delete(pin.hash);
        } else {
          selectedHashes.add(pin.hash);
        }
        updateSelectionUi();
      });

      card.appendChild(img);
      card.appendChild(check);
      card.appendChild(actionsWrap);
      fragment.appendChild(card);
    }

    pinGridEl.appendChild(fragment);
    updateSelectionUi();
  }

  /**
   * 渲染历史记录列表
   */
  function renderHistory() {
    historyBadgeEl.textContent = String(historyItems.length);
    historySummaryEl.textContent = `最近 ${historyItems.length} 条记录（已索引 ${Object.keys(downloadedHashes).length} 张防重复）`;

    if (historyItems.length === 0) {
      historyEmptyEl.classList.remove('hidden');
      historyListEl.classList.add('hidden');
      return;
    }

    historyEmptyEl.classList.add('hidden');
    historyListEl.classList.remove('hidden');
    historyListEl.innerHTML = '';

    const fragment = document.createDocumentFragment();
    for (const item of historyItems.slice(0, 120)) {
      const row = document.createElement('div');
      row.className = 'history-item';

      const thumb = document.createElement('img');
      thumb.className = 'history-thumb';
      thumb.src = item.previewUrl || item.resolvedUrl;
      thumb.loading = 'lazy';
      thumb.alt = '历史缩略图';

      const meta = document.createElement('div');
      meta.className = 'history-meta';

      const name = document.createElement('div');
      name.className = 'history-name';
      name.title = item.filename || item.resolvedUrl;
      name.textContent = (item.filename || '').split('/').pop() || item.title || '未命名原图';

      const timeStr = item.downloadedAt
        ? new Date(item.downloadedAt).toLocaleString('zh-CN', {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
          })
        : '';
      const sub = document.createElement('div');
      sub.className = 'history-sub';
      sub.textContent = [item.mediaType.toUpperCase(), item.sizeText, item.sourceSite, timeStr]
        .filter(Boolean)
        .join(' · ');

      meta.appendChild(name);
      meta.appendChild(sub);

      const actions = document.createElement('div');
      actions.className = 'history-actions';

      if (item.downloadId) {
        const showBtn = document.createElement('button');
        showBtn.type = 'button';
        showBtn.className = 'mini-btn';
        showBtn.textContent = '定位';
        showBtn.addEventListener('click', () => {
          chrome.runtime.sendMessage({ type: 'SHOW_DOWNLOAD_FILE', downloadId: item.downloadId });
        });
        actions.appendChild(showBtn);
      }

      const redownloadBtn = document.createElement('button');
      redownloadBtn.type = 'button';
      redownloadBtn.className = 'mini-btn';
      redownloadBtn.textContent = '重下';
      redownloadBtn.addEventListener('click', async () => {
        redownloadBtn.textContent = '下载中';
        await chrome.runtime.sendMessage({
          type: 'DOWNLOAD_SINGLE_PIN',
          pin: {
            url: item.resolvedUrl,
            hash: item.hash,
            pinId: item.pinId,
            title: item.title,
            mediaType: item.mediaType,
            folderName: currentSettings.downloadFolder
          }
        });
        redownloadBtn.textContent = '已下';
      });
      actions.appendChild(redownloadBtn);

      row.appendChild(thumb);
      row.appendChild(meta);
      row.appendChild(actions);
      fragment.appendChild(row);
    }

    historyListEl.appendChild(fragment);
  }

  async function loadHistory() {
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'GET_HISTORY' });
      if (resp && resp.ok) {
        historyItems = resp.history || [];
        downloadedHashes = resp.hashes || {};
        renderHistory();
      }
    } catch {
      // 忽略
    }
  }

  function updateAutoScrollUi() {
    autoScrollBtn.classList.toggle('active', autoScrolling);
    autoScrollBtn.textContent = autoScrolling ? '停止下滑攒图' : '自动下滑攒图';
  }

  /**
   * 按需向普通网站注入内容脚本
   */
  async function ensureContentScriptInjected() {
    if (!activeTabId || !isWebPage) return false;
    try {
      await chrome.scripting.insertCSS({
        target: { tabId: activeTabId },
        files: ['src/content.css']
      });
      await chrome.scripting.executeScript({
        target: { tabId: activeTabId },
        files: ['src/utils/pinimg.js', 'src/content.js']
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 从当前标签页获取已收集媒体列表
   * @param {boolean} [selectAllByDefault=false]
   */
  async function loadPinsFromActiveTab(selectAllByDefault = false) {
    if (!activeTabId || !isWebPage) {
      renderPins();
      return;
    }
    try {
      let response = await chrome.tabs
        .sendMessage(activeTabId, { type: 'GET_COLLECTED_PINS' })
        .catch(() => null);

      if (!response) {
        const injected = await ensureContentScriptInjected();
        if (injected) {
          response = await chrome.tabs
            .sendMessage(activeTabId, { type: 'GET_COLLECTED_PINS' })
            .catch(() => null);
        }
      }

      if (response && response.ok) {
        const prevHashes = new Set(pins.map((p) => p.hash));
        pins = response.items || [];
        autoScrolling = Boolean(response.autoScrolling);

        const siteLabelMap = {
          pinterest: 'Pinterest（悬浮 / 动图 / 批量）',
          huaban: '花瓣网（原图嗅探已就绪）',
          artstation: 'ArtStation（4K 原图模式）',
          behance: 'Behance（原图嗅探已就绪）',
          pixiv: 'Pixiv（页面扫描模式）',
          generic: '通用网页（已扫描当前页大图）'
        };
        statusSubEl.textContent = siteLabelMap[response.siteKind] || '全站大图嗅探';

        if (selectAllByDefault) {
          selectedHashes.clear();
          for (const pin of getFilteredPins()) {
            selectedHashes.add(pin.hash);
          }
        } else {
          const validHashes = new Set(pins.map((p) => p.hash));
          for (const h of Array.from(selectedHashes)) {
            if (!validHashes.has(h)) selectedHashes.delete(h);
          }
          for (const pin of pins) {
            if (!prevHashes.has(pin.hash)) {
              selectedHashes.add(pin.hash);
            }
          }
        }

        updateAutoScrollUi();
        renderPins();
        return;
      }
    } catch {
      // 忽略异常，展示刷新提示
    }

    emptyTitleEl.textContent = '请先刷新一次当前网页';
    emptyDescEl.textContent = '若刚刚更新了插件，旧标签页刷新（F5）后即可立即扫描。';
    emptyStateEl.classList.remove('hidden');
    scanGenericBtn.classList.remove('hidden');
    pinGridEl.classList.add('hidden');
  }

  /**
   * 刷新批量下载进度条
   * @param {object} state
   */
  function renderBatchState(state) {
    if (!state || (!state.running && state.total === 0)) {
      progressWrapEl.classList.add('hidden');
      return;
    }

    progressWrapEl.classList.remove('hidden');
    const percent = state.total > 0 ? Math.round((state.completed / state.total) * 100) : 0;
    progressFillEl.style.width = `${percent}%`;

    const modeLabel = state.zipMode ? '打包 ZIP' : '下载原图';
    if (state.running) {
      cancelBatchBtn.classList.remove('hidden');
      downloadSelectedBtn.disabled = true;
      downloadZipBtn.disabled = true;
      progressTextEl.textContent = `正在${modeLabel}：${state.completed} / ${state.total}（成功 ${state.succeeded}，跳过 ${state.skipped || 0}）`;
    } else {
      cancelBatchBtn.classList.add('hidden');
      updateSelectionUi();
      const cancelNote = state.cancelled ? '已停止 · ' : '已完成 · ';
      const skipNote = state.skipped > 0 ? `，跳过 ${state.skipped} 张` : '';
      const failNote = state.failed > 0 ? `，失败 ${state.failed} 张` : '';
      progressTextEl.textContent = `${cancelNote}成功 ${state.succeeded} / ${state.total}${skipNote}${failNote}`;
      loadHistory().then(() => renderPins());
    }
  }

  /**
   * 将当前设置同步回 UI 控件
   */
  function syncSettingsUi() {
    folderInput.value = currentSettings.downloadFolder || 'Pinterest';
    autoBoardToggle.checked = Boolean(currentSettings.autoBoardFolder);
    preferGifToggle.checked = Boolean(currentSettings.preferGif);
    altHoverToggle.checked = Boolean(currentSettings.altHoverDownload);
    genericHoverToggle.checked = Boolean(currentSettings.enableHoverOnGeneric);
    convertWebpSelect.value = currentSettings.convertWebpTo || 'keep';
    minSizeSelect.value = String(currentSettings.minSizeKB || 0);
    searchEngineSelect.value = currentSettings.searchEngine || 'lens';
    orientationFilter.value = currentSettings.orientation || 'all';
    minWidthFilter.value = String(currentSettings.minWidth || 0);
    skipDupCheckbox.checked = Boolean(currentSettings.skipDuplicates);
  }

  function bindEvents() {
    for (const btn of tabBtns) {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    }

    rescanBtn.addEventListener('click', () => loadPinsFromActiveTab(false));
    scanGenericBtn.addEventListener('click', () => loadPinsFromActiveTab(true));

    orientationFilter.addEventListener('change', async () => {
      await updateSetting({ orientation: orientationFilter.value });
      renderPins();
    });

    minWidthFilter.addEventListener('change', async () => {
      await updateSetting({ minWidth: Number(minWidthFilter.value) || 0 });
      renderPins();
    });

    skipDupCheckbox.addEventListener('change', async () => {
      await updateSetting({ skipDuplicates: skipDupCheckbox.checked });
      renderPins();
    });

    selectAllBtn.addEventListener('click', () => {
      for (const pin of getFilteredPins()) {
        selectedHashes.add(pin.hash);
      }
      updateSelectionUi();
    });

    invertSelectBtn.addEventListener('click', () => {
      for (const pin of getFilteredPins()) {
        if (selectedHashes.has(pin.hash)) {
          selectedHashes.delete(pin.hash);
        } else {
          selectedHashes.add(pin.hash);
        }
      }
      updateSelectionUi();
    });

    clearBtn.addEventListener('click', async () => {
      if (!activeTabId) return;
      try {
        const resp = await chrome.tabs.sendMessage(activeTabId, { type: 'CLEAR_COLLECTED_PINS' });
        if (resp && resp.ok) {
          pins = resp.items || [];
          selectedHashes.clear();
          for (const pin of getFilteredPins()) {
            selectedHashes.add(pin.hash);
          }
          renderPins();
        }
      } catch {
        // 忽略
      }
    });

    autoScrollBtn.addEventListener('click', async () => {
      if (!activeTabId) return;
      const type = autoScrolling ? 'STOP_AUTO_SCROLL' : 'START_AUTO_SCROLL';
      try {
        const resp = await chrome.tabs.sendMessage(activeTabId, { type });
        if (resp && resp.ok) {
          autoScrolling = Boolean(resp.autoScrolling);
          updateAutoScrollUi();
          if (!autoScrolling) {
            loadPinsFromActiveTab(false);
          }
        }
      } catch {
        // 忽略
      }
    });

    openPinterestBtn.addEventListener('click', () => {
      chrome.tabs.create({ url: 'https://www.pinterest.com/' });
    });

    const triggerBatch = async (zipMode) => {
      const visibleSet = new Set(getFilteredPins().map((p) => p.hash));
      const targetItems = pins.filter((pin) => visibleSet.has(pin.hash) && selectedHashes.has(pin.hash));
      if (targetItems.length === 0) return;

      const resp = await chrome.runtime.sendMessage({
        type: 'DOWNLOAD_BATCH_PINS',
        items: targetItems,
        folderName: currentSettings.downloadFolder,
        zipMode
      });
      if (resp && resp.state) {
        renderBatchState(resp.state);
      }
    };

    downloadSelectedBtn.addEventListener('click', () => triggerBatch(false));
    downloadZipBtn.addEventListener('click', () => triggerBatch(true));

    cancelBatchBtn.addEventListener('click', async () => {
      const resp = await chrome.runtime.sendMessage({ type: 'CANCEL_BATCH_DOWNLOAD' });
      if (resp && resp.state) {
        renderBatchState(resp.state);
      }
    });

    clearHistoryBtn.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'CLEAR_HISTORY' });
      historyItems = [];
      downloadedHashes = {};
      renderHistory();
      renderPins();
    });

    // 设置项绑定
    folderInput.addEventListener('change', async () => {
      const cleaned = utils.sanitizeFolderName(folderInput.value);
      folderInput.value = cleaned;
      await updateSetting({ downloadFolder: cleaned });
    });

    autoBoardToggle.addEventListener('change', () =>
      updateSetting({ autoBoardFolder: autoBoardToggle.checked })
    );
    preferGifToggle.addEventListener('change', () =>
      updateSetting({ preferGif: preferGifToggle.checked })
    );
    altHoverToggle.addEventListener('change', () =>
      updateSetting({ altHoverDownload: altHoverToggle.checked })
    );
    genericHoverToggle.addEventListener('change', () =>
      updateSetting({ enableHoverOnGeneric: genericHoverToggle.checked })
    );
    convertWebpSelect.addEventListener('change', () =>
      updateSetting({ convertWebpTo: convertWebpSelect.value })
    );
    minSizeSelect.addEventListener('change', () =>
      updateSetting({ minSizeKB: Number(minSizeSelect.value) || 0 })
    );
    searchEngineSelect.addEventListener('change', () =>
      updateSetting({ searchEngine: searchEngineSelect.value })
    );

    chrome.runtime.onMessage.addListener((message) => {
      if (message && message.type === 'BATCH_PROGRESS' && message.state) {
        renderBatchState(message.state);
      }
    });
  }

  async function bootstrap() {
    bindEvents();

    try {
      const settingResp = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
      if (settingResp && settingResp.settings) {
        currentSettings = settingResp.settings;
      }
    } catch {
      // 忽略
    }
    syncSettingsUi();

    await loadHistory();

    try {
      const batchResp = await chrome.runtime.sendMessage({ type: 'GET_BATCH_STATE' });
      if (batchResp && batchResp.state) {
        renderBatchState(batchResp.state);
      }
    } catch {
      // 忽略
    }

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id) {
      activeTabId = tab.id;
      activeTabUrl = tab.url || '';
      isWebPage = /^https?:\/\//i.test(activeTabUrl);
    }

    await loadPinsFromActiveTab(true);
  }

  bootstrap();
})();
