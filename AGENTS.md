# AGENTS.md — YandexMusic.pro Extension

> **Self-Maintenance:** Keep this file `<= 140` lines (`State, Not History`). Update `Directory Tree`, `Zero-Shot Locator`, or `Verification` in the same session whenever modules, message routes, or invariants change.

## 1. Tech Stack

| Layer | Runtime / Entry | Role |
| :--- | :--- | :--- |
| Manifest & SW | `manifest.json`, `sw.js` | MV3 entrypoint (`importScripts` shared + background) |
| Background | `background/bg.js` | API metadata/stream lookup, `chrome.downloads` + `onDeterminingFilename`, DNR/config |
| Offscreen | `offscreen/offscreen.html`, `offscreen/offscreen.js` | Parallel CDN audio+cover fetch, tagging, extension-origin `blob:` URLs |
| Content Script | `content/content.js`, `content/content.css` | Track/player UI injection, DOM extraction, 20-slot download queue |
| Shared SSOT | `shared/filename.js`, `shared/yamusic-api.js`, `shared/audio-tagger.js` | Filename sanitizer, HMAC/API parsers, ID3 + MP4-FLAC demux/tagger |
| Options UI | `options/options.html`, `options/options.js` | Settings persistence (`format`, `quality`, `tags`, `position`, `folder`, `path`, `cover`) |

## 2. Directory Tree

```text
YandexMusicPro/
├── AGENTS.md                  # Architecture passport (<= 140 lines)
├── manifest.json              # MV3 manifest (permissions: downloads, offscreen, ...)
├── sw.js                      # Service worker bootstrap (importScripts)
├── background/
│   └── bg.js                  # Download orchestrator, onDeterminingFilename, API metadata cache
├── offscreen/
│   ├── offscreen.html         # Hidden DOM host for Blob URLs
│   └── offscreen.js           # Parallel fetch + YaMusicTagger + URL.createObjectURL
├── content/
│   ├── content.js             # DOM TrackExtractor, DownloadQueue (7 workers), Download All UI
│   ├── content.css            # Track/player/batch button styles
│   ├── domain.js              # Settings button on yandexmusic.pro
│   └── tag.js                 # Third-party browserId3Writer UMD bundle
├── shared/
│   ├── filename.js            # SSOT filename & folder sanitization + fallback paths
│   ├── yamusic-api.js         # SSOT HMAC-SHA256 get-file-info signer & metadata merger
│   └── audio-tagger.js        # SSOT MP3 ID3 & MP4->FLAC demux/VorbisComment/Picture packager
├── options/
│   ├── options.html           # Extension settings page
│   ├── options.css            # Settings page styles
│   └── options.js             # Settings form bindings & folder input filter
└── tests/
    ├── arch_guard.test.mjs    # Mechanical invariants, budgets, CSS orphans, BOM/docs checks
    └── core.test.mjs          # Unit tests for filename, API, tagger, and download filename routing
```

## 3. Zero-Shot Locator

| Задача | Единственная точка правки (SSOT) | Связанные адаптеры |
| :--- | :--- | :--- |
| Санитизация и шаблон имени файла / папки | `shared/filename.js` | `background/bg.js`, `options/options.js` |
| Подпись `get-file-info`, парсинг `/tracks`, обложки | `shared/yamusic-api.js` | `background/bg.js`, `content/content.js` |
| ID3-теги (MP3) и MP4→FLAC демультиплексор + Vorbis | `shared/audio-tagger.js` | `offscreen/offscreen.js`, `background/bg.js` |
| Оркестрация загрузки и гарантия имени файла | `background/bg.js` (`onDeterminingFilename`) | `offscreen/offscreen.js`, `sw.js` |
| Извлечение треков из DOM и пул (20 потоков) | `content/content.js` (`TrackExtractor`, `DownloadQueue`) | `content/content.css` |
| Настройки расширения | `options/options.js` | `options/options.html` |

## 4. Hard Invariants & Fail-Safe

1. **SSOT Filename & No Random Names:** Имена файлов формируются ТОЛЬКО через `YaMusicFilename.buildDownloadFilename` / `buildFallbackFilename`. Запрещены случайные числовые имена (`Math.random()`) и сырой fallback на UUID.
2. **Extension-Origin Blobs + `onDeterminingFilename`:** `Blob` и `URL.createObjectURL` создаются в `offscreen/offscreen.js` (при отсутствии `chrome.offscreen` — `data:` fallback в `background/bg.js`), а `background/bg.js` принудительно закрепляет имя в `chrome.downloads.onDeterminingFilename`.
3. **20-Thread Queue Safety:** `DownloadQueue` (`MAX_CONCURRENT_DOWNLOADS = 20`) освобождает слот в `finally` и всегда шлёт `_yamusic_file_done`, чтобы ошибки отдельных треков не вешали очередь.
4. **Metadata Enrichment:** DOM-извлечение обогащается параллельным запросом к `api.music.yandex.ru/tracks` (с таймаутом и кэшем) при пустых/placeholder полях или недостающих тегах.
5. **Fail-Safe:** При конфликте контрактов MV3 / API Яндекса или превышении лимитов `arch_guard` после дедупликации — `STOP` и согласование с пользователем.
6. **Encoding & Portability:** `0` файлов с UTF-8 BOM; в Markdown-документации внутри репозитория запрещены `file://` и абсолютные пути с диском.

## 5. Verification (DoD)

| Контур | Обязательная команда проверки |
| :--- | :--- |
| Синтаксис всех модулей + Unit-тесты + Arch-Guard | `node --test tests/*.test.mjs` |
| Проверка синтаксиса JS (при точечной правке) | `node --check <file>` |
