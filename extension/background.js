// background.js — service worker：唯一負責連本機 Ollama 的地方
// （MV3 規定跨來源請求要在背景做；content script 不能直接打 localhost）

// ===== 設定（要換模型改這裡）=====
const OLLAMA_URL = 'http://localhost:11434/v1/chat/completions';
const MODEL      = 'gemma4:e4b-mlx';   // ← 改成你 ollama 已裝的模型（`ollama list` 查）。一般可用 gemma2:2b、llama3.2 等
const KEEP_ALIVE = '30m';
const TIMEOUT_MS = 45000;
const SYS_PROMPT =
  'You are a subtitle translator. Translate the user text into natural, fluent ' +
  'Traditional Chinese (Taiwan). Output ONLY the translation. No notes, no quotes, no romanization.';

async function translate(text) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(OLLAMA_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: 'system', content: SYS_PROMPT }, { role: 'user', content: text }],
        stream: false, temperature: 0.2, keep_alive: KEEP_ALIVE
      }),
      signal: ctrl.signal
    });
    if (!r.ok) return { ok: false, error: 'ollama HTTP ' + r.status + (r.status === 403 ? '（需設 OLLAMA_ORIGINS=*）' : '') };
    const d = await r.json();
    const out = ((((d.choices || [])[0] || {}).message || {}).content || '').trim();
    return out ? { ok: true, translation: out } : { ok: false, error: '空回應' };
  } catch (e) {
    const msg = (e && e.name === 'AbortError') ? 'ollama 逾時' : ('連不到 ollama: ' + (e && e.message ? e.message : e));
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'translate' && typeof msg.text === 'string') {
    translate(msg.text).then(sendResponse);
    return true;   // 非同步回覆
  }
});
