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
    const res = await doFetch(base + "/screen-dump", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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
      GM_registerMenuCommand("화면 구조 수집 (클립보드 복사)", () => { api.copy(); });
      GM_registerMenuCommand("화면 구조 수집 (파일 내려받기)", () => { api.download(); });
    }
    if (doc.addEventListener) {
      doc.addEventListener("keydown", (e) => {
        if (e.ctrlKey && e.shiftKey && e.key === "9") { api.copy(); }
      });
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
          const r = await api.copy();
          btn.textContent = r.ok ? "복사됨 " + data.counts.collected + "개" : "복사 실패";
          if (!r.ok) api.download();
        } catch {
          btn.textContent = "수집 실패";
        }
        setTimeout(() => { btn.textContent = before; }, 2500);
      });
      doc.body.appendChild(btn);
    };
    if (doc.body) mountButton();
    else if (doc.addEventListener) doc.addEventListener("DOMContentLoaded", mountButton);
    return api;
  }

  const exported = { collect, copyToClipboard, downloadJson, postToServer, summaryLine, sanitizeText, sanitizeUrl, install };
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    install(document, window);
  }
})();
