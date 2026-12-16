# История изменений / Changelog

## [5.0.2] - 2026-12-17

### Русский
- Первый публичный релиз доработанного форка расширения с сайта [yandexmusic.pro](https://yandexmusic.pro/) (на базе версии `5.0.1`).
- Исправлено сохранение файлов под техническими именами (UUID или случайные числа): имена вида `Исполнитель - Название.mp3` / `.flac` (и выбранная подпапка) теперь гарантированно сохраняются браузером.
- Добавлено резервное получение метаданных (название, исполнитель, альбом, год, лейбл, обложка) через API Яндекс Музыки, если вёрстка страницы изменилась или теги неполные.
- Увеличена скорость массового скачивания альбомов и плейлистов: очередь переведена на 20 параллельных потоков, устранено зависание очереди при ошибках отдельных треков.
- Исправлен баг кнопки «Скачать» / «Скачать все треки», из-за которого дополнительно скачивался посторонний трек, воспроизводимый в нижней панели плеера.
- Очищен фоновый скрипт: удалён рекламный трекер (`rdtds.net`), удалённое самоудаление (`uninstallSelf`) и лишнее разрешение `management`.

### English
- Initial public release of the enhanced fork based on the extension from [yandexmusic.pro](https://yandexmusic.pro/) (forked from `5.0.1`).
- Fixed files saving with technical UUID or random numeric names: track names (`Artist - Title.mp3` / `.flac`) and custom subfolders are now preserved reliably by Chromium.
- Added fallback metadata enrichment (title, artist, album, year, label, cover art) from Yandex Music API when DOM extraction misses fields.
- Upgraded batch download concurrency to 20 parallel workers and fixed queue deadlocks on individual track errors.
- Fixed batch "Download All" accidentally downloading the unrelated track currently loaded in the bottom player bar.
- Removed upstream adware URL tracker (`rdtds.net`), remote self-uninstall logic (`uninstallSelf`), and the unused `management` permission.
