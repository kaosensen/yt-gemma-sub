// page-hook.js — 在「頁面環境（MAIN world）」執行
// 目的：攔截 YouTube 播放器對 /api/timedtext 的請求網址（含合法 token），
// 供預抓模式重抓整份逐字稿。抓到就用 CustomEvent 丟給隔離環境的 content.js。
(function () {
  'use strict';
  function noteTT(u) {
    try {
      if (typeof u === 'string' && u.indexOf('/api/timedtext') >= 0) {
        document.dispatchEvent(new CustomEvent('gemma-tt', { detail: u }));
      }
    } catch (e) {}
  }
  try {
    const of = window.fetch;
    if (of && !of.__gemmaHooked) {
      window.fetch = function (input) {
        try { noteTT(typeof input === 'string' ? input : (input && input.url)); } catch (e) {}
        return of.apply(this, arguments);
      };
      window.fetch.__gemmaHooked = true;
    }
    const oo = window.XMLHttpRequest && window.XMLHttpRequest.prototype.open;
    if (oo && !oo.__gemmaHooked) {
      window.XMLHttpRequest.prototype.open = function (m, u) {
        try { noteTT(u); } catch (e) {}
        return oo.apply(this, arguments);
      };
      window.XMLHttpRequest.prototype.open.__gemmaHooked = true;
    }
  } catch (e) {}
})();
