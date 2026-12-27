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
    if (wasAwaiting) { try { window.__museToolsUsage?.afterWork(); } catch {} }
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
    panel.style.cssText = "position:fixed;right:14px;bottom:250px;z-index:2147483647;width:340px;max-width:min(340px,calc(100vw - 28px));max-height:230px;overflow:auto;padding:9px 11px;border:1px solid #665b74;border-radius:10px;background:rgba(30,27,34,.94);color:#f4eff9;font:12px/1.4 system-ui,sans-serif;box-shadow:0 3px 14px #0005;pointer-events:auto";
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
    panel.style.borderRadius = wakePanelCollapsed ? "999px" : "10px";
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
    const sw = createSwitch("깨우기", settings[profile].enabled, `${profile === "main" ? "메인뮤즈" : "일반 뮤즈"} 자동 깨우기를 켜거나 끕니다.`, () => {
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
    label.textContent = `${profile === "main" ? "메인뮤즈" : "일반 뮤즈"} · ${mode}`;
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
    interval.setAttribute("aria-label", `${profile === "main" ? "메인뮤즈" : "일반 뮤즈"} 깨우기 주기(분)`);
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
    message.title = `${profile === "main" ? "메인뮤즈" : "일반 뮤즈"} 깨우기 문구`;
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
    try { await window.__museToolsUsage?.beforeWork(); } catch {}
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
      panelNotice = `${profile === "main" ? "메인뮤즈" : "일반 뮤즈"} 전송 오류. 설정한 다음 주기에 다시 시도합니다.`;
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
      panelNotice = `${profile === "main" ? "메인뮤즈" : "일반 뮤즈"} 전송 실패: ${result.error}`;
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
    if (request?.type === "muse-tools-wake-check") { scheduleScan(); return; }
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

(() => { if (window.__museToolsReconnect) return; window.__museToolsReconnect = true; setInterval(() => { try { const r = chrome.runtime.sendMessage({ type: "muse-tools-ping" }, () => { try { void chrome.runtime.lastError; } catch {} }); if (r && r.catch) r.catch(() => {}); } catch {} }, 20000); })();
