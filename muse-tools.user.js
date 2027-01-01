// ==UserScript==
// @name         뮤즈 작업 도우미
// @namespace    muse-tools
// @version      1.130.132
// @description  팀장 깨우기·사원 깨우기와 Muse 승인 카드를 관리합니다. (muse-tools 1.130.132 확장 프로그램 Tampermonkey판)
// @match        https://muse.ai/*
// @match        https://center.tailf3bf7b.ts.net/*
// @match        http://100.90.0.1:18090/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_info
// @grant        GM_addElement
// @grant        unsafeWindow
// @connect      muse.ai
// @connect      100.90.0.1
// @connect      center
// @connect      center.tailf3bf7b.ts.net
// @updateURL    https://center.tailf3bf7b.ts.net/script/muse-tools.user.js
// @downloadURL  https://center.tailf3bf7b.ts.net/script/muse-tools.user.js
// ==/UserScript==

/*
 * muse-tools 1.130.132 Tampermonkey판
 *
 * 확장 프로그램 파일(background.js, muse-approvals.js,
 * muse-usage.js, muse-settings.js, content.js)을 순서대로 그대로 담고,
 * 그 아래 chrome.* 호출만 Tampermonkey 기능으로 바꿔 주는 호환 층을 둔다.
 * 기능·화면 코드는 확장본 원문 그대로이며, 확장 프로그램 자체는 건드리지 않는다.
 *
 * 대응표:
 * - chrome.storage.local        -> GM_getValue/GM_setValue (+ GM_addValueChangeListener로 다른 탭 변경 알림)
 * - chrome.runtime.sendMessage  -> 같은 페이지 안 뒷단 리스너로 직접 전달 (응답 콜백·Promise 모두 지원)
 * - chrome.alarms               -> setInterval (깨우기 1분, 자동 업데이트 확인 주기 등)
 * - chrome.tabs                 -> 지금 탭 하나 (조회·메시지, 새로고침은 하지 않음)
 * - chrome.scripting            -> 페이지에서 함수 직접 실행
 * - chrome.permissions          -> GM_xmlhttpRequest의 @connect 허락으로 대체 (항상 허용으로 응답)
 * - chrome.action 클릭          -> Tampermonkey 메뉴 "뮤즈 도구 설정" (톱니바퀴 버튼은 화면에 그대로 있음)
 * - 뒷단 fetch(사용량 서버·공지·자동 업데이트 확인 등 다른 주소)
 *                               -> GM_xmlhttpRequest (https 페이지에서 http 서버 호출 가능)
 * - 같은 주소(muse.ai) fetch  -> 브라우저 기본 fetch 그대로 (쿠키 포함 사용량 읽기 유지)
 * - 자동 업데이트               -> GitHub 원본 muse-tools.user.js를 받아 새 코드를
 *                                  GM_addElement로 실행해 새로고침 없이 교체한다.
 *                                  GM 기능은 일회용 부팅 다리로 클로저에만 건네고,
 *                                  옛 인스턴스를 정리해 새 인스턴스 하나만 남긴다.
 *                                  Tampermonkey @updateURL/@downloadURL도 그대로 둔다.
 */
(() => {
  "use strict";
  // 새로고침해도 마지막 방으로 고정: 방 주소를 기억하고 기본 방으로 가면 되돌린다.
  try {
    const roomKey = "museToolsLastRoomPath";
    if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(location.pathname)) {
      localStorage.setItem(roomKey, location.pathname + location.search);
    } else if (location.pathname === "/") {
      const last = localStorage.getItem(roomKey);
      if (last && last !== "/") { location.replace(last); return; }
    }
  } catch {}
  const compareScriptVersions = (a, b) => {
    const pa = String(a || "").split(".").map((n) => Number(n) || 0);
    const pb = String(b || "").split(".").map((n) => Number(n) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
      if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    }
    return 0;
  };
  // 샌드박스 window와 페이지 window가 갈리므로 인스턴스 등록부와 기능 표시는
  // 공유 창(unsafeWindow)에 둔다. 핫 적용된 새 코드는 페이지 맥락에서 돌고
  // unsafeWindow를 부팅 다리 인자로 받아 같은 등록부를 본다.
  const sharedWindow = (typeof unsafeWindow !== "undefined" && unsafeWindow) ? unsafeWindow : window;
  // 사원 현황 서버 페이지를 열면 창 토큰을 주소가 아닌 sessionStorage로 붙인다.
  // 토큰은 GM 저장소에서 읽고, 페이지 스크립트가 헤더로 보낸다(URL에 넣지 않음).
  if (location.hostname === "center.tailf3bf7b.ts.net" || location.hostname === "100.90.0.1") {
    try {
      const tok = (typeof GM_getValue === "function" ? GM_getValue("museToolsMsgWindowToken", "") : "") || "";
      if (tok && sessionStorage.getItem("museToolsWindowToken") !== tok) {
        sessionStorage.setItem("museToolsWindowToken", tok);
        location.reload();
      }
    } catch {}
    return;
  }
  // 설치 버전은 Tampermonkey GM_info.script.version이다. 핫 적용으로 실행 버전이
  // 앞서가도 설치 버전은 첫 로드 값을 공유 창에 남겨 구분해 보고한다.
  const installedVersion = sharedWindow.__museToolsInstalledVersion
    || (typeof GM_info !== "undefined" && GM_info?.script?.version) || "1.130.132";
  sharedWindow.__museToolsInstalledVersion = installedVersion;
  // 핫 적용 때 새 코드에 직접 건네는 버전 값. GM_info 버전은 설치된 옛 버전일
  // 수 있어 이 값을 먼저 쓴다(부팅 다리가 GM_info도 새 버전으로 맞춰 건넨다).
  const hotVersion = String((typeof __museToolsHotVersionValue !== "undefined"
    ? __museToolsHotVersionValue : sharedWindow.__museToolsHotVersion) || "");
  const SCRIPT_VERSION = compareScriptVersions(hotVersion, installedVersion) > 0 ? hotVersion : installedVersion;
  const previousInstance = sharedWindow.__museToolsTampermonkey;
  const previousVersion = previousInstance?.version || "";
  const hotAppliedFromPrevious = Boolean(previousInstance)
    && compareScriptVersions(SCRIPT_VERSION, previousVersion) > 0;
  if (previousInstance && !sharedWindow.__museToolsHotForce
      && compareScriptVersions(SCRIPT_VERSION, previousInstance.version || SCRIPT_VERSION) <= 0) return;
  sharedWindow.__museToolsHotForce = false;
  // 아이콘 소유권 토큰: 톱니·동그라미·구분선에 소유 인스턴스와 버전을 찍어
  // 옛·새 인스턴스가 서로 지우고 다시 넣는 싸움을 끝낸다. 새 버전이 이기고,
  // 같은 버전이면 토큰이 큰 쪽이 이기며, 진 쪽은 아이콘 배치를 중단한다.
  // 소유 표시가 없는 아이콘은 확장 프로그램본으로 보고 Tampermonkey 쪽이 양보한다.
  const instanceToken = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  let iconYielded = false;
  let iconStopped = false;
  const claimIcon = (el) => {
    if (el?.dataset) {
      el.dataset.museToolsOwner = instanceToken;
      el.dataset.museToolsOwnerVersion = SCRIPT_VERSION;
      el.dataset.museToolsOwnerAt = String(Date.now());
    }
    return el;
  };
  sharedWindow.__museToolsClaimIcon = claimIcon;
  // 새 인스턴스가 실행을 시작하면 옛 인스턴스를 먼저 정리한다. 중복 실행 방지:
  // 같은 버전·낮은 버전은 위에서 돌아간다.
  try { previousInstance?.teardown?.(); } catch {}

  const nativeFetch = window.fetch.bind(window);
  const ownSource = (typeof GM_info !== "undefined" && GM_info?.scriptSource) || "";

  // ---- 인스턴스 정리 등록부 ----
  // 이 인스턴스가 만든 타이머·관찰자·전역 리스너·메뉴·저장소 감시를 모아 두었다가
  // 새 버전 적용 때 한 번에 정리한다. 화면 요소는 muse-tools- 접두 id로 지운다.
  const cleanups = [];
  const trackedTimers = new Set();
  const trackedObservers = new Set();
  const nativeSetInterval = window.setInterval.bind(window);
  const nativeClearInterval = window.clearInterval.bind(window);
  const nativeSetTimeout = window.setTimeout.bind(window);
  const nativeClearTimeout = window.clearTimeout.bind(window);
  // 정리된 옛 인스턴스의 비동기 이어짐이 타이머·관찰자를 다시 만들지 못하게 막는다.
  // (tornDown 선언은 아래에 있지만 호출 시점에는 이미 초기화된 뒤다.)
  const setInterval = (fn, ms, ...args) => {
    if (tornDown) return 0;
    const id = nativeSetInterval(fn, ms, ...args);
    trackedTimers.add(id);
    return id;
  };
  const clearInterval = (id) => { trackedTimers.delete(id); nativeClearInterval(id); };
  const setTimeout = (fn, ms, ...args) => {
    if (tornDown) return 0;
    const id = nativeSetTimeout((...a) => { trackedTimers.delete(id); fn(...a); }, ms, ...args);
    trackedTimers.add(id);
    return id;
  };
  const clearTimeout = (id) => { trackedTimers.delete(id); nativeClearTimeout(id); };
  const MutationObserver = class extends window.MutationObserver {
    constructor(callback) { super(callback); trackedObservers.add(this); }
    observe(...args) { if (!tornDown) super.observe(...args); }
  };
  const ResizeObserver = typeof window.ResizeObserver === "function"
    ? class extends window.ResizeObserver {
        constructor(callback) { super(callback); trackedObservers.add(this); }
        observe(...args) { if (!tornDown) super.observe(...args); }
      }
    : undefined;
  sharedWindow.__museToolsRegisterCleanup = (fn) => { if (typeof fn === "function") cleanups.push(fn); };
  let tornDown = false;
  const teardownInstance = () => {
    if (tornDown) return;
    tornDown = true;
    for (const fn of cleanups.splice(0).reverse()) { try { fn(); } catch {} }
    for (const id of [...trackedTimers]) { nativeClearInterval(id); nativeClearTimeout(id); }
    trackedTimers.clear();
    for (const observer of [...trackedObservers]) { try { observer.disconnect(); } catch {} }
    trackedObservers.clear();
    // 알람 타이머는 위에서 이미 껐고, 남은 등록과 저장소 변경 리스너도 비워
    // 옛 인스턴스가 다시 깨어나지 않게 한다. (선언은 아래에 있지만 호출 시점에는 초기화 뒤다.)
    try { alarms.clear(); } catch {}
    try { changeListeners.clear(); } catch {}
    try { messageListeners.clear(); } catch {}
    try { alarmListeners.clear(); } catch {}
    try { actionListeners.clear(); } catch {}
    try { startupListeners.clear(); } catch {}
    try {
      // 내 소유 아이콘과 옛 화면 요소만 지운다. 소유 표시 없는 아이콘은
      // 확장 프로그램본 것으로 보고 남겨, 서로 지우는 싸움을 만들지 않는다.
      const iconIds = new Set(["muse-tools-settings-button", "muse-tools-usage-circle", "muse-tools-icon-divider"]);
      document.querySelectorAll('[id^="muse-tools-"], #mainmuse-nudge-panel').forEach((el) => {
        if (iconIds.has(el.id) && el.dataset?.museToolsOwner !== instanceToken) return;
        el.remove();
      });
    } catch {}
    // 각 기능 블록의 중복 실행 표시를 지워 새 코드가 다시 시작할 수 있게 한다.
    // blur 차단 리스너는 정리 등록부로 해제하고 표시도 지운다.
    delete sharedWindow.__museToolsAutoAccept;
    delete sharedWindow.__museToolsApprovalWatchdog;
    delete sharedWindow.__museToolsUsage;
    delete sharedWindow.__museToolsSettings;
    delete sharedWindow.__museToolsReconnect;
    delete sharedWindow.__museToolsSafeSection;
    delete sharedWindow.__museToolsPanelError;
    delete sharedWindow.__museToolsRefreshUsageTable;
    delete sharedWindow.__museToolsUsageReading;
    delete sharedWindow.__museToolsUsageError;
    delete sharedWindow.__museToolsPollBroadcast;
    delete sharedWindow.__museToolsPollDirect;
    delete sharedWindow.__museToolsPollMsg;
    delete sharedWindow.__museToolsMergeNamesUsageRows;
    delete sharedWindow.__museToolsStartOrderDelayMs;
    delete sharedWindow.__museToolsPriorityAt;
    delete sharedWindow.__museToolsConnFetchAt;
    delete sharedWindow.__museToolsConnTitles;
    delete sharedWindow.__museToolsSelfAutoFailed;
    delete sharedWindow.__museToolsMsgDiag;
    delete sharedWindow.__museScreenDump;
    if (sharedWindow.__museToolsHotApply?.version === SCRIPT_VERSION) delete sharedWindow.__museToolsHotApply;
    if (sharedWindow.__museToolsTampermonkey?.version === SCRIPT_VERSION) delete sharedWindow.__museToolsTampermonkey;
    if (sharedWindow.__museToolsRegisterCleanup) delete sharedWindow.__museToolsRegisterCleanup;
    if (sharedWindow.__museToolsClaimIcon === claimIcon) delete sharedWindow.__museToolsClaimIcon;
  };
  sharedWindow.__museToolsTampermonkey = { version: SCRIPT_VERSION, teardown: teardownInstance };

  // ---- 저장소 (chrome.storage.local) ----
  const changeListeners = new Set();
  const watchedKeys = new Set();
  const watchKey = (key) => {
    if (watchedKeys.has(key) || typeof GM_addValueChangeListener !== "function") return;
    watchedKeys.add(key);
    try {
      const listenerId = GM_addValueChangeListener(key, (name, oldValue, newValue, remote) => {
        if (!remote) return; // 같은 탭 변경은 set에서 직접 알린다
        const changes = { [name]: { oldValue, newValue } };
        for (const fn of [...changeListeners]) { try { fn(changes, "local"); } catch {} }
      });
      if (listenerId != null && typeof GM_removeValueChangeListener === "function") {
        cleanups.push(() => { try { GM_removeValueChangeListener(listenerId); } catch {} });
      }
    } catch {}
  };
  const readValue = (key, fallback) => {
    watchKey(key);
    try {
      const value = GM_getValue(key, undefined);
      return value === undefined ? fallback : value;
    } catch { return fallback; }
  };
  const storageGet = (keys, callback) => {
    let result = {};
    if (keys == null) {
      try { for (const key of GM_listValues()) result[key] = readValue(key, undefined); } catch {}
    } else if (typeof keys === "string") {
      result[keys] = readValue(keys, undefined);
    } else if (Array.isArray(keys)) {
      for (const key of keys) result[key] = readValue(key, undefined);
    } else {
      for (const [key, fallback] of Object.entries(keys)) result[key] = readValue(key, fallback);
    }
    if (typeof callback === "function") { queueMicrotask(() => callback(result)); return undefined; }
    return Promise.resolve(result);
  };
  const storageSet = (items, callback) => {
    const changes = {};
    for (const [key, newValue] of Object.entries(items || {})) {
      const oldValue = readValue(key, undefined);
      try { GM_setValue(key, newValue); } catch {}
      if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) changes[key] = { oldValue, newValue };
    }
    if (Object.keys(changes).length) {
      queueMicrotask(() => { for (const fn of [...changeListeners]) { try { fn(changes, "local"); } catch {} } });
    }
    if (typeof callback === "function") { queueMicrotask(() => callback()); return undefined; }
    return Promise.resolve();
  };
  const storageRemove = (keys, callback) => {
    const list = Array.isArray(keys) ? keys : [keys];
    const changes = {};
    for (const key of list) {
      const oldValue = readValue(key, undefined);
      try { GM_deleteValue(key); } catch {}
      if (oldValue !== undefined) changes[key] = { oldValue, newValue: undefined };
    }
    if (Object.keys(changes).length) {
      queueMicrotask(() => { for (const fn of [...changeListeners]) { try { fn(changes, "local"); } catch {} } });
    }
    if (typeof callback === "function") { queueMicrotask(() => callback()); return undefined; }
    return Promise.resolve();
  };

  // ---- 메시지 (chrome.runtime.sendMessage / chrome.tabs.sendMessage) ----
  const messageListeners = new Set();
  const dispatchMessage = (message, callback) => {
    let responded = false;
    let asyncExpected = false;
    let resolvePromise;
    const promise = new Promise((resolve) => { resolvePromise = resolve; });
    const sendResponse = (response) => {
      if (responded) return;
      responded = true;
      if (typeof callback === "function") callback(response);
      resolvePromise(response);
    };
    const sender = { tab: { id: 1, url: location.href }, url: location.href };
    for (const fn of [...messageListeners]) {
      try {
        if (fn(message, sender, sendResponse) === true) asyncExpected = true;
      } catch {}
      if (responded) break;
    }
    if (!responded && !asyncExpected) {
      queueMicrotask(() => {
        if (responded) return;
        responded = true;
        if (typeof callback === "function") {
          chrome.runtime.lastError = { message: "응답하는 리스너가 없습니다." };
          try { callback(undefined); } finally { chrome.runtime.lastError = undefined; }
        }
        resolvePromise(undefined);
      });
    }
    return typeof callback === "function" ? undefined : promise;
  };

  // ---- 알람 (chrome.alarms) ----
  const alarms = new Map();
  const alarmListeners = new Set();

  // ---- fetch: 서버 API·다른 주소는 GM 요청으로 (혼합 콘텐츠·CORS 회피) ----
  // 지시 #107: 실제 코드 확인 결과 @grant none은 없고 GM_xmlhttpRequest와
  // GM.xmlHttpRequest grant가 이미 있으며, 서버 API fetch 호출부는 이 최상위
  // 스코프의 fetch 그림자를 거쳐 gmFetch로 간다(페이지 주입 안이 아니다).
  // GM.xmlHttpRequest는 Promise를 돌려주고 콜백을 안 부를 수 있으며,
  // 옛 GM_xmlhttpRequest는 콜백 방식이다. 둘 다 견디게 한곳에서 감싼다.
  // GM 함수가 없으면 일반 fetch로 대체하지 않고 GM_UNAVAILABLE로 거절한다.
  const gmCandidates = [
    (typeof GM !== "undefined" && typeof GM?.xmlHttpRequest === "function")
      ? (details) => GM.xmlHttpRequest(details) : null,
    typeof GM_xmlhttpRequest === "function" ? GM_xmlhttpRequest : null
  ].filter(Boolean);
  const gmRequest = gmCandidates[0] || null;
  const gmKind = (status) => status === 0 ? "GM_STATUS_0"
    : status === 401 ? "GM_HTTP_401"
    : status === 409 ? "GM_HTTP_409"
    : status >= 500 ? "GM_HTTP_5XX" : "GM_HTTP_" + status;
  const gmErrorText = (kind, status, error, finalUrl) =>
    `${kind} status=${status} error=${error || ""} finalUrl=${finalUrl || ""}`;
  // 항목 3(검수 #112): 패널이 닫혀 있어도 오류가 보이게 항상 보이는 배너를
  // 화면에 띄우고, 패널 오류 칸도 함께 갱신한다. 저장된 마지막 오류는
  // 패널을 열 때 읽어 표시한다(openPanel).
  const recordServerError = (text) => {
    sharedWindow.__museToolsLastServerError = text;
    try {
      const el = document.getElementById("muse-tools-panel-error");
      if (el) el.textContent = "오류: " + text;
      let banner = document.getElementById("muse-tools-server-error");
      if (!banner) {
        banner = document.createElement("div");
        banner.id = "muse-tools-server-error";
        banner.style.cssText = "position:fixed;left:76px;bottom:76px;z-index:2147483647;max-width:min(700px,calc(100vw - 92px));padding:8px 12px;border:1px solid #a33;border-radius:8px;background:rgba(60,10,10,.95);color:#fdd;font:12px/1.5 system-ui,sans-serif;word-break:break-all";
        (document.body || document.documentElement).appendChild(banner);
      }
      banner.textContent = "오류: " + text;
      banner.style.display = "";
    } catch {}
    try { storageSet({ museToolsLastServerError: text }); } catch {}
  };
  const clearServerError = () => {
    sharedWindow.__museToolsLastServerError = "";
    try {
      const banner = document.getElementById("muse-tools-server-error");
      if (banner) banner.style.display = "none";
      const el = document.getElementById("muse-tools-panel-error");
      if (el) el.textContent = "";
    } catch {}
    try { storageSet({ museToolsLastServerError: "" }); } catch {}
  };
  // 항목 4(검수 #112): 응답 본문 JSON의 error를 꺼낸다. statusText만 쓰지 않는다.
  const bodyErrorOf = (res) => {
    try {
      const text = res?.responseText ?? res?.response ?? "";
      const data = typeof text === "string" && text ? JSON.parse(text) : null;
      return String(data?.error || "");
    } catch { return ""; }
  };
  const gmError = (kind, status, error, finalUrl) => {
    const text = gmErrorText(kind, status, error, finalUrl);
    recordServerError(text);
    const e = new Error(text);
    e.kind = kind; e.status = status; e.error = error || ""; e.finalUrl = finalUrl || "";
    return e;
  };
  const gmFetch = (url, init = {}) => new Promise((resolve, reject) => {
    if (init.signal?.aborted) { reject(gmError("GM_TIMEOUT", 0, "시간 초과", url)); return; }
    if (!gmCandidates.length) {
      reject(gmError("GM_UNAVAILABLE", 0,
        "GM.xmlHttpRequest/GM_xmlhttpRequest 없음 (GM=" + typeof GM
        + ", GM.xmlHttpRequest=" + (typeof GM !== "undefined" ? typeof GM?.xmlHttpRequest : "없음")
        + ", GM_xmlhttpRequest=" + typeof GM_xmlhttpRequest + ")", url));
      return;
    }
    let request;
    let settled = false;
    const onAbort = () => { try { request?.abort?.(); } catch {} done(reject, gmError("GM_TIMEOUT", 0, "시간 초과", url)); };
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      if (init.signal) init.signal.removeEventListener("abort", onAbort);
      fn(value);
    };
    if (init.signal) init.signal.addEventListener("abort", onAbort, { once: true });
    const toResponse = (res) => {
      const status = Number(res.status) || 0;
      const finalUrl = res.finalUrl || url;
      const bodyError = bodyErrorOf(res);
      const errorText = status >= 200 && status < 300 ? ""
        : gmErrorText(gmKind(status), status, bodyError || res.error || res.statusText || "", finalUrl);
      if (errorText) recordServerError(errorText); else clearServerError();
      return {
        ok: status >= 200 && status < 300,
        status,
        statusText: res.statusText || "",
        url: finalUrl,
        finalUrl,
        error: bodyError || res.error || "",
        errorText,
        text: async () => res.responseText ?? res.response ?? "",
        json: async () => JSON.parse(res.responseText ?? res.response ?? "null")
      };
    };
    const onLoad = (res) => {
      const status = Number(res?.status) || 0;
      if (status === 0) {
        done(reject, gmError("GM_STATUS_0", 0, bodyErrorOf(res) || res?.error || res?.statusText || "", res?.finalUrl || url));
        return;
      }
      done(resolve, toResponse(res));
    };
    const attempt = (index) => {
      try {
        request = gmCandidates[index]({
          method: init.method || "GET",
          url,
          headers: init.headers || {},
          data: init.body,
          responseType: "text",
          anonymous: false,
          timeout: Number(init.timeout) || 30000,
          onload: onLoad,
          onerror: (res) => {
            const status = Number(res?.status) || 0;
            done(reject, gmError(gmKind(status), status, bodyErrorOf(res) || res?.error || "네트워크 오류", res?.finalUrl || url));
          },
          ontimeout: (res) => done(reject, gmError("GM_TIMEOUT",
            Number(res?.status) || 0, bodyErrorOf(res) || res?.error || "시간 초과", res?.finalUrl || url))
        });
        // Promise 방식이면 콜백 대신 이쪽으로 결과가 온다.
        if (request && typeof request.then === "function") {
          request.then(
            (res) => { if (res && typeof res === "object" && "status" in res) onLoad(res); },
            (e) => {
              const status = Number(e?.status) || 0;
              done(reject, gmError(e?.kind || gmKind(status), status,
                e?.error || e?.message || "네트워크 오류", e?.finalUrl || url));
            }
          );
        }
      } catch (e) {
        // 요청이 나가기 전 동기 실패(함수 없음 등)면 다음 방식으로 한 번 더 시도한다.
        if (index + 1 < gmCandidates.length) attempt(index + 1);
        else done(reject, gmError("GM_UNAVAILABLE", 0, e?.message || String(e), url));
      }
    };
    attempt(0);
  });
  // 서버 API(center·사용량·자동 업데이트 등 다른 주소)는 GM 래퍼로만 보낸다.
  // 같은 주소(muse.ai) 호출만 쿠키 포함을 위해 브라우저 기본 fetch를 쓴다.
  const fetch = (input, init) => {
    const url = typeof input === "string" ? input : input?.url || "";
    let parsed = null;
    try { parsed = new URL(url, location.href); } catch {}
    if (!parsed) {
      // 주소 해석 실패도 fetch로 대체하지 않고 GM_UNAVAILABLE로 표시한다.
      return Promise.reject(gmError("GM_UNAVAILABLE", 0, "주소 해석 실패", url));
    }
    if (parsed.origin === location.origin || /^(data|blob):/.test(parsed.protocol)) {
      return nativeFetch(input, init);
    }
    return gmFetch(parsed.href, init || {});
  };


  // ---- 자동 업데이트: 새 코드 받아 실행(핫 적용) ----
  // 새 버전이 높으면 받은 코드를 GM_addElement script 태그로 실행한다.
  // 과거 기록: new Function 방식은 muse.ai CSP unsafe-eval 차단으로
  // EvalError가 실제로 났고, GM_addElement 방식은 실행은 됐으나 옛·새
  // 인스턴스 공존(톱니 2개), __gmBridge 재선언 오류, 실행 버전이 옛 버전으로
  // 남는 문제가 있었다. 그래서 이번 구조는:
  // - 전역 선언을 만들지 않는다. 새 코드를 GM 함수들을 매개변수로 받는
  //   함수로 감싸고, 일회용 부팅 다리(선언이 아닌 할당, 호출 즉시 삭제)로
  //   실제 GM 저장소·GM_xmlhttpRequest·GM_addElement와 새 버전으로 맞춘
  //   GM_info를 클로저로만 건넨다. GM 기능이 전역에 남지 않는다.
  // - 인스턴스 등록부는 공유 창(unsafeWindow)에 있어 새 코드가 시작할 때
  //   옛 인스턴스의 타이머·관찰자·리스너·메뉴·화면 요소를 정리하고
  //   새 인스턴스 하나만 남긴다.
  // - 적용 뒤 실행 버전이 새 버전으로 바뀌었는지 스스로 확인하고,
  //   성공 기록은 새 인스턴스가 톱니·동그라미 개수까지 확인해 남긴다.
  //   실패하면 실제 오류 문구를 그대로 최근 기록에 남기고, 옛 인스턴스가
  //   정리된 뒤 실패했으면 설치 원본으로 되돌린다.
  // 실제 창 시험 통과 전에는 자동으로 된다고 보고하지 않는다.
  const HOT_UPDATE_URL = "https://center.tailf3bf7b.ts.net/script/muse-tools.user.js";
  const HOT_APPLY_COOLDOWN_MS = 15 * 60 * 1000;
  let hotApplyingVersion = "";
  const recordHotResult = async (text) => {
    try {
      const cfg = await storageGet({ museToolsApprovalHistory: [] });
      const history = cfg.museToolsApprovalHistory || [];
      if (history[history.length - 1]?.text === text) return;
      await storageSet({ museToolsApprovalHistory: [...history, { at: Date.now(), text }].slice(-50) });
    } catch {}
  };
  const recordHotFailure = (reason) => recordHotResult(`자동 업데이트 실패: ${reason}`);
  // 성공 기록은 적용된 새 인스턴스가 남긴다. 옛 인스턴스가 뒤늦게 쓰면 새
  // 인스턴스 메모리의 기록 배열에 덮여 사라질 수 있기 때문이다. 화면 요소가
  // 자리 잡은 뒤 실행 버전과 톱니·동그라미 개수를 확인해 기록한다.
  if (hotAppliedFromPrevious) {
    setTimeout(() => {
      if (tornDown) return;
      const running = sharedWindow.__museToolsTampermonkey?.version || "없음";
      const gears = document.querySelectorAll("#muse-tools-settings-button").length;
      const circles = document.querySelectorAll("#muse-tools-usage-circle").length;
      if (running === SCRIPT_VERSION && gears <= 1 && circles <= 1) {
        recordHotResult(`자동 업데이트 적용: ${SCRIPT_VERSION}, 실행 버전 ${running}, 톱니 ${gears}개, 동그라미 ${circles}개`);
      } else {
        recordHotFailure(`${SCRIPT_VERSION} 적용 뒤 실행 버전 ${running}, 톱니 ${gears}개, 동그라미 ${circles}개`);
      }
    }, 3000);
  }
  // 되돌림으로 다시 시작했으면 실패 이유를 이 인스턴스가 기록한다.
  if (sharedWindow.__museToolsHotFailureReason) {
    const reason = String(sharedWindow.__museToolsHotFailureReason);
    delete sharedWindow.__museToolsHotFailureReason;
    recordHotFailure(reason);
  }
  const buildGmBridge = () => ({
    GM_getValue: typeof GM_getValue === "function" ? GM_getValue : undefined,
    GM_setValue: typeof GM_setValue === "function" ? GM_setValue : undefined,
    GM_deleteValue: typeof GM_deleteValue === "function" ? GM_deleteValue : undefined,
    GM_listValues: typeof GM_listValues === "function" ? GM_listValues : undefined,
    GM_addValueChangeListener: typeof GM_addValueChangeListener === "function" ? GM_addValueChangeListener : undefined,
    GM_removeValueChangeListener: typeof GM_removeValueChangeListener === "function" ? GM_removeValueChangeListener : undefined,
    GM_xmlhttpRequest: typeof GM_xmlhttpRequest === "function" ? GM_xmlhttpRequest : (gmRequest || undefined),
    GM: typeof GM !== "undefined" ? GM : undefined,
    GM_registerMenuCommand: typeof GM_registerMenuCommand === "function" ? GM_registerMenuCommand : undefined,
    GM_unregisterMenuCommand: typeof GM_unregisterMenuCommand === "function" ? GM_unregisterMenuCommand : undefined,
    GM_addElement: typeof GM_addElement === "function" ? GM_addElement : undefined,
    GM_info: typeof GM_info !== "undefined" ? GM_info : undefined
  });
  // 새 코드를 전역 선언 없이 감싼다. GM 이름들은 함수 매개변수라 페이지 전역
  // 어휘 범위에 남지 않아 핫 적용을 여러 번 해도 재선언 오류가 나지 않는다.
  const wrapHotCode = (code) => [
    "window.__museToolsHotBootV2(function(GM_getValue, GM_setValue, GM_deleteValue, GM_listValues, GM_addValueChangeListener, GM_removeValueChangeListener, GM_xmlhttpRequest, GM, GM_registerMenuCommand, GM_unregisterMenuCommand, GM_addElement, GM_info, unsafeWindow, __museToolsHotVersionValue) {",
    code,
    "});"
  ].join("\n");
  // 부팅 다리는 적용 순간에만 공유 창에 할당으로 걸고, 새 코드가 받아 가는
  // 즉시 지운다. script 실행은 태그를 넣는 동안 동기로 끝나며, 오류는
  // window error로 잡아 실제 문구 그대로 돌려준다. 적용 뒤 실행 버전이
  // 바뀔 때까지 잠깐 기다려 확인한다.
  const runHotCode = async (code, version) => {
    const bridge = buildGmBridge();
    if (typeof bridge.GM_addElement !== "function") {
      return new Error("GM_addElement 없음 (typeof GM_addElement=" + typeof GM_addElement + ")");
    }
    let capturedError = null;
    const onScriptError = (event) => {
      if (!capturedError) capturedError = event?.error || new Error(event?.message || "script 실행 오류");
    };
    const boot = (fn) => {
      if (sharedWindow.__museToolsHotBootV2 === boot) delete sharedWindow.__museToolsHotBootV2;
      const info = {
        ...(bridge.GM_info || {}),
        script: { ...(bridge.GM_info?.script || {}), version },
        scriptSource: code
      };
      fn(bridge.GM_getValue, bridge.GM_setValue, bridge.GM_deleteValue,
        bridge.GM_listValues, bridge.GM_addValueChangeListener,
        bridge.GM_removeValueChangeListener, bridge.GM_xmlhttpRequest,
        bridge.GM, bridge.GM_registerMenuCommand,
        bridge.GM_unregisterMenuCommand, bridge.GM_addElement,
        info, sharedWindow, version);
    };
    let scriptEl = null;
    sharedWindow.addEventListener?.("error", onScriptError, true);
    sharedWindow.__museToolsHotBootV2 = boot;
    try {
      scriptEl = bridge.GM_addElement("script", { textContent: wrapHotCode(code) });
    } catch (e) {
      if (!capturedError) capturedError = e;
    } finally {
      if (sharedWindow.__museToolsHotBootV2 === boot) delete sharedWindow.__museToolsHotBootV2;
    }
    for (let i = 0; i < 50 && !capturedError
        && sharedWindow.__museToolsTampermonkey?.version !== version; i += 1) {
      await new Promise((r) => nativeSetTimeout(r, 100));
    }
    sharedWindow.removeEventListener?.("error", onScriptError, true);
    try { scriptEl?.remove?.(); } catch {}
    return capturedError;
  };
  const hotApply = async (prefetchedCode = "", prefetchedVersion = "") => {
    if (hotApplyingVersion || tornDown) return false;
    try {
      let code = prefetchedCode;
      if (!code) {
        const res = await gmFetch(`${HOT_UPDATE_URL}?check=${Date.now()}`, { cache: "no-store" });
        if (!res.ok) { await recordHotFailure(`새 버전 파일 받기 실패 (HTTP ${res.status})`); return false; }
        code = await res.text();
      }
      const version = prefetchedVersion || (code.match(/\/\/ @version\s+(\d+\.\d+\.\d+)/) || [])[1] || "";
      if (!version) { await recordHotFailure("새 버전 파일에서 버전을 찾지 못함"); return false; }
      if (compareScriptVersions(version, SCRIPT_VERSION) <= 0) return false;
      if (!code.includes("__museToolsTampermonkey") || !code.includes("뮤즈 도구 설정")
          || !code.includes("__museToolsHotBootV2")) {
        await recordHotFailure(`새 버전 ${version} 파일 내용 검사 실패`); return false;
      }
      // 같은 버전 적용 실패를 1분마다 반복하지 않는다. 표지는 탭마다 따로
      // 두어 다른 탭의 적용을 막지 않는다.
      try {
        const mark = JSON.parse(sharedWindow.sessionStorage?.getItem("museToolsHotApplyAttempt") || "null");
        if (mark?.version === version && Date.now() - Number(mark?.at || 0) < HOT_APPLY_COOLDOWN_MS) return false;
        sharedWindow.sessionStorage?.setItem("museToolsHotApplyAttempt",
          JSON.stringify({ version, at: Date.now() }));
      } catch {}
      hotApplyingVersion = version;
      sharedWindow.__museToolsHotVersion = version;
      const runError = await runHotCode(code, version);
      const applied = sharedWindow.__museToolsTampermonkey?.version === version;
      if (applied && !runError) return true;
      const reason = runError
        ? `새 버전 ${version} 실행 실패: ${runError.name || "Error"}: ${runError.message || runError}`
        : `새 버전 ${version} 적용 후 실행 버전이 ${sharedWindow.__museToolsTampermonkey?.version || "없음"}`;
      if (!tornDown && sharedWindow.__museToolsTampermonkey?.version === SCRIPT_VERSION) {
        // 옛 인스턴스가 그대로 살아 있다. 실패를 기록하고 표시만 되돌린다.
        sharedWindow.__museToolsHotVersion = SCRIPT_VERSION;
        await recordHotFailure(reason);
      } else if (ownSource && ownSource !== code) {
        // 새 코드가 옛 인스턴스를 정리한 뒤 실패했다. 설치 원본으로 되돌리고
        // 실패 기록은 되돌아온 인스턴스가 남긴다.
        sharedWindow.__museToolsHotVersion = installedVersion;
        sharedWindow.__museToolsHotFailureReason = `${reason}, ${installedVersion}로 되돌림`;
        sharedWindow.__museToolsHotForce = true;
        await runHotCode(ownSource, installedVersion);
      } else {
        await recordHotFailure(`${reason}, 되돌릴 설치 원본 없음`);
      }
      return false;
    } catch (e) {
      await recordHotFailure(`${e?.name || "Error"}: ${e?.message || e}`);
      return false;
    } finally {
      hotApplyingVersion = "";
    }
  };
  hotApply.version = SCRIPT_VERSION;
  sharedWindow.__museToolsHotApply = hotApply;

  // ---- chrome 호환 객체 ----
  const startupListeners = new Set();
  const actionListeners = new Set();
  const chrome = {
    storage: {
      local: { get: storageGet, set: storageSet, remove: storageRemove },
      onChanged: {
        addListener: (fn) => changeListeners.add(fn),
        removeListener: (fn) => changeListeners.delete(fn)
      }
    },
    runtime: {
      id: "muse-tools-tampermonkey",
      lastError: undefined,
      getManifest: () => ({ version: SCRIPT_VERSION, name: "뮤즈 작업 도우미" }),
      // 확장 폴더 manifest 대신 지금 버전 manifest를 돌려줘 공유 폴더 버전 검사가
      // Tampermonkey 자동 업데이트와 겹쳐 페이지를 반복 새로고침하지 않게 한다.
      getURL: (path) => path === "manifest.json"
        ? "data:application/json," + encodeURIComponent(JSON.stringify({ version: SCRIPT_VERSION }))
        : path,
      reload: () => {},
      sendMessage: (message, callback) => dispatchMessage(message, callback),
      onMessage: {
        addListener: (fn) => messageListeners.add(fn),
        removeListener: (fn) => messageListeners.delete(fn)
      },
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: (fn) => startupListeners.add(fn) }
    },
    alarms: {
      get: async (name) => {
        const alarm = alarms.get(name);
        return alarm ? { name, periodInMinutes: alarm.periodInMinutes } : undefined;
      },
      create: async (name, info = {}) => {
        const period = Math.max(1 / 60, Number(info.periodInMinutes) || 1);
        const old = alarms.get(name);
        if (old) clearInterval(old.timer);
        const timer = setInterval(() => {
          for (const fn of [...alarmListeners]) { try { fn({ name }); } catch {} }
        }, period * 60000);
        alarms.set(name, { periodInMinutes: period, timer });
      },
      clear: async (name) => {
        const alarm = alarms.get(name);
        if (alarm) { clearInterval(alarm.timer); alarms.delete(name); }
        return Boolean(alarm);
      },
      onAlarm: { addListener: (fn) => alarmListeners.add(fn) }
    },
    tabs: {
      query: async () => [{ id: 1, url: location.href, active: true }],
      sendMessage: (tabId, message, callback) => dispatchMessage(message, callback),
      // 핫 적용이 페이지 안에서 새 코드로 교체하므로 탭 새로고침은 하지 않는다.
      reload: async () => {},
      onUpdated: { addListener: () => {} }
    },
    scripting: {
      executeScript: async ({ func, args = [] } = {}) => [{ result: func ? func(...args) : undefined }]
    },
    permissions: {
      contains: async () => true,
      request: async () => true
    },
    action: {
      onClicked: { addListener: (fn) => actionListeners.add(fn) }
    }
  };

  // 확장 아이콘 클릭 대신 Tampermonkey 메뉴로 설정 화면을 열고 닫는다.
  try {
    const menuCommandId = GM_registerMenuCommand("뮤즈 도구 설정", () => {
      for (const fn of [...actionListeners]) { try { fn({ id: 1, url: location.href }); } catch {} }
      if (!actionListeners.size) dispatchMessage({ type: "muse-tools-toggle-settings" });
    });
    if (menuCommandId != null && typeof GM_unregisterMenuCommand === "function") {
      cleanups.push(() => { try { GM_unregisterMenuCommand(menuCommandId); } catch {} });
    }
  } catch {}

  // 뒷단 시작 알림: 전체 파일이 평가된 뒤 한 번만 (자동 업데이트 첫 확인 등)
  setTimeout(() => {
    for (const fn of [...startupListeners]) { try { fn(); } catch {} }
  }, 0);

  // ===== 확장본 원문: background.js =====
  {
const SHARED_FOLDER_CHECK = "muse-tools-shared-folder-version-check";
const WAKE_CHECK = "muse-tools-wake-check";
const AUTO_UPDATE_CHECK = "muse-tools-auto-update-check";
const AUTO_UPDATE_PERIOD_MINUTES = 1; // 확인 주기 기본값 15분, 설정에서 바꾼다
const AUTO_UPDATE_MANIFEST_URL = "https://center.tailf3bf7b.ts.net/script/manifest.json";
const AUTO_UPDATE_SCRIPT_URL = "https://center.tailf3bf7b.ts.net/script/muse-tools.user.js";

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
    // 먼저 기록해 뒷단이 다시 깨어나도 같은 버전으로 또 처리하지 않는다.
    await chrome.storage.local.set({ museToolsLoadedVersion: currentVersion, museToolsVersionRefreshFor: refreshKey });
    // Tampermonkey판은 새 버전 감지 때 checkAutoUpdate가 창을 새로고침한다.
    // 여기서는 버전 기록만 남긴다.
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
    if (!sharedWindow.__museToolsKeepActive) {
      sharedWindow.__museToolsKeepActive = true;
      const onBlurCapture = (event) => {
        if (event.target === window) event.stopImmediatePropagation();
      };
      sharedWindow.__museToolsKeepActiveHandler = onBlurCapture;
      window.addEventListener("blur", onBlurCapture, true);
      sharedWindow.__museToolsRegisterCleanup?.(() => {
        window.removeEventListener("blur", onBlurCapture, true);
        if (sharedWindow.__museToolsKeepActiveHandler === onBlurCapture) delete sharedWindow.__museToolsKeepActiveHandler;
        delete sharedWindow.__museToolsKeepActive;
      });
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


// 자동 업데이트: 기본 켜짐. 토글이 켜진 경우에만 확인 주기마다
// 우리 서버 /script/muse-tools.user.js 파일을 다시 받아 @version을
// 지금 실행 중인 버전과 비교하고, 신규 버전이 높으면 받은 코드를
// 새로고침 없이 실행해 교체한다(핫 적용).
const startOrderDelayMs = async () => {
  try {
    const cfg = await chrome.storage.local.get({ museToolsSelfId: "" });
    const selfId = String(cfg?.museToolsSelfId || "");
    return (!selfId || selfId === "1") ? 0 : 30000;
  } catch { return 0; }
};
sharedWindow.__museToolsStartOrderDelayMs = startOrderDelayMs;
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
    const history = cfg.museToolsApprovalHistory || [];
    if (history[history.length - 1]?.text === text) return;
    await chrome.storage.local.set({ museToolsApprovalHistory: [...history, { at: Date.now(), text }].slice(-50) });
  } catch {}
}
let autoUpdateRunning = false;
async function checkAutoUpdate() {
  if (autoUpdateRunning) return;
  autoUpdateRunning = true;
  try {
    const cfg = await chrome.storage.local.get({ museToolsAutoUpdateEnabled: true });
    if (!cfg.museToolsAutoUpdateEnabled) return;
    try { await chrome.storage.local.set({ museToolsAutoUpdateLastCheckAt: Date.now() }); } catch {}
    // 매 확인마다 GitHub 파일을 다시 받아 그 @version으로 비교한다.
    // (manifest 버전과 Tampermonkey 파일 버전이 다를 수 있어 신규 표시도 파일 기준이다.)
    let scriptCode = "";
    let version = "";
    try {
      const scriptRes = await fetch(`${AUTO_UPDATE_SCRIPT_URL}?check=${Date.now()}`, { cache: "no-store" });
      if (scriptRes.ok) {
        scriptCode = await scriptRes.text();
        version = (scriptCode.match(/\/\/ @version\s+(\d+\.\d+\.\d+)/) || [])[1] || "";
        if (!version) await recordAutoUpdate("자동 업데이트 실패: GitHub 파일에서 버전을 찾지 못함");
      } else {
        await recordAutoUpdate(`자동 업데이트 실패: GitHub 파일 받기 실패 (HTTP ${scriptRes.status})`);
      }
    } catch (e) { await recordAutoUpdate(`자동 업데이트 실패: GitHub 파일 받기 오류: ${e?.name || "Error"}: ${e?.message || e}`); }
    if (!version) {
      const res = await fetch(AUTO_UPDATE_MANIFEST_URL, { cache: "no-store" });
      if (!res.ok) { await recordAutoUpdate(`자동 업데이트 실패: manifest 받기 실패 (HTTP ${res.status})`); return; }
      const remoteManifest = await res.json();
      version = (String(remoteManifest?.version || "").match(/^(\d+\.\d+\.\d+)$/) || [])[1];
      scriptCode = "";
    }
    if (!version) { await recordAutoUpdate("자동 업데이트 실패: 신규 버전을 확인하지 못함"); return; }
    try { await chrome.storage.local.set({ museToolsAutoUpdateLatestVersion: version }); } catch {}
    // 지금 실행 중인 버전보다 높을 때만 받은 코드를 실행해 교체한다.
    // 성공·실패 기록은 핫 적용 쪽이 실제 오류 문구와 함께 남긴다.
    if (compareVersions(version, chrome.runtime.getManifest().version) <= 0) return;
    if (!scriptCode) {
      await recordAutoUpdate(`자동 업데이트 실패: ${version} 코드 없이 manifest만 확인해 적용하지 않음`);
      return;
    }
    if (typeof sharedWindow.__museToolsHotApply !== "function") {
      await recordAutoUpdate(`자동 업데이트 실패: 핫 적용 함수 없음 (typeof __museToolsHotApply=${typeof sharedWindow.__museToolsHotApply})`);
      return;
    }
    await sharedWindow.__museToolsHotApply(scriptCode, version);
  } catch (e) {
    await recordAutoUpdate(`자동 업데이트 실패: ${e?.name || "Error"}: ${e?.message || e}`);
    // 확인 실패가 확장 동작을 막지 않는다. 다음 확인 주기에서 다시 본다.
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
  if (alarm.name === WAKE_CHECK) { signalWakeCheck(); retryAutoOffUsage(true).catch(() => {}); }
  if (alarm.name === AUTO_UPDATE_CHECK) checkAutoUpdate();
});
keepMuseTabsActive();
ensureSharedFolderCheck();
ensureWakeCheck();
ensureAutoUpdateCheck();
startOrderDelayMs().then((delay) => setTimeout(checkAutoUpdate, delay)); // 1번 창 먼저 확인
startOrderDelayMs().then((delay) => setInterval(checkAutoUpdate, 60000)); // 확인 주기 1분, 1번 창 아닌 창은 시작 30초 지연 뒤 첫 확인
refreshMusePagesOnVersionChange();

const DEFAULT_USAGE_SERVER = "https://center.tailf3bf7b.ts.net";
// 예전에 저장된 center 주소는 기본 IP 주소로 바꿔 표·전송에 쓴다.
const normalizeUsageServer = (v) => { const s = String(v || "").trim().replace(/\/$/, ""); return (s === "http://center:18090" || s === "http://100.90.0.1:18090") ? DEFAULT_USAGE_SERVER : s; };
// 보안 통합(지시 #62): center 보호 주소에는 창 토큰을 붙인다. VM 토큰과 섞지 않는다.
// 401 복구(지시 #66): 창 토큰은 safeStorage(GM)에 저장되므로, chrome.storage.local을
// 직접 읽지 않고 safeStorageGet으로 읽는다. safeStorageGet은 GM 저장값을 먼저 읽고,
// 없으면 chrome.storage.local로 한 번 더 확인한다(빈 토큰 전송으로 인한 401 방지).
const safeStorageGet = async (defaults) => {
  const result = { ...(defaults || {}) };
  let gmHit = false;
  try {
    if (typeof GM_getValue === "function") {
      for (const key of Object.keys(result)) {
        const value = GM_getValue(key, undefined);
        if (value !== undefined) { result[key] = value; gmHit = true; }
      }
    }
  } catch {}
  if (gmHit) return result;
  try {
    const cfg = await chrome.storage.local.get(defaults);
    return { ...result, ...(cfg || {}) };
  } catch { return result; }
};
async function windowTokenHeaders(extra = {}) {
  try {
    const cfg = await safeStorageGet({ museToolsMsgWindowToken: "" });
    return { ...extra, "X-Muse-Token": String(cfg?.museToolsMsgWindowToken || "") };
  } catch { return { ...extra, "X-Muse-Token": "" }; }
}
const isPersonId = (v) => /^(?:[0-9]{1,3}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(String(v || "").trim());
// 창 토큰 해시를 서버에 다시 등록한다. 서버에 등록이 없으면 새로 등록되고,
// 같은 해시면 그대로 확인되며, 다른 해시가 이미 있으면 409로 거부돼
// 남의 토큰을 덮지 않는다(보안 유지). 토큰 값은 이 창 밖으로 나가지 않는다.
async function reregisterWindowToken(base) {
  try {
    const cfg = await chrome.storage.local.get({ museToolsSelfId: "", museToolsMsgWindowToken: "" });
    const selfId = String(cfg?.museToolsSelfId || "");
    const token = String(cfg?.museToolsMsgWindowToken || "");
    if (!selfId || !token) return false;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const tokenHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const res = await fetch(base + "/msg/register-window", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: selfId, tokenHash })
    });
    if (res.ok) await chrome.storage.local.set({ museToolsMsgRegistered: true });
    return res.ok;
  } catch { return false; }
}
async function attemptUsagePost(base, item) {
  if (!isPersonId(item?.selfId)) return true; // 사람 ID가 아니면 이름 없는 새 행을 만들지 않게 버린다
  const body = JSON.stringify({ id: item.selfId || "", value: item.usage, at: item.readAt, resetsAt: item.resetsAt || null });
  try {
    let res = await fetch(base + "/usage", { method: "POST", headers: await windowTokenHeaders({ "Content-Type": "application/json" }), body });
    // 401이면 등록이 어긋난 상태일 수 있어 해시를 다시 등록하고 한 번만 재시도한다.
    if (res.status === 401 && await reregisterWindowToken(base)) {
      res = await fetch(base + "/usage", { method: "POST", headers: await windowTokenHeaders({ "Content-Type": "application/json" }), body });
    }
    return res.ok;
  } catch { return false; }
}
async function sendUsageReport(report, force = false) {
  const cfg = await chrome.storage.local.get({ museToolsUsageSendEnabled: true, museToolsUsageServer: "", museToolsUsagePending: [], museToolsUsageFailLimit: 3, museToolsUsageRetryMinutes: 30, museToolsUsageFailCount: 0, museToolsUsageAutoOff: false, museToolsUsageAutoOffAt: 0, museToolsUsageLastRetryAt: 0, museToolsSelfId: "" });
  const base = normalizeUsageServer(cfg.museToolsUsageServer) || DEFAULT_USAGE_SERVER;
  const failLimit = Math.max(1, Number(cfg.museToolsUsageFailLimit) || 3);
  const retryMs = Math.max(1, Number(cfg.museToolsUsageRetryMinutes) || 30) * 60000;
  // 이름 선택 전에는 전송하지 않는다. 선택한 자기 ID와 다른 대기분도 보내지 않는다.
  let queue = [...(cfg.museToolsUsagePending || []), ...(report ? [report] : [])]
    .filter((item) => isPersonId(item?.selfId) && item.selfId === cfg.museToolsSelfId);
  let failCount = Number(cfg.museToolsUsageFailCount) || 0;
  if (!cfg.museToolsUsageSendEnabled) {
    if (!cfg.museToolsUsageAutoOff) return;
    const last = Math.max(Number(cfg.museToolsUsageAutoOffAt) || 0, Number(cfg.museToolsUsageLastRetryAt) || 0);
    // 시작 강제 확인(force)은 재시도 간격 검사를 우회한다. 일반 전송은 간격을 지킨다.
    if (!force && Date.now() - last < retryMs) {
      await chrome.storage.local.set({ museToolsUsagePending: queue.slice(-20) });
      return;
    }
    if (!queue.length) { await retryAutoOffUsage(true); return; }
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
async function retryAutoOffUsage(force = false) {
  const cfg = await chrome.storage.local.get({ museToolsUsageSendEnabled: true, museToolsUsageServer: "", museToolsUsagePending: [], museToolsUsageRetryMinutes: 30, museToolsUsageAutoOff: false, museToolsUsageAutoOffAt: 0, museToolsUsageLastRetryAt: 0, museToolsSelfId: "" });
  if (cfg.museToolsUsageSendEnabled || !cfg.museToolsUsageAutoOff) return;
  const retryMs = Math.max(1, Number(cfg.museToolsUsageRetryMinutes) || 30) * 60000;
  const last = Math.max(Number(cfg.museToolsUsageAutoOffAt) || 0, Number(cfg.museToolsUsageLastRetryAt) || 0);
  if (!force && Date.now() - last < retryMs) return;
  // 대기분이 있으면 강제 여부를 그대로 넘겨, 시작 강제 확인이
  // sendUsageReport 재시도 간격 검사에 다시 막히지 않게 한다.
  const hasPending = (cfg.museToolsUsagePending || [])
    .some((item) => isPersonId(item?.selfId) && item.selfId === cfg.museToolsSelfId);
  if (hasPending) { await sendUsageReport(null, force); return; }
  const base = normalizeUsageServer(cfg.museToolsUsageServer) || DEFAULT_USAGE_SERVER;
  let ok = false;
  try {
    let r = await fetch(base + "/usage", { method: "GET", headers: await windowTokenHeaders() });
    if (r.status === 401 && await reregisterWindowToken(base)) {
      r = await fetch(base + "/usage", { method: "GET", headers: await windowTokenHeaders() });
    }
    ok = r.ok;
  } catch {}
  if (ok) await chrome.storage.local.set({ museToolsUsageSendEnabled: true, museToolsUsageAutoOff: false, museToolsUsageFailCount: 0 });
  else await chrome.storage.local.set({ museToolsUsageLastRetryAt: Date.now() });
}
// 항목 5(검수 #112): 시작 확인·폴링은 1번 창이 먼저 하고 나머지 창은
// 30초 뒤에 시작한다. 자기 ID가 저장 안 된 창은 1번 창일 수 있으므로
// 지연으로 분류하지 않는다(아는 ID가 1번이 아닐 때만 늦춘다).
// 시작할 때 자동 꺼짐(주황색)이 남아 있으면 재시도 간격을 기다리지 않고
// 한 번 확인해, 토큰이 복구됐으면 바로 정상 표시로 되돌린다.
// 토큰 재등록은 401 응답을 받은 창만 한다(attemptUsagePost·retryAutoOffUsage).
setTimeout(async () => {
  const delay = await startOrderDelayMs();
  setTimeout(() => { retryAutoOffUsage(true).catch(() => {}); }, delay);
}, 3000);
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "muse-tools-usage-report") return false;
  // 전송이 끝난 뒤 응답해야 아이콘 클릭 직후 표를 읽을 때 새 값이 서버에 있다.
  sendUsageReport({ usage: message.usage, readAt: message.readAt, selfId: message.selfId, resetsAt: message.resetsAt }, true)
    .then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
  return true;
});

// 승인 카드가 새로고침 2번 뒤에도 남아 있으면 center 사용량 서버로 상태를 보고한다.
// 보고에는 창 이름표, 카드가 떠 있는 시간, 새로고침 횟수가 들어간다.
// 사용량 전송 토글과 무관하게 보내되, 서버 주소 설정은 사용량 서버 설정을 그대로 쓴다.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "muse-tools-approval-card-stuck-report") return false;
  (async () => {
    const cfg = await chrome.storage.local.get({ museToolsUsageServer: "" });
    const base = normalizeUsageServer(cfg.museToolsUsageServer) || DEFAULT_USAGE_SERVER;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(base + "/approval-card-stuck", {
        method: "POST",
        headers: await windowTokenHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          label: String(message.label || ""),
          roomId: String(message.roomId || ""),
          cardVisibleMs: Number(message.cardVisibleMs) || 0,
          reloadCount: Number(message.reloadCount) || 0,
          at: message.at || new Date().toISOString()
        }),
        signal: controller.signal
      });
      sendResponse({ ok: res.ok, status: res.status, error: res.error || "", finalUrl: res.finalUrl || res.url || "", errorText: res.errorText || "" });
    } catch (e) {
      sendResponse({ ok: false, reason: e?.kind === "GM_TIMEOUT" || e?.name === "AbortError" ? "timeout" : "connection",
        status: Number(e?.status) || 0, error: e?.error || e?.message || "", finalUrl: e?.finalUrl || "", errorText: e?.message || "" });
    } finally { clearTimeout(timer); }
  })();
  return true;
});

// 전체 발송 메시지: center 고정 주소 /broadcast 에 발송을 등록하고 읽는다.
// 어느 창 설정에서 보내든, 서버 페이지에서 보내든 같은 고정 주소에 쌓이고
// 각 창은 아직 받지 않은 번호만 자기 채팅에 넣고 보낸다.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!["muse-tools-broadcast-get", "muse-tools-broadcast-post", "muse-tools-direct-get", "muse-tools-direct-post", "muse-tools-leader-instruction-get", "muse-tools-leader-instruction-post", "muse-tools-leader-instruction-ack", "muse-tools-direct-ack-post", "muse-tools-rules-get", "muse-tools-rules-ack-post", "muse-tools-wake-settings-get", "muse-tools-wake-settings-post"].includes(message?.type)) return false;
  (async () => {
    const cfg = await chrome.storage.local.get({ museToolsUsageServer: "" });
    const base = normalizeUsageServer(cfg.museToolsUsageServer) || DEFAULT_USAGE_SERVER;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const isDirect = message.type.startsWith("muse-tools-direct");
      const isLeaderInstruction = message.type.startsWith("muse-tools-leader-instruction");
      const isWakeSettings = message.type.startsWith("muse-tools-wake-settings");
      const path = message.type === "muse-tools-direct-ack-post" ? "/direct/ack"
        : message.type === "muse-tools-rules-get" ? "/rules"
        : message.type === "muse-tools-rules-ack-post" ? "/rules-ack"
        : isWakeSettings ? "/wake-settings"
        : isLeaderInstruction
        ? (message.type.endsWith("-ack") ? "/leader-instruction/ack" : "/leader-instruction")
        : isDirect ? "/direct" : "/broadcast";
      const res = message.type.endsWith("-post")
        ? await fetch(base + path, {
            method: "POST",
            headers: await windowTokenHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ id: String(message.id || ""), directId: Number(message.directId) || 0, hash: String(message.hash || ""), content: String(message.content || ""), settings: message.settings || null, baseRev: message.baseRev ?? null, at: new Date().toISOString() }),
            signal: controller.signal
          })
        : await fetch(base + path + (isDirect ? "?id=" + encodeURIComponent(String(message.id || "")) + "&after=" + encodeURIComponent(String(message.after || 0)) : isWakeSettings ? "?id=" + encodeURIComponent(String(message.id || "")) : ""), { method: "GET", cache: "no-store", headers: await windowTokenHeaders(), signal: controller.signal });
      let data = null;
      try { data = await res.json(); } catch {}
      sendResponse({ ok: res.ok && data?.ok !== false, status: res.status,
        error: data?.error || res.error || "", finalUrl: res.finalUrl || res.url || "", errorText: res.errorText || "",
        broadcast: data?.broadcast || null, direct: data?.direct || null, leaderInstruction: data?.leaderInstruction || null, wakeSettings: data?.wakeSettings || null, rules: data?.rules || null, rulesAck: data?.rulesAck || null });
    } catch (e) {
      sendResponse({ ok: false, reason: e?.kind === "GM_TIMEOUT" || e?.name === "AbortError" ? "timeout" : "connection",
        detail: e?.message || String(e), status: Number(e?.status) || 0,
        error: e?.error || e?.message || "", finalUrl: e?.finalUrl || "", errorText: e?.message || "" });
    } finally { clearTimeout(timer); }
  })();
  return true;
});


// 깨우기 설정 양방향 동기화: 설정 화면·깨우기 패널(저장소)과 사원 현황
// 서버 페이지가 같은 하나의 설정(/wake-settings, 사원별)을 본다.
// 한쪽에서 바꾸면 저장소 변경을 서버에 올리고, 서버 변경은 주기 확인으로
// 저장소에 내려받아 설정 화면·깨우기 패널이 기존 변경 알림으로 다시 그린다.
const WAKE_SETTING_KEYS = ["museToolsGlobalPaused",
  "mainMuseNudgeEnabled", "mainMuseIdleMinutes", "mainMuseNudgeMessage", "mainMuseNudgeRoom",
  "generalMuseNudgeEnabled", "generalMuseIdleMinutes", "generalMuseNudgeMessage",
  "generalMuseNudgeRooms", "generalMuseNudgeRoom"];
const wakeSettingsFromStorage = (cfg) => ({
  globalPaused: Boolean(cfg.museToolsGlobalPaused),
  main: { enabled: Boolean(cfg.mainMuseNudgeEnabled),
    idleMinutes: Math.min(240, Math.max(1, Number(cfg.mainMuseIdleMinutes) || 10)),
    message: String(cfg.mainMuseNudgeMessage || ""), room: String(cfg.mainMuseNudgeRoom || "") },
  general: { enabled: Boolean(cfg.generalMuseNudgeEnabled),
    idleMinutes: Math.min(240, Math.max(1, Number(cfg.generalMuseIdleMinutes) || 10)),
    message: String(cfg.generalMuseNudgeMessage || ""),
    rooms: Array.isArray(cfg.generalMuseNudgeRooms) ? cfg.generalMuseNudgeRooms.map(String)
      : (cfg.generalMuseNudgeRoom ? [String(cfg.generalMuseNudgeRoom)] : []) }
});
const wakeSettingsToStorage = (settings) => ({
  museToolsGlobalPaused: Boolean(settings?.globalPaused),
  mainMuseNudgeEnabled: Boolean(settings?.main?.enabled),
  mainMuseIdleMinutes: Math.min(240, Math.max(1, Number(settings?.main?.idleMinutes) || 10)),
  mainMuseNudgeMessage: String(settings?.main?.message || ""),
  mainMuseNudgeRoom: String(settings?.main?.room || ""),
  generalMuseNudgeEnabled: Boolean(settings?.general?.enabled),
  generalMuseIdleMinutes: Math.min(240, Math.max(1, Number(settings?.general?.idleMinutes) || 10)),
  generalMuseNudgeMessage: String(settings?.general?.message || ""),
  generalMuseNudgeRooms: Array.isArray(settings?.general?.rooms) ? settings.general.rooms.map(String) : [],
  generalMuseNudgeRoom: ""
});
let wakeSyncBusy = false;
let wakeSyncApplying = false;
let wakeSyncPushTimer = null;
async function wakeSyncRequest(type, extra = {}) {
  const cfg = await chrome.storage.local.get({ museToolsUsageServer: "", museToolsSelfId: "" });
  const selfId = String(cfg?.museToolsSelfId || "");
  if (!selfId) return null;
  const base = normalizeUsageServer(cfg.museToolsUsageServer) || DEFAULT_USAGE_SERVER;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = type.endsWith("-post")
      ? await fetch(base + "/wake-settings", { method: "POST",
          headers: await windowTokenHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ id: selfId, settings: extra.settings, baseRev: extra.baseRev ?? null, at: new Date().toISOString() }),
          signal: controller.signal })
      : await fetch(base + "/wake-settings?id=" + encodeURIComponent(selfId),
          { method: "GET", cache: "no-store", headers: await windowTokenHeaders(), signal: controller.signal });
    let data = null;
    try { data = await res.json(); } catch {}
    return { ok: res.ok && data?.ok !== false, status: res.status, wakeSettings: data?.wakeSettings || null };
  } catch { return null; } finally { clearTimeout(timer); }
}
async function pullWakeSettings() {
  if (wakeSyncBusy) return;
  wakeSyncBusy = true;
  try {
    const res = await wakeSyncRequest("muse-tools-wake-settings-get");
    const item = res?.wakeSettings;
    if (!res?.ok || !item) return;
    const cfg = await chrome.storage.local.get({ museToolsWakeSettingsRev: 0, museToolsWakeSettingsSelfId: "", museToolsSelfId: "" });
    const knownRev = String(cfg.museToolsWakeSettingsSelfId || "") === String(cfg.museToolsSelfId || "")
      ? Number(cfg.museToolsWakeSettingsRev) || 0 : 0;
    if ((Number(item.rev) || 0) > knownRev && item.settings) {
      wakeSyncApplying = true;
      try {
        await chrome.storage.local.set({ ...wakeSettingsToStorage(item.settings),
          museToolsWakeSettingsRev: Number(item.rev) || 0,
          museToolsWakeSettingsSelfId: String(cfg.museToolsSelfId || "") });
      } finally { wakeSyncApplying = false; }
    } else if ((Number(item.rev) || 0) === 0) {
      // 서버에 아직 설정이 없으면 이 창의 현재 설정을 처음 값으로 올린다.
      await pushWakeSettings(true);
    }
  } finally { wakeSyncBusy = false; }
}
async function pushWakeSettings(force = false) {
  const defaults = { museToolsWakeSettingsRev: 0, museToolsWakeSettingsSelfId: "", museToolsSelfId: "",
    museToolsGlobalPaused: false, mainMuseNudgeEnabled: false, mainMuseIdleMinutes: 10,
    mainMuseNudgeMessage: "", mainMuseNudgeRoom: "", generalMuseNudgeEnabled: false,
    generalMuseIdleMinutes: 10, generalMuseNudgeMessage: "", generalMuseNudgeRooms: [], generalMuseNudgeRoom: "" };
  const cfg = await chrome.storage.local.get(defaults);
  if (!String(cfg.museToolsSelfId || "")) return;
  const knownRev = String(cfg.museToolsWakeSettingsSelfId || "") === String(cfg.museToolsSelfId || "")
    ? Number(cfg.museToolsWakeSettingsRev) || 0 : 0;
  const settings = wakeSettingsFromStorage(cfg);
  let res = await wakeSyncRequest("muse-tools-wake-settings-post", { settings, baseRev: knownRev });
  if (res?.status === 409 && res.wakeSettings) {
    // 다른 쪽이 먼저 바꿨으면 그 값을 먼저 받고, 이 창의 변경을 그 위에 다시 올린다.
    wakeSyncApplying = true;
    try {
      await chrome.storage.local.set({ museToolsWakeSettingsRev: Number(res.wakeSettings.rev) || 0,
        museToolsWakeSettingsSelfId: String(cfg.museToolsSelfId || "") });
    } finally { wakeSyncApplying = false; }
    res = await wakeSyncRequest("muse-tools-wake-settings-post",
      { settings, baseRev: Number(res.wakeSettings.rev) || 0 });
  }
  if (res?.ok && res.wakeSettings) {
    wakeSyncApplying = true;
    try {
      await chrome.storage.local.set({ museToolsWakeSettingsRev: Number(res.wakeSettings.rev) || 0,
        museToolsWakeSettingsSelfId: String(cfg.museToolsSelfId || "") });
    } finally { wakeSyncApplying = false; }
  }
}
try {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || wakeSyncApplying) return;
    if (!WAKE_SETTING_KEYS.some((key) => changes[key])) return;
    clearTimeout(wakeSyncPushTimer);
    wakeSyncPushTimer = setTimeout(() => { pushWakeSettings().catch(() => {}); }, 500);
  });
} catch {}
setTimeout(() => { pullWakeSettings().catch(() => {}); }, 3000);
setInterval(() => { pullWakeSettings().catch(() => {}); }, 5000);

// center muse 폴더 메시지: 자기 멘션만 읽어 채팅에 넣는다.
// 창 토큰은 이 프로필에만 저장하고 서버에는 해시만 등록한다.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!["muse-tools-msg-inbox", "muse-tools-msg-register", "muse-tools-register-request", "muse-tools-msg-seen"].includes(message?.type)) return false;
  (async () => {
    const base = "https://center.tailf3bf7b.ts.net";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const headers = { "Content-Type": "application/json", "X-Muse-Token": String(message.token || ""),
        ...(message.oldToken ? { "X-Muse-Old-Token": String(message.oldToken) } : {}),
        ...(message.leaderToken ? { "X-Muse-Leader-Token": String(message.leaderToken) } : {}) };
      const res = message.type === "muse-tools-msg-inbox"
        ? await fetch(base + "/msg/inbox?id=" + encodeURIComponent(String(message.id || "")),
            { method: "GET", cache: "no-store", headers, signal: controller.signal })
        : await fetch(base + (message.type === "muse-tools-msg-register" ? "/msg/register-window"
              : message.type === "muse-tools-register-request" ? "/register-request" : "/msg/seen"),
            { method: "POST", headers, signal: controller.signal,
              body: JSON.stringify(message.type === "muse-tools-msg-register" || message.type === "muse-tools-register-request"
                ? { id: String(message.id || ""), tokenHash: String(message.tokenHash || "") }
                : { id: String(message.id || ""), last: Number(message.last) || 0 }) });
      let data = null;
      try { data = await res.json(); } catch {}
      sendResponse({ ok: res.ok && data?.ok !== false, status: res.status,
        error: data?.error || res.error || "", finalUrl: res.finalUrl || res.url || "", errorText: res.errorText || "",
        messages: data?.messages || null, last: data?.last ?? null });
    } catch (e) {
      sendResponse({ ok: false, reason: e?.kind === "GM_TIMEOUT" || e?.name === "AbortError" ? "timeout" : "connection",
        status: Number(e?.status) || 0, error: e?.error || e?.message || "",
        finalUrl: e?.finalUrl || "", errorText: e?.message || "" });
    } finally { clearTimeout(timer); }
  })();
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "muse-tools-usage-server-check") return false;
  (async () => {
    const cfg = await chrome.storage.local.get({ museToolsUsageSendEnabled: true, museToolsUsageServer: "" });
    if (!cfg.museToolsUsageSendEnabled) { sendResponse({ ok: false }); return; }
    const base = normalizeUsageServer(cfg.museToolsUsageServer) || DEFAULT_USAGE_SERVER;
    try { const r = await fetch(base + "/usage", { method: "GET", headers: await windowTokenHeaders() }); sendResponse({ ok: r.ok }); } catch { sendResponse({ ok: false }); }
  })();
  return true;
});


  // names(여덟 이름 등록 목록)와 usage(사용량)가 따로 오면 ID로 합친다.
  // 이름만 있고 사용량이 없는 행도 표·연결 상태·남은 쌍에 남아야 하므로
  // usage만 골라 쓰지 않는다. 이름·역할 목록은 코드에 박지 않고 응답 순서 그대로 쓴다.
  function mergeNamesUsageRows(data) {
    // 실제 center 자료 형식이 확정되지 않아 추정 가능한 변형을 모두 같은 행으로 정규화한다.
    // names: {id:이름}·{id:{label}}·[{id,name}]·[{chatId,displayName}]·["이름",...]
    // usage: {id:{value}}·{이름:{usage}}·[{roomId,percent}]·숫자/문자열 값
    // 연결: connections/invites가 배열·객체·쉼표 문자열·[{id,state}]이거나
    //       최상위 pairs/connections 목록([a,b]·{a,b,state}·{id:[상대]})으로 와도 색이 유지된다.
    const ID_KEYS = ["id", "chatId", "chat_id", "sideChatId", "side_chat_id", "roomId", "room_id",
      "museId", "muse_id", "memberId", "member_id", "userId", "user_id", "uuid", "key", "address", "url"];
    const NAME_KEYS = ["name", "label", "displayName", "display_name", "title", "nickname", "nick",
      "employeeName", "memberName", "이름"];
    const pick = (src, keys) => {
      for (const k of keys) {
        const v = src?.[k];
        if (v !== undefined && v !== null && String(v).trim() !== "") return v;
      }
      return undefined;
    };
    const stateOf = (v) => {
      const s = String(v ?? "").toLowerCase();
      if (["connected", "connect", "done", "complete", "completed", "연결", "연결됨", "완료", "true", "1"].includes(s)) return "connected";
      if (["invited", "invite", "pending", "inviting", "초대", "초대중", "초대 중", "대기"].includes(s)) return "invited";
      return "";
    };
    // 관계 값 하나를 [상대키, 상태] 목록으로 편다. 상태가 없으면 기본 상태를 쓴다.
    const relationEntries = (value, fallback) => {
      const out = [];
      const push = (key, state) => {
        const k = String(key ?? "").trim();
        if (k) out.push([k, stateOf(state) || fallback]);
      };
      if (value === undefined || value === null || value === "" || value === false) return out;
      if (typeof value === "string" || typeof value === "number") {
        String(value).split(/[,\s]+/).forEach((k) => push(k, fallback));
      } else if (Array.isArray(value)) {
        for (const item of value) {
          if (item && typeof item === "object") {
            push(pick(item, [...ID_KEYS, ...NAME_KEYS, "otherId", "other_id", "peerId", "targetId"]),
              item.state ?? item.status ?? item.connected ?? item.invited);
          } else push(item, fallback);
        }
      } else if (typeof value === "object") {
        for (const [k, v] of Object.entries(value)) {
          if (v === false || v === null || v === undefined) continue;
          push(k, v === true ? fallback : (typeof v === "object" ? (v.state ?? v.status) : v));
        }
      }
      return out;
    };
    const byId = new Map();
    const findByName = (name) => {
      const n = String(name || "").trim();
      if (!n) return null;
      for (const row of byId.values()) if (String(row.name || "").trim() === n) return row;
      return null;
    };
    const put = (id, row, isNames) => {
      let src = row;
      if (typeof src === "string") src = isNames || !/^[\d.]+%?$/.test(src.trim()) ? { name: src } : { value: src };
      else if (typeof src === "number") src = { value: src };
      else if (!src || typeof src !== "object") src = {};
      const name = String(pick(src, NAME_KEYS) ?? "").trim();
      let key = String(id ?? pick(src, ID_KEYS) ?? "").trim();
      if (/^(?:-|unknown|null|undefined|none|미등록)$/i.test(key) || /^https?:\/\//i.test(key)) key = "";
      const byName = findByName(name) || (!key ? null : findByName(key));
      const placeholder = (byName && String(byName.id).startsWith("__missing__:")) || key.startsWith("__missing__:");
      // 이름 키/ID 없음/자리표시 행만 같은 이름에 합친다. 서로 다른 실제 ID는
      // 이름이 같아도 별도 행으로 남긴다(이름 중복으로 사라지는 것 방지).
      if (byName && (!key || key === byName.name || key.startsWith("__missing__:"))) key = String(byName.id);
      if (!key) key = name;
      if (!key) return null;
      let base = byId.get(key);
      // 같은 ID를 공유하지만 이름이 다른 등록 행도 덮어쓰지 않고 별도 행으로 남긴다.
      if (base && isNames && name && base.name && String(base.name).trim() !== name) {
        let n = 2; while (byId.has(`${key}#${n}`)) n += 1; key = `${key}#${n}`; base = null;
      }
      if (!base && byName && (!id || placeholder || key === byName.name)) base = byName;
      if (base && String(base.id) !== key) {
        const rebuilt = new Map();
        for (const [k, v] of byId) rebuilt.set(k === String(base.id) ? key : k, v);
        byId.clear();
        for (const [k, v] of rebuilt) byId.set(k, v);
        base.id = key;
      }
      if (!base) { base = { id: key }; byId.set(key, base); }
      for (const [k, v] of Object.entries(src)) {
        if (v === "" || v === null || v === undefined) continue;
        if (Array.isArray(v) && !v.length) continue; // 빈 연결 목록이 기존 기록을 지우지 않게
        base[k] = v;
      }
      base.id = key;
      if (name) base.name = name;
      const value = pick(src, ["value", "usage", "percent", "percentage", "used", "usagePercent", "usage_percent", "count", "amount"]);
      if (value !== undefined) base.value = value;
      const reset = pick(src, ["resetsAt", "resets_at", "resetAt", "reset_at", "reset", "resetDate", "resets"]);
      if (reset !== undefined) base.resetsAt = reset;
      // 초대 링크는 일회성이라 행에 담지 않는다. 옛 필드는 버린다.
      for (const k of ["inviteLink", "invite_link", "inviteUrl", "invite_url",
                       "invitationLink", "invitation_link", "invite"]) delete base[k];
      const order = pick(src, ["displayOrder", "display_order", "order", "sortOrder", "sort_order", "sortIndex", "position", "seq"]);
      if (order !== undefined && Number.isFinite(Number(order))) base.displayOrder = Number(order);
      const rel = [
        ...relationEntries(src.connections ?? src.connectedIds ?? src.connected_ids ?? src.connected ?? src.peers, "connected"),
        ...relationEntries(src.invites ?? src.invitedIds ?? src.invited_ids ?? src.invited ?? src.pending ?? src.pendingIds ?? src.invitations, "invited"),
        ...relationEntries(src.links, "connected"),
      ];
      if (rel.length) {
        const conn = new Set((Array.isArray(base.connections) ? base.connections : []).map(String));
        const inv = new Set((Array.isArray(base.invites) ? base.invites : []).map(String));
        for (const [other, state] of rel) {
          if (other === key) continue;
          if (state === "connected") { conn.add(other); inv.delete(other); } else if (!conn.has(other)) inv.add(other);
        }
        base.connections = [...conn];
        base.invites = [...inv];
      }
      return base;
    };
    const addAll = (coll, isNames) => {
      if (Array.isArray(coll)) {
        for (const row of coll) put(row && typeof row === "object" ? pick(row, ID_KEYS) : undefined, row, isNames);
      } else if (coll && typeof coll === "object") {
        for (const [id, row] of Object.entries(coll)) put(id, row, isNames);
      }
    };
    const unwrap = (d) => {
      let cur = d;
      for (let i = 0; i < 4 && cur && typeof cur === "object" && !Array.isArray(cur); i += 1) {
        const known = ["names", "usage", "rows", "items", "members", "employees", "directory", "people", "users", "pairs"];
        if (known.some((k) => cur[k] !== undefined)) break;
        const next = cur.data ?? cur.result ?? cur.payload;
        if (!next || typeof next !== "object") break;
        cur = next;
      }
      return cur;
    };
    const root = unwrap(data);
    let topPairs = [];
    if (root && typeof root === "object" && !Array.isArray(root)) {
      const names = root.names ?? root.members ?? root.employees ?? root.directory ?? root.people;
      const usage = root.usage ?? root.rows ?? root.items ?? root.users;
      if (names !== undefined || usage !== undefined) {
        addAll(names, true);
        addAll(usage, false);
      } else {
        addAll(root, false);
      }
      topPairs = [root.pairs, root.connections, root.links, root.invites].filter((v) => v !== undefined);
    } else {
      addAll(root, false);
    }
    // 최상위 쌍 목록: 상대가 이름으로 와도 이름 행으로 resolve해 양쪽에 기록한다.
    const resolve = (endpoint) => {
      const k = String(endpoint ?? "").trim();
      if (!k) return null;
      return byId.get(k) || findByName(k) || put(k, /^[\w-]{8,}$/.test(k) ? {} : { name: k }, true);
    };
    const applyPair = (a, b, state) => {
      const ra = resolve(a);
      const rb = resolve(b);
      if (!ra || !rb || ra === rb) return;
      for (const [row, other] of [[ra, rb], [rb, ra]]) {
        const conn = new Set((Array.isArray(row.connections) ? row.connections : []).map(String));
        const inv = new Set((Array.isArray(row.invites) ? row.invites : []).map(String));
        if (state === "invited" && !conn.has(String(other.id))) inv.add(String(other.id));
        else { conn.add(String(other.id)); inv.delete(String(other.id)); }
        row.connections = [...conn];
        row.invites = [...inv];
      }
    };
    for (const coll of topPairs) {
      const fallback = coll === root?.invites ? "invited" : "connected";
      if (Array.isArray(coll)) {
        for (const item of coll) {
          if (Array.isArray(item)) applyPair(item[0], item[1], stateOf(item[2]) || fallback);
          else if (item && typeof item === "object") {
            applyPair(
              item.a ?? item.from ?? item.id ?? item.sourceId ?? item.name,
              item.b ?? item.to ?? item.otherId ?? item.other_id ?? item.peerId ?? item.targetId ?? item.otherName,
              stateOf(item.state ?? item.status ?? item.connected ?? item.invited) || fallback);
          }
        }
      } else if (coll && typeof coll === "object") {
        for (const [a, v] of Object.entries(coll)) {
          for (const [b, state] of relationEntries(v, fallback)) applyPair(a, b, state);
        }
      }
    }
    // 이름 없는 중복 행(경로가 어긋난 동안 저장된 사용량 행 등)과 자리표시 중복은
    // ID가 같거나 앞부분이 같은 실제 이름 행에 합쳐 여덟 행으로 복구한다.
    for (const row of [...byId.values()]) {
      const rid = String(row.id);
      const name = String(row.name || "").trim();
      let target = null;
      if (rid.startsWith("__missing__:")) {
        target = [...byId.values()].find((r) => r !== row && !String(r.id).startsWith("__missing__:") && String(r.name || "").trim() === name && name) || null;
      } else if (!name) {
        const cands = [...byId.values()].filter((r) => {
          if (r === row || !String(r.name || "").trim() || String(r.id).startsWith("__missing__:")) return false;
          const a = rid.split("#")[0];
          const b = String(r.id).split("#")[0];
          return a === b || (Math.min(a.length, b.length) >= 8 && (a.startsWith(b) || b.startsWith(a)));
        });
        if (cands.length === 1) target = cands[0];
      }
      if (!target) continue;
      for (const [k, v] of Object.entries(row)) {
        if (k === "id" || v === "" || v === null || v === undefined || (Array.isArray(v) && !v.length)) continue;
        if ((k === "connections" || k === "invites") && Array.isArray(v)) {
          target[k] = [...new Set([...(Array.isArray(target[k]) ? target[k] : []), ...v].map(String))];
        } else if (target[k] === "" || target[k] === null || target[k] === undefined) target[k] = v;
      }
      byId.delete(rid);
      for (const r of byId.values()) {
        for (const field of ["connections", "invites"]) {
          if (Array.isArray(r[field])) r[field] = [...new Set(r[field].map((x) => (String(x) === rid ? String(target.id) : String(x))))].filter((x) => x !== String(r.id));
        }
      }
    }
    // 등록된 ID 1~8만 표에 남기고 미등록·자리표시 행은 자동으로 지운다.
    for (const row of [...byId.values()]) {
      if (!/^[1-8]$/.test(String(row.id))) byId.delete(String(row.id));
    }
    for (const row of byId.values()) {
      if (row.displayOrder === undefined || row.displayOrder === null || row.displayOrder === "") row.displayOrder = Number(row.id) || 0;
    }
    // 관계 상대가 이름으로 기록됐으면 실제 ID로 바꿔 색 판정이 어긋나지 않게 한다.
    for (const row of byId.values()) {
      for (const field of ["connections", "invites"]) {
        if (!Array.isArray(row[field])) continue;
        row[field] = [...new Set(row[field].map((other) => {
          const hit = byId.get(String(other)) || findByName(other);
          return hit ? String(hit.id) : String(other);
        }).filter((other) => other !== String(row.id)))];
      }
      if (Array.isArray(row.connections) && Array.isArray(row.invites)) {
        row.invites = row.invites.filter((other) => !row.connections.includes(other));
      }
    }
    return [...byId.values()];
  }
  sharedWindow.__museToolsMergeNamesUsageRows = mergeNamesUsageRows;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!["muse-tools-usage-names-get", "muse-tools-usage-names-post", "muse-tools-usage-delete-post", "muse-tools-connections-post", "muse-tools-invites-post", "muse-tools-order-post", "muse-tools-version-post"].includes(message?.type)) return false;
  (async () => {
    const cfg0 = await chrome.storage.local.get({ museToolsUsageServer: "" }).catch(() => ({}));
    const bases = (Array.isArray(message.bases) && message.bases.length ? message.bases
      : [normalizeUsageServer(cfg0?.museToolsUsageServer) || DEFAULT_USAGE_SERVER])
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
        const headers = await windowTokenHeaders({ "Content-Type": "application/json" });
        let res;
        try {
          res = message.type.endsWith("-get")
            ? await fetch(base + "/usage", { method: "GET", cache: "no-store", headers, signal: controller.signal })
            : message.type === "muse-tools-usage-delete-post"
              ? await fetch(base + "/usage/delete", { method: "POST", headers, body: JSON.stringify({ id: message.id || "" }), signal: controller.signal })
                : message.type === "muse-tools-connections-post"
                  ? await fetch(base + "/connections", { method: "POST", headers, body: JSON.stringify({ id: message.id || "", otherId: message.otherId || "", connected: message.connected !== false }), signal: controller.signal })
                  : message.type === "muse-tools-invites-post"
                    ? await fetch(base + "/invites", { method: "POST", headers, body: JSON.stringify({ id: message.id || "", otherId: message.otherId || "", invited: message.invited !== false }), signal: controller.signal })
                    : message.type === "muse-tools-version-post"
                      ? await fetch(base + "/version", { method: "POST", headers, body: JSON.stringify({ id: message.id || "", version: message.version || "", installedVersion: message.installedVersion || "", status: message.status || null, at: new Date().toISOString() }), signal: controller.signal })
                    : message.type === "muse-tools-order-post"
                      ? await fetch(base + "/order", { method: "POST", headers, body: JSON.stringify(message.orders && typeof message.orders === "object" ? { orders: message.orders } : { id: message.id || "", displayOrder: message.displayOrder ?? null }), signal: controller.signal })
                  : await fetch(base + "/names", { method: "POST", headers, body: JSON.stringify(message.names || {}), signal: controller.signal });
        } finally { clearTimeout(timer); }
        if (!res.ok) { failReason = "http"; failDetail = res.errorText || `HTTP ${res.status} ${res.error || res.statusText || ""} finalUrl=${res.finalUrl || res.url || ""}`.trim(); continue; }
        let data = null;
        if (message.type.endsWith("-get")) {
          const text = await res.text();
          try { data = text ? JSON.parse(text) : null; }
          catch (e) { failReason = "parse"; failDetail = `${e?.message || e} / 응답 앞부분: ${text.slice(0, 80)}`; continue; }
          const rows = mergeNamesUsageRows(data?.data && typeof data.data === "object" && data.usage === undefined && data.names === undefined ? data.data : data);
          if (data && typeof data === "object" && !Array.isArray(data)) data.usage = rows;
          const count = rows.length;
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
        if (e?.kind === "GM_TIMEOUT" || e?.name === "AbortError") { failReason = "timeout"; failDetail = e?.message || "5초 안에 응답 없음"; }
        else { failReason = "connection"; failDetail = e?.message || `${e?.name || "Error"}: ${e}`; }
      }
    }
    sendResponse({ ok: false, reason: failReason, detail: failDetail });
  })();
  return true;
});

// 쌍 연결 명령 전달: 초대 링크는 일회성이라 표에 등록하지 않고, 명령을 받은
// 창이 새로 복사한 링크를 상대 창에 바로 던지는 데만 쓴다. 링크 값은
// 기록·저장하지 않는다.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const routes = {
    "muse-tools-pair-command-post": ["POST", "/pair-command",
      () => ({ fromId: message.fromId || "", toId: message.toId || "" })],
    "muse-tools-pair-poll-get": ["GET",
      "/pair-command?id=" + encodeURIComponent(message.id || ""), null],
    "muse-tools-pair-link-post": ["POST", "/pair-link",
      () => ({ commandId: message.commandId || "", fromId: message.fromId || "", link: message.link || "" })],
    "muse-tools-pair-consume-post": ["POST", "/pair-command/consume",
      () => ({ commandId: message.commandId || "", toId: message.toId || "" })],
    "muse-tools-pair-result-post": ["POST", "/pair-command/result",
      () => ({ commandId: message.commandId || "", id: message.id || "",
               ok: message.ok === true, error: String(message.error || "").slice(0, 200) })]
  };
  const route = routes[message?.type];
  if (!route) return false;
  (async () => {
    const cfg0 = await chrome.storage.local.get({ museToolsUsageServer: "" }).catch(() => ({}));
    const bases = (Array.isArray(message.bases) && message.bases.length ? message.bases
      : [normalizeUsageServer(cfg0?.museToolsUsageServer) || DEFAULT_USAGE_SERVER])
      .map((b) => normalizeUsageServer(b));
    let failReason = "connection";
    let failDetail = "";
    for (const base of bases) {
      try {
        let permitted = true;
        try { permitted = await chrome.permissions.contains({ origins: [new URL(base).origin + "/*"] }); }
        catch (e) { permitted = false; failDetail = e?.message || String(e); }
        if (!permitted) { failReason = "permission"; continue; }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        let res;
        try {
          res = route[0] === "GET"
            ? await fetch(base + route[1], { method: "GET", cache: "no-store", headers: await windowTokenHeaders(), signal: controller.signal })
            : await fetch(base + route[1], { method: "POST",
                headers: await windowTokenHeaders({ "Content-Type": "application/json" }),
                body: JSON.stringify(route[2]()), signal: controller.signal });
        } finally { clearTimeout(timer); }
        const text = await res.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        // 서버가 답한 경우(거부 포함)는 다른 주소로 다시 보내지 않는다.
        // 같은 링크·같은 명령을 재시도하지 않기 위해서다.
        sendResponse({ ok: Boolean(res.ok && data?.ok), status: res.status,
                       base, data, error: data?.error || res.error || "",
                       finalUrl: res.finalUrl || res.url || "", errorText: res.errorText || "" });
        return;
      } catch (e) {
        failReason = e?.kind === "GM_TIMEOUT" || e?.name === "AbortError" ? "timeout" : "connection";
        failDetail = e?.message || `${e?.name || "Error"}: ${e}`;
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

  }

  // ===== 확장본 원문: muse-approvals.js =====
  {
(() => {
  const safeStorageGet = (...args) => { const cb = typeof args.at(-1) === "function"; try { const r = chrome.storage.local.get(...args); if (r && typeof r.catch === "function") return cb ? r.catch(() => undefined) : r; return r; } catch (e) { return cb ? undefined : Promise.reject(e); } };
  const safeStorageSet = (...args) => { try { const r = chrome.storage.local.set(...args); if (r && typeof r.catch === "function") return r.catch(() => undefined); return r; } catch { return Promise.resolve(); } };
  const safeOnChanged = (fn) => { try { chrome.storage.onChanged.addListener(fn); } catch {} };
  if (sharedWindow.__museToolsAutoAccept) return;
  sharedWindow.__museToolsAutoAccept = true;

  // 비활성 창에서도 검토 버튼이 나타나게 페이지가 활성 상태로 보이게 한다.
  // 페이지 쪽(MAIN world)에도 같은 설정을 넣어 달라고 뒷단에 알리고,
  // 이쪽 문서에도 바로 적용한다.
  try {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.hasFocus = () => true;
  } catch {}
  try { chrome.runtime.sendMessage({ type: "muse-tools-keep-page-active" }).catch(() => {}); } catch {}

  // 승인·파일을 나누지 않는다. 자동 수락 토글 하나만 있고,
  // 검토 표시 버튼, 사이트 항상 허용(펼침 포함), 허용 표시 버튼,
  // 텍스트 폴백, 사이드바 닫기 버튼 순으로 누른다.
  // 승인 선택지 자동 선택은 별도 토글(기본 켜짐)이 켜진 경우에만 동작한다.
  let enabled = false;
  let optionAutoSelect = false;
  // 초대장 승인 자동 허용은 기본 켜짐이다. 등록 목록에 있는 상대만 수락한다.
  let inviteAutoAccept = true;
  let registeredDirectory = [];
  let selfIdForInvite = "";
  let returnToWorkRoomUntil = 0;
  let returnToWorkRoomClicked = false;
  let settingsLoaded = false;
  let globalPaused = false;
  let history = [];
  const clickedButtons = new WeakSet();
  const clickedOptionGroups = new WeakSet();

  const clean = (value) => (value || "").replace(/\s+/g, " ").trim();
  const isVisible = (element) => Boolean(element.getClientRects().length)
    && getComputedStyle(element).visibility !== "hidden"
    && getComputedStyle(element).display !== "none";
  const labelOf = (element) => clean(element.innerText || element.textContent
    || element.getAttribute("aria-label") || element.title || "");

  function record(summary) {
    history = [...history, { at: Date.now(), text: summary }].slice(-30);
    safeStorageSet({ museToolsApprovalHistory: history });
  }

  // 검토를 열어 허용을 누른 흐름에서만 사이드바를 닫는다.
  // 사용자가 직접 연 사이드바는 닫지 않는다.
  let closePending = false;
  let closeAttempted = false;
  let primaryClickedInFlow = false;
  let closePendingUntil = 0;

  function findButtons(selector) {
    return [...document.querySelectorAll(selector)]
      .filter((button) => !button.closest("#muse-tools-settings-panel,#muse-tools-settings-button,#muse-tools-usage-circle,#mainmuse-nudge-panel"))
      .filter(isVisible)
      .filter((button) => !button.disabled && button.getAttribute("aria-disabled") !== "true");
  }

  function clickOnce(button, summary) {
    if (clickedButtons.has(button) || button.dataset.museToolsAutoAccepted === "1") return false;
    // 누르기 전에 표시해 같은 버튼을 반복해서 누르지 않는다.
    clickedButtons.add(button);
    button.dataset.museToolsAutoAccepted = "1";
    sharedWindow.__museToolsPriorityAt = Date.now();
    record(summary);
    try { button.click(); } catch {}
    sharedWindow.__museToolsPriorityAt = Date.now();
    return true;
  }

  const SITE_ALWAYS_RE = /^(이 사이트에 대해 허용|이 사이트 항상 허용|사이트 항상 허용|항상 허용|always allow( for this site)?|allow for this site)$/i;
  const FALLBACK_RES = [/^(이 작업에 대해 허용|allow for this task)$/i, /^(한 번만 허용|allow once)$/i, /^(허용|allow)$/i];
  const DENY_RE = /^(거부|거절|취소|decline|reject|deny|cancel)$/i;
  const OPTION_ALLOW_RE = /^허용$/;
  const OPTION_DENY_RE = /^거부$/;
  const OPTION_DANGER_RE = /삭제|결제|구매|공유|발송|전송|송금|이체|delete|payment|pay|purchase|share|send|transfer/i;
  const CLICKABLE = "button,[role='button'],[role='menuitem']";

  // 같은 카드 안인지: 거부 짝 버튼이 있거나 대화상자 안이면 승인 카드로 본다.
  function inApprovalCard(button) {
    let node = button.parentElement;
    for (let depth = 0; node && depth < 6; depth += 1, node = node.parentElement) {
      if (node.getAttribute?.("role") === "dialog" || node.getAttribute?.("role") === "alertdialog") return true;
      const peers = [...node.querySelectorAll(CLICKABLE)];
      if (peers.some((peer) => peer !== button && DENY_RE.test(labelOf(peer)))) return true;
    }
    return false;
  }

  // 항상 허용이 접혀 있는 경우: 허용 버튼과 같은 카드 안의 펼침 버튼을 찾는다.
  // 메뉴 팝업 표시가 있거나, 허용 버튼 바로 옆의 화살표 버튼만 대상으로 한다.
  function findExpandButton(anchorButtons) {
    for (const anchor of anchorButtons) {
      // 같은 부모 안의 옆 버튼(분할 버튼 화살표)
      const siblings = anchor.parentElement
        ? [...anchor.parentElement.querySelectorAll(CLICKABLE)] : [];
      for (const cand of siblings) {
        if (cand === anchor || clickedButtons.has(cand) || !isVisible(cand) || cand.disabled) continue;
        const label = labelOf(cand);
        const popup = cand.getAttribute("aria-haspopup");
        const expanded = cand.getAttribute("aria-expanded");
        if ((popup === "menu" || popup === "listbox" || expanded === "false")
          && !DENY_RE.test(label) && !SITE_ALWAYS_RE.test(label)) return cand;
        if (!label && cand.querySelector?.("svg")) return cand;
      }
      // 카드 안의 메뉴 펼침 버튼(더보기·옵션 등)
      let node = anchor.parentElement;
      for (let depth = 0; node && depth < 4; depth += 1, node = node.parentElement) {
        const cands = [...node.querySelectorAll(CLICKABLE)]
          .filter((cand) => cand !== anchor && !clickedButtons.has(cand) && isVisible(cand) && !cand.disabled)
          .filter((cand) => {
            const popup = cand.getAttribute("aria-haspopup");
            const label = labelOf(cand);
            return (popup === "menu" || popup === "listbox")
              && /허용|옵션|더보기|펼치기|more|options/i.test(label || cand.getAttribute("aria-label") || "");
          });
        if (cands.length) return cands[0];
      }
    }
    return null;
  }

  function clickApproval(button, summary) {
    if (!clickOnce(button, summary)) return false;
    closePending = true;
    closeAttempted = false;
    primaryClickedInFlow = true;
    closePendingUntil = Date.now() + 30000;
    return true;
  }

  // 승인 선택지 자동 선택(1.128 사양): 가장 최근 assistant 메시지의
  // [승인] 제목 선택지만, 허용/거부 2개일 때, 위험 단어가 없을 때만 허용을 누른다.
  function isAssistantNode(node) {
    if (!node || node === document.body || node === document.documentElement) return false;
    const role = clean([node.getAttribute?.("data-message-author-role"),
      node.getAttribute?.("data-message-role"), node.getAttribute?.("data-role")].join(" "));
    if (/^(assistant|ai|model)$/i.test(role)) return true;
    const label = [node.getAttribute?.("aria-label"), node.getAttribute?.("data-testid")].join(" ");
    if (/(assistant|어시스턴트 메시지|뮤즈 답변|AI 답변)/i.test(label)) return true;
    const classId = `${typeof node.className === "string" ? node.className : ""} ${node.id || ""}`;
    return /(^|[-_\s])assistant([-_\s]|$)/i.test(classId);
  }

  function latestAssistantMessage() {
    const candidates = [...document.querySelectorAll(
      "[data-message-author-role],[data-message-role],[data-role],[aria-label],[data-testid],[class*='assistant' i],[id*='assistant' i]")]
      .filter((node) => !node.closest?.("#muse-tools-settings-panel,#muse-tools-settings-button,#muse-tools-usage-circle,#mainmuse-nudge-panel"))
      .filter(isAssistantNode)
      .filter(isVisible);
    const messages = candidates.filter((node) => !candidates.some((parent) => parent !== node && parent.contains(node)));
    return messages.length ? messages[messages.length - 1] : null;
  }

  // 메시지 안 선택지 버튼은 텍스트 폴백으로 누르지 않는다.
  // 승인 선택지는 위 scanOptions의 조건을 모두 만족할 때만 누른다.
  function isInMessage(button) {
    let node = button.parentElement;
    while (node && node !== document.body) {
      if (isAssistantNode(node)) return true;
      if (node.getAttribute?.("data-message-author-role")
        || node.getAttribute?.("data-message-role")
        || node.getAttribute?.("data-role")) return true;
      node = node.parentElement;
    }
    return false;
  }

  function approvalTitleOf(message) {
    const text = message.innerText || message.textContent || "";
    const line = text.split("\n").map((value) => value.trim())
      .find((value) => value.startsWith("[승인]"));
    if (line) return line;
    const titled = [...message.querySelectorAll("*")]
      .filter((node) => !node.querySelector?.(CLICKABLE))
      .map((node) => clean(node.innerText || node.textContent || ""))
      .find((value) => value.startsWith("[승인]"));
    return titled || "";
  }


  // ---- 초대장 승인 자동 허용 ----
  // 버튼을 먼저 분석한다: 초대 맥락 + 등록 목록 상대 이름 + 수락 계열 버튼이
  // 모두 있을 때만 누른다. 완료·닫기·취소·거절 버튼은 절대 누르지 않고,
  // 이미 연결된 쌍과 등록 목록에 없는 상대는 건너뛴다.
  // 초대 링크 자체는 기록·표시에 남기지 않는다.
  const INVITE_CONTEXT_RE = /초대|연결 요청|함께하기|invite|invitation|connect request/i;
  const INVITE_ACCEPT_RE = /^(수락|연결|연결하기|허용|accept|connect|join|참여|참여하기)$/i;
  const INVITE_NEVER_RE = /^(완료|닫기|취소|거절|거부|나중에|done|close|cancel|decline|reject)$/i;
  function inviteCardOf(button) {
    let node = button.parentElement;
    for (let depth = 0; node && depth < 8; depth += 1, node = node.parentElement) {
      const text = clean(node.innerText || node.textContent || "");
      if (text.length > 1200) continue;
      if (INVITE_CONTEXT_RE.test(text)) return { node, text };
      if (node.getAttribute?.("role") === "dialog" || node.getAttribute?.("role") === "alertdialog") return { node, text };
    }
    return null;
  }
  function returnToWorkRoom() {
    if (!returnToWorkRoomUntil || returnToWorkRoomClicked) return false;
    if (Date.now() > returnToWorkRoomUntil) { returnToWorkRoomUntil = 0; return false; }
    const wanted = ["AI 개발", "AI개발"].map(clean).filter(Boolean);
    const candidates = findButtons("button,a,[role='button'],[role='option'],[role='menuitem']")
      .filter((node) => !node.matches?.('[data-testid="hatch-chat-switcher-trigger"],#hatch-chat-switcher-trigger,.hatch-chat-switcher-trigger'));
    const target = candidates.find((node) => wanted.includes(clean(labelOf(node).split("\n")[0])));
    if (!target) return false;
    returnToWorkRoomClicked = true;
    returnToWorkRoomUntil = 0;
    try { target.click(); } catch {}
    record("초대 수락 뒤 작업 방으로 복귀");
    return true;
  }
  const inviteLauncherClickedAt = {};
  let directoryFetchedAt = 0;
  function refreshRegisteredDirectory(force) {
    if (!force && Date.now() - directoryFetchedAt < 30000) return Promise.resolve();
    directoryFetchedAt = Date.now();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      (async () => {
        try {
          const res = await chrome.runtime.sendMessage({ type: "muse-tools-usage-names-get", bases: ["https://center.tailf3bf7b.ts.net"] });
          const rows = res?.data?.usage;
          if (res?.ok && Array.isArray(rows)) {
            // 초대 링크는 일회성이라 등록 목록에 담지 않는다.
            registeredDirectory = rows.map((row) => ({
              id: String(row.id || ""), name: String(row.name || ""),
              connections: Array.isArray(row.connections) ? row.connections.map(String) : [],
              invites: Array.isArray(row.invites) ? row.invites.map(String) : []
            })).filter((row) => row.id);
            safeStorageSet({ museToolsRegisteredDirectory: registeredDirectory });
          }
        } catch {}
        finish();
      })();
      setTimeout(finish, 6000);
    });
  }

  function scanInvites() {
    if (!inviteAutoAccept || globalPaused || pairBusy) return false;
    refreshRegisteredDirectory();
    if (!selfIdForInvite && registeredDirectory.length) {
      // 설정을 열지 않은 창에서도 아바타 이름을 서버 등록 목록과 맞춰 자기 ID를 정한다.
      const avatarName = clean(document.querySelector("[data-hatch-avatar-interaction][aria-label]")?.getAttribute("aria-label") || "");
      const mine = registeredDirectory.find((row) => row.name === avatarName
        || String(row.name).replace(/사원$/, "") === avatarName.replace(/사원$/, ""));
      if (mine) {
        selfIdForInvite = String(mine.id);
        safeStorageSet({ museToolsSelfId: selfIdForInvite, museToolsSelfName: avatarName });
      }
    }
    const selfId0 = selfIdForInvite;
    if (!selfId0) return false; // 이름 선택 전에는 초대 자동 수락을 하지 않는다
    // 만료·이미 사용된 초대 화면에서는 어떤 버튼도 누르지 않는다.
    // 문구가 초대라는 말 없이 나와도 잡히게 만료·사용됨·유효하지 않음을 본다.
    if (/(만료|이미 사용|사용된 링크|유효하지 않)/.test(clean(document.body?.innerText || ""))) return false;
    // 연결된 친구 목록이 보이면 실제 연결 상태로 서버 표를 맞춘다.
    const strip = document.querySelector('[data-testid="connections-people-strip"]');
    if (!strip && registeredDirectory.length && Date.now() - (sharedWindow.__museToolsConnFetchAt || 0) > 60000) {
      sharedWindow.__museToolsConnFetchAt = Date.now();
      fetch("/connections", { credentials: "include" }).then((r) => r.text()).then((html) => {
        const doc = new DOMParser().parseFromString(html, "text/html");
        const fetched = doc.querySelector('[data-testid="connections-people-strip"]');
        if (fetched) sharedWindow.__museToolsConnTitles = [...fetched.querySelectorAll('[data-testid="connections-person"] [title]')]
          .map((el) => clean(el.getAttribute("title") || "")).filter(Boolean);
      }).catch(() => {});
    }
    const connTitles = strip
      ? [...strip.querySelectorAll('[data-testid="connections-person"] [title]')].map((el) => clean(el.getAttribute("title") || "")).filter(Boolean)
      : (sharedWindow.__museToolsConnTitles || null);
    if (connTitles && registeredDirectory.length) {
      const titles = connTitles;
      const selfRow = registeredDirectory.find((row) => String(row.id) === String(selfId0));
      for (const row of registeredDirectory) {
        if (String(row.id) === String(selfId0)) continue;
        const base = String(row.name || "").replace(/사원$/, "");
        const present = titles.some((t) => t === row.name || t === base
          || (t.endsWith("사원") && base && t[0] === base[0]));
        const recorded = (selfRow?.connections || []).map(String).includes(String(row.id))
          || (row.connections || []).map(String).includes(String(selfId0));
        if (present !== recorded) {
          chrome.runtime.sendMessage({ type: "muse-tools-connections-post",
            bases: ["https://center.tailf3bf7b.ts.net"], id: selfId0, otherId: row.id, connected: present });
          if (selfRow) selfRow.connections = present
            ? [...new Set([...(selfRow.connections || []), String(row.id)])]
            : (selfRow.connections || []).filter((x) => String(x) !== String(row.id));
        }
      }
    }
    const selfRow0 = registeredDirectory.find((row) => String(row.id) === String(selfId0));
    // 연결 추가 창의 링크 복사와 파란 연결 링크 공유 버튼은 명시적 쌍 연결
    // 명령 실행 안에서만 누른다. 초대 링크는 일회성이라 자동으로 복사해
    // 서버 표에 등록하지 않는다.
    // 초대 링크가 없어도 연결 화면을 자동으로 열지 않는다.
    // 뒤로 가기를 해도 네트워크 화면으로 되돌아오는 원인이 된다.
    // 이미 전부 연결됐으면 초대 설정·검토 버튼도 누르지 않는다.
    if (selfRow0 && registeredDirectory.filter((row) => String(row.id) !== String(selfId0))
      .every((row) => (selfRow0.connections || []).map(String).includes(String(row.id))
        || (row.connections || []).map(String).includes(String(selfId0)))) return false;
    // 만료·이미 사용된 초대는 다시 누르지 않는다. 화면 문구가
    // "링크가 만료되었습니다", "이미 사용된 링크입니다"처럼 초대라는
    // 말 없이 나와도 잡히게, 초대·링크와 만료·사용됨이 가까이 있는
    // 경우를 모두 본다.
    if (/(초대|링크|연결 요청)[^]{0,60}(만료|이미 사용|사용됨|유효하지 않)|(만료된|이미 사용된|유효하지 않은)\s*(초대|링크)/.test(clean(document.body?.innerText || ""))) return false;
    // 초대 설정·연결 요청 검토 버튼(분석된 표시)을 먼저 눌러 검토 화면을 연다.
    // 같은 이름 버튼은 60초에 한 번만 눌러 화면이 반복해서 열리지 않게 한다.
    for (const button of findButtons(CLICKABLE)) {
      const title = clean(button.title || button.getAttribute?.("aria-label") || "");
      if (/초대/.test(title) && Date.now() - (inviteLauncherClickedAt["html:" + title] || 0) >= 60000) {
        inviteLauncherClickedAt["html:" + title] = Date.now();
        const html = String(button.outerHTML || "").replace(/href="[^"]*"/g, 'href=""').slice(0, 1500);
        record(`초대 버튼 HTML: ${html}`);
        try {
          chrome.runtime.sendMessage({ type: "muse-tools-approval-card-stuck-report",
            label: `초대 버튼 HTML ${html}`, roomId: location.pathname, cardVisibleMs: 0, reloadCount: 0,
            at: new Date().toISOString() });
        } catch {}
      }
      // 연결 요청 검토와 Set up invitation 카드 버튼을 누른다.
      if (!/^(연결 요청 검토|Set up invitation|초대 설정)$/.test(title)) continue;
      if (button.dataset?.pelClick !== "chat_pairing_launcher_click") continue; // HTML 표시 형식만
      if (/^(Set up invitation|초대 설정)$/.test(title)
        && !button.closest('[data-testid="hatch-pairing-launcher-card"]')) continue;
      if (Date.now() - (inviteLauncherClickedAt[title] || 0) < 60000) continue;
      inviteLauncherClickedAt[title] = Date.now();
      if (clickOnce(button, `초대장 승인 자동 허용: ${title}`)) return true;
    }
    // 초대 링크를 연 쪽 화면의 완료 버튼도 자동으로 누른다.
    const safetyDone = document.querySelector('[data-testid="trusted-network-safety-code-actions"] button');
    if (safetyDone && clean(labelOf(safetyDone)) === "완료") {
      const pageText = clean(document.body?.innerText || "");
      const counterpart0 = registeredDirectory.find((row) => String(row.id) !== String(selfId0)
        && row.name && pageText.includes(String(row.name)));
      if (counterpart0 && /기다리는 중|연결/.test(pageText)
        && clickOnce(safetyDone, `초대 완료 자동 클릭: ${counterpart0.name}`)) {
        setTimeout(() => history.back(), 800);
        return true;
      }
    }
    // 연결이 끝난 Muse 네트워크 화면에서는 뒤로 가기를 한 번 한다.
    // 같은 화면에서 반복하지 않게 주소별로 한 번만 한다.
    if (/connections|network/.test(location.pathname)) {
      const pageText2 = clean(document.body?.innerText || "");
      const doneCounterpart = registeredDirectory.find((row) => String(row.id) !== String(selfId0)
        && row.name && pageText2.includes(String(row.name)));
      const backKey = "museToolsInviteBack:" + location.pathname;
      if (doneCounterpart && /연결됐|연결 완료|연결됨|connected/i.test(pageText2)
        && !sessionStorage.getItem(backKey)) {
        sessionStorage.setItem(backKey, "1");
        setTimeout(() => history.back(), 800);
        return true;
      }
    }
    // 네트워크 활동의 검토 버튼: aria-label이 "상대이름님의 초대 검토"다.
    const reviewAliases = {};
    for (const button of findButtons(CLICKABLE)) {
      const m = clean(button.getAttribute?.("aria-label") || "").match(/^(.+?)님의 초대 검토$/);
      if (!m || labelOf(button) !== "검토") continue;
      const reviewName = reviewAliases[m[1]] || m[1];
      const counterpart1 = registeredDirectory.find((row) => String(row.id) !== String(selfId0)
        && row.name === reviewName);
      if (!counterpart1) continue;
      const key = `검토:${counterpart1.id}`;
      if (Date.now() - (inviteLauncherClickedAt[key] || 0) < 60000) continue;
      inviteLauncherClickedAt[key] = Date.now();
      if (clickOnce(button, `초대 검토 자동 클릭: ${counterpart1.name}`)) return true;
    }
    const selfId = selfIdForInvite;
    const selfRow = registeredDirectory.find((row) => String(row.id) === String(selfId));
    const connectedIds = new Set((selfRow?.connections || []).map(String));
    const buttons = findButtons(CLICKABLE)
      .filter((button) => button.dataset?.pelClick === "settings_trusted_network_accept_invitation_click"
        && labelOf(button) === "수락");
    for (const button of buttons) {
      const card = inviteCardOf(button);
      const analyzedAccept = button.dataset?.pelClick === "settings_trusted_network_accept_invitation_click"
        && labelOf(button) === "수락";
      if (!analyzedAccept && (!card || !INVITE_CONTEXT_RE.test(card.text))) continue;
      const cardText = card?.text || clean(document.body?.innerText || "");
      // 등록 목록만 수락: 카드 글에 등록된 이름이 있어야 한다.
      // 초대 링크는 일회성이라 등록해 두지 않으므로 이름·연결 기록으로만 가린다.
      const headingName = (clean(document.body?.innerText || "").match(/([가-힣A-Za-z ]+?)님과 연결/) || [])[1]?.trim();
      const counterpart = registeredDirectory.find((row) => String(row.id) !== String(selfId)
        && row.name === headingName)
        || registeredDirectory.find((row) => String(row.id) !== String(selfId)
        && row.name && cardText.includes(String(row.name))
        && !connectedIds.has(String(row.id)));
      if (!counterpart && !analyzedAccept) continue;
      // 이미 연결된 쌍은 건너뛴다. 서버 기록과 화면의 네트워크 목록을 같이 본다.
      const networkListed = [...document.querySelectorAll('[data-testid*="pairing"],[data-testid*="connection"],[data-testid*="network"]')]
        .some((node) => { const t = clean(node.innerText || node.textContent || ""); return counterpart && t.includes(String(counterpart.name)) && /연결됨|connected/i.test(t); });
      if (counterpart && (connectedIds.has(String(counterpart.id)) || networkListed
        || (counterpart.connections || []).map(String).includes(String(selfId)))) continue;
      if (!clickOnce(button, `초대장 승인 자동 허용: ${counterpart?.name || headingName || ""}`)) continue;
      // 연결 쌍을 서버에 남긴다. 링크는 보내지 않는다.
      if (!counterpart) return true;
      try {
        const sent = chrome.runtime.sendMessage({
          type: "muse-tools-connections-post",
          bases: ["https://center.tailf3bf7b.ts.net"],
          id: selfId,
          otherId: String(counterpart.id),
          connected: true
        });
        if (sent && typeof sent.catch === "function") sent.catch(() => {});
      } catch {}
      counterpart.connections = [...new Set([...(counterpart.connections || []), selfId])];
      if (selfRow) selfRow.connections = [...new Set([...(selfRow.connections || []), String(counterpart.id)])];
      return true;
    }

    return false;
  }

  // ---- 쌍 연결 명령 ----
  // 초대 링크는 일회성이라 표에 등록해 두지 않는다. 한 쌍만 진행하고,
  // 이미 연결된 쌍은 제외한다. 명령을 받은 창이 자기 초대 링크를 새로
  // 복사해 상대방 창에 바로 던지고, 상대방 창이 그 링크를 열어 수락한다.
  // 링크 값은 채팅·기록·저장소에 남기지 않으며, 실패하면 즉시 중단하고
  // 같은 링크를 다시 시도하지 않는다.
  // 연결 추가 창 형태는 확정된 다섯 단계를 그대로 따른다.
  //   1 연결 추가 창에서 링크 복사 버튼만 누른다(Instagram·WhatsApp 금지).
  //   2 "초대 링크가 복사되었습니다" 알림과 클립보드 muse.ai/p/ 형식을 확인한다.
  //   3 복사한 링크를 상대방 창에 바로 던진다.
  //   4 Esc 키를 눌러 네트워크 화면으로 나온다.
  //   5 네트워크 화면에서 뒤로가기를 한 번 해 채팅 방으로 돌아온다.
  // 파란 "연결 링크 공유" 버튼 형태는 한 번 누르면 바로 복사되므로
  // 창을 기다리지 않고 곧바로 클립보드를 읽는다.
  // 상대방 창 실행은 연결 요청 검토, 수락, 완료, 뒤로가기 한 번까지만 한다.
  const PAIR_POLL_MS = 3000;
  const PAIR_STATE_KEY = "museToolsPairCommandState";
  const PAIR_LINK_RE = /^https:\/\/muse\.ai\/p\/[^\s]+$/;
  let pairBusy = false;
  let pairHandledCommandId = "";
  let pairPollTimer = null;

  // 자기 ID는 서버 등록 목록의 행 ID다. 방 주소 ID는 쓰지 않는다.
  const pairSelfId = () => String(selfIdForInvite || "");
  async function pairResolveSelfId() {
    if (pairSelfId()) return pairSelfId();
    await refreshRegisteredDirectory(true);
    const avatarName = clean(document.querySelector("[data-hatch-avatar-interaction][aria-label]")?.getAttribute("aria-label") || "");
    const mine = registeredDirectory.find((row) => row.name === avatarName
      || String(row.name).replace(/사원$/, "") === avatarName.replace(/사원$/, ""));
    if (mine) {
      selfIdForInvite = String(mine.id);
      safeStorageSet({ museToolsSelfId: selfIdForInvite, museToolsSelfName: avatarName });
    }
    return pairSelfId();
  }
  const pairSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const pairFail = (stage) => { const e = new Error(stage); e.pairStage = stage; return e; };
  function pairSend(message) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (value) => { if (!done) { done = true; resolve(value || { ok: false }); } };
      try {
        const sent = chrome.runtime.sendMessage(message, finish);
        if (sent && typeof sent.then === "function") sent.then(finish, () => finish({ ok: false }));
      } catch { finish({ ok: false }); }
      setTimeout(() => finish({ ok: false, reason: "timeout" }), 8000);
    });
  }
  async function pairWaitFor(fn, timeoutMs) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const value = fn();
      if (value) return value;
      if (Date.now() >= end) return null;
      await pairSleep(Math.min(250, Math.max(0, end - Date.now())));
    }
  }
  // 확인된 이름표와 정확히 같은 버튼만 찾는다. 이름표가 다른 버튼을
  // 추측으로 누르지 않으며, Instagram·WhatsApp 버튼은 절대 누르지 않는다.
  function pairExactButtons(labels, root) {
    return findButtons(CLICKABLE).filter((button) => {
      if (root && root !== document && !root.contains(button)) return false;
      const names = [labelOf(button), clean(button.getAttribute?.("aria-label") || ""),
        clean(button.title || "")];
      if (names.some((name) => /instagram|whatsapp/i.test(name))) return false;
      return names.some((name) => labels.includes(name));
    });
  }
  function pairOneButton(labels, root) {
    const candidates = pairExactButtons(labels, root);
    return candidates.length === 1 ? candidates[0] : null;
  }
  function pairClick(button, summary) {
    return Boolean(button) && clickOnce(button, summary);
  }
  // 링크 복사 버튼은 aria-label "링크 복사"로만 찾는다.
  function pairCopyButton() {
    const candidates = findButtons(CLICKABLE)
      .filter((button) => clean(button.getAttribute?.("aria-label") || "") === "링크 복사");
    return candidates.length === 1 ? candidates[0] : null;
  }
  // 연결 추가 창은 "일회성 연결 링크 공유" 글과 링크 복사 버튼이 함께 있는 곳이다.
  function pairAddWindow() {
    const button = pairCopyButton();
    if (!button) return null;
    let node = button.parentElement;
    for (let depth = 0; node && depth < 10; depth += 1, node = node.parentElement) {
      const text = clean(node.innerText || node.textContent || "");
      if (text.includes("일회성 연결 링크 공유")) return node;
    }
    return null;
  }
  function pairCopyNoticeVisible() {
    return [...document.querySelectorAll("[role='status'],[role='alert'],div,span,p")]
      .filter((node) => !node.closest?.("#muse-tools-settings-panel,#muse-tools-settings-button,#muse-tools-usage-circle"))
      .some((node) => {
        const text = clean(node.innerText || node.textContent || "");
        return text.length < 200 && text.includes("초대 링크가 복사되었습니다") && isVisible(node);
      });
  }
  async function pairReadClipboard() {
    try { return clean(await navigator.clipboard.readText()); } catch { return ""; }
  }
  // 복사 확인은 알림과 클립보드 muse.ai/p/ 형식 두 가지가 모두 있어야 한다.
  // 누르기 전 클립보드와 같은 값이면 새로 복사된 링크로 보지 않는다.
  async function pairConfirmCopy(watcher, baseline, immediate) {
    let link = immediate || "";
    const end = Date.now() + 8000;
    for (;;) {
      if (!PAIR_LINK_RE.test(link) || link === baseline) link = await pairReadClipboard();
      if (PAIR_LINK_RE.test(link) && link !== baseline && watcher.seen) return link;
      if (Date.now() >= end) return "";
      await pairSleep(200);
    }
  }
  // 4단계: Esc 키를 한 번 눌러 연결 추가 창을 닫고 네트워크 화면으로 나온다.
  // 5단계: 네트워크 화면에서 뒤로가기를 한 번 해 채팅 방으로 돌아온다.
  // [지시 #42] 실패 복귀도 같다: 연결 추가 창에서 실패하면 Esc 후 뒤로가기
  // 한 번, 네트워크 화면에서 실패하면 뒤로가기 한 번으로 채팅에 복귀하고,
  // 복귀를 확인한 뒤에만 실패를 보고한다. 성공·실패 모두 그 화면에 머물지
  // 않는다. 각 키·버튼은 한 번만 누르고, 확인된 표시가 없으면 추측으로
  // 다른 버튼을 누르지 않는다.
  async function pairReturnToChat(ctx) {
    if (ctx.returnedToChat) return;
    if (pairAddWindow() || pairCopyButton()) {
      ctx.enteredNetwork = true;
      if (!ctx.escPressed) {
        ctx.escPressed = true;
        const target = document.activeElement && document.activeElement !== document.body
          ? document.activeElement : document.body;
        for (const type of ["keydown", "keyup"]) {
          target.dispatchEvent(new KeyboardEvent(type, {
            key: "Escape", code: "Escape", keyCode: 27, which: 27,
            bubbles: true, cancelable: true
          }));
        }
        record("쌍 연결: Esc로 네트워크 화면으로 나옴");
      }
      const closed = await pairWaitFor(
        () => (pairAddWindow() || pairCopyButton() ? null : true), 5000);
      if (!closed) throw pairFail("Esc 뒤에도 연결 추가 창이 닫히지 않음");
    }
    const onNetwork = ctx.enteredNetwork || /connections|network/.test(location.pathname);
    if (!onNetwork && !pairOneButton(["뒤로가기", "뒤로 가기"])) {
      ctx.returnedToChat = true; // 네트워크·연결 추가 화면 표시가 없으면 이미 채팅이다
      return;
    }
    if (ctx.backClicked) { ctx.returnedToChat = true; return; }
    const back = await pairWaitFor(() => pairOneButton(["뒤로가기", "뒤로 가기"]), 5000);
    if (!back) throw pairFail("네트워크 화면에서 뒤로가기 버튼을 정확히 하나 찾지 못함");
    if (!pairClick(back, "쌍 연결: 뒤로가기 한 번으로 채팅 방 복귀")) {
      throw pairFail("뒤로가기 버튼을 누르지 못함");
    }
    ctx.backClicked = true;
    const returned = await pairWaitFor(
      () => (!back.isConnected || !isVisible(back) ? true : null), 5000);
    if (!returned) throw pairFail("뒤로가기 뒤 채팅 방으로 돌아오지 않음");
    ctx.enteredNetwork = false;
    ctx.returnedToChat = true;
  }
  function pairCounterpart(cmd, selfId) {
    const otherId = cmd.fromId === selfId ? cmd.toId : cmd.fromId;
    return registeredDirectory.find((row) => String(row.id) === String(otherId)) || null;
  }
  function pairAlreadyConnected(cmd, selfId) {
    const selfRow = registeredDirectory.find((row) => String(row.id) === String(selfId));
    const other = pairCounterpart(cmd, selfId);
    if (!selfRow || !other) return false;
    return (selfRow.connections || []).map(String).includes(String(other.id))
      || (other.connections || []).map(String).includes(String(selfId));
  }
  async function pairReportOk(cmd, selfId) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const res = await pairSend({ type: "muse-tools-pair-result-post",
        commandId: cmd.commandId, id: selfId, ok: true });
      if (res?.ok) return res;
      await pairSleep(1000);
    }
    const e = pairFail("완료 보고를 서버에 전하지 못함");
    e.pairUiDone = true; // 화면 실행은 끝났으므로 실패로 되돌려 보고하지 않는다
    throw e;
  }
  // 검토·수락 버튼은 초대 맥락과 상대 이름이 함께 있을 때만 누른다.
  function pairReviewButton(counterpart) {
    const candidates = findButtons(CLICKABLE).filter((button) => {
      const title = clean(button.title || button.getAttribute?.("aria-label") || "");
      const analyzed = button.dataset?.pelClick === "chat_pairing_launcher_click"
        || button.closest?.('[data-testid="hatch-pairing-launcher-card"]')
        || button.dataset?.pairingAction === "invite";
      if (title !== "연결 요청 검토" && labelOf(button) !== "연결 요청 검토") return false;
      if (analyzed) return true;
      const card = inviteCardOf(button);
      return Boolean(card && counterpart?.name && card.text.includes(String(counterpart.name)));
    });
    return candidates.length === 1 ? candidates[0] : null;
  }
  function pairAcceptButton(counterpart) {
    const candidates = findButtons(CLICKABLE).filter((button) => {
      const marked = button.dataset?.pelClick === "settings_trusted_network_accept_invitation_click";
      if (!marked && labelOf(button) !== "수락") return false;
      if (INVITE_NEVER_RE.test(labelOf(button))) return false;
      const card = inviteCardOf(button);
      return Boolean(card && INVITE_CONTEXT_RE.test(card.text)
        && counterpart?.name && card.text.includes(String(counterpart.name)));
    });
    return candidates.length === 1 ? candidates[0] : null;
  }
  function pairStepButton(labels, counterpart) {
    const candidates = pairExactButtons(labels);
    if (candidates.length === 1) return candidates[0];
    const scoped = candidates.filter((button) => {
      if (button.closest?.("[role='dialog'],[role='alertdialog']")) return true;
      const card = inviteCardOf(button);
      return Boolean(card && counterpart?.name && card.text.includes(String(counterpart.name)));
    });
    return scoped.length === 1 ? scoped[0] : null;
  }
  // 실행은 연결 요청 검토, 수락, 완료, 뒤로가기 한 번까지만 한다.
  // 각 버튼은 한 번만 누르고, 찾지 못하면 즉시 중단한다.
  async function pairAcceptSteps(cmd, counterpart, ctx) {
    const saveCtx = () => {
      if (!ctx.session) return;
      try {
        sessionStorage.setItem(PAIR_STATE_KEY, JSON.stringify({
          commandId: cmd.commandId, fromId: cmd.fromId, toId: cmd.toId,
          clicked: ctx.clicked, at: Date.now()
        }));
      } catch {}
    };
    if (!ctx.clicked.accept) {
      const end = Date.now() + 60000;
      let accepted = false;
      while (Date.now() < end && !accepted) {
        if (!ctx.clicked.review) {
          const review = pairReviewButton(counterpart);
          if (review) {
            if (!pairClick(review, `쌍 연결: 연결 요청 검토 (${counterpart.name})`)) {
              throw pairFail("연결 요청 검토 버튼을 누르지 못함");
            }
            ctx.clicked.review = true;
            saveCtx();
            await pairSleep(500);
            continue;
          }
        }
        const accept = pairAcceptButton(counterpart);
        if (accept) {
          if (!pairClick(accept, `쌍 연결: 수락 (${counterpart.name})`)) {
            throw pairFail("수락 버튼을 누르지 못함");
          }
          ctx.clicked.accept = true;
          saveCtx();
          accepted = true;
          break;
        }
        await pairSleep(250);
      }
      if (!accepted) throw pairFail("수락 버튼을 찾지 못함");
    }
    if (!ctx.clicked.done) {
      const done = await pairWaitFor(() => pairStepButton(["완료"], counterpart), 60000);
      if (!done) throw pairFail("완료 버튼을 찾지 못함");
      if (!pairClick(done, `쌍 연결: 완료 (${counterpart.name})`)) {
        throw pairFail("완료 버튼을 누르지 못함");
      }
      ctx.clicked.done = true;
      saveCtx();
    }
    if (!ctx.clicked.back) {
      const back = await pairWaitFor(
        () => pairStepButton(["뒤로가기", "뒤로 가기"], counterpart), 30000);
      if (!back) throw pairFail("뒤로가기 버튼을 찾지 못함");
      if (!pairClick(back, `쌍 연결: 뒤로가기 한 번 (${counterpart.name})`)) {
        throw pairFail("뒤로가기 버튼을 누르지 못함");
      }
      ctx.clicked.back = true;
      saveCtx();
    }
  }
  // 링크를 던진 창: 상대 수락 카드가 뜨면 검토·수락·완료·뒤로가기로 받고,
  // 상대가 먼저 끝냈고 내 확인 카드가 없으면 그 상태로 완료 보고한다.
  async function pairWaitCounterpartAcceptance(cmd, counterpart, selfId) {
    const end = Date.now() + 240000;
    let acceptorDoneAt = 0;
    let nextPollAt = 0;
    while (Date.now() < end) {
      if (Date.now() >= nextPollAt) {
        nextPollAt = Date.now() + PAIR_POLL_MS;
        const res = await pairSend({ type: "muse-tools-pair-poll-get", id: selfId });
        const current = res?.data?.command;
        if (current?.commandId === cmd.commandId) {
          if (current.state === "done") return;
          if (current.state === "failed") throw pairFail("상대 창에서 쌍 연결 실패");
          if ((current.doneBy || []).includes(cmd.toId) && !acceptorDoneAt) {
            acceptorDoneAt = Date.now();
          }
        }
      }
      if (pairReviewButton(counterpart) || pairAcceptButton(counterpart)) {
        await pairAcceptSteps(cmd, counterpart,
          { session: false, clicked: { review: false, accept: false, done: false, back: false } });
        await pairReportOk(cmd, selfId);
        return;
      }
      if (acceptorDoneAt && Date.now() - acceptorDoneAt > 45000) {
        record(`쌍 연결: 상대 수락 완료, 내 확인 카드 없음 (${counterpart.name})`);
        await pairReportOk(cmd, selfId);
        return;
      }
      await pairSleep(250);
    }
    throw pairFail("상대 수락을 기다리다 시간 초과");
  }
  async function pairRunInviter(cmd, counterpart, selfId) {
    const ctx = { form: "", escPressed: false, backClicked: false,
      enteredNetwork: false, returnedToChat: false };
    try {
      // 1단계 준비: 연결 추가 창이 열려 있으면 그 창에서, 파란 연결 링크
      // 공유 버튼이 보이면 그 버튼으로, 아니면 연결 버튼을 눌러 창을 연다.
      if (pairCopyButton() && pairAddWindow()) { ctx.form = "add-window"; ctx.enteredNetwork = true; }
      else if (pairOneButton(["연결 링크 공유"])) ctx.form = "share-button";
      else {
        const connectButtons = pairExactButtons(["연결"]);
        if (connectButtons.length !== 1) {
          throw pairFail("연결 버튼을 정확히 하나 찾지 못함");
        }
        // 연결 버튼은 명시적 쌍 명령 실행 안에서만 누른다. 연결 화면을
        // 자동으로 여는 동작은 되살리지 않는다.
        ctx.enteredNetwork = true;
        if (!pairClick(connectButtons[0], "쌍 연결: 연결 버튼")) {
          throw pairFail("연결 버튼을 누르지 못함");
        }
        const opened = await pairWaitFor(
          () => (pairCopyButton() && pairAddWindow() ? true : null), 8000);
        if (!opened) throw pairFail("연결 추가 창이 열리지 않음");
        ctx.form = "add-window";
      }
      // 누르기 전 알림이 남아 있으면 사라질 때까지 기다려 옛 알림과 구분한다.
      const noticeClear = await pairWaitFor(
        () => (pairCopyNoticeVisible() ? null : true), 8000);
      if (!noticeClear) throw pairFail("이전 복사 알림이 사라지지 않음");
      const baseline = await pairReadClipboard();
      const watcher = { seen: false, timer: null };
      watcher.timer = setInterval(() => {
        if (pairCopyNoticeVisible()) watcher.seen = true;
      }, 100);
      let link = "";
      try {
        if (ctx.form === "add-window") {
          // 1단계: 연결 추가 창에서 링크 복사 버튼만 누른다.
          const copyButton = pairCopyButton();
          if (!copyButton || !pairAddWindow()) {
            throw pairFail("링크 복사 버튼을 정확히 하나 찾지 못함");
          }
          if (!pairClick(copyButton, "쌍 연결: 링크 복사")) {
            throw pairFail("링크 복사 버튼을 누르지 못함");
          }
          // 2단계: 알림과 클립보드 형식을 확인한다.
          link = await pairConfirmCopy(watcher, baseline, "");
        } else {
          const shareButton = pairOneButton(["연결 링크 공유"]);
          if (!shareButton) throw pairFail("연결 링크 공유 버튼을 정확히 하나 찾지 못함");
          if (!pairClick(shareButton, "쌍 연결: 연결 링크 공유")) {
            throw pairFail("연결 링크 공유 버튼을 누르지 못함");
          }
          // 창을 기다리지 않고 곧바로 클립보드를 읽는다.
          const immediate = await pairReadClipboard();
          link = await pairConfirmCopy(watcher, baseline, immediate);
        }
      } finally {
        clearInterval(watcher.timer);
      }
      if (!link) throw pairFail("복사 알림과 클립보드 형식을 확인하지 못함");
      // 3단계: 복사한 링크를 상대방 창에 바로 던진다.
      const thrown = await pairSend({ type: "muse-tools-pair-link-post",
        commandId: cmd.commandId, fromId: selfId, link });
      link = ""; // 링크 값은 던진 뒤 바로 버린다
      if (!thrown?.ok) throw pairFail("복사한 링크를 상대방 창에 던지지 못함");
      record(`쌍 연결: 새 초대 링크를 상대방 창에 던짐 (${counterpart.name})`);
      // 4·5단계: Esc로 네트워크 화면으로 나와 뒤로가기 한 번으로 채팅 방 복귀.
      // 공유 버튼 형태도 연결 추가 창·네트워크 화면에 있으면 같은 순서로 복귀한다.
      await pairReturnToChat(ctx);
      await pairWaitCounterpartAcceptance(cmd, counterpart, selfId);
    } catch (e) {
      // [지시 #42] 실패해도 그 화면에 머물지 않는다. 연결 추가 창이면
      // Esc 후 뒤로가기 한 번, 네트워크 화면이면 뒤로가기 한 번으로
      // 채팅에 복귀를 확인한 뒤에만 원래 실패를 보고한다.
      if (!ctx.returnedToChat) {
        try { await pairReturnToChat(ctx); }
        catch (recoveryError) {
          const stage = `${e?.pairStage || e?.message || "실패"} / 채팅 복귀 실패: ${recoveryError?.pairStage || recoveryError?.message || "원인 없음"}`;
          const combined = pairFail(stage);
          if (e?.pairUiDone) combined.pairUiDone = true;
          throw combined;
        }
      }
      throw e;
    }
  }
  async function pairRunAcceptor(cmd, counterpart, selfId) {
    let session = null;
    try { session = JSON.parse(sessionStorage.getItem(PAIR_STATE_KEY) || "null"); } catch {}
    const resumed = session?.commandId === cmd.commandId;
    const ctx = { session: true,
      clicked: resumed && session.clicked
        ? { review: Boolean(session.clicked.review), accept: Boolean(session.clicked.accept),
            done: Boolean(session.clicked.done), back: Boolean(session.clicked.back) }
        : { review: false, accept: false, done: false, back: false } };
    if (!resumed) {
      // 링크가 던져질 때까지 기다린다. 한 쌍만 진행하므로 다른 초대 카드는 받지 않는다.
      let current = cmd;
      const end = Date.now() + 180000;
      while (current.state === "commanded" && Date.now() < end) {
        await pairSleep(2000);
        const res = await pairSend({ type: "muse-tools-pair-poll-get", id: selfId });
        if (res?.data?.command?.commandId === cmd.commandId) current = res.data.command;
        if (current.state === "failed") throw pairFail("상대 창에서 쌍 연결 실패");
        if (current.state === "done") return;
      }
      if (current.state !== "link-ready") {
        throw pairFail("던져진 초대 링크를 받지 못함");
      }
      const consumed = await pairSend({ type: "muse-tools-pair-consume-post",
        commandId: cmd.commandId, toId: selfId });
      const link = String(consumed?.data?.link || "");
      if (!consumed?.ok || !PAIR_LINK_RE.test(link)) {
        throw pairFail("던져진 초대 링크를 열지 못함");
      }
      try {
        sessionStorage.setItem(PAIR_STATE_KEY, JSON.stringify({
          commandId: cmd.commandId, fromId: cmd.fromId, toId: cmd.toId,
          clicked: ctx.clicked, at: Date.now()
        }));
      } catch {}
      record(`쌍 연결: 던져진 초대 링크를 열어 수락 시작 (${counterpart.name})`);
      location.assign(link); // 같은 창에서 열어 카드가 이 방에 표시되게 한다
      // 전체 이동이면 이동 뒤 poll이 session 상태로 이어서 실행하고,
      // 화면 안에서 바뀌면 이 실행이 그대로 검토·수락까지 이어간다.
      await pairSleep(1500);
      await pairAcceptSteps(cmd, counterpart, ctx);
      try { sessionStorage.removeItem(PAIR_STATE_KEY); } catch {}
      await pairReportOk(cmd, selfId);
      return;
    }
    await pairAcceptSteps(cmd, counterpart, ctx);
    try { sessionStorage.removeItem(PAIR_STATE_KEY); } catch {}
    await pairReportOk(cmd, selfId);
  }
  async function pairPollOnce() {
    if (pairBusy || !settingsLoaded || !inviteAutoAccept || globalPaused) return;
    const selfId = await pairResolveSelfId();
    if (!selfId) return;
    const res = await pairSend({ type: "muse-tools-pair-poll-get", id: selfId });
    const cmd = res?.data?.command;
    if (!res?.ok || !cmd) return;
    if (cmd.state === "done" || cmd.state === "failed") {
      if (pairHandledCommandId !== cmd.commandId) {
        pairHandledCommandId = cmd.commandId;
        record(cmd.state === "done" ? "쌍 연결 완료" : `쌍 연결 실패: ${cmd.error || "원인 없음"}`);
      }
      try {
        const session = JSON.parse(sessionStorage.getItem(PAIR_STATE_KEY) || "null");
        if (session?.commandId === cmd.commandId) sessionStorage.removeItem(PAIR_STATE_KEY);
      } catch {}
      return;
    }
    if (pairHandledCommandId === cmd.commandId) return; // 같은 명령 재실행 금지
    pairBusy = true;
    pairHandledCommandId = cmd.commandId;
    try {
      await refreshRegisteredDirectory(true);
      const counterpart = pairCounterpart(cmd, selfId);
      if (!counterpart || !counterpart.name) throw pairFail("상대 등록 정보를 찾지 못함");
      if (pairAlreadyConnected(cmd, selfId)) {
        record(`쌍 연결: 이미 연결된 쌍이라 제외 (${counterpart.name})`);
        await pairReportOk(cmd, selfId);
        return;
      }
      if (cmd.fromId === selfId) await pairRunInviter(cmd, counterpart, selfId);
      else if (cmd.toId === selfId) await pairRunAcceptor(cmd, counterpart, selfId);
    } catch (e) {
      const stage = e?.pairStage || e?.message || "알 수 없는 실패";
      record(`쌍 연결 중단: ${stage}`);
      if (!e?.pairUiDone) {
        await pairSend({ type: "muse-tools-pair-result-post",
          commandId: cmd.commandId, id: selfId, ok: false, error: stage });
      }
      try {
        const session = JSON.parse(sessionStorage.getItem(PAIR_STATE_KEY) || "null");
        if (session?.commandId === cmd.commandId) sessionStorage.removeItem(PAIR_STATE_KEY);
      } catch {}
    } finally {
      pairBusy = false;
    }
  }


  function scanOptions() {
    const message = latestAssistantMessage();
    if (!message) return false;
    if (!approvalTitleOf(message)) return false;
    const messageText = clean(message.innerText || message.textContent || "");
    if (OPTION_DANGER_RE.test(messageText)) return false;
    const buttons = [...message.querySelectorAll(CLICKABLE)]
      .filter(isVisible)
      .filter((button) => !button.disabled && button.getAttribute("aria-disabled") !== "true");
    const allows = buttons.filter((button) => OPTION_ALLOW_RE.test(labelOf(button)));
    const denies = buttons.filter((button) => OPTION_DENY_RE.test(labelOf(button)));
    if (allows.length !== 1 || denies.length !== 1) return false;
    // 허용·거부를 함께 담은 가장 작은 묶음에 선택지가 정확히 2개여야 한다.
    let group = allows[0].parentElement;
    while (group && group !== message && !group.contains(denies[0])) group = group.parentElement;
    if (!group) return false;
    const groupButtons = [...group.querySelectorAll(CLICKABLE)]
      .filter(isVisible)
      .filter((button) => !button.disabled && button.getAttribute("aria-disabled") !== "true");
    if (groupButtons.length !== 2) return false;
    if (clickedOptionGroups.has(group) || group.dataset?.museToolsOptionAutoSelected === "1") return false;
    clickedOptionGroups.add(group);
    if (group.dataset) group.dataset.museToolsOptionAutoSelected = "1";
    return clickOnce(allows[0], "승인 선택지 자동 선택: 허용");
  }

  // ---- 승인 카드 감시 (원격 창 제어) ----
  // 시스템 승인 카드가 화면에 뜨는 순간 화면 변화 감지(MutationObserver)로 알아채고,
  // 뜬 뒤 30초 안에 자동 클릭으로 사라지지 않으면 창을 새로고침한다.
  // 새로고침 뒤 카드가 있으면 자동 클릭을 다시 시도하고, 새로고침은 30초 간격 최대 2번이다.
  // 2번 새로고침 뒤에도 카드가 떠 있으면 center 사용량 서버로 상태를 보고한다.
  // 주기 검사는 넣지 않는다. 감시는 화면 변화 감지와 30초 한 번짜리 타이머뿐이다.
  // 상태는 탭마다 따로인 sessionStorage에 둔다. 여덟 창 전부 같은 스크립트로 동작하고,
  // 이름·역할 목록을 코드에 박지 않으며, 창끼리 새로고침 횟수가 섞이지 않는다.
  // 입력창 글이 사라져도 되므로 새로고침을 막지 않는다.
  const CARD_WATCH_MS = 30000;
  const CARD_MAX_RELOADS = 2;
  const CARD_WATCH_KEY = "museToolsApprovalCardWatchdog";
  let cardWatchTimer = null;
  let cardWatchState = null;

  const loadCardWatchState = () => {
    if (cardWatchState) return cardWatchState;
    try {
      const raw = sessionStorage.getItem(CARD_WATCH_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && Number(parsed.firstSince) > 0) cardWatchState = parsed;
    } catch {}
    return cardWatchState;
  };
  const saveCardWatchState = () => {
    try {
      if (cardWatchState) sessionStorage.setItem(CARD_WATCH_KEY, JSON.stringify(cardWatchState));
      else sessionStorage.removeItem(CARD_WATCH_KEY);
    } catch {}
  };
  const clearCardWatch = () => {
    if (cardWatchTimer) { clearTimeout(cardWatchTimer); cardWatchTimer = null; }
    cardWatchState = null;
    saveCardWatchState();
  };

  // 시스템 승인 카드가 지금 화면에 있는지. 메시지 안 [승인] 선택지는 시스템 카드가 아니다.
  function hasSystemApprovalCard() {
    if (findButtons('button[data-pel-click="chat_background_approval_review"]').length) return true;
    if (findButtons('button[data-hatch-approval-primary-action="true"]').length) return true;
    const clickables = findButtons(CLICKABLE)
      .filter((button) => button.getAttribute("data-option") == null
        && button.getAttribute("data-choice") == null
        && button.getAttribute("role") !== "option" && button.getAttribute("role") !== "radio")
      .filter((button) => !isInMessage(button));
    if (clickables.some((button) => SITE_ALWAYS_RE.test(labelOf(button)))) return true;
    return clickables.some((button) => FALLBACK_RES.some((re) => re.test(labelOf(button)))
      && inApprovalCard(button));
  }

  // 창 이름표: 상단 방 이름 버튼의 실시간 값, 없으면 탭 제목, 없으면 방 ID 앞부분.
  // 이름·역할 목록을 코드에 박지 않으므로 여덟 창 모두 같은 방식으로 이름표를 얻는다.
  function windowLabel() {
    const roomId = (location.pathname.match(/[0-9a-f]{8}-[0-9a-f-]{27,}/i) || [location.pathname])[0];
    const trigger = document.querySelector(
      '[data-testid="hatch-chat-switcher-trigger"], #hatch-chat-switcher-trigger, '
      + '.hatch-chat-switcher-trigger, button[data-testid*="chat-switcher-trigger"]');
    if (trigger && !trigger.closest("#muse-tools-settings-panel")) {
      const raw = [trigger.innerText, trigger.textContent,
        trigger.getAttribute?.("aria-label"), trigger.getAttribute?.("title")].filter(Boolean);
      for (const value of raw) {
        for (const line of String(value).split(/\n+/)) {
          const cleaned = clean(line)
            .replace(/^(채팅|대화|방)\s*[:：]\s*/, "")
            .replace(/\s*(채팅 전환|대화 전환|방 전환|switch chat|change chat)\s*$/i, "")
            .replace(/[\s⌄⌃▾▴▼▲›»]+$/, "").trim();
          if (cleaned && cleaned !== roomId && !/^[0-9a-f-]{20,}$/i.test(cleaned)) return { label: cleaned, roomId };
        }
      }
    }
    const title = clean(document.title || "");
    return { label: title || String(roomId).slice(0, 8), roomId };
  }

  function reportStuckCard(state) {
    const { label, roomId } = windowLabel();
    const cardVisibleMs = Math.max(0, Date.now() - Number(state.firstSince || Date.now()));
    const payload = {
      type: "muse-tools-approval-card-stuck-report",
      label,
      roomId,
      cardVisibleMs,
      reloadCount: Number(state.reloads) || 0,
      at: new Date().toISOString()
    };
    record(`승인 카드 막힘 보고: ${label} 카드 ${Math.round(cardVisibleMs / 1000)}초 새로고침 ${payload.reloadCount}번`);
    try {
      const sent = chrome.runtime.sendMessage(payload);
      if (sent && typeof sent.catch === "function") sent.catch(() => {});
    } catch {}
  }

  function onCardWatchTimeout() {
    cardWatchTimer = null;
    const state = loadCardWatchState();
    if (!state) return;
    // 자동 수락이 꺼졌거나 전체 일시정지 중이면 새로고침하지 않고 감시를 접는다.
    if (!enabled || globalPaused) { clearCardWatch(); return; }
    if (!hasSystemApprovalCard()) { clearCardWatch(); return; }
    if ((Number(state.reloads) || 0) < CARD_MAX_RELOADS) {
      state.reloads = (Number(state.reloads) || 0) + 1;
      state.justReloaded = true;
      state.windowSince = Date.now();
      saveCardWatchState();
      const { label } = windowLabel();
      const cardSeconds = Math.round(Math.max(0, Date.now() - Number(state.firstSince || Date.now())) / 1000);
      // 새로고침 이력은 최근 기록에 남긴다.
      record(`승인 카드 새로고침 ${state.reloads}/${CARD_MAX_RELOADS}: ${label} (카드 ${cardSeconds}초)`);
      // 입력창 글이 사라져도 되므로 막지 않고 바로 새로고침한다.
      try { location.reload(); } catch {}
      return;
    }
    // 새로고침 2번 뒤에도 카드가 떠 있으면 한 번만 보고하고 더 새로고침하지 않는다.
    if (!state.reported) {
      state.reported = true;
      saveCardWatchState();
      reportStuckCard(state);
    }
  }

  // 화면 변화 감지 때마다 카드 유무를 확인해 감시를 시작·유지·종료한다.
  // 타이머는 카드가 뜬 시점 기준 30초 한 번짜리이며, 화면 변화로 다시 잡지 않는다.
  function updateCardWatch() {
    if (!hasSystemApprovalCard()) {
      if (loadCardWatchState()) clearCardWatch();
      return;
    }
    let state = loadCardWatchState();
    const now = Date.now();
    const { roomId } = windowLabel();
    // 방이 바뀌면 이전 방 카드의 횟수를 이어받지 않는다.
    if (state && state.roomId && state.roomId !== roomId) { clearCardWatch(); state = null; }
    if (!state) {
      state = { firstSince: now, windowSince: now, reloads: 0, reported: false, justReloaded: false, roomId };
      cardWatchState = state;
      saveCardWatchState();
    } else if (state.justReloaded) {
      // 새로고침 뒤 첫 확인: 자동 클릭 재시도에 30초를 새로 준다.
      state.justReloaded = false;
      state.windowSince = now;
      saveCardWatchState();
    }
    if (state.reported) return;
    if (cardWatchTimer) return;
    const remaining = Number(state.windowSince || now) + CARD_WATCH_MS - now;
    cardWatchTimer = setTimeout(onCardWatchTimeout, Math.max(0, remaining));
  }

  // 시험·확인용 읽기 전용 상태. 페이지에서 감시를 조작할 수는 없다.
  sharedWindow.__museToolsApprovalWatchdog = {
    version: "1.130.132",
    watchMs: CARD_WATCH_MS,
    maxReloads: CARD_MAX_RELOADS,
    state: () => {
      const state = loadCardWatchState();
      return state ? { ...state } : null;
    }
  };

  // 예약 타이머·주기 검사 없이 화면 변화 감지 시 바로 검사한다.
  function scan() {
    if (pairBusy) return; // 쌍 연결 실행 중에는 그 흐름만 버튼을 누른다
    // 승인 카드 감시는 자동 수락이 켜져 있을 때만 돈다. 꺼졌거나 일시정지면 접는다.
    // 설정을 아직 읽기 전에는 새로고침으로 넘어온 감시 상태를 지우지 않는다.
    if (settingsLoaded) {
      if (enabled && !globalPaused) updateCardWatch();
      else if (loadCardWatchState()) clearCardWatch();
    }
    if (returnToWorkRoom()) return;
    if ((!enabled && !optionAutoSelect && !inviteAutoAccept) || globalPaused) return;
    if (sharedWindow.__museToolsUsageReading) return;
    if (scanInvites()) return;
    if (enabled) {
      // 1) 검토 표시 버튼을 먼저 눌러 검토 화면(사이드바)을 연다.
      const reviewButtons = findButtons('button[data-pel-click="chat_background_approval_review"]');
      let acted = false;
      for (const button of reviewButtons) {
        if (clickOnce(button, `자동 수락 검토 클릭: ${labelOf(button).slice(0, 95) || "검토"}`)) {
          acted = true;
          closePending = true;
          closeAttempted = false;
          primaryClickedInFlow = false;
          closePendingUntil = Date.now() + 30000;
        }
      }
      if (acted) return;
      // 2) 사이트 항상 허용이 보이면 가장 먼저 누른다.
      const alwaysButtons = findButtons(CLICKABLE)
        .filter((button) => SITE_ALWAYS_RE.test(labelOf(button)));
      for (const button of alwaysButtons) {
        if (clickApproval(button, `사이트 항상 허용 클릭: ${labelOf(button).slice(0, 95)}`)) return;
      }
      const primaryButtons = findButtons('button[data-hatch-approval-primary-action="true"]');
      // 선택지로 표시된 버튼은 선택지 자동 선택 토글이 담당하므로 폴백에서 제외한다.
      const fallbackAnchors = findButtons(CLICKABLE)
        .filter((button) => button.getAttribute("data-option") == null
          && button.getAttribute("data-choice") == null
          && button.getAttribute("role") !== "option" && button.getAttribute("role") !== "radio")
        .filter((button) => !isInMessage(button))
        .filter((button) => FALLBACK_RES.some((re) => re.test(labelOf(button))) && inApprovalCard(button));
      // 3) 항상 허용이 접혀 있으면 펼침 버튼을 먼저 눌러 드러낸다.
      //    펼친 뒤 화면 변화로 다시 검사해 항상 허용을 누르고,
      //    드러나지 않으면 다음 검사에서 아래 폴백으로 넘어간다.
      const expandButton = findExpandButton([...primaryButtons, ...fallbackAnchors]);
      if (expandButton && clickOnce(expandButton, "사이트 항상 허용 펼침 클릭")) return;
      // 4) 허용 표시 버튼을 누른다.
      for (const button of primaryButtons) {
        if (clickApproval(button, `자동 수락 클릭: ${labelOf(button).slice(0, 95) || "기본 동작 버튼"}`)) return;
      }
      // 5) 표시 버튼이 없으면 이 작업 허용, 한 번만 허용, 허용 순으로 폴백한다.
      for (const re of FALLBACK_RES) {
        const button = fallbackAnchors.find((cand) => re.test(labelOf(cand)));
        if (button && clickApproval(button, `자동 수락 폴백 클릭: ${labelOf(button).slice(0, 95)}`)) return;
      }
    }
    // 6) 승인 선택지 자동 선택(별도 토글, 기본 켜짐)
    if (optionAutoSelect && scanOptions()) return;
    if (!enabled) return;
    // 7) 허용을 누른 흐름에서만 사이드바를 닫는다. 검토만 열고 허용이 아직 없으면 닫지 않는다. 한 흐름에서 한 번만 누른다.
    if (!closePending || closeAttempted || !primaryClickedInFlow) return;
    // 오래 지난 흐름은 버린다. 나중에 사용자가 직접 연 사이드바를 닫지 않는다.
    if (Date.now() > closePendingUntil) { closePending = false; return; }
    const closeButton = findButtons('[data-testid="hatch-status-panel-close"]')[0];
    if (!closeButton) return;
    closeAttempted = true;
    closePending = false;
    sharedWindow.__museToolsPriorityAt = Date.now();
    record("자동 수락 사이드바 닫기 클릭");
    try { closeButton.click(); } catch {}
    sharedWindow.__museToolsPriorityAt = Date.now();
  }


  const resolveEnabled = (stored) => stored.museToolsAutoAcceptEnabled != null
    ? Boolean(stored.museToolsAutoAcceptEnabled)
    : Boolean(stored.museToolsApprovalEnabled) && Boolean(stored.museToolsFileAcceptEnabled);

  window.addEventListener("muse-tools-usage-done", scan);
  window.addEventListener("focus", scan);
  document.addEventListener("visibilitychange", scan);
  sharedWindow.__museToolsRegisterCleanup?.(() => {
    window.removeEventListener("muse-tools-usage-done", scan);
    window.removeEventListener("focus", scan);
    document.removeEventListener("visibilitychange", scan);
  });
  safeStorageGet({
    museToolsAutoAcceptEnabled: null,
    museToolsApprovalEnabled: true,
    museToolsFileAcceptEnabled: true,
    museToolsGlobalPaused: false,
    museToolsOptionAutoSelectEnabled: true,
    museToolsInviteAutoAcceptEnabled: true,
    museToolsRegisteredDirectory: [],
    museToolsInviteAutoAcceptEnabled: true,
    museToolsRegisteredDirectory: [],
    museToolsSelfId: "",
    museToolsApprovalHistory: []
  }, (stored) => {
    if (!stored || typeof stored !== "object") return;
    settingsLoaded = true;
    enabled = resolveEnabled(stored);
    globalPaused = Boolean(stored.museToolsGlobalPaused);
    optionAutoSelect = Boolean(stored.museToolsOptionAutoSelectEnabled);
    inviteAutoAccept = stored.museToolsInviteAutoAcceptEnabled !== false;
    registeredDirectory = Array.isArray(stored.museToolsRegisteredDirectory) ? stored.museToolsRegisteredDirectory : [];
    selfIdForInvite = stored.museToolsSelfId || "";
    history = Array.isArray(stored.museToolsApprovalHistory) ? stored.museToolsApprovalHistory : [];
    if (document.body) {
      new MutationObserver(scan).observe(document.body, { childList: true, subtree: true, attributes: true });
    }
    scan();
    if (!pairPollTimer) {
      pairPollTimer = setInterval(pairPollOnce, PAIR_POLL_MS);
      sharedWindow.__museToolsRegisterCleanup?.(() => clearInterval(pairPollTimer));
    }
    pairPollOnce();
  });

  safeOnChanged((changes, area) => {
    if (area !== "local") return;
    settingsLoaded = true;
    if (changes.museToolsGlobalPaused) globalPaused = Boolean(changes.museToolsGlobalPaused.newValue);
    if (changes.museToolsOptionAutoSelectEnabled) optionAutoSelect = Boolean(changes.museToolsOptionAutoSelectEnabled.newValue);
    if (changes.museToolsInviteAutoAcceptEnabled) inviteAutoAccept = changes.museToolsInviteAutoAcceptEnabled.newValue !== false;
    if (changes.museToolsRegisteredDirectory) registeredDirectory = Array.isArray(changes.museToolsRegisteredDirectory.newValue) ? changes.museToolsRegisteredDirectory.newValue : [];
    if (changes.museToolsSelfId) selfIdForInvite = changes.museToolsSelfId.newValue || "";
    if (changes.museToolsAutoAcceptEnabled) enabled = Boolean(changes.museToolsAutoAcceptEnabled.newValue);
    else if (changes.museToolsApprovalEnabled || changes.museToolsFileAcceptEnabled) {
      safeStorageGet({
        museToolsAutoAcceptEnabled: null,
        museToolsApprovalEnabled: true,
        museToolsFileAcceptEnabled: true
      }, (stored) => { if (stored) { enabled = resolveEnabled(stored); if (enabled && !globalPaused) scan(); } });
    }
    if (changes.museToolsApprovalHistory) history = changes.museToolsApprovalHistory.newValue || [];
    if ((enabled || optionAutoSelect || inviteAutoAccept) && !globalPaused) scan();
  });
})();

  }


  // ===== 확장본 원문: muse-usage.js =====
  {
(() => {
  const safeStorageGet = (...args) => { const cb = typeof args.at(-1) === "function"; try { const r = chrome.storage.local.get(...args); if (r && typeof r.catch === "function") return cb ? r.catch(() => undefined) : r; return r; } catch (e) { return cb ? undefined : Promise.reject(e); } };
  const safeStorageSet = (...args) => { try { const r = chrome.storage.local.set(...args); if (r && typeof r.catch === "function") return r.catch(() => undefined); return r; } catch { return Promise.resolve(); } };
  // 확장 교체 뒤 끊긴 옛 코드는 사용량 메시지가 실패해도 오류 없이 조용히 멈춘다.
  let usageStopped = false;
  let usageServerTimer = null;
  const contextAlive = () => { try { return Boolean(chrome.runtime?.id); } catch { return false; } };
  const stopUsageQuietly = () => {
    usageStopped = true;
    if (usageServerTimer) { clearInterval(usageServerTimer); usageServerTimer = null; }
  };
  const safeSendMessage = (...args) => {
    if (usageStopped || !contextAlive()) { stopUsageQuietly(); return Promise.resolve(undefined); }
    const cb = typeof args.at(-1) === "function" ? args.pop() : null;
    try {
      const r = chrome.runtime.sendMessage(...args, ...(cb ? [(res) => {
        let err = null;
        try { err = chrome.runtime.lastError; } catch { err = true; }
        if (err) { if (!contextAlive() || /invalidated/i.test(err.message || "")) stopUsageQuietly(); return; }
        cb(res);
      }] : []));
      if (r && typeof r.catch === "function") return r.catch((e) => { if (!contextAlive() || /invalidated/i.test(e?.message || "")) stopUsageQuietly(); return undefined; });
      return Promise.resolve(r);
    } catch (e) {
      if (!contextAlive() || /invalidated/i.test(e?.message || "")) stopUsageQuietly();
      return Promise.resolve(undefined);
    }
  };
  const safeOnChanged = (fn) => { try { chrome.storage.onChanged.addListener(fn); } catch {} };
  const safeOnMessage = (fn) => { try { chrome.runtime.onMessage.addListener(fn); } catch {} };
  if (sharedWindow.__museToolsUsage) return;
  let reading = false;
  let queued = false;
  const circle = document.createElement("button");
  circle.type = "button";
  circle.id = "muse-tools-usage-circle";
  sharedWindow.__museToolsClaimIcon?.(circle);
  circle.textContent = "-";
  circle.title = "사용량 읽기";
  circle.setAttribute("aria-label", "사용량 읽기");
  // 왼쪽 아이콘 줄 사용량 동그라미 (설정 아이콘 위). 위치는 muse-settings.js가 잡는다.
  circle.style.cssText = "position:relative;left:auto;bottom:auto;z-index:2147483647;width:28px;height:28px;min-width:28px;min-height:28px;margin:14px auto;flex:none;visibility:visible;opacity:1;box-sizing:border-box;border:2.5px solid #ddd;border-radius:50%;background:transparent;color:#fff;font:600 12px system-ui,sans-serif;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0;overflow:hidden";
  const gauge = document.createElement("span");
  gauge.style.cssText = "position:absolute;inset:auto 0 0 0;left:0;right:0;bottom:0;height:0;background:#3b82f6;opacity:.55;pointer-events:none";
  const circleLabel = document.createElement("span");
  circleLabel.style.cssText = "position:relative;z-index:1;text-shadow:0 0 3px #000";
  circleLabel.textContent = "-";
  circle.textContent = "";
  circle.append(gauge, circleLabel);
  let usageAutoOff = false;
  const applyCircleState = () => {
    circle.style.background = usageAutoOff ? "#e67e22" : "transparent";
    gauge.style.display = usageAutoOff ? "none" : "";
    if (usageAutoOff) gauge.style.height = "0";
    else { const n = Number(circle.dataset.value); gauge.style.height = Number.isFinite(n) ? Math.min(100, Math.max(0, n)) + "%" : "0"; }
  };
  try { safeStorageGet({ museToolsLastUsage: "", museToolsUsageAutoOff: false }, (cfg) => { usageAutoOff = Boolean(cfg.museToolsUsageAutoOff); if (cfg.museToolsLastUsage !== "") setCircleText(String(cfg.museToolsLastUsage)); applyCircleState(); }); } catch {}
  safeOnChanged((changes, area) => { if (area === "local" && changes.museToolsUsageAutoOff) { usageAutoOff = Boolean(changes.museToolsUsageAutoOff.newValue); applyCircleState(); } });
  document.documentElement.appendChild(circle);
  const setCircleText = (text) => { if (circle.dataset.value === text) return; circle.dataset.value = text;
    circleLabel.textContent = text;
    circle.style.fontSize = String(text).length >= 3 ? "10px" : "12px";
    const n = Number(text);
    gauge.style.height = usageAutoOff ? "0" : (Number.isFinite(n) ? Math.min(100, Math.max(0, n)) + "%" : "0");
    if (Number.isFinite(n)) { try { safeStorageSet({ museToolsLastUsage: n }); } catch {} }
  };

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const key = (init) => {
    for (const type of ["keydown", "keyup"]) {
      document.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
      window.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
    }
  };
  async function waitPriority() {
    // 승인 버튼·파일 수락이 먼저다. 최근 우선 작업이 있으면 사용량 읽기를 뒤로 미룬다.
    for (let i = 0; i < 50; i += 1) {
      const at = Number(sharedWindow.__museToolsPriorityAt || 0);
      if (!at || Date.now() - at > 2000) return;
      await wait(300);
    }
  }
  let lastReadAt=0;
  async function collectCandidates(){
    const candidates=new Set(), pageUrls=new Set(), lazyUrls=new Set();
    const extract=(t)=>{let i=t.indexOf("createServerReference");while(i>=0){const open=t.indexOf("(",i);if(open>=0){let depth=0,end=-1,inStr="";for(let j=open;j<Math.min(t.length,open+2000);j++){const c=t[j];if(inStr){if(c===inStr&&t[j-1]!=="\\")inStr="";}else if(c==='"'||c==="'")inStr=c;else if(c==="(")depth++;else if(c===")"){depth--;if(!depth){end=j;break;}}}if(end>open){const strings=[...t.slice(open+1,end).matchAll(/"([^"]+)"/g)].map(m=>m[1]);const id=strings.find(x=>/^[0-9a-zA-Z_-]{16,128}$/.test(x));const name=strings.find(x=>/Action$/.test(x));if(id&&name==="fetchSubscriptionAction")candidates.add(id);}}i=t.indexOf("createServerReference",i+1);}};
    document.querySelectorAll("script[src],link[href]").forEach(el=>{const u=el.src||el.href;if(u&&u.includes("/_next/static/"))pageUrls.add(u);});
    try{const html=await (await fetch(location.href,{credentials:"include"})).text();for(const m of html.matchAll(/(?:\/_next\/)?static\/(?:immutable\/)?chunks\/[^"'\s]+\.js/g))pageUrls.add(new URL(m[0].startsWith("/")?m[0]:"/_next/"+m[0],location.origin).href);}catch(e){sharedWindow.__museToolsUsageError=(e?.name||"Error")+": "+(e?.message||e);}
    let checked=0;
    for(const src of pageUrls){if(checked>=192)break;checked++;try{const t=await (await fetch(src,{credentials:"omit"})).text();extract(t);for(const m of t.matchAll(/(?:\/_next\/)?static\/(?:immutable\/)?chunks\/[^"'\s]+\.js/g))lazyUrls.add(new URL(m[0].startsWith("/")?m[0]:"/_next/"+m[0],location.origin).href);}catch{}}
    for(const src of lazyUrls){if(pageUrls.has(src)||checked>=384)continue;checked++;try{extract(await (await fetch(src,{credentials:"omit"})).text());}catch{}}
    return [...candidates].slice(0,30);
  }
  async function readUsage(manual=false){
    if(usageStopped||!contextAlive()){stopUsageQuietly();return null;}
    if(reading){queued=true;return null;}
    if(!manual&&Date.now()-lastReadAt<60000)return null;
    reading=true;sharedWindow.__museToolsUsageReading=true;
    const previous=circle.textContent;setCircleText("…");
    try{
      await waitPriority();
      const saved=localStorage.getItem("museUsageActionId")||"";
      const list=saved?[saved,...(await collectCandidates()).filter(id=>id!==saved)]:await collectCandidates();
      let value=null;let resetsAt=null;
      for(const id of list){
        const r=await fetch("https://muse.ai/",{method:"POST",credentials:"include",headers:{"Next-Action":id,"Content-Type":"text/plain;charset=UTF-8","Accept":"text/x-component"},body:JSON.stringify([{includeAgreement:false}])});
        const text=await r.text();
        const m=text.match(/percentUsed"?\s*[:=]\s*"?(\d+(?:\.\d+)?)/);
        if(r.ok&&m){value=m[1];const rm=text.match(/resetsAt"?\s*[:=]\s*"?([^",}]+)/);resetsAt=rm?rm[1]:null;localStorage.setItem("museUsageActionId",id);break;}
      }
      lastReadAt=Date.now();
      if(value===null){const err=sharedWindow.__museToolsUsageError||"값 없음";try{safeStorageGet({museToolsApprovalHistory:[]},(c)=>safeStorageSet({museToolsApprovalHistory:[...(c.museToolsApprovalHistory||[]),{at:Date.now(),text:"사용량 불러오기 실패: "+err}].slice(-50)}));}catch{}}
      setCircleText(value!==null?String(Number(value)):previous);
      if(value!==null){try{const cfg=await safeStorageGet({museToolsSelfId:""});const selfId=cfg?.museToolsSelfId||"";if(selfId){await new Promise((resolve)=>{let settled=false;const done=()=>{if(!settled){settled=true;resolve();}};const sent=safeSendMessage({type:"muse-tools-usage-report",usage:Number(value),readAt:new Date().toISOString(),selfId,resetsAt},done);if(sent&&typeof sent.then==="function")sent.then(done,done);setTimeout(done,6000);});}}catch{}}
      return value;
    }catch(e){sharedWindow.__museToolsUsageError=(e?.name||"Error")+": "+(e?.message||e);try{safeStorageGet({museToolsApprovalHistory:[]},(c)=>safeStorageSet({museToolsApprovalHistory:[...(c.museToolsApprovalHistory||[]),{at:Date.now(),text:"사용량 불러오기 실패: "+sharedWindow.__museToolsUsageError}].slice(-50)}));}catch{} return null;
    }finally{reading=false;sharedWindow.__museToolsUsageReading=false;window.dispatchEvent(new CustomEvent("muse-tools-usage-done"));if(queued){queued=false;setTimeout(()=>readUsage(),500);}}
  }
  // 사용량 확인 주기 기본값은 15분이다. 설정에서 바꾸면 타이머를 다시 건다.
  const startUsageTimer=(minutes)=>{const period=Math.min(1440,Math.max(1,Number(minutes)||15))*60000;if(usageServerTimer)clearInterval(usageServerTimer);usageServerTimer=setInterval(()=>{if(usageStopped||!contextAlive()){stopUsageQuietly();return;}readUsage();safeSendMessage({type:"muse-tools-usage-server-check"},(r)=>{circle.title=r&&r.ok?"사용량 읽기 · 서버 확인됨":"사용량 읽기";});},period);};
  startUsageTimer(15);
  try{safeStorageGet({museToolsUsageCheckMinutes:15},(cfg)=>startUsageTimer(cfg?.museToolsUsageCheckMinutes));}catch{}
  safeOnChanged((changes,area)=>{if(area==="local"&&changes.museToolsUsageCheckMinutes)startUsageTimer(changes.museToolsUsageCheckMinutes.newValue);});
  circle.addEventListener("click", () => readUsage(true));
  sharedWindow.__museToolsUsage = {
    read: readUsage,
    beforeWork: () => null,
    afterWork: () => readUsage()
  };
})();

// museToolsUsageAutoRead: 새로고침 시 마지막 값 표시 후 갱신
setTimeout(() => { try { document.querySelector("#muse-tools-usage-circle")?.click(); } catch {} }, 1500);

  }

  // ===== 확장본 원문: muse-settings.js =====
  {
(() => {
  const safeStorageGet = (...args) => { const cb = typeof args.at(-1) === "function"; try { const r = chrome.storage.local.get(...args); if (r && typeof r.catch === "function") return cb ? r.catch(() => undefined) : r; return r; } catch (e) { return cb ? undefined : Promise.reject(e); } };
  const safeStorageSet = (...args) => { try { const r = chrome.storage.local.set(...args); if (r && typeof r.catch === "function") return r.catch(() => undefined); return r; } catch { return Promise.resolve(); } };
  // 확장 교체 뒤 끊긴 옛 코드에서는 메시지가 실패해도 오류를 내지 않고 조용히 멈춘다.
  // 뒷단 응답을 콜백으로 받아, 응답이 없으면 이유까지 돌려준다.
  // (약속 방식만 쓰면 응답이 끊겼을 때 이유 없이 비어 표가 연결 실패로만 보였다.)
  const safeSendMessage = (message) => new Promise((resolve) => {
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; resolve(value); } };
    try {
      const r = chrome.runtime.sendMessage(message, (res) => {
        let err = null;
        try { err = chrome.runtime.lastError; } catch (e) { err = e; }
        if (err) { done({ ok: false, reason: "no-response", detail: err.message || String(err) }); return; }
        if (res === undefined) { done({ ok: false, reason: "no-response", detail: "뒷단이 응답 없이 끝남" }); return; }
        done(res);
      });
      if (r && typeof r.catch === "function") r.catch((e) => done({ ok: false, reason: "no-response", detail: e?.message || String(e) }));
    } catch (e) { done({ ok: false, reason: "no-response", detail: e?.message || String(e) }); }
    setTimeout(() => done({ ok: false, reason: "no-response", detail: "뒷단 응답 15초 시간 초과" }), 15000);
  });
  const safeOnChanged = (fn) => { try { chrome.storage.onChanged.addListener(fn); } catch {} };
  const safeOnMessage = (fn) => { try { chrome.runtime.onMessage.addListener(fn); } catch {} };
  if (sharedWindow.__museToolsSettings) return;
  sharedWindow.__museToolsSettings = true;

  const DEFAULTS = {
    museToolsGlobalPaused: false,
    museToolsAutoAcceptEnabled: null,
    museToolsApprovalEnabled: true,
    museToolsFileAcceptEnabled: true,
    museToolsUsageSendEnabled: true,
    museToolsUsageFailLimit: 3,
    museToolsUsageRetryMinutes: 30,
    museToolsUsageCheckMinutes: 15,
    museToolsAutoUpdateEnabled: true,
    museToolsAutoUpdateCheckMinutes: 1,
    museToolsAutoUpdateLastCheckAt: 0,
    museToolsAutoUpdateLatestVersion: "",
    museToolsRecentRecordLimit: 10,
    museToolsOptionAutoSelectEnabled: true,
    museToolsInviteAutoAcceptEnabled: true,
    museToolsUsageFailCount: 0,
    museToolsUsageAutoOff: false,
    museToolsNoticeUrl: "",
    museToolsBroadcastLastId: 0,
    museToolsBroadcastClaim: null,
    museToolsSettingsPanelPos: null,
    museToolsUsageServer: "",
    museToolsSelfId: "",
    museToolsSelfName: "",
    museToolsReportRoomName: "",
    museToolsRegisteredDirectory: [],
    mainMuseNudgeEnabled: false,
    mainMuseIdleMinutes: 10,
    mainMuseNudgeMessage: "",
    mainMuseNudgeRoom: "",
    generalMuseNudgeEnabled: false,
    generalMuseIdleMinutes: 10,
    generalMuseNudgeMessage: "",
    generalMuseNudgeRooms: [],
    generalMuseNudgeRoom: "",
    museToolsApprovalHistory: [],
    museToolsFileHistory: []
  };
  const currentRoomId = () => `${location.pathname}${location.search}${location.hash}`;
  const clean = (v) => (v || "").replace(/\s+/g, " ").trim();
  const isVisible = (el) => Boolean(el?.getClientRects().length) &&
    getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none";

  // 기본 주소는 IP 주소다. 예전에 저장된 center 주소는 IP 주소로 바꿔 쓴다.
  const normalizeUsageServer = (v) => (v || "").trim().replace(/\/$/, "") === "http://center:18090" ? "http://100.90.0.1:18090" : (v || "").trim();

  // 전체 발송 메시지 받기: center 고정 주소 /broadcast 를 주기적으로 읽어
  // 아직 받지 않은 발송만 지금 열려 있는 방 채팅에 넣고 바로 보낸다.
  // http(s):// 로 시작하면 주소 내용을 가져오고, 아니면 무조건 메시지 그대로 보낸다.
  // 꺼져 있던 창도 켜지면 고정 주소에서 읽어 받는다. 같은 발송은 번호로 한 번만 받는다.
  const broadcastTabId = Math.random().toString(36).slice(2);
  // 여러 탭에서 한 번만 해야 하는 일은 Web Locks로 한 탭만 실행한다.
  // 잠금을 못 쓰는 환경에서는 작업 안의 찜(claim) 확인으로 중복을 막는다.
  const runOnceAcrossTabs = async (name, task) => {
    try {
      if (typeof navigator !== "undefined" && navigator.locks?.request) {
        return await navigator.locks.request(name, { ifAvailable: true }, async (lock) => {
          if (!lock) return false;
          await task();
          return true;
        });
      }
    } catch {}
    await task();
    return true;
  };
  let broadcastBusy = false;
  const broadcastAttempts = new Map();
  const findChatInput = () => [...document.querySelectorAll("textarea,[contenteditable='true']")]
    .filter((node) => !node.closest("#muse-tools-settings-panel") && node.getClientRects().length)
    .at(-1);
  const insertAndSendChat = (text) => {
    const input = findChatInput();
    if (!input) return "입력창을 찾지 못했습니다.";
    const current = "value" in input ? input.value : input.innerText;
    if (current.trim()) return "입력창이 비어 있지 않아 넣지 않았습니다.";
    input.focus();
    if ("value" in input) {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set;
      setter ? setter.call(input, text) : input.value = text;
    } else {
      input.textContent = text;
    }
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    setTimeout(() => {
      const send = [...document.querySelectorAll("button,[role='button']")]
        .filter((node) => !node.closest("#muse-tools-settings-panel") && node.getClientRects().length && !node.disabled)
        .find((node) => /전송|보내기|send/i.test([node.innerText, node.getAttribute("aria-label"), node.title].filter(Boolean).join(" ")));
      if (send) send.click();
      else input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
    }, 300);
    return "";
  };
  async function pollBroadcast() {
    if (broadcastBusy) return;
    broadcastBusy = true;
    try {
      const res = await safeSendMessage({ type: "muse-tools-broadcast-get" });
      const broadcast = res?.broadcast;
      if (!res?.ok || !broadcast || !String(broadcast.content || "").trim()) return;
      const broadcastId = Number(broadcast.id) || 0;
      const cfg = await safeStorageGet({ museToolsBroadcastLastId: 0 });
      if (broadcastId <= (Number(cfg?.museToolsBroadcastLastId) || 0)) return;
      if (!(await inDesignatedReportRoom())) return;
      const content = String(broadcast.content).trim();
      // [연결 지시] 대상: 상대 초대 링크 열기 — 채팅에 넣지 않고 대상 창만 상대 링크를 현재 창에 띄운다.
      const connectCmd = content.match(/^\[연결 지시\]\s*(\S+):\s*(\S+)\s*초대 링크 열기/);
      if (connectCmd) {
        // 초대 링크는 일회성이라 표에 등록해 두지 않는다. 옛 연결 지시는
        // 등록된 링크를 열지 않고, 쌍 연결 명령으로만 진행한다.
        await safeStorageSet({ museToolsBroadcastClaim: { id: broadcastId, tab: broadcastTabId, at: Date.now() } });
        await new Promise((resolve) => setTimeout(resolve, 300));
        const claimCheck = await safeStorageGet({ museToolsBroadcastClaim: null });
        if (claimCheck?.museToolsBroadcastClaim?.tab !== broadcastTabId) return;
        await safeStorageSet({ museToolsBroadcastLastId: broadcastId });
        return;
      }
      let text = content;
      if (/^https?:\/\//i.test(content)) {
        try {
          const fetched = await fetch(content, { cache: "no-store" });
          if (!fetched.ok) throw new Error("HTTP " + fetched.status);
          text = await fetched.text();
          if (!text.trim()) throw new Error("빈 내용");
        } catch (e) {
          const attempts = (broadcastAttempts.get(broadcastId) || 0) + 1;
          broadcastAttempts.set(broadcastId, attempts);
          if (attempts >= 3) {
            await safeStorageSet({ museToolsBroadcastLastId: broadcastId });
            const hist = await safeStorageGet({ museToolsApprovalHistory: [] });
            await safeStorageSet({ museToolsApprovalHistory: [...(hist?.museToolsApprovalHistory || []),
              { at: Date.now(), text: "전체 발송 주소를 읽지 못했습니다: " + (e?.message || e) }].slice(-50) });
          }
          return;
        }
      }
      const input = findChatInput();
      if (!input) return; // 입력창이 생기면 다음 주기에 받는다
      const current = "value" in input ? input.value : input.innerText;
      if (current.trim()) return; // 입력창이 비면 다음 주기에 받는다
      // 같은 프로필의 다른 탭과 겹쳐 두 번 보내지 않게 먼저 찜하고 확인한다.
      await safeStorageSet({ museToolsBroadcastClaim: { id: broadcastId, tab: broadcastTabId, at: Date.now() } });
      await new Promise((resolve) => setTimeout(resolve, 300));
      const check = await safeStorageGet({ museToolsBroadcastLastId: 0, museToolsBroadcastClaim: null });
      if ((Number(check?.museToolsBroadcastLastId) || 0) >= broadcastId) return;
      if (check?.museToolsBroadcastClaim?.tab !== broadcastTabId) return;
      await safeStorageSet({ museToolsBroadcastLastId: broadcastId });
      insertAndSendChat(text);
    } catch {} finally { broadcastBusy = false; }
  }
  // 보고 사이드 채팅: 이름으로 정한다(기본값은 설정 기본값, 변경 가능).
  // 방 이름·링크 하드코딩 없이 설정값 이름과 화면에 보이는 채팅 이름을
  // 맞춰 본다. 그 방에서만 보고를 삽입하고, 다른 탭은 lastId를 전진시키지
  // 않아 보고 사이드 채팅 탭이 받을 수 있게 남긴다.
  const DEFAULT_REPORT_ROOM_NAME = "사원 보고";
  async function reportRoomName(cfgIn) {
    const cfg = cfgIn || await safeStorageGet({ museToolsReportRoomName: "" });
    return String(cfg?.museToolsReportRoomName || "").trim() || DEFAULT_REPORT_ROOM_NAME;
  }
  const roomNameCandidates = () => [...document.querySelectorAll("a,button,[role='button'],[role='listitem'],li,h1,h2,h3,[role='heading']")]
    .filter((node) => !node.closest("#muse-tools-settings-panel") && node.getClientRects().length)
    .map((node) => ({ node, text: clean(node.innerText || node.textContent || "") }));
  async function reportRoomState(cfgIn) {
    const name = await reportRoomName(cfgIn);
    const candidates = roomNameCandidates();
    const present = candidates.some((c) => c.text === name);
    const titleHit = clean(document.title || "").split(/[\-|·]/).map((x) => x.trim()).includes(name);
    const headingHit = candidates.some((c) => /^(H1|H2|H3)$/.test(c.node.tagName) && c.text === name);
    const activeHit = candidates.some((c) => c.text === name
      && (c.node.getAttribute("aria-current") || c.node.getAttribute("aria-selected") === "true"
        || /(^|\s)(active|selected|current)(\s|$)/i.test(String(c.node.className || ""))));
    return { name, present: present || titleHit, current: Boolean(titleHit || headingHit || activeHit) };
  }
  // 없어짐 알림(한 번만): 있던 보고 사이드 채팅이 사라지면 지금 채팅 중인
  // 사이드 채팅에 한 번만 알린다. 팀장이 새 보고 사이드 채팅을 만든다.
  // 완료 표시는 전송 성공 뒤에만 저장한다. 실패하면 완료로 치지 않고
  // 다음 주기에 다시 시도하며, 여러 탭에서는 찜한 탭 하나만 보낸다.
  async function notifyReportRoomGone(state) {
    await runOnceAcrossTabs("muse-tools-report-room-gone", async () => {
      const cfg = await safeStorageGet({ museToolsReportRoomWasPresent: false,
        museToolsReportRoomGoneNotified: "", museToolsReportRoomGoneClaim: null });
      if (!cfg?.museToolsReportRoomWasPresent) return;
      if (cfg?.museToolsReportRoomGoneNotified === state.name) {
        await safeStorageSet({ museToolsReportRoomWasPresent: false });
        return;
      }
      const claim = cfg?.museToolsReportRoomGoneClaim;
      const now = Date.now();
      if (claim?.name === state.name && claim?.state === "done") {
        await safeStorageSet({ museToolsReportRoomWasPresent: false,
          museToolsReportRoomGoneNotified: state.name });
        return;
      }
      // 다른 탭이 보내는 중이면 그 탭에 맡긴다. 오래된 찜(탭 종료 등)은 넘겨받는다.
      if (claim?.name === state.name && claim?.state === "sending"
          && claim?.tab !== broadcastTabId && now - (Number(claim.at) || 0) < 60000) return;
      // 전송 실패 직후에는 잠시 쉬었다가 다시 시도한다.
      if (claim?.name === state.name && claim?.state === "failed"
          && now - (Number(claim.at) || 0) < 30000) return;
      await safeStorageSet({ museToolsReportRoomGoneClaim:
        { name: state.name, tab: broadcastTabId, at: now, state: "sending" } });
      await new Promise((resolve) => setTimeout(resolve, 300));
      const check = await safeStorageGet({ museToolsReportRoomGoneClaim: null,
        museToolsReportRoomGoneNotified: "" });
      if (check?.museToolsReportRoomGoneNotified === state.name) return;
      if (check?.museToolsReportRoomGoneClaim?.tab !== broadcastTabId
          || check?.museToolsReportRoomGoneClaim?.state !== "sending") return;
      const sent = await insertAndSendChatAsync("보고 사이드 채팅 \"" + state.name + "\"이(가) 없어졌습니다. 팀장이 새 보고 사이드 채팅을 만들어 주세요.");
      if (sent) {
        await safeStorageSet({ museToolsReportRoomWasPresent: false,
          museToolsReportRoomGoneNotified: state.name,
          museToolsReportRoomGoneClaim:
            { name: state.name, tab: broadcastTabId, at: Date.now(), state: "done" } });
      } else {
        // 완료 표시를 저장하지 않는다. 있던 것으로 유지해 다음 주기에 재시도한다.
        await safeStorageSet({ museToolsReportRoomGoneClaim:
          { name: state.name, tab: broadcastTabId, at: Date.now(), state: "failed" } });
      }
    });
  }
  async function inDesignatedReportRoom() {
    const state = await reportRoomState();
    try {
      const cfg = await safeStorageGet({ museToolsReportRoomWasPresent: false,
        museToolsReportRoomGoneNotified: "", museToolsReportRoomGoneClaim: null });
      if (state.present) {
        if (!cfg?.museToolsReportRoomWasPresent || cfg?.museToolsReportRoomGoneNotified
            || cfg?.museToolsReportRoomGoneClaim) {
          await safeStorageSet({ museToolsReportRoomWasPresent: true,
            museToolsReportRoomGoneNotified: "", museToolsReportRoomGoneClaim: null });
        }
      } else {
        await notifyReportRoomGone(state);
      }
    } catch {}
    return state.current;
  }
  sharedWindow.__museToolsReportRoomState = reportRoomState;
  sharedWindow.__museToolsDesignatedReportRoom = async () => (await reportRoomState()).name;
  // 전송 성공을 비동기로 정확히 판정한다: 보내기 클릭 뒤 입력창이 비워질
  // 때까지 기다리고, 시간 초과면 실패로 본다(lastId 전진·ack 하지 않음).
  const insertAndSendChatAsync = (text) => new Promise((resolve) => {
    const input = findChatInput();
    if (!input) { resolve(false); return; }
    const current = "value" in input ? input.value : input.innerText;
    if (current.trim()) { resolve(false); return; }
    input.focus();
    if ("value" in input) {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set;
      setter ? setter.call(input, text) : input.value = text;
    } else input.textContent = text;
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    let settled = false;
    const done = (ok) => { if (!settled) { settled = true; resolve(ok); } };
    setTimeout(() => {
      const send = [...document.querySelectorAll("button,[role='button']")]
        .filter((node) => !node.closest("#muse-tools-settings-panel") && node.getClientRects().length && !node.disabled)
        .find((node) => /전송|보내기|send/i.test([node.innerText, node.getAttribute("aria-label"), node.title].filter(Boolean).join(" ")));
      if (send) send.click();
      else input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
      const started = Date.now();
      const check = () => {
        const now = "value" in input ? input.value : input.innerText;
        if (!String(now || "").trim()) { done(true); return; }
        if (Date.now() - started > 3000) { done(false); return; }
        setTimeout(check, 150);
      };
      setTimeout(check, 150);
    }, 300);
  });
  // 규칙·강제: 규칙 본문은 서버에만 있고 도구가 읽어 해시를 대조한 뒤
  // 읽음 확인을 보낸다. 확인 전에는 서버가 발송·보고를 409로 막는다.
  let rulesEnsureBusy = false;
  async function ensureRulesAck(selfId) {
    if (!selfId || rulesEnsureBusy) return;
    rulesEnsureBusy = true;
    try {
      const res = await safeSendMessage({ type: "muse-tools-rules-get", id: selfId });
      const rules = res?.rules;
      if (!res?.ok || !rules?.hash) return;
      const cfg = await safeStorageGet({ museToolsRulesHash: "" });
      if (cfg?.museToolsRulesHash === rules.hash) return;
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(rules.body || "")));
      const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      if (hash !== rules.hash) return;
      const ack = await safeSendMessage({ type: "muse-tools-rules-ack-post", id: selfId, hash });
      if (ack?.ok) await safeStorageSet({ museToolsRulesHash: hash });
    } catch {} finally { rulesEnsureBusy = false; }
  }
  sharedWindow.__museToolsEnsureRulesAck = ensureRulesAck;
  let directBusy = false;
  async function pollDirect() {
    if (directBusy) return;
    directBusy = true;
    try {
    const cfg = await safeStorageGet({ museToolsSelfId: "", museToolsDirectLastId: 0,
      museToolsDirectPendingAck: 0, museToolsReportRoom: "", mainMuseNudgeRoom: "",
      generalMuseNudgeRooms: [], generalMuseNudgeRoom: "" });
    const selfId = cfg?.museToolsSelfId || "";
    if (!selfId) return;
    ensureRulesAck(selfId);
    // ack 재시도는 ack만 다시 보낸다. 내용을 다시 삽입하지 않는다.
    const pendingAck = Number(cfg?.museToolsDirectPendingAck) || 0;
    if (pendingAck > 0) {
      const ack = await safeSendMessage({ type: "muse-tools-direct-ack-post", id: selfId, directId: pendingAck });
      if (ack?.ok) await safeStorageSet({ museToolsDirectPendingAck: 0 });
      else return;
    }
    if (!(await inDesignatedReportRoom())) return;
    const res = await safeSendMessage({ type: "muse-tools-direct-get", id: selfId,
      after: Number(cfg?.museToolsDirectLastId) || 0 });
    const direct = res?.direct;
    if (!res?.ok || !direct || !String(direct.content || "").trim()) return;
    const directId = Number(direct.id) || 0;
    if (directId <= (Number(cfg?.museToolsDirectLastId) || 0)) return;
    const sent = await insertAndSendChatAsync(String(direct.content).trim());
    if (!sent) return; // 실패 시 lastId 전진·ack 없음, 다음 주기 재시도
    await safeStorageSet({ museToolsDirectLastId: directId, museToolsDirectPendingAck: directId });
    const ack = await safeSendMessage({ type: "muse-tools-direct-ack-post", id: selfId, directId });
    if (ack?.ok) await safeStorageSet({ museToolsDirectPendingAck: 0 });
    if (selfId === "1") safeSendMessage({ type: "muse-tools-leader-instruction-ack", directId });
    } finally { directBusy = false; }
  }

  let msgBusy = false;
  async function pollMsg() {
    if (msgBusy) return;
    msgBusy = true;
    try {
      const cfg = await safeStorageGet({ museToolsSelfId: "", museToolsMsgWindowToken: "", museToolsMsgRegistered: false,
        museToolsPendingWindowToken: "", museToolsPendingWindowTokenAt: 0, museToolsTokenRotatedAt: 0 });
      let selfId = cfg?.museToolsSelfId || "";
      if (!selfId) {
        // 자기 ID가 저장 안 된 창은 버전 보고와 같은 방식으로 아바타 이름을
        // 서버 사원 표와 맞춰 자기 ID를 정한다.
        try {
          const avatarName = String(document.querySelector("[data-hatch-avatar-interaction][aria-label]")?.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
          const dirRes = await safeSendMessage({ type: "muse-tools-usage-names-get", bases: ["https://center.tailf3bf7b.ts.net"] });
          const rows = dirRes?.data?.usage;
          if (avatarName && dirRes?.ok && Array.isArray(rows)) {
            const mine = rows.find((row) => String(row.name || "") === avatarName
              || String(row.name || "").replace(/사원$/, "") === avatarName.replace(/사원$/, ""));
            if (mine?.id) {
              selfId = String(mine.id);
              await safeStorageSet({ museToolsSelfId: selfId, museToolsSelfName: avatarName });
            }
          }
        } catch {}
      }
      if (!sharedWindow.__museToolsMsgDiag) {
        sharedWindow.__museToolsMsgDiag = true;
        safeSendMessage({ type: "muse-tools-approval-card-stuck-report",
          label: "msg-diag selfId=" + selfId + " registered=" + Boolean(cfg?.museToolsMsgRegistered) + " hasToken=" + Boolean(cfg?.museToolsMsgWindowToken),
          roomId: location.pathname, cardVisibleMs: 0, reloadCount: 0, at: new Date().toISOString() });
      }
      if (!selfId) return;
      let token = cfg?.museToolsMsgWindowToken || "";
      if (!token) {
        const bytes = new Uint8Array(32);
        crypto.getRandomValues(bytes);
        token = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
        await safeStorageSet({ museToolsMsgWindowToken: token, museToolsMsgRegistered: false });
      }
      // 승인된 교체 토큰이 있으면 자동으로 적용한다(등록 확인 뒤에만 바꾼다).
      // 등록 요청은 서버에서 30분 뒤 만료하므로, 승인이 늦어 만료된
      // pendingToken은 버리고 새 토큰으로 교체 요청을 다시 낸다.
      // 만료 시각 기록이 없는 옛 pendingToken도 등록이 안 되면 만료로 보고
      // 재요청해, 교체가 영구히 막히지 않게 한다.
      let pendingToken = String(cfg?.museToolsPendingWindowToken || "");
      const pendingAt = Number(cfg?.museToolsPendingWindowTokenAt) || 0;
      let pendingExpired = false;
      if (pendingToken && pendingToken === token) {
        await safeStorageSet({ museToolsPendingWindowToken: "", museToolsPendingWindowTokenAt: 0 });
        pendingToken = "";
      } else if (pendingToken) {
        const d0 = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pendingToken));
        const h0 = [...new Uint8Array(d0)].map((b) => b.toString(16).padStart(2, "0")).join("");
        const reg0 = await safeSendMessage({ type: "muse-tools-msg-register", id: selfId, token: pendingToken, tokenHash: h0 });
        if (reg0?.ok) {
          token = pendingToken;
          pendingToken = "";
          await safeStorageSet({ museToolsMsgWindowToken: token, museToolsPendingWindowToken: "",
            museToolsPendingWindowTokenAt: 0,
            museToolsMsgRegistered: true, museToolsTokenRotatedAt: Date.now() });
        } else if (!pendingAt || Date.now() - pendingAt >= 29 * 60 * 1000) {
          pendingExpired = true;
        }
      }
      // 토큰 자동 교체: 7일이 지나면 새 토큰 교체 요청을 자동으로 낸다.
      // 팀장이 표에서 한 번 승인하면 위 경로로 자동 적용되고 옛 토큰은 무효가 된다.
      // 만료된 교체 요청은 7일 주기를 기다리지 않고 바로 다시 낸다.
      const rotatedAt = Number(cfg?.museToolsTokenRotatedAt) || 0;
      if (token && (pendingExpired
          || (!pendingToken && rotatedAt && Date.now() - rotatedAt > 7 * 24 * 3600 * 1000))) {
        await runOnceAcrossTabs("muse-tools-token-rotate-request", async () => {
          const fresh = await safeStorageGet({ museToolsPendingWindowToken: "",
            museToolsPendingWindowTokenAt: 0, museToolsMsgWindowToken: "" });
          const freshPending = String(fresh?.museToolsPendingWindowToken || "");
          const freshAt = Number(fresh?.museToolsPendingWindowTokenAt) || 0;
          // 다른 탭이 방금 낸 새 요청이 있으면 그 요청을 그대로 쓴다.
          if (freshPending && freshPending !== pendingToken && freshAt
              && Date.now() - freshAt < 29 * 60 * 1000) return;
          const curToken = String(fresh?.museToolsMsgWindowToken || "") || token;
          const bytes2 = new Uint8Array(32); crypto.getRandomValues(bytes2);
          const newToken2 = [...bytes2].map((b) => b.toString(16).padStart(2, "0")).join("");
          const d2 = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(newToken2));
          const h2 = [...new Uint8Array(d2)].map((b) => b.toString(16).padStart(2, "0")).join("");
          // 먼저 저장해 다른 탭이 같은 pending을 보게 하고, 되읽어 내 것인지 확인한다.
          await safeStorageSet({ museToolsPendingWindowToken: newToken2,
            museToolsPendingWindowTokenAt: Date.now() });
          await new Promise((resolve) => setTimeout(resolve, 300));
          const check = await safeStorageGet({ museToolsPendingWindowToken: "" });
          if (String(check?.museToolsPendingWindowToken || "") !== newToken2) return;
          const req2 = await safeSendMessage({ type: "muse-tools-register-request", id: selfId, token: curToken, oldToken: curToken, tokenHash: h2 });
          if (!req2?.ok) {
            // 요청 자체가 실패하면 만료로 표시해 다음 주기에 다시 요청한다.
            await safeStorageSet({ museToolsPendingWindowTokenAt: 0 });
          }
        });
      }
      if (!rotatedAt) await safeStorageSet({ museToolsTokenRotatedAt: Date.now() });
      // 항목 5(검수 #112): 시작 시 무조건 등록하지 않는다. 먼저 읽고,
      // 401 응답을 받은 창만 토큰 해시를 재등록한다(아래 401 처리).
      let res = await safeSendMessage({ type: "muse-tools-msg-inbox", id: selfId, token });
      if (res?.status === 401) {
        // 등록 표시만 믿지 않는다. 해시를 다시 등록하고 한 번만 다시 읽는다.
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
        const tokenHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
        const reg = await safeSendMessage({ type: "muse-tools-msg-register", id: selfId, tokenHash });
        if (reg?.ok) {
          await safeStorageSet({ museToolsMsgRegistered: true });
          res = await safeSendMessage({ type: "muse-tools-msg-inbox", id: selfId, token });
        } else if (reg?.status === 403) {
          // 팀장 토큰이 없어 바로 등록이 안 되면 등록 요청을 남긴다.
          // 팀장이 표에서 한 번 승인하면 다음 확인에서 자동으로 등록된다.
          await safeSendMessage({ type: "muse-tools-register-request", id: selfId, token, oldToken: token, tokenHash });
          await safeStorageSet({ museToolsMsgRegistered: false });
        } else if (reg?.status === 409) {
          // 같은 창의 다른 탭이 먼저 등록한 경우(409)는 반복 시도하지 않는다.
          await safeStorageSet({ museToolsMsgRegistered: true });
        } else {
          await safeStorageSet({ museToolsMsgRegistered: false });
        }
      }
      const msg = res?.ok && Array.isArray(res.messages) ? res.messages[0] : null;
      if (!msg) return;
      if (!(await inDesignatedReportRoom())) return;
      let text = String(msg.content || "").trim();
      for (const file of (msg.files || [])) {
        text += "\n파일: " + String(file.path || "") + " (center muse 폴더)";
      }
      const sent = await insertAndSendChatAsync(text);
      if (!sent) return;
      await safeSendMessage({ type: "muse-tools-msg-seen", id: selfId, token, last: Number(msg.no) || 0 });
    } catch (e) {
      try { safeSendMessage({ type: "muse-tools-approval-card-stuck-report",
        label: "msg-poll 오류 " + String(e?.name || "") + " " + String(e?.message || e).slice(0, 200),
        roomId: location.pathname, cardVisibleMs: 0, reloadCount: 0, at: new Date().toISOString() }); } catch {}
    } finally { msgBusy = false; }
  }
  async function reportVersion() {
    const cfg = await safeStorageGet({ museToolsSelfId: "" });
    let selfId = cfg?.museToolsSelfId || "";
    if (!selfId) {
      // 자기 ID가 저장 안 된 창은 아바타 이름을 서버 사원 표와 맞춰
      // 자기 ID를 정하고 저장한 뒤 보고한다. 안 그러면 그 창 버전이
      // 사원 현황에 영원히 안 뜬다.
      try {
        const avatarName = String(document.querySelector("[data-hatch-avatar-interaction][aria-label]")?.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
        const res = await safeSendMessage({ type: "muse-tools-usage-names-get", bases: ["https://center.tailf3bf7b.ts.net"] });
        const rows = res?.data?.usage;
        if (avatarName && res?.ok && Array.isArray(rows)) {
          const mine = rows.find((row) => String(row.name || "") === avatarName
            || String(row.name || "").replace(/사원$/, "") === avatarName.replace(/사원$/, ""));
          if (mine?.id) {
            selfId = String(mine.id);
            await safeStorageSet({ museToolsSelfId: selfId, museToolsSelfName: avatarName });
          }
        }
      } catch {}
    }
    if (!selfId) return;
    ensureRulesAck(selfId);
    const st = await safeStorageGet({ museToolsDirectLastId: 0, museToolsBroadcastLastId: 0,
      museToolsUsageAutoOff: false, museToolsMsgRegistered: false, museToolsRulesHash: "" });
    safeSendMessage({ type: "muse-tools-version-post", bases: ["https://center.tailf3bf7b.ts.net"], id: selfId,
      version: sharedWindow.__museToolsTampermonkey?.version || "",
      installedVersion: sharedWindow.__museToolsInstalledVersion || "",
      status: { at: new Date().toISOString(),
        directLastId: Number(st?.museToolsDirectLastId) || 0,
        broadcastLastId: Number(st?.museToolsBroadcastLastId) || 0,
        usageAutoOff: Boolean(st?.museToolsUsageAutoOff),
        tokenRegistered: Boolean(st?.museToolsMsgRegistered),
        rulesAcked: Boolean(st?.museToolsRulesHash),
        reportRoomName: (await reportRoomState()).name,
        reportRoomPresent: (await reportRoomState()).present } });
  }
  sharedWindow.__museToolsPollBroadcast = pollBroadcast;
  sharedWindow.__museToolsPollDirect = pollDirect;
  sharedWindow.__museToolsPollMsg = pollMsg;
  // 항목 5(검수 #112): pollBroadcast·pollDirect·pollMsg와 버전 보고도
  // 1번 창이 먼저 시작하고 나머지 창은 30초 뒤에 시작한다.
  (async () => {
    let delay = 0;
    try {
      const cfg = await safeStorageGet({ museToolsSelfId: "" });
      const selfId = String(cfg?.museToolsSelfId || "");
      delay = (!selfId || selfId === "1") ? 0 : 30000;
    } catch {}
    setTimeout(() => {
      reportVersion();
      setInterval(reportVersion, 15000);
      setTimeout(() => { pollBroadcast(); pollDirect(); pollMsg(); }, 2000);
      setInterval(() => { pollBroadcast(); pollDirect(); pollMsg(); }, 5000);
    }, delay);
  })();

  const gear = document.createElement("button");
  gear.type = "button";
  gear.id = "muse-tools-settings-button";
  claimIcon(gear);
  gear.title = "뮤즈 도구 설정";
  gear.setAttribute("aria-label", "뮤즈 도구 설정");
  gear.style.cssText = "width:44px;height:44px;border:0;border-radius:50%;background:transparent;color:#eee;display:grid;place-items:center;cursor:pointer;padding:0;z-index:2147483647";
  gear.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>';
  document.documentElement.appendChild(gear);
  let iconDivider = document.createElement("div");
  iconDivider.id = "muse-tools-icon-divider";
  claimIcon(iconDivider);
  iconDivider.style.cssText = "width:28px;height:1px;background:#555;margin:4px auto;flex:none";
  let iconDividerCloneSignature = "";
  // 기본 구분선을 그대로 복사해 우리 자리에 쓴다. 색·여백은 직접 정하지 않는다.
  function refreshIconDivider() {
    const source = document.querySelector('[data-testid="hatch-spaces-dock-divider"]');
    if (!source || source === iconDivider || source.closest("#muse-tools-settings-panel")) return;
    const signature = source.outerHTML;
    if (signature === iconDividerCloneSignature && iconDivider.dataset.museToolsDividerClone === "1") return;
    const clone = source.cloneNode(true);
    clone.removeAttribute("data-testid");
    clone.id = "muse-tools-icon-divider";
    claimIcon(clone);
    clone.dataset.museToolsDividerClone = "1";
    if (iconDivider.isConnected) iconDivider.replaceWith(clone);
    iconDivider = clone;
    iconDividerCloneSignature = signature;
  }

  let savedCircle = null;
  function attachUsageCircle() {
    const circle = document.getElementById("muse-tools-usage-circle") || savedCircle;
    if (circle) savedCircle = circle;
    return circle;
  }

  function findPlusButton() {
    const candidates = [...document.querySelectorAll("button,a,[role='button']")]
      .filter((el) => !el.closest("#muse-tools-settings-panel"))
      .filter(isVisible)
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.left < 90 && r.bottom < innerHeight - 120 && r.width >= 16 && r.width <= 90 && r.height >= 16 && r.height <= 90;
      });
    const label = (el) => clean([el.innerText, el.getAttribute("aria-label"), el.title,
      el.getAttribute("data-testid")].filter(Boolean).join(" "));
    return candidates.find((el) => label(el) === "+" || /새 채팅|새 대화|new chat|new conversation|채팅 추가|대화 추가/i.test(label(el)))
      || candidates.find((el) => {
        const svg = el.querySelector("svg");
        if (!svg) return false;
        const html = svg.innerHTML.replace(/\s+/g, "");
        // lucide plus 계열: 세로선+가로선
        return /M12 5v14M5 12h14|M12 4v16M4 12h16|M12 6v12M6 12h12|M12 3v18M3 12h18|M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z/.test(html) || (svg.querySelectorAll('path,line').length >= 2 && /plus/i.test(svg.getAttribute('class') || ''));
      })
      || null;
  }

  // 아이콘 소유권 판정: 소유 표시 없는 아이콘(확장 프로그램본)이 있으면
  // Tampermonkey 쪽이 양보하고, 더 새 버전(같은 버전이면 토큰이 큰 쪽)
  // 인스턴스의 아이콘이 있으면 진 쪽으로 보고 배치를 중단한다.
  // 이긴 경우에만 나머지 중복을 지워 각각 하나만 남긴다.
  function resolveIconOwnership(circle) {
    const mine = new Map([
      ["muse-tools-settings-button", gear],
      ["muse-tools-usage-circle", circle],
      ["muse-tools-icon-divider", iconDivider]
    ]);
    let yielded = false;
    let stopped = false;
    for (const [id, myNode] of mine) {
      for (const node of document.querySelectorAll(`#${id}`)) {
        if (node === myNode) continue;
        const owner = node.dataset?.museToolsOwner || "";
        if (!owner) { yielded = true; continue; }
        if (owner === instanceToken) continue;
        const cmp = compareScriptVersions(node.dataset?.museToolsOwnerVersion || "", SCRIPT_VERSION);
        if (cmp > 0 || (cmp === 0 && owner > instanceToken)) stopped = true;
      }
    }
    if (yielded || stopped) {
      iconYielded = yielded;
      iconStopped = stopped;
      for (const node of mine.values()) {
        if (node?.dataset?.museToolsOwner === instanceToken) node.remove();
      }
      return false;
    }
    for (const [id, myNode] of mine) {
      const nodes = [...document.querySelectorAll(`#${id}`)];
      const survivor = myNode && nodes.includes(myNode) ? myNode : nodes[0];
      for (const node of nodes) if (node !== survivor) node.remove();
      if (id === "muse-tools-icon-divider" && survivor && survivor !== iconDivider) iconDivider = survivor;
      if (id === "muse-tools-usage-circle" && survivor) savedCircle = survivor;
    }
    return true;
  }

  function placeIcons() {
    // 정리된 옛 인스턴스의 주기·관찰자 이어짐이 아이콘을 다시 넣지 않게 한다.
    if (tornDown || iconYielded || iconStopped) return;
    refreshIconDivider();
    if (!resolveIconOwnership(attachUsageCircle())) return;
    const dock = document.querySelector('[data-hatch-dock-primary-list]');
    const chat = document.querySelector('[data-testid="hatch-nav-chat"]') || document.querySelector('[data-hatch-system-lottie-poster="SystemChat"]')?.closest('a');
    const circle = attachUsageCircle();
    // 목록(dock)은 my-auto라 세로 가운데에 있다. 그 안에 넣으면 아이콘도 가운데로 내려간다.
    // 목록 밖 위쪽, 목록 바로 앞에 동그라미·설정·구분선 순서로 넣어 제일 위에 둔다.
    let parent = null;
    let anchor = null;
    if (dock?.parentElement) {
      parent = dock.parentElement;
      anchor = dock;
    } else if (chat?.parentElement) {
      parent = chat.parentElement;
      anchor = chat;
    }
    if (!parent) return;
    gear.style.position = "static"; gear.style.width = "44px"; gear.style.height = "44px"; gear.style.minWidth = "44px"; gear.style.minHeight = "44px"; gear.style.display = "grid"; gear.style.placeItems = "center"; gear.style.background = "transparent"; gear.style.margin = "6px auto"; gear.style.flex = "none"; gear.style.visibility = "visible"; gear.style.opacity = "1"; gear.style.alignSelf = "center";
    if (circle) { circle.style.position = "relative"; circle.style.left = "auto"; circle.style.bottom = "auto"; circle.style.width = "28px"; circle.style.height = "28px"; circle.style.minWidth = "28px"; circle.style.minHeight = "28px"; circle.style.margin = "14px auto"; circle.style.alignSelf = "center"; circle.style.display = "flex"; circle.style.flex = "none"; circle.style.visibility = "visible"; circle.style.opacity = "1"; circle.style.boxSizing = "border-box"; circle.style.border = "2.5px solid #ddd"; }
    if (iconDivider.dataset.museToolsDividerClone !== "1") {
      iconDivider.style.position = "static"; iconDivider.style.flex = "none"; iconDivider.style.visibility = "visible"; iconDivider.style.opacity = "1"; iconDivider.style.alignSelf = "center";
    }
    const order = [circle, gear, iconDivider].filter(Boolean);
    const anchorIndex = anchor ? [...parent.children].indexOf(anchor) : parent.children.length;
    const inPlace = order.every((node, i) => parent.children[anchorIndex - order.length + i] === node);
    if (!inPlace) {
      for (const node of order) parent.insertBefore(node, anchor);
    }
  }

  // 플로팅 설정 화면
  let panel = null;
  let overlapTimer = null;
  let panelLiveTimer = null;

  let panelOutsideHandler = null;
  function closePanel() {
    if (panelOutsideHandler) { document.removeEventListener("pointerdown", panelOutsideHandler, true); panelOutsideHandler = null; }
    if (overlapTimer) { clearInterval(overlapTimer); overlapTimer = null; }
    if (panelLiveTimer) { clearInterval(panelLiveTimer); panelLiveTimer = null; }
    panel?.remove();
    panel = null;
  }

  function checkOverlap() {
    if (!panel?.isConnected) return;
    const pr = panel.getBoundingClientRect();
    const clash = [...document.querySelectorAll("button,[role='button']")]
      .filter((el) => !el.closest("#muse-tools-settings-panel,#muse-tools-settings-button,#muse-tools-usage-circle"))
      .filter(isVisible)
      .filter((el) => /^(허용|거부|수락|거절|accept|decline|reject)$/i.test(clean(el.innerText || el.getAttribute("aria-label"))))
      .some((el) => {
        const r = el.getBoundingClientRect();
        return r.left < pr.right && r.right > pr.left && r.top < pr.bottom && r.bottom > pr.top;
      });
    if (clash) { panel.style.left = "76px"; } // 겹쳐도 닫지 않고 비킨다
  }

  const el = (tag, style, text) => {
    const node = document.createElement(tag);
    if (style) node.style.cssText = style;
    if (text != null) node.textContent = text;
    return node;
  };

  function switchRow(label, checked, onChange) {
    let on = Boolean(checked);
    const row = el("button", "display:flex;align-items:center;gap:8px;width:100%;padding:5px 0;border:0;background:transparent;color:#eee;cursor:pointer;font-size:13px;text-align:left");
    row.type = "button"; row.setAttribute("role", "switch"); row.setAttribute("aria-checked", String(on));
    const track = el("span", "width:36px;height:20px;border-radius:999px;position:relative;flex:none;background:" + (on ? "#7b5ea7" : "#4a4a4a"));
    const knob = el("span", "position:absolute;top:2px;width:16px;height:16px;border-radius:50%;background:#fff;left:" + (on ? "18px" : "2px"));
    track.appendChild(knob);
    track.style.marginLeft = "auto"; row.append(el("span", "flex:1;min-width:0", label), track);
    row.addEventListener("click", () => {
      on = !on; row.setAttribute("aria-checked", String(on));
      track.style.background = on ? "#7b5ea7" : "#4a4a4a"; knob.style.left = on ? "18px" : "2px";
      onChange(on);
    });
    return row;
  }

  // 설정 화면 구분선은 위아래 간격을 전부 같은 값으로 통일한다.
  const DIVIDER_GAP = "8px";
  const divider = () => el("div", `margin:${DIVIDER_GAP} 0;border-top:1px solid #3a3a3a`);
  function section(title) {
    const box = el("section", `border-top:1px solid #3a3a3a;padding:${DIVIDER_GAP} 0 0;margin:${DIVIDER_GAP} 0 0`);
    if (title) box.appendChild(el("h3", "margin:0 0 4px;font-size:13px;color:#fff", title));
    return box;
  }

  async function openPanel() {
    if (panel && !panel.isConnected) panel = null;
    if (panel) { closePanel(); return; }
    // 확장 업데이트 자동 새로고침 뒤에도 설정 버튼을 누르면 바로 나타나게,
    // 저장소를 읽기 전에 패널 껍데기부터 먼저 띄운다.
    // 사용량 표가 한 줄씩 보이게 가로를 넓힌다.
    panel = el("div", "position:fixed;left:76px;bottom:20px;z-index:2147483646;width:700px;min-width:600px;max-width:calc(100vw - 92px);max-height:88vh;overflow:auto;resize:vertical;min-height:220px;box-sizing:border-box;padding:14px 16px;border:1px solid #444;border-radius:8px;background:rgba(24,24,24,.97);color:#eee;font:13px/1.5 system-ui,sans-serif;box-shadow:0 8px 30px #000a");
    panel.id = "muse-tools-settings-panel";
    (document.body || document.documentElement).appendChild(panel);
    const thisPanel = panel;
    // 설정 창 바깥을 클릭하면 닫는다(톱니 버튼 클릭은 토글에 맡긴다).
    panelOutsideHandler = (event) => {
      if (!panel || panel !== thisPanel) return;
      if (thisPanel.contains(event.target)) return;
      if (event.target.closest?.("#muse-tools-settings-button")) return;
      closePanel();
    };
    document.addEventListener("pointerdown", panelOutsideHandler, true);
    let cfg;
    try { cfg = await safeStorageGet(DEFAULTS); } catch { if (panel === thisPanel) closePanel(); return; }
    if (!cfg || typeof cfg !== "object") { if (panel === thisPanel) closePanel(); return; }
    if (panel !== thisPanel || !thisPanel.isConnected) return; // 기다리는 동안 닫혔으면 다시 열지 않는다
    const panelError = el("p", "color:#f99;font-size:12px", "");
    // 항목 3(검수 #112): 패널이 닫힌 동안 저장된 마지막 오류를 열어 볼 때 표시한다.
    try {
      const saved = await safeStorageGet({ museToolsLastServerError: "" });
      const lastError = String(sharedWindow.__museToolsLastServerError || saved?.museToolsLastServerError || "");
      if (lastError) panelError.textContent = "오류: " + lastError;
    } catch {}
    panelError.id = "muse-tools-panel-error";
    sharedWindow.__museToolsSafeSection = (fn) => { try { fn(); } catch (e) { sharedWindow.__museToolsPanelError(e); } };
    panel.appendChild(panelError);
    sharedWindow.__museToolsPanelError = (e) => { panelError.textContent = "오류: " + (e?.name || "Error") + ": " + (e?.message || e); };
    if (cfg.museToolsSettingsPanelPos) { panel.style.left = Math.min(Math.max(0, cfg.museToolsSettingsPanelPos.left), Math.max(0, innerWidth - Math.min(700, innerWidth - 92))) + "px"; panel.style.top = Math.min(Math.max(0, cfg.museToolsSettingsPanelPos.top), Math.max(0, innerHeight - 200)) + "px"; panel.style.bottom = "auto"; if (cfg.museToolsSettingsPanelPos.height) { panel.style.height = cfg.museToolsSettingsPanelPos.height + "px"; panel.dataset.savedHeight = cfg.museToolsSettingsPanelPos.height + "px"; } }

    const head = el("div", "display:flex;align-items:center;gap:8px");
    head.append(el("strong", "flex:1;font-size:15px", "뮤즈 도구 설정"));
    head.style.cursor = "move"; head.style.touchAction = "none";
    const minimize = el("button", "border:0;background:transparent;color:#eee;font-size:18px;cursor:pointer;padding:2px 6px", "−");
    minimize.type = "button"; minimize.title = "최소화";
    let minimized = false;
    minimize.addEventListener("click", () => {
      minimized = !minimized;
      if (minimized && maximized) { maximized = false; }
      bodyBox.style.display = minimized ? "none" : ""; maximize.style.display = minimized ? "none" : "";
      minimize.textContent = minimized ? "+" : "−";
      panel.style.height = minimized ? "auto" : (panel.dataset.savedHeight || panel.dataset.prevHeight || "");
      panel.style.minHeight = minimized ? "0" : "220px";
      panel.style.overflow = minimized ? "hidden" : "auto";
    });
    const close = el("button", "border:0;background:transparent;color:#eee;font-size:18px;cursor:pointer;padding:2px 6px", "×");
    close.type = "button";
    close.title = "닫기";
    close.addEventListener("click", closePanel);
    const maximize = el("button", "border:0;background:transparent;color:#eee;font-size:16px;cursor:pointer;padding:2px 6px", "⛶");
    maximize.type = "button"; maximize.title = "최대화";
    let maximized = false;
    maximize.addEventListener("click", () => {
      if (minimized) { minimized = false; bodyBox.style.display = ""; minimize.textContent = "−"; panel.style.minHeight = "220px"; panel.style.overflow = "auto"; }
      maximized = !maximized;
      minimize.style.display = maximized ? "none" : "";
      if (maximized) { panel.dataset.prevHeight = panel.style.height === "auto" ? (panel.dataset.savedHeight || "") : panel.style.height; panel.style.height = "92vh"; }
      else panel.style.height = panel.dataset.prevHeight || panel.dataset.savedHeight || "";
    });
    head.append(minimize, maximize, close);
    const bodyBox = el("div", "");
    head.addEventListener("pointerdown", (event) => {
      if (event.target.closest("button")) return;
      if (maximized) { maximized = false; minimize.style.display = ""; panel.style.height = panel.dataset.prevHeight || panel.dataset.savedHeight || ""; }
      const rect = panel.getBoundingClientRect();
      const dx = event.clientX - rect.left, dy = event.clientY - rect.top;
      const move = (e) => {
        const left = Math.min(Math.max(0, e.clientX - dx), Math.max(0, innerWidth - panel.offsetWidth));
        const top = Math.min(Math.max(0, e.clientY - dy), Math.max(0, innerHeight - panel.offsetHeight));
        panel.style.left = left + "px"; panel.style.top = top + "px"; panel.style.bottom = "auto";
      };
      const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); const r = panel.getBoundingClientRect(); safeStorageSet({ museToolsSettingsPanelPos: { left: r.left, top: r.top, height: maximized ? Number(panel.dataset.savedHeight?.replace("px","")) || panel.offsetHeight : panel.offsetHeight } }); };
      addEventListener("pointermove", move); addEventListener("pointerup", up);
      sharedWindow.__museToolsRegisterCleanup?.(() => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); });
    });
    panel.append(head, bodyBox);

    const status = el("p", "display:none;margin:8px 0;color:#cdbfe0;font-size:12px");
    const say = (text) => { status.textContent = text; status.style.display = text ? "" : "none"; };

    bodyBox.appendChild(divider());
    const autoAcceptOn = cfg.museToolsAutoAcceptEnabled != null
      ? Boolean(cfg.museToolsAutoAcceptEnabled)
      : Boolean(cfg.museToolsApprovalEnabled) && Boolean(cfg.museToolsFileAcceptEnabled);
    bodyBox.appendChild(switchRow("시스템 승인 자동 허용", autoAcceptOn,
      (on) => safeStorageSet({ museToolsAutoAcceptEnabled: on, museToolsApprovalEnabled: on, museToolsFileAcceptEnabled: on, ...(on ? { museToolsGlobalPaused: false } : {}) })));
    // 선택지 버튼 자동 허용은 기본 켜짐. 가장 최근 assistant 메시지의 [승인] 허용/거부만 고른다.
    bodyBox.appendChild(switchRow("선택지 버튼 자동 허용", cfg.museToolsOptionAutoSelectEnabled !== false,
      (on) => safeStorageSet({ museToolsOptionAutoSelectEnabled: on })));
    // 초대장 승인 자동 허용은 기본 켜짐. 등록 목록에 있는 상대 초대만 수락한다.
    bodyBox.appendChild(switchRow("초대장 승인 자동 허용", cfg.museToolsInviteAutoAcceptEnabled !== false,
      (on) => safeStorageSet({ museToolsInviteAutoAcceptEnabled: on })));
    bodyBox.appendChild(divider());
    const noticeBox = el("div", "margin:0");
    const noticeInput = document.createElement("textarea");
    noticeInput.rows = 4;
    noticeInput.placeholder = "주소(http...)면 주소 내용을, 아니면 메시지 그대로 여덟 창에 보냅니다.";
    noticeInput.setAttribute("aria-label", "전체 발송 메시지 입력");
    noticeInput.value = cfg.museToolsNoticeUrl || "";
    noticeInput.style.cssText = "width:100%;box-sizing:border-box;padding:6px;border:1px solid #555;border-radius:6px;background:#222;color:#eee;resize:vertical";
    noticeInput.addEventListener("input", () => safeStorageSet({ museToolsNoticeUrl: noticeInput.value }));
    const noticeButton = el("button", "flex:none;margin:0;padding:5px 12px;border:1px solid #89749b;border-radius:6px;background:#4b3a58;color:#fff;cursor:pointer", "전체 발송 메시지");
    noticeButton.type = "button";
    const noticeStatus = el("p", "display:none;margin:8px 0 0;color:#cdbfe0;font-size:12px");
    const setNoticeStatus = (text) => { noticeStatus.textContent = text; noticeStatus.style.display = text ? "" : "none"; };
    noticeButton.addEventListener("click", async () => {
      const content = noticeInput.value.trim();
      safeStorageSet({ museToolsNoticeUrl: noticeInput.value });
      if (!content) { setNoticeStatus("메시지를 입력해 주세요."); return; }
      setNoticeStatus("발송 중…");
      const res = await safeSendMessage({ type: "muse-tools-broadcast-post", content });
      if (!res?.ok) {
        setNoticeStatus("전체 발송에 실패했습니다" + (res?.detail ? ": " + res.detail : res?.status ? ": HTTP " + res.status : "."));
        return;
      }
      setNoticeStatus("전체 발송 등록됨" + (res.broadcast?.id ? " (" + res.broadcast.id + ")" : ""));
      sharedWindow.__museToolsPollBroadcast?.(); // 보낸 창도 바로 받는다
    });
    const noticeRow = el("div", "display:flex;flex-direction:column;gap:6px");
    const noticeButtonRow = el("div", "display:flex;justify-content:flex-end");
    noticeButtonRow.appendChild(noticeButton);
    noticeRow.append(noticeInput, noticeButtonRow);
    noticeBox.append(noticeRow, noticeStatus);
    bodyBox.appendChild(noticeBox);

    // 사용량 전송 + 사원 현황 표
    const usageBox = section("사원 현황");
    const usageTitle = usageBox.querySelector("h3");
    if (usageTitle) usageTitle.id = "muse-tools-employee-title";
    // 팀장 지시: 어느 창에서 보내든 팀장 창만 수신하고, 상태는 서버와 동기화한다.
    const leaderBox = el("div", "display:flex;flex-direction:column;gap:6px;margin:8px 0");
    const leaderInput = document.createElement("textarea");
    leaderInput.rows = 3;
    leaderInput.placeholder = "팀장에게만 보낼 지시를 입력하세요.";
    leaderInput.setAttribute("aria-label", "팀장 지시 입력");
    leaderInput.style.cssText = "width:100%;box-sizing:border-box;padding:6px;border:1px solid #555;border-radius:6px;background:#222;color:#eee;resize:vertical";
    const leaderButton = el("button", "flex:none;margin:0;padding:5px 12px;border:1px solid #89749b;border-radius:6px;background:#4b3a58;color:#fff;cursor:pointer", "팀장에게 지시 보내기");
    leaderButton.type = "button";
    const leaderStatus = el("p", "display:none;margin:0;color:#cdbfe0;font-size:12px");
    const setLeaderStatus = (text) => { leaderStatus.textContent = text; leaderStatus.style.display = text ? "" : "none"; };
    const refreshLeaderStatus = async () => {
      const res = await safeSendMessage({ type: "muse-tools-leader-instruction-get" });
      const item = res?.leaderInstruction;
      if (res?.ok && item?.id) setLeaderStatus("최근 팀장 지시 #" + item.id + " · " + (item.status === "received" ? "팀장 창 수신 완료" : "팀장 창 수신 대기"));
    };
    leaderButton.addEventListener("click", async () => {
      const content = leaderInput.value.trim();
      if (!content) { setLeaderStatus("지시를 입력해 주세요."); return; }
      setLeaderStatus("전송 중…");
      const res = await safeSendMessage({ type: "muse-tools-leader-instruction-post", content });
      if (!res?.ok) { setLeaderStatus("팀장 지시 전송에 실패했습니다" + (res?.status ? ": HTTP " + res.status : ".")); return; }
      leaderInput.value = "";
      setLeaderStatus("팀장 지시 등록됨" + (res.leaderInstruction?.id ? " (#" + res.leaderInstruction.id + ", 팀장 창 수신 대기)" : ""));
    });
    const leaderButtonRow = el("div", "display:flex;justify-content:flex-end");
    leaderButtonRow.appendChild(leaderButton);
    leaderBox.append(leaderInput, leaderButtonRow, leaderStatus);
    usageBox.appendChild(leaderBox);
    refreshLeaderStatus();
    const leaderSyncTimer = setInterval(() => {
      if (!document.contains(leaderBox)) { clearInterval(leaderSyncTimer); return; }
      refreshLeaderStatus();
    }, 5000);
    usageBox.appendChild(switchRow("사용량 전송", cfg.museToolsUsageSendEnabled,
      (on) => safeStorageSet({ museToolsUsageSendEnabled: on, museToolsUsageAutoOff: false, museToolsUsageFailCount: 0 })));
    const usagePeriodRow = el("div", "display:flex;align-items:center;gap:6px;flex-wrap:nowrap;margin:8px 0;font-size:12px;color:#bbb");
    const usagePeriodInput = document.createElement("input");
    usagePeriodInput.type = "number"; usagePeriodInput.min = "1"; usagePeriodInput.max = "1440"; usagePeriodInput.step = "1";
    usagePeriodInput.value = String(Math.max(1, Number(cfg.museToolsUsageCheckMinutes) || 15));
    usagePeriodInput.style.cssText = "width:56px;box-sizing:border-box;padding:4px;border:1px solid #555;border-radius:5px;background:#222;color:#eee";
    usagePeriodInput.addEventListener("input", () => { const v = Math.min(1440, Math.max(1, Number(usagePeriodInput.value) || 15)); safeStorageSet({ museToolsUsageCheckMinutes: v }); });
    const retryRow = usagePeriodRow;
    retryRow.id = "muse-tools-usage-send-row";
    const failLimitInput = document.createElement("input");
    failLimitInput.type = "number"; failLimitInput.min = "1"; failLimitInput.max = "99"; failLimitInput.step = "1";
    failLimitInput.value = String(Math.max(1, Number(cfg.museToolsUsageFailLimit) || 3));
    failLimitInput.style.cssText = "width:48px;box-sizing:border-box;padding:4px;border:1px solid #555;border-radius:5px;background:#222;color:#eee";
    failLimitInput.addEventListener("input", () => { const v = Math.min(99, Math.max(1, Number(failLimitInput.value) || 3)); safeStorageSet({ museToolsUsageFailLimit: v }); });
    const retryMinutesInput = document.createElement("input");
    retryMinutesInput.type = "number"; retryMinutesInput.min = "1"; retryMinutesInput.max = "1440"; retryMinutesInput.step = "1";
    retryMinutesInput.value = String(Math.max(1, Number(cfg.museToolsUsageRetryMinutes) || 30));
    retryMinutesInput.style.cssText = "width:56px;box-sizing:border-box;padding:4px;border:1px solid #555;border-radius:5px;background:#222;color:#eee";
    retryMinutesInput.addEventListener("input", () => { const v = Math.min(1440, Math.max(1, Number(retryMinutesInput.value) || 30)); safeStorageSet({ museToolsUsageRetryMinutes: v }); });
    const serverInput = document.createElement("input");
    serverInput.type = "text";
    serverInput.placeholder = "기본 https://center.tailf3bf7b.ts.net";
    serverInput.value = cfg.museToolsUsageServer || "";
    serverInput.style.cssText = "flex:1;min-width:0;width:auto;box-sizing:border-box;padding:6px;border:1px solid #555;border-radius:6px;background:#222;color:#eee";
    serverInput.addEventListener("change", async () => {
      const value = serverInput.value.trim();
      await safeStorageSet({ museToolsUsageServer: value });
      if (value) {
        try { await chrome.permissions?.request({ origins: [new URL(value).origin + "/*"] }); } catch {}
      }
      loadNames();
    });
    // 사용량 전송 한 줄 순서: 주소 입력칸, 주기, 실패, 재시도
    const serverLink = el("a", "flex:none;white-space:nowrap;color:#9fd8ff;text-decoration:underline;cursor:pointer", "서버 주소");
    serverLink.href = (normalizeUsageServer(serverInput.value.trim()) || "https://center.tailf3bf7b.ts.net") + "/";
    serverLink.target = "_blank";
    serverLink.rel = "noopener noreferrer";
    serverInput.addEventListener("change", () => {
      serverLink.href = (normalizeUsageServer(serverInput.value.trim()) || "https://center.tailf3bf7b.ts.net") + "/";
    });
    retryRow.append(
      serverLink,
      serverInput,
      el("span", "flex:none;white-space:nowrap", "주기"), usagePeriodInput, el("span", "flex:none;white-space:nowrap", "분"),
      el("span", "flex:none;white-space:nowrap", "실패"), failLimitInput, el("span", "flex:none;white-space:nowrap", "회"),
      el("span", "flex:none;white-space:nowrap", "재시도"), retryMinutesInput, el("span", "flex:none;white-space:nowrap", "분"));
    usageBox.appendChild(retryRow);
    // 내 이름 선택: 고른 이름에 붙은 ID가 자기 ID가 되고, 어느 방에서
    // 사용량을 읽든 그 ID로 전송한다. 선택 전에는 전송하지 않는다.
    const selfRow = el("div", "display:flex;align-items:center;gap:6px;flex-wrap:nowrap;margin:8px 0 0;font-size:12px;color:#bbb");
    selfRow.id = "muse-tools-self-row";
    const selfSelect = document.createElement("select");
    selfSelect.id = "muse-tools-self-select";
    selfSelect.style.cssText = "padding:4px;border:1px solid #555;border-radius:5px;background:#222;color:#eee;font-size:12px";
    const selfHint = el("span", "flex:none;white-space:nowrap;color:#ffd479", "");
    const tokenRotateButton = el("button", "flex:none;padding:4px 8px;border:1px solid #555;border-radius:6px;background:#333;color:#fff;cursor:pointer;font-size:11px;white-space:nowrap", "창 토큰 교체");
    tokenRotateButton.type = "button";
    tokenRotateButton.addEventListener("click", async () => {
      const cfgT = await safeStorageGet({ museToolsSelfId: "", museToolsMsgWindowToken: "" });
      const myId = String(cfgT?.museToolsSelfId || selfId || "");
      const oldToken = String(cfgT?.museToolsMsgWindowToken || "");
      if (!myId || !oldToken) { say("창 토큰 교체 실패: 자기 ID나 기존 토큰이 없습니다."); return; }
      const bytes = new Uint8Array(32); crypto.getRandomValues(bytes);
      const newToken = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(newToken));
      const tokenHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      // 교체는 팀장 승인 뒤 자동으로 적용된다. 승인 전에는 옛 토큰을 쓴다.
      const reg = await safeSendMessage({ type: "muse-tools-register-request", id: myId, token: oldToken, oldToken, tokenHash });
      if (reg?.ok) {
        await safeStorageSet({ museToolsPendingWindowToken: newToken,
          museToolsPendingWindowTokenAt: Date.now() });
        say("창 토큰 교체 요청을 보냈습니다. 팀장이 표에서 승인하면 자동으로 교체됩니다.");
      } else say("창 토큰 교체 요청 실패: " + (reg?.error || reg?.status || "연결 실패"));
    });
    selfRow.append(el("span", "flex:none;white-space:nowrap", "내 이름"), selfSelect, selfHint, tokenRotateButton);
    usageBox.appendChild(selfRow);
    // 보고 사이드 채팅 이름: 내 이름 줄 아래 한 줄, 입력하면 바로 저장,
    // 오른쪽에 있음·없음 표시. 기존 설정 스타일과 통일한다.
    const reportRoomRow = el("div", "display:flex;align-items:center;gap:6px;flex-wrap:nowrap;margin:8px 0 0;font-size:12px;color:#bbb");
    reportRoomRow.id = "muse-tools-report-room-row";
    const reportRoomInput = document.createElement("input");
    reportRoomInput.type = "text";
    reportRoomInput.value = String(cfg.museToolsReportRoomName || "").trim() || "사원 보고";
    reportRoomInput.setAttribute("aria-label", "보고 사이드 채팅 이름");
    reportRoomInput.style.cssText = "flex:1;min-width:0;box-sizing:border-box;padding:4px;border:1px solid #555;border-radius:5px;background:#222;color:#eee;font-size:12px";
    const reportRoomPresent = el("span", "flex:none;white-space:nowrap", "");
    const refreshReportRoomPresent = async () => {
      try {
        const state = await sharedWindow.__museToolsReportRoomState?.({ museToolsReportRoomName: reportRoomInput.value });
        reportRoomPresent.textContent = state?.present ? "있음" : "없음";
        reportRoomPresent.style.color = state?.present ? "#9fd89f" : "#ffd479";
      } catch { reportRoomPresent.textContent = "없음"; }
    };
    reportRoomInput.addEventListener("input", () => {
      safeStorageSet({ museToolsReportRoomName: reportRoomInput.value.trim() });
      refreshReportRoomPresent();
    });
    reportRoomRow.append(el("span", "flex:none;white-space:nowrap", "보고 사이드 채팅"), reportRoomInput, reportRoomPresent);
    usageBox.appendChild(reportRoomRow);
    refreshReportRoomPresent();
    let selfId = cfg.museToolsSelfId || "";
    let selfName = cfg.museToolsSelfName || "";
    const refreshSelfSelect = (entries) => {
      const named = (entries || []).filter(([id, row]) => String(row?.name || row?.label || "").trim() && !String(id).startsWith("__missing__:"));
      selfSelect.replaceChildren();
      const blank = document.createElement("option");
      blank.value = ""; blank.textContent = "선택하세요";
      selfSelect.appendChild(blank);
      for (const [id, row] of named) {
        const opt = document.createElement("option");
        opt.value = String(id);
        opt.textContent = String(row.name || row.label).trim();
        selfSelect.appendChild(opt);
      }
      if (selfId && !named.some(([id]) => String(id) === selfId)) {
        const opt = document.createElement("option");
        opt.value = selfId; opt.textContent = selfName || selfId.slice(0, 8);
        selfSelect.appendChild(opt);
      }
      selfSelect.value = selfId;
      selfHint.textContent = selfId ? "" : (sharedWindow.__museToolsSelfAutoFailed ? "자동으로 못 찾아 직접 골라 주세요" : "선택 전에는 사용량을 보내지 않습니다");
    };
    const cachedDirectory = (cfg.museToolsRegisteredDirectory || []).filter((row) => row?.id && row?.name);
    refreshSelfSelect(cachedDirectory.map((row) => [row.id, row]));
    // 내 이름 자동 매칭: 이름=번호 표를 이용해 이 창의 뮤즈 이름을 찾아
    // 선택 없이 자기 ID를 정한다. 저장소와 같은 주소 API 응답에서
    // 이름 항목만 읽고, 하나만 맞을 때 저장한다.
    if (!selfId) {
      (async () => {
        const variants = new Map();
        for (const row of cachedDirectory) {
          variants.set(row.name, row.id);
          variants.set(String(row.name).replace(/사원$/, ""), row.id);
          variants.set(String(row.name).replace(/사원$/, "") + "사원", row.id);
        }
        const found = new Set();
        // 아바타 버튼의 aria-label이 이 창의 뮤즈 이름이다.
        try {
          const avatar = document.querySelector("[data-hatch-avatar-interaction][aria-label]");
          const id = variants.get((avatar?.getAttribute("aria-label") || "").trim());
          if (id) found.add(id);
        } catch {}
        const scanText = (text) => {
          if (!text || text.length > 2000000) return;
          for (const m of String(text).matchAll(/"(?:name|assistantName|museName|displayName|agentName)"\s*:\s*"([^"]{1,30})"/g)) {
            const id = variants.get(m[1].trim());
            if (id) found.add(id);
          }
        };
        try {
          for (const store of found.size ? [] : [localStorage, sessionStorage]) {
            for (let i = 0; i < store.length; i++) {
              const key = store.key(i);
              if (key && !key.startsWith("museTools")) scanText(store.getItem(key));
            }
          }
        } catch {}
        try {
          for (const script of found.size ? [] : document.querySelectorAll("script")) scanText(script.textContent);
          for (const node of found.size ? [] : document.querySelectorAll("[aria-label], [title], img[alt]")) {
            for (const attr of ["aria-label", "title", "alt"]) {
              const label = (node.getAttribute?.(attr) || "").trim();
              const id = variants.get(label);
              if (id) found.add(id);
            }
          }
        } catch {}
        for (const path of ["/api/me", "/api/profile", "/api/user", "/api/session", "/api/auth/session"]) {
          if (found.size) break;
          try {
            const res = await fetch(path, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(2000) });
            if (res.ok) scanText(await res.text());
          } catch {}
        }
        if (found.size === 1) {
          selfId = [...found][0];
          selfName = fallbackDirectory.find((row) => row.id === selfId)?.name || "";
          await safeStorageSet({ museToolsSelfId: selfId, museToolsSelfName: selfName });
          refreshSelfSelect(fallbackDirectory.map((row) => [row.id, row]));
          say(`내 이름을 ${selfName}으로 자동 정했습니다.`);
          try { await sharedWindow.__museToolsUsage?.read?.(true); } catch {}
          loadNames();
        } else {
          sharedWindow.__museToolsSelfAutoFailed = true;
          selfHint.textContent = `자동으로 못 찾아 직접 골라 주세요 (후보 ${found.size}개)`;
        }
      })();
    }
    selfSelect.addEventListener("change", async () => {
      selfId = selfSelect.value;
      selfName = selfId ? (selfSelect.selectedOptions[0]?.textContent || "") : "";
      await safeStorageSet({ museToolsSelfId: selfId, museToolsSelfName: selfName });
      refreshSelfSelect([...selfSelect.options].slice(1).map((o) => [o.value, { name: o.textContent }]));
      say(selfId ? `내 이름을 ${selfName}으로 정했습니다.` : "내 이름 선택을 지웠습니다.");
      if (selfId) { try { await sharedWindow.__museToolsUsage?.read?.(true); } catch {} }
      loadNames();
    });
    const permitButton = el("button", "flex:none;margin:0;padding:5px 12px;border:1px solid #89749b;border-radius:6px;background:#4b3a58;color:#fff;cursor:pointer", "허락 받기");
    permitButton.type = "button";
    permitButton.addEventListener("click", async () => {
      const value = normalizeUsageServer(serverInput.value.trim()) || "http://100.90.0.1:18090";
      await safeStorageSet({ museToolsUsageServer: serverInput.value.trim() });
      try {
        const res = await safeSendMessage({ type: "muse-tools-request-origin", origin: new URL(value).origin + "/*" });
        say(res?.ok ? "허락을 받았습니다." : "허락을 받지 못했습니다.");
      } catch { say("허락을 받지 못했습니다."); }
      refreshPermitButton();
      loadNames();
    });
    permitButton.style.display = "none";
    const permitRow = el("div", "display:flex;justify-content:flex-end;margin:0");
    permitRow.appendChild(permitButton);
    usageBox.appendChild(permitRow);
    const refreshPermitButton = async () => {
      const value = normalizeUsageServer(serverInput.value.trim()) || "http://100.90.0.1:18090";
      try {
        const res = await safeSendMessage({ type: "muse-tools-contains-origin", origin: new URL(value).origin + "/*" });
        permitButton.style.display = res?.ok ? "none" : "";
      } catch { permitButton.style.display = ""; }
    };
    serverInput.addEventListener("change", refreshPermitButton);
    // 설정 열자마자 허락 확인: 없으면 허락 받기 버튼 바로, 있으면 숨김.
    refreshPermitButton();
    const namesBox = el("div", `margin-top:${DIVIDER_GAP}`);
    usageBox.appendChild(namesBox);
    sharedWindow.__museToolsSafeSection(() => bodyBox.appendChild(usageBox));

    const usageBases = () => {
      const stored = normalizeUsageServer(serverInput.value.trim());
      const bases = [stored, "https://center.tailf3bf7b.ts.net", "http://100.90.0.1:18090"].filter(Boolean);
      return [...new Set(bases.map((b) => b.replace(/\/$/, "")))];
    };
    let namesBase = "";
    // resetsAt은 초 단위 숫자 문자열로 올 수 있다. 잘못된 값이면 칸만 비우고 표는 계속 그린다.
    const resetDateText = (v) => {
      try {
        if (v === null || v === undefined || v === "") return "";
        let d;
        if (typeof v === "number" || /^\d+(\.\d+)?$/.test(String(v).trim())) {
          const n = Number(v);
          if (!Number.isFinite(n) || n <= 0) return "";
          d = new Date(n < 1e12 ? n * 1000 : n);
        } else d = new Date(v);
        if (Number.isNaN(d.getTime())) return "";
        const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
        const get = (t) => parts.find((x) => x.type === t)?.value || "";
        return `${get("year")}-${get("month")}-${get("day")}`;
      } catch { return ""; }
    };
    // 갱신 시각은 지금 시간 형식(YYYY-MM-DD HH:mm:ss) 그대로 한국 시간으로 표시한다.
    // 초·밀리초 숫자, 숫자 문자열, ISO 문자열을 모두 읽고 잘못된 값이면 칸만 비운다.
    const koreaDateTimeText = (v) => {
      try {
        if (v === null || v === undefined || v === "") return "";
        let d;
        if (typeof v === "number" || /^\d+(\.\d+)?$/.test(String(v).trim())) {
          const n = Number(v);
          if (!Number.isFinite(n) || n <= 0) return "";
          d = new Date(n < 1e12 ? n * 1000 : n);
        } else d = new Date(v);
        if (Number.isNaN(d.getTime())) return "";
        const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(d);
        const get = (t) => parts.find((x) => x.type === t)?.value || "";
        return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
      } catch { return ""; }
    };
    // ID를 누르면 설정 화면 안에 플로팅 확인 창을 띄운다.
    // 확인을 눌렀을 때만 서버에 삭제를 보낸다. 취소하면 아무것도 보내지 않는다.
    let usageDeleteConfirm = null;
    function showUsageDeleteConfirm(id) {
      usageDeleteConfirm?.remove();
      const box = el("div", "position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:10;width:300px;max-width:calc(100% - 32px);box-sizing:border-box;padding:14px;border:1px solid #666;border-radius:8px;background:#262626;color:#eee;box-shadow:0 8px 30px #000c");
      box.id = "muse-tools-usage-delete-confirm";
      box.appendChild(el("p", "margin:0 0 6px;font-size:13px", "이 사용량 행을 삭제할까요?"));
      box.appendChild(el("p", "margin:0 0 12px;font-size:12px;color:#bbb;word-break:break-all", id));
      const row = el("div", "display:flex;gap:8px;justify-content:flex-end");
      const cancel = el("button", "padding:5px 14px;border:1px solid #666;border-radius:6px;background:#333;color:#fff;cursor:pointer", "취소");
      cancel.type = "button";
      cancel.addEventListener("click", () => { box.remove(); if (usageDeleteConfirm === box) usageDeleteConfirm = null; });
      const confirm = el("button", "padding:5px 14px;border:1px solid #a55;border-radius:6px;background:#5a2b2b;color:#fff;cursor:pointer", "확인");
      confirm.type = "button";
      confirm.addEventListener("click", async () => {
        confirm.disabled = true;
        cancel.disabled = true;
        try {
          const res = await safeSendMessage({ type: "muse-tools-usage-delete-post", bases: [namesBase || usageBases()[0]], id });
          box.remove();
          if (usageDeleteConfirm === box) usageDeleteConfirm = null;
          if (!res?.ok) await recordUsageDeleteFailure(id, res);
          say(res?.ok ? "사용량 행을 삭제했습니다." : `사용량 행 삭제에 실패했습니다. 이유: ${res?.reason || "연결 실패"}${res?.detail ? " (" + res.detail + ")" : ""}`);
          if (res?.ok) loadNames();
        } catch {
          box.remove();
          if (usageDeleteConfirm === box) usageDeleteConfirm = null;
          say("사용량 행 삭제에 실패했습니다.");
        }
      });
      row.append(cancel, confirm);
      box.appendChild(row);
      usageDeleteConfirm = box;
      panel.appendChild(box);
    }
    async function loadNames() {
      namesBox.replaceChildren(el("p", "color:#bbb;font-size:12px", "사원 현황 불러오는 중…"));
      const failReasons = [];
      const noteReason = (base, reason, detail) => {
        const text = `${base}: ${reason}${detail ? " (" + detail + ")" : ""}`;
        if (!failReasons.includes(text)) failReasons.push(text);
      };
      for (const base of usageBases()) {
        try {
          const res = await safeSendMessage({ type: "muse-tools-usage-names-get", bases: [base] });
          if (!res?.ok) { noteReason(base, res?.reason || "connection", res?.detail); continue; }
          const rawData = res.data;
          const data = sharedWindow.__museToolsMergeNamesUsageRows(rawData?.data && typeof rawData.data === "object" && rawData.usage === undefined && rawData.names === undefined ? rawData.data : rawData);
          const normalizeRow = (row) => (row && typeof row === "object" ? row : { value: row });
          const entries = (Array.isArray(data)
            ? data.map((row, index) => [row?.id || row?.address || row?.url || row?.key || row?.name || row?.label || String(index), normalizeRow(row)])
            : Object.entries(data || {}).map(([id, row]) => [id, normalizeRow(row)])).filter(([id]) => id !== "");
          // 빈 응답이면 표를 그리지 않고 다음 주소(기본 주소)로 넘어간다.
          if (!entries.length) {
            const keys = rawData && typeof rawData === "object" ? Object.keys(rawData).join(",") : typeof rawData;
            noteReason(base, "empty", `응답은 왔으나 행 0개, 최상위 항목: ${keys || "없음"}`);
            continue;
          }
          namesBase = res.base || base;
          // 자기 행 판정은 선택한 자기 ID 기준이다. 방 주소 ID는 쓰지 않는다.
          try {
            const stored = await safeStorageGet({ museToolsSelfId: "", museToolsSelfName: "" });
            selfId = stored?.museToolsSelfId || "";
            selfName = stored?.museToolsSelfName || selfName;
          } catch {}
          refreshSelfSelect(entries);
          const selfIds = new Set([selfId]);
          const isSelfRow = (id) => selfIds.has(String(id));
          // 표시 순서는 서버 저장 displayOrder 값으로만 정한다(이름·순서 하드코딩 금지).
          // 값이 없으면 뒤로 보내고 원래 순서를 유지한다. 표 행과 연결 상태 이름이 같은 순서를 쓴다.
          const orderOf = (row) => {
            const n = Number(row?.displayOrder ?? row?.display_order);
            return Number.isFinite(n) && (row?.displayOrder ?? row?.display_order) !== null && (row?.displayOrder ?? row?.display_order) !== "" ? n : Number.POSITIVE_INFINITY;
          };
          entries.sort((a, b) => orderOf(a[1]) - orderOf(b[1]));
          // 등록 목록(이름·연결 쌍만, 초대 링크 제외)을 저장해 초대 자동 허용이 쓴다.
          const directory = entries.map(([id, row]) => ({
            id: String(id),
            name: String(row?.name || row?.label || ""),
            connections: Array.isArray(row?.connections) ? row.connections.map(String) : [],
            invites: Array.isArray(row?.invites) ? row.invites.map(String) : []
          }));
          safeStorageSet({ museToolsRegisteredDirectory: directory });
          const nameOf = (id) => directory.find((row) => row.id === String(id))?.name || String(id).slice(0, 8);
          const connectedPair = (a, b) => {
            const ra = directory.find((row) => row.id === String(a));
            const rb = directory.find((row) => row.id === String(b));
            return Boolean(ra?.connections.includes(String(b)) || rb?.connections.includes(String(a)));
          };
          const invitedPair = (a, b) => {
            const ra = directory.find((row) => row.id === String(a));
            const rb = directory.find((row) => row.id === String(b));
            return Boolean(ra?.invites.includes(String(b)) || rb?.invites.includes(String(a)));
          };
          // 남은 쌍: 등록된 모든 쌍 중 아직 연결되지 않은 쌍. 분모는 등록 수에서 자동 계산한다.
          const remainingPairs = [];
          for (let i = 0; i < directory.length; i += 1) {
            for (let j = i + 1; j < directory.length; j += 1) {
              if (!connectedPair(directory[i].id, directory[j].id)) {
                remainingPairs.push([directory[i], directory[j]]);
              }
            }
          }
          const allConnected = directory.length >= 2 && remainingPairs.length === 0;
          if (usageTitle) {
            const titleStatus = el("span", "color:" + (allConnected ? "#9fd89f" : "#999"),
              remainingPairs.length ? `${remainingPairs.length}쌍 남음` : (allConnected ? "전체 연결 완료" : "연결 기록 없음"));
            titleStatus.id = "muse-tools-employee-title-status";
            usageTitle.replaceChildren(document.createTextNode("사원 현황 · "), titleStatus);
          }
          const table = el("table", "width:100%;border-collapse:collapse;font-size:12px");
          table.id = "muse-tools-employee-table";
          const headRow = document.createElement("tr");
          for (const text of ["순서", "ID", "이름", "역할", "실행 버전", "설치 버전", "상태", "사용량", "리셋", "연결 상태"]) {
            headRow.appendChild(el("th", "text-align:left;border-bottom:1px solid #444;padding:3px 4px;color:#bbb;white-space:nowrap", text));
          }
          table.appendChild(headRow);
          const smallButton = (label) => {
            const button = el("button", "margin:0 2px 0 0;padding:2px 8px;border:1px solid #555;border-radius:6px;background:#333;color:#fff;cursor:pointer;font-size:11px;white-space:nowrap", label);
            button.type = "button";
            return button;
          };
          // 추가19: 끌어 옮기기·위치 버튼으로 바꾼 순서를 서버에 저장하고 표·연결 상태에 같이 반영한다.
          let dragId = "";
          const saveRowOrder = async (orderedIds) => {
            const orders = {};
            orderedIds.forEach((rowId, index) => { orders[String(rowId)] = index + 1; });
            const res = await safeSendMessage({ type: "muse-tools-order-post", bases: [namesBase || usageBases()[0]], orders });
            say(res?.ok ? "행 순서를 저장했습니다." : "행 순서 저장에 실패했습니다.");
            if (res?.ok) loadNames();
            return res;
          };
          const moveRow = (rowId, delta) => {
            const ids = entries.map(([entryId]) => String(entryId));
            const from = ids.indexOf(String(rowId));
            const to = from + delta;
            if (from < 0 || to < 0 || to >= ids.length) return;
            [ids[from], ids[to]] = [ids[to], ids[from]];
            saveRowOrder(ids);
          };
          for (const [id, row] of entries) {
            const self = isSelfRow(id);
            const tr = document.createElement("tr");
            tr.style.cssText = self ? "background:#2f4a2f;font-weight:700;color:#fff" : "";
            if (self) tr.dataset.museToolsSelfRow = "1";
            tr.dataset.museToolsRowId = String(id);
            tr.addEventListener("dragover", (e) => { if (dragId && dragId !== String(id)) { e.preventDefault(); tr.style.outline = "2px solid #89749b"; } });
            tr.addEventListener("dragleave", () => { tr.style.outline = ""; });
            tr.addEventListener("drop", (e) => {
              e.preventDefault(); tr.style.outline = "";
              if (!dragId || dragId === String(id)) return;
              const ids = entries.map(([entryId]) => String(entryId)).filter((rowId) => rowId !== dragId);
              ids.splice(ids.indexOf(String(id)), 0, dragId);
              dragId = "";
              saveRowOrder(ids);
            });
            // 순서: 입력창 없이 끌기 손잡이와 위아래 버튼으로만 바꾼다(서버 저장 displayOrder).
            const orderCell = el("td", "padding:3px 4px;white-space:nowrap");
            const dragHandle = el("span", "cursor:grab;color:#bbb;margin-right:4px;user-select:none", "☰");
            dragHandle.draggable = true;
            dragHandle.title = "끌어서 행 순서 옮기기";
            dragHandle.dataset.museToolsDragHandle = "1";
            dragHandle.addEventListener("dragstart", (e) => { dragId = String(id); try { e.dataTransfer.setData("text/plain", String(id)); e.dataTransfer.effectAllowed = "move"; } catch {} });
            dragHandle.addEventListener("dragend", () => { dragId = ""; });
            orderCell.append(dragHandle);
            // 이름: 서버 저장·수정. blur 때 이름만 서버로 보낸다.
            const nameCell = el("td", "padding:3px 4px;white-space:nowrap");
            const input = document.createElement("input");
            input.value = row?.name || row?.label || "";
            input.dataset.id = id;
            input.dataset.museToolsNameInput = "1";
            input.dataset.savedValue = input.value.trim();
            input.style.cssText = "width:90px;box-sizing:border-box;padding:3px 5px;border:1px solid #555;border-radius:5px;background:#222;color:#eee" + (self ? ";font-weight:700" : "");
            // 이름은 자동 저장하지 않고, 저장 버튼을 눌렀을 때만 그 행만 저장한다.
            const nameSaveButton = smallButton("저장");
            nameSaveButton.style.marginLeft = "4px";
            nameSaveButton.addEventListener("click", async () => {
              const name = input.value.trim();
              if (!name) { say("이름을 비울 수 없습니다."); return; }
              const res = await safeSendMessage({ type: "muse-tools-usage-names-post", bases: [namesBase || usageBases()[0]], names: { [id]: name, __manual__: true } });
              say(res?.ok ? "이름을 저장했습니다." : `이름 저장에 실패했습니다. 이유: ${res?.reason || "연결 실패"}`);
              if (res?.ok) loadNames();
            });
            nameCell.append(input, nameSaveButton);
            if (self) {
              const badge = el("span", "display:inline-block;margin-left:5px;padding:1px 6px;border-radius:8px;background:#4caf50;color:#fff;font-weight:700;font-size:11px;vertical-align:middle", "나");
              badge.dataset.museToolsSelfBadge = "1";
              nameCell.appendChild(badge);
            }
            // 역할은 서버 표 자료(row.role)에서만 읽어 표시한다. 이름·역할 목록 하드코딩 없음.
            const roleCell = el("td", "padding:3px 4px;white-space:nowrap", String(row?.role || ""));
            const runningCell = el("td", "padding:3px 4px;white-space:nowrap", String(row?.version || ""));
            const installedCell = el("td", "padding:3px 4px;white-space:nowrap", String(row?.installedVersion || ""));
            const ws = row?.windowStatus || {};
            const statusText = [ws.at ? "보고 " + koreaDateTimeText(ws.at) : "",
              "direct lastId " + (ws.directLastId ?? 0), "broadcast lastId " + (ws.broadcastLastId ?? 0),
              ws.tokenRegistered ? "토큰 등록" : "토큰 미등록",
              "보고 사이드 채팅 " + (ws.reportRoomName || "") + " " + (ws.reportRoomPresent ? "있음" : "없음"),
              ws.usageAutoOff ? "사용량 자동꺼짐" : "", ws.rulesAcked ? "규칙확인" : "",
              row?.pendingRegister ? "등록 요청 대기" : ""].filter(Boolean).join(" · ");
            const windowStatusCell = el("td", "padding:3px 4px;white-space:nowrap;color:#bbb", statusText);
            const raw = row?.value ?? row?.usage ?? "";
            const value = el("td", "padding:3px 4px;white-space:nowrap", raw === "" ? "" : String(Number(raw)));
            const reset = el("td", "padding:3px 4px;color:#bbb;white-space:nowrap", resetDateText(row?.resetsAt));
            // ID는 앞자리(8자)만 표시하고, 마우스를 올리면 툴팁으로 전체 ID를 보인다.
            const addr = el("td", "padding:3px 4px;white-space:nowrap;color:" + (self ? "#fff" : "#999") + ";cursor:pointer;text-decoration:underline", (String(id).startsWith("__missing__:") ? "미등록" : String(id).slice(0, 8)));
            addr.title = String(id);
            addr.dataset.museToolsPersonId = String(id);
            addr.setAttribute("aria-label", String(id) + " (눌러서 삭제)");
            addr.addEventListener("click", () => showUsageDeleteConfirm(id));
            if (String(id).startsWith("__missing__:")) {
              const deleteRowButton = smallButton("삭제");
              deleteRowButton.style.marginLeft = "4px";
              deleteRowButton.addEventListener("click", async (e) => {
                e.stopPropagation();
                const res = await safeSendMessage({ type: "muse-tools-usage-delete-post", bases: [namesBase || usageBases()[0]], id });
                say(res?.ok ? "미등록 행을 삭제했습니다." : "미등록 행 삭제에 실패했습니다.");
                if (res?.ok) loadNames();
              });
              addr.appendChild(deleteRowButton);
            }
            // 연결 상태: 숫자(연결 수/분모 자동)와 모든 가족 이름을 함께 보인다.
            // 이름 색: 초록=연결, 노랑=초대 중, 회색=미초대.
            // 자기 행 이름만 누를 수 있다: 미초대 이름은 쌍 연결 명령을 보내고
            // (상대 창이 새 초대 링크를 복사해 이 창에 던진다), 진행 중인 쌍은
            // 한 쌍만 진행하므로 새 명령을 보내지 않으며, 연결된 이름은 확인 창
            // 뒤 수동 해제(서버 연결 기록 삭제, 남은 쌍으로 복귀)한다.
            const others = directory.filter((item) => item.id !== String(id));
            const connectedCount = others.filter((item) => connectedPair(id, item.id)).length;
            const statusCell = el("td", "padding:3px 4px;white-space:normal;min-width:170px;font-weight:700");
            statusCell.dataset.museToolsConnectionStatus = "1";
            statusCell.appendChild(el("span", "color:#eee", `${connectedCount}/${others.length} · `));
            others.forEach((item, index) => {
              const state = connectedPair(id, item.id) ? "connected" : (invitedPair(id, item.id) ? "invited" : "none");
              const color = state === "connected" ? "#9fd89f" : (state === "invited" ? "#ffd479" : "#999");
              const label = item.name || "이름 없음";
              const nameNode = el(self ? "button" : "span",
                `color:${color};font-weight:700` + (self ? ";background:none;border:none;padding:0 1px;cursor:pointer;text-decoration:underline;font-size:12px" : ""),
                label);
              nameNode.dataset.museToolsPairState = state;
              nameNode.dataset.museToolsPairId = item.id;
              nameNode.title = state === "connected" ? `${label} 연결됨` + (self ? " (눌러서 해제)" : "")
                : state === "invited" ? `${label} 쌍 연결 진행 중`
                : `${label} 미초대` + (self ? " (눌러서 쌍 연결 명령 보내기)" : "");
              if (self) {
                nameNode.type = "button";
                nameNode.addEventListener("click", async () => {
                  if (state === "connected") {
                    if (!window.confirm(`${label} 연결 기록을 해제할까요? 서버 기록이 삭제되고 남은 쌍으로 돌아갑니다.`)) return;
                    const res = await safeSendMessage({ type: "muse-tools-connections-post", bases: [namesBase || usageBases()[0]], id: selfId, otherId: item.id, connected: false });
                    say(res?.ok ? `${label} 연결 기록을 해제했습니다.` : "연결 해제에 실패했습니다.");
                    if (res?.ok) loadNames();
                    return;
                  }
                  if (state === "invited") { say(`${label} 쌍 연결이 진행 중입니다. 한 쌍만 진행합니다.`); return; }
                  const res = await safeSendMessage({ type: "muse-tools-pair-command-post",
                    bases: [namesBase || usageBases()[0]], fromId: item.id, toId: selfId });
                  say(res?.ok
                    ? `${label} 창에 쌍 연결 명령을 보냈습니다. 새 초대 링크를 복사해 이 창에 던집니다.`
                    : `쌍 연결 명령 실패: ${res?.error || res?.reason || "연결 실패"}`);
                  if (res?.ok) loadNames();
                });
              }
              statusCell.appendChild(nameNode);
              if (index < others.length - 1) statusCell.appendChild(el("span", "color:#777", ", "));
            });
            tr.append(orderCell, addr, nameCell, roleCell, runningCell, installedCell, windowStatusCell, value, reset, statusCell);
            table.appendChild(tr);
          }
          namesBox.replaceChildren(table);
          return;
        } catch (e) { noteReason(base, "connection", e?.name + ": " + (e?.message || e)); }
      }
      const reasonText = { permission: "허락 없음", connection: "연결 실패", empty: "빈 응답", "no-response": "뒷단 응답 없음", timeout: "시간 초과", http: "서버 오류 응답", parse: "응답 해석 실패" };
      const reasons = failReasons.map((r) => r.replace(/: ([a-z-]+)/, (m, code) => ": " + (reasonText[code] || code))).join(" / ") || "연결 실패";
      namesBox.replaceChildren(el("p", "color:#bbb;font-size:12px",
        "사원 현황을 불러오지 못했습니다. 이유: " + reasons + (failReasons.some((r) => r.includes(": permission")) ? " — 허락 받기 버튼을 눌러 주세요." : "")));
      refreshPermitButton();
    }
    // 사용량 아이콘을 누르면 읽기·전송 완료 직후 서버 표를 즉시 다시 읽어 적용한다.
    sharedWindow.__museToolsRefreshUsageTable = () => { if (panel?.isConnected) loadNames(); };
    loadNames();

    // 깨우기 (메인/일반) + 채팅 고정
    const generalRooms = Array.isArray(cfg.generalMuseNudgeRooms) && cfg.generalMuseNudgeRooms.length
      ? cfg.generalMuseNudgeRooms
      : (cfg.generalMuseNudgeRoom ? [cfg.generalMuseNudgeRoom] : []);
    const profiles = [
      { key: "main", title: "팀장 깨우기", enabled: cfg.mainMuseNudgeEnabled,
        idle: cfg.mainMuseIdleMinutes, message: cfg.mainMuseNudgeMessage,
        roomText: cfg.mainMuseNudgeRoom ? "팀장 채팅 1개에 고정됨." : "팀장 채팅을 아직 고정하지 않았어요." },
      { key: "general", title: "사원 깨우기", enabled: cfg.generalMuseNudgeEnabled,
        idle: cfg.generalMuseIdleMinutes, message: cfg.generalMuseNudgeMessage,
        roomText: generalRooms.length ? `사원 채팅 ${generalRooms.length}개에 고정됨.` : "사원 채팅을 추가해 주세요." }
    ];
    for (const profile of profiles) {
      const box = section(""); box.firstChild?.remove();
      const roomStatus = el("span", "flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#bbb;font-size:12px", profile.roomText);
      box.appendChild(switchRow(profile.title, profile.enabled, async (on) => {
        const keys = profile.key === "main"
          ? { enabled: "mainMuseNudgeEnabled", idle: "mainMuseIdleMinutes", message: "mainMuseNudgeMessage" }
          : { enabled: "generalMuseNudgeEnabled", idle: "generalMuseIdleMinutes", message: "generalMuseNudgeMessage" };
        await safeStorageSet({ [keys.enabled]: on });
        if (!on) return;
        // 깨우기를 켜면 현재 채팅 고정까지 처리 (팝업과 같은 방식)
        const roomId = currentRoomId();
        let stored;
        try { stored = await safeStorageGet(DEFAULTS); } catch { return; }
        const rooms = Array.isArray(stored.generalMuseNudgeRooms) && stored.generalMuseNudgeRooms.length
          ? stored.generalMuseNudgeRooms
          : (stored.generalMuseNudgeRoom ? [stored.generalMuseNudgeRoom] : []);
        if (profile.key === "main") {
          if (rooms.includes(roomId)) { roomStatus.textContent = "이 채팅은 사원 깨우기에 이미 추가돼 있어요."; return; }
          await safeStorageSet({ mainMuseNudgeRoom: roomId, museToolsMainPinManualUnpin: false });
          roomStatus.textContent = `팀장 채팅에 고정했어요: ${document.title || currentRoomId()}`;
        } else {
          if (stored.mainMuseNudgeRoom === roomId) { roomStatus.textContent = "이 채팅은 팀장 깨우기에 이미 고정돼 있어요."; return; }
          if (!rooms.includes(roomId)) rooms.push(roomId);
          await safeStorageSet({ generalMuseNudgeRooms: rooms, generalMuseNudgeRoom: "" });
          roomStatus.textContent = `사원 채팅 ${rooms.length}개에 고정됨: ${document.title || currentRoomId()}`;
        }
      }));
      // 깨우기 바로 아래 줄: 주기 입력칸, 그 옆 같은 줄에 상태 표시
      const idleRow = el("div", "display:flex;align-items:center;gap:6px;flex-wrap:nowrap;margin:8px 0;font-size:12px;color:#bbb");
      idleRow.appendChild(el("span", "flex:none;white-space:nowrap", "주기"));
      const idleInput = document.createElement("input");
      idleInput.type = "number";
      idleInput.min = "1"; idleInput.max = "240"; idleInput.step = "1";
      idleInput.value = String(profile.idle || 10);
      idleInput.style.cssText = "width:56px;box-sizing:border-box;padding:4px;border:1px solid #555;border-radius:5px;background:#222;color:#eee";
      idleInput.addEventListener("change", () => {
        const minutes = Math.min(240, Math.max(1, Number(idleInput.value) || 10));
        idleInput.value = String(minutes);
        safeStorageSet({ [profile.key === "main" ? "mainMuseIdleMinutes" : "generalMuseIdleMinutes"]: minutes });
      });
      idleRow.append(idleInput, el("span", "flex:none;white-space:nowrap", "분"), roomStatus);
      box.appendChild(idleRow);
      box.appendChild(el("label", "display:block;margin:4px 0 3px;font-size:12px;color:#bbb", "메시지"));
      const messageInput = document.createElement("textarea");
      messageInput.rows = 3;
      messageInput.maxLength = 10000;
      messageInput.value = profile.message || "";
      messageInput.style.cssText = "width:100%;box-sizing:border-box;padding:6px;border:1px solid #555;border-radius:6px;background:#222;color:#eee;resize:vertical";
      messageInput.addEventListener("change", () => {
        safeStorageSet({
          [profile.key === "main" ? "mainMuseNudgeMessage" : "generalMuseNudgeMessage"]:
            messageInput.value.trim()
        });
      });
      box.appendChild(messageInput);
      // 사원 현황에서 바꾼 깨우기 설정이 내려오면 열린 설정 화면에도 바로 반영한다.
      const wakeSwitch = box.querySelector("[role='switch']");
      safeOnChanged((changes, area) => {
        if (area !== "local" || !box.isConnected) return;
        const keys = profile.key === "main"
          ? { enabled: "mainMuseNudgeEnabled", idle: "mainMuseIdleMinutes", message: "mainMuseNudgeMessage" }
          : { enabled: "generalMuseNudgeEnabled", idle: "generalMuseIdleMinutes", message: "generalMuseNudgeMessage" };
        if (changes[keys.enabled] && wakeSwitch) {
          const on = Boolean(changes[keys.enabled].newValue);
          wakeSwitch.setAttribute("aria-checked", String(on));
          const track = wakeSwitch.children[1];
          if (track) { track.style.background = on ? "#7b5ea7" : "#4a4a4a";
            if (track.firstChild) track.firstChild.style.left = on ? "18px" : "2px"; }
        }
        if (changes[keys.idle] && document.activeElement !== idleInput)
          idleInput.value = String(Math.min(240, Math.max(1, Number(changes[keys.idle].newValue) || 10)));
        if (changes[keys.message] && document.activeElement !== messageInput)
          messageInput.value = String(changes[keys.message].newValue || "");
      });
      sharedWindow.__museToolsSafeSection(() => bodyBox.appendChild(box));
    }

    // 최근 기록: 승인·선택·파일 기록을 시간순으로 합쳐 표시하고, 종류별 색·두 글자(승인/선택/파일)로 구분한다.
    const recordsBox = section("");
    const recordsHead = el("div", "display:flex;align-items:center;gap:6px;flex-wrap:nowrap;margin:0 0 4px;font-size:12px;color:#bbb");
    recordsHead.id = "muse-tools-records-head";
    const recordLimitInput = document.createElement("input");
    recordLimitInput.type = "number"; recordLimitInput.min = "1"; recordLimitInput.max = "50"; recordLimitInput.step = "1";
    recordLimitInput.value = String(Math.min(50, Math.max(1, Number(cfg.museToolsRecentRecordLimit) || 10)));
    recordLimitInput.setAttribute("aria-label", "최근 기록 표시 개수");
    recordLimitInput.style.cssText = "width:56px;box-sizing:border-box;padding:4px;border:1px solid #555;border-radius:5px;background:#222;color:#eee";
    const recordsDeleteButton = el("button", "flex:none;padding:4px 12px;border:1px solid #a55;border-radius:6px;background:#5a2b2b;color:#fff;cursor:pointer", "삭제");
    recordsDeleteButton.type = "button";
    // 최근 기록 제목 아래 줄에 표시 개수 설정과 삭제 버튼을 같은 줄로: 표시[10] 삭제
    recordsHead.append(el("h3", "margin:0;font-size:13px;color:#fff;flex:none;white-space:nowrap", "최근 기록"));
    recordsBox.appendChild(recordsHead);
    const recordsControlRow = el("div", "display:flex;align-items:center;gap:6px;flex-wrap:nowrap;margin:0 0 4px;font-size:12px;color:#bbb");
    recordsControlRow.append(
      el("span", "flex:none;white-space:nowrap", "표시"), recordLimitInput, recordsDeleteButton);
    recordsBox.appendChild(recordsControlRow);
    const recordsListBox = el("div", "");
    recordsBox.appendChild(recordsListBox);
    let approvalRecords = Array.isArray(cfg.museToolsApprovalHistory) ? cfg.museToolsApprovalHistory : [];
    let fileRecords = Array.isArray(cfg.museToolsFileHistory) ? cfg.museToolsFileHistory : [];
    const recordTime = (r) => Number(r?.at || r?.time || r?.timestamp) || 0;
    const formatRecordTime = (at) => {
      if (!at) return "";
      const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Seoul",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).formatToParts(new Date(at)).map((x) => [x.type, x.value]));
      return `${p.year}-${p.month}-${p.day} ${p.hour === "24" ? "00" : p.hour}:${p.minute}:${p.second}`;
    };
    const renderRecords = () => {
      const limit = Math.min(50, Math.max(1, Number(recordLimitInput.value) || 10));
      const grouped = new Map();
      const kindOf = (r, fallback) => /선택지|선택/.test(String(r?.text || r?.message || r)) ? { kind: "선택", color: "#8ecae6" } : fallback;
      const merged = [
        ...approvalRecords.map((r) => ({ record: r, ...kindOf(r, { kind: "승인", color: "#cdbfe0" }) })),
        ...fileRecords.map((r) => ({ record: r, ...kindOf(r, { kind: "파일", color: "#9fd3a8" }) }))
      ].sort((a, b) => recordTime(a.record) - recordTime(b.record));
      for (const item of merged) {
        const text = String(item.record?.text || item.record?.message || item.record);
        const key = item.kind + "\n" + text;
        const prev = grouped.get(key);
        grouped.set(key, { ...item, text, at: recordTime(item.record), count: (prev?.count || 0) + 1 });
      }
      const records = [...grouped.values()].sort((a, b) => b.at - a.at).slice(0, limit);
      if (!records.length) {
        recordsListBox.replaceChildren(el("p", "color:#bbb;font-size:12px;margin:4px 0", "기록 없음"));
        return;
      }
      const list = el("ul", "margin:4px 0;padding-left:0;list-style:none;width:100%;font-size:12px;color:#ccc");
      for (const record of records) {
        const li = el("li", "margin:2px 0;width:100%;word-break:break-all;text-align:left");
        const time = formatRecordTime(record.at);
        if (time) li.appendChild(el("span", "color:#999", time + " "));
        li.appendChild(el("span", `color:${record.color};font-weight:700`, record.kind + " "));
        li.appendChild(el("span", "", record.text + (record.count > 1 ? ` (${record.count}회)` : "")));
        list.appendChild(li);
      }
      recordsListBox.replaceChildren(list);
    };
    // 표시 개수를 바꾸면 저장하고 목록에 즉시 반영한다.
    recordLimitInput.addEventListener("input", () => {
      const v = Math.min(50, Math.max(1, Number(recordLimitInput.value) || 10));
      safeStorageSet({ museToolsRecentRecordLimit: v });
      renderRecords();
    });
    // 삭제는 확인 버튼을 눌렀을 때만 승인·파일 기록을 모두 지운다.
    let recordsDeleteConfirm = null;
    recordsDeleteButton.addEventListener("click", () => {
      recordsDeleteConfirm?.remove();
      const box = el("div", "position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:10;width:300px;max-width:calc(100% - 32px);box-sizing:border-box;padding:14px;border:1px solid #666;border-radius:8px;background:#262626;color:#eee;box-shadow:0 8px 30px #000c");
      box.id = "muse-tools-records-delete-confirm";
      box.appendChild(el("p", "margin:0 0 12px;font-size:13px", "최근 기록을 모두 삭제할까요?"));
      const row = el("div", "display:flex;gap:8px;justify-content:flex-end");
      const cancel = el("button", "padding:5px 14px;border:1px solid #666;border-radius:6px;background:#333;color:#fff;cursor:pointer", "취소");
      cancel.type = "button";
      cancel.addEventListener("click", () => { box.remove(); if (recordsDeleteConfirm === box) recordsDeleteConfirm = null; });
      const confirm = el("button", "padding:5px 14px;border:1px solid #a55;border-radius:6px;background:#5a2b2b;color:#fff;cursor:pointer", "확인");
      confirm.type = "button";
      confirm.addEventListener("click", async () => {
        confirm.disabled = true; cancel.disabled = true;
        await safeStorageSet({ museToolsApprovalHistory: [], museToolsFileHistory: [] });
        approvalRecords = []; fileRecords = [];
        box.remove(); if (recordsDeleteConfirm === box) recordsDeleteConfirm = null;
        renderRecords();
        say("최근 기록을 삭제했습니다.");
      });
      row.append(cancel, confirm);
      box.appendChild(row);
      recordsDeleteConfirm = box;
      panel.appendChild(box);
    });
    renderRecords();
    try { chrome.storage?.onChanged?.addListener((changes) => {
      let changed = false;
      if (changes.museToolsApprovalHistory) { approvalRecords = changes.museToolsApprovalHistory.newValue || []; changed = true; }
      if (changes.museToolsFileHistory) { fileRecords = changes.museToolsFileHistory.newValue || []; changed = true; }
      if (changed) renderRecords();
    }); } catch {}
    bodyBox.appendChild(recordsBox);
    // 자동 업데이트: 자동 허용 스위치 아래로 이동한다. 순서는 자동 허용
    // 스위치 세 개, 자동 업데이트, 전체 발송, 사원 현황, 최근 기록이다.
    const autoUpdateDivider = divider();
    bodyBox.appendChild(autoUpdateDivider);
    const versionField = (label) => {
      const span = el("span", "flex:none;white-space:nowrap;color:#eee");
      span.setAttribute("aria-label", label);
      return span;
    };
    const currentVersionField = versionField("현재 버전");
    const latestVersionField = versionField("신규 버전");
    const autoUpdateCheckField = el("span", "flex:none;white-space:nowrap;color:#bbb;font-size:12px");
    const formatCheckTime = (at) => {
      if (!at) return "없음";
      const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Seoul",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).formatToParts(new Date(at)).map((x) => [x.type, x.value]));
      return `${p.year}-${p.month}-${p.day} ${p.hour === "24" ? "00" : p.hour}:${p.minute}:${p.second}`;
    };
    const compareVersionText = (a, b) => {
      const pa = String(a || "").split(".").map((n) => Number(n) || 0);
      const pb = String(b || "").split(".").map((n) => Number(n) || 0);
      for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
        if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
      }
      return 0;
    };
    const refreshAutoUpdateInfo = async () => {
      // 현재는 설치된 버전이 아니라 지금 실행 중인 인스턴스 버전이다.
      let version = sharedWindow.__museToolsTampermonkey?.version || "";
      if (!version) { try { version = chrome.runtime.getManifest().version; } catch {} }
      let last = cfg.museToolsAutoUpdateLastCheckAt;
      let latest = cfg.museToolsAutoUpdateLatestVersion;
      try {
        const stored = await safeStorageGet({ museToolsAutoUpdateLastCheckAt: 0, museToolsAutoUpdateLatestVersion: "" });
        if (stored) { last = stored.museToolsAutoUpdateLastCheckAt; latest = stored.museToolsAutoUpdateLatestVersion; }
      } catch {}
      currentVersionField.textContent = version || "확인 불가";
      // 신규는 GitHub 파일에서 확인한 버전이 현재보다 높을 때만 그 값을 보이고,
      // 같거나 낮거나 아직 확인 전이면 기본값인 현재 버전을 보인다.
      const newer = Boolean(version && latest && compareVersionText(latest, version) > 0);
      latestVersionField.textContent = newer ? latest : (version || "확인 불가");
      // 신규 버전이 현재보다 높을 때만 색으로 구분한다.
      latestVersionField.style.color = newer ? "#ffd166" : "#eee";
      latestVersionField.style.fontWeight = newer ? "700" : "";
      autoUpdateCheckField.textContent = `확인 ${formatCheckTime(last)}`;
    };
    const autoUpdateSwitch = switchRow("자동 업데이트", cfg.museToolsAutoUpdateEnabled !== false, (on) => {
      safeStorageSet({ museToolsAutoUpdateEnabled: on });
      if (on) { safeSendMessage({ type: "muse-tools-auto-update-check" }); setTimeout(refreshAutoUpdateInfo, 1500); }
    });
    bodyBox.appendChild(autoUpdateSwitch);
    const autoUpdatePeriodRow = el("div", "display:flex;align-items:center;gap:6px;flex-wrap:nowrap;margin:8px 0 0;font-size:12px;color:#bbb");
    const autoUpdatePeriodInput = document.createElement("input");
    autoUpdatePeriodInput.type = "number"; autoUpdatePeriodInput.min = "1"; autoUpdatePeriodInput.max = "1440"; autoUpdatePeriodInput.step = "1";
    autoUpdatePeriodInput.value = String(Math.max(1, Number(cfg.museToolsAutoUpdateCheckMinutes) || 1));
    autoUpdatePeriodInput.style.cssText = "width:56px;box-sizing:border-box;padding:4px;border:1px solid #555;border-radius:5px;background:#222;color:#eee";
    autoUpdatePeriodInput.addEventListener("input", () => {
      const v = Math.min(1440, Math.max(1, Number(autoUpdatePeriodInput.value) || 15));
      safeStorageSet({ museToolsAutoUpdateCheckMinutes: v });
      safeSendMessage({ type: "muse-tools-auto-update-reschedule" });
    });
    // 자동 업데이트 한 줄: 주기 입력칸 분 · 현재 실제 버전 · 신규 실제 버전 · 확인 실제 시각
    autoUpdatePeriodRow.append(el("span", "flex:none;white-space:nowrap", "주기"), autoUpdatePeriodInput, el("span", "flex:none;white-space:nowrap", "분"),
      el("span", "flex:none;white-space:nowrap", "·"),
      el("span", "flex:none;white-space:nowrap", "현재"), currentVersionField,
      el("span", "flex:none;white-space:nowrap", "·"),
      el("span", "flex:none;white-space:nowrap", "신규"), latestVersionField,
      el("span", "flex:none;white-space:nowrap", "·"), autoUpdateCheckField);
    bodyBox.append(autoUpdatePeriodRow, status);
    // 자동 업데이트 묶음을 전체 발송(noticeBox) 앞으로 옮긴다.
    noticeBox.before(autoUpdateDivider, autoUpdateSwitch, autoUpdatePeriodRow);
    refreshAutoUpdateInfo();
    if (panelLiveTimer) clearInterval(panelLiveTimer);
    panelLiveTimer = setInterval(() => {
      if (!panel?.isConnected) { clearInterval(panelLiveTimer); panelLiveTimer = null; return; }
      refreshAutoUpdateInfo();
    }, 500);
    try {
      const diag = [...panel.querySelectorAll("[role='switch']")].map((b) => { const r = b.getBoundingClientRect(); return `${b.textContent.trim()}:${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)}x${Math.round(r.height)}`; }).join(" ");
      const railR = gear.getBoundingClientRect();
      const entry = { at: Date.now(), text: `위치 토글 ${diag} 아이콘 ${Math.round(railR.left)},${Math.round(railR.top)}` };
      safeStorageGet({ museToolsApprovalHistory: [] }, (c) => safeStorageSet({ museToolsApprovalHistory: [...(c.museToolsApprovalHistory || []), entry].slice(-50), museToolsPositionLog: entry.text }));
    } catch {}
    new ResizeObserver(() => { if (panel?.isConnected && panel.offsetHeight > 120 && !minimized) { panel.dataset.savedHeight = panel.offsetHeight + "px"; const r = panel.getBoundingClientRect(); safeStorageSet({ museToolsSettingsPanelPos: { left: r.left, top: r.top, height: panel.offsetHeight } }); } }).observe(panel);
    (document.body || document.documentElement).appendChild(panel);
    overlapTimer = setInterval(checkOverlap, 500);
  }

  gear.addEventListener("click", openPanel);
  // 사용량 동그라미 클릭(주기 읽기도 같은 완료 신호)으로 표가 열려 있으면
  // 서버에서 즉시 다시 읽어 표에 적용한다. 주기 타이머 자체는 그대로 둔다.
  const onUsageDoneRefreshTable = () => { try { sharedWindow.__museToolsRefreshUsageTable?.(); } catch {} };
  window.addEventListener("muse-tools-usage-done", onUsageDoneRefreshTable);
  sharedWindow.__museToolsRegisterCleanup?.(() => {
    window.removeEventListener("muse-tools-usage-done", onUsageDoneRefreshTable);
    delete sharedWindow.__museToolsRefreshUsageTable;
  });
  safeOnMessage((message) => {
    if (message?.type === "muse-tools-toggle-settings") openPanel();
  });
  const onSettingsKeydown = (event) => {
    if (event.key === "Escape" && panel) closePanel();
  };
  document.addEventListener("keydown", onSettingsKeydown);
  sharedWindow.__museToolsRegisterCleanup?.(() => document.removeEventListener("keydown", onSettingsKeydown));

  placeIcons();
  let placeTimer = null;
  new MutationObserver((records) => {
    // 내가 넣고 지운 아이콘 변경으로는 다시 깨우지 않는다. 상대(확장본·다른
    // 인스턴스) 아이콘이 나타나면 그때만 소유권 판정을 다시 한다.
    const iconIds = new Set(["muse-tools-settings-button", "muse-tools-usage-circle", "muse-tools-icon-divider"]);
    const relevant = records.some((record) => {
      const nodes = [...record.addedNodes, ...record.removedNodes];
      if (!nodes.length) return true;
      return nodes.some((node) => !(node instanceof Element)
        || !iconIds.has(node.id)
        || node.dataset?.museToolsOwner !== instanceToken);
    });
    if (!relevant || placeTimer) return;
    placeTimer = setTimeout(() => { placeTimer = null; placeIcons(); }, 400);
  }).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(placeIcons, 3000);
})();


  }

  // ===== 확장본 원문: content.js =====
  {
(() => {
  const safeStorageGet = (...args) => { const cb = typeof args.at(-1) === "function"; try { const r = chrome.storage.local.get(...args); if (r && typeof r.catch === "function") return cb ? r.catch(() => undefined) : r; return r; } catch (e) { return cb ? undefined : Promise.reject(e); } };
  const safeStorageSet = (...args) => { try { const r = chrome.storage.local.set(...args); if (r && typeof r.catch === "function") return r.catch(() => undefined); return r; } catch { return Promise.resolve(); } };
  const safeSendMessage = (...args) => { const cb = typeof args.at(-1) === "function"; try { const r = chrome.runtime.sendMessage(...args); if (r && typeof r.catch === "function") return cb ? r.catch(() => undefined) : r; return r; } catch (e) { return cb ? undefined : Promise.reject(e); } };
  const safeOnChanged = (fn) => { try { chrome.storage.onChanged.addListener(fn); } catch {} };
  const safeOnMessage = (fn) => { try { chrome.runtime.onMessage.addListener(fn); } catch {} };
  const DEFAULT_MAIN_MESSAGE = "";
  const DEFAULT_GENERAL_MESSAGE = "";
  const DEFAULT_IDLE_MINUTES = 10;
  let settings = {
    main: { enabled: false, idleMinutes: DEFAULT_IDLE_MINUTES, message: DEFAULT_MAIN_MESSAGE, room: "" },
    general: { enabled: false, idleMinutes: DEFAULT_IDLE_MINUTES, message: DEFAULT_GENERAL_MESSAGE, rooms: [] }
  };
  let lastCycleAt = { main: Date.now(), general: Date.now() };
  let awaitingMuseReply = { main: false, general: false };
  let lastAssistantSignature = "";
  let scanTimer = null;
  let observer = null;
  let panel;
  let panelPosition = null;
  let wakePanelCollapsed = true;
  let globalPaused = false;
  let lastResults = { main: null, general: null };
  let countdownNodes = { main: null, general: null };
  let sending = false;
  let pendingSend = { main: false, general: false };
  let debugLog = [];
  let panelNotice = "";

  const clean = (value) => (value || "").replace(/\s+/g, " ").trim();
  const isVisible = (element) => Boolean(element?.getClientRects().length) && getComputedStyle(element).visibility !== "hidden";
  const currentRoomId = () => `${location.pathname}${location.search}${location.hash}`;
  const enabledStorageKey = (profile) => profile === "main" ? "mainMuseNudgeEnabled" : "generalMuseNudgeEnabled";
  const cycleStateKey = (profile) => `museToolsWakeCycle:${profile}:${encodeURIComponent(currentRoomId())}`;
  function saveCycleState(profile) {
    try {
      sessionStorage.setItem(cycleStateKey(profile), JSON.stringify({
        at: lastCycleAt[profile],
        assistantSignature: lastAssistantSignature,
        awaitingReply: awaitingMuseReply[profile],
        lastResult: lastResults[profile]
      }));
    } catch { /* Keep the in-memory timer if browser storage is unavailable. */ }
  }

  function setCycleAt(profile, at = Date.now()) {
    lastCycleAt[profile] = at;
    saveCycleState(profile);
  }

  function setLastResult(profile, status) {
    lastResults[profile] = { at: Date.now(), status };
    saveCycleState(profile);
    updateCountdowns();
  }

  function getLatestMuseReplySignature() {
    const root = chatRoot();
    const markedNodes = [...root.querySelectorAll("[aria-label], [data-message-author-role], [data-message-role], [data-role], [data-testid]")]
      .filter(isVisible)
      .filter((node) => {
        const role = [node.getAttribute("data-message-author-role"), node.getAttribute("data-message-role"), node.getAttribute("data-role")].join(" ");
        const label = [node.getAttribute("aria-label"), node.getAttribute("data-testid")].join(" ");
        return /^(assistant|ai|model)$/i.test(clean(role)) || /(assistant|어시스턴트 메시지|뮤즈 답변|AI 답변)/i.test(label);
      });
    const messages = markedNodes.filter((node) => !markedNodes.some((parent) => parent !== node && parent.contains(node)));
    const signatures = messages.map((node) => {
      const id = node.getAttribute("data-message-id") || node.id || "";
      return `${id}:${clean(node.innerText || node.textContent || "")}`;
    }).filter((value) => !value.endsWith(":"));
    return signatures.length ? signatures[signatures.length - 1] : "";
  }

  function recordMuseReply(signature, at = Date.now()) {
    if (!signature || signature === lastAssistantSignature) return false;
    const wasAwaiting = awaitingMuseReply.main || awaitingMuseReply.general;
    lastAssistantSignature = signature;
    for (const profile of ["main", "general"]) {
      lastCycleAt[profile] = at;
      awaitingMuseReply[profile] = false;
      lastResults[profile] = { at, status: "AI 답변 확인" };
      saveCycleState(profile);
    }
    panelNotice = "";
    renderPanel();
    if (wasAwaiting) { try { sharedWindow.__museToolsUsage?.afterWork(); } catch {} }
    return true;
  }

  function restoreCycleState() {
    lastAssistantSignature = getLatestMuseReplySignature();
    for (const profile of ["main", "general"]) {
      try {
        const stored = JSON.parse(sessionStorage.getItem(cycleStateKey(profile)) || "null");
        if (stored && stored.assistantSignature === lastAssistantSignature && Number.isFinite(stored.at)) {
          lastCycleAt[profile] = stored.at;
          awaitingMuseReply[profile] = Boolean(stored.awaitingReply);
          lastResults[profile] = stored.lastResult || null;
        } else {
          lastCycleAt[profile] = Date.now();
          awaitingMuseReply[profile] = false;
          lastResults[profile] = null;
          saveCycleState(profile);
        }
      } catch {
        lastCycleAt[profile] = Date.now();
        awaitingMuseReply[profile] = false;
        lastResults[profile] = null;
      }
    }
  }
  const profileHasRoom = (profile, roomId = currentRoomId()) => profile === "main"
    ? Boolean(settings.main.room) && settings.main.room === roomId
    : settings.general.rooms.includes(roomId);
  const isEnabled = (profile) => !globalPaused && settings[profile].enabled && profileHasRoom(profile);

  function formatRemaining(milliseconds) {
    const seconds = Math.ceil(Math.max(0, milliseconds) / 1000);
    return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  }

  function updateCountdowns() {
    for (const profile of ["main", "general"]) {
      const node = countdownNodes[profile];
      if (!node?.isConnected) continue;
      const result = lastResults[profile];
      const last = result ? `마지막: ${result.status} (${new Date(result.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})` : "아직 동작 기록 없음";
      if (globalPaused) {
        node.textContent = `전체 일시정지 · ${last}`;
      } else if (!settings[profile].enabled || !profileHasRoom(profile)) {
        node.textContent = `깨우기 꺼짐 · ${last}`;
      } else {
        const remaining = settings[profile].idleMinutes * 60_000 - (Date.now() - lastCycleAt[profile]);
        node.textContent = `${awaitingMuseReply[profile] ? "답변 대기 · " : "다음 확인 "}${formatRemaining(remaining)} · ${last}`;
      }
    }
  }

  function setWakePanelCollapsed(collapsed) {
    wakePanelCollapsed = true;
    try { sessionStorage.setItem("museToolsWakePanelCollapsed", collapsed ? "1" : "0"); } catch {}
    renderPanel();
  }

  function applyPanelPosition() {
    if (!panel || !Number.isFinite(panelPosition)) return;
    const maxTop = Math.max(0, innerHeight - panel.offsetHeight);
    let top = Math.min(Math.max(0, panelPosition), maxTop);
    const other = document.querySelector("#muse-tools-approval-panel");
    if (other?.isConnected) {
      const otherRect = other.getBoundingClientRect();
      if (top < otherRect.bottom && top + panel.offsetHeight > otherRect.top) {
        const alternatives = [otherRect.top - panel.offsetHeight, otherRect.bottom]
          .filter((candidate) => candidate >= 0 && candidate <= maxTop);
        if (alternatives.length) top = alternatives.sort((a, b) => Math.abs(a - top) - Math.abs(b - top))[0];
      }
    }
    panel.style.right = "14px";
    panel.style.top = `${top}px`;
    panel.style.bottom = "auto";
    panel.style.left = "auto";
    panelPosition = top;
  }

  function makeDraggable(handle) {
    handle.style.cssText += ";cursor:grab;user-select:none";
    handle.title = "끌어서 위치 이동";
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const rect = panel.getBoundingClientRect();
      const startY = event.clientY;
      const originTop = rect.top;
      const pointerId = event.pointerId;
      handle.style.cursor = "grabbing";
      panel.style.top = `${originTop}px`;
      panel.style.bottom = "auto";
      panel.style.left = "auto";
      panel.style.right = "14px";
      let dragged = false;
      const move = (moveEvent) => {
        if (Math.abs(moveEvent.clientY - startY) > 4) dragged = true;
        if (moveEvent.pointerId !== pointerId) return;
        panelPosition = Math.min(Math.max(0, originTop + moveEvent.clientY - startY), Math.max(0, innerHeight - panel.offsetHeight));
        applyPanelPosition();
      };
      const finish = (finishEvent) => {
        if (finishEvent.pointerId !== pointerId) return;
        handle.style.cursor = "grab";
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        if (dragged) handle.dataset.museToolsDragged = "1";
        safeStorageSet({ museToolsWakePanelRightTopV2: panelPosition });
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
      sharedWindow.__museToolsRegisterCleanup?.(() => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
      });
      event.preventDefault();
    });
  }

  function chatRoot() {
    const selectors = ["main", "[role='main']", "#chat", "[class*='conversation']", "[class*='chat']"];
    for (const selector of selectors) {
      const candidates = [...document.querySelectorAll(selector)].filter(isVisible);
      const candidate = candidates.find((element) => element.querySelector("textarea,[contenteditable='true'],[role='textbox']"));
      if (candidate) return candidate;
    }
    return document.body;
  }

  function findInput() {
    const fields = [...document.querySelectorAll("textarea,[contenteditable='true'],[role='textbox'],input:not([type='button']):not([type='submit'])")].filter((field) => {
      if (!isVisible(field) || field.disabled || field.getAttribute("aria-disabled") === "true") return false;
      const details = [field.type, field.name, field.id, field.placeholder, field.getAttribute("aria-label"), field.getAttribute("data-testid")].join(" ").toLowerCase();
      return field.type !== "search" && !/(search|검색|query|찾기)/i.test(details);
    });
    const scored = fields.map((field) => {
      const details = [field.name, field.id, field.placeholder, field.getAttribute("aria-label"), field.getAttribute("data-testid")].join(" ").toLowerCase();
      const rect = field.getBoundingClientRect();
      let score = 0;
      if (field instanceof HTMLTextAreaElement || field.isContentEditable || field.getAttribute("role") === "textbox") score += 35;
      if (/(message|chat|메시지|대화|reply|답장|compose)/i.test(details)) score += 45;
      if (field instanceof HTMLInputElement && !/(message|chat|메시지|대화|reply|답장|compose)/i.test(details)) score -= 30;
      if (rect.top + rect.height / 2 > innerHeight * 0.55) score += 55;
      if (rect.width > innerWidth * 0.3) score += 15;
      if (field.closest("form")) score += 10;
      return { field, score };
    }).sort((a, b) => b.score - a.score);
    return scored[0]?.score >= 60 ? scored[0].field : null;
  }

  function findSendButton(field) {
    const scopes = [field?.closest("form"), chatRoot(), field?.parentElement, field?.parentElement?.parentElement].filter(Boolean);
    const buttons = [...new Set(scopes.flatMap((scope) => [...scope.querySelectorAll("button,[role='button'],input[type='submit']")]))]
      .filter((button) => isVisible(button) && button !== field && !button.contains(field));
    const fieldRect = field.getBoundingClientRect();
    const fieldCenterY = fieldRect.top + fieldRect.height / 2;
    const form = field.closest("form");
    const ranked = buttons.map((button) => {
      const label = clean([button.innerText, button.textContent, button.getAttribute("aria-label"), button.value, button.title].join(" ")).toLowerCase();
      const rect = button.getBoundingClientRect();
      const centerY = rect.top + rect.height / 2;
      const verticalDistance = Math.abs(centerY - fieldCenterY);
      const horizontalDistance = Math.max(0, fieldRect.right - rect.right, rect.left - fieldRect.right);
      let commonDepth = 99;
      let node = field.parentElement;
      for (let depth = 0; node && depth < 8; depth += 1, node = node.parentElement) {
        if (node.contains(button)) {
          commonDepth = depth;
          break;
        }
      }
      const excluded = /(mic|microphone|voice|audio|record|dictat|마이크|음성|녹음)/i.test(label);
      const explicit = /^(send|submit|전송|보내기|메시지 보내기)(?:\s|$)/i.test(label);
      const nearComposer = verticalDistance <= Math.max(80, fieldRect.height + 40) && rect.right >= fieldRect.left - 40;
      return { button, excluded, explicit, nearComposer, commonDepth, verticalDistance, horizontalDistance, sameForm: Boolean(form && button.closest("form") === form) };
    }).filter((item) => !item.excluded && (item.explicit || item.nearComposer));
    ranked.sort((a, b) => Number(b.sameForm) - Number(a.sameForm)
      || a.commonDepth - b.commonDepth
      || Number(b.explicit) - Number(a.explicit)
      || a.verticalDistance - b.verticalDistance
      || a.horizontalDistance - b.horizontalDistance);
    return ranked[0]?.button || null;
  }

  async function waitForSendButton(field, timeoutMs = 1500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const button = findSendButton(field);
      if (button && !button.disabled && button.getAttribute("aria-disabled") !== "true") return button;
      await new Promise((resolve) => setTimeout(resolve, 75));
    }
    return findSendButton(field);
  }

  function ensurePanel() {
    const existing = document.querySelectorAll("#mainmuse-nudge-panel");
    if (existing.length > 1) [...existing].slice(1).forEach((node) => node.remove());
    if (existing.length === 1) { panel = existing[0]; return; }
    if (panel?.isConnected) return;
    panel = document.createElement("aside");
    panel.id = "mainmuse-nudge-panel";
    panel.style.cssText = "position:fixed;right:14px;bottom:250px;z-index:2147483647;width:340px;max-width:min(340px,calc(100vw - 28px));max-height:230px;overflow:auto;padding:9px 11px;border:1px solid #665b74;border-radius:8px;background:rgba(30,27,34,.94);color:#f4eff9;font:12px/1.4 system-ui,sans-serif;box-shadow:0 3px 14px #0005;pointer-events:auto";
    document.documentElement.appendChild(panel);
    applyPanelPosition();
    renderPanel();
  }


  function createSwitch(label, on, title, onClick) {
    const row = document.createElement("button");
    row.type = "button";
    row.setAttribute("role", "switch");
    row.setAttribute("aria-checked", String(Boolean(on)));
    row.title = title;
    row.style.cssText = "display:flex;align-items:center;gap:7px;width:100%;padding:3px 2px;border:0;background:transparent;color:#fff;font:11px system-ui,sans-serif;cursor:pointer;text-align:left";
    const text = document.createElement("span");
    text.style.cssText = "flex:1;min-width:0";
    text.textContent = label;
    const track = document.createElement("span");
    track.style.cssText = `position:relative;flex:none;width:36px;height:20px;border-radius:999px;background:${on ? "#7b5ea7" : "#4a4a4a"};transition:background .15s`;
    const knob = document.createElement("span");
    knob.style.cssText = `position:absolute;top:2px;${on ? "right:2px" : "left:2px"};width:16px;height:16px;border-radius:50%;background:#fff`;
    track.appendChild(knob);
    row.append(text, track);
    row.addEventListener("click", onClick);
    return row;
  }

  function renderPanel() {
    if (!panel?.isConnected) return;
    const modeFor = (profile) => {
      const config = settings[profile];
      if (globalPaused) return "전체 일시정지";
      if (profile === "main" && !config.room) return "채팅 고정 필요";
      if (profile === "general" && !config.rooms.length) return "채팅 고정 필요";
      if (!profileHasRoom(profile)) return profile === "general" ? `${config.rooms.length}개 채팅 깨우기 중` : "다른 채팅에 고정됨";
      if (!config.enabled) return "꺼짐";
      return awaitingMuseReply[profile] ? "뮤즈 답변 대기" : "깨우기 중";
    };
    panel.replaceChildren();
    panel.style.display = "none"; panel.style.width = wakePanelCollapsed ? "44px" : "340px";
    panel.style.maxHeight = wakePanelCollapsed ? "44px" : "70vh";
    panel.style.padding = wakePanelCollapsed ? "2px" : "9px 11px";
    panel.style.borderRadius = wakePanelCollapsed ? "999px" : "8px";
    panel.style.overflow = wakePanelCollapsed ? "hidden" : "auto";
    if (wakePanelCollapsed) {
      const expand = document.createElement("button");
      expand.type = "button";
      expand.textContent = globalPaused ? "멈춤" : "뮤즈";
      expand.title = `${globalPaused ? "Muse 자동화 일시정지" : "뮤즈 깨우기 상태"} · 눌러 펼치기`;
      expand.setAttribute("aria-label", expand.title);
      expand.style.cssText = `width:40px;height:40px;border:0;border-radius:50%;background:${globalPaused ? "#3a3a3a" : "#4b3a58"};color:#fff;font:11px system-ui,sans-serif;cursor:pointer`;
      expand.title = "깨우기 상태 (설정은 확장 프로그램 팝업)";
      makeDraggable(expand);
      expand.title += " · 끌어서 위아래로 이동";
      panel.appendChild(expand);
      if (Number.isFinite(panelPosition)) applyPanelPosition();
      return;
    }
    const header = document.createElement("div");
    header.style.cssText = "display:flex;align-items:center;gap:6px";
    const title = document.createElement("div");
    title.style.cssText = "flex:1;min-width:0";
    title.textContent = "⋮⋮ 뮤즈 깨우기 상태";
    makeDraggable(title);
    const collapse = document.createElement("button");
    collapse.type = "button";
    collapse.textContent = "−";
    collapse.title = "작은 아이콘으로 접기";
    collapse.style.cssText = "border:1px solid #756780;border-radius:5px;background:#332d38;color:#fff;width:24px;height:22px;cursor:pointer";
    collapse.addEventListener("click", () => setWakePanelCollapsed(true));
    header.append(title, collapse);
    panel.appendChild(header);
    panel.appendChild(createSwitch("전체 자동화", !globalPaused, "현재 Chrome 프로필의 메인·일반 깨우기와 자동 수락을 함께 멈추거나 다시 켭니다.", () => safeStorageSet({ museToolsGlobalPaused: !globalPaused })));
    panel.appendChild(createProfilePanelLine("main", modeFor("main")));
    panel.appendChild(createProfilePanelLine("general", modeFor("general")));
    if (panelNotice) {
      const notice = document.createElement("div");
      notice.style.cssText = "margin-top:5px;color:#ffd6a0";
      notice.textContent = panelNotice;
      panel.appendChild(notice);
    }
    if (Number.isFinite(panelPosition)) applyPanelPosition();
  }

  function createMonitorButton(profile) {
    const sw = createSwitch("깨우기", settings[profile].enabled, `${profile === "main" ? "팀장" : "사원"} 자동 깨우기를 켜거나 끕니다.`, () => {
      safeStorageSet({ [enabledStorageKey(profile)]: !settings[profile].enabled });
    });
    sw.style.width = "auto";
    return sw;
  }

  function createProfilePanelLine(profile, mode) {
    const line = document.createElement("div");
    line.style.cssText = "display:flex;flex-direction:column;gap:4px;margin-top:6px";
    const label = document.createElement("div");
    label.style.cssText = "font-weight:600";
    label.textContent = `${profile === "main" ? "팀장" : "사원"} · ${mode}`;
    const status = document.createElement("div");
    status.style.cssText = "font-size:10px;opacity:.78;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
    countdownNodes[profile] = status;
    const controls = document.createElement("div");
    controls.style.cssText = "display:flex;align-items:center;gap:5px";
    const interval = document.createElement("input");
    interval.type = "number";
    interval.min = "1";
    interval.max = "240";
    interval.step = "1";
    interval.value = String(settings[profile].idleMinutes);
    interval.title = "뮤즈 답변이 없을 때 다시 깨우기까지 기다릴 시간(분)";
    interval.setAttribute("aria-label", `${profile === "main" ? "팀장" : "사원"} 주기(분)`);
    interval.style.cssText = "box-sizing:border-box;width:42px;padding:3px 2px;border:1px solid #756780;border-radius:5px;background:#29252e;color:#fff;font:11px system-ui,sans-serif";
    interval.addEventListener("change", () => {
      const minutes = Math.min(240, Math.max(1, Math.floor(Number(interval.value) || DEFAULT_IDLE_MINUTES)));
      interval.value = String(minutes);
      const key = profile === "main" ? "mainMuseIdleMinutes" : "generalMuseIdleMinutes";
      safeStorageSet({ [key]: minutes });
    });
    const unit = document.createElement("span");
    unit.textContent = "분마다";
    unit.style.cssText = "font-size:10px;opacity:.8;margin-right:auto";
    controls.append(interval, unit, createMonitorButton(profile), createWakeButton(profile));
    const message = document.createElement("textarea");
    message.rows = 2;
    message.maxLength = 10000;
    message.value = settings[profile].message;
    message.title = `${profile === "main" ? "팀장" : "사원"} 깨우기 문구`;
    message.setAttribute("aria-label", message.title);
    message.style.cssText = "box-sizing:border-box;width:100%;padding:4px 6px;border:1px solid #756780;border-radius:5px;background:#29252e;color:#fff;font:11px system-ui,sans-serif;resize:vertical";
    message.addEventListener("change", () => {
      const key = profile === "main" ? "mainMuseNudgeMessage" : "generalMuseNudgeMessage";
      safeStorageSet({ [key]: message.value.trim() });
    });
    const pinStatus = document.createElement("div");
    pinStatus.style.cssText = "font-size:10px;opacity:.78";
    pinStatus.textContent = profileHasRoom(profile) ? "이 채팅 깨우기 중" : "다른 채팅 깨우기 중";
    line.append(label, status, controls, message, pinStatus);
    updateCountdowns();
    return line;
  }

  function createWakeButton(profile) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "지금 깨우기";
    button.disabled = !profileHasRoom(profile) || sending;
    button.title = button.disabled ? "해당 프로필에 고정한 Muse 채팅을 열어 주세요." : "설정된 문구를 지금 채팅에 보냅니다.";
    button.style.cssText = "flex:none;padding:3px 7px;border:1px solid #89749b;border-radius:6px;background:#4b3a58;color:#fff;font:11px system-ui,sans-serif;cursor:pointer";
    if (button.disabled) button.style.opacity = ".55";
    button.addEventListener("click", () => wakeNow(profile));
    return button;
  }

  async function wakeNow(profile) {
    if (!clean(settings[profile].message)) {
      panelNotice = "메시지가 비어 있어 깨우지 않습니다.";
      renderPanel();
      return;
    }
    if (!profileHasRoom(profile)) {
      panelNotice = "해당 뮤즈 채팅을 열고 다시 눌러 주세요.";
      renderPanel();
      return;
    }
    if (sending) return;
    panelNotice = "메시지를 보내는 중…";
    renderPanel();
    let result;
    try {
      result = await sendConfiguredMessage(profile);
    } catch {
      awaitingMuseReply[profile] = false;
      setCycleAt(profile);
      panelNotice = "전송 중 오류가 났어요. 자동 전송은 다음 주기에 다시 시도합니다.";
      setLastResult(profile, "전송 오류 · 다음 주기에 재시도");
      renderPanel();
      return;
    }
    if (result.ok) {
      awaitingMuseReply[profile] = true;
      setCycleAt(profile);
      panelNotice = result.warning || "";
      setLastResult(profile, "전송 완료 · 답변 대기");
      recordAndRender(profile);
    } else {
      awaitingMuseReply[profile] = false;
      setCycleAt(profile);
      panelNotice = result.error;
      setLastResult(profile, "전송 실패 · 다음 주기에 재시도");
      renderPanel();
    }
  }

  function recordAndRender(profile) {
    const config = settings[profile];
    const key = profile === "main" ? "mainMuseNudgeHistory" : "generalMuseNudgeHistory";
    safeStorageSet({ [key]: { at: Date.now(), text: config.message } });
    if (!lastResults[profile]?.status.startsWith("전송 완료")) setLastResult(profile, "전송 완료 · 답변 대기");
    renderPanel();
  }

  function setInputValue(field, text) {
    field.focus();
    if (field.isContentEditable || field.getAttribute("role") === "textbox") {
      field.textContent = text;
      field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      return;
    }
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(field, text);
    else field.value = text;
    field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function getInputText(field) {
    return field.isContentEditable || field.getAttribute("role") === "textbox" ? field.textContent || "" : field.value || "";
  }

  function pressEnter(field) {
    field.focus();
    for (const type of ["keydown", "keypress", "keyup"]) {
      field.dispatchEvent(new KeyboardEvent(type, {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true
      }));
    }
  }

  function countText(haystack, needle) {
    if (!needle) return 0;
    return haystack.split(needle).length - 1;
  }

  function recordDebug(profile, entry) {
    debugLog = [...debugLog, { at: Date.now(), profile, room: currentRoomId(), ...entry }].slice(-50);
    safeStorageSet({ museToolsDebugLog: debugLog });
  }

  async function sendConfiguredMessage(profile) {
    if (!clean(settings[profile].message)) return { ok: false, error: "메시지가 비어 있어 깨우지 않습니다." };
    if (sending || pendingSend[profile]) return { ok: false, error: "이미 메시지를 보내고 있어요. 잠시 뒤 다시 눌러 주세요." };
    if (!profileHasRoom(profile)) {
      recordDebug(profile, { action: "blocked", reason: "고정 채팅과 주소 다름" });
      return { ok: false, error: "고정한 채팅이 아니에요." };
    }
    const field = findInput();
    if (!field) return { ok: false, error: "채팅 입력창을 찾지 못했어요. 이 Muse 화면에서는 입력창 구조를 확인해야 해요." };
    if (clean(getInputText(field))) {
      const same = clean(getInputText(field)) === clean(settings[profile].message);
      recordDebug(profile, { action: "blocked", reason: same ? "같은 문구 이미 입력됨" : "입력창 비어 있지 않음" });
      return { ok: false, error: "입력창에 이미 문구가 있어요." };
    }
    try { await sharedWindow.__museToolsUsage?.beforeWork(); } catch {}
    const messageText = clean(settings[profile].message);
    const priorMessageCount = countText(clean(chatRoot().innerText || ""), messageText);
    sending = true;
    pendingSend[profile] = true;
    try {
      recordDebug(profile, { action: "input", count: 1 });
      setInputValue(field, settings[profile].message);
      const currentButton = await waitForSendButton(field);
      if (currentButton && !currentButton.disabled && currentButton.getAttribute("aria-disabled") !== "true") {
        currentButton.focus({ preventScroll: true });
        currentButton.click();
      } else {
        const form = field.closest("form");
        if (form?.requestSubmit) form.requestSubmit();
      }
      await new Promise((resolve) => setTimeout(resolve, 800));
      const sentOnce = () => countText(clean(chatRoot().innerText || ""), messageText) > priorMessageCount;
      const messageStillInInput = () => clean(getInputText(field)) === messageText;
      if (messageStillInInput() && !sentOnce()) {
        const form = field.closest("form");
        if (form?.requestSubmit && currentButton && !currentButton.disabled && currentButton.getAttribute("aria-disabled") !== "true") {
          try {
            if (currentButton instanceof HTMLButtonElement && currentButton.type === "submit") form.requestSubmit(currentButton);
            else if (currentButton instanceof HTMLInputElement && currentButton.type === "submit") form.requestSubmit(currentButton);
            else form.requestSubmit();
            await new Promise((resolve) => setTimeout(resolve, 700));
          } catch {
            // The site's button may not be a native form submitter; Enter remains the last fallback.
          }
        }
      }
      if (messageStillInInput() && !sentOnce()) {
        pressEnter(field);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (messageStillInInput() && !sentOnce()) {
        recordDebug(profile, { action: "send_unconfirmed" });
        return { ok: false, error: "문구는 입력했지만 전송되지 않았어요. 전송 버튼을 확인하거나 Enter 전송을 허용하는지 확인해 주세요." };
      }
      recordDebug(profile, { action: "send_confirmed" });
      return { ok: true };
    } finally {
      sending = false;
      pendingSend[profile] = false;
    }
  }

  async function nudge(profile) {
    const config = settings[profile];
    if (!clean(config.message)) return;
    if (!isEnabled(profile) || sending || Date.now() - lastCycleAt[profile] < config.idleMinutes * 60_000) return;
    let result;
    try {
      result = await sendConfiguredMessage(profile);
    } catch {
      awaitingMuseReply[profile] = false;
      setCycleAt(profile);
      panelNotice = `${profile === "main" ? "팀장" : "사원"} 전송 오류. 설정한 다음 주기에 다시 시도합니다.`;
      setLastResult(profile, "전송 오류 · 다음 주기에 재시도");
      recordAndRender(profile);
      return;
    }
    if (result.ok) {
      awaitingMuseReply[profile] = true;
      setCycleAt(profile);
      panelNotice = result.warning || "";
      setLastResult(profile, "전송 완료 · 답변 대기");
      recordAndRender(profile);
    } else {
      awaitingMuseReply[profile] = false;
      setCycleAt(profile);
      panelNotice = `${profile === "main" ? "팀장" : "사원"} 전송 실패: ${result.error}`;
      setLastResult(profile, "전송 실패 · 다음 주기에 재시도");
      renderPanel();
    }
  }

  const loadedAt = Date.now();
  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      const signature = getLatestMuseReplySignature();
      if (signature) recordMuseReply(signature);
      if (Date.now() - loadedAt < 90000) return;
      nudge("main");
      nudge("general");
    }, 1000);
  }

  function startObserver() {
    observer?.disconnect();
    observer = new MutationObserver(() => {
      scheduleScan();
    });
    observer.observe(chatRoot(), { childList: true, subtree: true, characterData: true });
  }

  safeStorageGet({
    mainMuseNudgeEnabled: false,
    mainMuseIdleMinutes: DEFAULT_IDLE_MINUTES,
    mainMuseNudgeMessage: DEFAULT_MAIN_MESSAGE,
    mainMuseNudgeRoom: "",
    museToolsGlobalPaused: false,
    generalMuseNudgeEnabled: false,
    generalMuseIdleMinutes: DEFAULT_IDLE_MINUTES,
    generalMuseNudgeMessage: DEFAULT_GENERAL_MESSAGE,
    generalMuseNudgeRooms: [],
    generalMuseNudgeRoom: "",
    museToolsWakePanelRightTopV2: null,
    museToolsMainPinManualUnpin: false
  }, (stored) => {
    settings = {
      main: { enabled: Boolean(stored.mainMuseNudgeEnabled), idleMinutes: Math.max(1, Number(stored.mainMuseIdleMinutes) || DEFAULT_IDLE_MINUTES), message: stored.mainMuseNudgeMessage || "", room: stored.mainMuseNudgeRoom || "" },
      general: { enabled: Boolean(stored.generalMuseNudgeEnabled), idleMinutes: Math.max(1, Number(stored.generalMuseIdleMinutes) || DEFAULT_IDLE_MINUTES), message: stored.generalMuseNudgeMessage || "", rooms: Array.isArray(stored.generalMuseNudgeRooms) && stored.generalMuseNudgeRooms.length ? stored.generalMuseNudgeRooms : (stored.generalMuseNudgeRoom ? [stored.generalMuseNudgeRoom] : []) }
    };
    globalPaused = Boolean(stored.museToolsGlobalPaused);
    if (!settings.main.room && !settings.general.rooms.length && !stored.museToolsMainPinManualUnpin) {
      settings.main.room = currentRoomId();
      safeStorageSet({ mainMuseNudgeRoom: settings.main.room });
    }
    restoreCycleState();
    panelPosition = stored.museToolsWakePanelRightTopV2;
    ensurePanel();
    startObserver();
    setInterval(scheduleScan, 5000);
    setInterval(updateCountdowns, 1000);
  });

  safeOnChanged((changes, area) => {
    if (area !== "local") return;
    if (changes.museToolsGlobalPaused) globalPaused = Boolean(changes.museToolsGlobalPaused.newValue);
    if (changes.mainMuseNudgeEnabled) settings.main.enabled = Boolean(changes.mainMuseNudgeEnabled.newValue);
    if (changes.mainMuseIdleMinutes) settings.main.idleMinutes = Math.max(1, Number(changes.mainMuseIdleMinutes.newValue) || DEFAULT_IDLE_MINUTES);
    if (changes.mainMuseNudgeMessage) settings.main.message = changes.mainMuseNudgeMessage.newValue || "";
    if (changes.mainMuseNudgeRoom) settings.main.room = changes.mainMuseNudgeRoom.newValue || "";
    if (changes.generalMuseNudgeEnabled) settings.general.enabled = Boolean(changes.generalMuseNudgeEnabled.newValue);
    if (changes.generalMuseIdleMinutes) settings.general.idleMinutes = Math.max(1, Number(changes.generalMuseIdleMinutes.newValue) || DEFAULT_IDLE_MINUTES);
    if (changes.generalMuseNudgeMessage) settings.general.message = changes.generalMuseNudgeMessage.newValue || "";
    if (changes.generalMuseNudgeRooms) settings.general.rooms = Array.isArray(changes.generalMuseNudgeRooms.newValue) ? changes.generalMuseNudgeRooms.newValue : [];
    if (changes.generalMuseNudgeRoom && !changes.generalMuseNudgeRooms) settings.general.rooms = changes.generalMuseNudgeRoom.newValue ? [changes.generalMuseNudgeRoom.newValue] : [];
    if (changes.museToolsWakePanelRightTopV2) panelPosition = changes.museToolsWakePanelRightTopV2.newValue;
    renderPanel();
    updateCountdowns();
    scheduleScan();
  });

  safeOnMessage((request, _sender, sendResponse) => {
    if (request?.type === "muse-tools-wake-check") { scheduleScan(); try { sharedWindow.__museToolsPollBroadcast?.(); sharedWindow.__museToolsPollDirect?.(); sharedWindow.__museToolsPollMsg?.(); } catch {} return; }
    if (request?.type === "getCurrentMuseRoom" || request?.type === "getMainMuseRoom") {
      sendResponse({ roomId: currentRoomId() });
      return true;
    }
    if (request?.type === "testMuseNudge" || request?.type === "testMainMuseNudge") {
      const profile = request?.profile === "general" ? "general" : "main";
      const config = settings[profile];
      if (!profileHasRoom(profile)) {
        sendResponse({ ok: false, error: "확장 프로그램 팝업에서 채팅을 고정해 주세요." });
        return true;
      }
      sendConfiguredMessage(profile).then((result) => {
        setCycleAt(profile);
        if (result.ok) {
          awaitingMuseReply[profile] = true;
          panelNotice = result.warning || "";
          recordAndRender(profile);
        } else {
          awaitingMuseReply[profile] = false;
          panelNotice = result.error;
          renderPanel();
        }
        sendResponse(result);
      }).catch(() => {
        awaitingMuseReply[profile] = false;
        setCycleAt(profile);
        sendResponse({ ok: false, error: "전송 중 오류가 났어요. 다음 설정 주기에 다시 시도합니다." });
      });
      return true;
    }
    return false;
  });
})();

(() => { if (sharedWindow.__museToolsReconnect) return; sharedWindow.__museToolsReconnect = true; setInterval(() => { try { const r = chrome.runtime.sendMessage({ type: "muse-tools-ping" }, () => { try { void chrome.runtime.lastError; } catch {} }); if (r && r.catch) r.catch(() => {}); } catch {} }, 20000); })();

  }
})();


/* ===== 1.130.84 추가: muse-screen-dump (화면 구조 수집, 읽기 전용) ===== */
/*
 * muse-screen-dump.js — muse.ai 실제 화면 구조 수집 모듈 (읽기 전용)
 *
 * 목적: 뮤즈 브라우저가 muse.ai를 여는 것 자체가 차단돼 실제 화면을
 * 볼 수 없을 때, 페이지 안에서 도는 muse-tools 스크립트가 화면 구조와
 * 버튼 목록을 읽어 JSON으로 보고한다. 대표님 캡처가 필요 없다.
 *
 * 안전 규칙:
 * - 버튼을 자동으로 누르지 않는다. 수집만 한다.
 * - 입력칸 값(value)은 절대 읽지 않는다. 비밀번호 칸은 존재와 위치만 기록.
 * - 초대 링크 값(muse.ai/p/...), 토큰처럼 보이는 긴 문자열, 이메일,
 *   URL 쿼리/해시는 결과에서 지운다.
 * - 자기 확장 패널(muse-tools-* , #mainmuse-nudge-panel) 요소는 제외한다.
 * - 자동 실행하지 않는다. 메뉴/단축키/함수 호출로 사람이 실행할 때만 수집.
 *
 * 보고 경로(우선순위):
 * 1) 기존 사용량 서버 재사용: POST {서버}/screen-dump (서버 쪽 수신 추가 필요)
 * 2) 클립보드 복사: JSON을 복사해 채팅에 붙여 넣기
 * 3) 파일 내려받기: muse-screen-dump-시각.json 저장 후 파일로 전달
 * 4) 최근 기록 표시: 요약 한 줄만 기록 콜백으로 전달
 *
 * 사용:
 * - Tampermonkey판: GM_registerMenuCommand "화면 구조 수집" 메뉴 등록
 * - 확장본: manifest content_scripts js 목록에 이 파일 추가
 * - 수동: window.__museScreenDump.collect() / .copy() / .download()
 * - 단축키: Ctrl+Shift+9 (수집 후 클립보드 복사 시도)
 */
(() => {
  "use strict";

  const OWN_PANEL_SELECTOR =
    "#muse-tools-settings-panel,#muse-tools-settings-button,#muse-tools-usage-circle," +
    "#muse-tools-approval-panel,#mainmuse-nudge-panel,[id^='muse-tools-']";
  const SELECTOR =
    "button,a[href],input,textarea,select,[role='button'],[role='link']," +
    "[role='tab'],[role='menuitem'],h1,h2,h3,h4,h5,h6,[role='heading']";
  const MAX_TEXT = 120;
  const MAX_ITEMS = 500;

  // 민감 문자열 제거: 초대 링크, 토큰형 긴 문자열, 이메일, 쿼리/해시
  function sanitizeText(value) {
    let s = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
    s = s.replace(/https?:\/\/[^\s"'<>]+/gi, (url) => sanitizeUrl(url));
    s = s.replace(/muse\.ai\/p\/[^\s"'<>]+/gi, "muse.ai/p/[제외]");
    s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[이메일 제외]");
    // 토큰처럼 보이는 긴 연속 문자열(영숫자·-·_ 24자 이상, 숫자/대문자 포함)
    s = s.replace(/[A-Za-z0-9_-]{24,}/g, (m) =>
      /[0-9]/.test(m) && /[A-Za-z]/.test(m) ? "[토큰형 문자열 제외]" : m);
    if (s.length > MAX_TEXT) s = s.slice(0, MAX_TEXT) + "…";
    return s;
  }

  // URL은 출처+경로만. /p/ 뒤 값과 쿼리·해시는 버린다.
  function sanitizeUrl(value) {
    try {
      const u = new URL(String(value), "https://muse.ai/");
      let path = u.pathname.replace(/^\/p\/[^/]+/, "/p/[제외]");
      path = path.replace(/\/[A-Za-z0-9_-]{24,}(?=\/|$)/g, "/[제외]");
      return u.origin + path;
    } catch {
      return sanitizeText(String(value).split(/[?#]/)[0]);
    }
  }

  function isVisible(el, win) {
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    if (win && typeof win.getComputedStyle === "function") {
      try {
        const st = win.getComputedStyle(el);
        if (st.display === "none" || st.visibility === "hidden") return false;
        if (st.opacity === "0") return false;
      } catch { /* 스타일 확인 실패 시 크기만으로 판단 */ }
    }
    return true;
  }

  function describe(el, win) {
    const rect = el.getBoundingClientRect();
    const tag = String(el.tagName || "").toLowerCase();
    const item = {
      tag,
      text: sanitizeText(el.innerText != null ? el.innerText : el.textContent),
      rect: {
        x: Math.round(rect.x), y: Math.round(rect.y),
        width: Math.round(rect.width), height: Math.round(rect.height),
      },
    };
    const role = el.getAttribute && el.getAttribute("role");
    if (role) item.role = role;
    const aria = el.getAttribute && el.getAttribute("aria-label");
    if (aria) item.ariaLabel = sanitizeText(aria);
    const title = el.getAttribute && el.getAttribute("title");
    if (title) item.title = sanitizeText(title);
    if (tag === "input" || tag === "textarea" || tag === "select") {
      item.type = (el.getAttribute && el.getAttribute("type")) || tag;
      const ph = el.getAttribute && el.getAttribute("placeholder");
      if (ph) item.placeholder = sanitizeText(ph);
      // value는 의도적으로 읽지 않는다(비밀번호·토큰 보호).
      item.text = "";
    }
    if (tag === "a") {
      const href = el.getAttribute && el.getAttribute("href");
      if (href) item.href = sanitizeUrl(href);
    }
    if (el.disabled || (el.getAttribute && el.getAttribute("aria-disabled") === "true")) {
      item.disabled = true;
    }
    return item;
  }

  function collect(doc, win) {
    doc = doc || (typeof document !== "undefined" ? document : null);
    win = win || (typeof window !== "undefined" ? window : null);
    if (!doc) throw new Error("document 없음");
    const all = Array.from(doc.querySelectorAll(SELECTOR));
    const items = [];
    let excludedOwn = 0;
    let excludedHidden = 0;
    for (const el of all) {
      if (items.length >= MAX_ITEMS) break;
      if (el.closest && el.closest(OWN_PANEL_SELECTOR)) { excludedOwn += 1; continue; }
      if (!isVisible(el, win)) { excludedHidden += 1; continue; }
      items.push(describe(el, win));
    }
    const loc = (win && win.location) || doc.location || {};
    return {
      kind: "muse-screen-dump",
      version: 1,
      capturedAt: new Date().toISOString(),
      url: sanitizeUrl(loc.href || ""),
      title: sanitizeText(doc.title || ""),
      viewport: win
        ? { width: win.innerWidth || 0, height: win.innerHeight || 0 }
        : null,
      counts: { collected: items.length, excludedOwnPanel: excludedOwn, excludedHidden },
      items,
    };
  }

  async function copyToClipboard(doc, win) {
    const json = JSON.stringify(collect(doc, win), null, 2);
    const nav = (win && win.navigator) || (typeof navigator !== "undefined" ? navigator : null);
    if (nav && nav.clipboard && nav.clipboard.writeText) {
      await nav.clipboard.writeText(json);
      return { ok: true, method: "clipboard", bytes: json.length };
    }
    return { ok: false, method: "clipboard", reason: "클립보드 API 없음", json };
  }

  function downloadJson(doc, win) {
    const data = collect(doc, win);
    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = doc.createElement("a");
    a.href = url;
    a.download = "muse-screen-dump-" + data.capturedAt.replace(/[:.]/g, "-") + ".json";
    doc.body.appendChild(a);
    a.click(); // 내려받기 링크만 누른다. 페이지 버튼은 누르지 않는다.
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { ok: true, method: "download", file: a.download, bytes: json.length };
  }

  // 기존 사용량 서버 재사용안: 서버에 /screen-dump 수신이 추가돼야 동작한다.
  async function postToServer(serverBase, doc, win, fetchFn) {
    const base = String(serverBase || "").replace(/\/$/, "");
    if (!base) return { ok: false, method: "server", reason: "서버 주소 없음" };
    const doFetch = fetchFn || (typeof fetch !== "undefined" ? fetch : null);
    if (!doFetch) return { ok: false, method: "server", reason: "fetch 없음" };
    const data = collect(doc, win);
    let _tok = "";
    try { _tok = String((typeof GM_getValue === "function" ? GM_getValue("museToolsMsgWindowToken", "") : "") || ""); } catch {}
    if (!_tok) { try { const _cfg = await chrome.storage.local.get({ museToolsMsgWindowToken: "" }); _tok = String(_cfg?.museToolsMsgWindowToken || ""); } catch {} }
    const res = await doFetch(base + "/screen-dump", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Muse-Token": _tok },
      body: JSON.stringify(data),
    });
    return { ok: Boolean(res && res.ok), method: "server", status: res && res.status, counts: data.counts };
  }

  function summaryLine(data) {
    const buttons = data.items.filter(
      (i) => i.tag === "button" || i.role === "button").length;
    return "화면 구조 수집: 요소 " + data.counts.collected + "개(버튼 " + buttons +
      "개), 자기 패널 제외 " + data.counts.excludedOwnPanel + "개, 숨김 제외 " +
      data.counts.excludedHidden + "개";
  }

  function install(doc, win, options) {
    doc = doc || document;
    win = win || window;
    options = options || {};
    const api = {
      collect: () => collect(doc, win),
      copy: () => copyToClipboard(doc, win),
      download: () => downloadJson(doc, win),
      post: (base) => postToServer(base || options.serverBase, doc, win),
      summaryLine,
      sanitizeText,
      sanitizeUrl,
    };
    win.__museScreenDump = api;
    if (typeof GM_registerMenuCommand === "function") {
      const menuIds = [
        GM_registerMenuCommand("화면 구조 수집 (클립보드 복사)", () => { api.copy(); }),
        GM_registerMenuCommand("화면 구조 수집 (파일 내려받기)", () => { api.download(); })
      ];
      sharedWindow.__museToolsRegisterCleanup?.(() => {
        if (typeof GM_unregisterMenuCommand === "function") {
          for (const id of menuIds) { if (id != null) { try { GM_unregisterMenuCommand(id); } catch {} } }
        }
      });
    }
    if (doc.addEventListener) {
      const onScreenDumpKeydown = (e) => {
        if (e.ctrlKey && e.shiftKey && e.key === "9") { api.copy(); }
      };
      doc.addEventListener("keydown", onScreenDumpKeydown);
      sharedWindow.__museToolsRegisterCleanup?.(() => doc.removeEventListener("keydown", onScreenDumpKeydown));
    }
    // 실행 버튼: 자기 패널 접두사 id라 수집에서 자동 제외된다.
    const mountButton = () => {
      if (!doc.body || doc.getElementById("muse-tools-screen-dump-button")) return;
      const btn = doc.createElement("button");
      btn.id = "muse-tools-screen-dump-button";
      btn.type = "button";
      btn.textContent = "화면 수집";
      btn.title = "화면 구조를 수집해 클립보드에 복사합니다 (Ctrl+Shift+9)";
      btn.style.cssText =
        "position:fixed;left:12px;bottom:12px;z-index:2147483647;padding:6px 10px;" +
        "border:1px solid #555;border-radius:8px;background:#222;color:#eee;" +
        "font-size:12px;cursor:pointer;opacity:.85";
      btn.addEventListener("click", async () => {
        const before = btn.textContent;
        try {
          const data = api.collect();
          const r = await api.post("https://center.tailf3bf7b.ts.net").catch(() => ({ ok: false }));
          btn.textContent = r.ok ? "서버 전송됨 " + data.counts.collected + "개" : "전송 실패";
          if (!r.ok) { const c = await api.copy(); if (!c.ok) api.download(); }
        } catch {
          btn.textContent = "수집 실패";
        }
        setTimeout(() => { btn.textContent = before; }, 2500);
      });
      doc.body.appendChild(btn);
    };
    if (doc.body) mountButton();
    else if (doc.addEventListener) doc.addEventListener("DOMContentLoaded", mountButton);
    // 모달(dialog)이 열리면 버튼을 그 안으로 옮겨 눌리게 한다.
    setInterval(() => {
      const btn = doc.getElementById("muse-tools-screen-dump-button");
      if (!btn) { mountButton(); return; }
      const dlg = doc.querySelector("dialog[open],[role='dialog']");
      const host = dlg || doc.body;
      if (host && btn.parentElement !== host) host.appendChild(btn);
    }, 500);
    return api;
  }

  const exported = { collect, copyToClipboard, downloadJson, postToServer, summaryLine, sanitizeText, sanitizeUrl, install };
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    install(document, window);
  }
})();
