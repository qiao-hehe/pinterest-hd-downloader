# Pinterest 高清原图抓取助手 / Pinterest HD Media Downloader (v2.0)

> **声明 / Notice**：本项目代码、图标与文档均由 **AI 辅助生成**，仅用于学习、个人灵感收藏与技术交流。  
> This project (code, icons, tests, and documentation) was **generated with AI** for personal inspiration collection, learning, and technical demonstration.

---

## 中文简介

一个基于 **Chrome Manifest V3** 的轻量级浏览器扩展（零第三方运行时依赖），解决 Pinterest 列表页默认展示低清缩略图（`/236x/`、`/474x/`、`/564x/`、`/736x/`）导致右键保存模糊的问题。插件会自动将其解析为服务器原始大图（`/originals/`）并探测真实文件后缀，同时支持动图、短视频、本地下载记录去重、ZIP 打包以及常见灵感站通用抓图。

### 核心功能
- **原图 / 动图 / 视频自动嗅探**：自动探测 `.jpg` / `.png` / `.webp` / `.gif` 真实原档，识别 `GIF` 角标优先抓取动图，支持抓取出现在卡片或详情页中的 `.mp4` 视频直链。
- **悬浮操作条 & Alt 悬停秒下**：鼠标悬停图片左下角显示「下原图 / 下动图 / 下视频」与「搜图」按钮；按住 `Alt` 划过图片（或悬停时按 `Alt + D`）可直接秒下。
- **一键以图搜图**：支持通过 Google Lens、Yandex 或 SauceNAO 查找原站更高清图源。
- **下载历史记录 & 自动去重**：在弹窗「下载记录」页查看历史并定位本地文件，抓取列表自动标记「已存」，批量时可一键跳过已下载媒体。
- **智能归档 & 过滤筛选**：支持按当前画板名 / 网站名自动创建子文件夹；支持按竖图、横图、动图视频、最小像素宽度及最小文件体积（KB）过滤低清图。
- **WebP 自动转存 & 打包 ZIP**：支持将静态 `.webp` 在浏览器本地转为 `.png` 或 `.jpg`；支持将选中媒体直接打包为 `.zip`（超 ~35 MB 自动分卷）。
- **跨站适配**：除 Pinterest 外，自动支持花瓣网、ArtStation（尝试升级 `4k` / `large`）、Behance、Pixiv，并可在任意普通网页点击插件图标扫描当前页大图。

### 安装与更新（Chrome / Edge）
1. 从本仓库的 [Releases](https://github.com/qiao-hehe/pinterest-hd-downloader/releases) 下载最新压缩包并解压（或直接克隆本仓库）。
2. 在地址栏输入 `chrome://extensions/` 并打开右上角 **开发者模式（Developer mode）**。
3. 点击 **加载已解压的扩展程序（Load unpacked）**，选择解压后的扩展根目录（或 `pinterest-hd-downloader`）。
4. 后续更新代码后，只需在 `chrome://extensions/` 点击卡片右下角 **刷新（↻）**，并按 `F5` 刷新目标网页即可。

### 运行单元测试
```bash
npm test
```

---

## English Introduction

A lightweight, zero-dependency **Chrome Manifest V3** extension that resolves Pinterest's low-resolution thumbnail issue (`/236x/`, `/474x/`, `/564x/`, `/736x/`) by automatically resolving `/originals/` URLs and probing real file extensions (`jpg`, `png`, `webp`, `gif`), while also supporting animated GIFs, direct MP4 videos, deduplicated download history, ZIP bundling, and multi-site high-res image sniffing.

### Features
- **Original Image / GIF / Video Sniffing**: Automatically probes true original files under `/originals/`, prioritizes `.gif` when a GIF badge is detected, and captures direct `.mp4` video streams.
- **Floating Action Bar & Instant Alt-Hover Download**: Hover over any supported media to access one-click download and reverse image search; hold `Alt` while hovering (or press `Alt + D`) for instant download.
- **Reverse Image Search**: One-click search via Google Lens, Yandex Images, or SauceNAO to locate higher-resolution original sources.
- **Download History & Deduplication**: Tracks downloaded items locally in `chrome.storage.local`, badges already-saved items, and optionally skips duplicates during batch downloads.
- **Smart Folders & Filtering**: Automatically organizes downloads into board/site subfolders and filters by orientation (portrait/landscape/animated), minimum pixel width, and minimum file size (KB).
- **WebP Conversion & Built-in ZIP Bundler**: Converts static WebP images to PNG or JPG via `OffscreenCanvas`, and packs batch selections into standard UTF-8 `.zip` archives (auto-split around ~35 MB).
- **Multi-Site Support**: Works out of the box on Pinterest, Huaban, ArtStation (`4k`/`large` upgrade), Behance, and Pixiv, plus on-demand image scanning on any webpage.

### Installation & Testing
1. Download and extract the latest archive from [Releases](https://github.com/qiao-hehe/pinterest-hd-downloader/releases) (or clone this repository).
2. Open `chrome://extensions/` in Chrome/Edge and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted extension folder (`pinterest-hd-downloader`).
4. Run unit tests locally with:
```bash
npm test
```

---

## Privacy & Disclaimer / 隐私与免责声明
- All network probing, format conversion, ZIP packing, and history storage run **100% locally** inside your browser. No data is sent to third-party servers.
- Please respect image copyrights and platform terms of service when using this tool.

## License
[MIT](./LICENSE) © 2026 qiao-hehe
