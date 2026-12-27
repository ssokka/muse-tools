const SHARED_FOLDER_CHECK = "muse-tools-shared-folder-version-check";
const WAKE_CHECK = "muse-tools-wake-check";
const AUTO_UPDATE_CHECK = "muse-tools-auto-update-check";
const AUTO_UPDATE_PERIOD_MINUTES = 15; // 확인 주기 기본값 15분, 설정에서 바꾼다
const AUTO_UPDATE_RELEASE_API = "https://api.github.com/repos/ssokka/muse/releases/latest";

async function ensureWakeCheck() {
  const alarm = await chrome.alarms.get(WAKE_CHECK);
  if (!alarm) await chrome.alarms.create(WAKE_CHECK, { periodInMinutes: 1 });
}

async function signalWakeCheck() {
  try {
    const tabs = await chrome.tabs.query({ url: "https://muse.ai/*" });
    for (const tab of tabs) chrome.tabs.sendMessage(tab.id, { type: "muse-tools-wake-check" }).catch(() => {});
  } catch {}
}

async function ensureSharedFolderCheck() {
  const alarm = await chrome.alarms.get(SHARED_FOLDER_CHECK);
  if (!alarm) await chrome.alarms.create(SHARED_FOLDER_CHECK, { periodInMinutes: 1 });
}

async function checkSharedFolderVersion() {
  try {
    const url = `${chrome.runtime.getURL("manifest.json")}?check=${Date.now()}`;
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return;
    const diskManifest = await response.json();
    const loadedVersion = chrome.runtime.getManifest().version;
    if (diskManifest.version && diskManifest.version !== loadedVersion) {
      // 새 뒷단이 버전 변경을 알아채 뮤즈 페이지를 새로고침할 수 있게 옛 버전을 남긴다.
      try { await chrome.storage.local.set({ museToolsLoadedVersion: loadedVersion }); } catch {}
      chrome.runtime.reload();
    }
  } catch {
    // A temporary read failure should not interrupt the extension.
  }
}

// 확장 버전이 바뀌면 열려 있는 뮤즈 페이지를 자동으로 새로고침한다.
// 옛 내용 스크립트는 확장 교체 뒤 끊기므로 뒷단이 탭을 직접 새로고침한다.
let versionRefreshRunning = false;
async function refreshMusePagesOnVersionChange(details) {
  if (versionRefreshRunning) return;
  versionRefreshRunning = true;
  try {
    const currentVersion = chrome.runtime.getManifest().version;
    const stored = await chrome.storage.local.get({ museToolsLoadedVersion: "", museToolsVersionRefreshFor: "" });
    // 이 기록이 없던 옛 버전에서 올라온 경우 설치 알림의 이전 버전을 쓴다.
    const previousVersion = details?.previousVersion || stored.museToolsLoadedVersion || "";
    if (previousVersion === currentVersion) {
      await chrome.storage.local.set({ museToolsLoadedVersion: currentVersion });
      return;
    }
    // 이전 버전 기록이 없어도(기록 기능이 없던 옛 버전에서 교체 등) 새로고침한다.
    // 같은 버전으로 다시 깨어나도 refreshKey 기록으로 중복 새로고침하지 않는다.
    const refreshKey = `${previousVersion || "none"}->${currentVersion}`;
    if (stored.museToolsVersionRefreshFor === refreshKey) {
      await chrome.storage.local.set({ museToolsLoadedVersion: currentVersion });
      return;
    }
    // 먼저 기록해 뒷단이 다시 깨어나도 같은 버전으로 또 새로고침하지 않는다.
    await chrome.storage.local.set({ museToolsLoadedVersion: currentVersion, museToolsVersionRefreshFor: refreshKey });
    const tabs = await chrome.tabs.query({ url: "https://muse.ai/*" });
    for (const tab of tabs) {
      if (tab?.id) { try { await chrome.tabs.reload(tab.id); } catch {} }
    }
  } catch {
    // 새로고침 실패가 확장 동작을 막지 않는다.
  } finally {
    versionRefreshRunning = false;
  }
}


// 비활성 창에서도 검토 버튼이 나타나게, 페이지 쪽에서 활성 상태로 보이게 한다.
// document.hidden·visibilityState·hasFocus를 활성 값으로 고정하고
// 창 blur가 페이지에 닿지 않게 막은 뒤 focus·visibilitychange를 알린다.
function keepPageActiveInMainWorld() {
  try {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.hasFocus = () => true;
    if (!window.__museToolsKeepActive) {
      window.__museToolsKeepActive = true;
      window.addEventListener("blur", (event) => {
        if (event.target === window) event.stopImmediatePropagation();
      }, true);
    }
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  } catch {}
}
async function keepMuseTabActive(tabId) {
  if (!tabId) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: keepPageActiveInMainWorld
    });
  } catch {}
}
async function keepMuseTabsActive() {
  try {
    const tabs = await chrome.tabs.query({ url: "https://muse.ai/*" });
    for (const tab of tabs) await keepMuseTabActive(tab.id);
  } catch {}
}
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "muse-tools-keep-page-active") keepMuseTabActive(sender?.tab?.id);
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && /^https:\/\/muse\.ai\//.test(tab?.url || "")) keepMuseTabActive(tabId);
});


