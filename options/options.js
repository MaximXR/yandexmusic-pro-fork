(() => {
  "use strict";

  const extApi = globalThis.browser || globalThis.chrome;

  class OptionsController {
    #fieldMap = {
      coverSize: "cover",
      audioFormat: "format",
      bitrateQuality: "quality",
      tags: "tags",
      position: "position",
      userFolder: "folder"
    };
    #folderEl = document.getElementById("folder");
    #folderNameEl = document.getElementById("folderName");
    #qualityBlockEl = document.getElementById("qualityBlock");
    #storageKeys = [...Object.values(this.#fieldMap), "path"];

    constructor() {
      this.#init();
    }

    #init() {
      extApi.storage.local.get("path", (res) => {
        if (res.path === undefined) {
          extApi.storage.local.set({ folder: false, path: "" }, () => this.#loadValues());
        } else {
          this.#loadValues();
        }
      });
      this.#bindEvents();
    }

    #loadValues() {
      extApi.storage.local.get(this.#storageKeys, (res) => {
        if (res.format === undefined) res.format = "mp3";
        for (const [domId, key] of Object.entries(this.#fieldMap)) {
          const el = document.getElementById(domId);
          if (!el) continue;
          if (el.type === "checkbox") el.checked = Boolean(res[key]);
          else el.value = res[key] || el.value;
        }
        if (res.path !== undefined && this.#folderNameEl) {
          this.#folderNameEl.value = res.path;
        }
        this.#updateVisibility(res);
      });
    }

    #updateVisibility(state) {
      this.#folderEl?.classList.toggle("is-hidden", !state.folder);
      this.#qualityBlockEl?.classList.toggle("is-hidden", state.format === "flac");
    }

    #bindEvents() {
      for (const [domId, key] of Object.entries(this.#fieldMap)) {
        const el = document.getElementById(domId);
        if (!el) continue;
        el.addEventListener("change", () => {
          const val = el.type === "checkbox" ? el.checked : el.value;
          extApi.storage.local.set({ [key]: val }, () => {
            extApi.storage.local.get(Object.values(this.#fieldMap), (state) => {
              this.#updateVisibility(state);
            });
          });
        });
      }

      this.#folderNameEl?.addEventListener("input", () => {
        const clean = this.#folderNameEl.value
          .replace(/[^a-zA-Z0-9а-яА-ЯёЁ\s_-]/g, "")
          .replace(/\s+/g, " ");
        extApi.storage.local.set({ path: clean });
      });
    }
  }

  document.addEventListener("DOMContentLoaded", () => new OptionsController());
})();
