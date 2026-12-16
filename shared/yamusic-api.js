(function (root) {
  "use strict";

  const TRACK_SECRET = "7tvSmFbyf5hJnIHhCimDDD";
  const YANDEX_HEADERS = Object.freeze({
    "x-yandex-music-client": "YandexMusicWebNext/1.0.0",
    "x-yandex-music-without-invocation-info": "1",
    "X-Requested-With": "XMLHttpRequest",
    Referer: "https://music.yandex.ru/"
  });

  function extractTrackIdFromHref(href) {
    if (!href) return "";
    const match = String(href).match(/\/track\/(\d+)/);
    return match ? match[1] : "";
  }

  function normalizeCoverUrl(coverUrl, size = "400x400") {
    if (!coverUrl) return "";
    let url = String(coverUrl).trim();
    if (!url) return "";
    if (url.startsWith("//")) {
      url = `https:${url}`;
    } else if (!/^https?:\/\//i.test(url)) {
      url = `https://${url}`;
    }
    const targetSize = /^\d+x\d+$/.test(String(size || "")) ? size : "400x400";
    if (url.includes("%%")) {
      return url.replace("%%", targetSize);
    }
    return url.replace(/\/(?:\d+x\d+|orig)(?=$|[?#])/, `/${targetSize}`);
  }

  async function buildFileInfoUrl(trackId, format = "mp3", quality = "hq") {
    const cleanId = extractTrackIdFromHref(`/track/${trackId}`) || String(trackId || "").replace(/\D/g, "");
    const ts = Math.floor(Date.now() / 1000);
    const codecs = format === "flac" ? "flac-mp4" : "mp3";
    const resolvedQuality = format === "flac" ? "lossless" : (quality || "hq");
    const payload = `${ts}${cleanId}${resolvedQuality}${codecs}raw`;

    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(TRACK_SECRET),
      { name: "HMAC", hash: { name: "SHA-256" } },
      false,
      ["sign"]
    );
    const rawSig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
    const signature = btoa(String.fromCharCode(...new Uint8Array(rawSig))).replace(/=+$/, "");

    return {
      timestamp: ts,
      signature,
      url: `https://api.music.yandex.ru/get-file-info?ts=${ts}&trackId=${encodeURIComponent(cleanId)}&quality=${encodeURIComponent(resolvedQuality)}&codecs=${encodeURIComponent(codecs)}&transports=raw&sign=${encodeURIComponent(signature)}`
    };
  }

  function formatApiTitle(title, version) {
    const base = String(title || "").trim();
    const ver = String(version || "").trim();
    if (!base) return ver;
    if (!ver) return base;
    if (base.toLowerCase().includes(ver.toLowerCase())) return base;
    return `${base} ${ver}`;
  }

  function parseApiTrackMetadata(payload) {
    const raw = payload?.result?.[0] || payload?.track || (Array.isArray(payload) ? payload[0] : payload);
    if (!raw || typeof raw !== "object" || (!raw.title && !raw.artists)) return null;

    const title = formatApiTitle(raw.title, raw.version);
    const artist = Array.isArray(raw.artists)
      ? raw.artists.map((a) => a?.name?.trim()).filter(Boolean).join(", ")
      : "";
    const firstAlbum = Array.isArray(raw.albums) && raw.albums.length > 0 ? raw.albums[0] : null;
    const album = firstAlbum?.title ? String(firstAlbum.title).trim() : "";
    const year = firstAlbum?.year ? String(firstAlbum.year).trim() : "";
    const label = Array.isArray(firstAlbum?.labels)
      ? firstAlbum.labels.map((l) => (typeof l === "string" ? l : l?.name)).filter(Boolean).join(", ")
      : "";
    const position = firstAlbum?.trackPosition?.index ? String(firstAlbum.trackPosition.index) : "";
    const coverUri = raw.coverUri || raw.ogImage || firstAlbum?.coverUri || "";

    return {
      title,
      artist,
      album,
      year,
      label,
      position,
      coverUrl: coverUri ? normalizeCoverUrl(coverUri) : ""
    };
  }

  function pickUseful(primary, fallback, kind) {
    const p = String(primary || "").trim();
    const isUnknown =
      (kind === "title" && /^unknown\s+track$/i.test(p)) ||
      (kind === "artist" && /^unknown\s+artist$/i.test(p));
    if (p && !isUnknown) return p;
    return String(fallback || "").trim();
  }

  function mergeTrackMetadata(domMeta = {}, apiMeta = null) {
    return {
      trackId: String(domMeta.trackId || "").trim(),
      position: pickUseful(domMeta.position, apiMeta?.position),
      title: pickUseful(domMeta.title, apiMeta?.title, "title"),
      artist: pickUseful(domMeta.artist, apiMeta?.artist, "artist"),
      album: pickUseful(domMeta.album, apiMeta?.album),
      year: pickUseful(domMeta.year, apiMeta?.year),
      label: pickUseful(domMeta.label, apiMeta?.label),
      coverUrl: pickUseful(domMeta.coverUrl, apiMeta?.coverUrl)
    };
  }

  const api = {
    YANDEX_HEADERS,
    extractTrackIdFromHref,
    normalizeCoverUrl,
    buildFileInfoUrl,
    parseApiTrackMetadata,
    mergeTrackMetadata
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.YaMusicApi = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