// 자동 업데이트: 기본 켜짐. 토글이 켜진 경우에만 확인 주기(기본 15분)마다 GitHub 릴리스를 확인하고,
// 지금 버전보다 새 muse-tools zip이 있으면 같은 버전은 한 번만 내려받는다.
async function ensureAutoUpdateCheck() {
  try {
    const cfg = await chrome.storage.local.get({ museToolsAutoUpdateCheckMinutes: AUTO_UPDATE_PERIOD_MINUTES });
    const period = Math.min(1440, Math.max(1, Number(cfg.museToolsAutoUpdateCheckMinutes) || AUTO_UPDATE_PERIOD_MINUTES));
    const alarm = await chrome.alarms.get(AUTO_UPDATE_CHECK);
    if (!alarm || alarm.periodInMinutes !== period) {
      await chrome.alarms.create(AUTO_UPDATE_CHECK, { periodInMinutes: period });
    }
  } catch {}
}
function compareVersions(a, b) {
  const pa = String(a || "").split(".").map((n) => Number(n) || 0);
  const pb = String(b || "").split(".").map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}
async function recordAutoUpdate(text) {
  try {
    const cfg = await chrome.storage.local.get({ museToolsApprovalHistory: [] });
    await chrome.storage.local.set({ museToolsApprovalHistory: [...(cfg.museToolsApprovalHistory || []), { at: Date.now(), text }].slice(-50) });
  } catch {}
}
let autoUpdateRunning = false;
async function checkAutoUpdate() {
  if (autoUpdateRunning) return;
  autoUpdateRunning = true;
  try {
    const cfg = await chrome.storage.local.get({ museToolsAutoUpdateEnabled: true, museToolsAutoUpdateDownloadedVersion: "" });
    if (!cfg.museToolsAutoUpdateEnabled) return;
    try { await chrome.storage.local.set({ museToolsAutoUpdateLastCheckAt: Date.now() }); } catch {}
    const res = await fetch(AUTO_UPDATE_RELEASE_API, { cache: "no-store", headers: { Accept: "application/vnd.github+json" } });
    if (!res.ok) return;
    const release = await res.json();
    const assets = Array.isArray(release?.assets) ? release.assets : [];
    const asset = assets.find((a) => /^muse-tools-\d+\.\d+\.\d+\.zip$/i.test(a?.name || ""))
      || assets.find((a) => /\.zip$/i.test(a?.name || ""));
    if (!asset?.browser_download_url) return;
    const version = (String(asset.name).match(/(\d+\.\d+\.\d+)/) || String(release?.tag_name || "").match(/(\d+\.\d+\.\d+)/) || [])[1];
    if (!version) return;
    if (compareVersions(version, chrome.runtime.getManifest().version) <= 0) return;
    if (cfg.museToolsAutoUpdateDownloadedVersion === version) return;
    // 먼저 기록해 15분 확인이 겹쳐도 같은 버전을 두 번 받지 않는다.
    await chrome.storage.local.set({ museToolsAutoUpdateDownloadedVersion: version });
    try {
      await chrome.downloads.download({ url: asset.browser_download_url, filename: asset.name, saveAs: false, conflictAction: "uniquify" });
      await recordAutoUpdate(`자동 업데이트 다운로드: ${asset.name}`);
    } catch (e) {
      await chrome.storage.local.set({ museToolsAutoUpdateDownloadedVersion: "" });
      await recordAutoUpdate(`자동 업데이트 다운로드 실패: ${asset.name} (${e?.message || e})`);
    }
  } catch {
    // 릴리스 확인 실패가 확장 동작을 막지 않는다. 다음 15분 확인에서 다시 본다.
  } finally {
    autoUpdateRunning = false;
  }
}
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "muse-tools-auto-update-check") { ensureAutoUpdateCheck(); checkAutoUpdate(); }
  if (message?.type === "muse-tools-auto-update-reschedule") { ensureAutoUpdateCheck(); }
});

chrome.runtime.onInstalled.addListener((details) => {
  keepMuseTabsActive();
  ensureSharedFolderCheck();
  ensureWakeCheck();
  ensureAutoUpdateCheck();
  checkAutoUpdate();
  refreshMusePagesOnVersionChange(details);
  checkSharedFolderVersion();
});

