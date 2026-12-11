(function () {
  "use strict";

  try {
    Object.defineProperty(window, "caches", {
      get: function () { return undefined; }
    });
  } catch (e) {}

  // Track WebAudio contexts so user interaction cleanly unlocks audio
  var trackedAudioContexts = [];
  var NativeAC = window.AudioContext || window.webkitAudioContext;
  if (typeof NativeAC === "function") {
    var origDecode = NativeAC.prototype.decodeAudioData;
    if (typeof origDecode === "function") {
      NativeAC.prototype.decodeAudioData = function (audioData, successCb, errorCb) {
        var res = origDecode.call(this, audioData, successCb, errorCb);
        if (res && typeof res.catch === "function") {
          res.catch(function () {});
        }
        return res;
      };
    }
    var WrappedAC = function () {
      var ctx = new NativeAC();
      trackedAudioContexts.push(ctx);
      return ctx;
    };
    WrappedAC.prototype = NativeAC.prototype;
    window.AudioContext = WrappedAC;
    if (window.webkitAudioContext) {
      window.webkitAudioContext = WrappedAC;
    }
    var unlockAudio = function () {
      for (var i = 0; i < trackedAudioContexts.length; i++) {
        if (trackedAudioContexts[i] && trackedAudioContexts[i].state === "suspended") {
          trackedAudioContexts[i].resume().catch(function () {});
        }
      }
    };
    window.addEventListener("pointerdown", unlockAudio, { passive: true });
    window.addEventListener("keydown", unlockAudio, { passive: true });
  }

  var container = document.querySelector("#unity-container");
  var canvas = document.querySelector("#unity-canvas");
  var loadingBar = document.querySelector("#unity-loading-bar");
  var progressBarFull = document.querySelector("#unity-progress-bar-full");
  var loadingStatus = document.querySelector("#unity-loading-status");
  var warningBanner = document.querySelector("#unity-warning");

  if (canvas) {
    canvas.setAttribute("tabindex", "0");
    var focusCanvas = function () {
      try { canvas.focus({ preventScroll: true }); } catch (e) { try { canvas.focus(); } catch (e2) {} }
    };
    canvas.addEventListener("pointerdown", focusCanvas, { passive: true });
    canvas.addEventListener("touchstart", focusCanvas, { passive: true });
  }

  function setProgress(pct, label) {
    var clamped = Math.max(0, Math.min(100, pct));
    if (progressBarFull) {
      progressBarFull.style.width = clamped.toFixed(1) + "%";
    }
    if (loadingStatus && label) {
      loadingStatus.textContent = label;
    }
  }

  function unityShowBanner(msg, type) {
    function updateBannerVisibility() {
      warningBanner.style.display = warningBanner.children.length ? "block" : "none";
    }
    var div = document.createElement("div");
    div.textContent = msg;
    if (type === "error") {
      div.style.cssText = "background:#B3261E;color:#FFFFFF;padding:8px 12px;border-radius:8px;margin-top:4px;";
    } else {
      if (type === "warning") {
        div.style.cssText = "background:#4A4458;color:#FCD88B;padding:8px 12px;border-radius:8px;margin-top:4px;";
      }
      setTimeout(function () {
        if (div.parentNode === warningBanner) {
          warningBanner.removeChild(div);
          updateBannerVisibility();
        }
      }, 5000);
    }
    warningBanner.appendChild(div);
    updateBannerVisibility();
  }

  if (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent)) {
    var meta = document.createElement("meta");
    meta.name = "viewport";
    meta.content = "width=device-width, height=device-height, initial-scale=1.0, user-scalable=no, shrink-to-fit=yes";
    document.getElementsByTagName("head")[0].appendChild(meta);
    container.className = "unity-mobile";
    canvas.className = "unity-mobile";
  }

  loadingBar.style.display = "flex";

  var CACHE_DB = "granny-build-cache-v2";
  var CACHE_STORE = "assets";
  var CACHE_KEY = "c0568564-8ff75157";

  function openAssetDB() {
    return new Promise(function (resolve) {
      var idb = window.indexedDB;
      if (!idb) { resolve(null); return; }
      var settled = false;
      var timer = setTimeout(function () {
        if (!settled) { settled = true; resolve(null); }
      }, 1200);
      try {
        var req = idb.open(CACHE_DB, 1);
        req.onupgradeneeded = function (e) {
          var db = e.target.result;
          if (!db.objectStoreNames.contains(CACHE_STORE)) {
            db.createObjectStore(CACHE_STORE);
          }
        };
        req.onsuccess = function (e) {
          clearTimeout(timer);
          if (!settled) { settled = true; resolve(e.target.result); }
        };
        req.onerror = function () {
          clearTimeout(timer);
          if (!settled) { settled = true; resolve(null); }
        };
      } catch (err) {
        clearTimeout(timer);
        if (!settled) { settled = true; resolve(null); }
      }
    });
  }

  function readCachedAssets() {
    return openAssetDB().then(function (db) {
      if (!db) { return null; }
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(CACHE_STORE, "readonly");
          var req = tx.objectStore(CACHE_STORE).get(CACHE_KEY);
          req.onsuccess = function () {
            var val = req.result;
            db.close();
            if (val && val.data instanceof ArrayBuffer && val.wasm instanceof ArrayBuffer) {
              resolve(val);
            } else {
              resolve(null);
            }
          };
          req.onerror = function () { db.close(); resolve(null); };
        } catch (err) {
          try { db.close(); } catch (e) {}
          resolve(null);
        }
      });
    });
  }

  function writeCachedAssets(dataBuf, wasmBuf) {
    openAssetDB().then(function (db) {
      if (!db) { return; }
      try {
        var tx = db.transaction(CACHE_STORE, "readwrite");
        tx.objectStore(CACHE_STORE).put({ data: dataBuf, wasm: wasmBuf }, CACHE_KEY);
        tx.oncomplete = function () { db.close(); };
        tx.onerror = function () { db.close(); };
      } catch (err) {
        try { db.close(); } catch (e) {}
      }
    });
  }

  function fetchWithRetry(url, onProgress, retries) {
    retries = typeof retries === "number" ? retries : 3;
    return fetch(url, { cache: "force-cache" }).then(function (resp) {
      if (!resp.ok) {
        throw new Error("Failed to fetch " + url + " (" + resp.status + ")");
      }
      if (!resp.body || typeof resp.body.getReader !== "function") {
        return resp.arrayBuffer().then(function (buf) {
          onProgress(buf.byteLength, buf.byteLength);
          return buf;
        });
      }
      var contentLength = parseInt(resp.headers.get("Content-Length") || "0", 10) || 0;
      var reader = resp.body.getReader();
      var chunks = [];
      var received = 0;
      function pump() {
        return reader.read().then(function (result) {
          if (result.done) {
            var merged = new Uint8Array(received);
            var offset = 0;
            for (var i = 0; i < chunks.length; i++) {
              merged.set(chunks[i], offset);
              offset += chunks[i].length;
            }
            chunks = null;
            return merged.buffer;
          }
          chunks.push(result.value);
          received += result.value.length;
          onProgress(received, contentLength);
          return pump();
        });
      }
      return pump();
    }).catch(function (err) {
      if (retries > 0) {
        return new Promise(function (resolve) {
          setTimeout(resolve, 400);
        }).then(function () {
          return fetchWithRetry(url, onProgress, retries - 1);
        });
      }
      throw err;
    });
  }

  function mergeParts(urls, onByteProgress) {
    var loaded = new Array(urls.length).fill(0);
    var totals = new Array(urls.length).fill(0);
    return Promise.all(urls.map(function (url, idx) {
      return fetchWithRetry(url, function (rec, tot) {
        loaded[idx] = rec;
        totals[idx] = tot;
        var sumLoaded = 0;
        var sumTotal = 0;
        for (var i = 0; i < urls.length; i++) {
          sumLoaded += loaded[i];
          sumTotal += totals[i];
        }
        onByteProgress(sumLoaded, sumTotal);
      }, 3);
    })).then(function (buffers) {
      var totalLen = 0;
      for (var i = 0; i < buffers.length; i++) {
        totalLen += buffers[i].byteLength;
      }
      var combined = new Uint8Array(totalLen);
      var offset = 0;
      for (var j = 0; j < buffers.length; j++) {
        combined.set(new Uint8Array(buffers[j]), offset);
        offset += buffers[j].byteLength;
        buffers[j] = null;
      }
      return combined.buffer;
    });
  }

  function gunzipBuffer(gzBuffer) {
    if (typeof DecompressionStream !== "function") {
      return Promise.reject(new Error("Your browser is too old to decompress game assets (missing DecompressionStream)."));
    }
    var stream = new Blob([gzBuffer]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Response(stream).arrayBuffer();
  }

  var buildUrl = "Build";
  var loaderUrl = buildUrl + "/Granny.loader.js";
  var dataParts = [
    buildUrl + "/Granny_data_part1.bin",
    buildUrl + "/Granny_data_part2.bin",
    buildUrl + "/Granny_data_part3.bin"
  ];
  var wasmParts = [buildUrl + "/Granny_wasm.bin"];
  var TOTAL_EXPECTED_GZ = 38983449;
  var dataLoadedBytes = 0;
  var wasmLoadedBytes = 0;

  function updateDownloadProgress() {
    var total = dataLoadedBytes + wasmLoadedBytes;
    var pct = Math.min(68, (total / TOTAL_EXPECTED_GZ) * 68);
    setProgress(pct, "Loading Granny... " + Math.round(pct) + "%");
  }

  function loadLoaderScript() {
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = loaderUrl;
      s.onload = resolve;
      s.onerror = function () { reject(new Error("Failed to load Granny.loader.js")); };
      document.body.appendChild(s);
    });
  }

  function fetchAndDecompressAssets() {
    return Promise.all([
      mergeParts(dataParts, function (rec) { dataLoadedBytes = rec; updateDownloadProgress(); }),
      mergeParts(wasmParts, function (rec) { wasmLoadedBytes = rec; updateDownloadProgress(); })
    ]).then(function (gzResults) {
      setProgress(69, "Preparing game files...");
      return Promise.all([
        gunzipBuffer(gzResults[0]),
        gunzipBuffer(gzResults[1])
      ]);
    }).then(function (rawResults) {
      writeCachedAssets(rawResults[0], rawResults[1]);
      return { data: rawResults[0], wasm: rawResults[1] };
    });
  }

  function getAssets() {
    return readCachedAssets().then(function (cached) {
      if (cached) {
        setProgress(69, "Loading cached Granny...");
        return cached;
      }
      return fetchAndDecompressAssets();
    });
  }

  Promise.all([getAssets(), loadLoaderScript()]).then(function (results) {
    var assets = results[0];
    var dataBlobUrl = URL.createObjectURL(new Blob([assets.data], { type: "application/octet-stream" }));
    var wasmBlobUrl = URL.createObjectURL(new Blob([assets.wasm], { type: "application/wasm" }));
    assets.data = null;
    assets.wasm = null;

    var config = {
      dataUrl: dataBlobUrl,
      frameworkUrl: buildUrl + "/Granny.framework.js",
      codeUrl: wasmBlobUrl,
      streamingAssetsUrl: "StreamingAssets",
      companyName: "Default Company",
      productName: "Granny",
      productVersion: "1.0",
      showBanner: unityShowBanner,
      cacheControl: function () { return "no-store"; }
    };

    createUnityInstance(canvas, config, function (progress) {
      var pct = 70 + progress * 30;
      setProgress(pct, "Starting Granny... " + Math.round(pct) + "%");
    }).then(function (unityInstance) {
      window.myGameInstance = unityInstance;
      loadingBar.style.display = "none";
      URL.revokeObjectURL(dataBlobUrl);
      URL.revokeObjectURL(wasmBlobUrl);
      if (canvas) {
        try { canvas.focus({ preventScroll: true }); } catch (e) {}
      }
    }).catch(function (message) {
      URL.revokeObjectURL(dataBlobUrl);
      URL.revokeObjectURL(wasmBlobUrl);
      if (String(message).indexOf("caches") === -1) {
        unityShowBanner(String(message), "error");
        if (loadingStatus) {
          loadingStatus.textContent = "Failed to start Granny.";
        }
      }
    });
  }).catch(function (err) {
    unityShowBanner(err.message || String(err), "error");
    if (loadingStatus) {
      loadingStatus.textContent = "Failed to load game files.";
    }
  });
})();
