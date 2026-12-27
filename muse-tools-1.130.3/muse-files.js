(() => {
  // 파일 다운로드 토글은 창마다 따로 켠다. 토글이 켜진 창에서만
  // muse-tools-버전.zip 첨부를 크롬 기본 다운로드 폴더에 받고,
  // 같은 버전은 한 번만 받는다(받은 버전은 저장소에 기록).
  if (window.__museToolsFileDownload) return;
  window.__museToolsFileDownload = true;
  const safeStorageGet = (...args) => { const cb = typeof args.at(-1) === "function"; try { const r = chrome.storage.local.get(...args); if (r && typeof r.catch === "function") return cb ? r.catch(() => undefined) : r; return r; } catch (e) { return cb ? undefined : Promise.reject(e); } };
  const safeStorageSet = (...args) => { try { const r = chrome.storage.local.set(...args); if (r && typeof r.catch === "function") return r.catch(() => undefined); return r; } catch { return Promise.resolve(); } };
  const FILE_RE = /muse-tools-(\d+\.\d+\.\d+)\.zip/;
  const claimed = new Set();
  const enabledInThisWindow = () => {
    if (typeof window.__museToolsFileDownloadEnabled === "boolean") return window.__museToolsFileDownloadEnabled;
    try { return sessionStorage.getItem("museToolsFileDownloadEnabled") === "1"; } catch { return false; }
  };
  const clean = (v) => (v || "").replace(/\s+/g, " ").trim();
  function candidateVersion(el) {
    const text = clean([el.innerText || el.textContent, el.getAttribute?.("aria-label"), el.title,
      el.getAttribute?.("download"), el.href || el.getAttribute?.("href")].filter(Boolean).join(" "));
    const m = text.match(FILE_RE);
    return m ? m[1] : "";
  }
  function record(text) {
    safeStorageGet({ museToolsFileHistory: [] }, (stored) => {
      const history = Array.isArray(stored?.museToolsFileHistory) ? stored.museToolsFileHistory : [];
      safeStorageSet({ museToolsFileHistory: [...history, { at: Date.now(), text }].slice(-30) });
    });
  }
  function download(el, version) {
    const filename = `muse-tools-${version}.zip`;
    const href = el.href || el.getAttribute?.("href") || "";
    if (href && !/^javascript:/i.test(href)) {
      // 기본 다운로드 폴더에 같은 이름으로 받는다.
      const a = document.createElement("a");
      a.href = href;
      a.download = filename;
      a.style.display = "none";
      (document.body || document.documentElement).appendChild(a);
      a.click();
      a.remove();
    } else {
      el.click();
    }
    record(`파일 다운로드: ${filename}`);
  }
  function scan() {
    if (!enabledInThisWindow()) return;
    const candidates = [...document.querySelectorAll("a[href],button,[role='button']")]
      .filter((el) => !el.closest("#muse-tools-settings-panel,#muse-tools-settings-button,#muse-tools-usage-circle,#mainmuse-nudge-panel"));
    for (const el of candidates) {
      const version = candidateVersion(el);
      if (!version || claimed.has(version)) continue;
      // 같은 버전을 두 번 받지 않게 누르기 전에 먼저 표시한다.
      claimed.add(version);
      safeStorageGet({ museToolsDownloadedVersions: [] }, (stored) => {
        const done = Array.isArray(stored?.museToolsDownloadedVersions) ? stored.museToolsDownloadedVersions : [];
        if (done.includes(version)) return;
        safeStorageSet({ museToolsDownloadedVersions: [...done, version].slice(-50) });
        if (enabledInThisWindow()) download(el, version);
      });
    }
  }
  window.addEventListener("muse-tools-file-download-toggle", scan);
  if (document.body) {
    new MutationObserver(scan).observe(document.body, { childList: true, subtree: true, attributes: true });
  } else {
    document.addEventListener("DOMContentLoaded", () => {
      new MutationObserver(scan).observe(document.body, { childList: true, subtree: true, attributes: true });
      scan();
    });
  }
  scan();
})();
