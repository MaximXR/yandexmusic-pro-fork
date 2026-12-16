(() => {
  "use strict";

  const activeBlobUrls = new Map();
  const MAX_BLOB_LIFETIME_MS = 15 * 60 * 1000;
  let activeJobs = 0;
  let keepAlivePort = null;

  function retainKeepAlive() {
    activeJobs += 1;
    if (activeJobs === 1 && !keepAlivePort) {
      try {
        keepAlivePort = chrome.runtime.connect({ name: "offscreenKeepAlive" });
        keepAlivePort.onDisconnect.addListener(() => {
          keepAlivePort = null;
        });
      } catch {
        keepAlivePort = null;
      }
    }
  }

  function releaseKeepAlive() {
    activeJobs = Math.max(0, activeJobs - 1);
    if (activeJobs === 0 && keepAlivePort) {
      try {
        keepAlivePort.disconnect();
      } catch {
        // Ignore disconnect errors if service worker already restarted.
      }
      keepAlivePort = null;
    }
  }

  function revokeBlobUrl(blobUrl) {
    if (!blobUrl) return;
    const timer = activeBlobUrls.get(blobUrl);
    if (timer) {
      clearTimeout(timer);
      activeBlobUrls.delete(blobUrl);
    }
    try {
      URL.revokeObjectURL(blobUrl);
    } catch {
      // Ignore already-revoked URLs.
    }
  }

  async function fetchRequiredBuffer(url) {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Audio fetch failed (${res.status})`);
    }
    return res.arrayBuffer();
  }

  async function fetchOptionalBuffer(url) {
    if (!url) return null;
    try {
      const res = await fetch(url);
      return res.ok ? await res.arrayBuffer() : null;
    } catch {
      return null;
    }
  }

  async function handlePrepareBlob(msg) {
    retainKeepAlive();
    try {
      const audioUrl = decodeURIComponent(msg.cdnUrl);
      const coverUrl = msg.coverUrl ? decodeURIComponent(msg.coverUrl) : "";
      const [audioBuffer, coverBuffer] = await Promise.all([
        fetchRequiredBuffer(audioUrl),
        fetchOptionalBuffer(coverUrl)
      ]);

      const { buffer, mimeType, ext } = globalThis.YaMusicTagger.packageAudioBuffer({
        audioBuffer,
        coverBuffer,
        format: msg.format,
        meta: msg.meta,
        applyTags: msg.applyTags !== false
      });

      const blob = new Blob([new Uint8Array(buffer)], { type: mimeType });
      const blobUrl = URL.createObjectURL(blob);
      const timer = setTimeout(() => revokeBlobUrl(blobUrl), MAX_BLOB_LIFETIME_MS);
      activeBlobUrls.set(blobUrl, timer);

      return { ok: true, blobUrl, mimeType, ext };
    } catch (err) {
      return { ok: false, error: err?.message || "Offscreen prepare failed" };
    } finally {
      releaseKeepAlive();
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.target !== "offscreen") return false;

    if (msg.action === "ping") {
      sendResponse({ ok: true });
      return false;
    }

    if (msg.action === "prepareBlob") {
      handlePrepareBlob(msg).then(sendResponse);
      return true;
    }

    if (msg.action === "revokeBlob") {
      revokeBlobUrl(msg.blobUrl);
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });
})();
