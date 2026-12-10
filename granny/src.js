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

  function fetchWithRetry(url, onProgress, retries) {
    retries = typeof retries === "number" ? retries : 3;
    return fetch(url).then(function (resp) {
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
      }
      return combined.buffer;
    });
  }

  var buildUrl = "Build";
  var loaderUrl = buildUrl + "/Granny.loader.js";
  var dataParts = [buildUrl + "/Granny_part1.data", buildUrl + "/Granny_part2.data"];
  var wasmParts = [buildUrl + "/Granny_part1.wasm", buildUrl + "/Granny_part2.wasm"];
  var TOTAL_EXPECTED = 71753666;
  var dataLoadedBytes = 0;
  var wasmLoadedBytes = 0;

  function updateDownloadProgress() {
    var total = dataLoadedBytes + wasmLoadedBytes;
    var pct = Math.min(70, (total / TOTAL_EXPECTED) * 70);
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

  Promise.all([
    mergeParts(dataParts, function (rec) { dataLoadedBytes = rec; updateDownloadProgress(); }),
    mergeParts(wasmParts, function (rec) { wasmLoadedBytes = rec; updateDownloadProgress(); }),
    loadLoaderScript()
  ]).then(function (results) {
    var dataBlobUrl = URL.createObjectURL(new Blob([results[0]], { type: "application/octet-stream" }));
    var wasmBlobUrl = URL.createObjectURL(new Blob([results[1]], { type: "application/wasm" }));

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
    }).catch(function (message) {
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
