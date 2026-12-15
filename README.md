# IG Clean Downloader

**Download & preview Instagram's highest-quality Photos, Reels, Carousels, Stories, Highlights, Thumbnails, Short Clips & Sharpest/Exact Video Frames — with zero ads, zero tracking, and zero bloat.**

[![Latest Release](https://img.shields.io/github/v/release/mandy321/ig-clean-downloader?style=for-the-badge&color=ff4d6d)](https://github.com/mandy321/ig-clean-downloader/releases/latest)
[![Greasy Fork Installs](https://img.shields.io/greasyfork/dt/607739?style=for-the-badge&color=ef4444&label=Greasy%20Fork%20Installs)](https://greasyfork.org/en/scripts/607739-ig-clean-downloader-hq-media-thumbnails-avatars-picker)
[![Downloads](https://img.shields.io/github/downloads/mandy321/ig-clean-downloader/total?style=for-the-badge&color=10b981)](https://github.com/mandy321/ig-clean-downloader/releases)
[![Stars](https://img.shields.io/github/stars/mandy321/ig-clean-downloader?style=for-the-badge&color=f59e0b)](https://github.com/mandy321/ig-clean-downloader/stargazers)
[![Views](https://komarev.com/ghpvc/?username=mandy321-ig-clean-downloader&style=for-the-badge&color=0ea5e9&label=VIEWS)](https://github.com/mandy321/ig-clean-downloader)
[![Last Commit](https://img.shields.io/github/last-commit/mandy321/ig-clean-downloader?style=for-the-badge&color=8b5cf6)](https://github.com/mandy321/ig-clean-downloader/commits/main)
[![License](https://img.shields.io/github/license/mandy321/ig-clean-downloader?style=for-the-badge&color=6c757d)](https://github.com/mandy321/ig-clean-downloader/blob/main/LICENSE)

**[⚡ 1-Click Install Userscript (GitHub)](https://github.com/mandy321/ig-clean-downloader/releases/latest/download/ig-clean-downloader.user.js)** · **[📱 Download Android App (APK)](https://github.com/mandy321/ig-clean-downloader/releases/latest/download/ig-clean-android-v1.0.0.apk)** · **[🍴 Greasy Fork](https://greasyfork.org/en/scripts/607739-ig-clean-downloader-hq-media-thumbnails-avatars-picker)** · **[All Releases](https://github.com/mandy321/ig-clean-downloader/releases)** · **[Report a Bug](https://github.com/mandy321/ig-clean-downloader/issues)**

---

## Why IG Clean Downloader?

Most Instagram downloaders are either **ad-filled websites** that force you to paste links, or **bloated browser extensions** that break, inject trackers, or serve compressed copies.

**IG Clean Downloader** runs **100% locally inside your browser** as a lightweight userscript:

- **Untransformed Originals:** Automatically picks the highest `width × height` source (avoiding `stp`-resized thumbnails, with highest-bandwidth DASH fallback).
- **Zero External Servers:** Nothing leaves your browser. No logins, no cookies sent anywhere, no ads.
- **Frosted-Glass Hover-Only UI:** Compact, subtle controls that appear only on media hover—giving you a clean, unobstructed view of every photo and video.
- **1-Click Simple Mode Toggle & Customizer (`⚙` / `Shift+S`):** Toggle **Simple Mode** on for a minimal viewer & downloader (`↓`, `↗`, `☁️`, clean seekbar)—and toggle it off anytime to restore your previous full setup.
- **Hover-Only Controls Toggle:** Controls appear only on media hover by default for an unobstructed view, or turn **Hover-Only Controls** off in Settings to keep them always visible.
- **In-Page Zoom Lightbox (`Z` or `Alt+Click`) & Keyboard Shortcuts:** Inspect untransformed full-resolution photos with 100% zoom & drag-to-pan, plus zero-UI playback/download shortcuts.
- **Exact Frame Capture + Sharpest Frame Finder (`✨` / `✨Full`):** Scrub any Reel, Video Post, or Story frame-by-frame (`±0.04s`), or auto-scan a 5s/custom range (or the entire video) to find, compare, and save up to 30 sharpest frames as lossless `.png`.
- **Tab-Audio Guard, Persistent Speed & Clean Feed (`⚙`):** Keep Instagram audio playing when switching tabs, remember volume & playback speed (`0.5x`–`2x`), export `.webm` short clips (`🎬`), and optionally hide Sponsored/Suggested posts & feed Reels.
- **Visual Picker & Single `.zip` Bundles (`☁️`):** Preview every slide and video thumbnail in a clean grid before downloading one, several, all, or bundling Carousels & Highlights into a single `.zip` file.

<!--
📸 TIP: Add 2–3 screenshots or a short GIF here (e.g., in an `assets/` folder) to boost stars & installs:
![Action Pill & Seekbar Demo](assets/demo-seekbar.png)
![Visual Picker Modal](assets/demo-picker.png)
-->

---

## Screenshots

<table>
  <tr>
    <td align="center" width="33%">
      <img src="https://raw.githubusercontent.com/mandy321/ig-clean-downloader/main/assets/post-carousel-pill.jpg" alt="Photo & Carousel Action Pill" width="100%" /><br />
      <sub><b>Photo & Carousel Pill</b><br />Download · New Tab · Visual Picker</sub>
    </td>
    <td align="center" width="33%">
      <img src="https://raw.githubusercontent.com/mandy321/ig-clean-downloader/main/assets/video-seekbar-frame-capture.jpg" alt="Video Seekbar & Exact Frame Capture" width="100%" /><br />
      <sub><b>Video / Reel Seekbar & Frame Capture</b><br />Scrub ±0.04s · Save or Preview PNG</sub>
    </td>
    <td align="center" width="33%">
      <img src="https://raw.githubusercontent.com/mandy321/ig-clean-downloader/main/assets/story-highlight-pill.jpg" alt="Story & Highlight Controls" width="100%" /><br />
      <sub><b>Stories & Highlights</b><br />Save · Tagged Profiles (@) · Picker</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="https://raw.githubusercontent.com/mandy321/ig-clean-downloader/main/assets/story-tagged-profiles.png" alt="Story Tagged Profiles Popup" width="360" /><br />
  <sub><b>Tagged Profiles Popup</b> — Clickable list of accounts mentioned/tagged in any Story or Highlight</sub>
</p>

---

## Key Features

- **1-Click Save & New-Tab Preview:**
  - Save (`↓`) or open in a new tab (`↗`) for **Posts, Carousels, Reels, Stories, Highlights, and HD Profile Pictures**.
- **Video & Reel Playback Seekbar & Pro Tools (`⋯`):**
  - Hover-revealed frosted-glass scrubber on video Posts, Reels, and Stories with **Play/Pause** (`▶` / `❚❚`), optional **Frame-Step** (`‹` / `›` ±`0.04s`), smooth timeline scrubbing, live time readout, and **Settings (`⚙`)**.
  - **Simple Mode Toggle (`⚙` → `Simple Mode`):** Toggle on to hide Frame Stepper, Pro Tools, and extra buttons—leaving only `↓`, `↗`, `☁️`, and a clean seekbar. Toggle off anytime to restore your previous full setup.
  - **Hover-Only Controls Toggle (`⚙` → `Hover-Only Controls`):** Choose between clean hover-only UI (default) or always-visible controls.
  - **Best & Sharpest Frame Finder (`✨` / `✨Full`):** Set `[` and `]` range markers (or scan the entire video with `✨Full`) to automatically score frames by sharpness, then preview, copy to clipboard, compare side-by-side, or save as lossless `.png`.
  - **Short Clip Maker (`🎬`), Persistent Playback Speed (`0.5x`–`2x`) & Volume, & Picture-in-Picture (`⧉`):** Export `.webm` clips from any timeline range, keep your preferred volume and playback speed across videos, or pop out videos into PiP.
  - Also supports right-click to toggle native HTML5 video controls.
- **Full-Resolution Zoom Lightbox & Keyboard Shortcuts (Zero UI):**
  - Press **`Z`** (or **`Alt+Click`** media) to open an in-page full-resolution lightbox with click-to-toggle `100%` zoom and drag-to-pan.
  - **Shortcuts:** `Space` / `K` (Play/Pause) · `J` / `L` or `←` / `→` (Seek `±5s`) · `,` / `.` (Frame step) · `M` (Mute) · `D` (Download) · `Z` (Zoom) · `Shift+S` (Settings) · `Esc` (Close).
- **Playback, Audio & Clean Feed Settings (`⚙` / `Shift+S` / Extension Menu):**
  - **Keep Audio Playing on Tab Switch:** Prevents Instagram from muting or pausing audio when you switch to or open another browser tab.
  - **Always Start Unmuted** & **Watch Without Pausing** modes.
  - **Clean Feed Toggles:** Optionally hide Suggested/Sponsored posts and home-feed Reels.
  - *Tip:* Even if you hide both Settings icons, you can always reopen Settings via **`Shift+S`** or **Tampermonkey/Violentmonkey → Customize Toolbar Icons**.
- **Profile Bulk Grid & DM Media Support:**
  - **Profile Bulk Grid (`⬇ Bulk Grid`):** Lightweight header button to batch-open loaded profile posts in the Visual Picker with zero per-post DOM overhead.
  - **DM Media:** 1-click download button on photos and videos inside Direct Messages.
- **Visual Media & Thumbnail Picker (`☁️`):**
  - Clean modal showing all slides, videos, and thumbnails with **All / Photos / Videos** filters, **Side-by-Side Comparison**, **Audio-Only Download (`🎵`)**, **Clean Link & QR Code (`🔗`)**, **Select All**, **Download Selected**, **Download All**, **📦 Download `.zip`** (single-file bundle for Carousels & Highlights), **Save All Videos**, and **Save All Thumbnails**.
- **Story Power Tools:**
  - **Tagged Profiles (`@`):** Lists accounts tagged or mentioned in the current Story/Highlight with clickable profile links.
  - **Auto-Skip "View Story" Gate:** Automatically clicks Instagram's *"View story"* prompt when opening story links.
- **Clean Smart Filenames:**
  - Automatically formats downloads as `username_YYYY-MM-DD_shortcode.mp4` (or `.jpg` / `_thumb.jpg` / `_frame.png`).

---

## Installation (30 Seconds)

1. Install **[Tampermonkey](https://www.tampermonkey.net/)** or **[Violentmonkey](https://violentmonkey.github.io/)** (Chrome, Brave, Edge, or Firefox).
2. Click **[Install ig-clean-downloader.user.js](https://github.com/mandy321/ig-clean-downloader/releases/latest/download/ig-clean-downloader.user.js)** (or install from **[Greasy Fork](https://greasyfork.org/en/scripts/607739-ig-clean-downloader-hq-media-thumbnails-avatars-picker)**) and confirm **Install**.
3. Refresh `instagram.com` — you're ready to go.

---

## Android App (APK)

Prefer using the official Instagram app on Android? **IG Clean Android** brings the same ad-free, 100% local downloader natively to your phone—available directly in the **[Latest Release Assets](https://github.com/mandy321/ig-clean-downloader/releases/latest)** (`ig-clean-android-v1.0.0.apk`).

- **[📱 Download ig-clean-android-v1.0.0.apk](https://github.com/mandy321/ig-clean-downloader/releases/latest/download/ig-clean-android-v1.0.0.apk)**
- **Share → IG Clean:** Share any Post, Reel, Carousel, Story, Highlight, or Profile (`instagram.com/username/`) directly from Instagram to open an action sheet—or enable **Auto-Download on Share** to save in the background (with **Video + Thumbnail** support) and stay inside Instagram.
- **Built-In Saved Gallery & Slideshow:** Browse downloaded photos and videos inside the **Saved** tab with **Search & `@creator` filters**, **tap-to-slide / swipe**, **Slideshow** (all or selected), **0.5x–2x** video playback speed, and **double-tap / pinch-to-zoom**.
- **Power Tools:** Interactive **Frame Scrubber** (`.png`), **Short Clip Trimmer** (`In`/`Out` `.mp4`), **Audio Extraction** (`.m4a`), **Batch Link Queue**, **Per-Username Subfolders**, **Private Mode (`.nomedia`)**, and an **Android Quick Settings Tile** (*Save Copied Link*).
- **100% Local Session:** Optional in-app WebView login for Stories, Highlights, and private posts—nothing leaves your device.

---

## Button Guide

| Icon | Action | Where it Appears |
| :--- | :--- | :--- |
| **↓** | Download highest-quality photo, video, or avatar | Posts, Reels, Stories, Highlights, Profiles |
| **↗** | Open highest-quality media or avatar in a new tab | Posts, Reels, Stories, Highlights, Profiles |
| **☁️** | Open Visual Media & Thumbnail Picker Modal | Posts, Carousels, Reels, Stories, Highlights |
| **🖼** | Download highest-resolution video thumbnail | Video Posts, Reels, Video Stories |
| **👁** | Preview highest-resolution video thumbnail in a new tab | Video Posts, Reels, Video Stories |
| **📷** | Capture exact current video frame as lossless `.png` | Video Posts, Reels, Video Stories |
| **🔍** | Preview exact current video frame in a new tab | Video Posts, Reels, Video Stories |
| **@** | View tagged/mentioned profiles in current story | Stories, Highlights |

---

<details>
<summary><strong>Under the Hood (How It Works)</strong></summary>

- **Zero-Hang Extraction Pipeline:** Passively indexes Instagram's SSR JSON, streaming NDJSON, GraphQL responses, and React Fiber state first—falling back to authenticated Polaris Web GraphQL (`PolarisPostRootQuery`, Stories, Highlights, Profiles) and `/api/v1/` REST + permalink HTML only when needed.
- **Reliable Native Saves:** Uses `GM_download` with automatic `GM_xmlhttpRequest` → `Blob` fallback for Chrome, Brave, Edge, Firefox, and Chromium MV3.
- **Zero-Taint Frame Capture:** Captures MSE `blob:` video frames directly via an offscreen `<canvas>`, with an automatic `GM_xmlhttpRequest` blob fallback if a cross-origin video source taints the canvas.

</details>

---

## Thanks & Credits

A huge thank-you to everyone who tested **IG Clean Downloader**, shared screenshots, reported layout edge cases, and suggested improvements—your feedback directly shaped features like hover-only controls, Simple Mode, keyboard shortcuts, zoom lightbox, and `.zip` bundles.

## Support & License

If this script saves you time, consider giving it a **⭐ Star** on GitHub!

MIT License — see [LICENSE](https://github.com/mandy321/ig-clean-downloader/blob/main/LICENSE).
