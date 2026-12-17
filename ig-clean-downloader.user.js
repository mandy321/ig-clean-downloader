// ==UserScript==
// @name         IG Clean Downloader (HQ Media, Thumbnails, Avatars & Picker)
// @namespace    https://github.com/mandy321/ig-clean-downloader
// @version      1.8.26
// @author       mandy321
// @license      MIT
// @description  Download & preview Instagram's highest-quality Photos, Reels, Carousels, Stories, Highlights, Thumbnails, Short Clips & Sharpest/Exact Video Frames — plus Tab-Audio Guard, Clean Feed, Profile Bulk Grid, DM Media & Visual Picker, with zero ads or tracking.
// @icon         https://www.google.com/s2/favicons?domain=www.instagram.com&sz=32
// @homepageURL  https://github.com/mandy321/ig-clean-downloader
// @supportURL   https://github.com/mandy321/ig-clean-downloader/issues
// @downloadURL  https://github.com/mandy321/ig-clean-downloader/releases/latest/download/ig-clean-downloader.user.js
// @updateURL    https://github.com/mandy321/ig-clean-downloader/releases/latest/download/ig-clean-downloader.user.js
// @match        https://*.instagram.com/*
// @run-at       document-start
// @grant        GM_addStyle
// @grant        GM_download
// @grant        GM_openInTab
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @connect      cdninstagram.com
// @connect      fbcdn.net
// @connect      instagram.com
// @connect      *
// ==/UserScript==

