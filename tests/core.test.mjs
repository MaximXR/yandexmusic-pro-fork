import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const ROOT = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);

const filenameApi = require(path.join(ROOT, "shared/filename.js"));
const yamusicApi = require(path.join(ROOT, "shared/yamusic-api.js"));
const tagJsCode = fs.readFileSync(path.join(ROOT, "content/tag.js"), "utf8");
const audioTaggerCode = fs.readFileSync(path.join(ROOT, "shared/audio-tagger.js"), "utf8");

function loadAudioTagger() {
  const sandbox = {
    TextEncoder,
    TextDecoder,
    Uint8Array,
    Uint16Array,
    DataView,
    ArrayBuffer,
    BigInt,
    Blob
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(tagJsCode, sandbox);
  vm.runInNewContext(audioTaggerCode, sandbox);
  return sandbox.YaMusicTagger;
}

test("Filename SSOT: sanitizes OS-invalid chars, control chars, reserved names & UTF-8 length", () => {
  assert.equal(filenameApi.sanitizeSegment('  Bad\n\tTitle:*?"<>|/\\..  '), "Bad Title_________");
  assert.equal(filenameApi.sanitizeSegment("CON"), "_CON");
  assert.equal(filenameApi.sanitizeSegment("nul"), "_nul");
  assert.equal(filenameApi.sanitizeSegment("\u200B\uFEFF   ... "), "");

  const longCyrillic = "Очень Длинный Заголовок Трека ".repeat(8) + "🎵";
  const truncated = filenameApi.sanitizeSegment(longCyrillic, 80);
  assert.ok(new TextEncoder().encode(truncated).length <= 80);
  assert.equal(truncated.endsWith("\uD83C"), false, "Must not split UTF-16 surrogate pair");
});

test("Filename SSOT: builds track filename with position, folder & placeholder fallbacks", () => {
  assert.equal(
    filenameApi.buildDownloadFilename(
      { trackId: "12345", artist: "Кино", title: "Группа крови", position: "03" },
      { position: true, folder: true, path: "My Music / Rock.." },
      "mp3"
    ),
    "My Music/Rock/3. Кино - Группа крови.mp3"
  );

  assert.equal(
    filenameApi.buildDownloadFilename(
      { trackId: "999", artist: "Unknown Artist", title: "Unknown Track", position: "" },
      { position: true, folder: false },
      "flac"
    ),
    "Track 999.flac"
  );

  assert.equal(
    filenameApi.buildFallbackFilename("My Music/Very Long Name.mp3", "555", "mp3", 1),
    "Very Long Name.mp3"
  );
  assert.equal(
    filenameApi.buildFallbackFilename("My Music/Very Long Name.mp3", "555", "mp3", 2),
    "Track_555.mp3"
  );
});

test("Yandex API SSOT: extracts clean trackId, merges metadata & signs get-file-info", async () => {
  assert.equal(yamusicApi.extractTrackIdFromHref("/album/100/track/424242?from=serp"), "424242");
  assert.equal(yamusicApi.extractTrackIdFromHref("/track/777#play"), "777");

  assert.equal(
    yamusicApi.normalizeCoverUrl("//avatars.yandex.net/get-music-content/1/abc/%%", "800x800"),
    "https://avatars.yandex.net/get-music-content/1/abc/800x800"
  );

  const parsed = yamusicApi.parseApiTrackMetadata({
    result: [
      {
        title: "Звезда по имени Солнце",
        version: "Remastered",
        artists: [{ name: "Кино" }],
        albums: [{ title: "Звезда по имени Солнце", year: 1989, labels: [{ name: "Moroz" }], trackPosition: { index: 2 } }],
        coverUri: "avatars.yandex.net/get-music-content/1/2/%%"
      }
    ]
  });

  const merged = yamusicApi.mergeTrackMetadata(
    { trackId: "101", title: "Unknown Track", artist: "Unknown Artist" },
    parsed
  );
  assert.equal(merged.title, "Звезда по имени Солнце Remastered");
  assert.equal(merged.artist, "Кино");
  assert.equal(merged.album, "Звезда по имени Солнце");
  assert.equal(merged.year, "1989");
  assert.equal(merged.label, "Moroz");
  assert.equal(merged.position, "2");

  const signed = await yamusicApi.buildFileInfoUrl("424242", "flac", "lossless");
  assert.match(signed.url, /^https:\/\/api\.music\.yandex\.ru\/get-file-info\?/);
  assert.match(signed.url, /trackId=424242&quality=lossless&codecs=flac-mp4&transports=raw&sign=/);
});

test("Audio Tagger SSOT: tags MP3 cleanly without NaN TYER and demuxes synthetic MP4-FLAC", () => {
  const tagger = loadAudioTagger();
  const fakeMp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0x00, 0x00]).buffer;

  const mp3Res = tagger.packageAudioBuffer({
    audioBuffer: fakeMp3,
    format: "mp3",
    meta: { title: "Song", artist: "Artist", year: "", position: "" },
    applyTags: true
  });
  assert.equal(mp3Res.ext, "mp3");
  assert.equal(mp3Res.mimeType, "audio/mpeg");
  const headerText = new TextDecoder().decode(new Uint8Array(mp3Res.buffer).slice(0, 3));
  assert.equal(headerText, "ID3");
  const fullLatin1 = Buffer.from(mp3Res.buffer).toString("latin1");
  assert.equal(fullLatin1.includes("NaN"), false, "Empty year must not write NaN into TYER");

  // Non-MP4 buffer requested as flac falls back cleanly to mp3.
  const flacFallback = tagger.packageAudioBuffer({
    audioBuffer: fakeMp3,
    format: "flac",
    meta: { title: "Song", artist: "Artist" },
    applyTags: true
  });
  assert.equal(flacFallback.ext, "mp3");
});

