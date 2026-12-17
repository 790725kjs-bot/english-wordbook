/* =========================================================
   sync.js — 기기 간 단어장 동기화 (GitHub 비공개 저장소 파일)

   단어장을 비공개 데이터 저장소의 파일 한 곳에 두고,
   태블릿·휴대폰·PC 가 각자 그것과 주고받는다. 서버가 따로 필요 없다.
   같은 파일을 Muse 도 읽을 수 있어, 대화연습에 최신 단어를 쓸 수 있다.

   토큰은 이 기기 브라우저에만 저장되며, 백업 파일에는 들어가지 않는다.
   토큰 권한: 데이터 저장소 하나에만 Contents 읽기/쓰기 (fine-grained PAT).
   ========================================================= */
(function (global) {
  'use strict';

  var API = 'https://api.github.com';
  var OWNER = '790725kjs-bot';
  var REPO = 'english-wordbook-data';   // 비공개 데이터 저장소

  function profile() { return global.APP_PROFILE || 'main'; }
  function confKey() { return 'engvoc.sync.' + profile(); }
  function fileName() { return 'wordbook-' + profile() + '.json'; }
  function filePath() { return 'data/' + fileName(); }
  function contentsUrl(path) {
    return '/repos/' + OWNER + '/' + REPO + '/contents/' + (path || filePath());
  }
  function slimPath() { return 'data/wordbook-' + profile() + '-slim.json'; }

  /* ------------------------- 설정 보관 ------------------------- */

  function conf() {
    try {
      return JSON.parse(global.localStorage.getItem(confKey()) || '{}') || {};
    } catch (e) { return {}; }
  }

  function saveConf(c) {
    try { global.localStorage.setItem(confKey(), JSON.stringify(c)); } catch (e) { /* 무시 */ }
  }

  function isOn() { return !!conf().token; }

  function status() {
    var c = conf();
    return {
      on: !!c.token,
      repo: OWNER + '/' + REPO,
      path: filePath(),
      lastSync: c.lastSync || 0,
      lastError: c.lastError || '',
      profile: profile()
    };
  }

  function connect(token) {
    var t = String(token || '').trim();
    if (!t) return Promise.resolve({ ok: false, error: '토큰을 입력해 주세요' });

    // 토큰이 데이터 저장소에 닿는지 먼저 확인한다
    return call('/repos/' + OWNER + '/' + REPO, { token: t }).then(function () {
      var c = conf();
      c.token = t;
      c.lastError = '';
      saveConf(c);
      return { ok: true };
    }).catch(function (e) {
      return { ok: false, error: friendly(e) };
    });
  }

  function disconnect() {
    var c = conf();
    delete c.token;
    c.lastError = '';
    saveConf(c);
  }

  function friendly(e) {
    var m = String((e && e.message) || e || '');
    if (/401/.test(m)) return '토큰이 올바르지 않습니다. 다시 발급해 주세요.';
    if (/403/.test(m)) return 'GitHub 가 요청을 거부했습니다. 토큰 권한(데이터 저장소 Contents 읽기/쓰기)을 확인해 주세요.';
    if (/404/.test(m)) return '데이터 저장소를 찾지 못했습니다. 토큰이 그 저장소를 선택했는지 확인해 주세요.';
    if (/409|422/.test(m)) return '다른 기기와 동시에 동기화되어 충돌했습니다. 잠시 뒤 다시 시도해 주세요.';
    if (/Failed to fetch|NetworkError|aborted/i.test(m)) return '인터넷 연결을 확인해 주세요.';
    return m || '알 수 없는 오류';
  }

  /* ------------------------- GitHub 호출 ------------------------- */

  function call(path, opts) {
    opts = opts || {};
    var token = opts.token || conf().token;
    if (!token) return Promise.reject(new Error('연결되어 있지 않습니다'));

    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, opts.timeout || 15000);

    var init = {
      method: opts.method || 'GET',
      headers: {
        'Authorization': 'Bearer ' + token,
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      }
    };
    if (ctrl) init.signal = ctrl.signal;
    if (opts.body) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }

    return fetch(API + path, init).then(function (res) {
      clearTimeout(timer);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.status === 204 ? null : res.json();
    }).catch(function (e) {
      clearTimeout(timer);
      throw e;
    });
  }

  function b64encodeUtf8(text) {
    var bytes = new TextEncoder().encode(text);
    var bin = '';
    bytes.forEach(function (b) { bin += String.fromCharCode(b); });
    return btoa(bin);
  }

  function b64decodeUtf8(b64) {
    var bin = atob(String(b64 || '').replace(/\s/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  /** 저장소 파일을 읽는다. 없으면 { payload: null, sha: null } */
  function readFile(path) {
    return call(contentsUrl(path)).then(function (f) {
      var payload = null;
      try { payload = JSON.parse(b64decodeUtf8(f.content)); } catch (e) { payload = null; }
      return { payload: payload, sha: f.sha };
    }).catch(function (e) {
      if (/404/.test(String(e && e.message))) return { payload: null, sha: null };
      throw e;
    });
  }

  function writeFile(payload, sha, path) {
    var body = {
      message: 'wordbook sync (' + profile() + ')',
      content: b64encodeUtf8(JSON.stringify(payload, null, 1))
    };
    if (sha) body.sha = sha;
    return call(contentsUrl(path), { method: 'PUT', body: body });
  }

  /** Muse 대화연습용 축약본 — 단어·뜻·예문만 추려 파일 크기를 줄인다 */
  function slimPayload(payload) {
    var words = (payload.order || []).map(function (id) {
      var w = (payload.words || {})[id];
      if (!w || !w.word) return null;
      var ex = '';
      (w.meanings || []).some(function (m) {
        return (m.defs || []).some(function (d) {
          if (d.example) { ex = d.example; return true; }
          return false;
        });
      });
      return { word: w.word, meaning: w.myMeaning || '', folder: w.folder || '',
               addedAt: w.addedAt || 0, example: ex };
    }).filter(Boolean);
    return { savedAt: payload.savedAt || Date.now(), count: words.length, words: words };
  }

  function writeSlim(payload) {
    return readFile(slimPath()).then(function (remote) {
      return writeFile(slimPayload(payload), remote.sha, slimPath());
    }).catch(function () { /* 축약본 실패는 동기화 실패로 치지 않는다 */ });
  }

  /* ------------------------- 동기화 ------------------------- */

  var running = false;

  function syncOnce() {
    return readFile().then(function (remote) {
      var res = Store.mergeRemote(remote.payload);
      var payload = Store.syncPayload();
      return writeFile(payload, remote.sha)
        .then(function () { return writeSlim(payload); })
        .then(function () { return res; });
    });
  }

  /**
   * 받아서 합치고, 다시 올린다. 충돌하면 한 번만 다시 읽어 합친다.
   * @returns {Promise<{ok:boolean, added?:number, updated?:number, removed?:number, error?:string}>}
   */
  function run() {
    if (!isOn()) return Promise.resolve({ ok: false, error: '연결되어 있지 않습니다' });
    if (running) return Promise.resolve({ ok: false, error: '이미 동기화 중입니다' });
    if (!navigator.onLine) return Promise.resolve({ ok: false, error: '인터넷에 연결되어 있지 않습니다' });

    running = true;
    return syncOnce()
      .catch(function (e) {
        if (/409|422/.test(String(e && e.message))) return syncOnce();
        throw e;
      })
      .then(function (res) {
        var c = conf();
        c.lastSync = Date.now();
        c.lastError = '';
        saveConf(c);
        running = false;
        return { ok: true, added: res.added, updated: res.updated, removed: res.removed };
      })
      .catch(function (e) {
        var c = conf();
        c.lastError = friendly(e);
        saveConf(c);
        running = false;
        return { ok: false, error: c.lastError };
      });
  }

  global.Sync = {
    isOn: isOn,
    status: status,
    connect: connect,
    disconnect: disconnect,
    run: run,
    fileName: fileName
  };
})(window);
