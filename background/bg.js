(() => {
  "use strict";

  const {
    cleanTrackId,
    buildDownloadFilename,
    buildFallbackFilename
  } = globalThis.YaMusicFilename;

  const {
    YANDEX_HEADERS,
    normalizeCoverUrl,
    buildFileInfoUrl,
    parseApiTrackMetadata,
    mergeTrackMetadata
  } = globalThis.YaMusicApi;

  const { packageAudioBuffer } = globalThis.YaMusicTagger;

  const OFFSCREEN_PATH = "offscreen/offscreen.html";
  const TRACK_META_TTL_MS = 15 * 60 * 1000;
  const MAX_TRACK_META_CACHE = 500;
  const PENDING_TTL_MS = 15 * 60 * 1000;
  const UUID_BASENAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[a-z0-9]+)?$/i;
  const YANDEX_HOST_RE = /^(next\.)?music\.yandex\.(ru|kz|by|uz|com)$/;

  const promisify = (fn) => (...args) =>
    new Promise((resolve, reject) => {
      try {
        fn(...args, (result) => {
          if (chrome.runtime.lastError) reject(chrome.runtime.lastError);
          else resolve(result);
        });
      } catch (err) {
        reject(err);
      }
    });

  const storage = {
    get: promisify(chrome.storage.local.get.bind(chrome.storage.local)),
    set: promisify(chrome.storage.local.set.bind(chrome.storage.local)),
    remove: promisify(chrome.storage.local.remove.bind(chrome.storage.local)),
    async isEmpty(key) {
      const data = await this.get(key);
      return data == null || (typeof data === "object" && Object.keys(data).length === 0);
    }
  };

  const tabsApi = {
    query: promisify(chrome.tabs.query.bind(chrome.tabs)),
    create: promisify(chrome.tabs.create.bind(chrome.tabs)),
    remove: promisify(chrome.tabs.remove.bind(chrome.tabs)),
    reload: promisify(chrome.tabs.reload.bind(chrome.tabs)),
    update: promisify(chrome.tabs.update.bind(chrome.tabs))
  };

  const nowMs = () => Date.now();
  const toUtcString = (zero) => (zero === 0 ? new Date(0) : new Date()).toUTCString();
  const hasAllUrlsPermission = () =>
    new Promise((resolve) => {
      chrome.permissions.getAll((perms) => {
        resolve(Boolean(perms?.origins?.includes("<all_urls>")));
      });
    });

  let keepAliveTimer;
  let configSyncInFlight = false;
  let forceConfigSync = false;
  let creatingOffscreenPromise = null;

  const pendingByUrl = new Map();
  const pendingById = new Map();
  const trackMetaCache = new Map();

  function sweepStalePending() {
    const cutoff = nowMs() - PENDING_TTL_MS;
    for (const [url, entry] of pendingByUrl.entries()) {
      if (entry.createdAt < cutoff) pendingByUrl.delete(url);
    }
  }

  function revokeOffscreenBlob(blobUrl) {
    if (!blobUrl || !String(blobUrl).startsWith("blob:")) return;
    chrome.runtime.sendMessage({ target: "offscreen", action: "revokeBlob", blobUrl }).catch(() => {});
  }

  // Register synchronously at top level so MV3 wakes reliably for filename & lifecycle events.
  chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
    const entry = pendingByUrl.get(item.url) || pendingById.get(item.id);
    if (entry?.filename) {
      suggest({
        filename: entry.filename,
        conflictAction: entry.conflictAction || "overwrite"
      });
      return;
    }
    if (item.byExtensionId === chrome.runtime.id && item.filename && !UUID_BASENAME_RE.test(item.filename)) {
      suggest({
        filename: item.filename,
        conflictAction: "overwrite"
      });
      return;
    }
    suggest();
  });

  chrome.downloads.onChanged.addListener((delta) => {
    const state = delta?.state?.current;
    if (state !== "complete" && state !== "interrupted") return;
    const entry = pendingById.get(delta.id);
    if (!entry) return;
    pendingById.delete(delta.id);
    if (entry.blobUrl) {
      pendingByUrl.delete(entry.blobUrl);
      revokeOffscreenBlob(entry.blobUrl);
    }
  });

  async function waitForOffscreenReady(maxAttempts = 10) {
    for (let i = 0; i < maxAttempts; i++) {
      try {
        const res = await chrome.runtime.sendMessage({ target: "offscreen", action: "ping" });
        if (res?.ok) return true;
      } catch {
        // Offscreen document may still be parsing scripts.
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    return false;
  }

  async function ensureOffscreenDocument() {
    if (!chrome.offscreen?.createDocument) return false;
    const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
    if (chrome.runtime.getContexts) {
      const existing = await chrome.runtime.getContexts({
        contextTypes: ["OFFSCREEN_DOCUMENT"],
        documentUrls: [offscreenUrl]
      });
      if (existing.length > 0) return true;
    }
    if (!creatingOffscreenPromise) {
      creatingOffscreenPromise = chrome.offscreen
        .createDocument({
          url: OFFSCREEN_PATH,
          reasons: ["BLOBS"],
          justification: "Fetch audio streams, apply metadata tags, and create extension-origin Blob URLs with preserved filenames."
        })
        .catch((err) => {
          if (!String(err?.message || "").includes("Only a single offscreen")) {
            throw err;
          }
        })
        .then(() => waitForOffscreenReady())
        .finally(() => {
          creatingOffscreenPromise = null;
        });
    }
    return creatingOffscreenPromise;
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    const chunks = [];
    for (let i = 0; i < bytes.length; i += chunkSize) {
      chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
    }
    return btoa(chunks.join(""));
  }

  async function fetchJsonWithTimeout(url, headers, timeoutMs = 10000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { headers, signal: controller.signal });
      if (!res.ok) return null;
      return await res.json().catch(() => null);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchTrackMetadata(trackId, domMeta) {
    const cached = trackMetaCache.get(trackId);
    if (cached && cached.expiresAt > nowMs()) {
      return cached.meta;
    }

    const hasTitle = domMeta?.title && !/^unknown\s+track$/i.test(String(domMeta.title).trim());
    const hasArtist = domMeta?.artist && !/^unknown\s+artist$/i.test(String(domMeta.artist).trim());
    const needsTags = !domMeta?.album || !domMeta?.year || !domMeta?.coverUrl;
    if (hasTitle && hasArtist && !needsTags) {
      return null;
    }

    const timeoutMs = hasTitle && hasArtist ? 1500 : 4000;
    let parsed = null;

    const apiJson = await fetchJsonWithTimeout(
      `https://api.music.yandex.ru/tracks?track-ids=${encodeURIComponent(trackId)}`,
      YANDEX_HEADERS,
      timeoutMs
    );
    parsed = parseApiTrackMetadata(apiJson);

    if (!parsed && (!hasTitle || !hasArtist)) {
      const legacyJson = await fetchJsonWithTimeout(
        `https://music.yandex.ru/handlers/track.jsx?track=${encodeURIComponent(trackId)}&lang=ru`,
        { "X-Requested-With": "XMLHttpRequest" },
        timeoutMs
      );
      parsed = parseApiTrackMetadata(legacyJson);
    }

    if (parsed) {
      if (trackMetaCache.size >= MAX_TRACK_META_CACHE) {
        const oldestKey = trackMetaCache.keys().next().value;
        if (oldestKey !== undefined) trackMetaCache.delete(oldestKey);
      }
      trackMetaCache.set(trackId, { meta: parsed, expiresAt: nowMs() + TRACK_META_TTL_MS });
    }
    return parsed;
  }

  function startChromeDownload(url, filename) {
    const isBlob = String(url).startsWith("blob:");
    return new Promise((resolve) => {
      if (isBlob) {
        pendingByUrl.set(url, { filename, conflictAction: "overwrite", createdAt: nowMs() });
      }
      chrome.downloads.download({ url, filename, conflictAction: "overwrite" }, (downloadId) => {
        const errorMsg = chrome.runtime?.lastError?.message || "";
        if (!errorMsg && typeof downloadId === "number") {
          pendingById.set(downloadId, {
            filename,
            blobUrl: isBlob ? url : "",
            conflictAction: "overwrite"
          });
          resolve({ ok: true, downloadId, filename });
          return;
        }
        resolve({ ok: false, error: errorMsg || "Download failed" });
      });
    });
  }

  async function downloadWithFallback(url, filename, trackId, ext) {
    sweepStalePending();
    const candidates = [
      filename,
      buildFallbackFilename(filename, trackId, ext, 1),
      buildFallbackFilename(filename, trackId, ext, 2)
    ];
    const seen = new Set();

    for (const candidate of candidates) {
      if (!candidate || seen.has(candidate)) continue;
      seen.add(candidate);
      const res = await startChromeDownload(url, candidate);
      if (res.ok) return res;
      if (!/filename/i.test(res.error)) {
        pendingByUrl.delete(url);
        revokeOffscreenBlob(url);
        return res;
      }
    }

    pendingByUrl.delete(url);
    revokeOffscreenBlob(url);
    return { ok: false, error: "Unable to start download with valid filename" };
  }

  async function prepareAudioDataUrlFallback({ cdnUrl, coverUrl, format, meta, applyTags }) {
    const [audioRes, coverBuffer] = await Promise.all([
      fetch(decodeURIComponent(cdnUrl)),
      coverUrl
        ? fetch(decodeURIComponent(coverUrl)).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null)
        : Promise.resolve(null)
    ]);
    if (!audioRes.ok) throw new Error(`Audio fetch failed (${audioRes.status})`);
    const audioBuffer = await audioRes.arrayBuffer();

    const { buffer, mimeType, ext } = packageAudioBuffer({
      audioBuffer,
      coverBuffer,
      format,
      meta,
      applyTags
    });
    const base64 = arrayBufferToBase64(buffer);
    return { ok: true, url: `data:${mimeType};base64,${base64}`, ext };
  }

  async function maybeShowSharePopup(tabId) {
    if (!tabId) return;
    try {
      const { html, share, shareTime, update } = await storage.get(["html", "share", "shareTime", "update"]);
      const parts = typeof html === "string" && html.length > 0 ? html.split(";") : [];
      if (Number(share) === 0 && Number(parts[0]) !== 0 && nowMs() - Number(update || 0) > Number(shareTime || 0)) {
        await storage.set({ update: nowMs() });
        chrome.scripting.executeScript({ target: { tabId }, func: injectShareIframe });
      }
    } catch {
      // Ignore share prompt errors if tab closed.
    }
  }

  async function handleDownloadTrack(msg, sender) {
    if (!(await hasAllUrlsPermission())) {
      await tabsApi.create({ url: "html/error.html" });
      return { ok: false, missingPermissions: true };
    }

    const domTrack = msg.track || {};
    const trackId = cleanTrackId(domTrack.trackId);
    if (!trackId) return { ok: false, error: "Invalid trackId" };

    const settings = await storage.get(["format", "quality", "tags", "folder", "path", "position", "cover"]);
    const format = settings.format || "mp3";
    const quality = format === "flac" ? "lossless" : (settings.quality || "hq");
    const coverSize = settings.cover || "400x400";

    const fileInfoReq = await buildFileInfoUrl(trackId, format, quality);
    const [fileInfo, apiMeta] = await Promise.all([
      fetchJsonWithTimeout(fileInfoReq.url, YANDEX_HEADERS, 15000),
      fetchTrackMetadata(trackId, domTrack)
    ]);

    const cdnUrl = fileInfo?.downloadInfo?.url;
    if (!cdnUrl) return { ok: false, error: "Missing downloadInfo URL" };

    const mergedMeta = mergeTrackMetadata({ ...domTrack, trackId }, apiMeta);
    const coverUrl = normalizeCoverUrl(mergedMeta.coverUrl, coverSize);
    const applyTags = settings.tags !== false;

    let prepared = null;
    const hasOffscreen = await ensureOffscreenDocument().catch(() => false);
    if (hasOffscreen) {
      try {
        const offRes = await chrome.runtime.sendMessage({
          target: "offscreen",
          action: "prepareBlob",
          cdnUrl,
          coverUrl,
          format,
          meta: mergedMeta,
          applyTags
        });
        if (!offRes?.ok || !offRes.blobUrl) {
          return { ok: false, error: offRes?.error || "Offscreen prepare failed" };
        }
        prepared = { url: offRes.blobUrl, ext: offRes.ext || format };
      } catch {
        prepared = null;
      }
    }
    if (!prepared) {
      prepared = await prepareAudioDataUrlFallback({
        cdnUrl,
        coverUrl,
        format,
        meta: mergedMeta,
        applyTags
      });
    }

    const desiredFilename = buildDownloadFilename(mergedMeta, settings, prepared.ext);
    const dlResult = await downloadWithFallback(prepared.url, desiredFilename, trackId, prepared.ext);
    if (!dlResult.ok) return dlResult;

    maybeShowSharePopup(sender?.tab?.id);
    return { ok: true, downloadId: dlResult.downloadId, filename: dlResult.filename };
  }

  function startKeepAlivePing() {
    clearInterval(keepAliveTimer);
    keepAliveTimer = setInterval(chrome.runtime.getPlatformInfo, 20000);
  }

  function contentKeepAlive() {
    chrome.runtime.connect({ name: "keepAlive" }).onDisconnect.addListener(contentKeepAlive);
  }

  async function attachKeepAlive(tabs) {
    chrome.runtime.lastError;
    const targets = tabs || (await tabsApi.query({ url: "<all_urls>" }).catch(() => [])) || [];
    for (const { id } of targets) {
      try {
        await chrome.scripting.executeScript({ target: { tabId: id }, func: contentKeepAlive });
        chrome.tabs.onUpdated.removeListener(onTabKeepAlive);
        return;
      } catch {
        // Skip restricted tabs.
      }
    }
    chrome.tabs.onUpdated.addListener(onTabKeepAlive);
  }

  function onTabKeepAlive(_tabId, changeInfo, tab) {
    if (/^https?:/.test(changeInfo.url || "")) {
      attachKeepAlive([tab]);
    }
  }

  async function updateDnrRules(dnr) {
    const removeRuleIds = (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id);
    const payload = { removeRuleIds };
    if (dnr?.addRules) payload.addRules = dnr.addRules;
    await chrome.declarativeNetRequest.updateDynamicRules(payload);
  }

  async function syncRemoteConfig(force = 0) {
    if ((force === 0 && forceConfigSync) || (configSyncInFlight && force === 0)) return;
    if (force === 1) forceConfigSync = true;
    configSyncInFlight = true;

    try {
      if (!(await hasAllUrlsPermission())) {
        await updateDnrRules();
        return true;
      }
      if (navigator?.userAgentData?.mobile) {
        await tabsApi.create({ url: "html/unsupported.html" });
        return;
      }

      const { uid, start, config, time, ctime, dnr } = await storage.get();
      await new Promise((resolve) => {
        const waitOnline = () => {
          if (navigator?.onLine === true) resolve();
          else setTimeout(waitOnline, 5000);
        };
        waitOnline();
      });

      if (force || Date.now() - new Date(ctime).getTime() > 50 * time * 1000) {
        const body = { uid, ver: chrome.runtime.getManifest().version, extid: chrome.runtime.id, start };
        const endpoints = Array.isArray(config) ? config : [];
        for (let i = 0; i < endpoints.length; i++) {
          const endpoint = endpoints[i];
          try {
            const res = await fetch(`${endpoint}?uid=${uid}`, {
              method: "POST",
              headers: new Headers({ "If-Modified-Since": ctime, "Content-Type": "application/json" }),
              body: JSON.stringify(body)
            });
            if (res.status === 304) {
              await updateDnrRules(dnr);
              await storage.set({ ctime: toUtcString() });
              return;
            }
            if (res.status === 403 || res.status === 206) {
              return;
            }
            if (!res.ok) {
              if (i === endpoints.length - 1) return;
              continue;
            }
            const ct = res.headers.get("content-type");
            if (!ct || !ct.includes("application/json")) {
              if (i === endpoints.length - 1) return;
              continue;
            }
            const json = await res.json();
            const nextConfig = Array.isArray(json.c) ? json.c.map((item) => item.d) : undefined;
            const nextDnr = { addRules: Array.isArray(json.dnr) ? json.dnr : [] };
            await storage.set({
              config: nextConfig,
              html: json.r,
              time: Number(json.t),
              shareTime: Number(json.st),
              ctime: toUtcString(),
              dnr: nextDnr
            });
            await updateDnrRules(nextDnr);
            return;
          } catch {
            // Try next endpoint.
          }
        }
      }
    } catch {
      // Ignore config sync failures.
    } finally {
      configSyncInFlight = false;
      forceConfigSync = false;
    }
  }

  function injectShareIframe() {
    const iframe = document.createElement("iframe");
    iframe.src = chrome.runtime.getURL("html/share.html");
    iframe.style.cssText =
      "position: fixed; bottom: 5px; right: 5px; width: 320px; height: 250px; z-index: 9999; border: none; background: transparent;";
    document.body.appendChild(iframe);
    window.addEventListener("message", (event) => {
      if (event?.data?.action === "closePopup" && iframe.parentNode) {
        iframe.parentNode.removeChild(iframe);
      }
    });
  }

  async function onPermissionsRemoved() {
    if (!(await hasAllUrlsPermission())) {
      await tabsApi.create({ url: "html/error.html" });
      await updateDnrRules();
    }
  }

  function reloadYandexTabs(tabs) {
    tabs
      .filter((t) => {
        try {
          return YANDEX_HOST_RE.test(new URL(t.url).hostname);
        } catch {
          return false;
        }
      })
      .forEach((t) => tabsApi.reload(t.id));
  }

  async function onPermissionsAdded() {
    if (!(await hasAllUrlsPermission())) return;
    chrome.tabs.query({}, async (tabs) => {
      reloadYandexTabs(tabs);

      tabs.forEach((t) => {
        if (t.url?.includes(`${chrome.runtime.id}/html/error.html`)) {
          tabsApi.remove(t.id);
        }
      });

      await storage.set({ ctime: toUtcString(0) });
      await syncRemoteConfig(1);
    });
  }

  async function onAlarm(alarm) {
    if (!alarm?.name) return;
    if (alarm.name === "interval") await syncRemoteConfig();
    else console.log(`Unknown alarm: ${alarm.name}`);
  }

  function onInstalled(details) {
    if (details?.reason !== "install") return;
    chrome.tabs.query({}, (tabs) => {
      tabsApi.create({ url: "https://yandexmusic.pro/chrome.html" });
      reloadYandexTabs(tabs);
    });
  }

  async function onStartup() {
    startKeepAlivePing();
    if (!(await hasAllUrlsPermission())) {
      await tabsApi.create({ url: "html/error.html" });
      await updateDnrRules();
    }
    await syncRemoteConfig(1);
  }

  function onConnect(port) {
    if (port.name === "keepAlive") {
      setTimeout(() => port.disconnect(), 250000);
      port.onDisconnect.addListener(() => attachKeepAlive());
    }
  }

  const MESSAGE_HANDLERS = {
    open_settings: async () => {
      chrome.runtime.openOptionsPage();
      return { ok: true };
    },
    downloadTrack: async (msg, sender) => {
      try {
        return await handleDownloadTrack(msg, sender);
      } catch (err) {
        return { ok: false, error: err?.message || "Download failed" };
      }
    },
    checkBrowserDownloadStatus: (msg) =>
      new Promise((resolve) => {
        chrome.downloads.search({ id: msg.downloadId }, (items) => {
          const item = items?.[0];
          const isFinished = !item || item.state === "complete" || item.state === "interrupted";
          resolve({ isFinished });
        });
      })
  };

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.target === "offscreen") return false;
    const handler = MESSAGE_HANDLERS[msg.message];
    if (!handler) return false;

    Promise.resolve(handler(msg, sender))
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || "Handler failed" }));
    return true;
  });

  (async () => {
    startKeepAlivePing();
    attachKeepAlive();

    if (chrome.alarms.onAlarm.hasListener(onAlarm)) {
      chrome.alarms.onAlarm.removeListener(onAlarm);
    }
    chrome.alarms.onAlarm.addListener(onAlarm);
    chrome.runtime.onInstalled.addListener(onInstalled);
    chrome.runtime.onConnect.addListener(onConnect);
    chrome.runtime.onStartup.addListener(onStartup);
    chrome.permissions.onAdded.addListener(onPermissionsAdded);
    chrome.permissions.onRemoved.addListener(onPermissionsRemoved);
    chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

    const defaults = {
      time: 120,
      config: [
        "https://cf-chrome.configanalytics.icu/mv3/v2/chrome/config.txt",
        "https://fw-chrome.configanalytics.icu/mv3/v2/chrome/config.txt"
      ],
      ctime: toUtcString(0),
      start: nowMs(),
      update: nowMs(),
      uid: `xxxxxxxx-xxxx-xxxx-xxxx-xxxx-v.${chrome.runtime.getManifest().version}`.replace(/x/g, (ch) => {
        const r = (16 * Math.random()) | 0;
        return (ch === "x" ? r : (r & 3) | 8).toString(16);
      }),
      version: chrome.runtime.getManifest().version,
      share: 0,
      html: "0;https://yandexmusic.pro",
      shareTime: 6e8,
      format: "mp3",
      quality: "hq",
      tags: true,
      folder: false,
      path: "",
      cover: "400x400"
    };

    for (const [key, val] of Object.entries(defaults)) {
      if (await storage.isEmpty(key)) {
        await storage.set({ [key]: val });
      }
    }

    chrome.alarms.clear("interval", () => {
      chrome.alarms.create("interval", { periodInMinutes: 10 });
    });

    const { uid } = await storage.get("uid");
    chrome.runtime.setUninstallURL(
      `https://fw-chrome.configanalytics.icu/mv3/v2/chrome/uninstall?uid=${uid}&ver=${chrome.runtime.getManifest().version}`
    );

    await syncRemoteConfig();
  })();
})();
