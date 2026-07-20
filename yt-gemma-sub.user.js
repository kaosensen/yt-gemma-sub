// ==UserScript==
// @name         YouTube 字幕 → 繁中（本地 Gemma）
// @namespace    local.gemma.ytsub
// @version      4.2
// @description  攔截 YouTube 播放器的字幕請求→預抓整份逐字稿→本地 Gemma 提前翻譯→依時間軸整句顯示。抓不到時退回即時 CC 模式。字幕框可拖曳並記住位置。全離線。
// @description:en  Translate YouTube captions to your language in real time using a fully-local LLM via Ollama. Prefetches the full transcript for smooth playback; draggable subtitle box.
// @author       kaosensen
// @license      MIT
// @homepageURL  https://github.com/kaosensen/yt-gemma-sub
// @supportURL   https://github.com/kaosensen/yt-gemma-sub/issues
// @downloadURL  https://raw.githubusercontent.com/kaosensen/yt-gemma-sub/main/yt-gemma-sub.user.js
// @updateURL    https://raw.githubusercontent.com/kaosensen/yt-gemma-sub/main/yt-gemma-sub.user.js
// @icon         https://www.youtube.com/favicon.ico
// @match        https://www.youtube.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @grant        unsafeWindow
// @connect      localhost
// @connect      127.0.0.1
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  // ===== 設定 =====
  const OLLAMA_URL   = 'http://localhost:11434/v1/chat/completions';
  const MODEL        = 'gemma4:e4b-mlx';   // ← 改成你 ollama 已裝的模型（用 `ollama list` 查）。gemma4:*-mlx 是 Apple Silicon 專屬；一般可用 gemma2:2b、llama3.2 等 / change to a model you have
  const KEEP_ALIVE   = '30m';
  const LOOKAHEAD_MS = 30000;
  const GAP_SPLIT_MS = 600;        // 停頓超過此毫秒就斷句（越小越常斷、越貼近影片停頓）
  const MAX_SEG_MS   = 5000;       // 單段最長顯示時間，讓斷句跟著影片節奏走
  const MAX_SENT_CHARS = 70;       // 單段字數上限（保底；原本 140 會塞成大塊）
  const MIN_CLAUSE_CHARS = 28;     // 段落夠長時，遇逗號等次要標點也可斷
  const CONCURRENCY  = 3;
  const FLUSH_STABLE_MS = 700;
  const MAX_WAIT_MS  = 2600;
  const DEBUG = true;

  const SYS_PROMPT =
    'You are a subtitle translator. Translate the user text into natural, fluent ' +
    'Traditional Chinese (Taiwan). Output ONLY the translation. No notes, no quotes, no romanization.';

  // ===== 狀態 =====
  let mode = 'live';                       // 'prefetch' | 'live'
  let curVideoId = null;
  let sentences = [];
  let inflight = 0, okCount = 0, errShown = false;
  let capturedTT = null;                   // 攔截到的字幕網址（含合法 token）
  let prefetchBusy = false, prefetchDoneFor = null;
  let liveLastCap = '', liveStableSince = 0, liveLastFlushed = '', liveFlushAt = 0, liveInflight = false;
  const cache = new Map();
  let statusMsg = '啟動中…';
  const POS_KEY = 'gemmaSubPos';              // 字幕自訂位置（相對播放器寬高的比例）
  let subPos = null, dragging = false;
  try { const raw = localStorage.getItem(POS_KEY); if (raw) subPos = JSON.parse(raw); } catch (e) {}

  // ===== 攔截播放器的字幕請求（在 page 環境 hook fetch / XHR）=====
  const W = (typeof unsafeWindow !== 'undefined') ? unsafeWindow : window;
  function noteTT(u) {
    try { if (typeof u === 'string' && u.indexOf('/api/timedtext') >= 0) capturedTT = u; } catch (e) {}
  }
  try {
    const of = W.fetch;
    if (of && !of.__gemmaHooked) {
      W.fetch = function (input) { try { noteTT(typeof input === 'string' ? input : (input && input.url)); } catch (e) {} return of.apply(this, arguments); };
      W.fetch.__gemmaHooked = true;
    }
    const oo = W.XMLHttpRequest && W.XMLHttpRequest.prototype.open;
    if (oo && !oo.__gemmaHooked) {
      W.XMLHttpRequest.prototype.open = function (m, u) { try { noteTT(u); } catch (e) {} return oo.apply(this, arguments); };
      W.XMLHttpRequest.prototype.open.__gemmaHooked = true;
    }
  } catch (e) {}

  // ===== 工具 =====
  function xhr(opts) {
    if (typeof GM_xmlhttpRequest === 'function') return GM_xmlhttpRequest(opts);
    if (typeof GM !== 'undefined' && GM && typeof GM.xmlHttpRequest === 'function') return GM.xmlHttpRequest(opts);
    dbg('找不到 GM xhr API'); return null;
  }
  function dbg(msg) { statusMsg = msg; if (DEBUG) console.log('[YT-Gemma]', msg); }
  const nowMs = () => (window.performance ? performance.now() : Date.now());
  function player() { return document.getElementById('movie_player') || document.querySelector('.html5-video-player'); }

  function renderStatus() {
    if (!DEBUG) return;
    const p = player(); if (!p) return;
    let s = p.querySelector('#gemma-status');
    if (!s) { s = document.createElement('div'); s.id = 'gemma-status'; s.style.cssText = 'position:absolute;left:8px;top:8px;z-index:9999;background:rgba(0,0,0,0.82);color:#7CFC00;font-size:13px;font-family:monospace;padding:3px 8px;border-radius:5px;pointer-events:none;max-width:80%;white-space:pre-wrap'; p.appendChild(s); }
    s.textContent = '[Gemma] ' + statusMsg;
  }
  // 依 subPos 定位字幕框；無自訂位置時回到預設（置中、靠下）
  function applySubPos(box, p) {
    if (!p) return;
    if (subPos) {
      const pw = p.clientWidth, ph = p.clientHeight;
      box.style.right = 'auto'; box.style.bottom = 'auto'; box.style.transform = 'none';
      let x = subPos.fx * pw, y = subPos.fy * ph;
      box.style.left = x + 'px'; box.style.top = y + 'px';
      x = Math.max(0, Math.min(x, pw - box.offsetWidth));   // 夾在播放器範圍內
      y = Math.max(0, Math.min(y, ph - box.offsetHeight));
      box.style.left = x + 'px'; box.style.top = y + 'px';
    } else {
      box.style.left = '50%'; box.style.top = 'auto'; box.style.bottom = '11%';
      box.style.right = 'auto'; box.style.transform = 'translateX(-50%)';
    }
  }

  // 讓字幕框可拖曳；純點擊沿用 YT 播放/暫停；雙擊還原預設位置
  function makeDraggable(box, p) {
    if (box.__gemmaDrag) return; box.__gemmaDrag = true;
    let sx = 0, sy = 0, ox = 0, oy = 0, moved = false;
    function onMove(e) {
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
      const pw = p.clientWidth, ph = p.clientHeight;
      const nx = Math.max(0, Math.min(ox + dx, pw - box.offsetWidth));
      const ny = Math.max(0, Math.min(oy + dy, ph - box.offsetHeight));
      box.style.left = nx + 'px'; box.style.top = ny + 'px';
      e.preventDefault();
    }
    function onUp() {
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('mouseup', onUp, true);
      dragging = false;
      if (moved) {
        const pw = p.clientWidth || 1, ph = p.clientHeight || 1;
        subPos = { fx: parseFloat(box.style.left) / pw, fy: parseFloat(box.style.top) / ph };
        try { localStorage.setItem(POS_KEY, JSON.stringify(subPos)); } catch (e) {}
        dbg('字幕位置已記住（雙擊還原）');
      } else {
        const v = document.querySelector('video');   // 沒拖動 → 當成點擊，切換播放/暫停
        if (v) { v.paused ? v.play() : v.pause(); }
      }
    }
    box.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const brect = box.getBoundingClientRect(), prect = p.getBoundingClientRect();
      ox = brect.left - prect.left; oy = brect.top - prect.top;
      sx = e.clientX; sy = e.clientY; moved = false; dragging = true;
      box.style.right = 'auto'; box.style.bottom = 'auto'; box.style.transform = 'none';
      box.style.left = ox + 'px'; box.style.top = oy + 'px';
      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('mouseup', onUp, true);
      e.preventDefault(); e.stopPropagation();
    });
    box.addEventListener('dblclick', (e) => {
      subPos = null;
      try { localStorage.removeItem(POS_KEY); } catch (er) {}
      applySubPos(box, p);
      dbg('字幕位置已還原預設');
      e.preventDefault(); e.stopPropagation();
    });
  }

  function subBox() {
    const p = player(); if (!p) return null;
    let box = p.querySelector('#gemma-sub');
    if (!box) {
      box = document.createElement('div'); box.id = 'gemma-sub';
      box.style.cssText = 'position:absolute;left:50%;transform:translateX(-50%);bottom:11%;z-index:60;max-width:92%;text-align:center;pointer-events:none;cursor:move;user-select:none;-webkit-user-select:none;padding:3px 12px;background:rgba(8,8,8,0.72);border-radius:6px;color:#ffec7a;font-size:25px;line-height:1.4;font-family:"PingFang TC","Heiti TC",sans-serif;text-shadow:0 1px 3px #000;white-space:pre-wrap';
      p.appendChild(box);
      applySubPos(box, p);
      makeDraggable(box, p);
    }
    return box;
  }
  function show(text) {
    const b = subBox(); if (!b) return;
    b.textContent = text || '';
    b.style.pointerEvents = text ? 'auto' : 'none';     // 有字才可拖曳/擋點擊；空字幕不擋影片
    const p = player();
    if (p && !dragging) applySubPos(b, p);               // 隨播放器尺寸（如全螢幕）重定位；拖曳中不干擾
  }

  function askGemma(text, cb) {
    if (cache.has(text)) { cb(cache.get(text)); return; }
    xhr({
      method: 'POST', url: OLLAMA_URL, headers: { 'Content-Type': 'application/json' },
      data: JSON.stringify({ model: MODEL, messages: [{ role: 'system', content: SYS_PROMPT }, { role: 'user', content: text }], stream: false, temperature: 0.2, keep_alive: KEEP_ALIVE }),
      timeout: 45000,
      onload: (resp) => {
        try {
          const d = JSON.parse(resp.responseText);
          const out = ((((d.choices || [])[0] || {}).message || {}).content || '').trim();
          if (out) { cache.set(text, out); okCount++; cb(out); } else cb(null);
        } catch (e) { dbg('⚠ 回應解析失敗 ' + (resp.status || '')); cb(null); }
      },
      onerror: () => { if (!errShown) { errShown = true; dbg('⚠ 連不到 ollama'); } cb(null); },
      ontimeout: () => { if (!errShown) { errShown = true; dbg('⚠ ollama 逾時'); } cb(null); }
    });
  }

  // ===== 影片辨識 =====
  function currentVideoId() {
    try { const u = new URL(location.href); if (u.pathname === '/watch') return u.searchParams.get('v'); const m = u.pathname.match(/\/(?:shorts|embed)\/([\w-]+)/); return m ? m[1] : null; } catch (e) { return null; }
  }
  function cuesFromJson3(json) {
    const cues = [];
    for (const ev of (json.events || [])) {
      if (!ev.segs) continue;
      const text = ev.segs.map(s => s.utf8 || '').join('').replace(/\s+/g, ' ').trim();
      if (text) cues.push({ start: ev.tStartMs || 0, dur: ev.dDurationMs || 0, text });
    }
    return cues;
  }
  function buildSentences(cues) {
    const out = [];
    let cur = null;
    const flush = () => {
      if (!cur) return;
      cur.src = cur.src.replace(/\s+/g, ' ').trim(); cur.tgt = null; cur.inflight = false;
      out.push(cur); cur = null;
    };
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      // 先判斷：把這段接上去會不會超過「時間/字數」上限；會的話先收掉目前這句，讓這段開新句
      if (cur) {
        const wouldDur = (c.start + c.dur) - cur.startMs;
        const wouldLen = cur.src.length + 1 + c.text.length;
        if (wouldDur > MAX_SEG_MS || wouldLen > MAX_SENT_CHARS) flush();
      }
      if (!cur) cur = { startMs: c.start, endMs: c.start + c.dur, src: c.text };
      else { cur.src += ' ' + c.text; cur.endMs = c.start + c.dur; }
      // 接完後：句末標點 / 說話停頓 / 夠長遇逗號 → 立刻斷（跟著影片節奏）
      const next = cues[i + 1];
      const gap = next ? (next.start - (c.start + c.dur)) : Infinity;
      const endsSentence = /[.!?。！？]["')\]]?$/.test(c.text);
      const endsClause   = /[,;:，、；：]["')\]]?$/.test(c.text);
      if (endsSentence || gap > GAP_SPLIT_MS || (endsClause && cur.src.length >= MIN_CLAUSE_CHARS) || !next) flush();
    }
    return out;
  }

  // 用攔截到的字幕網址抓整份逐字稿
  function tryPrefetch() {
    if (mode === 'prefetch' || prefetchBusy) return;
    if (!capturedTT || !curVideoId) return;
    if (capturedTT.indexOf('v=' + curVideoId) < 0) return;   // 確認是這支影片的字幕
    if (prefetchDoneFor === curVideoId) return;
    prefetchBusy = true; prefetchDoneFor = curVideoId;
    const url = capturedTT.replace(/([?&])fmt=[^&]*/, '$1fmt=json3') + (capturedTT.indexOf('fmt=') < 0 ? '&fmt=json3' : '');
    fetch(url, { credentials: 'include' }).then(r => r.text()).then(txt => {
      prefetchBusy = false;
      if (!txt || !txt.trim()) { dbg('攔截網址回空，維持即時模式'); return; }
      const cues = cuesFromJson3(JSON.parse(txt));
      if (cues.length) { sentences = buildSentences(cues); mode = 'prefetch'; dbg('✓ 預抓整份成功：' + sentences.length + ' 句，提前翻譯中…'); }
    }).catch(e => { prefetchBusy = false; dbg('攔截預抓失敗，維持即時: ' + (e && e.message ? e.message : e)); });
  }

  function detectVideo() {
    const vid = currentVideoId();
    if (vid && vid !== curVideoId) {
      curVideoId = vid; sentences = []; mode = 'live'; capturedTT = null; prefetchDoneFor = null;
      liveLastFlushed = ''; liveLastCap = '';
      dbg('偵測到影片，開 CC 後即可預抓整份…');
    }
  }

  // ===== 預抓模式 =====
  function pumpPrefetch() {
    if (mode !== 'prefetch') return;
    const v = document.querySelector('video'); if (!v || !sentences.length) return;
    const t = v.currentTime * 1000;
    for (const s of sentences) {
      if (inflight >= CONCURRENCY) break;
      if (s.tgt == null && !s.inflight && s.startMs <= t + LOOKAHEAD_MS && s.endMs >= t - 2000) {
        s.inflight = true; inflight++;
        askGemma(s.src, (out) => { inflight--; s.inflight = false; s.tgt = out || s.src; dbg('預抓模式：已翻 ' + okCount + ' 句 ✓'); });
      }
    }
  }
  function displayPrefetch() {
    const v = document.querySelector('video'); if (!v || !sentences.length) return;
    const t = v.currentTime * 1000; let cur = null;
    for (const s of sentences) { if (s.startMs > t + 100) break; if (s.startMs <= t && t <= s.endMs + 300) cur = s; }
    show(cur ? (cur.tgt != null ? cur.tgt : '…') : '');
  }

  // ===== 即時 CC 模式（fallback）=====
  function readCaption() {
    const segs = document.querySelectorAll('.ytp-caption-segment');
    if (!segs.length) return '';
    return Array.from(segs).map(s => s.textContent).join(' ').replace(/\s+/g, ' ').trim();
  }
  function tickLive() {
    const cap = readCaption(); if (!cap) return;
    const t = nowMs();
    if (cap !== liveLastCap) { liveLastCap = cap; liveStableSince = t; }
    const stable = t - liveStableSince >= FLUSH_STABLE_MS;
    const starved = t - liveFlushAt >= MAX_WAIT_MS;
    if (cap !== liveLastFlushed && (stable || starved) && !liveInflight) {
      liveLastFlushed = cap; liveFlushAt = t; liveInflight = true;
      askGemma(cap, (out) => { liveInflight = false; if (out) { show(out); dbg('即時模式：已翻 ' + okCount + ' 句（開 CC 後會自動轉預抓）'); } });
    }
  }

  // ===== 主迴圈 =====
  setInterval(() => {
    detectVideo();
    tryPrefetch();
    if (mode === 'prefetch') displayPrefetch();
    else tickLive();
    renderStatus();
  }, 250);
  setInterval(pumpPrefetch, 400);

  dbg('v4.2 已載入（攔截模式，斷句貼近影片節奏）');
  console.log('[YT-Gemma-Sub v4.2] loaded, model=' + MODEL);
})();
