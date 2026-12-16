(() => {
  "use strict";

  const extApi = globalThis.browser || globalThis.chrome;
  const { extractTrackIdFromHref } = globalThis.YaMusicApi;

  const MAX_CONCURRENT_DOWNLOADS = 20;
  const TRACK_ROW_SELECTOR = '.d-track, .track, div[class*="Track_root"]';
  const BATCH_TRACK_BUTTON_SELECTOR =
    'div._yamusic_save_next:not(._yamusic_save_next_player):not([class*="TrackModal_root__"] div._yamusic_save_next):not([class*="PlayerBar"] div._yamusic_save_next)';
  const HEADER_CONTROLS_SELECTOR =
    'div[class*="PageHeaderPlaylist_mainControls__"], div[class*="CommonPageHeader_controls__"], div[class*="PageHeaderArtist_controls__"], div[class*="ArtistTracksPage_content__"], div[class*="ChartTracksPage_content__"]';

  function sendRuntimeMessage(payload) {
    return new Promise((resolve) => {
      try {
        extApi.runtime.sendMessage(payload, (response) => {
          if (extApi.runtime?.lastError) {
            resolve({ ok: false, error: extApi.runtime.lastError.message });
            return;
          }
          resolve(response);
        });
      } catch (err) {
        resolve({ ok: false, error: err?.message || "Runtime message failed" });
      }
    });
  }

  function cleanText(el) {
    return el?.textContent ? el.textContent.replace(/\s+/g, " ").trim() : "";
  }

  function joinTexts(elements, separator = ", ") {
    return Array.from(elements || [])
      .map(cleanText)
      .filter(Boolean)
      .join(separator);
  }

  function appendVersion(title, version) {
    if (!title) return version || "";
    if (!version) return title;
    return title.toLowerCase().includes(version.toLowerCase()) ? title : `${title} ${version}`;
  }

  function notifyFileDone() {
    const targetDoc = window.top?.document || document;
    targetDoc.dispatchEvent(new CustomEvent("_yamusic_file_done"));
  }

  class TrackExtractor {
    static extractFromRow(rowEl) {
      if (!rowEl) return null;

      const linkHref =
        rowEl.querySelector("a[class*='Meta_albumLink__']")?.getAttribute("href") ||
        rowEl.querySelector("a[href*='/track/']")?.getAttribute("href") ||
        "";
      const trackId =
        extractTrackIdFromHref(linkHref) ||
        rowEl.getAttribute("data-track-id") ||
        rowEl.getAttribute("track-id") ||
        "";

      if (!trackId) return null;

      const position = cleanText(
        rowEl.querySelector("div[class*='PlayButtonWithPosition_root'], .d-track__index")
      );
      const baseTitle =
        cleanText(rowEl.querySelector("span[class*='Meta_title__'], .d-track__title")) ||
        cleanText(rowEl.querySelector("a[class*='Meta_albumLink__'], a[href*='/track/']"));
      const version = cleanText(rowEl.querySelector("span[class*='Meta_version__'], .d-track__version"));
      const title = appendVersion(baseTitle, version);

      const artistNodes = rowEl.querySelectorAll(
        "span[class*='Meta_artistCaption__'], .d-track__artists a, a[href*='/artist/']"
      );
      const artist =
        joinTexts(artistNodes) ||
        joinTexts(document.querySelectorAll("span[class*='PageHeaderAlbumMeta_artistLabel__']"));

      const album = joinTexts(document.querySelectorAll("span[class*='PageHeaderTitle_font_short__']"), " ");
      const year = cleanText(document.querySelector("div[class*='PageHeaderAlbumMeta_year_dot__']"));
      const label = cleanText(document.querySelector('a[class*="CommonAlbumPage_labelLink__"] span'));
      const coverEl =
        rowEl.querySelector(
          "img[class*='PlayButtonWithCover_coverImage__'], img[class*='EntityCover_image__'], img.d-track__cover"
        ) || document.querySelector("img[class*='PageHeaderCover_coverImage__']");
      const coverUrl = coverEl?.getAttribute("src") || "";

      return { trackId, position, title, artist, album, year, label, coverUrl };
    }

    static extractFromPlayerBar(btnEl) {
      const trackId = extractTrackIdFromHref(btnEl?.dataset?.trackHref);
      if (!trackId) return null;

      const desc = document.querySelector(
        '[class*="PlayerBarDesktopWithBackgroundProgressBar_description__"], [class*="PlayerBar_description__"]'
      );
      const baseTitle = cleanText(desc?.querySelector('[class*="Meta_title__"], a[href*="/track/"]'));
      const version = cleanText(desc?.querySelector('[class*="Meta_version__"]'));
      const title = appendVersion(baseTitle, version);
      const artist = joinTexts(desc?.querySelectorAll('[class*="Meta_artistCaption__"], a[href*="/artist/"]'));
      const coverEl = document.querySelector(
        '[class*="PlayerBarDesktopWithBackgroundProgressBar_cover__"], [class*="PlayerBar_cover__"]'
      );

      return {
        trackId,
        position: "",
        title,
        artist,
        album: "",
        year: "",
        label: "",
        coverUrl: coverEl?.src || ""
      };
    }
  }

  class DownloadQueue {
    #activeCount = 0;
    #queue = [];

    enqueue(buttonEl, trackMeta) {
      if (!trackMeta?.trackId) return;
      if (buttonEl?.classList.contains("_loading")) return;

      buttonEl?.classList.add("_loading");
      this.#queue.push({ buttonEl, trackMeta });
      this.#pump();
    }

    abortPending() {
      const pending = this.#queue.splice(0, this.#queue.length);
      for (const task of pending) {
        task.buttonEl?.classList.remove("_loading");
      }
    }

    #pump() {
      while (this.#activeCount < MAX_CONCURRENT_DOWNLOADS && this.#queue.length > 0) {
        const task = this.#queue.shift();
        this.#activeCount += 1;
        this.#runTask(task);
      }
    }

    async #runTask({ buttonEl, trackMeta }) {
      let result = null;
      try {
        result = await sendRuntimeMessage({ message: "downloadTrack", track: trackMeta });
      } finally {
        buttonEl?.classList.remove("_loading");
        this.#activeCount = Math.max(0, this.#activeCount - 1);
        this.#pump();
      }

      if (result?.ok && typeof result.downloadId === "number") {
        this.#watchDownloadCompletion(result.downloadId);
      } else {
        notifyFileDone();
      }
    }

    #watchDownloadCompletion(downloadId) {
      const deadline = Date.now() + 5 * 60 * 1000;
      const poll = async () => {
        if (Date.now() > deadline) {
          notifyFileDone();
          return;
        }
        const status = await sendRuntimeMessage({ message: "checkBrowserDownloadStatus", downloadId });
        if (status?.isFinished !== false) {
          notifyFileDone();
        } else {
          setTimeout(poll, 350);
        }
      };
      poll();
    }
  }

  class UiFactory {
    static createTrackButton(controlsEl) {
      if (controlsEl.querySelector("._yamusic_save_next")) return null;
      const firstBtn = controlsEl.querySelector("button");
      const btn = document.createElement("div");
      btn.classList.add("_yamusic_save_next");
      btn.title = "Скачать";
      btn.style.backgroundImage = `url('chrome-extension://${extApi.runtime.id}/images/save_icon.svg')`;
      controlsEl.insertBefore(btn, firstBtn || null);
      return btn;
    }

    static bindTrackButton(btn, extractFn, queue) {
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        event.preventDefault();
        if (btn.classList.contains("_loading")) return;
        const meta = extractFn();
        if (meta) queue.enqueue(btn, meta);
      });
    }

    static createAllButton(containerEl) {
      if (containerEl.querySelector("._yamusic_save_all")) return null;

      const playControl = document.querySelector(
        '[class*="CommonPageHeader_playControl"], [class*="PageHeaderArtist_playControl"]'
      );
      const trailerControl = document.querySelector(
        '[class*="PageHeaderPlaylist_trailerControl"], [class*="PageHeaderArtist_trailerControl"]'
      );
      const tracksPageContent = document.querySelector(
        '[class*="ArtistTracksPage_content__"], [class*="ChartTracksPage_content__"]'
      );
      if (!playControl && !tracksPageContent) return null;

      const btn = document.createElement("button");
      btn.classList.add("_yamusic_save_all");
      btn.type = "button";
      btn.title = "Скачать все треки";

      const isArtistHeader = containerEl.matches('[class*="PageHeaderArtist_controls__"]');
      if (playControl) {
        if (isArtistHeader) {
          containerEl.style.gridTemplateAreas = '"play download trailer like pinOrDonate menu"';
          playControl.style.gridArea = "play";
          btn.style.gridArea = "download";
          if (trailerControl) trailerControl.style.gridArea = "trailer";
          playControl.style.marginRight = "0";
          if (trailerControl) trailerControl.style.marginLeft = "0";
        } else {
          playControl.style.order = "1";
          btn.style.order = "2";
          if (trailerControl) {
            trailerControl.style.order = "3";
            trailerControl.style.marginLeft = "1px";
          }
          playControl.style.marginRight = "1px";
        }
      }

      const iconEl = document.createElement("span");
      iconEl.classList.add("_yamusic_save_icon");
      iconEl.style.backgroundImage = `url('chrome-extension://${extApi.runtime.id}/images/save_icon.svg')`;

      const labelEl = document.createElement("span");
      labelEl.textContent = "Скачать";
      btn.appendChild(iconEl);
      btn.appendChild(labelEl);

      let aborted = false;
      let frameEl = null;
      let onFileDone = null;
      let onMouseEnter = null;
      let onMouseLeave = null;

      const cleanupListeners = () => {
        if (onFileDone) window.top.document.removeEventListener("_yamusic_file_done", onFileDone);
        if (onMouseEnter) btn.removeEventListener("mouseenter", onMouseEnter);
        if (onMouseLeave) btn.removeEventListener("mouseleave", onMouseLeave);
      };

      const resetLabelLater = () => {
        setTimeout(() => {
          if (!btn.classList.contains("_processing") && !btn.classList.contains("_can-abort")) {
            const pageContent = document.querySelector(
              '[class*="ArtistTracksPage_content__"], [class*="ChartTracksPage_content__"]'
            );
            const isHeaderless =
              !document.querySelector('[class*="CommonPageHeader_playControl"], [class*="PageHeaderArtist_playControl"]') &&
              pageContent;
            labelEl.textContent = isHeaderless ? "Скачать все треки" : "Скачать";
          }
        }, 3000);
      };

      btn.addEventListener("click", async () => {
        if (btn.classList.contains("_can-abort")) {
          aborted = true;
          cleanupListeners();
          if (frameEl) {
            frameEl.remove();
            frameEl = null;
          }
          btn.classList.remove("_processing", "_can-abort");
          labelEl.textContent = "Загрузка остановлена";
          btn.title = "Скачать все треки";
          resetLabelLater();
          return;
        }

        if (btn.classList.contains("_processing") || btn.classList.contains("_success")) return;

        aborted = false;
        btn.classList.add("_processing");

        const pageUrl = location.href;
        if (!/\/(?:playlists|album|artist)\/|\/chart(?:\/|$)/.test(pageUrl)) {
          labelEl.textContent = "Не тот тип страницы";
          btn.classList.remove("_processing");
          return;
        }

        labelEl.textContent = "Загрузка...";
        document.getElementById("_yamusic_iframe")?.remove();

        const iframe = document.createElement("iframe");
        iframe.id = "_yamusic_iframe";
        frameEl = iframe;
        iframe.src = pageUrl;
        document.body.appendChild(iframe);

        await new Promise((resolve) => {
          iframe.onload = resolve;
          setTimeout(resolve, 7000);
        });
        if (aborted) return;

        const frameDoc = iframe.contentDocument || iframe.contentWindow?.document;
        const frameWin = iframe.contentWindow;
        if (!frameDoc || !frameWin) {
          labelEl.textContent = "Ошибка доступа";
          btn.classList.remove("_processing");
          iframe.remove();
          frameEl = null;
          return;
        }

        let prevCount = 0;
        let stableTicks = 0;
        while (stableTicks < 4) {
          if (aborted) return;
          const count = frameDoc.querySelectorAll(BATCH_TRACK_BUTTON_SELECTOR).length;
          if (count === prevCount && count > 0) stableTicks += 1;
          else {
            stableTicks = 0;
            prevCount = count;
          }
          await new Promise((r) => setTimeout(r, 1200));
        }

        const trackButtons = frameDoc.querySelectorAll(BATCH_TRACK_BUTTON_SELECTOR);
        if (trackButtons.length === 0) {
          labelEl.textContent = "Треки не найдены";
          btn.classList.remove("_processing");
          iframe.remove();
          frameEl = null;
          return;
        }

        btn.classList.add("_can-abort");
        btn.title = "Остановить скачивание";

        let completedCount = 0;
        const totalCount = trackButtons.length;
        let hovering = false;

        const updateProgressLabel = () => {
          if (!btn.classList.contains("_can-abort")) return;
          if (hovering) {
            labelEl.textContent = "Остановить";
          } else {
            const current = completedCount < totalCount ? completedCount + 1 : totalCount;
            labelEl.textContent = `Скачиваем ${current}/${totalCount}`;
          }
        };

        onFileDone = () => {
          completedCount += 1;
          updateProgressLabel();
        };
        onMouseEnter = () => {
          hovering = true;
          updateProgressLabel();
        };
        onMouseLeave = () => {
          hovering = false;
          updateProgressLabel();
        };

        window.top.document.addEventListener("_yamusic_file_done", onFileDone);
        btn.addEventListener("mouseenter", onMouseEnter);
        btn.addEventListener("mouseleave", onMouseLeave);
        labelEl.textContent = `Скачиваем 1/${totalCount}`;

        for (const trackBtn of trackButtons) {
          if (aborted) {
            cleanupListeners();
            return;
          }
          try {
            trackBtn.click();
          } catch {
            trackBtn.dispatchEvent(new frameWin.MouseEvent("click", { bubbles: true, cancelable: true, view: frameWin }));
          }
          await new Promise((r) => setTimeout(r, 20));
        }

        while (completedCount < totalCount) {
          if (aborted) {
            cleanupListeners();
            return;
          }
          await new Promise((r) => setTimeout(r, 250));
        }

        cleanupListeners();
        if (frameEl) {
          frameEl.remove();
          frameEl = null;
        }
        btn.classList.remove("_processing", "_can-abort");
        btn.classList.add("_success");
        btn.title = "Скачать все треки";
        labelEl.textContent = "Загрузка завершена";
      });

      if (playControl) {
        playControl.after(btn);
      } else if (tracksPageContent) {
        labelEl.textContent = "Скачать все треки";
        const heading = document.querySelector(
          'div[class*="ArtistTracksPage_root__"] > header > div[class*="TextHeader_staticItem__"] > h1, div[class*="ChartTracksPage_root__"] > header > div[class*="TextHeader_staticItem__"] > h1'
        );
        heading?.after(btn);
      }

      return btn;
    }
  }

  class TrackScanner {
    static scan(queue) {
      const rows = document.querySelectorAll(TRACK_ROW_SELECTOR);
      for (const row of rows) {
        if (row.tagName !== "DIV" && row.tagName !== "SECTION") continue;
        TrackScanner.#attachToRow(row, queue);
      }

      const headerControls = document.querySelector(HEADER_CONTROLS_SELECTOR);
      if (headerControls && !headerControls.classList.contains("_yamusic_all_ready")) {
        headerControls.classList.add("_yamusic_all_ready");
        UiFactory.createAllButton(headerControls);
      }
    }

    static #attachToRow(row, queue) {
      if (row.closest('[class*="PlayerBar"]')) return;
      const controls = row.querySelector("div[class*='ControlsBar_root'], div[class*='PlayerBarDesktop_meta']");
      if (!controls) return;

      if (!controls.querySelector("._yamusic_save_next")) {
        const btn = UiFactory.createTrackButton(controls);
        if (btn) {
          UiFactory.bindTrackButton(btn, () => TrackExtractor.extractFromRow(row), queue);
        }
      }
      row.classList.add("_yamusic_ready");
    }
  }

  class App {
    #queue = new DownloadQueue();

    #syncPlayerBarButton() {
      try {
        if (window.self !== window.top && window.frameElement?.id === "_yamusic_iframe") return;
      } catch {
        // Cross-origin frame check ignored.
      }
      const metaContainer = document.querySelector('[class*="PlayerBarDesktopWithBackgroundProgressBar_meta__"]');
      if (!metaContainer) return;

      const desc = document.querySelector('[class*="PlayerBarDesktopWithBackgroundProgressBar_description__"]');
      if (!desc) return;

      const trackLink = desc.querySelector('a[href*="/track/"]');
      const stateIcon = document.querySelector(
        '[class*="BaseSonataControlsDesktop_sonataButton__"] use[*|href*="play"], [class*="BaseSonataControlsDesktop_sonataButton__"] use[*|href*="pause"]'
      );

      if (!trackLink || !stateIcon || stateIcon.closest("button")?.disabled) {
        metaContainer.querySelector("._yamusic_save_next_player")?.remove();
        return;
      }

      const href = trackLink.getAttribute("href");
      const existing = metaContainer.querySelector("._yamusic_save_next_player");
      if (existing) {
        if (existing.dataset.trackHref !== href) {
          existing.dataset.trackHref = href;
          existing.classList.remove("_loading");
        }
        return;
      }

      const btn = document.createElement("div");
      btn.classList.add("_yamusic_save_next", "_yamusic_save_next_player");
      btn.title = "Скачать текущий трек";
      btn.dataset.trackHref = href;
      const iconUrl = extApi.runtime.getURL("images/save_icon.svg");
      btn.style.webkitMaskImage = `url('${iconUrl}')`;
      btn.style.maskImage = `url('${iconUrl}')`;
      metaContainer.insertBefore(btn, metaContainer.firstChild);
    }

    #init() {
      TrackScanner.scan(this.#queue);
      this.#syncPlayerBarButton();

      document.addEventListener(
        "click",
        (event) => {
          const btn = event.target.closest("._yamusic_save_next_player");
          if (!btn) return;
          event.preventDefault();
          event.stopPropagation();
          if (btn.classList.contains("_loading")) return;

          const meta = TrackExtractor.extractFromPlayerBar(btn);
          if (meta) this.#queue.enqueue(btn, meta);
        },
        { capture: true }
      );

      new MutationObserver(() => {
        TrackScanner.scan(this.#queue);
        this.#syncPlayerBarButton();
      }).observe(document.body, { childList: true, subtree: true });
    }

    launch() {
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => this.#init());
      } else {
        this.#init();
      }
    }
  }

  new App().launch();
})();