(function () {
    'use strict';

    const IG_APP_ID_FALLBACK = '936619743392459';
    const MAX_INDEX_DEPTH = 36;
    const HASTE_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_';
    const IG_SHORTCODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const RESERVED_SEGMENTS = new Set([
        'about', 'accounts', 'audio', 'challenge', 'comments', 'consent',
        'developer', 'direct', 'directory', 'emails', 'explore', 'language',
        'legal', 'liked_by', 'p', 'privacy', 'qr', 'reel', 'reels', 'stories',
        'terms', 'videos', 'web', 'your_activity'
    ]);

    // GraphQL document IDs (Polaris Web)
    const GQL_DOCS = {
        POST: {
            id: '39422285384081769',
            name: 'PolarisPostRootQuery',
            crn: 'comet.igweb.PolarisFeedRoute',
            root: 'xdt_api__v1__media__shortcode__web_info'
        },
        STORIES: {
            id: '29170422829314651',
            name: 'PolarisStoriesV3ReelPageStandaloneQuery',
            crn: 'comet.igweb.PolarisProfilePostsTabRoute',
            root: 'xdt_api__v1__feed__reels_media'
        },
        HIGHLIGHTS: {
            id: '29299425373007309',
            name: 'PolarisStoriesV3HighlightsPageQuery',
            crn: 'comet.igweb.PolarisProfilePostsTabRoute',
            root: 'xdt_api__v1__feed__reels_media__connection'
        },
        PROFILE: {
            id: '40158838120366999',
            name: 'PolarisProfilePageContentQuery',
            crn: 'comet.igweb.PolarisExploreRoute',
            root: null
        },
        SEARCH: {
            id: '27706427925724183',
            name: 'PolarisSearchBoxRefetchableQuery',
            crn: 'comet.igweb.PolarisExploreRoute',
            root: 'xdt_api__v1__fbsearch__topsearch_connection'
        }
    };

    const mediaByCode = new Map();
    const mediaById = new Map();
    const userByName = new Map();
    const storyTrays = new Map();
    const inFlightPosts = new Map();
    const inFlightUsers = new Map();
    const inFlightStories = new Map();

    let cachedTokens = null;
    let savedVolume = typeof GM_getValue === 'function' ? GM_getValue('ig_clean_volume', 1) : 1;
    let savedSpeed = typeof GM_getValue === 'function' ? Number(GM_getValue('ig_clean_speed', 1)) : 1;
    if (!Number.isFinite(savedSpeed) || savedSpeed < 0.25 || savedSpeed > 4) savedSpeed = 1;
    const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

    // -------------------------------------------------------------------------
    // 1. Media Extractors, Quality Ranking & Safe Merging
    // -------------------------------------------------------------------------
    function getStpLength(url) {
        try {
            const stp = new URL(url, location.origin).searchParams.get('stp');
            return stp ? stp.length : 0;
        } catch (_) {
            return 0;
        }
    }

    function pickBestImage(item) {
        const candidates = item?.image_versions2?.candidates;
        if (Array.isArray(candidates) && candidates.length) {
            const valid = candidates.filter(c => c?.url);
            if (valid.length) {
                valid.sort((a, b) => {
                    const areaDiff = ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0));
                    if (areaDiff !== 0) return areaDiff;
                    // On equal dimensions, prefer shorter/absent `stp` transform flags
                    const aStp = getStpLength(a.url);
                    const bStp = getStpLength(b.url);
                    if (aStp !== bStp) return aStp - bStp;
                    return 0;
                });
                return valid[0].url;
            }
        }
        if (Array.isArray(item?.display_resources) && item.display_resources.length) {
            const bestRes = [...item.display_resources]
                .filter(r => r?.src)
                .sort((a, b) => ((b.config_width || 0) * (b.config_height || 0)) - ((a.config_width || 0) * (a.config_height || 0)));
            if (bestRes[0]?.src) return bestRes[0].src;
        }
        return item?.display_url || item?.display_uri || item?.thumbnail_src || null;
    }

    function pickBestVideoFromDash(manifestXml) {
        if (!manifestXml || typeof manifestXml !== 'string') return null;
        try {
            const doc = new DOMParser().parseFromString(manifestXml, 'application/xml');
            const reps = [...doc.querySelectorAll('AdaptationSet[contentType="video"] Representation, Representation[mimeType^="video"]')];
            let bestUrl = null;
            let bestScore = -1;
            for (const rep of reps) {
                const base = rep.querySelector('BaseURL')?.textContent?.trim();
                if (!base) continue;
                const w = parseInt(rep.getAttribute('width') || '0', 10);
                const h = parseInt(rep.getAttribute('height') || '0', 10);
                const bw = parseInt(rep.getAttribute('bandwidth') || '0', 10);
                const score = (w * h * 1000000) + bw;
                if (score > bestScore) {
                    bestScore = score;
                    bestUrl = base;
                }
            }
            return bestUrl;
        } catch (_) {
            return null;
        }
    }

    function pickBestVideo(item) {
        if (!item) return null;
        const versions = item.video_versions;
        if (Array.isArray(versions) && versions.length) {
            const sorted = versions
                .filter(v => v?.url)
                .sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)));
            if (sorted[0]?.url) return sorted[0].url;
        }
        return (
            item.playable_url_quality_hd ||
            item.video_url ||
            item.playable_url ||
            item.video_resources?.at(-1)?.src ||
            pickBestVideoFromDash(item.video_dash_manifest) ||
            null
        );
    }

    function getMediaDimensions(item, isVideo) {
        if (!item) return null;
        if (isVideo) {
            const versions = Array.isArray(item.video_versions) ? item.video_versions.filter(v => v?.url && v?.width && v?.height) : [];
            if (versions.length) {
                versions.sort((a, b) => (b.width * b.height) - (a.width * a.height));
                return `${versions[0].width}×${versions[0].height}`;
            }
            if (item.original_width && item.original_height) return `${item.original_width}×${item.original_height}`;
        } else {
            const candidates = Array.isArray(item.image_versions2?.candidates) ? item.image_versions2.candidates.filter(c => c?.url && c?.width && c?.height) : [];
            if (candidates.length) {
                candidates.sort((a, b) => (b.width * b.height) - (a.width * a.height));
                return `${candidates[0].width}×${candidates[0].height}`;
            }
            if (item.original_width && item.original_height) return `${item.original_width}×${item.original_height}`;
        }
        return null;
    }

    function pickBestAvatar(user) {
        if (user?.hd_profile_pic_url_info?.url) return user.hd_profile_pic_url_info.url;
        if (Array.isArray(user?.hd_profile_pic_versions) && user.hd_profile_pic_versions.length) {
            const sorted = user.hd_profile_pic_versions
                .filter(v => v?.url)
                .sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)));
            if (sorted[0]?.url) return sorted[0].url;
        }
        return user?.profile_pic_url_hd || user?.profile_pic_url || null;
    }

    function hasUsableMedia(item) {
        if (!item || typeof item !== 'object') return false;
        if (Array.isArray(item.carousel_media) && item.carousel_media.some(hasUsableMedia)) return true;
        return !!(pickBestVideo(item) || pickBestImage(item));
    }

    function maxMediaArea(list) {
        if (!Array.isArray(list) || !list.length) return 0;
        let max = 0;
        for (const c of list) {
            if (!c?.url) continue;
            const area = (c.width || 0) * (c.height || 0);
            if (area > max) max = area;
        }
        return max;
    }

    function hasValidCandidates(list) {
        return Array.isArray(list) && list.some(c => !!c?.url);
    }

    function mergeMediaEntry(map, key, incoming) {
        if (!hasUsableMedia(incoming)) return;
        const existing = map.get(key);
        if (!existing) {
            map.set(key, incoming);
            return;
        }

        const merged = { ...existing, ...incoming };

        const existingVidArea = maxMediaArea(existing.video_versions);
        const incomingVidArea = maxMediaArea(incoming.video_versions);
        if (!hasValidCandidates(incoming.video_versions) && hasValidCandidates(existing.video_versions)) {
            merged.video_versions = existing.video_versions;
        } else if (existingVidArea > incomingVidArea) {
            merged.video_versions = existing.video_versions;
        }

        for (const field of ['video_url', 'playable_url_quality_hd', 'playable_url', 'video_dash_manifest', 'display_url', 'owner', 'user']) {
            if (!incoming[field] && existing[field]) merged[field] = existing[field];
        }

        if ((!Array.isArray(incoming.carousel_media) || !incoming.carousel_media.length) && Array.isArray(existing.carousel_media) && existing.carousel_media.length) {
            merged.carousel_media = existing.carousel_media;
        }

        const existingImgArea = maxMediaArea(existing.image_versions2?.candidates);
        const incomingImgArea = maxMediaArea(incoming.image_versions2?.candidates);
        if (!hasValidCandidates(incoming.image_versions2?.candidates) && hasValidCandidates(existing.image_versions2?.candidates)) {
            merged.image_versions2 = existing.image_versions2;
        } else if (
            existingImgArea > incomingImgArea ||
            (existingImgArea === incomingImgArea && (existing.image_versions2?.candidates?.length || 0) > (incoming.image_versions2?.candidates?.length || 0))
        ) {
            merged.image_versions2 = existing.image_versions2;
        }

        map.set(key, merged);
    }

    function indexMediaObject(root, maxDepth = MAX_INDEX_DEPTH, sharedSeen = null) {
        if (!root || typeof root !== 'object') return;
        const seen = sharedSeen || new WeakSet();
        const stack = [[root, 0]];

        while (stack.length) {
            const [obj, depth] = stack.pop();
            if (!obj || typeof obj !== 'object' || depth > maxDepth) continue;
            if (seen.has(obj)) continue;
            seen.add(obj);

            if (obj.username && (obj.hd_profile_pic_url_info?.url || obj.hd_profile_pic_versions?.length || obj.profile_pic_url_hd || obj.profile_pic_url)) {
                const uname = String(obj.username).toLowerCase();
                const prev = userByName.get(uname);
                userByName.set(uname, prev ? { ...prev, ...obj } : obj);
            }

            if (Array.isArray(obj.items) && obj.items.length > 0 && (obj.id || obj.user?.username)) {
                const validItems = obj.items.filter(hasUsableMedia);
                if (validItems.length) {
                    const trayKey = obj.id ? String(obj.id) : null;
                    const uname = obj.user?.username ? String(obj.user.username).toLowerCase() : null;
                    if (trayKey) storyTrays.set(trayKey, validItems);
                    if (uname) storyTrays.set(uname, validItems);
                }
            }

            if (hasUsableMedia(obj)) {
                const code = obj.code || obj.shortcode;
                const id = obj.pk ? String(obj.pk) : (obj.id ? String(obj.id).split('_')[0] : null);
                if (code) mergeMediaEntry(mediaByCode, code, obj);
                if (id) mergeMediaEntry(mediaById, id, obj);
            }

            if (Array.isArray(obj)) {
                for (let i = obj.length - 1; i >= 0; i--) {
                    const item = obj[i];
                    if (item && typeof item === 'object') stack.push([item, depth + 1]);
                }
            } else {
                const keys = Object.keys(obj);
                for (let i = keys.length - 1; i >= 0; i--) {
                    const key = keys[i];
                    if (key === 'return' || key === 'child' || key === 'sibling' || key === '_owner' || key === 'stateNode' || key.startsWith('__react')) {
                        continue;
                    }
                    const val = obj[key];
                    if (val && typeof val === 'object') stack.push([val, depth + 1]);
                }
            }
        }
    }

    function parseJsonPayloads(text) {
        if (!text || typeof text !== 'string') return [];
        let cleaned = text.trim();
        if (cleaned.startsWith('for (;;);')) cleaned = cleaned.slice(9).trim();
        if (!cleaned || (cleaned[0] !== '{' && cleaned[0] !== '[')) return [];

        try {
            return [JSON.parse(cleaned)];
        } catch (_) {
            // Instagram GraphQL streaming responses often emit newline-delimited JSON objects
            const results = [];
            for (const line of cleaned.split(/\r?\n/)) {
                const trimmed = line.trim();
                if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) continue;
                try {
                    results.push(JSON.parse(trimmed));
                } catch (_) { }
            }
            return results;
        }
    }

    function safeParseAndIndex(text) {
        const payloads = parseJsonPayloads(text);
        for (const p of payloads) indexMediaObject(p);
        return payloads;
    }

    // -------------------------------------------------------------------------
    // 2. Network Hooks & Embedded SSR Scanner (Relative + Streaming Safe)
    // -------------------------------------------------------------------------
    function resolveRequestUrl(input) {
        if (typeof input === 'string') return input;
        if (input && typeof input === 'object') return input.url || input.href || '';
        return '';
    }

    function isIgApiUrl(url) {
        if (!url || url.includes('logging_client_events') || url.includes('/ajax/bz')) return false;
        const isIgOriginOrRelative = url.startsWith('/') || url.includes('instagram.com');
        if (!isIgOriginOrRelative) return false;
        return url.includes('graphql') || url.includes('/api/v1/');
    }

    const origFetch = pageWin.fetch;
    if (typeof origFetch === 'function') {
        pageWin.fetch = async function (...args) {
            const res = await origFetch.apply(this, args);
            try {
                const url = resolveRequestUrl(args[0]);
                if (isIgApiUrl(url)) {
                    res.clone().text().then(safeParseAndIndex).catch(() => { });
                }
            } catch (_) { }
            return res;
        };
    }

    const origOpen = pageWin.XMLHttpRequest.prototype.open;
    const origSend = pageWin.XMLHttpRequest.prototype.send;
    pageWin.XMLHttpRequest.prototype.open = function (_method, url) {
        this._igUrl = typeof url === 'string' ? url : '';
        return origOpen.apply(this, arguments);
    };
    pageWin.XMLHttpRequest.prototype.send = function () {
        this.addEventListener('load', function () {
            try {
                if (isIgApiUrl(this._igUrl)) {
                    safeParseAndIndex(this.responseText);
                }
            } catch (_) { }
        });
        return origSend.apply(this, arguments);
    };

    function scanEmbeddedScripts() {
        let scannedAny = false;
        document.querySelectorAll('script[type="application/json"]').forEach(s => {
            if (s.dataset.igScanned) return;
            s.dataset.igScanned = '1';
            scannedAny = true;
            safeParseAndIndex(s.textContent);
        });
        if (scannedAny) cachedTokens = null;
    }

    // -------------------------------------------------------------------------
    // 3. Instagram Web GraphQL Client + Legacy REST Fallbacks
    // -------------------------------------------------------------------------
    function getCookie(name) {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const m = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
        return m ? decodeURIComponent(m[1]) : '';
    }

    function findConfigNode(root, targetName) {
        const stack = [root];
        while (stack.length) {
            const node = stack.pop();
            if (Array.isArray(node)) {
                if (node[0] === targetName && node.length >= 3 && node[2] && typeof node[2] === 'object' && !Array.isArray(node[2])) {
                    return node[2];
                }
                for (let i = node.length - 1; i >= 0; i--) {
                    if (node[i] && typeof node[i] === 'object') stack.push(node[i]);
                }
            } else if (node && typeof node === 'object') {
                const vals = Object.values(node);
                for (let i = vals.length - 1; i >= 0; i--) {
                    if (vals[i] && typeof vals[i] === 'object') stack.push(vals[i]);
                }
            }
        }
        return null;
    }

    function encodeHasteBitMap(indexes) {
        const bits = [];
        for (const index of indexes) {
            if (Number.isInteger(index) && index >= 0) bits[index] = 1;
        }
        if (!bits.length) return '';

        const gamma = (num) => {
            const bin = num.toString(2);
            return '0'.repeat(bin.length - 1) + bin;
        };

        let lastValue = bits[0] || 0;
        let runLength = 1;
        let output = String(lastValue);
        for (let i = 1; i < bits.length; i++) {
            const val = bits[i] || 0;
            if (val === lastValue) {
                runLength++;
            } else {
                output += gamma(runLength);
                lastValue = val;
                runLength = 1;
            }
        }
        output += gamma(runLength);

        const chunks = (output + '00000').match(/[01]{6}/g) || [];
        return chunks.map(c => HASTE_ALPHABET[parseInt(c, 2)]).join('');
    }

    function parseHasteIndexes(val) {
        if (typeof val !== 'string' || val[0] !== ':') return [];
        return val.slice(1).split(',').map(x => parseInt(x, 10)).filter(Number.isInteger);
    }

    function getWebTokens(forceRefresh = false) {
        if (cachedTokens && !forceRefresh && cachedTokens.fbDtsg && cachedTokens.lsd) {
            return cachedTokens;
        }

        let appId = null;
        let lsd = null;
        let fbDtsg = null;
        let bloksVersion = null;
        let siteData = null;

        const dynIndexes = new Set();
        const hasteIndexes = { __csr: new Set(), __hsdp: new Set(), __hblp: new Set(), __sjsp: new Set() };
        const resources = [];
        let csrOn = true;

        const addHaste = (name, idx) => {
            if (!hasteIndexes[name]) hasteIndexes[name] = new Set();
            hasteIndexes[name].add(idx);
        };

        document.querySelectorAll('script[type="application/json"]').forEach(script => {
            const text = script.textContent || '';
            if (!text) return;

            if (!appId) {
                const m = text.match(/"APP_ID":"(\d+)"/i);
                if (m) appId = m[1];
            }
            if (!lsd) {
                const m = text.match(/\["LSD",\[\],\{"token":"([^"]+)"\}/i);
                if (m) lsd = m[1];
            }
            if (!fbDtsg) {
                const m = text.match(/"DTSGInitialData",\[\],\{"token":"([^"]+)"\}/i);
                if (m) fbDtsg = m[1];
            }
            if (!bloksVersion) {
                const m = text.match(/"WebBloksVersioningID",\[\],\{"versioningID":"([^"]+)"\}/i);
                if (m) bloksVersion = m[1];
            }

            if (script.hasAttribute('data-sjs')) {
                try {
                    const parsed = JSON.parse(text);
                    if (!siteData && text.includes('"SiteData"')) {
                        siteData = findConfigNode(parsed, 'SiteData');
                    }

                    const stack = [parsed];
                    while (stack.length) {
                        const node = stack.pop();
                        if (Array.isArray(node)) {
                            if (node[0] === 'AsyncData' && node[1] === 'resolve') continue;
                            if (node[0] === 'BootloaderConfig' && node[2] && typeof node[2] === 'object' && 'csrOn' in node[2]) {
                                csrOn = !!node[2].csrOn;
                            }
                            for (let i = node.length - 1; i >= 0; i--) {
                                if (node[i] && typeof node[i] === 'object') stack.push(node[i]);
                            }
                            continue;
                        }
                        if (!node || typeof node !== 'object') continue;

                        if (Array.isArray(node.define) && node.define.every(e => Array.isArray(e) && typeof e[0] === 'string')) {
                            for (const entry of node.define) {
                                if (Number.isInteger(entry[3]) && entry[3] >= 0) dynIndexes.add(entry[3]);
                            }
                        }
                        if (typeof node.phd2_indexes === 'string') {
                            parseHasteIndexes(node.phd2_indexes).forEach(i => addHaste('__sjsp', i));
                        }
                        if (node.indexUpgrades && typeof node.indexUpgrades === 'object') {
                            for (const [k, v] of Object.entries(node.indexUpgrades)) {
                                parseHasteIndexes(v).forEach(i => addHaste(k, i));
                            }
                        }
                        if (node.rsrcMap && typeof node.rsrcMap === 'object') {
                            resources.push(...Object.values(node.rsrcMap));
                        }
                        for (const val of Object.values(node)) {
                            if (val && typeof val === 'object') stack.push(val);
                        }
                    }
                } catch (_) { }
            }
        });

        // Meta / Comet runtime fallbacks if SSR script tags were stripped or rotated
        try {
            if (!fbDtsg && typeof pageWin.require === 'function') {
                fbDtsg = pageWin.require('DTSGInitialData')?.token || null;
            }
            if (!lsd && typeof pageWin.require === 'function') {
                lsd = pageWin.require('LSD')?.token || null;
            }
        } catch (_) { }

        if (!fbDtsg) fbDtsg = document.querySelector('input[name="fb_dtsg"]')?.value || '';
        if (!lsd) lsd = document.querySelector('input[name="lsd"]')?.value || '';

        document.querySelectorAll('script[data-bootloader-hash], link[data-bootloader-hash]').forEach(el => {
            const c = el.getAttribute('data-c');
            resources.push({
                type: el.tagName === 'LINK' ? 'css' : 'js',
                p: el.getAttribute('data-p'),
                c: c === '1' ? 1 : (c === '2' ? 2 : 0)
            });
        });

        if (csrOn) {
            for (const r of resources) {
                if (!r || r.type === 'async' || r.type === 'csr' || r.p == null || !r.c) continue;
                parseHasteIndexes(r.p).forEach(i => {
                    if (i !== 0) addHaste('__csr', i);
                });
            }
        }

        const hasteParams = {};
        const dyn = encodeHasteBitMap(dynIndexes);
        if (dyn) hasteParams.__dyn = dyn;
        for (const [k, set] of Object.entries(hasteIndexes)) {
            const enc = encodeHasteBitMap(set);
            if (enc) hasteParams[k] = enc;
        }

        let jazoest = '';
        if (fbDtsg) {
            let sum = 0;
            for (let i = 0; i < fbDtsg.length; i++) sum += fbDtsg.charCodeAt(i);
            jazoest = `2${sum}`;
        }

        cachedTokens = {
            appId: appId || IG_APP_ID_FALLBACK,
            lsd: lsd || '',
            fbDtsg: fbDtsg || '',
            bloksVersion: bloksVersion || '',
            siteData,
            hasteParams,
            jazoest
        };
        return cachedTokens;
    }

    function rand6() {
        return Math.floor(Math.random() * (2 ** 31)).toString(36).padStart(6, '0');
    }

    function getIgHeaders() {
        const tokens = getWebTokens();
        const headers = { 'x-ig-app-id': tokens.appId || IG_APP_ID_FALLBACK };
        const csrf = getCookie('csrftoken');
        if (csrf) headers['x-csrftoken'] = csrf;
        return headers;
    }

    async function postGraphQLQuery(doc, variables) {
        const tokens = getWebTokens();
        const site = tokens.siteData || {};

        const params = {
            av: getCookie('ds_user_id') || '0',
            fb_api_caller_class: 'RelayModern',
            fb_api_req_friendly_name: doc.name,
            server_timestamps: 'true',
            doc_id: doc.id,
            lsd: tokens.lsd,
            fb_dtsg: tokens.fbDtsg,
            __hs: site.haste_session || '',
            __hsi: site.hsi || '',
            __rev: site.client_revision || '',
            __spin_r: site.__spin_r || '',
            __spin_b: site.__spin_b || '',
            __spin_t: site.__spin_t || '',
            __comet_req: site.comet_env ?? '',
            ...tokens.hasteParams,
            __ccg: 'EXCELLENT',
            dpr: String(window.devicePixelRatio || 2),
            jazoest: tokens.jazoest,
            __user: '0',
            __a: '1',
            __d: 'www',
            __req: '1',
            __s: `${rand6()}:${rand6()}:${rand6()}`,
            variables: JSON.stringify(variables)
        };
        if (doc.crn) params.__crn = doc.crn;

        const headers = {
            'x-ig-app-id': tokens.appId || IG_APP_ID_FALLBACK,
            'x-csrftoken': getCookie('csrftoken') || '',
            'x-fb-friendly-name': doc.name,
            'x-fb-lsd': tokens.lsd,
            'x-asbd-id': '359341'
        };
        if (tokens.bloksVersion) headers['x-bloks-version-id'] = tokens.bloksVersion;
        if (doc.root) headers['x-root-field-name'] = doc.root;

        const formData = new FormData();
        for (const [k, v] of Object.entries(params)) {
            formData.append(k, String(v ?? ''));
        }

        let responseText = null;
        let fetchAttemptedOk = false;
        if (typeof origFetch === 'function') {
            try {
                const res = await origFetch.call(pageWin, '/graphql/query', {
                    method: 'POST',
                    credentials: 'include',
                    headers,
                    body: formData
                });
                fetchAttemptedOk = true;
                if (res.ok) responseText = await res.text();
            } catch (_) { }
        }

        if (!fetchAttemptedOk && !responseText && typeof GM_xmlhttpRequest === 'function') {
            const urlEncoded = new URLSearchParams();
            for (const [k, v] of Object.entries(params)) urlEncoded.append(k, String(v ?? ''));
            responseText = await new Promise((resolve) => {
                GM_xmlhttpRequest({
                    method: 'POST',
                    url: `${location.origin}/graphql/query`,
                    headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
                    data: urlEncoded.toString(),
                    timeout: 8000,
                    onload: (r) => resolve(r.status >= 200 && r.status < 300 ? r.responseText : null),
                    onerror: () => resolve(null),
                    ontimeout: () => resolve(null)
                });
            });
        }

        if (!responseText) return null;
        const payloads = safeParseAndIndex(responseText);
        return payloads.find(p => p?.data) || payloads[0] || null;
    }

    function shortcodeToId(shortcode) {
        if (!shortcode || typeof shortcode !== 'string') return null;
        let clean = shortcode.trim();
        if (clean.length > 28) clean = clean.slice(0, clean.length - 28);
        if (!clean) return null;

        let id = 0n;
        for (const ch of clean) {
            const idx = IG_SHORTCODE_ALPHABET.indexOf(ch);
            if (idx === -1) return null;
            id = id * 64n + BigInt(idx);
        }
        return id.toString();
    }

    async function fetchMediaInfoSmart(shortcode) {
        if (!shortcode) return null;
        if (inFlightPosts.has(shortcode)) return inFlightPosts.get(shortcode);

        const task = (async () => {
            const fetcher = typeof origFetch === 'function' ? (...a) => origFetch.apply(pageWin, a) : pageWin.fetch.bind(pageWin);

            // 1. Primary: Modern PolarisPostRootQuery GraphQL endpoint (works on homepage feed, reels, carousels)
            try {
                const gql = await postGraphQLQuery(GQL_DOCS.POST, {
                    shortcode,
                    __relay_internal__pv__PolarisShortDramaEnabledrelayprovider: true,
                    __relay_internal__pv__PolarisThreadsStyleCommentsEnabledrelayprovider: false,
                    __relay_internal__pv__PolarisMultiCaptionCarouselEnabledrelayprovider: true
                });
                const gqlItem =
                    gql?.data?.xdt_api__v1__media__shortcode__web_info?.items?.[0] ||
                    gql?.data?.shortcode_media ||
                    null;
                if (gqlItem && hasUsableMedia(gqlItem)) {
                    indexMediaObject(gqlItem);
                    return mediaByCode.get(shortcode) || gqlItem;
                }
            } catch (_) { }

            // 2. Secondary: REST /api/v1/media/{mediaId}/info/
            const mediaId = shortcodeToId(shortcode);
            if (mediaId) {
                try {
                    const res = await fetcher(`/api/v1/media/${mediaId}/info/`, {
                        credentials: 'include',
                        headers: getIgHeaders()
                    });
                    if (res.ok) {
                        const data = await res.json();
                        indexMediaObject(data);
                        const found = data?.items?.[0] || mediaByCode.get(shortcode) || mediaById.get(mediaId);
                        if (hasUsableMedia(found)) return found;
                    }
                } catch (_) { }
            }

            // 3. Tertiary: Fetch permalink HTML and extract embedded SSR JSON (immune to doc_id rotation)
            try {
                const res = await fetcher(`/p/${encodeURIComponent(shortcode)}/`, {
                    credentials: 'include',
                    headers: { Accept: 'text/html' }
                });
                if (res.ok) {
                    const html = await res.text();
                    const doc = new DOMParser().parseFromString(html, 'text/html');
                    doc.querySelectorAll('script[type="application/json"]').forEach(s => safeParseAndIndex(s.textContent));
                    const hit = mediaByCode.get(shortcode) || (mediaId ? mediaById.get(mediaId) : null);
                    if (hasUsableMedia(hit)) return hit;
                }
            } catch (_) { }

            return mediaByCode.get(shortcode) || null;
        })();

        inFlightPosts.set(shortcode, task);
        try {
            return await task;
        } finally {
            inFlightPosts.delete(shortcode);
        }
    }

    async function fetchUserIdFromProfileHtml(username) {
        const fetcher = typeof origFetch === 'function' ? (...a) => origFetch.apply(pageWin, a) : pageWin.fetch.bind(pageWin);
        try {
            const res = await fetcher(`/${encodeURIComponent(username)}/`, {
                credentials: 'include',
                headers: { Accept: 'text/html' }
            });
            if (!res.ok) return null;
            const html = await res.text();
            const doc = new DOMParser().parseFromString(html, 'text/html');
            doc.querySelectorAll('script[type="application/json"]').forEach(s => safeParseAndIndex(s.textContent));
            const cached = userByName.get(username.toLowerCase());
            if (cached?.id || cached?.pk) return cached;

            const patterns = [
                /"profile_id"\s*:\s*"?(\d+)"?/,
                /"(?:logging_page_id|page_id)"\s*:\s*"profilePage_(\d+)"/,
                /"profilePage_(\d+)"/
            ];
            for (const p of patterns) {
                const m = html.match(p);
                if (m?.[1]) return { id: m[1], pk: m[1], username };
            }
            const metaId = doc.querySelector('meta[property="instapp:owner_user_id"]')?.getAttribute('content');
            if (/^\d+$/.test(metaId || '')) return { id: metaId, pk: metaId, username };
        } catch (_) { }
        return null;
    }

    async function fetchUserProfileSmart(username) {
        if (!username) return null;
        const key = username.toLowerCase();
        if (inFlightUsers.has(key)) return inFlightUsers.get(key);

        const task = (async () => {
            const fetcher = typeof origFetch === 'function' ? (...a) => origFetch.apply(pageWin, a) : pageWin.fetch.bind(pageWin);

            let user = userByName.get(key) || null;
            let userId = user?.id || user?.pk || null;

            if (!userId) {
                try {
                    const res = await fetcher(`/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`, {
                        credentials: 'include',
                        headers: getIgHeaders()
                    });
                    if (res.ok) {
                        const data = await res.json();
                        if (data?.data?.user) {
                            user = data.data.user;
                            indexMediaObject(user);
                            userId = user.id || user.pk;
                        }
                    }
                } catch (_) { }
            }

            if (!userId) {
                const htmlUser = await fetchUserIdFromProfileHtml(username);
                if (htmlUser) {
                    user = user ? { ...htmlUser, ...user } : htmlUser;
                    userId = htmlUser.id || htmlUser.pk;
                }
            }

            if (!userId) {
                try {
                    const gql = await postGraphQLQuery(GQL_DOCS.SEARCH, {
                        data: {
                            context: 'blended',
                            include_reel: 'true',
                            query: key,
                            rank_token: '',
                            search_surface: 'web_top_search'
                        },
                        hasQuery: true
                    });
                    const users = gql?.data?.xdt_api__v1__fbsearch__topsearch_connection?.users || [];
                    const match = users.find(u => u?.user?.username?.toLowerCase() === key) || users[0];
                    if (match?.user) {
                        user = match.user;
                        indexMediaObject(user);
                        userId = user.pk || user.id;
                    }
                } catch (_) { }
            }

            if (userId && !user?.hd_profile_pic_url_info?.url) {
                try {
                    const gqlProfile = await postGraphQLQuery(GQL_DOCS.PROFILE, {
                        enable_integrity_filters: true,
                        id: String(userId),
                        __relay_internal__pv__PolarisCannesGuardianExperienceEnabledrelayprovider: true,
                        __relay_internal__pv__PolarisCASB976ProfileEnabledrelayprovider: false,
                        __relay_internal__pv__PolarisProfileInformTreatmentBannerEnabledrelayprovider: false,
                        __relay_internal__pv__PolarisWebSchoolsEnabledrelayprovider: false,
                        __relay_internal__pv__PolarisProfileRingsGradientEnabledrelayprovider: true,
                        __relay_internal__pv__PolarisRepostsConsumptionEnabledrelayprovider: true,
                        __relay_internal__pv__PolarisShortDramaEnabledrelayprovider: true
                    });
                    const gqlUser = gqlProfile?.data?.user;
                    if (gqlUser) {
                        indexMediaObject(gqlUser);
                        return { ...user, ...gqlUser };
                    }
                } catch (_) { }

                try {
                    const infoRes = await fetcher(`/api/v1/users/${userId}/info/`, {
                        credentials: 'include',
                        headers: getIgHeaders()
                    });
                    if (infoRes.ok) {
                        const infoJson = await infoRes.json();
                        if (infoJson?.user) {
                            indexMediaObject(infoJson.user);
                            return { ...user, ...infoJson.user };
                        }
                    }
                } catch (_) { }
            }

            return user;
        })();

        inFlightUsers.set(key, task);
        try {
            return await task;
        } finally {
            inFlightUsers.delete(key);
        }
    }

    async function fetchStoryTraySmart(reelIdOrUsername) {
        if (!reelIdOrUsername) return null;
        const key = String(reelIdOrUsername).toLowerCase();
        if (inFlightStories.has(key)) return inFlightStories.get(key);

        const task = (async () => {
            const fetcher = typeof origFetch === 'function' ? (...a) => origFetch.apply(pageWin, a) : pageWin.fetch.bind(pageWin);
            let reelId = String(reelIdOrUsername);
            const isHighlight = reelId.startsWith('highlight:');

            if (!isHighlight && !/^\d+$/.test(reelId)) {
                const user = userByName.get(key) || await fetchUserProfileSmart(reelId);
                reelId = user?.id || user?.pk ? String(user.id || user.pk) : '';
            }
            if (!reelId) return null;

            // 1. Primary: Modern Polaris GraphQL endpoints for Highlights / Stories
            try {
                if (isHighlight) {
                    const gql = await postGraphQLQuery(GQL_DOCS.HIGHLIGHTS, {
                        initial_reel_id: reelId,
                        reel_ids: [reelId],
                        first: 999,
                        last: 0,
                        __relay_internal__pv__PolarisCommunityNoteStoriesLabelEnabledrelayprovider: true
                    });
                    const items = gql?.data?.xdt_api__v1__feed__reels_media__connection?.edges?.[0]?.node?.items;
                    if (Array.isArray(items) && items.length) return items;
                } else {
                    const gql = await postGraphQLQuery(GQL_DOCS.STORIES, {
                        reel_ids_arr: [reelId],
                        __relay_internal__pv__PolarisCommunityNoteStoriesLabelEnabledrelayprovider: true
                    });
                    const items = gql?.data?.xdt_api__v1__feed__reels_media?.reels_media?.[0]?.items;
                    if (Array.isArray(items) && items.length) return items;
                }
            } catch (_) { }

            // 2. Fallback: REST /api/v1/feed/reels_media/
            try {
                const res = await fetcher(`/api/v1/feed/reels_media/?reel_ids=${encodeURIComponent(reelId)}`, {
                    credentials: 'include',
                    headers: getIgHeaders()
                });
                if (res.ok) {
                    const data = await res.json();
                    indexMediaObject(data);
                    const tray = data?.reels?.[reelId]?.items || data?.reels_media?.[0]?.items || null;
                    if (Array.isArray(tray) && tray.length) return tray;
                }
            } catch (_) { }

            return null;
        })();

        inFlightStories.set(key, task);
        try {
            return await task;
        } finally {
            inFlightStories.delete(key);
        }
    }

    // -------------------------------------------------------------------------
    // 4. DOM Scoping, Carousel Slides, React Fiber & Story Item Resolution
    // -------------------------------------------------------------------------
    function isValidShortcode(code) {
        return !!code && !RESERVED_SEGMENTS.has(code.toLowerCase()) && /^[A-Za-z0-9_-]{6,}$/.test(code);
    }

    function extractShortcodeFromHref(href) {
        if (!href || typeof href !== 'string' || href.includes('/reels/audio/')) return null;
        const m = href.match(/\/(?:p|reel|reels)\/([^/?#]+)/);
        return isValidShortcode(m?.[1]) ? m[1] : null;
    }

    function getShortcodeFromContainer(container) {
        if (container) {
            const links = container.querySelectorAll('a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"]');
            for (const a of links) {
                const code = extractShortcodeFromHref(a.getAttribute('href') || '');
                if (code) return code;
            }
        }
        return extractShortcodeFromHref(location.pathname);
    }

    function getPostImages(container) {
        if (!container) return [];
        return [...container.querySelectorAll('img')].filter(img => {
            if (img.closest('header')) return false;
            const link = img.closest('a[href]');
            if (link) {
                const rawHref = link.getAttribute('href') || '';
                let pathname = rawHref;
                try {
                    pathname = new URL(rawHref, location.origin).pathname;
                } catch (_) { }
                if (pathname.startsWith('/') && !/^\/(?:[^/]+\/)?(?:p|reel|reels|explore)\//.test(pathname)) return false;
            }
            const alt = (img.getAttribute('alt') || '').toLowerCase();
            if (alt.includes('profile picture') || alt.includes('profil') || alt.includes('avatar')) return false;

            const src = img.getAttribute('src') || img.currentSrc || '';
            if (!src || src.startsWith('data:')) return false;
            if (/_[sp](?:16|24|32|40|44|48|50|64|75|80|96|100|120|150|200|240|320)x\d+(?!\d)|\/s(?:64x64|100x100|150x150|320x320)\//.test(src)) return false;

            const r = img.getBoundingClientRect();
            if (r.width > 0 && r.width <= 80 && r.height > 0 && r.height <= 80) return false;
            if (img.naturalWidth > 0 && img.naturalWidth <= 64) return false;
            if (img.naturalHeight > 0 && img.naturalHeight <= 64) return false;
            return true;
        });
    }

    function getCarouselInfo(container) {
        if (!container) return { ul: null, slides: [] };
        const postVid = container.querySelector('video');
        const uls = [...container.querySelectorAll('ul')].filter(u => {
            if (u.children.length === 0 || u.closest('header')) return false;
            if (u.querySelector('time')) return false;
            if (postVid && !u.contains(postVid)) return false;
            return true;
        });
        for (const ul of uls) {
            const slides = [...ul.children].filter(li => {
                const r = li.getBoundingClientRect();
                if (r.width < 150 || r.height < 150) return false;
                return !!(li.querySelector('video') || getPostImages(li).length || li.getAttribute('style')?.includes('translateX'));
            });
            if (slides.length > 0) {
                const hasTx = slides.some(li => li.getAttribute('style')?.includes('translateX'));
                const isRow = slides.length > 1 && slides[1].getBoundingClientRect().left >= slides[0].getBoundingClientRect().right - 5;
                if (hasTx || isRow || (postVid && ul.contains(postVid))) {
                    return { ul, slides };
                }
            }
        }
        return { ul: null, slides: [] };
    }

    function parseTranslateX(el) {
        if (!el) return null;
        const inline = el.getAttribute?.('style') || '';
        const mInline = inline.match(/translateX\(\s*([-\d.]+)px\s*\)/i);
        if (mInline?.[1]) {
            const v = parseFloat(mInline[1]);
            if (!Number.isNaN(v)) return v;
        }
        try {
            const tf = getComputedStyle(el).transform;
            if (tf && tf !== 'none') {
                const m2d = tf.match(/matrix\([^,]+,[^,]+,[^,]+,[^,]+,\s*([-\d.]+),/);
                if (m2d?.[1]) return parseFloat(m2d[1]);
                const m3d = tf.match(/matrix3d\((?:[^,]+,){12}\s*([-\d.]+),/);
                if (m3d?.[1]) return parseFloat(m3d[1]);
            }
        } catch (_) { }
        return null;
    }

    function getCarouselDotIndex(container) {
        if (!container) return null;
        const tablist = container.querySelector('[role="tablist"]');
        const candidates = tablist ? [tablist] : [...container.querySelectorAll('div')];
        for (const row of candidates) {
            if (row.closest?.('header')) continue;
            const kids = [...row.children];
            if (kids.length < 2 || kids.length > 20) continue;
            const allDots = kids.every(k => {
                const r = k.getBoundingClientRect();
                return r.width >= 3 && r.width <= 14 && r.height >= 3 && r.height <= 14;
            });
            if (!allDots) continue;

            // Active dot has a distinct backgroundColor or className compared to the rest
            const styles = kids.map(k => {
                try { return `${k.className}|${getComputedStyle(k).backgroundColor}|${getComputedStyle(k).opacity}`; }
                catch (_) { return k.className || ''; }
            });
            const counts = new Map();
            styles.forEach(s => counts.set(s, (counts.get(s) || 0) + 1));
            const uniqueIdx = styles.findIndex(s => counts.get(s) === 1);
            if (uniqueIdx >= 0) return uniqueIdx;
        }
        return null;
    }

    function getCarouselViewport(container, ul) {
        let vpEl = ul.parentElement || container;
        let walk = ul.parentElement;
        while (walk && walk !== container) {
            try {
                const ox = getComputedStyle(walk).overflowX;
                if (ox === 'hidden' || ox === 'scroll' || ox === 'auto') {
                    vpEl = walk;
                    break;
                }
            } catch (_) { }
            walk = walk.parentElement;
        }
        return vpEl;
    }

    function getVisibleSlideIndex(container) {
        const imgIdx = new URLSearchParams(location.search).get('img_index');
        if (imgIdx && /^\d+$/.test(imgIdx)) return Math.max(0, parseInt(imgIdx, 10) - 1);

        const { ul, slides } = getCarouselInfo(container);
        if (!ul || slides.length === 0) {
            const dotIdx = getCarouselDotIndex(container);
            return dotIdx !== null ? dotIdx : 0;
        }

        let slideWidth = 0;
        for (const li of slides) {
            const w = li.getBoundingClientRect().width;
            if (w >= 150) {
                slideWidth = w;
                break;
            }
        }

        const vpEl = getCarouselViewport(container, ul);
        const vpRect = vpEl.getBoundingClientRect();
        const vpCenter = (vpRect.left + vpRect.right) / 2;

        let closest = slides[0];
        let minDist = Infinity;
        slides.forEach((li) => {
            const r = li.getBoundingClientRect();
            if (r.width === 0) return;
            const dist = Math.abs(((r.left + r.right) / 2) - vpCenter);
            if (dist < minDist) {
                minDist = dist;
                closest = li;
            }
        });

        const divisor = closest.getBoundingClientRect().width || slideWidth || vpRect.width;

        // 1. Virtualized <li> with inline/computed translateX(Npx)
        const liTx = parseTranslateX(closest);
        if (liTx !== null && divisor > 0) {
            const idx = Math.round(Math.abs(liTx) / divisor);
            if (idx >= 0) return idx;
        }

        // 2. Track <ul> (or wrapper) shifted via translateX(-Npx)
        const ulTx = parseTranslateX(ul) ?? parseTranslateX(ul.parentElement);
        if (ulTx !== null && ulTx < 0 && divisor > 0) {
            const idx = Math.round(Math.abs(ulTx) / divisor);
            if (idx >= 0) return idx;
        }

        // 3. CSS scroll-snap carousel (common in mobile view)
        const scrollLeft = ul.scrollLeft || ul.parentElement?.scrollLeft || vpEl.scrollLeft || 0;
        if (scrollLeft > 0 && divisor > 0) {
            const idx = Math.round(scrollLeft / divisor);
            if (idx >= 0) return idx;
        }

        // 4. Carousel indicator dots fallback
        const dotIdx = getCarouselDotIndex(container);
        if (dotIdx !== null) return dotIdx;

        const domIdx = slides.indexOf(closest);
        return domIdx >= 0 ? domIdx : 0;
    }

    function getActiveSlideScope(container) {
        const { ul, slides } = getCarouselInfo(container);
        if (!ul || slides.length <= 1) return container;

        const vp = getCarouselViewport(container, ul);
        const vpRect = vp?.getBoundingClientRect() || getMediaPaneRect(container) || container.getBoundingClientRect();
        const vpCenter = (vpRect.left + vpRect.right) / 2;
        let closest = slides[0];
        let minDist = Infinity;
        for (const li of slides) {
            const r = li.getBoundingClientRect();
            if (r.width === 0) continue;
            const dist = Math.abs(((r.left + r.right) / 2) - vpCenter);
            if (dist < minDist) {
                minDist = dist;
                closest = li;
            }
        }
        return closest || container;
    }

    function findMediaInReactFiber(el, targetCode) {
        if (!el) return null;
        // Prefer real post media nodes over <header> avatar images
        const postImgs = getPostImages(el);
        const candidates = [...postImgs, ...el.querySelectorAll('video'), el];
        const fiberSeen = new WeakSet();
        let bestMatch = null;

        for (const node of candidates) {
            if (!node) continue;
            const fiberKey = Object.keys(node).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
            if (!fiberKey) continue;

            let fiber = node[fiberKey];
            let steps = 0;
            while (fiber && steps < 40) {
                const props = fiber.memoizedProps;
                if (props && typeof props === 'object') {
                    // Index shallowly per fiber prop object to avoid traversing the whole page subtree repeatedly
                    indexMediaObject(props, 8, fiberSeen);
                    if (targetCode && mediaByCode.has(targetCode)) {
                        const hit = mediaByCode.get(targetCode);
                        if (hasUsableMedia(hit)) bestMatch = hit;
                    }
                    const direct =
                        props.media ||
                        props.clips_item ||
                        props.item ||
                        props.post ||
                        props.postItem ||
                        props.feedItem ||
                        props.shortcode_media ||
                        props.media_or_ad;
                    if (direct && typeof direct === 'object' && hasUsableMedia(direct)) {
                        if (!targetCode || direct.code === targetCode || direct.shortcode === targetCode) {
                            return direct;
                        }
                        if (!bestMatch) bestMatch = direct;
                    }
                }
                fiber = fiber.return;
                steps++;
            }
        }
        return bestMatch;
    }

    function findStoryTrayInReactFiber(el) {
        if (!el) return null;
        const candidates = [...el.querySelectorAll('video'), ...getPostImages(el), el];
        for (const node of candidates) {
            if (!node) continue;
            const fiberKey = Object.keys(node).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
            if (!fiberKey) continue;
            let fiber = node[fiberKey];
            let steps = 0;
            while (fiber && steps < 60) {
                const props = fiber.memoizedProps;
                if (props && typeof props === 'object') {
                    const tray = props.reel?.items || props.story?.items || props.items;
                    if (Array.isArray(tray) && tray.length > 0 && tray.some(hasUsableMedia)) {
                        return tray;
                    }
                }
                fiber = fiber.return;
                steps++;
            }
        }
        return null;
    }

    function mediaIdFromUrl(url) {
        if (!url || typeof url !== 'string') return null;
        try {
            const u = new URL(url, location.origin);
            const cacheKey = u.searchParams.get('ig_cache_key');
            if (cacheKey) {
                let b64 = cacheKey.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
                while (b64.length % 4) b64 += '=';
                const decoded = atob(b64);
                const num = decoded.match(/\d{10,}/)?.[0];
                if (num) return num;
            }
        } catch (_) { }
        const pathMatch = url.match(/\/(\d{8,})_/);
        return pathMatch?.[1] || null;
    }

    function cdnFilenameFromUrl(url) {
        if (!url || typeof url !== 'string' || url.startsWith('blob:') || url.startsWith('data:')) return null;
        try {
            const pathname = new URL(url, location.origin).pathname;
            const file = pathname.split('/').pop();
            return file && file.includes('.') ? file : null;
        } catch (_) {
            return null;
        }
    }

    function findActiveStoryIndexFromProgressBars(scope, trayLength) {
        if (!scope || trayLength < 2) return -1;
        const candidates = scope.querySelectorAll('div, ul');
        for (const el of candidates) {
            if (el.children.length !== trayLength) continue;
            const r = el.getBoundingClientRect();
            if (r.width < 100 || r.height <= 0 || r.height > 24) continue;
            // Verify children look like horizontal progress segments
            const kids = [...el.children];
            const looksLikeBars = kids.every(k => {
                const kr = k.getBoundingClientRect();
                return kr.width > 0 && kr.height > 0 && kr.height <= 16;
            });
            if (!looksLikeBars) continue;

            const fills = kids.map(k => {
                const inner = k.firstElementChild || k;
                const ir = inner.getBoundingClientRect();
                const kr = k.getBoundingClientRect();
                if (kr.width <= 0) return 0;
                // Check transform translateX / scaleX or rendered width ratio
                const cs = getComputedStyle(inner);
                const t = cs.transform;
                if (t && t !== 'none') {
                    const m = t.match(/matrix\(([^)]+)\)/);
                    if (m) {
                        const parts = m[1].split(',').map(Number);
                        const scaleX = parts[0];
                        const tx = parts[4] || 0;
                        if (!isNaN(scaleX) && scaleX >= 0 && scaleX < 0.999) return scaleX;
                        if (!isNaN(tx) && tx < -1 && kr.width > 0) return Math.max(0, 1 + tx / kr.width);
                    }
                }
                return Math.max(0, Math.min(1, ir.width / kr.width));
            });

            // Active segment is actively animating (0 < fill < 0.99), or first non-full segment
            const animatingIdx = fills.findIndex(f => f > 0.005 && f < 0.99);
            if (animatingIdx !== -1) return animatingIdx;
            const firstIncomplete = fills.findIndex(f => f < 0.99);
            if (firstIncomplete !== -1) return firstIncomplete;
            return trayLength - 1;
        }
        return -1;
    }

    function resolveVisibleStoryItem(tray, container, storyIdFromUrl, storyScope = null) {
        if (!Array.isArray(tray) || !tray.length) return null;
        const scope = storyScope || container?.closest?.('section') || container;

        if (storyIdFromUrl) {
            const byId = tray.find(x => String(x?.pk || x?.id || '').split('_')[0] === String(storyIdFromUrl));
            if (byId) return byId;
        }

        // Match by visible media ID or CDN filename in poster / video / <img> URL (handles Highlights where URL lacks item ID)
        const vid = container?.querySelector('video') || scope?.querySelector('video');
        const domIds = new Set();
        const domFilenames = new Set();
        const collectUrlSignals = (url) => {
            if (!url) return;
            const mid = mediaIdFromUrl(url);
            if (mid) domIds.add(mid);
            const fname = cdnFilenameFromUrl(url);
            if (fname) domFilenames.add(fname);
        };
        if (vid?.poster) collectUrlSignals(vid.poster);
        if (vid?.src && !vid.src.startsWith('blob:')) collectUrlSignals(vid.src);
        const imgs = getPostImages(container);
        const scopeImgs = imgs.length ? imgs : getPostImages(scope);
        for (const img of scopeImgs) {
            collectUrlSignals(img.getAttribute('src') || img.currentSrc);
        }
        if (domIds.size || domFilenames.size) {
            const byDomSignal = tray.find(item => {
                const id = String(item?.pk || item?.id || '').split('_')[0];
                if (id && domIds.has(id)) return true;
                const candImg = pickBestImage(item);
                const candVid = pickBestVideo(item);
                for (const candUrl of [candImg, candVid]) {
                    const candId = mediaIdFromUrl(candUrl);
                    if (candId && domIds.has(candId)) return true;
                    const candFile = cdnFilenameFromUrl(candUrl);
                    if (candFile && domFilenames.has(candFile)) return true;
                }
                return false;
            });
            if (byDomSignal) return byDomSignal;
        }

        // Match by visible <time datetime> within +-5 seconds (search storyScope too, since <time> is in the story header)
        const dt = (container?.querySelector('time[datetime]') || scope?.querySelector('time[datetime]'))?.getAttribute('datetime');
        if (dt) {
            const domSec = Math.floor(new Date(dt).getTime() / 1000);
            if (!isNaN(domSec)) {
                let closest = null;
                let minDelta = Infinity;
                for (const item of tray) {
                    const ts = item?.taken_at_timestamp || item?.taken_at;
                    if (!ts) continue;
                    const itemSec = ts > 1e12 ? Math.floor(ts / 1000) : ts;
                    const delta = Math.abs(itemSec - domSec);
                    if (delta <= 5 && delta < minDelta) {
                        minDelta = delta;
                        closest = item;
                    }
                }
                if (closest) return closest;
            }
        }

        // Match by active React Fiber item on the visible <video>/<img>/container
        const fiberItem = findMediaInReactFiber(container, null);
        if (fiberItem) {
            const fid = String(fiberItem?.pk || fiberItem?.id || '').split('_')[0];
            if (fid) {
                const inTray = tray.find(x => String(x?.pk || x?.id || '').split('_')[0] === fid);
                if (inTray) return inTray;
            }
            if (hasUsableMedia(fiberItem)) return fiberItem;
        }

        // Match by story progress bar segments in storyScope
        const barIdx = findActiveStoryIndexFromProgressBars(scope, tray.length);
        if (barIdx >= 0 && tray[barIdx]) return tray[barIdx];

        return tray[0];
    }

    function getUsernameFromContainer(container, mediaObj) {
        const direct = mediaObj?.user?.username || mediaObj?.owner?.username;
        if (direct) return direct;

        if (container) {
            const headerLinks = container.querySelectorAll('header a[href^="/"], a[href^="/"]');
            for (const a of headerLinks) {
                const href = (a.getAttribute('href') || '').split('?')[0];
                const m = href.match(/^\/([A-Za-z0-9._]+)\/?$/);
                if (m?.[1] && !RESERVED_SEGMENTS.has(m[1].toLowerCase())) {
                    return m[1];
                }
            }
        }
        return 'instagram';
    }

    // -------------------------------------------------------------------------
    // 5. Download, EXIF Injection, New Tab & Date Helpers
    // -------------------------------------------------------------------------
    function getTimestampDate(item, container) {
        const ts = item?.taken_at_timestamp || item?.taken_at;
        let dateObj = ts ? new Date(ts > 1e12 ? ts : ts * 1000) : null;
        if (!dateObj || isNaN(dateObj.getTime())) {
            const dt = container?.querySelector('time[datetime]')?.getAttribute('datetime');
            if (dt) dateObj = new Date(dt);
        }
        return (dateObj && !isNaN(dateObj.getTime())) ? dateObj : null;
    }

    function formatDatePrefix(item, container) {
        const d = getTimestampDate(item, container);
        if (!d) return null;
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function sanitizeFilename(name) {
        return String(name || 'instagram_media')
            .replace(/[\\/:*?"<>|]+/g, '_')
            .replace(/\s+/g, '_')
            .slice(0, 180);
    }

    function triggerBlobDownload(blob, filename) {
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = sanitizeFilename(filename);
        a.rel = 'noopener';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => a.remove(), 2500);
        setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
    }

    function openUrlInNewTab(url) {
        if (!url) return alert('Could not find media URL.');
        console.log('[IG Clean] Opening tab:', url);
        if (typeof GM_openInTab === 'function') {
            GM_openInTab(url, { active: true, insert: true });
        } else {
            window.open(url, '_blank', 'noopener,noreferrer');
        }
    }

    function downloadFile(url, filename) {
        if (!url) return alert('Could not find media URL.');
        const safeName = sanitizeFilename(filename);
        const isImg = /\.(jpe?g|png|webp)$/i.test(safeName);

        const fetchBufferAndSave = () => {
            if (typeof GM_xmlhttpRequest !== 'function') return openUrlInNewTab(url);
            console.log('[IG Clean] Fetching fallback via GM_xmlhttpRequest:', safeName);
            GM_xmlhttpRequest({
                method: 'GET',
                url,
                responseType: 'arraybuffer',
                timeout: isImg ? 30000 : 120000,
                onload: async (res) => {
                    if (res.status >= 400 || !res.response) {
                        console.warn('[IG Clean] GM_xmlhttpRequest HTTP error:', res.status);
                        return openUrlInNewTab(url);
                    }
                    try {
                        let buf = res.response;
                        if (buf instanceof Blob) buf = await buf.arrayBuffer();
                        if (!buf || !buf.byteLength) return openUrlInNewTab(url);
                        const mime = isImg ? 'image/jpeg' : 'video/mp4';
                        console.log('[IG Clean] Saving fallback via blob <a download>:', safeName);
                        triggerBlobDownload(new Blob([buf], { type: mime }), safeName);
                    } catch (err) {
                        console.warn('[IG Clean] Buffer save error:', err);
                        openUrlInNewTab(url);
                    }
                },
                onerror: (err) => {
                    console.warn('[IG Clean] GM_xmlhttpRequest error:', err);
                    openUrlInNewTab(url);
                },
                ontimeout: () => {
                    console.warn('[IG Clean] GM_xmlhttpRequest timeout');
                    openUrlInNewTab(url);
                }
            });
        };

        if (typeof GM_download === 'function') {
            try {
                console.log('[IG Clean] Downloading via GM_download:', safeName);
                GM_download({
                    url,
                    name: safeName,
                    saveAs: false,
                    onerror: (err) => {
                        console.warn('[IG Clean] GM_download failed, trying GM_xmlhttpRequest:', err);
                        fetchBufferAndSave();
                    },
                    ontimeout: () => {
                        console.warn('[IG Clean] GM_download timed out, trying GM_xmlhttpRequest');
                        fetchBufferAndSave();
                    }
                });
                return;
            } catch (err) {
                console.warn('[IG Clean] GM_download threw:', err);
            }
        }
        fetchBufferAndSave();
    }

    // -------------------------------------------------------------------------
    // 6. Modals: Visual Media & Thumbnail Picker + Story Tagged Profiles
    // -------------------------------------------------------------------------
    function closeModals() {
        document.querySelectorAll('.ig-clean-modal-backdrop').forEach(m => {
            if (typeof m._igCleanup === 'function') m._igCleanup();
            m.remove();
        });
    }

    function getCleanShareUrl(rawUrl) {
        try {
            const u = new URL(rawUrl || location.href);
            ['igsh', 'igshid', 'utm_source', 'utm_medium', 'utm_campaign'].forEach(p => u.searchParams.delete(p));
            return u.toString();
        } catch (_) {
            return rawUrl || location.href;
        }
    }

    function openShareQrModal(rawUrl) {
        const cleanUrl = getCleanShareUrl(rawUrl);
        closeModals();
        const backdrop = document.createElement('div');
        backdrop.className = 'ig-clean-modal-backdrop';
        const qrSrc = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(cleanUrl)}`;
        backdrop.innerHTML = `
            <div class="ig-clean-modal" style="max-width:360px;width:90vw;text-align:center;">
                <div class="ig-clean-modal-header">
                    <span>🔗 Clean Link & QR Code</span>
                    <button type="button" class="ig-clean-modal-close" aria-label="Close">&times;</button>
                </div>
                <div style="padding:16px;display:flex;flex-direction:column;align-items:center;gap:12px;">
                    <img src="${qrSrc}" alt="QR Code" style="width:180px;height:180px;border-radius:10px;background:#fff;padding:8px;" />
                    <input type="text" readonly value="${cleanUrl}" style="width:100%;padding:6px 8px;border-radius:6px;border:1px solid rgba(255,255,255,0.18);background:rgba(0,0,0,0.25);color:inherit;font-size:12px;" />
                    <button type="button" class="ig-clean-modal-btn primary ig-copy-clean-url">Copy Clean Link</button>
                </div>
            </div>
        `;
        backdrop.querySelector('.ig-copy-clean-url').onclick = async (e) => {
            try {
                await navigator.clipboard.writeText(cleanUrl);
                e.target.textContent = 'Copied!';
                setTimeout(() => { e.target.textContent = 'Copy Clean Link'; }, 1200);
            } catch (_) { }
        };
        backdrop.querySelector('.ig-clean-modal-close').onclick = () => backdrop.remove();
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) backdrop.remove(); });
        document.body.appendChild(backdrop);
    }

    async function downloadAudioOnly(videoUrl, baseName) {
        if (!videoUrl) return;
        try {
            const resp = await fetch(videoUrl);
            const blob = await resp.blob();
            const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            const buf = await audioCtx.decodeAudioData(await blob.arrayBuffer());
            const dest = audioCtx.createMediaStreamDestination();
            const src = audioCtx.createBufferSource();
            src.buffer = buf;
            src.connect(dest);
            const rec = new MediaRecorder(dest.stream);
            const chunks = [];
            rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
            rec.onstop = () => {
                const out = new Blob(chunks, { type: 'audio/webm' });
                triggerBlobDownload(out, `${baseName || 'ig_audio'}.webm`);
                audioCtx.close().catch(() => { });
            };
            rec.start();
            src.start(0);
            src.onended = () => rec.stop();
        } catch (_) {
            // Fallback: download the raw video/audio container as .m4a
            downloadFile(videoUrl, `${baseName || 'ig_audio'}.m4a`);
        }
    }

    function openPickerModal(titleText, entries) {
        closeModals();

        const backdrop = document.createElement('div');
        backdrop.className = 'ig-clean-modal-backdrop';
        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) closeModals();
        });

        const modal = document.createElement('div');
        modal.className = 'ig-clean-modal';

        const header = document.createElement('div');
        header.className = 'ig-clean-modal-header';
        const titleSpan = document.createElement('span');
        titleSpan.textContent = `${titleText} (${entries.length})`;
        header.appendChild(titleSpan);

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'ig-clean-modal-close';
        closeBtn.textContent = '✕';
        closeBtn.addEventListener('click', closeModals);
        header.appendChild(closeBtn);

        const actions = document.createElement('div');
        actions.className = 'ig-clean-modal-actions';

        const selectAllLabel = document.createElement('label');
        selectAllLabel.className = 'ig-clean-select-all';
        const selectAllCb = document.createElement('input');
        selectAllCb.type = 'checkbox';
        selectAllCb.checked = true;
        selectAllLabel.appendChild(selectAllCb);
        selectAllLabel.appendChild(document.createTextNode(' Select All'));

        const dlSelectedBtn = document.createElement('button');
        dlSelectedBtn.type = 'button';
        dlSelectedBtn.className = 'ig-clean-modal-btn primary';
        dlSelectedBtn.textContent = 'Download Selected';

        const dlAllBtn = document.createElement('button');
        dlAllBtn.type = 'button';
        dlAllBtn.className = 'ig-clean-modal-btn';
        dlAllBtn.textContent = 'Download All';

        const dlZipBtn = document.createElement('button');
        dlZipBtn.type = 'button';
        dlZipBtn.className = 'ig-clean-modal-btn';
        dlZipBtn.textContent = '📦 Download .zip';
        dlZipBtn.title = 'Bundle selected (or all) items into a single .zip file';

        const compareBtn = document.createElement('button');
        compareBtn.type = 'button';
        compareBtn.className = 'ig-clean-modal-btn';
        compareBtn.textContent = 'Compare (2-3)';
        compareBtn.addEventListener('click', () => {
            const picked = [];
            grid.querySelectorAll('.ig-clean-card').forEach((card, i) => {
                if (card.querySelector('input[type="checkbox"]')?.checked && entries[i]) {
                    picked.push({ url: entries[i].previewUrl || entries[i].url, label: entries[i].label || `Item ${i + 1}`, filename: entries[i].filename });
                }
            });
            if (picked.length < 2) return alert('Select at least 2 items to compare side-by-side.');
            openCompareModal(picked);
        });

        const qrBtn = document.createElement('button');
        qrBtn.type = 'button';
        qrBtn.className = 'ig-clean-modal-btn';
        qrBtn.textContent = '🔗 QR / Clean Link';
        qrBtn.addEventListener('click', () => openShareQrModal(location.href));

        const filterBar = document.createElement('div');
        filterBar.style.cssText = 'display:flex;gap:6px;padding:6px 14px 0;flex-wrap:wrap;';
        ['All', 'Photos', 'Videos'].forEach(f => {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'ig-clean-modal-btn';
            chip.style.cssText = 'padding:3px 10px;font-size:11px;';
            chip.textContent = f;
            chip.addEventListener('click', () => {
                grid.querySelectorAll('.ig-clean-card').forEach((card, i) => {
                    const ent = entries[i];
                    if (!ent) return;
                    const isVid = Boolean(ent.isVideo || (ent.filename && ent.filename.endsWith('.mp4')));
                    const show = f === 'All' || (f === 'Videos' && isVid) || (f === 'Photos' && !isVid);
                    card.style.display = show ? '' : 'none';
                });
            });
            filterBar.appendChild(chip);
        });

        const dlAllVideosBtn = document.createElement('button');
        dlAllVideosBtn.type = 'button';
        dlAllVideosBtn.className = 'ig-clean-modal-btn';
        dlAllVideosBtn.textContent = 'Save All Videos';

        const dlAllThumbsBtn = document.createElement('button');
        dlAllThumbsBtn.type = 'button';
        dlAllThumbsBtn.className = 'ig-clean-modal-btn';
        dlAllThumbsBtn.textContent = 'Save All Thumbnails';

        actions.appendChild(selectAllLabel);
        actions.appendChild(dlSelectedBtn);
        actions.appendChild(dlAllBtn);
        if (entries.length > 1) actions.appendChild(dlZipBtn);
        if (entries.some(e => e.isVideo)) actions.appendChild(dlAllVideosBtn);
        if (entries.some(e => e.thumbUrl)) actions.appendChild(dlAllThumbsBtn);
        actions.appendChild(compareBtn);
        actions.appendChild(qrBtn);
        if (entries.some(e => e.isVideo)) {
            const audioBtn = document.createElement('button');
            audioBtn.type = 'button';
            audioBtn.className = 'ig-clean-modal-btn';
            audioBtn.textContent = '🎵 Audio Only';
            audioBtn.addEventListener('click', () => {
                const firstVid = entries.find(e => e.isVideo && e.url);
                if (firstVid) downloadAudioOnly(firstVid.url, firstVid.filename?.replace(/\.[^.]+$/, '') || 'ig_audio');
            });
            actions.appendChild(audioBtn);
        }

        const grid = document.createElement('div');
        grid.className = 'ig-clean-modal-grid';

        const checkboxes = [];
        const cards = [];
        const syncSelectionUI = () => {
            let selectedCount = 0;
            checkboxes.forEach((c, i) => {
                const checked = !!c.checked;
                if (checked) selectedCount++;
                cards[i]?.classList.toggle('is-selected', checked);
            });
            selectAllCb.checked = checkboxes.length > 0 && selectedCount === checkboxes.length;
            dlSelectedBtn.textContent = `Download Selected (${selectedCount})`;
            dlSelectedBtn.disabled = selectedCount === 0;
        };

        entries.forEach((entry, idx) => {
            const card = document.createElement('div');
            card.className = 'ig-clean-card is-selected';
            cards.push(card);

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.className = 'ig-clean-card-cb';
            cb.checked = true;
            cb.addEventListener('change', syncSelectionUI);
            checkboxes.push(cb);

            const thumbWrap = document.createElement('div');
            thumbWrap.className = 'ig-clean-card-thumb';
            const img = document.createElement('img');
            img.src = entry.previewUrl || entry.thumbUrl || entry.url;
            img.loading = 'lazy';
            thumbWrap.appendChild(img);

            const badge = document.createElement('span');
            badge.className = 'ig-clean-card-badge';
            const typeTag = entry.isVideo ? 'MP4' : (entry.isThumb ? 'THUMB' : 'JPG');
            badge.textContent = entry.dims ? `${entry.dims} · ${typeTag}` : (entry.label || `${idx + 1} · ${typeTag}`);
            thumbWrap.appendChild(badge);

            thumbWrap.addEventListener('click', () => {
                cb.checked = !cb.checked;
                syncSelectionUI();
            });

            const cardFooter = document.createElement('div');
            cardFooter.className = 'ig-clean-card-footer';

            const dlOne = document.createElement('button');
            dlOne.type = 'button';
            dlOne.title = 'Save Highest Quality';
            dlOne.textContent = '↓ Save';
            dlOne.addEventListener('click', () => downloadFile(entry.url, entry.filename));

            const openOne = document.createElement('button');
            openOne.type = 'button';
            openOne.title = 'Open in New Tab';
            openOne.textContent = '↗ Tab';
            openOne.addEventListener('click', () => openUrlInNewTab(entry.url));

            cardFooter.appendChild(dlOne);
            cardFooter.appendChild(openOne);

            if (entry.isVideo && entry.thumbUrl) {
                const dlThumb = document.createElement('button');
                dlThumb.type = 'button';
                dlThumb.title = 'Save Video Thumbnail';
                dlThumb.textContent = '🖼';
                dlThumb.addEventListener('click', () => {
                    const fallbackThumbName = `${entry.filename.replace(/\.(mp4|jpe?g)$/i, '')}_thumb.jpg`;
                    downloadFile(entry.thumbUrl, entry.thumbFilename || fallbackThumbName);
                });

                const viewThumb = document.createElement('button');
                viewThumb.type = 'button';
                viewThumb.title = 'Preview Video Thumbnail in New Tab';
                viewThumb.textContent = '👁';
                viewThumb.addEventListener('click', () => openUrlInNewTab(entry.thumbUrl));

                cardFooter.appendChild(dlThumb);
                cardFooter.appendChild(viewThumb);
            }

            card.appendChild(cb);
            card.appendChild(thumbWrap);
            card.appendChild(cardFooter);
            grid.appendChild(card);
        });

        syncSelectionUI();

        selectAllCb.addEventListener('change', () => {
            checkboxes.forEach(c => { c.checked = selectAllCb.checked; });
            syncSelectionUI();
        });

        const batchSave = (list) => {
            list.forEach((entry, i) => {
                setTimeout(() => downloadFile(entry.url, entry.filename), i * 450);
            });
            closeModals();
        };

        dlSelectedBtn.addEventListener('click', () => {
            const chosen = entries.filter((_, i) => checkboxes[i].checked);
            if (!chosen.length) return alert('Select at least one item.');
            batchSave(chosen);
        });
        dlAllBtn.addEventListener('click', () => batchSave(entries));
        dlZipBtn.addEventListener('click', async () => {
            const chosen = entries.filter((_, i) => checkboxes[i].checked);
            const targetList = chosen.length ? chosen : entries;
            if (!targetList.length) return;
            const zipBase = (title || 'ig_clean_bundle').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'ig_clean_bundle';
            await downloadEntriesAsZip(targetList, `${zipBase}.zip`, dlZipBtn);
        });
        dlAllVideosBtn.addEventListener('click', () => {
            const videoEntries = entries.filter(e => e.isVideo);
            if (!videoEntries.length) return alert('No videos found.');
            batchSave(videoEntries);
        });
        dlAllThumbsBtn.addEventListener('click', () => {
            const thumbEntries = entries
                .filter(e => e.thumbUrl || !e.isVideo)
                .map(e => ({
                    url: e.thumbUrl || e.url,
                    filename: e.isVideo ? (e.thumbFilename || `${e.filename.replace(/\.(mp4|jpe?g)$/i, '')}_thumb.jpg`) : e.filename
                }));
            if (!thumbEntries.length) return alert('No thumbnails found.');
            batchSave(thumbEntries);
        });

        modal.appendChild(header);
        modal.appendChild(actions);
        modal.appendChild(filterBar);
        modal.appendChild(grid);
        backdrop.appendChild(modal);
        document.body.appendChild(backdrop);
    }

    function extractTaggedProfilesFromItem(item) {
        const found = new Set();
        const scan = (obj, depth = 0) => {
            if (!obj || typeof obj !== 'object' || depth > 8) return;
            if (obj.user?.username) found.add(obj.user.username);
            if (obj.username && (obj.full_name !== undefined || obj.pk || obj.id)) found.add(obj.username);
            if (Array.isArray(obj)) {
                obj.forEach(x => scan(x, depth + 1));
            } else {
                for (const k of Object.keys(obj)) {
                    if (k === 'image_versions2' || k === 'video_versions') continue;
                    if (typeof obj[k] === 'object') scan(obj[k], depth + 1);
                }
            }
        };

        if (item) {
            const owner = item.user?.username || item.owner?.username;
            scan(item.reel_mentions);
            scan(item.story_bloks_stickers);
            scan(item.story_feed_media);
            scan(item.story_app_stickers);
            scan(item.usertags);
            if (owner) found.delete(owner);
        }
        return [...found];
    }

    function openTaggedProfilesModal(usernames) {
        closeModals();

        const backdrop = document.createElement('div');
        backdrop.className = 'ig-clean-modal-backdrop';
        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) closeModals();
        });

        const modal = document.createElement('div');
        modal.className = 'ig-clean-modal ig-clean-modal-sm';

        const header = document.createElement('div');
        header.className = 'ig-clean-modal-header';
        const titleSpan = document.createElement('span');
        titleSpan.textContent = `Tagged Profiles (${usernames.length})`;
        header.appendChild(titleSpan);

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'ig-clean-modal-close';
        closeBtn.textContent = '✕';
        closeBtn.addEventListener('click', closeModals);
        header.appendChild(closeBtn);

        const list = document.createElement('div');
        list.className = 'ig-clean-tag-list';

        if (!usernames.length) {
            list.innerHTML = '<div class="ig-clean-empty">No tagged profiles found in this story.</div>';
        } else {
            usernames.forEach(u => {
                const a = document.createElement('a');
                a.href = `https://www.instagram.com/${encodeURIComponent(u)}/`;
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
                a.className = 'ig-clean-tag-item';
                a.textContent = `@${u}`;
                list.appendChild(a);
            });
        }

        modal.appendChild(header);
        modal.appendChild(list);
        backdrop.appendChild(modal);
        document.body.appendChild(backdrop);
    }

    // -------------------------------------------------------------------------
    // 7. Action Handlers (Stories, Highlights, Posts, Reels, Avatars)
    // -------------------------------------------------------------------------
    async function handleAvatarAction(headerImg, openInTab = false, triggerBtn = null) {
        triggerBtn?.classList.add('is-loading');
        try {
            scanEmbeddedScripts();
            const username = location.pathname.split('/').filter(Boolean)[0] || 'profile';
            let user = userByName.get(username.toLowerCase());
            let url = pickBestAvatar(user);

            if (!user?.hd_profile_pic_url_info?.url) {
                const fetched = await fetchUserProfileSmart(username);
                url = pickBestAvatar(fetched) || url;
            }

            const finalUrl = url || headerImg?.src;
            if (openInTab) return openUrlInNewTab(finalUrl);
            downloadFile(finalUrl, `${username}_avatar.jpg`);
        } finally {
            triggerBtn?.classList.remove('is-loading');
        }
    }

    function buildStoryPickerEntries(items, container) {
        return items.map((sItem, idx) => {
            const uname = getUsernameFromContainer(container, sItem);
            const dateStr = formatDatePrefix(sItem, container);
            const sid = sItem.pk || sItem.id || (idx + 1);
            const prefix = [uname, dateStr, 'story', sid].filter(Boolean).join('_');
            const vUrl = pickBestVideo(sItem);
            const iUrl = pickBestImage(sItem);
            return {
                isVideo: !!vUrl,
                url: vUrl || iUrl,
                thumbUrl: iUrl,
                previewUrl: iUrl || vUrl,
                dims: getMediaDimensions(sItem, !!vUrl),
                filename: `${prefix}.${vUrl ? 'mp4' : 'jpg'}`,
                thumbFilename: `${prefix}_thumb.jpg`
            };
        }).filter(e => e.url);
    }

    function buildDomFallbackUrls(container) {
        const activeScope = getActiveSlideScope(container);
        const video = activeScope.querySelector('video') || container.querySelector('video');
        const imgs = getPostImages(activeScope);
        const allImgs = imgs.length ? imgs : getPostImages(container);

        // Pick largest srcset candidate if available
        const pickImgSrc = (img) => {
            if (!img) return null;
            const srcset = img.getAttribute('srcset');
            if (srcset) {
                const parts = srcset.split(',').map(s => s.trim().split(/\s+/));
                parts.sort((a, b) => parseInt(b[1] || '0', 10) - parseInt(a[1] || '0', 10));
                if (parts[0]?.[0]) return parts[0][0];
            }
            return img.currentSrc || img.getAttribute('src') || null;
        };

        const bestImgUrl = pickImgSrc(allImgs[0]) || video?.poster || null;
        const videoSrc = (video?.src && !video.src.startsWith('blob:')) ? video.src : null;
        return { video, imgs: allImgs, bestImgUrl, videoSrc, thumbUrl: video?.poster || bestImgUrl };
    }

    const CRC32_TABLE = (() => {
        const tbl = new Uint32Array(256);
        for (let i = 0; i < 256; i++) {
            let c = i;
            for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
            tbl[i] = c >>> 0;
        }
        return tbl;
    })();

    function crc32Bytes(bytes) {
        let crc = 0xffffffff;
        for (let i = 0; i < bytes.length; i++) {
            crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
        }
        return (crc ^ 0xffffffff) >>> 0;
    }

    function buildZipBlob(files) {
        const enc = new TextEncoder();
        const localParts = [];
        const centralParts = [];
        let offset = 0;
        const now = new Date();
        const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
        const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;

        for (const f of files) {
            const nameBytes = enc.encode(f.name);
            const data = f.bytes;
            const crc = crc32Bytes(data);

            const lfh = new ArrayBuffer(30 + nameBytes.length);
            const lv = new DataView(lfh);
            lv.setUint32(0, 0x04034b50, true);
            lv.setUint16(4, 20, true);
            lv.setUint16(6, 0x0800, true);
            lv.setUint16(8, 0, true);
            lv.setUint16(10, dosTime, true);
            lv.setUint16(12, dosDate, true);
            lv.setUint32(14, crc, true);
            lv.setUint32(18, data.length, true);
            lv.setUint32(22, data.length, true);
            lv.setUint16(26, nameBytes.length, true);
            lv.setUint16(28, 0, true);
            new Uint8Array(lfh, 30).set(nameBytes);

            localParts.push(new Uint8Array(lfh), data);

            const cdh = new ArrayBuffer(46 + nameBytes.length);
            const cv = new DataView(cdh);
            cv.setUint32(0, 0x02014b50, true);
            cv.setUint16(4, 20, true);
            cv.setUint16(6, 20, true);
            cv.setUint16(8, 0x0800, true);
            cv.setUint16(10, 0, true);
            cv.setUint16(12, dosTime, true);
            cv.setUint16(14, dosDate, true);
            cv.setUint32(16, crc, true);
            cv.setUint32(20, data.length, true);
            cv.setUint32(24, data.length, true);
            cv.setUint16(28, nameBytes.length, true);
            cv.setUint16(30, 0, true);
            cv.setUint16(32, 0, true);
            cv.setUint16(34, 0, true);
            cv.setUint16(36, 0, true);
            cv.setUint32(38, 0, true);
            cv.setUint32(42, offset, true);
            new Uint8Array(cdh, 46).set(nameBytes);

            centralParts.push(new Uint8Array(cdh));
            offset += 30 + nameBytes.length + data.length;
        }

        const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
        const eocd = new ArrayBuffer(22);
        const ev = new DataView(eocd);
        ev.setUint32(0, 0x06054b50, true);
        ev.setUint16(4, 0, true);
        ev.setUint16(6, 0, true);
        ev.setUint16(8, files.length, true);
        ev.setUint16(10, files.length, true);
        ev.setUint32(12, centralSize, true);
        ev.setUint32(16, offset, true);
        ev.setUint16(20, 0, true);

        return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], { type: 'application/zip' });
    }

    async function fetchBytesForZip(url) {
        try {
            const res = await fetch(url);
            if (res.ok) return new Uint8Array(await res.arrayBuffer());
        } catch (_) { }
        if (typeof GM_xmlhttpRequest === 'function') {
            return await new Promise((resolve, reject) => {
                GM_xmlhttpRequest({
                    method: 'GET',
                    url,
                    responseType: 'arraybuffer',
                    onload: (resp) => {
                        if (resp.status >= 200 && resp.status < 300 && resp.response) {
                            resolve(new Uint8Array(resp.response));
                        } else {
                            reject(new Error(`HTTP ${resp.status}`));
                        }
                    },
                    onerror: () => reject(new Error('Network error'))
                });
            });
        }
        throw new Error('Could not fetch file for ZIP');
    }

    async function downloadEntriesAsZip(entries, zipFilename, btn) {
        const origText = btn?.textContent || '📦 Download .zip';
        if (btn) btn.disabled = true;
        try {
            const files = [];
            const usedNames = new Set();
            for (let i = 0; i < entries.length; i++) {
                const entry = entries[i];
                if (btn) btn.textContent = `Zipping ${i + 1}/${entries.length}...`;
                try {
                    const bytes = await fetchBytesForZip(entry.url);
                    let name = entry.filename || `item_${i + 1}.${entry.isVideo ? 'mp4' : 'jpg'}`;
                    if (usedNames.has(name)) {
                        const dot = name.lastIndexOf('.');
                        name = dot > 0 ? `${name.slice(0, dot)}_${i + 1}${name.slice(dot)}` : `${name}_${i + 1}`;
                    }
                    usedNames.add(name);
                    files.push({ name, bytes });
                } catch (err) {
                    console.warn('[IG Clean] ZIP skip:', entry.url, err);
                }
            }
            if (!files.length) return alert('Could not fetch any media files for ZIP.');
            const zipBlob = buildZipBlob(files);
            const blobUrl = URL.createObjectURL(zipBlob);
            const a = document.createElement('a');
            a.href = blobUrl;
            a.download = zipFilename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
            closeModals();
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = origText;
            }
        }
    }

    function openZoomLightbox(url, isVideo, filename) {
        if (!url) return;
        closeModals();
        const backdrop = document.createElement('div');
        backdrop.className = 'ig-clean-modal-backdrop ig-clean-zoom-backdrop';
        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) closeModals();
        });

        const bar = document.createElement('div');
        bar.className = 'ig-clean-zoom-bar';

        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'ig-clean-modal-btn primary';
        dlBtn.textContent = '↓ Download';
        dlBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            downloadFile(url, filename || `ig_clean_${Date.now()}.${isVideo ? 'mp4' : 'jpg'}`);
        });

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'ig-clean-modal-btn';
        closeBtn.textContent = '✕';
        closeBtn.title = 'Close (Esc)';
        closeBtn.addEventListener('click', closeModals);

        bar.append(dlBtn, closeBtn);
        backdrop.appendChild(bar);

        if (isVideo) {
            const vid = document.createElement('video');
            vid.className = 'ig-clean-zoom-media';
            vid.src = url;
            vid.controls = true;
            vid.autoplay = true;
            vid.loop = true;
            vid.playsInline = true;
            vid.volume = Math.min(1, Math.max(0, savedVolume));
            vid.playbackRate = savedSpeed || 1;
            vid.addEventListener('click', (e) => e.stopPropagation());
            backdrop.appendChild(vid);
        } else {
            const stage = document.createElement('div');
            stage.className = 'ig-clean-zoom-stage';
            const img = document.createElement('img');
            img.className = 'ig-clean-zoom-img';
            img.src = url;
            img.draggable = false;
            let zoomed = false;
            let dragging = false;
            let moved = false;
            let startX = 0, startY = 0, panX = 0, panY = 0;

            const applyTransform = () => {
                img.style.transform = zoomed ? `translate(${panX}px, ${panY}px)` : '';
            };

            img.addEventListener('mousedown', (e) => {
                if (!zoomed || e.button !== 0) return;
                dragging = true;
                moved = false;
                startX = e.clientX - panX;
                startY = e.clientY - panY;
                img.style.cursor = 'grabbing';
            });
            const onWinMove = (e) => {
                if (!dragging) return;
                moved = true;
                panX = e.clientX - startX;
                panY = e.clientY - startY;
                applyTransform();
            };
            const onWinUp = () => {
                if (!dragging) return;
                dragging = false;
                img.style.cursor = zoomed ? 'grab' : 'zoom-in';
            };
            window.addEventListener('mousemove', onWinMove);
            window.addEventListener('mouseup', onWinUp);
            backdrop._igCleanup = () => {
                window.removeEventListener('mousemove', onWinMove);
                window.removeEventListener('mouseup', onWinUp);
            };
            img.addEventListener('click', (e) => {
                e.stopPropagation();
                if (moved) { moved = false; return; }
                zoomed = !zoomed;
                panX = 0;
                panY = 0;
                img.classList.toggle('is-100', zoomed);
                img.style.cursor = zoomed ? 'grab' : 'zoom-in';
                applyTransform();
            });
            stage.addEventListener('click', (e) => {
                if (e.target === stage) closeModals();
            });
            stage.appendChild(img);
            backdrop.appendChild(stage);
        }

        document.body.appendChild(backdrop);
    }

    function dispatchResolvedUrls({ videoUrl, imageUrl, mode, baseName }) {
        if (mode === 'zoom') return openZoomLightbox(videoUrl || imageUrl, Boolean(videoUrl), `${baseName}.${videoUrl ? 'mp4' : 'jpg'}`);
        if (mode === 'thumb_newtab') return openUrlInNewTab(imageUrl);
        if (mode === 'newtab') return openUrlInNewTab(videoUrl || imageUrl);
        if (mode === 'thumb') return downloadFile(imageUrl, `${baseName}_thumb.jpg`);
        if (videoUrl) return downloadFile(videoUrl, `${baseName}.mp4`);
        return downloadFile(imageUrl, `${baseName}.jpg`);
    }

    async function handleStoryAction(container, mode) {
        const isNewTab = (mode === 'newtab');
        const isThumbNewTab = (mode === 'thumb_newtab');
        const hlMatch = location.pathname.match(/\/stories\/highlights\/(\d+)/);
        const stMatch = location.pathname.match(/\/stories\/([^/]+)\/(\d+)/);
        const stUserMatch = location.pathname.match(/\/stories\/([^/]+)/);
        const highlightId = hlMatch?.[1] ? `highlight:${hlMatch[1]}` : null;
        const storyUserFromUrl = (!highlightId && stUserMatch?.[1] && stUserMatch[1] !== 'highlights') ? stUserMatch[1] : (stMatch?.[1] || null);
        const storyId = stMatch?.[2] || null;
        const trayKey = highlightId || (storyUserFromUrl ? storyUserFromUrl.toLowerCase() : null);

        const enrichTray = (arr) => (arr || []).map(x => {
            const id = x?.pk ? String(x.pk) : (x?.id ? String(x.id).split('_')[0] : null);
            return (id && mediaById.get(id) && hasUsableMedia(mediaById.get(id))) ? mediaById.get(id) : x;
        }).filter(hasUsableMedia);

        let tray = enrichTray((trayKey ? storyTrays.get(trayKey) : null) || findStoryTrayInReactFiber(container));
        const hasDomVideo = !!container.querySelector('video');
        const isThumbMode = (mode === 'thumb' || isThumbNewTab);
        const needsTrayFetch =
            !tray.length ||
            (isThumbMode && !tray.some(i => pickBestImage(i))) ||
            (hasDomVideo && !isThumbMode && !tray.some(i => pickBestVideo(i)));

        if (needsTrayFetch && (highlightId || storyUserFromUrl)) {
            const fetchedTray = await fetchStoryTraySmart(highlightId || storyUserFromUrl);
            if (fetchedTray?.length) {
                indexMediaObject({ id: highlightId || storyUserFromUrl, items: fetchedTray });
                tray = enrichTray(fetchedTray);
            }
        }

        const storyScope = container.closest?.('section') || container;
        if (mode === 'all') {
            if (!tray.length) return alert('Could not find story/highlight tray items.');
            return openPickerModal('Story / Highlight Picker', buildStoryPickerEntries(tray, storyScope));
        }

        let item = (storyId && mediaById.get(storyId)) ? mediaById.get(storyId) : null;
        if (!hasUsableMedia(item)) item = resolveVisibleStoryItem(tray, container, storyId, storyScope);
        if (!hasUsableMedia(item)) item = findMediaInReactFiber(container, null);

        if (mode === 'tagged') {
            return openTaggedProfilesModal(extractTaggedProfilesFromItem(item));
        }

        if (
            !hasUsableMedia(item) ||
            (isThumbMode && !pickBestImage(item)) ||
            (hasDomVideo && !isThumbMode && !pickBestVideo(item))
        ) {
            const { videoSrc, bestImgUrl, thumbUrl } = buildDomFallbackUrls(container);
            const fallbackThumb = thumbUrl || bestImgUrl;
            const fallbackMedia = videoSrc || bestImgUrl;
            if (isThumbNewTab) return openUrlInNewTab(fallbackThumb);
            if (isNewTab) return openUrlInNewTab(fallbackMedia);
            if (mode === 'thumb') return downloadFile(fallbackThumb, `story_${storyId || Date.now()}_thumb.jpg`);
            if (videoSrc) return downloadFile(videoSrc, `story_${storyId || Date.now()}.mp4`);
            return downloadFile(bestImgUrl, `story_${storyId || Date.now()}.jpg`);
        }

        const username = (storyUserFromUrl && storyUserFromUrl !== 'highlights')
            ? storyUserFromUrl
            : getUsernameFromContainer(storyScope, item);
        const dateStr = formatDatePrefix(item, storyScope);
        const sid = storyId || item.pk || 'item';
        const prefix = [username, dateStr, 'story', sid].filter(Boolean).join('_');

        return dispatchResolvedUrls({
            videoUrl: pickBestVideo(item),
            imageUrl: pickBestImage(item),
            mode,
            baseName: prefix
        });
    }

    async function captureVideoFrame(container, previewOnly = false) {
        const activeScope = getActiveSlideScope(container);
        const cRect = container.getBoundingClientRect();
        const pickVideo = (root) => {
            let best = null;
            let bestArea = -1;
            for (const v of root.querySelectorAll('video')) {
                if (v.readyState < 2 || !v.videoWidth || !v.videoHeight) continue;
                const r = v.getBoundingClientRect();
                const ix = Math.max(0, Math.min(r.right, cRect.right) - Math.max(r.left, cRect.left));
                const iy = Math.max(0, Math.min(r.bottom, cRect.bottom) - Math.max(r.top, cRect.top));
                const area = ix * iy;
                if (area > bestArea) {
                    bestArea = area;
                    best = v;
                }
            }
            return best;
        };

        const video = pickVideo(activeScope) || pickVideo(container);
        if (!video) return alert('No playable video found to capture.');

        const canvasToPngBlob = (vid) => new Promise((resolve, reject) => {
            try {
                const canvas = document.createElement('canvas');
                canvas.width = vid.videoWidth;
                canvas.height = vid.videoHeight;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
                canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Empty canvas blob'))), 'image/png');
            } catch (err) {
                reject(err);
            }
        });

        let blob = null;
        try {
            blob = await canvasToPngBlob(video);
        } catch (err) {
            const src = video.currentSrc || video.src;
            if (!src || src.startsWith('blob:') || typeof GM_xmlhttpRequest !== 'function') {
                return alert(`Could not capture frame: ${err.message || err}`);
            }
            // Fallback for direct cross-origin video URLs that taint the canvas
            blob = await new Promise((resolve, reject) => {
                GM_xmlhttpRequest({
                    method: 'GET',
                    url: src,
                    responseType: 'blob',
                    timeout: 60000,
                    onload: (res) => {
                        if (res.status >= 400 || !res.response) return reject(new Error(`HTTP ${res.status}`));
                        const objUrl = URL.createObjectURL(res.response);
                        const tempVid = document.createElement('video');
                        tempVid.muted = true;
                        tempVid.playsInline = true;
                        tempVid.preload = 'auto';
                        tempVid.src = objUrl;
                        const cleanup = () => URL.revokeObjectURL(objUrl);
                        tempVid.addEventListener('loadeddata', () => {
                            tempVid.currentTime = Math.min(video.currentTime || 0, tempVid.duration || 0);
                        }, { once: true });
                        tempVid.addEventListener('seeked', async () => {
                            try {
                                const b = await canvasToPngBlob(tempVid);
                                cleanup();
                                resolve(b);
                            } catch (e) {
                                cleanup();
                                reject(e);
                            }
                        }, { once: true });
                        tempVid.addEventListener('error', () => {
                            cleanup();
                            reject(new Error('Temp video load failed'));
                        }, { once: true });
                    },
                    onerror: () => reject(new Error('Video fetch failed')),
                    ontimeout: () => reject(new Error('Video fetch timed out'))
                });
            }).catch((e) => {
                alert(`Could not capture frame: ${e.message || e}`);
                return null;
            });
        }

        if (!blob) return;
        if (previewOnly) {
            const blobUrl = URL.createObjectURL(blob);
            openUrlInNewTab(blobUrl);
            setTimeout(() => URL.revokeObjectURL(blobUrl), 120000);
            return;
        }
        const shortcode = getShortcodeFromContainer(container);
        const media = shortcode ? mediaByCode.get(shortcode) : null;
        const username = getUsernameFromContainer(container, media)
            || location.pathname.match(/\/stories\/([^/]+)/)?.[1]
            || 'instagram';
        const timeTag = `t${(Math.round((video.currentTime || 0) * 10) / 10).toFixed(1)}s`;
        const filename = `${[username, shortcode || Date.now(), timeTag, 'frame'].filter(Boolean).join('_')}.png`;
        triggerBlobDownload(blob, filename);
    }

    function computeLaplacianSharpness(ctx, w, h, useSkinBoost = false, returnDetails = false) {
        const data = ctx.getImageData(0, 0, w, h).data;
        const gray = new Float32Array(w * h);
        let lumSum = 0;
        let skinScore = 0;
        let facePixels = 0;
        const midYStart = Math.floor(h * 0.25);
        for (let i = 0, p = 0; i < data.length; i += 4, p++) {
            const r = data[i], g = data[i + 1], b = data[i + 2];
            const lum = 0.299 * r + 0.587 * g + 0.114 * b;
            gray[p] = lum;
            lumSum += lum;
            if (useSkinBoost && lum > 40) {
                const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
                const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
                if (cb >= 82 && cb <= 118 && cr >= 138 && cr <= 173 && (cr - cb) >= 16) {
                    const y = Math.floor(p / w);
                    const x = p % w;
                    const inCenterTorso = y >= h * 0.22 && y <= h * 0.58 && x >= w * 0.22 && x <= w * 0.78;
                    const inLowerBody = y > h * 0.58 && y <= h * 0.95 && x >= w * 0.18 && x <= w * 0.82;
                    skinScore += inCenterTorso ? 3.0 : (inLowerBody ? 2.2 : 0.5);
                    if (y >= h * 0.08 && y <= h * 0.45 && x >= w * 0.25 && x <= w * 0.75) facePixels++;
                }
            }
        }
        const meanLum = lumSum / (w * h);
        if (meanLum < 10) return returnDetails ? { score: 0, faceScore: 0, pureSharp: 0 } : 0; // Skip near-black transition frames
        let lapSum = 0, lapSqSum = 0, count = 0;
        for (let y = 1; y < h - 1; y++) {
            for (let x = 1; x < w - 1; x++) {
                const idx = y * w + x;
                const lap = gray[idx - w] + gray[idx + w] + gray[idx - 1] + gray[idx + 1] - 4 * gray[idx];
                lapSum += lap;
                lapSqSum += lap * lap;
                count++;
            }
        }
        if (!count) return returnDetails ? { score: 0, faceScore: 0, pureSharp: 0 } : 0;
        const meanLap = lapSum / count;
        const variance = (lapSqSum / count) - (meanLap * meanLap);
        if (!useSkinBoost) return returnDetails ? { score: variance, faceScore: 0, pureSharp: variance } : variance;
        const skinRatio = skinScore / (w * h);
        const faceRatio = facePixels / (w * h);
        const score = variance < 40 ? (skinRatio * 100) + variance * 0.01 : (skinRatio * 100000) + Math.min(variance, 999);
        const faceScore = variance < 40 ? (faceRatio * 100) + variance * 0.01 : (faceRatio * 100000) + Math.min(variance, 999);
        return returnDetails ? { score, faceScore, pureSharp: variance } : score;
    }

    function openCompareModal(items, onBack = null) {
        if (!items || items.length < 2) return;
        closeModals();
        const backdrop = document.createElement('div');
        backdrop.className = 'ig-clean-modal-backdrop';
        backdrop.innerHTML = `
            <div class="ig-clean-modal" style="max-width: 920px; width: 95vw;">
                <div class="ig-clean-modal-header">
                    <div style="display:flex;align-items:center;gap:8px;">
                        ${onBack ? '<button type="button" class="ig-clean-btn-sm ig-cmp-back">← Back</button>' : ''}
                        <span>Side-by-Side Comparison (${Math.min(items.length, 3)} of ${items.length})</span>
                    </div>
                    <button type="button" class="ig-clean-modal-close" aria-label="Close">&times;</button>
                </div>
                <div class="ig-clean-compare-grid" style="display:grid;grid-template-columns:repeat(${Math.min(items.length, 3)}, 1fr);gap:12px;padding:14px;overflow:auto;max-height:75vh;"></div>
            </div>
        `;
        if (onBack) {
            backdrop.querySelector('.ig-cmp-back').onclick = () => { backdrop.remove(); onBack(); };
        }
        const grid = backdrop.querySelector('.ig-clean-compare-grid');
        items.slice(0, 3).forEach((it, idx) => {
            const card = document.createElement('div');
            card.style.cssText = 'background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.12);border-radius:10px;padding:8px;display:flex;flex-direction:column;gap:8px;align-items:center;';
            card.innerHTML = `
                <img src="${it.url}" style="width:100%;max-height:55vh;object-fit:contain;border-radius:6px;background:#000;" />
                <div style="font-size:12px;opacity:0.85;text-align:center;">${it.label || `Item ${idx + 1}`}</div>
                <div style="display:flex;gap:6px;">
                    <button type="button" class="ig-clean-btn-sm ig-cmp-dl">Save</button>
                    <button type="button" class="ig-clean-btn-sm ig-cmp-tab">New Tab</button>
                </div>
            `;
            card.querySelector('.ig-cmp-dl').onclick = () => {
                if (it.blob) triggerBlobDownload(it.blob, it.filename || `compare_${idx + 1}.png`);
                else downloadFile(it.url, it.filename || `compare_${idx + 1}.jpg`);
            };
            card.querySelector('.ig-cmp-tab').onclick = () => openUrlInNewTab(it.url);
            grid.appendChild(card);
        });
        backdrop.querySelector('.ig-clean-modal-close').onclick = () => backdrop.remove();
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) backdrop.remove(); });
        document.body.appendChild(backdrop);
    }

    async function findSharpestFrames(video, startT, endT, triggerBtn = null, isFullScan = false, useSkinBoost = false) {
        if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
        const wasPaused = video.paused;
        const origTime = video.currentTime;
        if (!wasPaused) video.pause();

        const t0 = Math.max(0, Math.min(startT, endT));
        const t1 = Math.min(video.duration, Math.max(startT, endT));
        const span = Math.max(0.2, t1 - t0);
        const steps = useSkinBoost
            ? Math.min(120, Math.max(20, Math.round(span / 0.35)))
            : (isFullScan
                ? Math.min(80, Math.max(12, Math.round(span / 0.5)))
                : Math.min(24, Math.max(6, Math.round(span / 0.12))));
        const stepDt = span / steps;
        const maxResults = useSkinBoost ? 60 : (isFullScan ? 30 : 12);
        const minGap = useSkinBoost ? 0.35 : (isFullScan ? 0.5 : 0.15);

        const w = 320;
        const h = Math.max(180, Math.round((video.videoHeight / (video.videoWidth || 1)) * w)) || 180;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });

        triggerBtn?.classList.add('is-loading');
        const scored = [];
        const seekTo = (t) => new Promise((res) => {
            let done = false;
            const onSeek = () => { if (!done) { done = true; video.removeEventListener('seeked', onSeek); res(); } };
            video.addEventListener('seeked', onSeek);
            video.currentTime = t;
            setTimeout(onSeek, 350);
        });

        try {
            for (let i = 0; i <= steps; i++) {
                const t = Math.min(video.duration, t0 + i * stepDt);
                await seekTo(t);
                ctx.drawImage(video, 0, 0, w, h);
                const det = computeLaplacianSharpness(ctx, w, h, useSkinBoost, true);
                scored.push({ time: t, score: det.score, faceScore: det.faceScore, pureSharp: det.pureSharp });
            }
            scored.sort((a, b) => b.score - a.score);
            const top = [];
            for (const s of scored) {
                if (top.every(x => Math.abs(x.time - s.time) >= minGap)) top.push(s);
                if (top.length >= maxResults) break;
            }
            if (!top.length && scored.length) top.push(scored[0]);

            const faceTop = [];
            const pureTop = [];
            if (useSkinBoost) {
                const faceSorted = [...scored].sort((a, b) => b.faceScore - a.faceScore);
                for (const s of faceSorted) {
                    if (faceTop.every(x => Math.abs(x.time - s.time) >= minGap)) faceTop.push(s);
                    if (faceTop.length >= 24) break;
                }
                const pureSorted = [...scored].sort((a, b) => b.pureSharp - a.pureSharp);
                for (const s of pureSorted) {
                    if (pureTop.every(x => Math.abs(x.time - s.time) >= minGap)) pureTop.push(s);
                    if (pureTop.length >= 30) break;
                }
            }

            // Render full-res PNG blobs
            const fullCanvas = document.createElement('canvas');
            fullCanvas.width = video.videoWidth || 1080;
            fullCanvas.height = video.videoHeight || 1920;
            const fullCtx = fullCanvas.getContext('2d');
            const container = video.closest('article, section, div[role="dialog"], div') || document.body;
            const uname = sanitizeFilename(getUsernameFromContainer(container, null) || 'instagram');
            const dateStr = formatDatePrefix(null, container);
            const code = sanitizeFilename(getShortcodeFromContainer(container) || 'video');
            const blobCache = new Map();
            const buildEntry = async (item, tag) => {
                let cached = blobCache.get(item.time);
                if (!cached) {
                    await seekTo(item.time);
                    fullCtx.drawImage(video, 0, 0, fullCanvas.width, fullCanvas.height);
                    const blob = await new Promise(r => fullCanvas.toBlob(r, 'image/png'));
                    if (!blob) return null;
                    cached = { blob, url: URL.createObjectURL(blob) };
                    blobCache.set(item.time, cached);
                }
                return {
                    time: item.time,
                    score: Math.round(item.score),
                    blob: cached.blob,
                    url: cached.url,
                    filename: `${uname}_${dateStr}_${code}_${item.time.toFixed(2)}s_${tag}.png`,
                    label: `@ ${item.time.toFixed(2)}s`
                };
            };
            const results = [];
            for (const item of top) {
                const ent = await buildEntry(item, 'sharpest');
                if (ent) results.push(ent);
            }
            const faceResults = [];
            for (const item of faceTop) {
                const ent = await buildEntry(item, 'face');
                if (ent) faceResults.push(ent);
            }
            const pureResults = [];
            for (const item of pureTop) {
                const ent = await buildEntry(item, 'clarity');
                if (ent) pureResults.push(ent);
            }
            if (results.length) {
                video.currentTime = results[0].time;
                openSharpestFramesModal(results, video, faceResults, pureResults);
            } else {
                video.currentTime = origTime;
            }
        } catch (err) {
            console.warn('[IG Clean] Sharpest frame scan failed:', err);
            video.currentTime = origTime;
        } finally {
            triggerBtn?.classList.remove('is-loading');
        }
    }

    function openSharpestFramesModal(results, video, faceResults = [], pureResults = []) {
        closeModals();
        const pageSize = 12;
        let activeList = results;
        let page = 0;
        const getTotalPages = () => Math.max(1, Math.ceil(activeList.length / pageSize));
        const backdrop = document.createElement('div');
        backdrop.className = 'ig-clean-modal-backdrop';
        backdrop.innerHTML = `
            <div class="ig-clean-modal" style="max-width: 780px; width: 94vw;">
                <div class="ig-clean-modal-header">
                    <span>✨ Best Frames (${results.length} found)</span>
                    <button type="button" class="ig-clean-modal-close" aria-label="Close">&times;</button>
                </div>
                ${(faceResults?.length || pureResults?.length) ? `
                <div style="display:flex;gap:6px;padding:8px 14px 0;border-bottom:1px solid rgba(255,255,255,0.1);flex-wrap:wrap;">
                    <button type="button" class="ig-clean-modal-btn primary ig-sf-tab-focus">🎯 Focus (${results.length})</button>
                    ${faceResults?.length ? `<button type="button" class="ig-clean-modal-btn ig-sf-tab-face">😊 Face Closeups (${faceResults.length})</button>` : ''}
                    ${pureResults?.length ? `<button type="button" class="ig-clean-modal-btn ig-sf-tab-pure">💎 Pure Sharpest (${pureResults.length})</button>` : ''}
                </div>` : ''}
                <div style="display:flex;gap:8px;padding:10px 14px 0;justify-content:space-between;align-items:center;flex-wrap:wrap;">
                    <div class="ig-sf-pager" style="display:flex;gap:6px;align-items:center;font-size:12px;">
                        <button type="button" class="ig-clean-btn-sm ig-sf-prev">‹ Prev</button>
                        <span class="ig-sf-page-lbl">Page 1 / ${getTotalPages()}</span>
                        <button type="button" class="ig-clean-btn-sm ig-sf-next">Next ›</button>
                    </div>
                    ${results.length >= 2 ? '<button type="button" class="ig-clean-btn-sm ig-sharp-compare">Compare Side-by-Side</button>' : ''}
                </div>
                <div class="ig-sharp-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;padding:14px;max-height:70vh;overflow:auto;"></div>
            </div>
        `;
        const grid = backdrop.querySelector('.ig-sharp-grid');
        const renderPage = () => {
            grid.innerHTML = '';
            const totalPages = getTotalPages();
            const pager = backdrop.querySelector('.ig-sf-pager');
            if (pager) pager.style.display = totalPages > 1 ? 'flex' : 'none';
            const start = page * pageSize;
            const slice = activeList.slice(start, start + pageSize);
            slice.forEach((res, localIdx) => {
                const idx = start + localIdx;
                const card = document.createElement('div');
                card.style.cssText = 'background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.12);border-radius:10px;padding:8px;display:flex;flex-direction:column;gap:8px;';
                card.innerHTML = `
                    <label style="display:flex;align-items:center;gap:6px;font-size:11px;font-weight:600;color:${idx === 0 ? '#4ade80' : '#ccc'};cursor:pointer;">
                        <input type="checkbox" class="ig-sf-chk" data-idx="${idx}" />
                        <span>${idx === 0 ? '🏆 #1' : `#${idx + 1}`} · ${res.time.toFixed(2)}s</span>
                    </label>
                    <img src="${res.url}" style="width:100%;height:200px;object-fit:contain;background:#000;border-radius:6px;" />
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <button type="button" class="ig-clean-btn-sm ig-sf-save">Save PNG</button>
                        <button type="button" class="ig-clean-btn-sm ig-sf-tab">New Tab</button>
                        <button type="button" class="ig-clean-btn-sm ig-sf-copy">Copy</button>
                        <button type="button" class="ig-clean-btn-sm ig-sf-jump">Jump</button>
                    </div>
                `;
                card.querySelector('.ig-sf-save').onclick = () => triggerBlobDownload(res.blob, res.filename);
                card.querySelector('.ig-sf-tab').onclick = () => openUrlInNewTab(res.url);
                card.querySelector('.ig-sf-copy').onclick = async (e) => {
                    try {
                        await navigator.clipboard.write([new ClipboardItem({ 'image/png': res.blob })]);
                        e.target.textContent = 'Copied!';
                        setTimeout(() => { e.target.textContent = 'Copy'; }, 1200);
                    } catch (_) { openUrlInNewTab(res.url); }
                };
                card.querySelector('.ig-sf-jump').onclick = (e) => {
                    if (video) video.currentTime = res.time;
                    e.target.textContent = 'Jumped!';
                    setTimeout(() => { e.target.textContent = 'Jump'; }, 900);
                };
                grid.appendChild(card);
            });
            const lbl = backdrop.querySelector('.ig-sf-page-lbl');
            if (lbl) lbl.textContent = `Page ${page + 1} / ${totalPages}`;
        };
        renderPage();
        const setActiveTab = (btn, list) => {
            activeList = list; page = 0;
            backdrop.querySelectorAll('.ig-sf-tab-focus, .ig-sf-tab-face, .ig-sf-tab-pure').forEach(b => b.classList.remove('primary'));
            btn.classList.add('primary');
            renderPage();
        };
        backdrop.querySelector('.ig-sf-tab-focus')?.addEventListener('click', (e) => setActiveTab(e.currentTarget, results));
        backdrop.querySelector('.ig-sf-tab-face')?.addEventListener('click', (e) => setActiveTab(e.currentTarget, faceResults));
        backdrop.querySelector('.ig-sf-tab-pure')?.addEventListener('click', (e) => setActiveTab(e.currentTarget, pureResults));
        backdrop.querySelector('.ig-sf-prev')?.addEventListener('click', () => { if (page > 0) { page--; renderPage(); } });
        backdrop.querySelector('.ig-sf-next')?.addEventListener('click', () => { if (page < getTotalPages() - 1) { page++; renderPage(); } });
        const cmpBtn = backdrop.querySelector('.ig-sharp-compare');
        if (cmpBtn) cmpBtn.onclick = () => {
            const checked = [...grid.querySelectorAll('.ig-sf-chk:checked')].map(c => activeList[parseInt(c.dataset.idx, 10)]).filter(Boolean);
            openCompareModal(checked.length >= 2 ? checked : activeList, () => openSharpestFramesModal(results, video, faceResults, pureResults));
        };
        backdrop.querySelector('.ig-clean-modal-close').onclick = () => backdrop.remove();
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) backdrop.remove(); });
        document.body.appendChild(backdrop);
    }

    async function recordShortClip(video, startT, endT, triggerBtn = null) {
        if (!video || !Number.isFinite(video.duration)) return;
        const t0 = Math.max(0, Math.min(startT, endT));
        const t1 = Math.min(video.duration, Math.max(startT, endT));
        const durationMs = Math.max(800, Math.min(10000, (t1 - t0) * 1000));
        if (typeof MediaRecorder === 'undefined') return alert('MediaRecorder is not supported in this browser.');

        triggerBtn?.classList.add('is-loading');
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth || 720;
        canvas.height = video.videoHeight || 1280;
        const ctx = canvas.getContext('2d');
        const stream = canvas.captureStream(30);
        const recorder = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm' });
        const chunks = [];
        recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
        recorder.onstop = () => {
            triggerBtn?.classList.remove('is-loading');
            const blob = new Blob(chunks, { type: 'video/webm' });
            triggerBlobDownload(blob, `ig_clip_${t0.toFixed(1)}s-${t1.toFixed(1)}s.webm`);
        };

        video.currentTime = t0;
        await video.play().catch(() => { });
        recorder.start();
        let rafId = 0;
        const draw = () => {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            rafId = requestAnimationFrame(draw);
        };
        draw();
        setTimeout(() => {
            cancelAnimationFrame(rafId);
            recorder.stop();
            video.pause();
        }, durationMs);
    }

    async function handleAction(container, mode /* 'media' | 'thumb' | 'thumb_newtab' | 'frame' | 'frame_newtab' | 'all' | 'newtab' | 'tagged' */, triggerBtn = null) {
        triggerBtn?.classList.add('is-loading');
        try {
            if (mode === 'frame' || mode === 'frame_newtab') return await captureVideoFrame(container, mode === 'frame_newtab');
            scanEmbeddedScripts();

            if (location.pathname.startsWith('/stories/')) {
                return await handleStoryAction(container, mode);
            }

            const isThumbMode = (mode === 'thumb' || mode === 'thumb_newtab');
            const shortcode = getShortcodeFromContainer(container);
            const activeScope = getActiveSlideScope(container);
            const isCarousel = getCarouselInfo(container).slides.length > 1;
            const hasDomVideo = !!(activeScope.querySelector('video') || (!isCarousel && container.querySelector('video')));

            let media = (shortcode ? mediaByCode.get(shortcode) : null) || findMediaInReactFiber(container, shortcode);
            if (!hasUsableMedia(media)) media = null;

            const slideIndex = getVisibleSlideIndex(container);
            const getActiveItem = (m) => Array.isArray(m?.carousel_media) && m.carousel_media.length
                ? (m.carousel_media[slideIndex] || m.carousel_media[0])
                : m;

            let activeItem = getActiveItem(media);

            const hasNeededMedia = (item) => {
                if (!item) return false;
                if (mode === 'all') {
                    if (Array.isArray(item.carousel_media)) return item.carousel_media.every(hasUsableMedia);
                    if (hasDomVideo && !pickBestVideo(item)) return false;
                    return hasUsableMedia(item);
                }
                if (isThumbMode) return !!pickBestImage(item);
                if (hasDomVideo) return !!pickBestVideo(item);
                return !!(pickBestImage(item) || pickBestVideo(item));
            };

            if (shortcode && (!hasNeededMedia(mode === 'all' ? media : activeItem))) {
                const fetched = await fetchMediaInfoSmart(shortcode);
                if (hasUsableMedia(fetched)) {
                    media = fetched;
                    activeItem = getActiveItem(media);
                }
            }

            const username = getUsernameFromContainer(container, media);

            // Visual Media & Thumbnail Picker Modal
            if (mode === 'all') {
                if (Array.isArray(media?.carousel_media) && media.carousel_media.length) {
                    const entries = media.carousel_media.map((slide, idx) => {
                        const dateStr = formatDatePrefix(slide, container) || formatDatePrefix(media, container);
                        const base = [username, dateStr, shortcode, idx + 1].filter(Boolean).join('_');
                        const vUrl = pickBestVideo(slide);
                        const iUrl = pickBestImage(slide);
                        return {
                            isVideo: !!vUrl,
                            url: vUrl || iUrl,
                            thumbUrl: iUrl,
                            previewUrl: iUrl || vUrl,
                            dims: getMediaDimensions(slide, !!vUrl),
                            filename: `${base}.${vUrl ? 'mp4' : 'jpg'}`,
                            thumbFilename: `${base}_thumb.jpg`
                        };
                    }).filter(e => e.url);

                    if (entries.length) return openPickerModal(`Post ${shortcode || ''}`, entries);
                }

                if (hasUsableMedia(activeItem)) {
                    const dateStr = formatDatePrefix(activeItem, container) || formatDatePrefix(media, container);
                    const base = [username, dateStr, shortcode || Date.now()].filter(Boolean).join('_');
                    const vUrl = pickBestVideo(activeItem);
                    const iUrl = pickBestImage(activeItem);

                    const entries = [];
                    if (vUrl) {
                        entries.push({
                            isVideo: true,
                            label: '1 · VID',
                            url: vUrl,
                            thumbUrl: iUrl,
                            previewUrl: iUrl || vUrl,
                            dims: getMediaDimensions(activeItem, true),
                            filename: `${base}.mp4`,
                            thumbFilename: `${base}_thumb.jpg`
                        });
                    }
                    if (iUrl) {
                        entries.push({
                            isVideo: false,
                            isThumb: !!vUrl,
                            label: vUrl ? '2 · THUMB' : '1 · IMG',
                            url: iUrl,
                            thumbUrl: iUrl,
                            previewUrl: iUrl,
                            dims: getMediaDimensions(activeItem, false),
                            filename: vUrl ? `${base}_thumb.jpg` : `${base}.jpg`
                        });
                    }
                    if (entries.length) return openPickerModal(`Post ${shortcode || ''}`, entries);
                }

                // DOM fallback for Picker Modal
                const { videoSrc, bestImgUrl, thumbUrl, imgs } = buildDomFallbackUrls(container);
                const base = [username, formatDatePrefix(null, container), shortcode || Date.now()].filter(Boolean).join('_');
                const entries = [];
                if (videoSrc) {
                    entries.push({
                        isVideo: true,
                        label: '1 · VID',
                        url: videoSrc,
                        thumbUrl,
                        previewUrl: thumbUrl,
                        filename: `${base}.mp4`,
                        thumbFilename: `${base}_thumb.jpg`
                    });
                }
                const seenSrc = new Set();
                [thumbUrl, bestImgUrl, ...imgs.map(i => i.currentSrc || i.src)].filter(Boolean).forEach((src) => {
                    if (seenSrc.has(src)) return;
                    seenSrc.add(src);
                    entries.push({
                        isVideo: false,
                        label: videoSrc ? 'THUMB' : `IMG ${entries.length + 1}`,
                        url: src,
                        thumbUrl: src,
                        previewUrl: src,
                        filename: `${base}${videoSrc ? '_thumb' : `_${entries.length + 1}`}.jpg`
                    });
                });
                if (entries.length) return openPickerModal(`Post ${shortcode || ''}`, entries);
                return alert('Could not find post media or thumbnails.');
            }

            const dateStr = formatDatePrefix(activeItem, container) || formatDatePrefix(media, container);
            const slideTag = Array.isArray(media?.carousel_media) ? `${slideIndex + 1}` : null;
            const baseName = [username, dateStr, shortcode || Date.now(), slideTag].filter(Boolean).join('_');

            const resolvedVideo = pickBestVideo(activeItem);
            const resolvedImage = pickBestImage(activeItem);
            const resolvedUrl = isThumbMode ? resolvedImage : (resolvedVideo || resolvedImage);
            console.log('[IG Clean] Action:', { mode, shortcode, slideIndex, hasMedia: !!media, hasVideo: !!resolvedVideo, hasImage: !!resolvedImage });

            if (resolvedUrl) {
                return dispatchResolvedUrls({
                    videoUrl: resolvedVideo,
                    imageUrl: resolvedImage,
                    mode,
                    baseName
                });
            }

            // Last-resort DOM fallback (never skipped by empty API objects)
            const { videoSrc, bestImgUrl, thumbUrl } = buildDomFallbackUrls(container);
            console.warn('[IG Clean] Fell back to DOM:', { shortcode, hasMedia: !!media, hasDomVideo, videoSrc, bestImgUrl });

            return dispatchResolvedUrls({
                videoUrl: videoSrc,
                imageUrl: isThumbMode ? thumbUrl : bestImgUrl,
                mode,
                baseName
            });
        } finally {
            triggerBtn?.classList.remove('is-loading');
        }
    }

    // -------------------------------------------------------------------------
    // 8. Native Video Controls, Volume Memory & Auto-Skip "View Story"
    // -------------------------------------------------------------------------
    function enhanceVideo(video, container) {
        if (!video || video.dataset.igVideoEnhanced) return;
        video.dataset.igVideoEnhanced = '1';

        const applySavedMediaState = () => {
            if (isFeatureEnabled('alwaysStartUnmuted')) {
                video.muted = false;
            }
            if (typeof savedVolume === 'number' && !isNaN(savedVolume)) {
                video.volume = Math.min(1, Math.max(0, savedVolume));
            }
            if (typeof savedSpeed === 'number' && Number.isFinite(savedSpeed) && savedSpeed >= 0.25 && savedSpeed <= 4) {
                if (video.playbackRate !== savedSpeed) video.playbackRate = savedSpeed;
            }
        };
        applySavedMediaState();
        video.addEventListener('play', applySavedMediaState);
        video.addEventListener('loadedmetadata', applySavedMediaState);

        video.addEventListener('volumechange', () => {
            if (!video.muted) {
                savedVolume = video.volume;
                if (typeof GM_setValue === 'function') GM_setValue('ig_clean_volume', savedVolume);
                else if (typeof localStorage !== 'undefined') localStorage.setItem('ig_clean_volume', String(savedVolume));
            }
        });
        video.addEventListener('ratechange', () => {
            if (Number.isFinite(video.playbackRate) && video.playbackRate > 0) {
                savedSpeed = video.playbackRate;
                if (typeof GM_setValue === 'function') GM_setValue('ig_clean_speed', savedSpeed);
                else if (typeof localStorage !== 'undefined') localStorage.setItem('ig_clean_speed', String(savedSpeed));
            }
        });

        let lastReelTime = 0;
        const advanceToNextReel = () => {
            if (!isFeatureEnabled('autoAdvanceReels')) return;
            if (!location.pathname.startsWith('/reels/')) return;
            if (video.paused || video.closest('.ig-clean-modal, .ig-clean-lightbox')) return;
            if (container?.querySelector('.ig-clean-seekbar.is-dragging, .ig-clean-seekbar.is-pro-open')) return;
            if (document.querySelector('.ig-clean-modal-backdrop, .ig-clean-lightbox.is-open')) return;

            const vr = video.getBoundingClientRect();
            const vw = window.innerWidth || 1280;
            const vh = window.innerHeight || 800;
            if (vr.width < 120 || vr.height < 180) return;
            const cx = (vr.left + vr.right) / 2;
            const cy = (vr.top + vr.bottom) / 2;
            if (cx < 0 || cx > vw || cy < 0 || cy > vh) return;

            const now = Date.now();
            if (video._igAutoAdvancedAt && now - video._igAutoAdvancedAt < 2500) return;
            video._igAutoAdvancedAt = now;

            const videos = Array.from(document.querySelectorAll('section video, main video, video'))
                .filter(v => v !== video && !v.closest('.ig-clean-modal, .ig-clean-lightbox, [aria-hidden="true"]'));
            const nextVideo = videos
                .map(v => ({ v, r: v.getBoundingClientRect() }))
                .filter(({ r }) => r.width >= 120 && r.height >= 180 && r.top > vr.top + 40)
                .sort((a, b) => a.r.top - b.r.top)[0]?.v;

            if (nextVideo) {
                nextVideo.scrollIntoView({ behavior: 'smooth', block: 'center' });
            } else {
                document.dispatchEvent(new KeyboardEvent('keydown', {
                    key: 'ArrowDown',
                    code: 'ArrowDown',
                    keyCode: 40,
                    which: 40,
                    bubbles: true,
                    cancelable: true
                }));
            }
        };
        video.addEventListener('ended', advanceToNextReel);
        video.addEventListener('timeupdate', () => {
            if (!isFeatureEnabled('autoAdvanceReels') || !location.pathname.startsWith('/reels/')) {
                lastReelTime = video.currentTime || 0;
                return;
            }
            const dur = video.duration;
            const cur = video.currentTime;
            if (Number.isFinite(dur) && dur > 1.5) {
                const looped = lastReelTime >= dur - 0.4 && cur < 0.5;
                const nearEnd = cur >= dur - 0.08;
                if (looped || nearEnd) {
                    advanceToNextReel();
                }
            }
            lastReelTime = cur;
        });

        const toggleVideoControls = (vid, e) => {
            e.preventDefault();
            e.stopPropagation();
            const enabling = !vid.controls;
            vid.controls = enabling;
            if (enabling) {
                vid.dataset.igOrigZ = vid.style.zIndex || '';
                vid.style.zIndex = '9998';
                vid.style.position = vid.style.position || 'relative';
            } else {
                vid.style.zIndex = vid.dataset.igOrigZ || '';
            }
        };

        video.addEventListener('contextmenu', (e) => toggleVideoControls(video, e));
        if (container && !container.dataset.igContextBound) {
            container.dataset.igContextBound = '1';
            container.addEventListener('contextmenu', (e) => {
                if (e.target.closest('.ig-clean-bar') || e.target.closest('.ig-clean-modal-backdrop')) return;
                const activeVid = [...container.querySelectorAll('video')].find(v => {
                    const r = v.getBoundingClientRect();
                    return r.width > 0 && r.height > 0 && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
                });
                if (activeVid) toggleVideoControls(activeVid, e);
            });
        }
    }

    function autoClickViewStoryConfirm() {
        if (!location.pathname.startsWith('/stories/')) return;
        const buttons = document.querySelectorAll('section div[role="button"], section button');
        for (const btn of buttons) {
            if (btn.dataset.igAutoClicked) continue;
            const txt = (btn.textContent || '').trim().toLowerCase();
            if (txt === 'view story') {
                btn.dataset.igAutoClicked = '1';
                btn.click();
                break;
            }
        }
    }

    // -------------------------------------------------------------------------
    // 9. UI Injection & Smart DOM Observation
    // -------------------------------------------------------------------------
    const SVG_DL = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/></svg>';
    const SVG_TAB = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>';
    const SVG_TH = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/></svg>';
    const SVG_EYE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
    const SVG_FRAME = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z"/><circle cx="12" cy="13" r="3"/></svg>';
    const SVG_FRAME_EYE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><circle cx="12" cy="12" r="2.5"/><path d="M7 12s2-3.5 5-3.5 5 3.5 5 3.5-2 3.5-5 3.5-5-3.5-5-3.5Z"/></svg>';
    const SVG_ALL = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 13v8l-4-4"/><path d="m12 21 4-4"/><path d="M4.4 15.3A7 7 0 1 1 15.7 8h1.8a4.5 4.5 0 0 1 2.4 8.3"/></svg>';
    const SVG_AT = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/></svg>';
    const SVG_GEAR = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>';

    const ICON_PREFS_KEY = 'ig_clean_visible_icons';
    const ICON_ORDER_KEY = 'ig_clean_icon_order';
    const FEATURE_PREFS_KEY = 'ig_clean_feature_prefs_v1';
    const FEATURE_PREFS = [
        { key: 'keepAudioOnTabSwitch', label: 'Keep Audio Playing on Tab Switch', defaultVal: true, note: 'Prevents Instagram from muting/pausing when switching tabs' },
        { key: 'alwaysStartUnmuted', label: 'Always Start Videos Unmuted', defaultVal: false, note: 'Automatically unmutes videos on play' },
        { key: 'watchWithoutPausing', label: 'Story / Reel Watch Without Pausing', defaultVal: false, note: 'Prevents auto-advance or blur-pause while inspecting' },
        { key: 'autoAdvanceReels', label: 'Auto-Advance Reels', defaultVal: false, note: 'Automatically scrolls to the next Reel when the current one finishes' },
        { key: 'hideSuggestedAndAds', label: 'Clean Feed: Hide Suggested & Sponsored', defaultVal: false, note: 'Hides Suggested for you & Sponsored posts in feed' },
        { key: 'hideFeedReels', label: 'Clean Feed: Hide Reels in Home Feed', defaultVal: false, note: 'Hides Reels cards from the main home feed' },
        { key: 'enableDmSupport', label: 'DM / Ephemeral Media Support', defaultVal: true, note: 'Adds download pill to Direct Message media' },
        { key: 'seekbarFrameStep', label: 'Seekbar: Frame Stepper (‹ / ›)', defaultVal: true, note: 'Show previous/next frame buttons on video seekbar' },
        { key: 'seekbarProTools', label: 'Seekbar: Pro Tools (Clips, Sharpest, Speed, PiP)', defaultVal: true, note: 'Show ⋯ button for Short Clips, Sharpest/Focus Frames, Speed & PiP' },
        { key: 'seekbarSettingsBtn', label: 'Seekbar: Settings Icon', defaultVal: true, note: 'Show gear icon on video seekbar to open Settings' },
        { key: 'hoverOnlyControls', label: 'Hover-Only Controls (Clean View)', defaultVal: true, note: 'Hide toolbar & seekbar until hovering over the photo or video' },
        { key: 'enableKeyboardShortcuts', label: 'Keyboard Shortcuts (Zero UI)', defaultVal: true, note: 'Space/K play, J/L seek, ,/. frame-step, M mute, D download, Z zoom, Shift+S settings' }
    ];

    function loadFeaturePrefs() {
        const defaults = { sharpestWindowSec: 5 };
        for (const p of FEATURE_PREFS) defaults[p.key] = p.defaultVal;
        try {
            let raw = null;
            if (typeof GM_getValue === 'function') raw = GM_getValue(FEATURE_PREFS_KEY, null);
            else if (typeof localStorage !== 'undefined') raw = localStorage.getItem(FEATURE_PREFS_KEY);
            if (!raw) return defaults;
            const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (parsed && typeof parsed === 'object') {
                for (const p of FEATURE_PREFS) {
                    if (typeof parsed[p.key] === 'boolean') defaults[p.key] = parsed[p.key];
                }
                if (typeof parsed.sharpestWindowSec === 'number' && parsed.sharpestWindowSec >= 1) {
                    defaults.sharpestWindowSec = Math.min(60, Math.round(parsed.sharpestWindowSec));
                }
            }
        } catch (_) { }
        return defaults;
    }

    let featurePrefs = loadFeaturePrefs();
    function isFeatureEnabled(key) {
        return featurePrefs[key] !== false;
    }
    function saveFeaturePrefs(nextPrefs) {
        featurePrefs = { ...nextPrefs };
        try {
            const serialized = JSON.stringify(featurePrefs);
            if (typeof GM_setValue === 'function') GM_setValue(FEATURE_PREFS_KEY, serialized);
            else if (typeof localStorage !== 'undefined') localStorage.setItem(FEATURE_PREFS_KEY, serialized);
        } catch (_) { }
        applyCleanFeedRules();
    }

    function applyCleanFeedRules() {
        const hideSug = isFeatureEnabled('hideSuggestedAndAds');
        const hideReels = isFeatureEnabled('hideFeedReels');
        if (!hideSug && !hideReels) return;
        document.querySelectorAll('article').forEach(art => {
            if (art.dataset.igCleanFeedChecked) return;
            const txt = (art.textContent || '').slice(0, 600);
            if (hideSug && (/\bSponsored\b/i.test(txt) || /\bSuggested for you\b/i.test(txt))) {
                art.style.display = 'none';
                art.dataset.igCleanFeedChecked = '1';
            } else if (hideReels && art.querySelector('a[href*="/reel/"]')) {
                art.style.display = 'none';
                art.dataset.igCleanFeedChecked = '1';
            }
        });
    }

    (function installTabAudioAndPauseGuards() {
        const hasPlayingAudio = () => {
            const vids = document.querySelectorAll('video, audio');
            for (const v of vids) {
                if (!v.paused && !v.muted && v.volume > 0) return true;
            }
            return false;
        };
        ['visibilitychange', 'webkitvisibilitychange'].forEach(evt => {
            document.addEventListener(evt, (e) => {
                if ((isFeatureEnabled('keepAudioOnTabSwitch') && hasPlayingAudio()) || isFeatureEnabled('watchWithoutPausing')) {
                    e.stopImmediatePropagation();
                }
            }, true);
        });
        window.addEventListener('blur', (e) => {
            if ((isFeatureEnabled('keepAudioOnTabSwitch') && hasPlayingAudio()) || isFeatureEnabled('watchWithoutPausing')) {
                e.stopImmediatePropagation();
            }
        }, true);
    })();
    const ICON_PREFS = [
        { key: 'media', cls: 'ig-clean-dl-btn', label: 'Download Highest Quality', svg: SVG_DL, note: 'Posts, Reels & Stories' },
        { key: 'newtab', cls: 'ig-clean-tab-btn', label: 'Open in New Tab', svg: SVG_TAB, note: 'Posts, Reels & Stories' },
        { key: 'tagged', cls: 'ig-clean-at-btn', label: 'Tagged Profiles in Story', svg: SVG_AT, note: 'Stories only' },
        { key: 'all', cls: 'ig-clean-all-btn', label: 'Media & Thumbnail Picker', svg: SVG_ALL, note: 'All media' },
        { key: 'thumb', cls: 'ig-clean-th-btn', label: 'Download Video Thumbnail', svg: SVG_TH, note: 'Videos only' },
        { key: 'thumb_newtab', cls: 'ig-clean-eye-btn', label: 'Preview Video Thumbnail', svg: SVG_EYE, note: 'Videos only' },
        { key: 'frame', cls: 'ig-clean-frame-btn', label: 'Capture Video Frame (PNG)', svg: SVG_FRAME, note: 'Videos only' },
        { key: 'frame_newtab', cls: 'ig-clean-frame-eye-btn', label: 'Preview Video Frame', svg: SVG_FRAME_EYE, note: 'Videos only' },
        { key: 'settings', cls: 'ig-clean-settings-btn', label: 'Toolbar Settings Icon', svg: SVG_GEAR, note: 'Also in extension menu' },
        { key: 'seekbar', cls: 'ig-clean-seekbar', label: 'Video Seekbar & Frame Stepper', svg: '', note: 'Bottom video controls' }
    ];
    const DEFAULT_TOOLBAR_ORDER = ICON_PREFS.filter(p => p.key !== 'seekbar').map(p => p.key);

    function loadIconPrefs() {
        const defaults = {};
        for (const p of ICON_PREFS) defaults[p.key] = true;
        try {
            let raw = null;
            if (typeof GM_getValue === 'function') {
                raw = GM_getValue(ICON_PREFS_KEY, null);
            } else if (typeof localStorage !== 'undefined') {
                raw = localStorage.getItem(ICON_PREFS_KEY);
            }
            if (!raw) return defaults;
            const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (parsed && typeof parsed === 'object') {
                for (const p of ICON_PREFS) {
                    if (typeof parsed[p.key] === 'boolean') defaults[p.key] = parsed[p.key];
                }
            }
        } catch (_) { }
        return defaults;
    }

    function loadIconOrder() {
        try {
            let raw = null;
            if (typeof GM_getValue === 'function') {
                raw = GM_getValue(ICON_ORDER_KEY, null);
            } else if (typeof localStorage !== 'undefined') {
                raw = localStorage.getItem(ICON_ORDER_KEY);
            }
            if (raw) {
                const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
                if (Array.isArray(parsed)) {
                    const valid = parsed.filter(k => DEFAULT_TOOLBAR_ORDER.includes(k));
                    for (const k of DEFAULT_TOOLBAR_ORDER) {
                        if (!valid.includes(k)) valid.push(k);
                    }
                    return valid;
                }
            }
        } catch (_) { }
        return [...DEFAULT_TOOLBAR_ORDER];
    }

    let iconPrefs = loadIconPrefs();
    let iconOrder = loadIconOrder();

    function isIconEnabled(key) {
        return iconPrefs[key] !== false;
    }

    function saveIconPrefs(nextPrefs, nextOrder) {
        iconPrefs = { ...nextPrefs };
        if (Array.isArray(nextOrder)) iconOrder = [...nextOrder];
        try {
            const serialized = JSON.stringify(iconPrefs);
            const serializedOrder = JSON.stringify(iconOrder);
            if (typeof GM_setValue === 'function') {
                GM_setValue(ICON_PREFS_KEY, serialized);
                GM_setValue(ICON_ORDER_KEY, serializedOrder);
            } else if (typeof localStorage !== 'undefined') {
                localStorage.setItem(ICON_PREFS_KEY, serialized);
                localStorage.setItem(ICON_ORDER_KEY, serializedOrder);
            }
        } catch (_) { }
    }

    function refreshAllToolbars() {
        document.querySelectorAll('[data-ig-clean-attached]').forEach(container => {
            const bar = container.querySelector(':scope > .ig-clean-bar');
            const isStory = Boolean(bar?.classList.contains('ig-clean-story'));
            injectButtons(container, isStory);
        });
        scanAndAttach();
    }

    function showIconSettingsModal() {
        closeModals();
        const backdrop = document.createElement('div');
        backdrop.className = 'ig-clean-modal-backdrop';
        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) closeModals();
        });

        const modal = document.createElement('div');
        modal.className = 'ig-clean-modal ig-clean-modal-sm';

        const header = document.createElement('div');
        header.className = 'ig-clean-modal-header';
        header.textContent = 'Customize Toolbar Icons';
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'ig-clean-modal-close';
        closeBtn.textContent = '✕';
        closeBtn.addEventListener('click', closeModals);
        header.appendChild(closeBtn);
        modal.appendChild(header);

        const list = document.createElement('div');
        list.className = 'ig-clean-settings-list';

        const draft = { ...iconPrefs };
        let draftOrder = [...iconOrder];
        const checkboxes = new Map();
        const prefByKey = new Map(ICON_PREFS.map(p => [p.key, p]));
        let dragKey = null;

        const renderReorderRows = () => {
            list.replaceChildren();
            draftOrder.forEach((key, idx) => {
                const item = prefByKey.get(key);
                if (!item) return;

                const row = document.createElement('div');
                row.className = 'ig-clean-settings-row';
                row.draggable = true;
                row.dataset.key = key;

                row.addEventListener('dragstart', (e) => {
                    dragKey = key;
                    row.classList.add('is-dragging');
                    if (e.dataTransfer) {
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', key);
                    }
                });
                row.addEventListener('dragover', (e) => {
                    e.preventDefault();
                    if (dragKey && dragKey !== key) {
                        row.classList.add('is-drag-over');
                    }
                });
                row.addEventListener('dragleave', () => {
                    row.classList.remove('is-drag-over');
                });
                row.addEventListener('drop', (e) => {
                    e.preventDefault();
                    row.classList.remove('is-drag-over');
                    if (!dragKey || dragKey === key) return;
                    const fromIdx = draftOrder.indexOf(dragKey);
                    const toIdx = draftOrder.indexOf(key);
                    if (fromIdx === -1 || toIdx === -1) return;
                    draftOrder.splice(fromIdx, 1);
                    draftOrder.splice(toIdx, 0, dragKey);
                    renderReorderRows();
                });
                row.addEventListener('dragend', () => {
                    dragKey = null;
                    list.querySelectorAll('.ig-clean-settings-row').forEach(r => {
                        r.classList.remove('is-dragging', 'is-drag-over');
                    });
                });

                const handle = document.createElement('span');
                handle.className = 'ig-clean-drag-handle';
                handle.title = 'Drag to reorder';
                handle.textContent = '⋮⋮';

                const cb = document.createElement('input');
                cb.type = 'checkbox';
                cb.checked = draft[key] !== false;
                cb.addEventListener('change', () => {
                    draft[key] = cb.checked;
                });
                checkboxes.set(key, cb);

                const iconBox = document.createElement('span');
                iconBox.className = 'ig-clean-settings-icon';
                iconBox.innerHTML = item.svg;

                const textWrap = document.createElement('label');
                textWrap.className = 'ig-clean-settings-text';
                textWrap.style.flex = '1';
                textWrap.style.cursor = 'pointer';
                textWrap.addEventListener('click', (e) => {
                    e.preventDefault();
                    cb.checked = !cb.checked;
                    draft[key] = cb.checked;
                });
                const titleEl = document.createElement('span');
                titleEl.className = 'ig-clean-settings-title';
                titleEl.textContent = item.label;
                const noteEl = document.createElement('span');
                noteEl.className = 'ig-clean-settings-note';
                noteEl.textContent = item.note;
                textWrap.append(titleEl, noteEl);

                const moveWrap = document.createElement('span');
                moveWrap.className = 'ig-clean-move-btns';
                const upBtn = document.createElement('button');
                upBtn.type = 'button';
                upBtn.className = 'ig-clean-move-btn';
                upBtn.title = 'Move Up';
                upBtn.textContent = '▲';
                upBtn.disabled = idx === 0;
                upBtn.addEventListener('click', () => {
                    if (idx <= 0) return;
                    [draftOrder[idx - 1], draftOrder[idx]] = [draftOrder[idx], draftOrder[idx - 1]];
                    renderReorderRows();
                });

                const downBtn = document.createElement('button');
                downBtn.type = 'button';
                downBtn.className = 'ig-clean-move-btn';
                downBtn.title = 'Move Down';
                downBtn.textContent = '▼';
                downBtn.disabled = idx === draftOrder.length - 1;
                downBtn.addEventListener('click', () => {
                    if (idx >= draftOrder.length - 1) return;
                    [draftOrder[idx], draftOrder[idx + 1]] = [draftOrder[idx + 1], draftOrder[idx]];
                    renderReorderRows();
                });

                moveWrap.append(upBtn, downBtn);
                row.append(handle, cb, iconBox, textWrap, moveWrap);
                list.appendChild(row);
            });

            const seekItem = prefByKey.get('seekbar');
            if (seekItem) {
                const sep = document.createElement('div');
                sep.className = 'ig-clean-settings-sep';
                const row = document.createElement('label');
                row.className = 'ig-clean-settings-row';
                const cb = document.createElement('input');
                cb.type = 'checkbox';
                cb.checked = draft.seekbar !== false;
                cb.addEventListener('change', () => {
                    draft.seekbar = cb.checked;
                });
                checkboxes.set('seekbar', cb);
                const iconBox = document.createElement('span');
                iconBox.className = 'ig-clean-settings-icon';
                iconBox.innerHTML = '<span style="font-size:12px;font-weight:700;">▶</span>';
                const textWrap = document.createElement('span');
                textWrap.className = 'ig-clean-settings-text';
                const titleEl = document.createElement('span');
                titleEl.className = 'ig-clean-settings-title';
                titleEl.textContent = seekItem.label;
                const noteEl = document.createElement('span');
                noteEl.className = 'ig-clean-settings-note';
                noteEl.textContent = seekItem.note;
                textWrap.append(titleEl, noteEl);
                row.append(cb, iconBox, textWrap);
                list.append(sep, row);
            }
        };

        renderReorderRows();
        modal.appendChild(list);

        const footer = document.createElement('div');
        footer.className = 'ig-clean-modal-actions';

        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'ig-clean-modal-btn';
        resetBtn.textContent = 'Reset All';
        resetBtn.style.marginRight = 'auto';

        const SIMPLE_MODE_KEY = 'ig_clean_simple_mode_v1';
        const SIMPLE_BACKUP_KEY = 'ig_clean_simple_backup_v1';
        const readStore = (k, fb) => {
            try {
                if (typeof GM_getValue === 'function') return GM_getValue(k, fb);
                if (typeof localStorage !== 'undefined') {
                    const raw = localStorage.getItem(k);
                    return raw === null ? fb : JSON.parse(raw);
                }
            } catch (_) { }
            return fb;
        };
        const writeStore = (k, v) => {
            try {
                if (typeof GM_setValue === 'function') GM_setValue(k, v);
                else if (typeof localStorage !== 'undefined') localStorage.setItem(k, JSON.stringify(v));
            } catch (_) { }
        };

        const draftFeatures = { ...featurePrefs };
        const featCheckboxes = new Map();

        const simpleBar = document.createElement('label');
        simpleBar.className = 'ig-clean-settings-row';
        simpleBar.style.cssText = 'margin:0;padding:10px 14px;border-bottom:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.03);cursor:pointer;';
        simpleBar.innerHTML = `
            <input type="checkbox" ${readStore(SIMPLE_MODE_KEY, false) ? 'checked' : ''} />
            <div class="ig-clean-settings-text">
                <div class="ig-clean-settings-title">Simple Mode</div>
                <div class="ig-clean-settings-note">Keep only Download, New Tab, Picker & clean Seekbar (toggle off to restore previous setup)</div>
            </div>
        `;
        const simpleToggle = simpleBar.querySelector('input');
        modal.insertBefore(simpleBar, list);

        const tabBar = document.createElement('div');
        tabBar.style.cssText = 'display:flex;gap:6px;padding:8px 14px 4px;border-bottom:1px solid rgba(255,255,255,0.1);';
        const tabFeatBtn = document.createElement('button');
        tabFeatBtn.type = 'button';
        tabFeatBtn.className = 'ig-clean-modal-btn primary';
        tabFeatBtn.textContent = 'Features & Audio';
        const tabIconBtn = document.createElement('button');
        tabIconBtn.type = 'button';
        tabIconBtn.className = 'ig-clean-modal-btn';
        tabIconBtn.textContent = 'Toolbar Icons';
        tabBar.append(tabFeatBtn, tabIconBtn);
        modal.insertBefore(tabBar, list);

        const featList = document.createElement('div');
        featList.className = 'ig-clean-settings-list';
        featList.style.maxHeight = '320px';

        // Custom Sharpest Frame Window (seconds)
        const winRow = document.createElement('div');
        winRow.className = 'ig-clean-settings-row';
        winRow.style.justifyContent = 'space-between';
        winRow.innerHTML = `
            <div class="ig-clean-settings-text">
                <div class="ig-clean-settings-title">✨ Sharpest Frame Auto-Scan Window</div>
                <div class="ig-clean-settings-note">Seconds around playhead when [ / ] are not set (1–60s)</div>
            </div>
            <input type="number" min="1" max="60" value="${draftFeatures.sharpestWindowSec || 5}" style="width:60px;padding:4px 6px;border-radius:6px;border:1px solid rgba(255,255,255,0.2);background:rgba(0,0,0,0.3);color:inherit;text-align:center;" />
        `;
        winRow.querySelector('input').addEventListener('change', (e) => {
            draftFeatures.sharpestWindowSec = Math.max(1, Math.min(60, parseInt(e.target.value, 10) || 5));
        });
        featList.appendChild(winRow);

        FEATURE_PREFS.forEach(fp => {
            const row = document.createElement('label');
            row.className = 'ig-clean-settings-row';
            row.innerHTML = `
                <input type="checkbox" ${draftFeatures[fp.key] ? 'checked' : ''} />
                <div class="ig-clean-settings-text">
                    <div class="ig-clean-settings-title">${fp.label}</div>
                    <div class="ig-clean-settings-note">${fp.note}</div>
                </div>
            `;
            const fcb = row.querySelector('input');
            featCheckboxes.set(fp.key, fcb);
            fcb.addEventListener('change', (e) => {
                draftFeatures[fp.key] = e.target.checked;
            });
            featList.appendChild(row);
        });
        modal.appendChild(featList);

        resetBtn.addEventListener('click', () => {
            for (const p of ICON_PREFS) draft[p.key] = true;
            draftOrder = [...DEFAULT_TOOLBAR_ORDER];
            for (const fp of FEATURE_PREFS) {
                draftFeatures[fp.key] = fp.defaultVal;
                const fcb = featCheckboxes.get(fp.key);
                if (fcb) fcb.checked = fp.defaultVal;
            }
            simpleToggle.checked = false;
            writeStore(SIMPLE_MODE_KEY, false);
            renderReorderRows();
        });

        simpleToggle.addEventListener('change', () => {
            if (simpleToggle.checked) {
                writeStore(SIMPLE_BACKUP_KEY, JSON.stringify({
                    iconPrefs: { ...iconPrefs },
                    iconOrder: [...iconOrder],
                    featurePrefs: { ...featurePrefs }
                }));
                writeStore(SIMPLE_MODE_KEY, true);
                const simpleIcons = new Set(['media', 'newtab', 'all', 'seekbar']);
                for (const p of ICON_PREFS) draft[p.key] = simpleIcons.has(p.key);
                draftOrder = ['media', 'newtab', 'all', ...DEFAULT_TOOLBAR_ORDER.filter(k => !simpleIcons.has(k))];
                draftFeatures.seekbarFrameStep = false;
                draftFeatures.seekbarProTools = false;
                draftFeatures.seekbarSettingsBtn = true;
            } else {
                writeStore(SIMPLE_MODE_KEY, false);
                let restored = null;
                try {
                    const raw = readStore(SIMPLE_BACKUP_KEY, null);
                    restored = typeof raw === 'string' ? JSON.parse(raw) : raw;
                } catch (_) { }
                for (const p of ICON_PREFS) {
                    draft[p.key] = restored?.iconPrefs && typeof restored.iconPrefs[p.key] === 'boolean'
                        ? restored.iconPrefs[p.key]
                        : true;
                }
                draftOrder = Array.isArray(restored?.iconOrder)
                    ? restored.iconOrder.filter(k => DEFAULT_TOOLBAR_ORDER.includes(k))
                    : [...DEFAULT_TOOLBAR_ORDER];
                for (const k of DEFAULT_TOOLBAR_ORDER) {
                    if (!draftOrder.includes(k)) draftOrder.push(k);
                }
                for (const fp of FEATURE_PREFS) {
                    draftFeatures[fp.key] = restored?.featurePrefs && typeof restored.featurePrefs[fp.key] === 'boolean'
                        ? restored.featurePrefs[fp.key]
                        : fp.defaultVal;
                }
            }
            for (const [k, fcb] of featCheckboxes.entries()) {
                fcb.checked = Boolean(draftFeatures[k]);
            }
            renderReorderRows();
            saveIconPrefs(draft, draftOrder);
            saveFeaturePrefs(draftFeatures);
            refreshAllToolbars();
        });

        list.style.display = 'none';
        tabFeatBtn.onclick = () => {
            featList.style.display = '';
            list.style.display = 'none';
            tabFeatBtn.classList.add('primary');
            tabIconBtn.classList.remove('primary');
        };
        tabIconBtn.onclick = () => {
            featList.style.display = 'none';
            list.style.display = '';
            tabIconBtn.classList.add('primary');
            tabFeatBtn.classList.remove('primary');
        };

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'ig-clean-modal-btn';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', closeModals);

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'ig-clean-modal-btn primary';
        saveBtn.textContent = 'Save';
        saveBtn.addEventListener('click', () => {
            saveIconPrefs(draft, draftOrder);
            saveFeaturePrefs(draftFeatures);
            refreshAllToolbars();
            closeModals();
        });

        footer.append(resetBtn, cancelBtn, saveBtn);
        modal.appendChild(footer);
        backdrop.appendChild(modal);
        document.body.appendChild(backdrop);
    }

    function makeBtn(svg, title, cls, onClick) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `ig-clean-btn${cls ? ` ${cls}` : ''}`;
        btn.title = title;
        btn.innerHTML = svg;
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            onClick(btn);
        });
        return btn;
    }

    function formatSeekTime(sec) {
        if (!Number.isFinite(sec) || sec < 0) return '0:00';
        const s = Math.floor(sec);
        const m = Math.floor(s / 60);
        const r = s % 60;
        return `${m}:${r < 10 ? '0' : ''}${r}`;
    }

    function findActiveVideo(container) {
        const activeScope = getActiveSlideScope(container);
        const vpRect = getMediaPaneRect(container) || container.getBoundingClientRect();
        const pick = (root) => {
            let best = null;
            let bestArea = 0;
            for (const v of root.querySelectorAll('video')) {
                const cs = getComputedStyle(v);
                if (cs.display === 'none' || cs.visibility === 'hidden') continue;
                const r = v.getBoundingClientRect();
                if (r.width < 120 || r.height < 120) continue;
                const ix = Math.max(0, Math.min(r.right, vpRect.right) - Math.max(r.left, vpRect.left));
                const iy = Math.max(0, Math.min(r.bottom, vpRect.bottom) - Math.max(r.top, vpRect.top));
                const area = ix * iy;
                if (area > bestArea && ix >= r.width * 0.5 && iy >= r.height * 0.5) {
                    bestArea = area;
                    best = v;
                }
            }
            return best;
        };
        return pick(activeScope) || pick(container);
    }

    function getMediaPaneRect(container) {
        if (!container) return null;
        const cRect = container.getBoundingClientRect();
        const { ul } = getCarouselInfo(container);
        if (ul) {
            const vp = getCarouselViewport(container, ul);
            const r = vp?.getBoundingClientRect();
            if (r && r.width >= 180 && r.height >= 180) return r;
        }
        const pickLargest = (els) => {
            let bestRect = null;
            let bestArea = 0;
            for (const el of els) {
                const r = el.getBoundingClientRect();
                if (r.width < 180 || r.height < 180) continue;
                const ix = Math.max(0, Math.min(r.right, cRect.right) - Math.max(r.left, cRect.left));
                const iy = Math.max(0, Math.min(r.bottom, cRect.bottom) - Math.max(r.top, cRect.top));
                const area = ix * iy;
                if (area > bestArea) {
                    bestArea = area;
                    bestRect = r;
                }
            }
            return bestRect;
        };
        return pickLargest(container.querySelectorAll('video')) || pickLargest(getPostImages(container));
    }

    function positionActionBar(bar, container, isStory = false) {
        if (!bar || !container || isStory) return;
        const cRect = container.getBoundingClientRect();
        const mRect = getMediaPaneRect(container);
        if (mRect && (cRect.right - mRect.right) > 120) {
            bar.style.top = `${Math.max(10, Math.round(mRect.top - cRect.top + 10))}px`;
            bar.style.right = `${Math.max(12, Math.round(cRect.right - mRect.right + 12))}px`;
        } else {
            bar.style.top = '';
            bar.style.right = '';
        }
    }

    function positionSeekbar(seekbar, container, video, isStory = false) {
        if (!seekbar || !container || !video) return;
        const cRect = container.getBoundingClientRect();
        const vRect = video.getBoundingClientRect();
        const mRect = !isStory ? getMediaPaneRect(container) : null;
        const paneLeft = mRect ? Math.max(cRect.left, mRect.left) : cRect.left;
        const paneRight = mRect ? Math.min(cRect.right, mRect.right) : cRect.right;
        const paneBottom = mRect ? Math.min(cRect.bottom, mRect.bottom) : cRect.bottom;
        const clampedLeft = Math.max(paneLeft, vRect.left);
        const clampedRight = Math.min(paneRight, vRect.right);
        const clampedBottom = Math.min(paneBottom, vRect.bottom);
        const useClamped = (clampedRight - clampedLeft) >= 120;
        const effLeft = useClamped ? clampedLeft : paneLeft;
        const effRight = useClamped ? clampedRight : paneRight;
        const effBottom = useClamped ? clampedBottom : paneBottom;

        const leftOffset = Math.max(12, Math.round(effLeft - cRect.left + 12));
        const rightPad = isStory ? 12 : 56;
        const rightOffset = Math.max(rightPad, Math.round(cRect.right - effRight + rightPad));
        const bottomOffset = isStory ? 68 : Math.max(12, Math.round(cRect.bottom - effBottom + 12));
        seekbar.style.left = `${leftOffset}px`;
        seekbar.style.right = `${rightOffset}px`;
        seekbar.style.bottom = `${bottomOffset}px`;
    }

    function syncVideoSeekbar(container, isStory = false) {
        if (!container) return;
        let seekbar = container.querySelector(':scope > .ig-clean-seekbar');
        const removeSeekbar = () => {
            if (!seekbar) return;
            seekbar._igResizeObs?.disconnect();
            seekbar.remove();
        };
        if (!isIconEnabled('seekbar')) {
            removeSeekbar();
            return;
        }
        const video = findActiveVideo(container);

        if (!video) {
            removeSeekbar();
            return;
        }

        if (!seekbar) {
            seekbar = document.createElement('div');
            seekbar.className = 'ig-clean-seekbar';
            seekbar.innerHTML = `
                <button type="button" class="ig-clean-sb-btn ig-clean-sb-play" title="Play / Pause"></button>
                <button type="button" class="ig-clean-sb-btn ig-clean-sb-step" data-step="-0.04" title="Previous Frame (-0.04s)">‹</button>
                <input type="range" class="ig-clean-sb-range" min="0" max="1000" step="1" value="0" aria-label="Seek video">
                <button type="button" class="ig-clean-sb-btn ig-clean-sb-step" data-step="0.04" title="Next Frame (+0.04s)">›</button>
                <span class="ig-clean-sb-time">0:00 / 0:00</span>
                <button type="button" class="ig-clean-sb-btn ig-clean-sb-more" title="Pro Tools (Range, Sharpest Frame, Clip, Speed, PiP)">⋯</button>
                <span class="ig-clean-sb-pro" style="display:none;align-items:center;gap:4px;">
                    <button type="button" class="ig-clean-sb-btn ig-clean-sb-in" title="Set Range Start [">[</button>
                    <button type="button" class="ig-clean-sb-btn ig-clean-sb-out" title="Set Range End ]">]</button>
                    <button type="button" class="ig-clean-sb-btn ig-clean-sb-sharp" title="Find Best & Sharpest Frame in Range">✨</button>
                    <button type="button" class="ig-clean-sb-btn ig-clean-sb-sharp-full" title="Scan Entire Video for Sharpest Frames">✨Full</button>
                    <button type="button" class="ig-clean-sb-btn ig-clean-sb-skin" title="Find Sharpest Subject / Portrait Frames">🎯Focus</button>
                    <button type="button" class="ig-clean-sb-btn ig-clean-sb-clip" title="Export Short Clip (.webm) from Range">🎬</button>
                    <button type="button" class="ig-clean-sb-btn ig-clean-sb-speed" title="Playback Speed">1x</button>
                    <button type="button" class="ig-clean-sb-btn ig-clean-sb-pip" title="Picture-in-Picture">⧉</button>
                </span>
                <button type="button" class="ig-clean-sb-btn ig-clean-sb-settings" title="Settings">${SVG_GEAR}</button>
            `;
            // Prevent Instagram's video tap overlay from hijacking seekbar clicks/drags
            ['click', 'mousedown', 'pointerdown', 'touchstart'].forEach(evt => {
                seekbar.addEventListener(evt, (e) => e.stopPropagation());
            });
            container.appendChild(seekbar);

            const playBtn = seekbar.querySelector('.ig-clean-sb-play');
            const range = seekbar.querySelector('.ig-clean-sb-range');

            playBtn.addEventListener('click', (e) => {
                e.preventDefault();
                const vid = seekbar._igVideo;
                if (!vid) return;
                if (vid.paused) vid.play().catch(() => { });
                else vid.pause();
            });

            seekbar.querySelectorAll('.ig-clean-sb-step').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.preventDefault();
                    const vid = seekbar._igVideo;
                    if (!vid || !Number.isFinite(vid.duration)) return;
                    if (!vid.paused) vid.pause();
                    const delta = parseFloat(btn.dataset.step) || 0;
                    vid.currentTime = Math.min(vid.duration, Math.max(0, vid.currentTime + delta));
                });
            });

            range.addEventListener('pointerdown', () => {
                seekbar._igDragging = true;
                seekbar.classList.add('is-dragging');
            });
            window.addEventListener('pointerup', () => {
                seekbar._igDragging = false;
                seekbar.classList.remove('is-dragging');
            });
            range.addEventListener('input', () => {
                const vid = seekbar._igVideo;
                if (!vid || !Number.isFinite(vid.duration) || vid.duration <= 0) return;
                vid.currentTime = (parseFloat(range.value) / 1000) * vid.duration;
                const timeEl = seekbar.querySelector('.ig-clean-sb-time');
                if (timeEl) timeEl.textContent = `${formatSeekTime(vid.currentTime)} / ${formatSeekTime(vid.duration)}`;
            });

            seekbar.querySelector('.ig-clean-sb-more').addEventListener('click', (e) => {
                e.preventDefault();
                const pro = seekbar.querySelector('.ig-clean-sb-pro');
                if (pro) {
                    const open = pro.style.display === 'none';
                    pro.style.display = open ? 'inline-flex' : 'none';
                    seekbar.classList.toggle('is-pro-open', open);
                }
            });
            seekbar.querySelector('.ig-clean-sb-settings')?.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                showIconSettingsModal();
            });

            seekbar.querySelector('.ig-clean-sb-in').addEventListener('click', (e) => {
                e.preventDefault();
                const vid = seekbar._igVideo;
                if (!vid) return;
                seekbar._igRangeIn = vid.currentTime;
                e.currentTarget.style.color = '#4ade80';
                e.currentTarget.title = `Range Start: ${vid.currentTime.toFixed(2)}s`;
            });
            seekbar.querySelector('.ig-clean-sb-out').addEventListener('click', (e) => {
                e.preventDefault();
                const vid = seekbar._igVideo;
                if (!vid) return;
                seekbar._igRangeOut = vid.currentTime;
                e.currentTarget.style.color = '#4ade80';
                e.currentTarget.title = `Range End: ${vid.currentTime.toFixed(2)}s`;
            });
            seekbar.querySelector('.ig-clean-sb-sharp').addEventListener('click', (e) => {
                e.preventDefault();
                const vid = seekbar._igVideo;
                if (!vid || !Number.isFinite(vid.duration)) return;
                const halfWin = Math.max(1, Math.min(60, Number(featurePrefs.sharpestWindowSec) || 5)) / 2;
                const tIn = typeof seekbar._igRangeIn === 'number' ? seekbar._igRangeIn : Math.max(0, vid.currentTime - halfWin);
                const tOut = typeof seekbar._igRangeOut === 'number' ? seekbar._igRangeOut : Math.min(vid.duration, vid.currentTime + halfWin);
                findSharpestFrames(vid, tIn, tOut, e.currentTarget, false);
            });
            seekbar.querySelector('.ig-clean-sb-sharp-full').addEventListener('click', (e) => {
                e.preventDefault();
                const vid = seekbar._igVideo;
                if (!vid || !Number.isFinite(vid.duration)) return;
                findSharpestFrames(vid, 0, vid.duration, e.currentTarget, true, false);
            });
            seekbar.querySelector('.ig-clean-sb-skin').addEventListener('click', (e) => {
                e.preventDefault();
                const vid = seekbar._igVideo;
                if (!vid || !Number.isFinite(vid.duration)) return;
                findSharpestFrames(vid, 0, vid.duration, e.currentTarget, true, true);
            });
            seekbar.querySelector('.ig-clean-sb-clip').addEventListener('click', (e) => {
                e.preventDefault();
                const vid = seekbar._igVideo;
                if (!vid || !Number.isFinite(vid.duration)) return;
                const tIn = typeof seekbar._igRangeIn === 'number' ? seekbar._igRangeIn : vid.currentTime;
                const tOut = typeof seekbar._igRangeOut === 'number' ? seekbar._igRangeOut : Math.min(vid.duration, tIn + 3);
                recordShortClip(vid, tIn, tOut, e.currentTarget);
            });
            const speeds = [1, 1.25, 1.5, 2, 0.5];
            seekbar.querySelector('.ig-clean-sb-speed').addEventListener('click', (e) => {
                e.preventDefault();
                const vid = seekbar._igVideo;
                if (!vid) return;
                const cur = vid.playbackRate || 1;
                const next = speeds[(speeds.indexOf(cur) + 1) % speeds.length];
                vid.playbackRate = next;
                e.currentTarget.textContent = `${next}x`;
            });
            seekbar.querySelector('.ig-clean-sb-pip').addEventListener('click', async (e) => {
                e.preventDefault();
                const vid = seekbar._igVideo;
                if (!vid) return;
                try {
                    if (document.pictureInPictureElement) await document.exitPictureInPicture();
                    else if (vid.requestPictureInPicture) await vid.requestPictureInPicture();
                } catch (_) { }
            });
        }

        if (seekbar._igVideo !== video) {
            seekbar._igVideo = video;
            if (!video.dataset.igSeekBound) {
                video.dataset.igSeekBound = '1';
                const updateFromVideo = () => {
                    const sb = container.querySelector(':scope > .ig-clean-seekbar');
                    if (!sb || sb._igVideo !== video) return;
                    const playBtn = sb.querySelector('.ig-clean-sb-play');
                    const range = sb.querySelector('.ig-clean-sb-range');
                    const timeEl = sb.querySelector('.ig-clean-sb-time');
                    if (playBtn) {
                        playBtn.textContent = video.paused ? '▶' : '❚❚';
                    }
                    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
                    const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
                    if (range && !sb._igDragging) {
                        range.value = dur > 0 ? String(Math.round((cur / dur) * 1000)) : '0';
                    }
                    if (timeEl) {
                        timeEl.textContent = `${formatSeekTime(cur)} / ${formatSeekTime(dur)}`;
                    }
                    positionSeekbar(sb, container, video, isStory);
                    const bar = container.querySelector(':scope > .ig-clean-bar');
                    if (bar) positionActionBar(bar, container, isStory);
                };
                video.addEventListener('timeupdate', updateFromVideo);
                video.addEventListener('play', updateFromVideo);
                video.addEventListener('pause', updateFromVideo);
                video.addEventListener('loadedmetadata', updateFromVideo);
                video.addEventListener('seeked', updateFromVideo);
            }
        }
        if (typeof ResizeObserver === 'function' && !seekbar._igResizeObs) {
            seekbar._igResizeObs = new ResizeObserver(() => {
                const vid = seekbar._igVideo;
                if (vid && seekbar.isConnected) {
                    positionSeekbar(seekbar, container, vid, isStory);
                    const bar = container.querySelector(':scope > .ig-clean-bar');
                    if (bar) positionActionBar(bar, container, isStory);
                }
            });
            seekbar._igResizeObs.observe(container);
            seekbar._igResizeObs.observe(video);
        }

        // Sync initial UI state
        const playBtn = seekbar.querySelector('.ig-clean-sb-play');
        const range = seekbar.querySelector('.ig-clean-sb-range');
        const timeEl = seekbar.querySelector('.ig-clean-sb-time');
        const speedBtn = seekbar.querySelector('.ig-clean-sb-speed');
        if (playBtn) playBtn.textContent = video.paused ? '▶' : '❚❚';
        if (speedBtn) speedBtn.textContent = `${video.playbackRate || savedSpeed || 1}x`;
        const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
        if (range && !seekbar._igDragging) range.value = dur > 0 ? String(Math.round((cur / dur) * 1000)) : '0';
        if (timeEl) timeEl.textContent = `${formatSeekTime(cur)} / ${formatSeekTime(dur)}`;

        // Toggle optional seekbar buttons per user preferences
        const showStep = isFeatureEnabled('seekbarFrameStep');
        const showPro = isFeatureEnabled('seekbarProTools');
        const showSbSettings = isFeatureEnabled('seekbarSettingsBtn');
        seekbar.querySelectorAll('.ig-clean-sb-step').forEach(el => {
            el.style.display = showStep ? '' : 'none';
        });
        const moreBtn = seekbar.querySelector('.ig-clean-sb-more');
        const proSpan = seekbar.querySelector('.ig-clean-sb-pro');
        if (moreBtn) moreBtn.style.display = showPro ? '' : 'none';
        if (proSpan && !showPro) {
            proSpan.style.display = 'none';
            seekbar.classList.remove('is-pro-open');
        }
        const sbSettingsBtn = seekbar.querySelector('.ig-clean-sb-settings');
        if (sbSettingsBtn) sbSettingsBtn.style.display = showSbSettings ? '' : 'none';

        positionSeekbar(seekbar, container, video, isStory);
    }

    function injectButtons(container, isStory = false) {
        if (!container) return;
        container.querySelectorAll('video').forEach(v => enhanceVideo(v, container));

        let bar = container.querySelector(':scope > .ig-clean-bar');
        if (!bar) {
            if (container.querySelector('.ig-clean-bar') || container.parentElement?.closest('[data-ig-clean-attached]')) return;
            const rect = container.getBoundingClientRect();
            if (rect.width < 180 || rect.height < 180) return;

            container.dataset.igCleanAttached = '1';
            if (getComputedStyle(container).position === 'static') {
                container.style.position = 'relative';
            }

            bar = document.createElement('div');
            bar.className = `ig-clean-bar${isStory ? ' ig-clean-story' : ''}`;
            container.appendChild(bar);
        }

        const hasVideo = Boolean(container.querySelector('video'));
        const specByKey = {
            media: { key: 'media', show: true, svg: SVG_DL, title: 'Download Highest Quality', cls: 'ig-clean-dl-btn', action: (b) => handleAction(container, 'media', b) },
            newtab: { key: 'newtab', show: true, svg: SVG_TAB, title: 'Open Highest Quality in New Tab', cls: 'ig-clean-tab-btn', action: (b) => handleAction(container, 'newtab', b) },
            tagged: { key: 'tagged', show: isStory, svg: SVG_AT, title: 'Tagged Profiles in Story', cls: 'ig-clean-at-btn', action: (b) => handleAction(container, 'tagged', b) },
            all: { key: 'all', show: true, svg: SVG_ALL, title: isStory ? 'Open Story / Highlight Picker' : 'Open Visual Media & Thumbnail Picker', cls: 'ig-clean-all-btn', action: (b) => handleAction(container, 'all', b) },
            thumb: { key: 'thumb', show: hasVideo, svg: SVG_TH, title: 'Download Thumbnail', cls: 'ig-clean-th-btn', action: (b) => handleAction(container, 'thumb', b) },
            thumb_newtab: { key: 'thumb_newtab', show: hasVideo, svg: SVG_EYE, title: 'Preview Thumbnail in New Tab', cls: 'ig-clean-eye-btn', action: (b) => handleAction(container, 'thumb_newtab', b) },
            frame: { key: 'frame', show: hasVideo, svg: SVG_FRAME, title: 'Capture Current Video Frame (PNG)', cls: 'ig-clean-frame-btn', action: (b) => handleAction(container, 'frame', b) },
            frame_newtab: { key: 'frame_newtab', show: hasVideo, svg: SVG_FRAME_EYE, title: 'Preview Current Video Frame in New Tab', cls: 'ig-clean-frame-eye-btn', action: (b) => handleAction(container, 'frame_newtab', b) },
            settings: { key: 'settings', show: true, svg: SVG_GEAR, title: 'Customize Toolbar Icons', cls: 'ig-clean-settings-btn', action: () => showIconSettingsModal() }
        };
        const buttonSpecs = iconOrder
            .map(k => specByKey[k])
            .filter(spec => spec && spec.show && isIconEnabled(spec.key));

        const keySig = buttonSpecs.map(s => s.key).join(',');
        if (bar.dataset.igKeySig !== keySig) {
            bar.dataset.igKeySig = keySig;
            bar.replaceChildren(...buttonSpecs.map(s => makeBtn(s.svg, s.title, s.cls, s.action)));
        }
        bar.style.display = buttonSpecs.length > 0 ? '' : 'none';

        positionActionBar(bar, container, isStory);

        container.classList.toggle('ig-clean-always-visible', !isFeatureEnabled('hoverOnlyControls'));

        if (!container.dataset.igHoverBound) {
            container.dataset.igHoverBound = '1';
            let storyLeaveTimer = null;
            const scheduleStoryLeave = () => {
                clearTimeout(storyLeaveTimer);
                storyLeaveTimer = setTimeout(() => {
                    if (!container.querySelector(':scope > .ig-clean-bar:hover, :scope > .ig-clean-seekbar:hover')) {
                        container.classList.remove('ig-clean-media-hover');
                    }
                }, 120);
            };
            const updateHover = (e) => {
                const mRect = !isStory ? getMediaPaneRect(container) : container.getBoundingClientRect();
                const overMedia = mRect &&
                    e.clientX >= mRect.left && e.clientX <= mRect.right &&
                    e.clientY >= mRect.top && e.clientY <= mRect.bottom;
                const overUi = Boolean(e.target?.closest?.('.ig-clean-bar, .ig-clean-seekbar'));
                const active = Boolean(overMedia || overUi);

                if (isStory) {
                    if (active) {
                        clearTimeout(storyLeaveTimer);
                        container.classList.add('ig-clean-media-hover');
                    } else {
                        scheduleStoryLeave();
                    }
                    return;
                }

                container.classList.toggle('ig-clean-media-hover', active);
            };
            container.addEventListener('mousemove', updateHover, { passive: true });
            container.addEventListener('mouseenter', updateHover, { passive: true });
            container.addEventListener('pointerdown', updateHover, { passive: true });
            container.addEventListener('mouseleave', () => {
                if (isStory) {
                    scheduleStoryLeave();
                } else {
                    container.classList.remove('ig-clean-media-hover');
                }
            }, { passive: true });
            container.addEventListener('transitionend', () => {
                syncVideoSeekbar(container, isStory);
            }, { passive: true });
        }

        if (!isStory) {
            const { ul } = getCarouselInfo(container);
            const vp = ul ? getCarouselViewport(container, ul) : null;
            if (vp && !vp.dataset.igScrollBound) {
                vp.dataset.igScrollBound = '1';
                vp.addEventListener('scroll', () => {
                    syncVideoSeekbar(container, isStory);
                }, { passive: true });
            }
        }

        syncVideoSeekbar(container, isStory);
    }

    function injectProfileAvatarButton() {
        if (!/^\/[A-Za-z0-9._]+\/?(reels|tagged|saved)?\/?$/.test(location.pathname)) return;
        const avatarImg = document.querySelector('header img[alt]');
        if (!avatarImg) return;
        const box = avatarImg.closest('span, div[role="button"], a')?.parentElement || avatarImg.parentElement;
        if (!box || box.dataset.igAvatarAttached) return;

        box.dataset.igAvatarAttached = '1';
        if (getComputedStyle(box).position === 'static') box.style.position = 'relative';

        const bar = document.createElement('div');
        bar.className = 'ig-clean-bar ig-clean-avatar';
        bar.appendChild(makeBtn(SVG_DL, 'Download HD Profile Picture', '', (b) => handleAvatarAction(avatarImg, false, b)));
        bar.appendChild(makeBtn(SVG_TAB, 'Open HD Profile Picture in New Tab', '', (b) => handleAvatarAction(avatarImg, true, b)));
        box.appendChild(bar);
    }

    function findNonArticleFeedCards() {
        if (location.pathname.startsWith('/explore')) return [];
        const main = document.querySelector('section > main');
        if (!main) return [];

        const cards = new Set();
        const permalinks = main.querySelectorAll('a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"]');
        for (const a of permalinks) {
            if (a.closest('article')) continue;
            if (a.querySelector('img, video')) continue; // Skip grid thumbnail tiles (Explore, Profile, Saved)
            if (!extractShortcodeFromHref(a.getAttribute('href') || '')) continue;
            let el = a.parentElement;
            while (el && el !== main) {
                const r = el.getBoundingClientRect();
                const hasMedia = el.querySelector('video') || getPostImages(el).length > 0;
                // Stop at the tightest post card containing media + permalink without wrapping sibling posts
                const linkCount = new Set(
                    [...el.querySelectorAll('a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"]')]
                        .map(x => extractShortcodeFromHref(x.getAttribute('href') || ''))
                        .filter(Boolean)
                ).size;
                if (linkCount > 1) break;
                if (hasMedia && r.width >= 260 && r.height >= 260) {
                    cards.add(el);
                    break;
                }
                el = el.parentElement;
            }
        }
        return [...cards];
    }

    function attachProfileBulkButton() {
        if (!isFeatureEnabled('enableProfileBulk')) return;
        const header = document.querySelector('main header');
        if (!header || header.querySelector('.ig-clean-bulk-btn')) return;
        if (location.pathname.startsWith('/p/') || location.pathname.startsWith('/reel/') || location.pathname.startsWith('/direct/')) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ig-clean-modal-btn ig-clean-bulk-btn';
        btn.textContent = '⬇ Bulk Grid';
        btn.title = 'Open Visual Picker for loaded profile grid posts';
        btn.style.cssText = 'margin:8px 0 0 8px;padding:5px 12px;font-size:12px;border-radius:999px;cursor:pointer;';
        btn.addEventListener('click', () => {
            const links = [...document.querySelectorAll('main a[href*="/p/"], main a[href*="/reel/"]')];
            const entries = [];
            const seen = new Set();
            for (const a of links) {
                const code = extractShortcodeFromHref(a.getAttribute('href') || '');
                if (!code || seen.has(code)) continue;
                seen.add(code);
                const img = a.querySelector('img');
                const cached = mediaByShortcode.get(code);
                const bestImg = cached ? pickBestImage(cached) : null;
                const bestVid = cached ? pickBestVideo(cached) : null;
                const url = bestVid?.url || bestImg?.url || img?.src;
                if (!url) continue;
                entries.push({
                    url,
                    previewUrl: bestImg?.url || img?.src || url,
                    thumbUrl: bestImg?.url || img?.src || null,
                    isVideo: Boolean(bestVid),
                    label: code,
                    filename: `${code}.${bestVid ? 'mp4' : 'jpg'}`
                });
            }
            if (!entries.length) return alert('Scroll down to load profile posts first.');
            openPickerModal(`Profile Grid (${entries.length} loaded)`, entries);
        });
        header.appendChild(btn);
    }

    function attachDmMediaButtons() {
        if (!isFeatureEnabled('enableDmSupport') || !location.pathname.startsWith('/direct/')) return;
        document.querySelectorAll('main [role="grid"] img, main [role="grid"] video').forEach(el => {
            const rect = el.getBoundingClientRect();
            if (rect.width < 90 || rect.height < 90) return;
            const host = el.closest('div[role="button"], div[tabindex], div');
            if (!host || host.dataset.igDmAttached) return;
            host.dataset.igDmAttached = '1';
            if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ig-clean-btn ig-clean-dm-dl';
            btn.innerHTML = SVG_DL;
            btn.title = 'Download DM Media';
            btn.style.cssText = 'position:absolute;top:6px;right:6px;z-index:99;width:28px;height:28px;border-radius:50%;background:rgba(0,0,0,0.65);color:#fff;border:1px solid rgba(255,255,255,0.2);display:flex;align-items:center;justify-content:center;cursor:pointer;';
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const src = el.tagName === 'VIDEO' ? (el.currentSrc || el.src) : el.src;
                if (src) downloadFile(src, `ig_dm_${Date.now()}.${el.tagName === 'VIDEO' ? 'mp4' : 'jpg'}`);
            });
            host.appendChild(btn);
        });
    }

    function scanAndAttach() {
        applyCleanFeedRules();
        attachDmMediaButtons();
        scanEmbeddedScripts();
        autoClickViewStoryConfirm();
        injectProfileAvatarButton();

        // Standard feed & dialog <article> posts
        document.querySelectorAll('article').forEach(art => {
            if (art.querySelector('video, img')) injectButtons(art);
        });

        // Single-post foreground <hr> layout (strict selector matching ig-helper, never random feed dividers)
        if (/^\/(?:[^/]+\/)?(?:p|reel|reels)\//.test(location.pathname)) {
            const hrs = document.querySelectorAll('section > main > div > div > div > div > div > hr');
            for (const hr of hrs) {
                if (hr.getClientRects().length === 0) continue;
                const root = hr.parentElement?.parentElement?.parentElement?.parentElement;
                if (root && !root.querySelector('article') && root.querySelector('video, img')) {
                    injectButtons(root);
                    break;
                }
            }
        }

        // Fallback for non-<article> homepage feed A/B layouts (handles mixed feeds too)
        if (location.pathname === '/') {
            findNonArticleFeedCards().forEach(card => {
                if (!card.querySelector('.ig-clean-bar')) injectButtons(card);
            });
        }

        if (location.pathname.startsWith('/explore')) {
            document.querySelectorAll('main .ig-clean-bar, main .ig-clean-seekbar').forEach(el => {
                if (!el.closest('[role="dialog"]')) el.remove();
            });
        }

        if (location.pathname.startsWith('/reels/')) {
            const dialog = document.querySelector('div[role="dialog"]');
            const rootScope = dialog || document;
            rootScope.querySelectorAll('section video, video').forEach(v => {
                if (v.closest('a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"]')) return;
                if (!dialog && v.closest('[aria-hidden="true"]')) return;
                let box = v.parentElement;
                while (box && box !== document.body) {
                    const r = box.getBoundingClientRect();
                    if (r.width >= 200 && r.height >= 320 && box.querySelector('a[href*="/reel"], button, svg')) {
                        break;
                    }
                    box = box.parentElement;
                }
                if (box && box !== document.body && !box.querySelector('video ~ video')) {
                    injectButtons(box);
                } else if (v.parentElement) {
                    injectButtons(v.parentElement);
                }
            });
        }

        if (location.pathname.startsWith('/stories/')) {
            const vw = window.innerWidth || 1280;
            const vh = window.innerHeight || 800;
            let activeEl = null;
            let bestScore = -1;
            document.querySelectorAll('section video, section img').forEach(el => {
                const r = el.getBoundingClientRect();
                if (r.width < 220 || r.height < 300) return;
                const ix = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
                const iy = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
                const area = ix * iy;
                if (area <= 0) return;
                // Prefer <video> over poster <img> and prefer the centered active story
                const centerDist = Math.abs(((r.left + r.right) / 2) - (vw / 2));
                const score = area + (el.tagName === 'VIDEO' ? 50000 : 0) - centerDist * 100;
                if (score > bestScore) {
                    bestScore = score;
                    activeEl = el;
                }
            });
            if (activeEl) {
                const er = activeEl.getBoundingClientRect();
                let box = activeEl.parentElement;
                let candidate = box;
                while (box && box !== document.body && box.tagName !== 'SECTION') {
                    const br = box.getBoundingClientRect();
                    if (br.width > vw * 0.65 || br.width < er.width - 10) break;
                    if (br.width >= 220 && br.height >= 300) {
                        candidate = box;
                    }
                    box = box.parentElement;
                }
                box = candidate || activeEl.parentElement;
                if (box) injectButtons(box, true);
            }
        }
    }

    function initUI() {
        GM_addStyle(`
            .ig-clean-bar {
                position: absolute;
                top: 46px;
                right: 12px;
                z-index: 9999;
                display: flex;
                align-items: center;
                gap: 2px;
                padding: 2px 5px;
                background: rgba(18, 18, 22, 0.38);
                backdrop-filter: blur(8px);
                -webkit-backdrop-filter: blur(8px);
                border: 1px solid rgba(255, 255, 255, 0.08);
                border-radius: 999px;
                box-shadow: 0 2px 6px rgba(0, 0, 0, 0.18);
                opacity: 0;
                pointer-events: none;
                transition: opacity 0.18s ease;
            }
            .ig-clean-bar.ig-clean-story {
                top: 64px;
                right: 12px;
            }
            .ig-clean-bar.ig-clean-avatar {
                top: auto;
                bottom: 4px;
                right: 4px;
                opacity: 0.85;
                pointer-events: auto;
            }
            .ig-clean-btn {
                width: 24px;
                height: 24px;
                padding: 0;
                border: none;
                background: transparent;
                color: #fff;
                opacity: 0.72;
                display: flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
                filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.75));
                transition: transform 0.15s ease, opacity 0.15s ease;
            }
            .ig-clean-btn svg {
                width: 14px;
                height: 14px;
                display: block;
            }
            .ig-clean-btn:hover {
                opacity: 1;
                transform: scale(1.1);
            }
            .ig-clean-btn.is-loading {
                opacity: 0.55;
                pointer-events: none;
                animation: igCleanPulse 0.8s ease-in-out infinite;
            }
            .ig-clean-seekbar {
                position: absolute;
                bottom: 12px;
                left: 12px;
                right: 12px;
                z-index: 9999;
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 6px;
                max-width: calc(100% - 24px);
                box-sizing: border-box;
                padding: 5px 10px;
                background: rgba(18, 18, 22, 0.54);
                backdrop-filter: blur(8px);
                -webkit-backdrop-filter: blur(8px);
                border: 1px solid rgba(255, 255, 255, 0.12);
                border-radius: 14px;
                box-shadow: 0 2px 10px rgba(0, 0, 0, 0.28);
                pointer-events: none;
                opacity: 0;
                transition: opacity 0.18s ease;
            }
            [data-ig-clean-attached].ig-clean-always-visible > .ig-clean-bar,
            [data-ig-clean-attached].ig-clean-always-visible > .ig-clean-seekbar,
            [data-ig-clean-attached].ig-clean-media-hover > .ig-clean-bar,
            [data-ig-clean-attached].ig-clean-media-hover > .ig-clean-seekbar,
            .ig-clean-bar:hover,
            .ig-clean-bar:focus-within,
            .ig-clean-seekbar:hover,
            .ig-clean-seekbar:focus-within,
            .ig-clean-seekbar.is-dragging,
            .ig-clean-seekbar.is-pro-open {
                opacity: 1;
                pointer-events: auto;
            }
            .ig-clean-sb-settings {
                display: inline-flex;
                align-items: center;
                justify-content: center;
            }
            .ig-clean-sb-settings svg {
                width: 13px;
                height: 13px;
                display: block;
            }
            .ig-clean-sb-btn {
                border: none;
                background: transparent;
                color: #fff;
                font-size: 12px;
                font-weight: 700;
                line-height: 1;
                padding: 3px 5px;
                cursor: pointer;
                opacity: 0.88;
            }
            .ig-clean-sb-btn:hover {
                opacity: 1;
                transform: scale(1.1);
            }
            .ig-clean-sb-step {
                font-size: 16px;
                padding: 0 4px;
            }
            .ig-clean-sb-range {
                flex: 1;
                min-width: 40px;
                height: 4px;
                accent-color: #fff;
                cursor: pointer;
                margin: 0;
            }
            .ig-clean-sb-time {
                color: rgba(255, 255, 255, 0.88);
                font-size: 11px;
                font-variant-numeric: tabular-nums;
                white-space: nowrap;
                user-select: none;
            }
            @keyframes igCleanPulse {
                0%, 100% { transform: scale(1); opacity: 0.5; }
                50% { transform: scale(1.12); opacity: 1; }
            }
            .ig-clean-modal-backdrop {
                position: fixed;
                inset: 0;
                z-index: 999999;
                background: rgba(0, 0, 0, 0.72);
                backdrop-filter: blur(8px);
                -webkit-backdrop-filter: blur(8px);
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 16px;
                animation: igCleanBackdropIn 0.16s ease-out;
            }
            @keyframes igCleanBackdropIn {
                from { opacity: 0; }
                to { opacity: 1; }
            }
            @keyframes igCleanModalIn {
                from { opacity: 0; transform: scale(0.96) translateY(6px); }
                to { opacity: 1; transform: scale(1) translateY(0); }
            }
            .ig-clean-modal {
                width: 100%;
                max-width: 680px;
                max-height: 85vh;
                background: #18191c;
                color: #f5f5f5;
                border: 1px solid #2e3036;
                border-radius: 12px;
                box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55);
                display: flex;
                flex-direction: column;
                overflow: hidden;
                font-family: system-ui, -apple-system, sans-serif;
                animation: igCleanModalIn 0.18s cubic-bezier(0.16, 1, 0.3, 1);
            }
            .ig-clean-modal.ig-clean-modal-sm {
                max-width: 360px;
            }
            .ig-clean-modal-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 12px 16px;
                border-bottom: 1px solid #2e3036;
                font-weight: 600;
                font-size: 14px;
            }
            .ig-clean-modal-close {
                background: none;
                border: none;
                color: #aaa;
                font-size: 18px;
                cursor: pointer;
            }
            .ig-clean-modal-close:hover { color: #fff; }
            .ig-clean-modal-actions {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 10px;
                padding: 10px 16px;
                border-bottom: 1px solid #2e3036;
                font-size: 13px;
            }
            .ig-clean-select-all {
                margin-right: auto;
                cursor: pointer;
                user-select: none;
            }
            .ig-clean-modal-btn {
                padding: 6px 12px;
                border-radius: 6px;
                border: 1px solid #3c3f47;
                background: #26282e;
                color: #fff;
                font-size: 12px;
                cursor: pointer;
            }
            .ig-clean-modal-btn.primary {
                background: #0095f6;
                border-color: #0095f6;
            }
            .ig-clean-modal-btn.primary:disabled {
                opacity: 0.45;
                cursor: not-allowed;
            }
            .ig-clean-modal-grid {
                padding: 14px;
                overflow-y: auto;
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(135px, 1fr));
                gap: 12px;
            }
            .ig-clean-card {
                position: relative;
                background: #22242a;
                border-radius: 8px;
                overflow: hidden;
                border: 1.5px solid #32353d;
                transition: border-color 0.15s ease, box-shadow 0.15s ease;
            }
            .ig-clean-card.is-selected {
                border-color: #0095f6;
                box-shadow: 0 0 0 1px rgba(0, 149, 246, 0.5), 0 4px 14px rgba(0, 149, 246, 0.22);
            }
            .ig-clean-card-cb {
                position: absolute;
                top: 6px;
                left: 6px;
                z-index: 2;
                width: 16px;
                height: 16px;
                cursor: pointer;
            }
            .ig-clean-card-thumb {
                position: relative;
                aspect-ratio: 1 / 1;
                cursor: pointer;
                background: #111;
            }
            .ig-clean-card-thumb img {
                width: 100%;
                height: 100%;
                object-fit: cover;
                display: block;
            }
            .ig-clean-card-badge {
                position: absolute;
                bottom: 6px;
                right: 6px;
                background: rgba(0, 0, 0, 0.75);
                color: #fff;
                font-size: 10px;
                padding: 2px 5px;
                border-radius: 4px;
            }
            .ig-clean-card-footer {
                display: flex;
                border-top: 1px solid #32353d;
            }
            .ig-clean-card-footer button {
                flex: 1;
                padding: 6px 4px;
                border: none;
                background: transparent;
                color: #ddd;
                font-size: 11px;
                cursor: pointer;
            }
            .ig-clean-card-footer button:hover {
                background: #2f323b;
                color: #fff;
            }
            .ig-clean-tag-list {
                padding: 12px 16px;
                max-height: 60vh;
                overflow-y: auto;
                display: flex;
                flex-direction: column;
                gap: 8px;
            }
            .ig-clean-tag-item {
                color: #4db5ff;
                text-decoration: none;
                font-size: 14px;
                padding: 6px 8px;
                border-radius: 6px;
                background: #22242a;
            }
            .ig-clean-tag-item:hover {
                background: #2d3038;
            }
            .ig-clean-empty {
                color: #999;
                font-size: 13px;
                padding: 8px 0;
            }
            .ig-clean-settings-list {
                padding: 10px 14px;
                max-height: 60vh;
                overflow-y: auto;
                display: flex;
                flex-direction: column;
                gap: 6px;
            }
            .ig-clean-settings-row {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 7px 10px;
                border-radius: 8px;
                background: #22242a;
                cursor: pointer;
                user-select: none;
                transition: background 0.15s ease;
            }
            .ig-clean-settings-row:hover {
                background: #2b2e36;
            }
            .ig-clean-settings-row input[type="checkbox"] {
                width: 16px;
                height: 16px;
                accent-color: #0095f6;
                cursor: pointer;
                flex-shrink: 0;
            }
            .ig-clean-settings-icon {
                width: 24px;
                height: 24px;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                color: #fff;
                opacity: 0.9;
                flex-shrink: 0;
            }
            .ig-clean-settings-text {
                display: flex;
                flex-direction: column;
                gap: 1px;
                min-width: 0;
            }
            .ig-clean-settings-title {
                font-size: 13px;
                color: #f2f2f2;
                font-weight: 500;
            }
            .ig-clean-settings-note {
                font-size: 11px;
                color: #9aa0a6;
            }
            .ig-clean-settings-row.is-dragging {
                opacity: 0.45;
            }
            .ig-clean-settings-row.is-drag-over {
                outline: 1.5px dashed #0095f6;
                background: #28303d;
            }
            .ig-clean-drag-handle {
                color: #777d87;
                font-size: 14px;
                line-height: 1;
                cursor: grab;
                padding: 0 2px;
                flex-shrink: 0;
            }
            .ig-clean-drag-handle:active {
                cursor: grabbing;
            }
            .ig-clean-move-btns {
                display: flex;
                align-items: center;
                gap: 4px;
                margin-left: auto;
                flex-shrink: 0;
            }
            .ig-clean-move-btn {
                width: 24px;
                height: 24px;
                border: 1px solid #3c3f47;
                border-radius: 5px;
                background: #1b1d22;
                color: #ddd;
                font-size: 10px;
                line-height: 1;
                cursor: pointer;
                display: inline-flex;
                align-items: center;
                justify-content: center;
            }
            .ig-clean-move-btn:hover:not(:disabled) {
                background: #323640;
                color: #fff;
            }
            .ig-clean-move-btn:disabled {
                opacity: 0.3;
                cursor: default;
            }
            .ig-clean-settings-sep {
                height: 1px;
                background: #2e3036;
                margin: 4px 0;
            }
            .ig-clean-zoom-backdrop {
                background: rgba(8, 8, 12, 0.92);
                padding: 0;
            }
            .ig-clean-zoom-bar {
                position: fixed;
                top: 16px;
                right: 16px;
                z-index: 1000001;
                display: flex;
                gap: 8px;
                align-items: center;
            }
            .ig-clean-zoom-stage {
                width: 100vw;
                height: 100vh;
                display: flex;
                align-items: center;
                justify-content: center;
                overflow: hidden;
            }
            .ig-clean-zoom-img {
                max-width: 94vw;
                max-height: 90vh;
                object-fit: contain;
                border-radius: 6px;
                cursor: zoom-in;
                user-select: none;
                box-shadow: 0 18px 48px rgba(0, 0, 0, 0.65);
            }
            .ig-clean-zoom-img.is-100 {
                max-width: none;
                max-height: none;
                border-radius: 0;
                cursor: grab;
            }
            .ig-clean-zoom-media {
                max-width: 94vw;
                max-height: 90vh;
                border-radius: 6px;
                box-shadow: 0 18px 48px rgba(0, 0, 0, 0.65);
            }
        `);

        if (typeof GM_registerMenuCommand === 'function') {
            GM_registerMenuCommand('Customize Toolbar Icons', showIconSettingsModal);
        }

        const findShortcutTarget = () => {
            const hovered = document.querySelector('[data-ig-clean-attached].ig-clean-media-hover');
            if (hovered) return hovered;
            const dialog = document.querySelector('div[role="dialog"] [data-ig-clean-attached]');
            if (dialog) return dialog;
            const cy = (window.innerHeight || 800) / 2;
            const cx = (window.innerWidth || 1280) / 2;
            let best = null;
            let bestDist = Infinity;
            document.querySelectorAll('[data-ig-clean-attached]').forEach(el => {
                const r = el.getBoundingClientRect();
                if (r.width < 150 || r.height < 150) return;
                if (r.bottom < 0 || r.top > (window.innerHeight || 800)) return;
                const d = Math.hypot((r.left + r.right) / 2 - cx, (r.top + r.bottom) / 2 - cy);
                if (d < bestDist) {
                    bestDist = d;
                    best = el;
                }
            });
            return best;
        };

        document.addEventListener('click', (e) => {
            if (!e.altKey || e.button !== 0) return;
            const container = e.target?.closest?.('[data-ig-clean-attached]');
            if (!container || e.target.closest('.ig-clean-bar, .ig-clean-seekbar, a, button')) return;
            e.preventDefault();
            e.stopPropagation();
            handleAction(container, 'zoom');
        }, true);

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                closeModals();
                return;
            }
            if (!isFeatureEnabled('enableKeyboardShortcuts')) return;
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            const t = e.target;
            if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
            if (document.querySelector('.ig-clean-modal-backdrop')) return;

            const key = e.key.toLowerCase();
            if (e.shiftKey && key === 's') {
                e.preventDefault();
                showIconSettingsModal();
                return;
            }
            if (e.shiftKey) return;

            const container = findShortcutTarget();
            if (!container) return;
            const vid = findActiveVideo(container);

            if (key === ' ' || key === 'k') {
                if (!vid) return;
                e.preventDefault();
                if (vid.paused) vid.play().catch(() => { });
                else vid.pause();
            } else if (key === 'j' || key === 'l' || ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && getCarouselInfo(container).slides.length <= 1)) {
                if (!vid || !Number.isFinite(vid.duration)) return;
                e.preventDefault();
                const delta = (key === 'j' || e.key === 'ArrowLeft') ? -5 : 5;
                vid.currentTime = Math.min(vid.duration, Math.max(0, vid.currentTime + delta));
            } else if (e.key === ',' || e.key === '.') {
                if (!vid || !Number.isFinite(vid.duration)) return;
                e.preventDefault();
                if (!vid.paused) vid.pause();
                vid.currentTime = Math.min(vid.duration, Math.max(0, vid.currentTime + (e.key === ',' ? -0.04 : 0.04)));
            } else if (key === 'm') {
                if (!vid) return;
                e.preventDefault();
                vid.muted = !vid.muted;
            } else if (key === 'd') {
                e.preventDefault();
                handleAction(container, 'media');
            } else if (key === 'z') {
                e.preventDefault();
                handleAction(container, 'zoom');
            }
        });

        scanAndAttach();

        let scanTimer = null;
        const scheduleScan = (delay = 150) => {
            clearTimeout(scanTimer);
            scanTimer = setTimeout(scanAndAttach, delay);
        };

        const relevantMutation = (mutations) => {
            for (const m of mutations) {
                for (const node of m.addedNodes) {
                    if (node.nodeType !== 1) continue;
                    const tag = node.tagName;
                    if (tag === 'ARTICLE' || tag === 'VIDEO' || tag === 'IMG' || tag === 'SCRIPT' || tag === 'SECTION' || tag === 'MAIN') {
                        return true;
                    }
                    if (node.querySelector?.('article, video, img, script[type="application/json"], hr')) {
                        return true;
                    }
                }
            }
            return false;
        };

        const obs = new MutationObserver((mutations) => {
            if (relevantMutation(mutations)) scheduleScan(150);
        });
        obs.observe(document.body, { childList: true, subtree: true });

        window.addEventListener('popstate', () => {
            cachedTokens = null;
            scheduleScan(120);
        });
        if (window.navigation && typeof window.navigation.addEventListener === 'function') {
            window.navigation.addEventListener('currententrychange', () => {
                cachedTokens = null;
                scheduleScan(120);
            });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initUI, { once: true });
    } else {
        initUI();
    }
})();
