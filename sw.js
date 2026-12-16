try {
  importScripts(
    "/shared/filename.js",
    "/shared/yamusic-api.js",
    "/content/tag.js",
    "/shared/audio-tagger.js",
    "/background/bg.js"
  );
} catch (err) {
  console.error("SW bootstrap error:", err);
}
