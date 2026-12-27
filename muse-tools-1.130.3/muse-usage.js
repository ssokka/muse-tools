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
  if (window.__museToolsUsage) return;
  let reading = false;
  let queued = false;
  const circle = document.createElement("button");
  circle.type = "button";
  circle.id = "muse-tools-usage-circle";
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
      const at = Number(window.__museToolsPriorityAt || 0);
      if (!at || Date.now() - at > 2000) return;
      await wait(300);
    }
  }
  let lastReadAt=0;
  async function collectCandidates(){
    const candidates=new Set(), pageUrls=new Set(), lazyUrls=new Set();
    const extract=(t)=>{let i=t.indexOf("createServerReference");while(i>=0){const open=t.indexOf("(",i);if(open>=0){let depth=0,end=-1,inStr="";for(let j=open;j<Math.min(t.length,open+2000);j++){const c=t[j];if(inStr){if(c===inStr&&t[j-1]!=="\\")inStr="";}else if(c==='"'||c==="'")inStr=c;else if(c==="(")depth++;else if(c===")"){depth--;if(!depth){end=j;break;}}}if(end>open){const strings=[...t.slice(open+1,end).matchAll(/"([^"]+)"/g)].map(m=>m[1]);const id=strings.find(x=>/^[0-9a-zA-Z_-]{16,128}$/.test(x));const name=strings.find(x=>/Action$/.test(x));if(id&&name==="fetchSubscriptionAction")candidates.add(id);}}i=t.indexOf("createServerReference",i+1);}};
    document.querySelectorAll("script[src],link[href]").forEach(el=>{const u=el.src||el.href;if(u&&u.includes("/_next/static/"))pageUrls.add(u);});
    try{const html=await (await fetch(location.href,{credentials:"include"})).text();for(const m of html.matchAll(/(?:\/_next\/)?static\/(?:immutable\/)?chunks\/[^"'\s]+\.js/g))pageUrls.add(new URL(m[0].startsWith("/")?m[0]:"/_next/"+m[0],location.origin).href);}catch(e){window.__museToolsUsageError=(e?.name||"Error")+": "+(e?.message||e);}
    let checked=0;
    for(const src of pageUrls){if(checked>=192)break;checked++;try{const t=await (await fetch(src,{credentials:"omit"})).text();extract(t);for(const m of t.matchAll(/(?:\/_next\/)?static\/(?:immutable\/)?chunks\/[^"'\s]+\.js/g))lazyUrls.add(new URL(m[0].startsWith("/")?m[0]:"/_next/"+m[0],location.origin).href);}catch{}}
    for(const src of lazyUrls){if(pageUrls.has(src)||checked>=384)continue;checked++;try{extract(await (await fetch(src,{credentials:"omit"})).text());}catch{}}
    return [...candidates].slice(0,30);
  }
  async function readUsage(manual=false){
    if(usageStopped||!contextAlive()){stopUsageQuietly();return null;}
    if(reading){queued=true;return null;}
    if(!manual&&Date.now()-lastReadAt<60000)return null;
    reading=true;window.__museToolsUsageReading=true;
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
      if(value===null){const err=window.__museToolsUsageError||"값 없음";try{safeStorageGet({museToolsApprovalHistory:[]},(c)=>safeStorageSet({museToolsApprovalHistory:[...(c.museToolsApprovalHistory||[]),{at:Date.now(),text:"사용량 불러오기 실패: "+err}].slice(-50)}));}catch{}}
      setCircleText(value!==null?String(Number(value)):previous);
      if(value!==null){const roomId=(location.pathname.match(/[0-9a-f]{8}-[0-9a-f-]{27,}/i)||[location.pathname])[0];try{safeSendMessage({type:"muse-tools-usage-report",usage:Number(value),readAt:new Date().toISOString(),roomId,resetsAt});}catch{}}
      return value;
    }catch(e){window.__museToolsUsageError=(e?.name||"Error")+": "+(e?.message||e);try{safeStorageGet({museToolsApprovalHistory:[]},(c)=>safeStorageSet({museToolsApprovalHistory:[...(c.museToolsApprovalHistory||[]),{at:Date.now(),text:"사용량 불러오기 실패: "+window.__museToolsUsageError}].slice(-50)}));}catch{} return null;
    }finally{reading=false;window.__museToolsUsageReading=false;window.dispatchEvent(new CustomEvent("muse-tools-usage-done"));if(queued){queued=false;setTimeout(()=>readUsage(),500);}}
  }
  // 사용량 확인 주기 기본값은 15분이다. 설정에서 바꾸면 타이머를 다시 건다.
  const startUsageTimer=(minutes)=>{const period=Math.min(1440,Math.max(1,Number(minutes)||15))*60000;if(usageServerTimer)clearInterval(usageServerTimer);usageServerTimer=setInterval(()=>{if(usageStopped||!contextAlive()){stopUsageQuietly();return;}readUsage();safeSendMessage({type:"muse-tools-usage-server-check"},(r)=>{circle.title=r&&r.ok?"사용량 읽기 · 서버 확인됨":"사용량 읽기";});},period);};
  startUsageTimer(15);
  try{safeStorageGet({museToolsUsageCheckMinutes:15},(cfg)=>startUsageTimer(cfg?.museToolsUsageCheckMinutes));}catch{}
  safeOnChanged((changes,area)=>{if(area==="local"&&changes.museToolsUsageCheckMinutes)startUsageTimer(changes.museToolsUsageCheckMinutes.newValue);});
  circle.addEventListener("click", () => readUsage(true));
  window.__museToolsUsage = {
    read: readUsage,
    beforeWork: () => null,
    afterWork: () => readUsage()
  };
})();

// museToolsUsageAutoRead: 새로고침 시 마지막 값 표시 후 갱신
setTimeout(() => { try { document.querySelector("#muse-tools-usage-circle")?.click(); } catch {} }, 1500);
