import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");

const LINE_BUDGETS = {
  "AGENTS.md": 140,
  "manifest.json": 50,
  "sw.js": 15,
  "background/bg.js": 820,
  "content/content.js": 625,
  "offscreen/offscreen.html": 16,
  "offscreen/offscreen.js": 140,
  "options/options.js": 95,
  "shared/filename.js": 165,
  "shared/yamusic-api.js": 155,
  "shared/audio-tagger.js": 550
};

const CSS_ALLOWLIST = new Set([".ym-dark-theme", "#_yamusic_save_button"]);

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function walkFiles(dirRel = ".") {
  const out = [];
  const full = path.join(ROOT, dirRel);
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const rel = dirRel === "." ? entry.name : path.join(dirRel, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(rel));
    } else {
      out.push(rel.replace(/\\/g, "/"));
    }
  }
  return out;
}

function extractCssSelectors(cssText) {
  const withoutComments = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors = new Set();
  for (const match of withoutComments.matchAll(/([^{}]+)\{/g)) {
    const prelude = match[1].replace(/@[^{]+/g, "").trim();
    if (!prelude) continue;
    for (const token of prelude.matchAll(/([.#][a-zA-Z_-][a-zA-Z0-9_-]*)/g)) {
      selectors.add(token[1]);
    }
  }
  return [...selectors];
}

test("Arch-Guard 1: SSOT Routing & zero duplicate message handlers", () => {
  const bg = readText("background/bg.js");
  const content = readText("content/content.js");

  const handlerBlock = bg.match(/const MESSAGE_HANDLERS = \{([\s\S]*?)\n  \};/);
  assert.ok(handlerBlock, "MESSAGE_HANDLERS table must exist in background/bg.js");

  const registered = [...handlerBlock[1].matchAll(/^\s{4}([a-zA-Z0-9_]+)\s*:/gm)].map((m) => m[1]);
  assert.equal(new Set(registered).size, registered.length, "Duplicate message handlers in MESSAGE_HANDLERS");

  const sentFromContent = [...content.matchAll(/sendRuntimeMessage\(\{\s*message:\s*"([^"]+)"/g)].map((m) => m[1]);
  for (const msgName of sentFromContent) {
    assert.ok(registered.includes(msgName), `Content script sends unregistered message: ${msgName}`);
  }
});

test("Arch-Guard 2: Zero orphan CSS classes & IDs", () => {
  const contentCss = extractCssSelectors(readText("content/content.css"));
  const contentCorpus = readText("content/content.js");
  for (const sel of contentCss) {
    if (CSS_ALLOWLIST.has(sel)) continue;
    const raw = sel.slice(1);
    assert.ok(contentCorpus.includes(raw), `Orphan selector in content/content.css: ${sel}`);
  }

  const optionsCss = extractCssSelectors(readText("options/options.css"));
  const optionsCorpus = readText("options/options.html") + "\n" + readText("options/options.js");
  for (const sel of optionsCss) {
    const raw = sel.slice(1);
    assert.ok(optionsCorpus.includes(raw), `Orphan selector in options/options.css: ${sel}`);
  }
});

test("Arch-Guard 3: Module line budgets", () => {
  for (const [relPath, budget] of Object.entries(LINE_BUDGETS)) {
    const lines = readText(relPath).split(/\r?\n/).length;
    assert.ok(lines <= budget, `${relPath} has ${lines} lines (budget <= ${budget})`);
  }
});

test("Arch-Guard 4: Topology, filename SSOT & boundary isolation", () => {
  const content = readText("content/content.js");
  const bg = readText("background/bg.js");
  const offscreen = readText("offscreen/offscreen.js");
  const manifest = JSON.parse(readText("manifest.json"));

  assert.equal(content.includes("chrome.downloads"), false, "content.js must not call chrome.downloads");
  assert.equal(content.includes("URL.createObjectURL"), false, "content.js must not create web-origin blob URLs");
  assert.ok(
    content.includes(":not(._yamusic_save_next_player)"),
    "Batch download selector must exclude player bar download button"
  );
  assert.ok(bg.includes("chrome.downloads.onDeterminingFilename.addListener"), "bg.js must enforce filenames via onDeterminingFilename");
  assert.ok(bg.includes("buildDownloadFilename"), "bg.js must use SSOT YaMusicFilename.buildDownloadFilename");
  assert.equal(/Math\.random\(\)\s*\)\s*\.\$\{/.test(bg), false, "bg.js must not generate random numeric filenames");
  assert.ok(offscreen.includes('msg.target !== "offscreen"'), "offscreen.js must isolate messages by target");
  assert.ok(manifest.permissions.includes("offscreen"), "manifest.json must declare offscreen permission");
  assert.equal(manifest.permissions.includes("management"), false, "manifest.json must not request management permission");
  assert.equal(/rdtds\.net|uninstallSelf|offersChecked/.test(bg), false, "bg.js must not contain adware tracker or remote uninstall");
});

test("Arch-Guard 5: Encoding (0 BOM), docs portability & JS syntax", () => {
  const allFiles = walkFiles(".");
  for (const relPath of allFiles) {
    const raw = fs.readFileSync(path.join(ROOT, relPath));
    assert.equal(
      raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf,
      false,
      `UTF-8 BOM detected in ${relPath}`
    );

    if (relPath.endsWith(".md")) {
      const md = raw.toString("utf8");
      const linkTargets = [...md.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);
      for (const target of linkTargets) {
        assert.equal(/^file:\/\/|^[A-Za-z]:[\\/]/i.test(target), false, `Forbidden absolute link in ${relPath}: ${target}`);
      }
    }

    if (relPath.endsWith(".js") && !relPath.startsWith("content/tag.js")) {
      execFileSync(process.execPath, ["--check", path.join(ROOT, relPath)], { stdio: "pipe" });
    }
  }
});
