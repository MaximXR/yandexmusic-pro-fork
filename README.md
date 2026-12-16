# YandexMusic.pro Fork — Скачать музыку с Яндекс Музыки

[Русский](#русский) | [English](#english)

> [!IMPORTANT]
> **Репозиторий больше не поддерживается / Repository No Longer Maintained**
>
> **RU:** Этот форк создавался изначально для передачи исправлений автору оригинального расширения `yandexmusic.pro`, чтобы разработчик мог забрать наработки себе. Новая самостоятельная разработка (без сторонних трекеров, с поддержкой Яндекс Музыки и Mail.ru Music, компактным popup настроек и подпапками альбомов) ведётся здесь:
> 👉 **[MaximXR/MXR-Audio-Downloader](https://github.com/MaximXR/MXR-Audio-Downloader)**
>
> **EN:** This fork was originally created so the upstream `yandexmusic.pro` author could adopt these fixes. Active development of the standalone extension (zero third-party trackers, Yandex Music & Mail.ru Music support, inline popup UI, and album subfolders) has moved to:
> 👉 **[MaximXR/MXR-Audio-Downloader](https://github.com/MaximXR/MXR-Audio-Downloader)**

---

## Русский

Неофициальный доработанный форк браузерного расширения с сайта [yandexmusic.pro](https://yandexmusic.pro/) (на базе версии `5.0.1`) для быстрого скачивания треков, альбомов и плейлистов с Яндекс Музыки с нормальными именами файлов, тегами и обложками.

### Какие проблемы решает проект?
1. **Технические имена вместо названий треков**: В оригинальной версии при скачивании в современных браузерах файлы часто сохранялись под случайными числами или набором символов (UUID), и всю библиотеку приходилось переименовывать вручную. Форк гарантированно сохраняет понятные имена формата `Исполнитель - Название.mp3` (или `.flac`) и нужную папку.
2. **Лишние треки и зависания при скачивании альбомов**: При пакетном скачивании альбома или плейлиста оригинальное расширение могло зависнуть на первом недоступном треке, а также скачивало лишним файлом трек, который в этот момент играл в нижней панели плеера. В форке очередь не зависает при ошибках и скачивает строго треки выбранного списка.
3. **Удобная локальная коллекция без лишней нагрузки**: Все треки скачиваются в выбранном качестве (MP3 192/320 kbps или FLAC без потерь) с уже вшитыми ID3/Vorbis-тегами и обложкой — готовые к переносу на телефон, плеер или в медиатеку.

### Что исправлено по сравнению с оригиналом (yandexmusic.pro 5.0.1)
- **Сохранение реальных имён файлов**: Перенос генерации загружаемых файлов в изолированный контекст расширения и принудительное закрепление имени через обработчик загрузок браузера; удалена подмена имени на случайные числа.
- **Надёжное получение названий и тегов**: Очистка запрещённых для Windows/macOS/Linux символов, переносов строк и сверхдлинных путей; автоматическое подтягивание метаданных через API Яндекс Музыки, если вёрстка страницы не отдала имя или альбом.
- **Быстрое 20-поточное скачивание**: Параллельная загрузка до 20 треков одновременно с одновременной загрузкой аудио и обложки, без зависаний очереди при сбое отдельного трека.
- **Исключение трека из плеера при пакетном скачивании**: Кнопка «Скачать» на странице альбома, плейлиста, артиста или чарта больше не захватывает текущий играющий трек из нижней панели плеера.
- **Приватность и очистка кода**: Удалён встроенный в оригинал трекер посещаемых сайтов (`rdtds.net`), удалённое самоудаление расширения (`uninstallSelf`) и лишнее разрешение `management`.

### Установка и скачивание
Готовый релиз можно скачать со страницы релизов:
👉 **[Последние релизы](https://github.com/MaximXR/yandexmusic-pro-fork/releases)**

1. Скачайте архив `yandexmusic-pro-fork-5.0.2.zip` из последнего релиза и распакуйте его в любую постоянную папку (например, рядом с документами).
2. Откройте в браузере страницу расширений (`chrome://extensions` или `browser://extensions`).
3. Включите **«Режим разработчика»** (Developer mode) в правом верхнем углу.
4. Нажмите **«Загрузить распакованное расширение»** (Load unpacked) и выберите распакованную папку с `manifest.json`.
5. При запросе прав разрешите доступ к необходимым сайтам и откройте настройки расширения (иконка расширения на панели), чтобы выбрать формат (`MP3` / `FLAC`), качество, размер обложки, нумерацию и папку сохранения.

### Основные возможности
- **Реальные имена файлов и подпапки**: Формат `Исполнитель - Название`, опциональный номер трека (`1. ...`) и сохранение в выбранную подпапку внутри «Загрузок».
- **20 потоков загрузки**: Быстрое скачивание целых альбомов, плейлистов, чартов и дискографий с возможностью остановки в любой момент.
- **MP3 и Lossless FLAC**: Запись метаданных (исполнитель, название, альбом, год, лейбл, номер трека) и обложки до `1000x1000`.
- **Скачивание в один клик**: Кнопки напротив каждого трека, кнопка скачивания текущего трека в плеере и кнопка «Скачать» для всего списка.

### Системные требования и совместимость
- Совместимость: браузеры на базе **Chromium 109+** (Google Chrome, Яндекс Браузер, Microsoft Edge, Opera, Vivaldi, Brave) на Windows, macOS и Linux.
- Требования: авторизованный или открытый доступ к `music.yandex.*` в браузере.

### От автора: сделано с душой ❤️
Этот форк доработан, чтобы любимую музыку можно было быстро сохранять в личную коллекцию сразу с правильными названиями, обложками и без лишнего мусора. Основано на расширении с сайта [yandexmusic.pro](https://yandexmusic.pro/).

Если проект сэкономил вам время или оказался полезен:
- **Поддержите проект звездой** 🌟 на [GitHub](https://github.com/MaximXR/yandexmusic-pro-fork) — это помогает другим пользователям узнать о проекте.
- **Делитесь идеями и замечаниями** в Issues.

---

## English

An unofficial community-maintained fork of the [yandexmusic.pro](https://yandexmusic.pro/) browser extension (forked from `5.0.1`) for fast downloading of Yandex Music tracks, albums, and playlists with preserved filenames, embedded tags, and cover art.

### What Problems Does It Solve?
1. **Technical Filenames Instead of Track Titles**: On modern Chromium browsers, the original extension frequently dropped intended filenames and saved audio under random numbers or UUID strings. This fork preserves readable `Artist - Title.mp3` (or `.flac`) filenames and custom subfolders reliably.
2. **Extra Track & Stalled Batch Downloads**: Clicking "Download All" on an album or playlist in the original extension could stall on a single failed track and mistakenly downloaded whatever unrelated track was playing in the bottom player bar. The fork isolates album/playlist lists from the player bar and keeps the queue moving on errors.
3. **Ready-to-Use Music Library**: Tracks are saved in MP3 (192/320 kbps) or lossless FLAC with embedded ID3/Vorbis metadata and cover artwork, ready for offline playback on any device.

### Fixes Over Upstream (yandexmusic.pro 5.0.1)
- **Guaranteed Track Filenames**: Moved Blob creation into an isolated extension offscreen context, enforced target filenames through the browser filename-determination hook, and removed the random-number filename fallback.
- **Safe Filename Sanitization & Metadata Fallback**: Sanitizes OS-invalid characters, line breaks, reserved device names, and long UTF-8 paths; automatically enriches missing titles, artists, albums, years, labels, and covers via Yandex Music metadata APIs.
- **20-Thread Fast Downloading**: Concurrent 20-worker download pool fetching audio and cover art in parallel without queue deadlocks when individual tracks fail.
- **Clean Batch Album/Playlist Downloads**: Excluded the bottom player bar button from "Download All" so only tracks belonging to the opened page are downloaded.
- **Privacy Cleanup**: Removed the upstream visited-URL affiliate tracker (`rdtds.net`), remote self-uninstall trigger (`uninstallSelf`), and the unused `management` permission.

### Installation & Download
Download the latest release from GitHub Releases:
👉 **[Download Latest Release](https://github.com/MaximXR/yandexmusic-pro-fork/releases)**

1. Download `yandexmusic-pro-fork-5.0.2.zip` from the latest release and extract it to a permanent folder.
2. Open your browser's extensions page (`chrome://extensions` or `browser://extensions`).
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the extracted folder containing `manifest.json`.
5. Grant site access when prompted and click the extension icon to configure format (`MP3` / `FLAC`), bitrate, cover size, track numbering, and download subfolder.

### Key Features
- **Clean Filenames & Subfolders**: Saves as `Artist - Title` with optional track numbering and custom subfolder inside Downloads.
- **20 Concurrent Download Threads**: Rapidly downloads full albums, playlists, charts, and artist tracks with instant abort support.
- **MP3 & Lossless FLAC**: Writes full ID3 / VorbisComment tags and embeds cover art up to `1000x1000`.
- **One-Click Controls**: Per-track buttons, active player bar button, and page-wide batch download button.

### Prerequisites & Compatibility
- Compatibility: **Chromium 109+** browsers (Google Chrome, Yandex Browser, Microsoft Edge, Opera, Vivaldi, Brave) on Windows, macOS, and Linux.
- Runtime prerequisites: Active browser access to `music.yandex.*`.

### From the Author: Crafted with Care ❤️
This fork was built to make offline archiving from Yandex Music fast, reliable, and free of manual file renaming. Based on the extension from [yandexmusic.pro](https://yandexmusic.pro/).

If this project saved you time or improved your workflow:
- **Star this repository** 🌟 on [GitHub](https://github.com/MaximXR/yandexmusic-pro-fork) to help other users discover it.
- **Share feedback or ideas** in Issues.