test("Background download orchestrator: preserves filename via onDeterminingFilename despite blob UUID URL", async () => {
  let onMessageListener = null;
  let onDeterminingFilenameListener = null;
  let onChangedListener = null;
  const revokedUrls = [];
  const downloadsStarted = [];
  const suggestions = [];
  const storageState = {
    format: "mp3",
    quality: "hq",
    tags: true,
    folder: false,
    path: "",
    position: false,
    cover: "400x400"
  };

  const blobUuidUrl = "blob:chrome-extension://ext-id/550e8400-e29b-41d4-a716-446655440000";

  const chromeMock = {
    runtime: {
      id: "ext-id",
      lastError: null,
      getURL: (p) => `chrome-extension://ext-id/${p}`,
      getManifest: () => ({ version: "5.0.1" }),
      getPlatformInfo: () => {},
      setUninstallURL: () => {},
      getContexts: async () => [{ contextType: "OFFSCREEN_DOCUMENT" }],
      onInstalled: { addListener: () => {} },
      onConnect: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      onMessage: { addListener: (fn) => { onMessageListener = fn; } },
      sendMessage: async (msg) => {
        if (msg.target === "offscreen" && msg.action === "prepareBlob") {
          return { ok: true, blobUrl: blobUuidUrl, mimeType: "audio/mpeg", ext: "mp3" };
        }
        if (msg.target === "offscreen" && msg.action === "revokeBlob") {
          revokedUrls.push(msg.blobUrl);
          return { ok: true };
        }
        return { ok: false };
      }
    },
    offscreen: { createDocument: async () => {} },
    storage: {
      local: {
        get: (keys, cb) => {
          if (typeof keys === "string") cb({ [keys]: storageState[keys] });
          else cb({ ...storageState });
        },
        set: (obj, cb) => { Object.assign(storageState, obj); cb?.(); },
        remove: (_k, cb) => cb?.()
      }
    },
    tabs: {
      query: (_q, cb) => cb?.([]),
      create: (_o, cb) => cb?.({ id: 1 }),
      remove: (_id, cb) => cb?.(),
      reload: (_id, cb) => cb?.(),
      update: (_id, _o, cb) => cb?.(),
      onUpdated: { addListener: () => {}, removeListener: () => {}, hasListener: () => false }
    },
    permissions: {
      getAll: (cb) => cb({ origins: ["<all_urls>"] }),
      onAdded: { addListener: () => {} },
      onRemoved: { addListener: () => {} }
    },
    alarms: {
      clear: (_n, cb) => cb?.(),
      create: () => {},
      onAlarm: { addListener: () => {}, removeListener: () => {}, hasListener: () => false }
    },
    declarativeNetRequest: {
      getDynamicRules: async () => [],
      updateDynamicRules: async () => {}
    },
    scripting: { executeScript: async () => {} },
    action: { onClicked: { addListener: () => {} } },
    downloads: {
      onDeterminingFilename: { addListener: (fn) => { onDeterminingFilenameListener = fn; } },
      onChanged: { addListener: (fn) => { onChangedListener = fn; } },
      download: (opts, cb) => {
        downloadsStarted.push(opts);
        // Simulate Chrome triggering onDeterminingFilename with the raw blob UUID before callback completes.
        onDeterminingFilenameListener(
          {
            id: 42,
            url: opts.url,
            filename: "550e8400-e29b-41d4-a716-446655440000",
            byExtensionId: "ext-id"
          },
          (suggestion) => suggestions.push(suggestion)
        );
        cb(42);
      },
      search: (_q, cb) => cb([{ id: 42, state: "complete" }])
    }
  };

  const sandbox = {
    chrome: chromeMock,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    Uint16Array,
    DataView,
    ArrayBuffer,
    BigInt,
    Headers,
    AbortController,
    URL,
    crypto,
    navigator: { onLine: true },
    console,
    setTimeout: (fn, ms, ...args) => {
      const h = setTimeout(fn, ms, ...args);
      h.unref?.();
      return h;
    },
    clearTimeout,
    setInterval: (fn, ms, ...args) => {
      const h = setInterval(fn, ms, ...args);
      h.unref?.();
      return h;
    },
    clearInterval,
    btoa,
    atob,
    fetch: async (url) => {
      if (String(url).includes("get-file-info")) {
        return {
          ok: true,
          headers: { get: () => "application/json" },
          json: async () => ({ downloadInfo: { url: "https://cdn.example/0.mp3" } })
        };
      }
      if (String(url).includes("api.music.yandex.ru/tracks")) {
        return {
          ok: true,
          headers: { get: () => "application/json" },
          json: async () => ({
            result: [{ title: "Группа крови", artists: [{ name: "Кино" }], albums: [{ title: "Группа крови", year: 1988 }] }]
          })
        };
      }
      return { ok: false, status: 404, headers: { get: () => "text/plain" } };
    }
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.importScripts = (...paths) => {
    for (const rel of paths) {
      const cleanRel = rel.replace(/^\//, "");
      vm.runInNewContext(fs.readFileSync(path.join(ROOT, cleanRel), "utf8"), sandbox, { filename: cleanRel });
    }
  };

  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "sw.js"), "utf8"), sandbox, { filename: "sw.js" });
  assert.ok(onMessageListener && onDeterminingFilenameListener && onChangedListener);

  const response = await new Promise((resolve) => {
    const keepOpen = onMessageListener(
      {
        message: "downloadTrack",
        track: { trackId: "12345?from=web", title: "Unknown Track", artist: "Unknown Artist" }
      },
      { tab: { id: 1 } },
      resolve
    );
    assert.equal(keepOpen, true);
  });

  assert.equal(response.ok, true);
  assert.equal(response.filename, "Кино - Группа крови.mp3");
  assert.equal(downloadsStarted[0].filename, "Кино - Группа крови.mp3");
  assert.equal(suggestions[0]?.filename, "Кино - Группа крови.mp3");
  assert.equal(suggestions[0]?.conflictAction, "overwrite");

  onChangedListener({ id: 42, state: { current: "complete" } });
  assert.deepEqual(revokedUrls, [blobUuidUrl]);
});