chrome.runtime.onStartup.addListener(() => { keepMuseTabsActive(); ensureSharedFolderCheck(); ensureWakeCheck(); ensureAutoUpdateCheck(); checkAutoUpdate(); refreshMusePagesOnVersionChange(); });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SHARED_FOLDER_CHECK) checkSharedFolderVersion();
  if (alarm.name === WAKE_CHECK) { signalWakeCheck(); retryAutoOffUsage().catch(() => {}); }
  if (alarm.name === AUTO_UPDATE_CHECK) checkAutoUpdate();
});
keepMuseTabsActive();
ensureSharedFolderCheck();
ensureWakeCheck();
ensureAutoUpdateCheck();
refreshMusePagesOnVersionChange();

const DEFAULT_USAGE_SERVER = "http://100.90.0.1:18090";
// 예전에 저장된 center 주소는 기본 IP 주소로 바꿔 표·전송에 쓴다.
const normalizeUsageServer = (v) => { const s = String(v || "").trim().replace(/\/$/, ""); return s === "http://center:18090" ? DEFAULT_USAGE_SERVER : s; };
async function attemptUsagePost(base, item) {
  try {
    const res = await fetch(base + "/usage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item.roomId || "", value: item.usage, at: item.readAt, resetsAt: item.resetsAt || null }) });
    return res.ok;
  } catch { return false; }
}
async function sendUsageReport(report) {
  const cfg = await chrome.storage.local.get({ museToolsUsageSendEnabled: true, museToolsUsageServer: "", museToolsUsagePending: [], museToolsUsageFailLimit: 3, museToolsUsageRetryMinutes: 30, museToolsUsageFailCount: 0, museToolsUsageAutoOff: false, museToolsUsageAutoOffAt: 0, museToolsUsageLastRetryAt: 0 });
  const base = normalizeUsageServer(cfg.museToolsUsageServer) || DEFAULT_USAGE_SERVER;
  const failLimit = Math.max(1, Number(cfg.museToolsUsageFailLimit) || 3);
  const retryMs = Math.max(1, Number(cfg.museToolsUsageRetryMinutes) || 30) * 60000;
  let queue = [...(cfg.museToolsUsagePending || []), ...(report ? [report] : [])];
  let failCount = Number(cfg.museToolsUsageFailCount) || 0;
  if (!cfg.museToolsUsageSendEnabled) {
    if (!cfg.museToolsUsageAutoOff) return;
    const last = Math.max(Number(cfg.museToolsUsageAutoOffAt) || 0, Number(cfg.museToolsUsageLastRetryAt) || 0);
    if (Date.now() - last < retryMs) {
      await chrome.storage.local.set({ museToolsUsagePending: queue.slice(-20) });
      return;
    }
    if (!queue.length) return;
    const ok = await attemptUsagePost(base, queue[0]);
    if (!ok) {
      await chrome.storage.local.set({ museToolsUsagePending: queue.slice(-20), museToolsUsageLastRetryAt: Date.now(), museToolsUsageSendEnabled: false, museToolsUsageAutoOff: true });
      return;
    }
    queue = queue.slice(1);
    failCount = 0;
    await chrome.storage.local.set({ museToolsUsageSendEnabled: true, museToolsUsageAutoOff: false, museToolsUsageFailCount: 0 });
  }
  const remaining = [];
  let autoOff = false;
  for (let i = 0; i < queue.length; i += 1) {
    const ok = await attemptUsagePost(base, queue[i]);
    if (ok) { failCount = 0; continue; }
    failCount += 1;
    remaining.push(queue[i]);
    if (failCount >= failLimit) {
      remaining.push(...queue.slice(i + 1));
      autoOff = true;
      break;
    }
  }
  await chrome.storage.local.set({
    museToolsUsagePending: remaining.slice(-20),
    museToolsUsageFailCount: failCount,
    ...(autoOff ? { museToolsUsageSendEnabled: false, museToolsUsageAutoOff: true, museToolsUsageAutoOffAt: Date.now() } : {})
  });
}
async function retryAutoOffUsage() {
  const cfg = await chrome.storage.local.get({ museToolsUsageSendEnabled: true, museToolsUsageServer: "", museToolsUsagePending: [], museToolsUsageRetryMinutes: 30, museToolsUsageAutoOff: false, museToolsUsageAutoOffAt: 0, museToolsUsageLastRetryAt: 0 });
  if (cfg.museToolsUsageSendEnabled || !cfg.museToolsUsageAutoOff) return;
  const retryMs = Math.max(1, Number(cfg.museToolsUsageRetryMinutes) || 30) * 60000;
  const last = Math.max(Number(cfg.museToolsUsageAutoOffAt) || 0, Number(cfg.museToolsUsageLastRetryAt) || 0);
  if (Date.now() - last < retryMs) return;
  if ((cfg.museToolsUsagePending || []).length) { await sendUsageReport(null); return; }
  const base = normalizeUsageServer(cfg.museToolsUsageServer) || DEFAULT_USAGE_SERVER;
  let ok = false;
  try { const r = await fetch(base + "/usage", { method: "GET" }); ok = r.ok; } catch {}
  if (ok) await chrome.storage.local.set({ museToolsUsageSendEnabled: true, museToolsUsageAutoOff: false, museToolsUsageFailCount: 0 });
  else await chrome.storage.local.set({ museToolsUsageLastRetryAt: Date.now() });
}
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "muse-tools-usage-report") sendUsageReport({ usage: message.usage, readAt: message.readAt, roomId: message.roomId, resetsAt: message.resetsAt });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "muse-tools-usage-server-check") return false;
  (async () => {
    const cfg = await chrome.storage.local.get({ museToolsUsageSendEnabled: true, museToolsUsageServer: "" });
    if (!cfg.museToolsUsageSendEnabled) { sendResponse({ ok: false }); return; }
    const base = normalizeUsageServer(cfg.museToolsUsageServer) || DEFAULT_USAGE_SERVER;
    try { const r = await fetch(base + "/usage", { method: "GET" }); sendResponse({ ok: r.ok }); } catch { sendResponse({ ok: false }); }
  })();
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!["muse-tools-usage-names-get", "muse-tools-usage-names-post", "muse-tools-usage-delete-post"].includes(message?.type)) return false;
  (async () => {
    const bases = (Array.isArray(message.bases) && message.bases.length ? message.bases : [DEFAULT_USAGE_SERVER])
      .map((b) => normalizeUsageServer(b));
    let failReason = "connection";
    let failDetail = "";
    for (const base of bases) {
      try {
        // 허락이 없으면 연결 실패와 구분해 이유를 남긴다.
        let permitted = true;
        try { permitted = await chrome.permissions.contains({ origins: [new URL(base).origin + "/*"] }); } catch (e) { permitted = false; failDetail = e?.message || String(e); }
        if (!permitted) { failReason = "permission"; failDetail = failDetail || new URL(base).origin + " 허락 없음"; continue; }
        // 뒷단(service worker)에서 불러온다. https 페이지에서 http 주소를 직접 부르면 막힐 수 있다.
        // 주소가 안 닿아 오래 걸리면 시간 제한으로 끊고 다음 주소로 넘어간다.
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        let res;
        try {
          res = message.type.endsWith("-get")
            ? await fetch(base + "/usage", { method: "GET", cache: "no-store", signal: controller.signal })
            : message.type === "muse-tools-usage-delete-post"
              ? await fetch(base + "/usage/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: message.id || "" }), signal: controller.signal })
              : await fetch(base + "/names", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(message.names || {}), signal: controller.signal });
        } finally { clearTimeout(timer); }
        if (!res.ok) { failReason = "http"; failDetail = `HTTP ${res.status} ${res.statusText || ""}`.trim(); continue; }
        let data = null;
        if (message.type.endsWith("-get")) {
          const text = await res.text();
          try { data = text ? JSON.parse(text) : null; }
          catch (e) { failReason = "parse"; failDetail = `${e?.message || e} / 응답 앞부분: ${text.slice(0, 80)}`; continue; }
          const rows = data?.usage ?? data?.names ?? data?.items ?? data?.rows ?? data?.data ?? data;
          const count = Array.isArray(rows) ? rows.length : (rows && typeof rows === "object" ? Object.keys(rows).length : 0);
          if (!count) {
            failReason = "empty";
            failDetail = `서버 응답은 왔으나 행 0개, 최상위 항목: ${data && typeof data === "object" ? Object.keys(data).join(",") || "없음" : typeof data}`;
            continue;
          }
          sendResponse({ ok: true, base, data, count });
          return;
        }
        sendResponse({ ok: true, base, data });
        return;
      } catch (e) {
        if (e?.name === "AbortError") { failReason = "timeout"; failDetail = "5초 안에 응답 없음"; }
        else { failReason = "connection"; failDetail = `${e?.name || "Error"}: ${e?.message || e}`; }
      }
    }
    sendResponse({ ok: false, reason: failReason, detail: failDetail });
  })();
  return true;
});

chrome.action.onClicked.addListener((tab) => {
  if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: "muse-tools-toggle-settings" }).catch(() => {});
});
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "muse-tools-request-origin") return false;
  chrome.permissions.request({ origins: [message.origin] })
    .then((ok) => sendResponse({ ok }))
    .catch(() => sendResponse({ ok: false }));
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "muse-tools-contains-origin") return false;
  chrome.permissions.contains({ origins: [message.origin] })
    .then((ok) => sendResponse({ ok }))
    .catch(() => sendResponse({ ok: false }));
  return true;
});
