(() => {
  const safeStorageGet = (...args) => { const cb = typeof args.at(-1) === "function"; try { const r = chrome.storage.local.get(...args); if (r && typeof r.catch === "function") return cb ? r.catch(() => undefined) : r; return r; } catch (e) { return cb ? undefined : Promise.reject(e); } };
  const safeStorageSet = (...args) => { try { const r = chrome.storage.local.set(...args); if (r && typeof r.catch === "function") return r.catch(() => undefined); return r; } catch { return Promise.resolve(); } };
  const safeOnChanged = (fn) => { try { chrome.storage.onChanged.addListener(fn); } catch {} };
  if (window.__museToolsAutoAccept) return;
  window.__museToolsAutoAccept = true;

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
    window.__museToolsPriorityAt = Date.now();
    record(summary);
    try { button.click(); } catch {}
    window.__museToolsPriorityAt = Date.now();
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

  // 예약 타이머·주기 검사 없이 화면 변화 감지 시 바로 검사한다.
  function scan() {
    if ((!enabled && !optionAutoSelect) || globalPaused) return;
    if (window.__museToolsUsageReading) return;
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
    window.__museToolsPriorityAt = Date.now();
    record("자동 수락 사이드바 닫기 클릭");
    try { closeButton.click(); } catch {}
    window.__museToolsPriorityAt = Date.now();
  }


  const resolveEnabled = (stored) => stored.museToolsAutoAcceptEnabled != null
    ? Boolean(stored.museToolsAutoAcceptEnabled)
    : Boolean(stored.museToolsApprovalEnabled) && Boolean(stored.museToolsFileAcceptEnabled);

  window.addEventListener("muse-tools-usage-done", scan);
  window.addEventListener("focus", scan);
  document.addEventListener("visibilitychange", scan);
  safeStorageGet({
    museToolsAutoAcceptEnabled: null,
    museToolsApprovalEnabled: true,
    museToolsFileAcceptEnabled: true,
    museToolsGlobalPaused: false,
    museToolsOptionAutoSelectEnabled: true,
    museToolsApprovalHistory: []
  }, (stored) => {
    if (!stored || typeof stored !== "object") return;
    enabled = resolveEnabled(stored);
    globalPaused = Boolean(stored.museToolsGlobalPaused);
    optionAutoSelect = Boolean(stored.museToolsOptionAutoSelectEnabled);
    history = Array.isArray(stored.museToolsApprovalHistory) ? stored.museToolsApprovalHistory : [];
    if (document.body) {
      new MutationObserver(scan).observe(document.body, { childList: true, subtree: true, attributes: true });
    }
    scan();
  });

  safeOnChanged((changes, area) => {
    if (area !== "local") return;
    if (changes.museToolsGlobalPaused) globalPaused = Boolean(changes.museToolsGlobalPaused.newValue);
    if (changes.museToolsOptionAutoSelectEnabled) optionAutoSelect = Boolean(changes.museToolsOptionAutoSelectEnabled.newValue);
    if (changes.museToolsAutoAcceptEnabled) enabled = Boolean(changes.museToolsAutoAcceptEnabled.newValue);
    else if (changes.museToolsApprovalEnabled || changes.museToolsFileAcceptEnabled) {
      safeStorageGet({
        museToolsAutoAcceptEnabled: null,
        museToolsApprovalEnabled: true,
        museToolsFileAcceptEnabled: true
      }, (stored) => { if (stored) { enabled = resolveEnabled(stored); if (enabled && !globalPaused) scan(); } });
    }
    if (changes.museToolsApprovalHistory) history = changes.museToolsApprovalHistory.newValue || [];
    if ((enabled || optionAutoSelect) && !globalPaused) scan();
  });
})();