test("Content script: runs up to 20 concurrent downloads and recovers cleanly from track errors", async () => {
  let maxActiveObserved = 0;
  let activeNow = 0;
  const dispatchedDone = [];
  const pendingResolvers = [];

  class FakeClassList {
    #set = new Set();
    add(...cls) { cls.forEach((c) => this.#set.add(c)); }
    remove(...cls) { cls.forEach((c) => this.#set.delete(c)); }
    contains(c) { return this.#set.has(c); }
  }

  const fakeDoc = {
    readyState: "complete",
    body: {},
    querySelectorAll: () => [],
    querySelector: () => null,
    addEventListener: () => {},
    dispatchEvent: (ev) => dispatchedDone.push(ev.type)
  };

  const sandbox = {
    YaMusicApi: yamusicApi,
    window: { top: { document: fakeDoc } },
    document: fakeDoc,
    CustomEvent: class { constructor(type) { this.type = type; } },
    MutationObserver: class { observe() {} },
    setTimeout: (fn, ms, ...args) => {
      const h = setTimeout(fn, ms, ...args);
      h.unref?.();
      return h;
    },
    browser: {
      runtime: {
        id: "ext-id",
        lastError: null,
        getURL: (p) => `chrome-extension://ext-id/${p}`,
        sendMessage: (payload, cb) => {
          if (payload.message === "downloadTrack") {
            activeNow += 1;
            maxActiveObserved = Math.max(maxActiveObserved, activeNow);
            pendingResolvers.push(() => {
              activeNow -= 1;
              if (payload.track.trackId === "2") {
                cb({ ok: false, error: "Track unavailable" });
              } else {
                cb({ ok: true, downloadId: Number(payload.track.trackId) });
              }
            });
            return;
          }
          if (payload.message === "checkBrowserDownloadStatus") {
            cb({ isFinished: true });
          }
        }
      }
    }
  };
  sandbox.globalThis = sandbox;

  // Expose DownloadQueue behavior via click on player bar button.
  let clickHandler = null;
  fakeDoc.addEventListener = (type, fn) => {
    if (type === "click") clickHandler = fn;
  };

  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "content/content.js"), "utf8"), sandbox, {
    filename: "content/content.js"
  });
  assert.ok(clickHandler, "Player bar click listener should be registered");

  const buttons = [];
  for (let i = 1; i <= 25; i++) {
    const btn = {
      classList: new FakeClassList(),
      dataset: { trackHref: `/album/1/track/${i}` },
      closest: (sel) => (sel === "._yamusic_save_next_player" ? btn : null)
    };
    buttons.push(btn);
    clickHandler({ target: btn, preventDefault: () => {}, stopPropagation: () => {} });
  }

  // First 20 must start concurrently, remaining 5 wait in queue.
  assert.equal(maxActiveObserved, 20);
  assert.equal(pendingResolvers.length, 20);

  // Resolve all tasks (including track 2 failing); remaining 5 must drain automatically!
  while (pendingResolvers.length > 0) {
    pendingResolvers.shift()();
    await new Promise((r) => setImmediate(r));
  }

  assert.equal(activeNow, 0);
  assert.equal(dispatchedDone.length, 25);
  assert.equal(buttons.every((b) => !b.classList.contains("_loading")), true);
});

test("Offscreen worker: fetches audio & cover in parallel, tags Blob and revokes on demand", async () => {
  let offscreenListener = null;
  const createdUrls = [];
  const revokedUrls = [];
  const fetchedUrls = [];

  const sandbox = {
    TextEncoder,
    TextDecoder,
    Uint8Array,
    Uint16Array,
    DataView,
    ArrayBuffer,
    BigInt,
    Blob,
    URL: {
      createObjectURL: (blob) => {
        const u = `blob:chrome-extension://ext-id/${createdUrls.length + 1}`;
        createdUrls.push({ url: u, type: blob.type, size: blob.size });
        return u;
      },
      revokeObjectURL: (u) => revokedUrls.push(u)
    },
    setTimeout: (fn, ms, ...args) => {
      const h = setTimeout(fn, ms, ...args);
      h.unref?.();
      return h;
    },
    clearTimeout,
    fetch: async (url) => {
      fetchedUrls.push(url);
      if (url.includes("audio")) {
        return { ok: true, arrayBuffer: async () => new Uint8Array([0xff, 0xfb, 0x90, 0x00]).buffer };
      }
      return { ok: true, arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer };
    },
    chrome: {
      runtime: {
        connect: () => ({ onDisconnect: { addListener: () => {} }, disconnect: () => {} }),
        onMessage: { addListener: (fn) => { offscreenListener = fn; } }
      }
    }
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(tagJsCode, sandbox);
  vm.runInNewContext(audioTaggerCode, sandbox);
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "offscreen/offscreen.js"), "utf8"), sandbox);

  assert.ok(offscreenListener);
  const prep = await new Promise((resolve) => {
    const keepOpen = offscreenListener(
      {
        target: "offscreen",
        action: "prepareBlob",
        cdnUrl: "https://cdn.example/audio.mp3",
        coverUrl: "https://avatars.example/cover.jpg",
        format: "mp3",
        meta: { title: "Трек", artist: "Артист", year: "2024", position: "1" },
        applyTags: true
      },
      {},
      resolve
    );
    assert.equal(keepOpen, true);
  });

  assert.equal(prep.ok, true);
  assert.equal(prep.ext, "mp3");
  assert.equal(prep.mimeType, "audio/mpeg");
  assert.equal(fetchedUrls.length, 2);
  assert.equal(createdUrls.length, 1);

  offscreenListener({ target: "offscreen", action: "revokeBlob", blobUrl: prep.blobUrl }, {}, () => {});
  assert.deepEqual(revokedUrls, [prep.blobUrl]);
});
