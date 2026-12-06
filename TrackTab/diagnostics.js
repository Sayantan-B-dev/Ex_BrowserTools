(function () {
  const AI_TAGS = {
    available: { state: "available", label: "On-device, ready" },
    readily: { state: "available", label: "On-device, ready" },
    downloadable: { state: "downloadable", label: "Not downloaded" },
    "after-download": { state: "downloadable", label: "Not downloaded" },
    downloading: { state: "downloading", label: "Downloading" },
    unavailable: { state: "unavailable", label: "Unavailable" },
    no: { state: "unavailable", label: "Unavailable" }
  };

  const PERMISSIONS = [
    "geolocation",
    "notifications",
    "camera",
    "microphone",
    "clipboard-read",
    "clipboard-write",
    "midi",
    "background-sync",
    "persistent-storage",
    "push",
    "screen-wake-lock",
    "storage-access",
    "window-management"
  ];

  function withTimeout(promise, ms, fallback) {
    return Promise.race([
      Promise.resolve(promise).catch(() => fallback),
      new Promise((resolve) => setTimeout(() => resolve(fallback), ms))
    ]);
  }

  function finite(value) {
    return Number.isFinite(value) ? value : null;
  }

  function normalizeAi(raw) {
    const value = String(raw == null ? "" : raw).toLowerCase();
    return AI_TAGS[value] || { state: value ? "unknown" : "unknown", label: raw || "Unknown" };
  }

  async function readAi(api, options) {
    if (!api) return null;
    const method =
      typeof api.availability === "function"
        ? api.availability.bind(api)
        : typeof api.capabilities === "function"
          ? api.capabilities.bind(api)
          : null;
    if (!method) return null;
    try {
      const raw = await withTimeout(method(options), 4000, null);
      if (raw == null) return { state: "timeout", label: "Timed out", raw: null };
      const value = typeof raw === "object" ? raw.available || raw.state || raw : raw;
      const normalized = normalizeAi(value);
      return { ...normalized, raw: value };
    } catch (error) {
      return { state: "error", label: "Probe failed", raw: String((error && error.message) || error) };
    }
  }

  function aiTargets() {
    const targets = [];
    const add = (name, api, options) => {
      if (api) targets.push({ name, api, options });
    };
    add("LanguageModel", self.LanguageModel);
    add("Translator", self.Translator, { sourceLanguage: "en", targetLanguage: "es" });
    add("LanguageDetector", self.LanguageDetector);
    add("Summarizer", self.Summarizer);
    add("Writer", self.Writer);
    add("Rewriter", self.Rewriter);
    add("Proofreader", self.Proofreader);

    const legacy = self.ai;
    if (legacy && typeof legacy === "object") {
      add("LanguageModel (legacy)", legacy.languageModel);
      add("Translator (legacy)", legacy.translator, {
        sourceLanguage: "en",
        targetLanguage: "es"
      });
      add("LanguageDetector (legacy)", legacy.languageDetector);
      add("Summarizer (legacy)", legacy.summarizer);
      add("Writer (legacy)", legacy.writer);
      add("Rewriter (legacy)", legacy.rewriter);
    }
    return targets;
  }

  async function collectAi() {
    const results = await Promise.all(
      aiTargets().map(async (target) => {
        const result = await readAi(target.api, target.options);
        return result ? { name: target.name, ...result } : null;
      })
    );
    const models = results.filter(Boolean);
    return {
      supported: models.length > 0,
      ready: models.filter((model) => model.state === "available").length,
      models
    };
  }

  async function collectGpu() {
    if (!navigator.gpu) {
      return { supported: false, reason: "WebGPU is not exposed", adapter: null, features: [] };
    }
    try {
      const adapter = await withTimeout(
        navigator.gpu.requestAdapter({ powerPreference: "high-performance" }),
        2500,
        null
      );
      if (!adapter) {
        return { supported: true, reason: "No GPU adapter available", adapter: null, features: [] };
      }
      let info = adapter.info || null;
      if (!info && typeof adapter.requestAdapterInfo === "function") {
        info = await withTimeout(adapter.requestAdapterInfo(), 1200, null);
      }
      const adapterInfo = info
        ? {
            vendor: info.vendor || "",
            architecture: info.architecture || "",
            device: info.device || "",
            description: info.description || ""
          }
        : null;
      return {
        supported: true,
        adapter: adapterInfo,
        features: adapter.features ? Array.from(adapter.features) : [],
        limits: {
          maxBufferSize: adapter.limits ? adapter.limits.maxBufferSize : null,
          maxTextureDimension2D: adapter.limits ? adapter.limits.maxTextureDimension2D : null
        }
      };
    } catch (error) {
      return {
        supported: true,
        reason: String((error && error.message) || error),
        adapter: null,
        features: []
      };
    }
  }

  async function collectBattery() {
    if (typeof navigator.getBattery !== "function") {
      return { supported: false };
    }
    try {
      const battery = await withTimeout(navigator.getBattery(), 1500, null);
      if (!battery) return { supported: true, reason: "Battery probe timed out" };
      return {
        supported: true,
        level: finite(battery.level),
        charging: Boolean(battery.charging),
        chargingTime: finite(battery.chargingTime),
        dischargingTime: finite(battery.dischargingTime)
      };
    } catch (error) {
      return { supported: false, reason: String((error && error.message) || error) };
    }
  }

  async function collectMedia() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== "function") {
      return { supported: false, audioInput: 0, audioOutput: 0, videoInput: 0, total: 0 };
    }
    try {
      const devices = await withTimeout(navigator.mediaDevices.enumerateDevices(), 1800, []);
      const counts = { audioinput: 0, audiooutput: 0, videoinput: 0 };
      for (const device of devices) {
        if (counts[device.kind] != null) counts[device.kind] += 1;
      }
      return {
        supported: true,
        audioInput: counts.audioinput,
        audioOutput: counts.audiooutput,
        videoInput: counts.videoinput,
        total: devices.length,
        labelsAvailable: devices.some((device) => Boolean(device.label))
      };
    } catch (error) {
      return {
        supported: false,
        reason: String((error && error.message) || error),
        audioInput: 0,
        audioOutput: 0,
        videoInput: 0,
        total: 0
      };
    }
  }

  async function collectPermissions() {
    if (!navigator.permissions || typeof navigator.permissions.query !== "function") {
      return [];
    }
    return Promise.all(
      PERMISSIONS.map(async (name) => {
        try {
          const status = await withTimeout(navigator.permissions.query({ name }), 900, null);
          return { name, state: status ? status.state : "timeout" };
        } catch {
          return { name, state: "unsupported" };
        }
      })
    );
  }

  async function collectStorage() {
    if (!navigator.storage) {
      return { supported: false, usage: null, quota: null, usageDetails: null, persisted: null };
    }
    const estimate = navigator.storage.estimate
      ? await withTimeout(navigator.storage.estimate(), 1800, null)
      : null;
    const persisted = navigator.storage.persisted
      ? await withTimeout(navigator.storage.persisted(), 1200, null)
      : null;
    return {
      supported: Boolean(estimate),
      usage: estimate ? estimate.usage || 0 : null,
      quota: estimate ? estimate.quota || 0 : null,
      usageDetails: estimate ? estimate.usageDetails || null : null,
      persisted: persisted === null ? null : Boolean(persisted)
    };
  }

  async function collectSystem() {
    const out = { cpu: null, memory: null, disks: null };
    if (!self.chrome || !chrome.system) return out;
    try {
      if (chrome.system.cpu) out.cpu = await chrome.system.cpu.getInfo();
    } catch {}
    try {
      if (chrome.system.memory) out.memory = await chrome.system.memory.getInfo();
    } catch {}
    try {
      if (chrome.system.storage) out.disks = await chrome.system.storage.getInfo();
    } catch {}
    return out;
  }

  async function collectBrowserIdentity() {
    const data = navigator.userAgentData || null;
    let highEntropy = null;
    if (data && typeof data.getHighEntropyValues === "function") {
      highEntropy = await withTimeout(
        data.getHighEntropyValues([
          "architecture",
          "bitness",
          "fullVersionList",
          "model",
          "platformVersion",
          "uaFullVersion",
          "wow64"
        ]),
        1600,
        null
      );
    }
    return {
      userAgent: navigator.userAgent || "",
      brands: data && data.brands ? data.brands.slice() : [],
      mobile: data ? Boolean(data.mobile) : null,
      platform: (data && data.platform) || navigator.platform || "",
      highEntropy
    };
  }

  function collectHardware() {
    return {
      cores: finite(navigator.hardwareConcurrency),
      deviceMemory: finite(navigator.deviceMemory),
      language: navigator.language || "",
      languages: Array.isArray(navigator.languages) ? navigator.languages.slice() : [],
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
      maxTouchPoints: finite(navigator.maxTouchPoints),
      pdfViewerEnabled: navigator.pdfViewerEnabled == null ? null : Boolean(navigator.pdfViewerEnabled),
      cookieEnabled: Boolean(navigator.cookieEnabled),
      crossOriginIsolated: Boolean(self.crossOriginIsolated),
      originAgentCluster: Boolean(self.originAgentCluster),
      screen: {
        width: screen.width,
        height: screen.height,
        availWidth: screen.availWidth,
        availHeight: screen.availHeight,
        colorDepth: screen.colorDepth,
        pixelDepth: screen.pixelDepth,
        devicePixelRatio: finite(self.devicePixelRatio)
      }
    };
  }

  function collectNetwork() {
    const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    return {
      online: Boolean(navigator.onLine),
      effectiveType: connection && connection.effectiveType ? connection.effectiveType : "",
      downlink: connection ? finite(connection.downlink) : null,
      rtt: connection ? finite(connection.rtt) : null,
      saveData: connection ? Boolean(connection.saveData) : null
    };
  }

  async function collectPlatform() {
    if (!self.chrome || !chrome.runtime) return null;
    try {
      return await chrome.runtime.getPlatformInfo();
    } catch {
      return null;
    }
  }

  function collectExtension() {
    if (!self.chrome || !chrome.runtime || !chrome.runtime.getManifest) return null;
    try {
      const manifest = chrome.runtime.getManifest();
      return { name: manifest.name, version: manifest.version };
    } catch {
      return null;
    }
  }

  async function collectIdle() {
    if (!self.chrome || !chrome.idle) return null;
    try {
      return await chrome.idle.queryState(60);
    } catch {
      return null;
    }
  }

  async function collect(options) {
    const quick = Boolean(options && options.quick);
    const [ai, gpu, battery, storage, system, browser, platform, idle] = await Promise.all([
      collectAi(),
      collectGpu(),
      collectBattery(),
      collectStorage(),
      collectSystem(),
      collectBrowserIdentity(),
      collectPlatform(),
      collectIdle()
    ]);

    const result = {
      collectedAt: Date.now(),
      ai,
      gpu,
      battery,
      storage,
      system,
      browser,
      hardware: collectHardware(),
      network: collectNetwork(),
      platform,
      extension: collectExtension(),
      idle
    };

    if (!quick) {
      const [media, permissions] = await Promise.all([collectMedia(), collectPermissions()]);
      result.media = media;
      result.permissions = permissions;
    }

    return result;
  }

  self.TrackTabDiagnostics = { collect };
})();
