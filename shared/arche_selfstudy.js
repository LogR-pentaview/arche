/* ============================================================================
 * arche_selfstudy.js · 독학관리 1단계 (참여 지정·동의·질문 루프)
 * ----------------------------------------------------------------------------
 * 의존 전역: window.sb, window._acadId, window._myUid, window._role('stu'|'parent'|…),
 *            window._activeStudent, window._isOwner, window._myRole, window._canManage
 * DB: selfstudy_participants / selfstudy_consents / selfstudy_questions / selfstudy_messages
 *     + RPC ss_give_consent, sp_mentor_candidates(재사용) / 저장소 selfstudy-media(비공개)
 * 제공: window.mountSelfStudy(host)  — 학생/감독자(원장·매니저·강사) 자동 분기
 *       window.openSelfStudyConsent(stu) — 학부모 앱에서 보호자 동의 창 열기
 * 규칙: 동의(보호자+학생) 완료 전에는 질문 기능 잠금. 파기는 원장·매니저가 시기를 보고 직접 실행(권장: 퇴원 후 15일).
 * ==========================================================================*/
(function () {
  'use strict';
  var SUBJ = ['국어', '수학', '영어', '과학', '사회', '기타'];
  var STATE = { focus: ['학습 중', 'ok'], distracted: ['이탈 의심', 'no'], drowsy: ['졸음 의심', 'no'], away: ['자리 비움·휴식', 'gr'] };
  function fmtDur(sec) { sec = Math.max(0, sec | 0); var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60); return h ? h + '시간 ' + m + '분' : m + '분'; }
  function fmtClock(sec) { sec = Math.max(0, sec | 0); function z(n) { return (n < 10 ? '0' : '') + n; } return z(Math.floor(sec / 3600)) + ':' + z(Math.floor(sec % 3600 / 60)) + ':' + z(sec % 60); }
  var BUCKET = 'selfstudy-media';
  var POLICY = 'v1';
  var S = { host: null, busy: false, mode: 'text', pend: [], pen: null, tab: 'ask', subj: '수학',
            parts: [], cons: {}, hasParent: {}, qs: [], cands: [], selPart: null, selQ: null, subjFilter: '', msgs: [], me: null };

  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function sbc() { return window.sb; }
  function isStu() { return window._role === 'stu'; }
  function isAdmin() { return window._isOwner === true || window._myRole === 'manager' || window._canManage === true; }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function fdt(t) { var d = new Date(t); if (isNaN(d)) return ''; return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function uuid() { return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }); }
  function toast(t) {
    var e = document.getElementById('ss-toast'); if (!e) { e = document.createElement('div'); e.id = 'ss-toast'; e.className = 'ss-toast'; document.body.appendChild(e); }
    e.textContent = t; e.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(function () { e.classList.remove('show'); }, 2000);
  }
  function fail(r, fb) { var m = (r && r.error && (r.error.message || r.error)) || fb || '처리하지 못했습니다.'; alert(m); }
  async function myUid() {
    if (window._myUid) return window._myUid;
    var u = await sbc().auth.getUser(); return u && u.data && u.data.user ? u.data.user.id : null;
  }
  function purgeDate(wd) { if (!wd) return ''; var d = new Date(wd + 'T00:00:00'); d.setDate(d.getDate() + 15); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

  /* ----------------------------- 스타일 ----------------------------- */
  function css() {
    if (document.getElementById('ss-css')) return;
    var s = document.createElement('style'); s.id = 'ss-css';
    s.textContent = [
      '.ss{font-size:14px;line-height:1.5;color:#191f28}.ss *{box-sizing:border-box}.ss button{font-family:inherit;cursor:pointer}',
      '.ss .card{background:#fff;border:1px solid #e5e8eb;border-radius:14px;padding:16px;margin-top:12px}',
      '.ss .row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.ss .rowb{justify-content:space-between}',
      '.ss .h3{font-size:15px;font-weight:800;margin:0}.ss .hint{font-size:12px;color:#8b95a1}',
      '.ss .chip{display:inline-flex;font-size:11.5px;font-weight:800;padding:3px 9px;border-radius:99px;white-space:nowrap}',
      '.ss .ok{background:#e6f6ec;color:#12a150}.ss .no{background:#fff1e6;color:#e8590c}.ss .gr{background:#eef0f3;color:#4e5968}.ss .bl{background:#e8f1ff;color:#1b64da}',
      '.ss .btn{border:1px solid #e5e8eb;background:#fff;color:#191f28;padding:8px 14px;border-radius:9px;font-size:13px;font-weight:700}',
      '.ss .btn:hover{background:#f7f9fc}.ss .btn.pri{background:#1b64da;border-color:#1b64da;color:#fff}.ss .btn.sm{padding:4px 10px;font-size:12px}.ss .btn[disabled]{opacity:.5;cursor:not-allowed}',
      '.ss .alert{background:#e8f1ff;border:1px solid #b9d3ff;color:#174a9c;border-radius:12px;padding:11px 14px;margin-top:12px;font-size:13px}',
      '.ss .alert.w{background:#fff1e6;border-color:#ffc9a3;color:#8f3a05}',
      '.ss .tabs{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}',
      '.ss .tab{border:1.5px solid #e5e8eb;background:#fff;border-radius:99px;padding:5px 13px;font-size:12.5px;font-weight:700}.ss .tab.on{border-color:#1b64da;background:#e8f1ff;color:#1b64da}',
      '.ss input[type=text],.ss select,.ss textarea{width:100%;border:1px solid #e5e8eb;border-radius:8px;padding:8px 10px;font:inherit;font-size:13px;background:#fff}',
      '.ss textarea{resize:vertical;min-height:80px}',
      '.ss .grid{display:grid;grid-template-columns:300px minmax(0,1fr);gap:14px;margin-top:12px}',
      '.ss .si{border:1.5px solid #e5e8eb;background:#fff;border-radius:12px;padding:10px 12px;text-align:left;width:100%;margin-top:8px}.ss .si.on{border-color:#1b64da;background:#f3f8ff}',
      '.ss .nm{font-weight:800;display:flex;justify-content:space-between;gap:6px}.ss .mt{font-size:11.5px;color:#8b95a1;margin-top:2px}',
      '.ss .badge{background:#e03131;color:#fff;font-size:10.5px;font-weight:800;padding:1px 7px;border-radius:99px}',
      '.ss .q{border:1px solid #e5e8eb;border-radius:12px;padding:10px 12px;margin-top:8px;cursor:pointer;background:#fff}.ss .q.on{border-color:#1b64da;background:#f3f8ff}',
      '.ss .thread{display:flex;flex-direction:column;gap:8px;max-height:360px;overflow:auto;margin-top:10px}',
      '.ss .msg{max-width:88%;padding:8px 11px;border-radius:12px;font-size:13px;white-space:pre-wrap;word-break:break-word}',
      '.ss .msg.student{background:#e8f1ff;align-self:flex-start}.ss .msg.supervisor{background:#fff3d6;align-self:flex-end}',
      '.ss .msg .n{font-size:10.5px;font-weight:800;opacity:.7}.ss .msg img{max-width:100%;border-radius:8px;margin-top:6px;display:block}',
      '.ss canvas{width:100%;height:220px;border:1.5px dashed #c8d0da;border-radius:10px;background:#fff;touch-action:none}',
      '.ss .thumbs{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.ss .thumbs div{position:relative}.ss .thumbs img{height:64px;border-radius:8px;border:1px solid #e5e8eb}',
      '.ss .thumbs button{position:absolute;top:-6px;right:-6px;border:0;background:#e03131;color:#fff;border-radius:99px;width:18px;height:18px;font-size:11px;line-height:1}',
      '.ss .empty{border:1.5px dashed #d5dae1;border-radius:14px;padding:30px 20px;text-align:center;background:#fff;margin-top:12px;color:#4e5968}',
      '.ss-ov{position:fixed;inset:0;background:rgba(15,20,30,.45);z-index:3000;display:flex;align-items:center;justify-content:center;padding:16px}',
      '.ss-ov .box{background:#fff;border-radius:16px;padding:20px;width:100%;max-width:460px;max-height:88vh;overflow:auto;font-size:14px}',
      '.ss-ov .box h3{font-size:16px;font-weight:800;margin:0 0 10px}.ss-ov .box label{display:block;font-size:12px;font-weight:700;color:#4e5968;margin:10px 0 4px}',
      '.ss-ov .box input,.ss-ov .box select{width:100%;border:1px solid #e5e8eb;border-radius:8px;padding:8px 10px;font:inherit;font-size:13px}',
      '.ss-ov .lst{border:1px solid #e5e8eb;border-radius:10px;max-height:200px;overflow:auto;margin-top:6px}.ss-ov .lst div{padding:8px 11px;border-bottom:1px solid #f1f3f5;cursor:pointer;font-size:13px}.ss-ov .lst div.on{background:#e8f1ff;font-weight:800}',
      '.ss-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#191f28;color:#fff;padding:10px 18px;border-radius:99px;font-size:13px;font-weight:700;opacity:0;pointer-events:none;transition:.25s;z-index:4000}.ss-toast.show{opacity:1}',
      '@media(max-width:900px){.ss .grid{grid-template-columns:1fr}}',
      '.ss .kg{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-top:12px}',
      '.ss .kp{background:#fff;border:1px solid #e5e8eb;border-radius:12px;padding:12px 14px}.ss .kp span{font-size:11.5px;color:#8b95a1;display:block}.ss .kp b{font-size:22px;display:block;margin:2px 0}.ss .kp small{font-size:11.5px;color:#8b95a1}',
      '.ss .strip{display:flex;gap:3px;margin-top:8px}.ss .strip i{flex:1;height:12px;border-radius:3px;background:#e9ecef;display:block}',
      '.ss .strip i.f{background:#0B7A6B}.ss .strip i.d{background:#e6a700}.ss .strip i.z{background:#e0561f}.ss .strip i.a{background:#adb5bd}',
      '.ss .legend{display:flex;gap:12px;flex-wrap:wrap;font-size:11.5px;color:#8b95a1;margin-top:6px}.ss .legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:4px;vertical-align:-1px}',
      '.ss .pill{border:1px solid #e5e8eb;background:#fff;border-radius:99px;padding:5px 13px;font-size:12.5px;font-weight:700;color:#4e5968}.ss .pill.on{background:#1F2A44;border-color:#1F2A44;color:#fff}',
      '.ss .lc{border:1.5px solid #e5e8eb;border-radius:14px;padding:12px;background:#fff;text-align:left;width:100%}.ss .lc.on{border-color:#0B7A6B;box-shadow:0 0 0 1px #0B7A6B}.ss .lc.warn{background:#fffaf0;border-color:#f5c451}',
      '.ss .lg{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:14px;margin-top:12px}@media(max-width:900px){.ss .lg{grid-template-columns:1fr}}',
      '.ss-ov .box.wide{max-width:780px}',
      '.ss .rp{background:#fff;border:1px solid #e5e8eb;border-radius:14px;padding:18px}',
      '.ss .rp-k{font-size:12px;font-weight:800;color:#0B7A6B;letter-spacing:.5px}.ss .rp-t{font-size:22px;font-weight:800;margin-top:2px}.ss .rp-p{font-size:12.5px;color:#8b95a1;margin-top:2px}',
      '.ss .rp h4{font-size:14px;font-weight:800;margin:18px 0 8px}',
      '.ss .rp .kg{margin-top:14px}.ss .kp .dl{font-size:11px;font-weight:700}.ss .kp .dl.up{color:#12a150}.ss .kp .dl.dn{color:#e8590c}',
      '.ss .bars{display:flex;align-items:flex-end;gap:4px;height:110px;border-bottom:1px solid #e5e8eb;padding-top:6px}.ss .bars div{flex:1;background:#0B7A6B;border-radius:4px 4px 0 0;min-height:2px;position:relative}.ss .bars div.z{background:#e9ecef}',
      '.ss .blab{display:flex;gap:4px;margin-top:3px}.ss .blab span{flex:1;text-align:center;font-size:10px;color:#8b95a1;overflow:hidden}',
      '.ss .stk{display:flex;height:14px;border-radius:99px;overflow:hidden;background:#e9ecef;margin-top:6px}.ss .stk i{display:block;height:100%}',
      '.ss table.rt{width:100%;border-collapse:collapse;font-size:13px}.ss table.rt th{background:#f4f6f8;text-align:left;padding:7px 9px;font-size:12px}.ss table.rt td{padding:7px 9px;border-top:1px solid #f1f3f5}',
      '.ss .rp-cm{margin-top:18px;background:#f4fbf9;border:1px solid #bfe3dc;border-radius:12px;padding:14px}.ss .rp-cm b{color:#0B7A6B;font-size:13px}.ss .rp-cm div{white-space:pre-wrap;margin-top:6px;font-size:13.5px;line-height:1.7}',
      '.ss .rp-note{font-size:11.5px;color:#8b95a1;margin-top:14px}',
      '.ss .rl{display:flex;justify-content:space-between;align-items:center;gap:8px;border:1px solid #e5e8eb;background:#fff;border-radius:12px;padding:11px 13px;margin-top:8px;width:100%;text-align:left}.ss .rl:hover{border-color:#0B7A6B}',
      '.ss .cheer-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}',
      '.ss .tk{display:flex;gap:10px;align-items:center;background:#f7f9fb;border-radius:10px;padding:10px 12px;margin-top:8px}.ss .tk.done{color:#8b95a1;text-decoration:line-through}.ss .tk input{width:20px;height:20px;accent-color:#0B7A6B}',
    ].join('\n');
    document.head.appendChild(s);
  }

  /* ----------------------------- 첨부(손글씨·이미지) ----------------------------- */
  function canvasToBlob(c, type, q) { return new Promise(function (res) { c.toBlob(res, type, q); }); }
  async function shrinkImage(file) {
    var url = URL.createObjectURL(file);
    try {
      var img = await new Promise(function (res, rej) { var i = new Image(); i.onload = function () { res(i); }; i.onerror = rej; i.src = url; });
      var max = 1600, sc = Math.min(1, max / Math.max(img.width, img.height));
      var c = document.createElement('canvas'); c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return await canvasToBlob(c, 'image/jpeg', 0.85);
    } finally { URL.revokeObjectURL(url); }
  }
  async function addImageFile(f) {
    if (!f || !/^image\//.test(f.type)) return;
    if (S.pend.length >= 4) { toast('첨부는 최대 4장입니다'); return; }
    var b = await shrinkImage(f); if (!b) return;
    S.pend.push({ blob: b, kind: 'image', ext: 'jpg', type: 'image/jpeg', url: URL.createObjectURL(b) }); paintThumbs();
  }
  function paintThumbs() {
    var t = document.getElementById('ss-thumbs'); if (!t) return;
    t.innerHTML = S.pend.map(function (p, i) { return '<div><img src="' + p.url + '"><button onclick="SS.rmPend(' + i + ')">×</button></div>'; }).join('');
  }
  function initPad() {
    var c = document.getElementById('ss-pad'); if (!c) return;
    var r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    c.width = Math.max(300, r.width) * dpr; c.height = 220 * dpr;
    var x = c.getContext('2d'); x.scale(dpr, dpr); x.lineWidth = 2.5; x.lineCap = 'round'; x.strokeStyle = '#111'; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    var down = false, drew = false;
    function pos(e) { var b = c.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; }
    c.onpointerdown = function (e) { down = true; c.setPointerCapture(e.pointerId); var p = pos(e); x.beginPath(); x.moveTo(p[0], p[1]); e.preventDefault(); };
    c.onpointermove = function (e) { if (!down) return; var p = pos(e); x.lineWidth = e.pressure && e.pointerType === 'pen' ? 1.5 + e.pressure * 3 : 2.5; x.lineTo(p[0], p[1]); x.stroke(); drew = true; e.preventDefault(); };
    c.onpointerup = c.onpointercancel = function () { down = false; };
    S.pen = { canvas: c, ctx: x, drew: function () { return drew; }, clear: function () { x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); drew = false; } };
  }
  async function collectAttachments() {
    var list = S.pend.slice();
    if (S.mode === 'handwriting' && S.pen && S.pen.drew()) {
      var b = await canvasToBlob(S.pen.canvas, 'image/png'); list.push({ blob: b, kind: 'handwriting', ext: 'png', type: 'image/png' });
    }
    return list;
  }
  async function uploadAll(list, aid, sid, qid) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var p = list[i], path = aid + '/' + sid + '/' + qid + '/' + uuid() + '.' + p.ext;
      var r = await sbc().storage.from(BUCKET).upload(path, p.blob, { contentType: p.type, upsert: false });
      if (r.error) throw r.error;
      out.push({ path: path, kind: p.kind });
    }
    return out;
  }
  async function signed(path) {
    var r = await sbc().storage.from(BUCKET).createSignedUrl(path, 3600); return r && r.data ? r.data.signedUrl : '';
  }
  async function attHTML(atts) {
    if (!atts || !atts.length) return '';
    var urls = await Promise.all(atts.map(function (a) { return signed(a.path); }));
    return urls.map(function (u) { return u ? '<img src="' + esc(u) + '" onclick="window.open(this.src)">' : ''; }).join('');
  }

  /* ----------------------------- 입력창(공통) ----------------------------- */
  function composer(id, ph) {
    return '<div id="' + id + '"><div class="tabs">'
      + [['text', '글'], ['handwriting', '손글씨'], ['image', '사진·붙여넣기']].map(function (m) { return '<button class="tab' + (S.mode === m[0] ? ' on' : '') + '" onclick="SS.setMode(\'' + m[0] + '\')">' + m[1] + '</button>'; }).join('') + '</div>'
      + '<textarea id="ss-body" maxlength="2000" placeholder="' + esc(ph) + '" style="margin-top:8px"></textarea>'
      + (S.mode === 'handwriting' ? '<canvas id="ss-pad" style="margin-top:8px"></canvas><div class="row" style="margin-top:6px"><button class="btn sm" onclick="SS.clearPad()">지우기</button><span class="hint">손가락·펜으로 쓰고 보내면 이미지로 전달돼요</span></div>' : '')
      + (S.mode === 'image' ? '<div class="row" style="margin-top:8px"><input type="file" accept="image/*" multiple id="ss-file" onchange="SS.pickFiles(this)"><span class="hint">또는 이 화면에서 Ctrl+V(붙여넣기)</span></div>' : '')
      + '<div class="thumbs" id="ss-thumbs"></div></div>';
  }
  function setupComposer() {
    initPad(); paintThumbs();
    S.host.onpaste = function (e) {
      var it = e.clipboardData && e.clipboardData.items; if (!it) return;
      for (var i = 0; i < it.length; i++) { if (it[i].type.indexOf('image') === 0) { addImageFile(it[i].getAsFile()); e.preventDefault(); } }
    };
  }
  function resetComposer() { S.pend.forEach(function (p) { if (p.url) URL.revokeObjectURL(p.url); }); S.pend = []; }

  /* ----------------------------- 메시지 스레드 ----------------------------- */
  async function threadHTML(msgs) {
    var parts = await Promise.all(msgs.map(async function (m) {
      return '<div class="msg ' + m.sender_role + '"><div class="n">' + (m.sender_role === 'student' ? '학생' : '감독자') + ' · ' + fdt(m.created_at) + '</div>' + esc(m.body || '') + await attHTML(m.attachments) + '</div>';
    }));
    return '<div class="thread" id="ss-thr">' + (parts.join('') || '<div class="hint" style="text-align:center">아직 대화가 없습니다.</div>') + '</div>';
  }
  async function loadMsgs(qid) {
    var r = await sbc().from('selfstudy_messages').select('*').eq('question_id', qid).order('created_at'); return r.data || [];
  }

  /* ----------------------------- 학생 화면 ----------------------------- */
  async function renderStudent() {
    var h = S.host, stu = window._activeStudent, o = '';
    var pr = await sbc().from('selfstudy_participants').select('*').limit(1); var part = pr.data && pr.data[0];
    o += '<div class="ss"><div class="hint" style="font-weight:800;letter-spacing:1px;color:#1b64da">SELF STUDY</div><div style="font-size:22px;font-weight:800;margin:2px 0 4px">독학 관리</div>';
    if (!part) { h.innerHTML = o + '<div class="empty">아직 독학관리 대상이 아니에요.<br><span class="hint">참여가 필요하면 학원에 문의해 주세요.</span></div></div>'; return; }
    var cr = await sbc().from('selfstudy_consents').select('kind').eq('participant_id', part.id);
    var k = {}; (cr.data || []).forEach(function (c) { k[c.kind] = 1; });
    S.me = part; try { var npl = document.getElementById('nav-studyplan'); if (npl) npl.style.display = 'none'; } catch (e) {}
    if (!(k.guardian && k.student)) {
      o += '<div class="card"><div class="h3">참여 동의</div><div style="margin-top:8px;font-size:13px;color:#4e5968">독학 관리는 질문·답변과 학습 상태 기록을 감독 선생님과 공유합니다. 영상은 저장하지 않으며, 수강 종료 후 약 15일이 지나면 학원 관리자가 관련 데이터를 파기합니다.</div>'
        + '<div class="row" style="margin-top:12px"><span class="chip ' + (k.guardian ? 'ok' : 'no') + '">보호자 동의 ' + (k.guardian ? '완료' : '대기') + '</span><span class="chip ' + (k.student ? 'ok' : 'no') + '">학생 동의 ' + (k.student ? '완료' : '대기') + '</span></div>'
        + (k.student ? '' : '<div style="margin-top:12px"><button class="btn pri" onclick="SS.consent(\'' + stu.id + '\')">동의합니다</button></div>')
        + (k.guardian ? '' : '<div class="alert w">보호자 동의는 학부모 앱에서 진행됩니다. 보호자께 동의를 요청해 주세요. 동의가 완료되면 질문하기가 열려요.</div>')
        + '</div></div>';
      h.innerHTML = o; return;
    }
    var qr = await sbc().from('selfstudy_questions').select('*').eq('student_id', stu.id).order('created_at', { ascending: false }).limit(200);
    S.qs = qr.data || [];
    var inQ = (S.tab === 'ask' || S.tab === 'list');
    function tb(k, on, lab) { return '<button class="tab' + (on ? ' on' : '') + '" onclick="SS.tab(\'' + k + '\')">' + lab + '</button>'; }
    o += '<div class="tabs">' + tb('study', S.tab === 'study', '홈') + tb('plan', S.tab === 'plan', '학습 계획') + tb('ask', inQ, '질문하기' + (S.qs.filter(function (q) { return q.status === 'answered'; }).length ? ' ●' : '')) + tb('rec', S.tab === 'rec', '내 기록') + '</div>';
    if (S.tab === 'plan') { h.innerHTML = o + '<div id="ss-plan"></div></div>'; mountPlan(document.getElementById('ss-plan')); return; }
    if (S.tab === 'study') { h.innerHTML = o + '<div id="ss-kpi"></div><div id="ss-study"></div><div id="ss-tasks"></div><div id="ss-ans"></div><div id="ss-cheer"></div></div>'; await studyInit(); return; }
    if (S.tab === 'rec') { h.innerHTML = o + '<div id="ss-rec"></div></div>'; await recInit(); return; }
    if (inQ) o += '<div class="row" style="margin-top:10px;gap:8px"><button class="pill' + (S.tab === 'ask' ? ' on' : '') + '" onclick="SS.tab(\'ask\')">새 질문</button><button class="pill' + (S.tab === 'list' ? ' on' : '') + '" onclick="SS.tab(\'list\')">내 질문 기록 (' + S.qs.length + ')</button></div>';
    if (S.tab === 'ask') {
      o += '<div class="card"><div class="h3">감독 선생님께 질문</div><div class="tabs">' + SUBJ.map(function (s) { return '<button class="tab' + (S.subj === s ? ' on' : '') + '" onclick="SS.subj(\'' + s + '\')">' + s + '</button>'; }).join('') + '</div>'
        + '<input type="text" id="ss-title" maxlength="100" placeholder="질문 제목 (예: 이차함수 최대최소 3번)" style="margin-top:8px">' + composer('ss-comp', '어떤 부분이 막혔는지 적어주세요')
        + '<div class="row" style="margin-top:10px;justify-content:flex-end"><button class="btn pri" id="ss-send" onclick="SS.ask()">질문 보내기</button></div></div></div>';
      h.innerHTML = o; setupComposer(); return;
    }
    var sel = S.qs.filter(function (q) { return q.id === S.selQ; })[0];
    o += '<div class="grid" style="grid-template-columns:1fr"><div>' + (S.qs.length ? S.qs.map(function (q) {
      return '<div class="q' + (q.id === S.selQ ? ' on' : '') + '" onclick="SS.openQ(\'' + q.id + '\')"><div class="row rowb"><b>[' + esc(q.subject) + '] ' + esc(q.title || '(제목 없음)') + '</b><span class="chip ' + (q.status === 'answered' ? 'ok' : q.status === 'closed' ? 'gr' : 'no') + '">' + (q.status === 'answered' ? '답변 도착' : q.status === 'closed' ? '종결' : '답변 대기') + '</span></div><div class="hint">' + fdt(q.created_at) + '</div></div>';
    }).join('') : '<div class="empty">아직 질문이 없어요.</div>');
    if (sel) {
      var msgs = S.msgs; o += '<div class="card"><div class="h3">[' + esc(sel.subject) + '] ' + esc(sel.title || '') + '</div><div style="margin-top:8px;white-space:pre-wrap">' + esc(sel.body || '') + '</div>' + await attHTML(sel.attachments) + await threadHTML(msgs);
      if (sel.status !== 'closed') o += '<div style="margin-top:10px">' + composer('ss-comp', '추가로 궁금한 점') + '<div class="row" style="margin-top:8px;justify-content:flex-end"><button class="btn pri" id="ss-send" onclick="SS.reply()">보내기</button></div></div>';
      o += '</div>';
    }
    o += '</div></div></div>'; h.innerHTML = o; if (sel && sel.status !== 'closed') setupComposer();
  }

  /* ----------------------------- 감독자 화면 ----------------------------- */
  function staffTabs(act) {
    function t(k, lab) { return '<button class="tab' + (act === k ? ' on' : '') + '" onclick="SS.stTab(\'' + k + '\')">' + lab + '</button>'; }
    return '<div class="tabs">' + t('live', '실시간 자습 현황') + t('ask', '질문·답변') + t('plan', '학습 스케줄러') + t('ana', '학생 분석 지도') + t('brief', '리포트') + '</div>';
  }
  async function renderStaff() {
    var h = S.host; if (!S.stTab) S.stTab = 'live';
    if (S.stTab !== 'live') stopLive();
    if (S.stTab === 'plan') { h.innerHTML = '<div class="ss">' + staffTabs('plan') + '<div id="ss-plan"></div></div>'; mountPlan(document.getElementById('ss-plan')); return; }
    if (S.stTab === 'brief') { await renderReports(); return; }
    if (S.stTab === 'ana') {
      h.innerHTML = '<div class="ss">' + staffTabs('ana') + '<div class="empty"><div style="font-size:30px">🛠️</div><div style="font-weight:800;margin-top:6px">학생 분석 지도 — 준비 중</div><div class="hint" style="margin-top:6px">자습 기록과 질문 패턴을 바탕으로 학생별 학습 지도 포인트를 정리합니다. (다음 단계)</div></div></div>'; return;
    }
    if (S.stTab === 'live') { h.innerHTML = '<div class="ss">' + staffTabs('live') + '<div id="ss-live"></div></div>'; startLive(); return; }
    var pr = await sbc().from('selfstudy_participants').select('*, students(id,name,grade,school,withdraw_date)').order('created_at');
    if (pr.error) { h.innerHTML = '<div class="ss"><div class="empty">불러오지 못했습니다: ' + esc(pr.error.message) + '</div></div>'; return; }
    S.parts = (pr.data || []).filter(function (p) { return p.students; });
    var ids = S.parts.map(function (p) { return p.student_id; });
    var cr = await sbc().from('selfstudy_consents').select('participant_id,kind'); S.cons = {};
    (cr.data || []).forEach(function (c) { (S.cons[c.participant_id] = S.cons[c.participant_id] || {})[c.kind] = 1; });
    S.hasParent = {}; if (ids.length) { var pa = await sbc().from('parent_accounts').select('student_id').in('student_id', ids); (pa.data || []).forEach(function (x) { S.hasParent[x.student_id] = 1; }); }
    var qr = await sbc().from('selfstudy_questions').select('*').order('created_at', { ascending: false }).limit(500); S.qs = qr.data || [];
    var cd = await sbc().rpc('sp_mentor_candidates'); S.cands = cd.data || [];
    if (!S.selPart || !S.parts.some(function (p) { return p.id === S.selPart; })) S.selPart = S.parts[0] ? S.parts[0].id : null;
    var part = S.parts.filter(function (p) { return p.id === S.selPart; })[0];
    var o = '<div class="ss">' + staffTabs('ask') + '<div class="hint" style="font-weight:800;letter-spacing:1px;color:#1b64da">SELF STUDY · SUPERVISOR</div><div style="font-size:22px;font-weight:800;margin:2px 0 4px">독학 관리 — 질문·답변</div>'
      + '<div class="row rowb"><div style="color:#4e5968;font-size:13px">참여 학생의 질문에 답변하고, 과목별 질문 현황을 확인합니다.</div><div class="row"><button class="btn sm" onclick="SS.reload()">↻ 새로고침</button>' + (isAdmin() ? '<button class="btn sm pri" onclick="SS.addPart()">+ 참여 학생 지정</button>' : '') + '</div></div>';
    if (isAdmin()) o += purgePanel();
    o += '<div class="grid"><div>';
    if (!S.parts.length) o += '<div class="empty">참여 학생이 없습니다.' + (isAdmin() ? '<br>[+ 참여 학생 지정]으로 시작하세요.' : '') + '</div>';
    S.parts.forEach(function (p) {
      var k = S.cons[p.id] || {}, open = S.qs.filter(function (q) { return q.student_id === p.student_id && q.status === 'open'; }).length, ready = k.guardian && k.student;
      o += '<button class="si' + (p.id === S.selPart ? ' on' : '') + '" onclick="SS.pickPart(\'' + p.id + '\')"><div class="nm"><span>' + esc(p.students.name) + ' <small style="color:#8b95a1;font-weight:600">' + esc(p.students.grade || '') + '</small></span>' + (open ? '<span class="badge">' + open + '</span>' : '') + '</div>'
        + '<div class="mt"><span class="chip ' + (ready ? 'ok' : 'no') + '">' + (ready ? '동의 완료' : '동의 대기') + '</span></div></button>';
    });
    o += '</div><div>';
    if (!part) o += '<div class="empty">왼쪽에서 학생을 선택하세요.</div>';
    else {
      var k2 = S.cons[part.id] || {}, ready2 = k2.guardian && k2.student, wd = part.students.withdraw_date;
      o += '<div class="card" style="margin-top:0"><div class="row rowb"><div style="font-weight:800;font-size:16px">' + esc(part.students.name) + ' · ' + esc(part.students.grade || '') + '</div><div class="row">'
        + '<span class="chip ' + (k2.guardian ? 'ok' : 'no') + '">보호자 ' + (k2.guardian ? '동의' : '대기') + '</span><span class="chip ' + (k2.student ? 'ok' : 'no') + '">학생 ' + (k2.student ? '동의' : '대기') + '</span>'
        + (isAdmin() ? '<button class="btn sm" onclick="SS.endPart(\'' + part.id + '\')">참여 종료</button>' : '') + '</div></div>'
        + (!k2.guardian && !S.hasParent[part.student_id] ? '<div class="alert w">이 학생은 <b>학부모 계정이 없습니다.</b> 보호자 동의를 받으려면 학부모 계정을 먼저 만들어 주세요.</div>' : '')
        + (wd ? '<div class="alert w">퇴원일 ' + esc(wd) + ' · 권장 파기일 <b>' + purgeDate(wd) + '</b>' + (isAdmin() ? ' — 아래 [파기 관리]에서 직접 파기합니다.' : ' — 원장·매니저가 파기합니다. 필요한 자료는 그 전에 보관하세요.') + '</div>' : '') + '</div>';
      if (!ready2) o += '<div class="alert w">보호자·학생 동의가 모두 완료되어야 질문 기능이 열립니다.</div>';
      var mine = S.qs.filter(function (q) { return q.student_id === part.student_id; }), cnt = {};
      mine.forEach(function (q) { cnt[q.subject] = (cnt[q.subject] || 0) + 1; });
      o += '<div class="card"><div class="h3">과목별 질문 현황 <span class="hint" style="font-weight:600">· 총 ' + mine.length + '건</span></div><div class="tabs"><button class="tab' + (!S.subjFilter ? ' on' : '') + '" onclick="SS.filter(\'\')">전체 ' + mine.length + '</button>'
        + SUBJ.map(function (s) { return '<button class="tab' + (S.subjFilter === s ? ' on' : '') + '" onclick="SS.filter(\'' + s + '\')">' + s + ' ' + (cnt[s] || 0) + '</button>'; }).join('') + '</div>';
      var shown = mine.filter(function (q) { return !S.subjFilter || q.subject === S.subjFilter; });
      o += shown.length ? shown.map(function (q) {
        return '<div class="q' + (q.id === S.selQ ? ' on' : '') + '" onclick="SS.openQ(\'' + q.id + '\')"><div class="row rowb"><b>[' + esc(q.subject) + '] ' + esc(q.title || '(제목 없음)') + '</b><span class="chip ' + (q.status === 'answered' ? 'ok' : q.status === 'closed' ? 'gr' : 'no') + '">' + (q.status === 'answered' ? '답변함' : q.status === 'closed' ? '종결' : '답변 필요') + '</span></div><div class="hint">' + fdt(q.created_at) + '</div></div>';
      }).join('') : '<div class="hint" style="margin-top:10px">질문이 없습니다.</div>';
      o += '</div>';
      var sel = mine.filter(function (q) { return q.id === S.selQ; })[0];
      if (sel) {
        o += '<div class="card"><div class="row rowb"><div class="h3">[' + esc(sel.subject) + '] ' + esc(sel.title || '') + '</div>' + (sel.status !== 'closed' ? '<button class="btn sm" onclick="SS.close(\'' + sel.id + '\')">질문 종결</button>' : '') + '</div>'
          + '<div style="margin-top:8px;white-space:pre-wrap">' + esc(sel.body || '') + '</div>' + await attHTML(sel.attachments) + await threadHTML(S.msgs);
        if (sel.status !== 'closed' && ready2) o += '<div style="margin-top:10px">' + composer('ss-comp', '설명을 입력하세요') + '<div class="row" style="margin-top:8px;justify-content:flex-end"><button class="btn pri" id="ss-send" onclick="SS.reply()">답변 보내기</button></div></div>';
        o += '</div>';
      }
    }
    o += '</div></div></div>'; h.innerHTML = o; if (S.qs.length && document.getElementById('ss-comp')) setupComposer();
  }

  /* ----------------------------- 파기 관리 (원장·매니저) ----------------------------- */
  function dday(base) { var b = new Date(base.slice(0, 10) + 'T00:00:00'); b.setDate(b.getDate() + 15); var t = new Date(); t.setHours(0, 0, 0, 0); return Math.round((b - t) / 86400000); }
  function purgePanel() {
    var list = S.parts.filter(function (p) { return p.ended_at || p.students.withdraw_date; });
    var o = '<div class="card"><div class="row rowb"><div class="h3">파기 관리 <span class="hint" style="font-weight:600">· 퇴원·참여종료 학생의 질문·답변·첨부파일을 직접 파기합니다 (되돌릴 수 없음)</span></div><button class="btn sm" onclick="SS.purgeRecords()">보관기한 지난 동의 기록 정리</button></div>';
    if (!list.length) return o + '<div class="hint" style="margin-top:8px">파기 대상(퇴원·참여종료)인 학생이 없습니다.</div></div>';
    o += list.map(function (p) {
      var base = p.students.withdraw_date || p.ended_at, d = dday(base), due = d <= 0;
      return '<div class="row rowb" style="margin-top:8px;padding:8px 10px;border:1px solid #e5e8eb;border-radius:10px"><div><b>' + esc(p.students.name) + '</b> <span class="hint">' + (p.students.withdraw_date ? '퇴원 ' + esc(p.students.withdraw_date) : '참여종료 ' + esc(String(p.ended_at).slice(0, 10))) + ' · 권장 파기일 ' + purgeDate(String(base).slice(0, 10)) + '</span> '
        + '<span class="chip ' + (due ? 'no' : 'gr') + '">' + (due ? '파기 시기 도래' : '권장일까지 ' + d + '일') + '</span></div><button class="btn sm" onclick="SS.purge(\'' + p.student_id + '\')">데이터 파기</button></div>';
    }).join('') + '</div>';
    return o;
  }


  function kstDay(d) { var x = new Date(d.getTime() + 9 * 3600 * 1000); return x.getUTCFullYear() + '-' + pad(x.getUTCMonth() + 1) + '-' + pad(x.getUTCDate()); }
  function dayStartISO() { var n = new Date(), k = kstDay(n); return new Date(k + 'T00:00:00+09:00').toISOString(); }
  /* 최근 60분을 5분 칸 12개로: 칸마다 가장 오래 기록된 상태 */
  function stripHTML(logs) {
    var now = Date.now(), cells = [], i;
    for (i = 0; i < 12; i++) {
      var a = now - (12 - i) * 300000, b = a + 300000, acc = { focus: 0, distracted: 0, drowsy: 0, away: 0 };
      (logs || []).forEach(function (l) { var s0 = Math.max(a, new Date(l.t_start).getTime()), e0 = Math.min(b, new Date(l.t_end).getTime()); if (e0 > s0) acc[l.state] += e0 - s0; });
      var best = null, bv = 0; Object.keys(acc).forEach(function (k) { if (acc[k] > bv) { bv = acc[k]; best = k; } });
      cells.push('<i class="' + (best === 'focus' ? 'f' : best === 'distracted' ? 'd' : best === 'drowsy' ? 'z' : best === 'away' ? 'a' : '') + '"></i>');
    }
    return '<div class="strip">' + cells.join('') + '</div>';
  }
  function sumLogs(logs) {
    var r = { focus: 0, distracted: 0, drowsy: 0, away: 0, total: 0 };
    (logs || []).forEach(function (l) { var d = Math.max(0, (new Date(l.t_end) - new Date(l.t_start)) / 1000); r[l.state] += d; r.total += d; });
    return r;
  }
  function holdPct(r) { return r.total > 0 ? Math.round(r.focus * 100 / r.total) : 0; }
  var LEGEND = '<div class="legend"><span><i style="background:#0B7A6B"></i>학습 중</span><span><i style="background:#e6a700"></i>이탈 의심</span><span><i style="background:#e0561f"></i>졸음 의심</span><span><i style="background:#adb5bd"></i>자리 비움·휴식</span></div>';

  function mountPlan(host) {
    if (!host) return;
    if (window.mountStudyPlanner) window.mountStudyPlanner(host);
    else host.innerHTML = '<div class="empty">학습 스케줄러를 불러오지 못했습니다. 새로고침 해주세요.</div>';
  }

  /* ----------------------------- 자습 세션 (학생) ----------------------------- */
  var ST = { sid: null, state: 'focus', t0: 0, tick: null, beat: null, hidden: false, manualAway: false, cam: null, camOn: false, camState: 'focus', camMsg: '' };
  function camStop() { if (ST.cam) { try { ST.cam.stop(); } catch (e) {} } ST.cam = null; ST.camOn = false; ST.camState = 'focus'; ST.camMsg = ''; }
  function studyStopTimers() { if (ST.tick) clearInterval(ST.tick); if (ST.beat) clearInterval(ST.beat); ST.tick = ST.beat = null; document.removeEventListener('visibilitychange', onVis); }
  function curState() { return ST.manualAway ? 'away' : (ST.hidden ? 'distracted' : (ST.camOn ? ST.camState : 'focus')); }
  function onVis() { ST.hidden = document.hidden; if (ST.sid) sendBeat(); paintStudy(); }
  async function sendBeat() {
    if (!ST.sid) return; var st = curState(); ST.state = st;
    var r = await sbc().rpc('ss_beat', { p_session: ST.sid, p_state: st, p_source: ST.camOn ? 'tab_cam' : 'manual' });
    if (r.error) { var el = document.getElementById('ss-sterr'); if (el) el.textContent = '연결이 불안정해요. 잠시 후 다시 시도합니다.'; } else { var el2 = document.getElementById('ss-sterr'); if (el2) el2.textContent = ''; }
  }
  function paintStudy() {
    var box = document.getElementById('ss-study'); if (!box) return;
    var info = STATE[ST.state] || STATE.focus;
    if (!ST.sid) {
      box.innerHTML = '<div class="card"><div class="h3">자습 시작</div><div style="margin-top:8px;font-size:13px;color:#4e5968;line-height:1.7">자습을 시작하면 <b>자습 시간</b>과 <b>학습 상태</b>가 감독 선생님께 공유돼요.<br>· 이 화면을 켜 둔 채 공부하세요. 다른 앱·화면으로 이동하면 <b>이탈 의심</b>으로 기록돼요.<br>· 자리를 비울 땐 [휴식]을 눌러 주세요.<br>· 카메라·영상은 사용하지 않아요.</div>'
        + '<div style="margin-top:14px"><button class="btn pri" onclick="SS.studyStart()">자습 시작</button></div></div>'; return;
    }
    box.innerHTML = '<div class="card" style="text-align:center"><div class="hint">자습 시간</div><div id="ss-clock" style="font-size:40px;font-weight:800;letter-spacing:1px;margin:4px 0">' + fmtClock((Date.now() - ST.t0) / 1000) + '</div>'
      + '<span class="chip ' + info[1] + '">' + info[0] + '</span><div id="ss-sterr" class="hint" style="color:#f04452;min-height:16px;margin-top:6px"></div>'
      + '<div class="row" style="justify-content:center;margin-top:10px;gap:10px"><button class="btn" onclick="SS.studyAway()">' + (ST.manualAway ? '▶ 공부 계속' : '☕ 휴식·자리 비움') + '</button><button class="btn pri" onclick="SS.studyEnd()">자습 종료</button></div>'
      + '<div style="margin-top:14px;border-top:1px solid #eef1f4;padding-top:12px"><button class="btn sm" onclick="SS.camToggle()">' + (ST.camOn ? '📷 카메라 자동 판정 끄기' : '📷 카메라 자동 판정 켜기') + '</button>'
      + '<div class="hint" style="margin-top:6px;line-height:1.6">' + (ST.camOn ? '내 기기 안에서만 분석하고 <b>영상은 저장·전송되지 않아요.</b> 판정 결과(학습 중·졸음 의심 등)만 선생님께 공유돼요.' + (ST.camMsg ? '<br>' + esc(ST.camMsg) : '') : '켜면 졸음·자리 비움을 자동으로 기록해요. (선택 · 영상은 저장되지 않아요)') + '</div>'
      + '<video id="ss-cam" playsinline muted style="' + (ST.camOn ? '' : 'display:none;') + 'width:120px;border-radius:10px;margin-top:8px;transform:scaleX(-1)"></video></div></div>';
    var cv = document.getElementById('ss-cam'); if (cv && ST.cam && ST.cam.stream) { cv.srcObject = ST.cam.stream; cv.muted = true; var pp = cv.play(); if (pp && pp.catch) pp.catch(function () {}); }
  }
  function paintStudyKeepCam() {
    paintStudy();
  }
  async function loadToday() {
    var r = await sbc().from('selfstudy_state_log').select('state,t_start,t_end').gte('t_end', dayStartISO()).order('t_start');
    return r.data || [];
  }
  async function paintKpi() {
    var logs = await loadToday(), sm = sumLogs(logs), k = document.getElementById('ss-kpi'); if (!k) return;
    var op = S.qs.filter(function (q) { return q.status === 'open'; }).length, an = S.qs.filter(function (q) { return q.status === 'answered'; }).length;
    var rec = logs.filter(function (l) { return Date.now() - new Date(l.t_end).getTime() < 3600000; });
    k.innerHTML = '<div class="kg"><div class="kp"><span>오늘 순공</span><b>' + fmtDur(sm.focus) + '</b><small>학습 중으로 기록된 시간</small></div>'
      + '<div class="kp"><span>자세 유지율</span><b style="color:#0B7A6B">' + (sm.total ? holdPct(sm) + '%' : '-') + '</b><small>전체 자습 대비</small></div>'
      + '<div class="kp"><span>질문</span><b style="color:#1b64da">' + (an ? an + '건 답변' : op + '건 대기') + '</b><small>' + (an ? '답변이 도착했어요' : '선생님 답변을 기다려요') + '</small></div></div>'
      + '<div class="card"><div class="row rowb"><div class="h3">최근 60분</div></div>' + stripHTML(rec) + LEGEND + '</div>';
  }
  async function paintTasks() {
    var box = document.getElementById('ss-tasks'); if (!box) return; var stu = window._activeStudent;
    var dow = ((new Date().getDay() + 6) % 7) + 1;
    var pr = await sbc().from('study_plans').select('id,week_start,status').eq('student_id', stu.id).in('status', ['confirmed', 'offered']).order('week_start', { ascending: false }).limit(4);
    var today = kstDay(new Date()), plan = (pr.data || []).filter(function (p) { if (p.status !== 'confirmed') return false; var st = new Date(p.week_start + 'T00:00:00+09:00').getTime(), t = new Date(today + 'T00:00:00+09:00').getTime(); return t >= st && t < st + 7 * 86400000; })[0];
    var offered = (pr.data || []).filter(function (p) { return p.status === 'offered'; })[0];
    var items = [];
    if (plan) { var ir = await sbc().from('study_items').select('id,title,subject,done,dow,start_time,minutes').eq('plan_id', plan.id).eq('dow', dow).order('start_time', { nullsFirst: true }); items = ir.data || []; }
    var d = items.filter(function (x) { return x.done; }).length;
    box.innerHTML = (offered ? '<div class="card" style="border-color:#0b7285;background:#effafc"><div class="h3">📩 선생님이 학습 계획을 보냈어요</div><div class="hint" style="margin-top:4px">확인하고 [이 계획으로 시작]을 눌러야 오늘 할 일이 열려요.</div><div style="margin-top:10px"><button class="btn pri" onclick="SS.tab(\'plan\')">계획 확인하러 가기</button></div></div>' : '') + '<div class="card"><div class="row rowb"><div class="h3">오늘 할 일</div><span class="hint">' + (plan ? d + ' / ' + items.length + ' 완료' : '확정된 계획 없음') + '</span></div>'
      + (items.length ? items.map(function (x) { return '<label class="tk' + (x.done ? ' done' : '') + '"><input type="checkbox" ' + (x.done ? 'checked' : '') + ' onchange="SS.taskToggle(\'' + x.id + '\',this.checked)"><span>' + esc(x.subject || '') + ' · ' + esc(x.title) + '</span></label>'; }).join('')
        : '<div class="hint" style="margin-top:8px">' + (plan ? '오늘 예정된 학습이 없어요.' : '[학습 계획] 탭에서 계획을 만들고 선생님과 확정하면 여기에 오늘 할 일이 나와요.') + '</div>') + '</div>';
  }
  async function paintAns() {
    var box = document.getElementById('ss-ans'); if (!box) return;
    var q = S.qs.filter(function (x) { return x.status === 'answered'; })[0];
    if (!q) { box.innerHTML = ''; return; }
    var mr = await sbc().from('selfstudy_messages').select('body,created_at,sender_role').eq('question_id', q.id).eq('sender_role', 'supervisor').order('created_at', { ascending: false }).limit(1); var m = mr.data && mr.data[0];
    box.innerHTML = '<div class="card" style="border-color:#0B7A6B;background:#f4fbf9"><div class="row rowb"><div class="h3">감독 선생님의 답변이 도착했어요</div><span class="hint">' + (m ? hm(m.created_at) : '') + '</span></div>'
      + '<div style="margin-top:6px;font-size:13px">[' + esc(q.subject) + '] ' + esc(q.title || '') + (m ? ' — ' + esc((m.body || '').slice(0, 90)) : '') + '</div>'
      + '<div style="margin-top:10px"><button class="btn pri" onclick="SS.openAns(\'' + q.id + '\')">확인하러 가기</button></div></div>';
  }
  function hm(t) { var d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  async function studyInit() {
    studyStopTimers(); var box = document.getElementById('ss-study'); if (!box) return;
    var r = await sbc().from('selfstudy_sessions').select('*').is('ended_at', null).order('started_at', { ascending: false }).limit(1); var cur = r.data && r.data[0];
    if (cur && Date.now() - new Date(cur.last_beat_at).getTime() <= 120000) { ST.sid = cur.id; ST.t0 = new Date(cur.started_at).getTime(); ST.manualAway = cur.cur_state === 'away'; ST.hidden = document.hidden; ST.state = curState(); }
    else { ST.sid = null; camStop(); }
    paintStudy();
    paintKpi(); paintTasks(); paintAns(); paintCheer();
    if (ST.sid) startTimers();
  }
  /* ----- 내 기록 (최근 7일) ----- */
  async function recInit() {
    var box = document.getElementById('ss-rec'); if (!box) return;
    var since = new Date(Date.now() - 7 * 86400000).toISOString();
    var r = await sbc().from('selfstudy_state_log').select('state,t_start,t_end').gte('t_start', since).order('t_start');
    var by = {}; (r.data || []).forEach(function (l) { var k = kstDay(new Date(l.t_start)); (by[k] = by[k] || []).push(l); });
    var days = []; for (var i = 0; i < 7; i++) days.push(kstDay(new Date(Date.now() - i * 86400000)));
    var mx = 1; var sums = days.map(function (d) { var sm = sumLogs(by[d]); if (sm.total > mx) mx = sm.total; return sm; });
    var sq = await sbc().from('selfstudy_questions').select('subject').eq('student_id', window._activeStudent.id);
    var cnt = {}; (sq.data || []).forEach(function (q) { cnt[q.subject] = (cnt[q.subject] || 0) + 1; });
    var rr = await sbc().from('selfstudy_reports').select('*').order('period_end', { ascending: false }).limit(30); S.repCache = {};
    var rlist = rr.data || []; rlist.forEach(function (x) { S.repCache[x.id] = x; });
    box.innerHTML = '<div class="card"><div class="h3">📄 학습 리포트</div>' + (rlist.length ? rlist.map(function (x) { return reportRow(x); }).join('') : '<div class="hint" style="margin-top:8px">선생님이 발송한 리포트가 여기에 모여요.</div>') + '</div>'
      + '<div class="card"><div class="h3">최근 7일 자습 기록</div>' + days.map(function (d, i) {
      var sm = sums[i]; return '<div style="margin-top:10px"><div class="row rowb"><b style="font-size:13px">' + d.slice(5).replace('-', '/') + (i === 0 ? ' (오늘)' : '') + '</b><span class="hint">순공 ' + fmtDur(sm.focus) + ' · 전체 ' + fmtDur(sm.total) + (sm.total ? ' · 유지율 ' + holdPct(sm) + '%' : '') + '</span></div>'
        + '<div style="height:9px;background:#edf0f4;border-radius:99px;overflow:hidden;margin-top:4px;display:flex"><span style="width:' + (sm.focus * 100 / mx) + '%;background:#0B7A6B"></span><span style="width:' + ((sm.total - sm.focus) * 100 / mx) + '%;background:#cfd6de"></span></div></div>';
    }).join('') + LEGEND.replace(/<span><i style="background:#e6a700"><\/i>이탈 의심<\/span><span><i style="background:#e0561f"><\/i>졸음 의심<\/span>/, '') .replace('자리 비움·휴식', '그 외(이탈·졸음·휴식)') + '</div>'
      + '<div class="card"><div class="h3">과목별 질문</div><div class="row" style="margin-top:8px;gap:8px">' + (Object.keys(cnt).length ? Object.keys(cnt).map(function (k) { return '<span class="chip gr">' + esc(k) + ' ' + cnt[k] + '건</span>'; }).join('') : '<span class="hint">아직 질문이 없어요.</span>') + '</div></div>';
  }

  function startTimers() {
    studyStopTimers(); document.addEventListener('visibilitychange', onVis);
    ST.tick = setInterval(function () { var c = document.getElementById('ss-clock'); if (c) c.textContent = fmtClock((Date.now() - ST.t0) / 1000); }, 1000);
    ST.beat = setInterval(sendBeat, 30000);
  }

  /* ----------------------------- 실시간 현황 (감독자) ----------------------------- */
  var LV = { timer: null };
  function stopLive() { if (LV.timer) clearInterval(LV.timer); LV.timer = null; }
  async function paintLive() {
    var box = document.getElementById('ss-live'); if (!box) { stopLive(); return; }
    var r = await sbc().rpc('ss_live'); if (r.error) { box.innerHTML = '<div class="empty">불러오지 못했습니다: ' + esc(r.error.message) + '</div>'; return; }
    var rows = r.data || [], ids = rows.map(function (x) { return x.student_id; });
    var logs = {}, qopen = [];
    if (ids.length) {
      var since = new Date(Date.now() - 3600000).toISOString();
      var lr = await sbc().from('selfstudy_state_log').select('student_id,state,t_start,t_end').in('student_id', ids).gte('t_end', since).order('t_start');
      (lr.data || []).forEach(function (l) { (logs[l.student_id] = logs[l.student_id] || []).push(l); });
      var qr = await sbc().from('selfstudy_questions').select('id,student_id,subject,created_at').eq('status', 'open').order('created_at'); qopen = qr.data || [];
    }
    var nm = {}; rows.forEach(function (x) { nm[x.student_id] = x.name; });
    var on = rows.filter(function (x) { return x.online; }), rest = on.filter(function (x) { return x.cur_state === 'away'; }).length;
    var avgs = rows.map(function (x) { var t = x.focus_sec_today + x.distracted_sec_today + x.drowsy_sec_today + x.away_sec_today; return t ? x.focus_sec_today * 100 / t : null; }).filter(function (v) { return v != null; });
    var avg = avgs.length ? Math.round(avgs.reduce(function (a, b) { return a + b; }, 0) / avgs.length) : null;
    function runSec(x) { var L = logs[x.student_id] || []; var last = L[L.length - 1]; return last ? (new Date(last.t_end) - new Date(last.t_start)) / 1000 : 0; }
    var warn = on.filter(function (x) { return (x.cur_state === 'distracted' || x.cur_state === 'drowsy') && runSec(x) >= 300; });
    var oldest = qopen[0] ? Math.max(0, Math.round((Date.now() - new Date(qopen[0].created_at).getTime()) / 60000)) : 0;
    if (!LV.sel || !rows.some(function (x) { return x.student_id === LV.sel; })) LV.sel = (warn[0] || on[0] || rows[0] || {}).student_id || null;
    var o = '<div class="row rowb" style="margin-top:12px"><div><div style="font-size:22px;font-weight:800">실시간 자습 현황</div><div class="hint">' + hm(new Date()) + ' 기준 · 30초마다 갱신 · 영상은 저장하지 않고 상태 신호만 기록합니다</div></div><button class="btn sm" onclick="SS.liveRefresh()">↻ 새로고침</button></div>';
    o += '<div class="kg"><div class="kp"><span>자습 중</span><b>' + on.length + '명</b><small>' + (rest ? '휴식 ' + rest + '명 포함' : '참여 ' + rows.length + '명 중') + '</small></div>'
      + '<div class="kp"><span>평균 자세 유지율</span><b style="color:#0B7A6B">' + (avg == null ? '-' : avg + '%') + '</b><small>오늘 전체 자습 대비</small></div>'
      + '<div class="kp"><span>이탈·졸음 경고</span><b style="color:' + (warn.length ? '#c2410c' : '#12a150') + '">' + warn.length + '명</b><small>5분 이상 지속</small></div>'
      + '<div class="kp"><span>답변 대기 질문</span><b style="color:#1b64da">' + qopen.length + '건</b><small>' + (qopen.length ? '가장 오래된 질문 ' + oldest + '분' : '대기 없음') + '</small></div></div>';
    o += LEGEND;
    if (!rows.length) return void (box.innerHTML = o + '<div class="empty">참여 학생이 없습니다.</div>');
    o += '<div class="lg"><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px;align-content:start">' + rows.map(function (x) {
      var st = x.online ? (STATE[x.cur_state] || STATE.focus) : ['자습 안 함', 'gr'], isW = x.online && (x.cur_state === 'distracted' || x.cur_state === 'drowsy');
      var tot = x.focus_sec_today + x.distracted_sec_today + x.drowsy_sec_today + x.away_sec_today, pc = tot ? Math.round(x.focus_sec_today * 100 / tot) : 0;
      return '<button class="lc' + (LV.sel === x.student_id ? ' on' : '') + (isW ? ' warn' : '') + '" onclick="SS.liveSel(\'' + x.student_id + '\')"><div class="row rowb"><b>' + esc(x.name) + ' <small style="color:#8b95a1;font-weight:600">' + esc(x.grade || '') + '</small></b><span class="chip ' + st[1] + '">' + st[0] + '</span></div>'
        + '<div style="font-size:26px;font-weight:800;margin-top:6px">' + (tot ? pc + '%' : '-') + ' <span class="hint" style="font-weight:600">자세 유지율</span></div><div class="hint">오늘 순공 ' + fmtDur(x.focus_sec_today) + '</div>' + stripHTML(logs[x.student_id]) + '</button>';
    }).join('') + '</div><div>';
    var sel = rows.filter(function (x) { return x.student_id === LV.sel; })[0];
    if (sel) {
      var sst = sel.online ? (STATE[sel.cur_state] || STATE.focus) : ['자습 안 함', 'gr'], rs = Math.round(runSec(sel) / 60);
      o += '<div class="card" style="margin-top:0"><div class="row rowb"><div class="h3">' + esc(sel.name) + ' <span class="hint">' + esc(sel.grade || '') + '</span></div><span class="chip ' + sst[1] + '">' + sst[0] + '</span></div>'
        + '<div style="margin-top:6px;font-size:13px;color:#4e5968">' + (!sel.online ? '지금은 자습 중이 아닙니다.' : sel.cur_state === 'focus' ? '학습 자세를 유지하고 있습니다.' : sel.cur_state === 'away' ? '자리 비움·휴식 상태입니다.' : (sel.cur_state === 'drowsy' ? '졸음이 의심됩니다' : '이탈이 의심됩니다') + (rs ? ' (' + rs + '분째)' : '') + '. 자리 확인이 필요할 수 있어요.') + '</div>'
        + '<div class="kg" style="grid-template-columns:repeat(3,1fr)"><div class="kp"><span>순공</span><b style="font-size:15px">' + fmtDur(sel.focus_sec_today) + '</b></div><div class="kp"><span>이탈·졸음 의심</span><b style="font-size:15px">' + fmtDur(sel.distracted_sec_today + sel.drowsy_sec_today) + '</b></div><div class="kp"><span>자리 비움</span><b style="font-size:15px">' + fmtDur(sel.away_sec_today) + '</b></div></div>'
        + '<div class="row" style="margin-top:12px;gap:8px"><button class="btn pri" onclick="SS.liveMsg(\'' + sel.student_id + '\',\'cheer\')">격려 메시지 보내기</button><button class="btn" onclick="SS.liveMsg(\'' + sel.student_id + '\',\'check\')">자리 확인 요청</button></div></div>';
    }
    var al = [];
    warn.forEach(function (x) { al.push({ t: new Date(), c: '#e0561f', m: esc(x.name) + ' — ' + (x.cur_state === 'drowsy' ? '졸음 의심 ' : '이탈 ') + Math.round(runSec(x) / 60) + '분째' }); });
    qopen.slice(-5).forEach(function (q) { al.push({ t: new Date(q.created_at), c: '#1b64da', m: esc(nm[q.student_id] || '학생') + ' — ' + esc(q.subject) + ' 질문 도착' }); });
    on.filter(function (x) { return x.cur_state === 'away' && runSec(x) >= 600; }).forEach(function (x) { al.push({ t: new Date(), c: '#8b95a1', m: esc(x.name) + ' — 휴식 10분 초과' }); });
    al.sort(function (a, b) { return b.t - a.t; });
    o += '<div class="card"><div class="h3">실시간 알림</div>' + (al.length ? al.slice(0, 8).map(function (a) { return '<div style="display:flex;gap:8px;margin-top:8px;font-size:12.5px"><span class="hint" style="min-width:38px">' + hm(a.t) + '</span><span style="color:' + a.c + '">●</span><span>' + a.m + '</span></div>'; }).join('') : '<div class="hint" style="margin-top:8px">알림이 없습니다.</div>') + '</div></div></div>';
    box.innerHTML = o;
  }
  function startLive() { stopLive(); paintLive(); LV.timer = setInterval(paintLive, 30000); }

  /* ----------------------------- 렌더 진입 ----------------------------- */
  async function render() {
    if (!S.host || S.busy) return; S.busy = true;
    try {
      if (S.selQ) { S.msgs = await loadMsgs(S.selQ); }
      if (isStu()) await renderStudent(); else await renderStaff();
      var t = document.getElementById('ss-thr'); if (t) t.scrollTop = t.scrollHeight;
    } catch (e) { S.host.innerHTML = '<div class="ss"><div class="empty">화면을 불러오지 못했습니다. (' + esc(e.message || e) + ')</div></div>'; console.error('[selfstudy]', e); }
    S.busy = false;
  }
  function curStudentId() { var q = S.qs.filter(function (x) { return x.id === S.selQ; })[0]; return q ? q.student_id : null; }

  /* ----------------------------- 동작 ----------------------------- */
  var SS = {
    reload: function () { render(); },
    openReport: function (id) { var r = S.repCache && S.repCache[id]; if (r) showReportOverlay(r, (window._activeStudent && window._activeStudent.name) || ''); },
    rpSel: function (sid) { S.rp.sid = sid; S.rp.open = null; render(); },
    rpKind: function (k) { S.rp.kind = k; render(); },
    rpOpen: function (id) { S.rp.open = id; render(); },
    rpBack: function () { S.rp.open = null; render(); },
    rpBuild: async function () {
      var R = S.rp, kind = R.kind, s, e, v = function (id) { var el = document.getElementById(id); return el && el.value; };
      if (kind === 'monthly') { var m = v('rp-m'); if (!/^\d{4}-\d{2}$/.test(m || '')) { toast('대상 월을 선택해 주세요'); return; } var y = +m.slice(0, 4), mo = +m.slice(5); s = m + '-01'; e = ymdL(new Date(y, mo, 0)); }
      else if (kind === 'weekly') { s = v('rp-s'); if (!s) { toast('주 시작일을 선택해 주세요'); return; } var d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + 6); e = ymdL(d); }
      else { s = v('rp-s'); e = v('rp-e'); if (!s || !e) { toast('기간을 선택해 주세요'); return; } }
      var r = await sbc().rpc('ss_report_build', { p_student: R.sid, p_kind: kind, p_start: s, p_end: e }); if (r.error) { fail(r); return; }
      R.open = r.data; toast('초안을 만들었어요'); render();
    },
    rpRefresh: async function () { var r = await sbc().rpc('ss_report_refresh', { p_id: S.rp.open }); if (r.error) { fail(r); return; } toast('수치를 새로 계산했어요'); render(); },
    rpDraft: function () { var cur = S.repCache[S.rp.open], el = document.getElementById('rp-cm'); if (!cur || !el) return; if (el.value.trim() && !confirm('작성 중인 의견을 초안 문구로 바꿀까요?')) return; el.value = draftComment(cur, S.rp.name || '학생'); },
    rpPrint: function () { var cur = S.repCache[S.rp.open]; var b = S.host.querySelector('.rp'); if (b) printHTML(b.outerHTML); },
    rpSave: async function (status) {
      var el = document.getElementById('rp-cm'), c = el ? el.value : '';
      if (status === 'published' && !confirm('학부모와 학생이 이 리포트를 볼 수 있게 됩니다. 발송할까요?')) return;
      if (status === 'draft' && S.repCache[S.rp.open] && S.repCache[S.rp.open].status === 'published' && !confirm('발송을 취소하면 학부모·학생에게 더 이상 보이지 않습니다. 취소할까요?')) return;
      var r = await sbc().rpc('ss_report_save', { p_id: S.rp.open, p_comment: c, p_status: status }); if (r.error) { fail(r); return; }
      toast(status === 'published' ? '발송했어요' : '저장했어요'); render();
    },
    rpDel: async function () { if (!confirm('이 초안을 삭제할까요?')) return; var r = await sbc().rpc('ss_report_delete', { p_id: S.rp.open }); if (r.error) { fail(r); return; } S.rp.open = null; render(); },
    liveRefresh: function () { paintLive(); },
    liveSel: function (sid) { LV.sel = sid; paintLive(); },
    liveMsg: async function (sid, kind) {
      var body = kind === 'check' ? '자리 확인이 필요해요. 학습 자세로 돌아와 주세요.' : prompt('학생에게 보낼 격려 메시지를 입력하세요'); if (!body) return;
      var r = await sbc().from('app_notifications').insert({ academy_id: window._acadId || null, student_id: sid, recipient: 'stu', kind: 'selfstudy', title: kind === 'check' ? '자습 감독: 자리 확인 요청' : '자습 감독: 응원 메시지', body: body, view: 'selfstudy' });
      if (r.error) { fail(r, '메시지를 보내지 못했습니다.'); return; } toast('보냈어요');
    },
    taskToggle: async function (id, v) { var r = await sbc().from('study_items').update({ done: !!v }).eq('id', id); if (r.error) { fail(r); } paintTasks(); },
    openAns: function (qid) { S.tab = 'list'; S.selQ = qid; resetComposer(); render(); },
    stTab: function (t) { S.stTab = t; render(); },
    studyStart: async function () {
      var r = await sbc().rpc('ss_session_start', { p_source: 'manual' }); if (r.error) { fail(r); return; }
      ST.sid = r.data; ST.t0 = Date.now(); ST.manualAway = false; ST.hidden = document.hidden; ST.state = curState(); paintStudy(); startTimers(); sendBeat();
    },
    camToggle: async function () {
      if (ST.camOn) { camStop(); paintStudy(); await sendBeat(); return; }
      if (!window.SSCam) { alert('카메라 판정 모듈을 불러오지 못했습니다. 새로고침 해주세요.'); return; }
      ST.camOn = true; ST.camMsg = '카메라를 준비하는 중…'; paintStudy();
      try {
        var v = document.getElementById('ss-cam');
        ST.cam = await SSCam.start(v, function (st, info) {
          var prev = ST.camState; ST.camState = st; ST.camMsg = info.calibrating ? '기준 자세를 맞추는 중이에요(약 10초). 평소처럼 공부해 주세요.' : '';
          if (prev !== st) { ST.state = curState(); paintStudyKeepCam(); sendBeat(); }
        });
        ST.camMsg = '기준 자세를 맞추는 중이에요(약 10초). 평소처럼 공부해 주세요.'; paintStudyKeepCam();
      } catch (e) { camStop(); paintStudy(); alert('카메라를 켤 수 없어요. 브라우저의 카메라 권한을 확인해 주세요.'); }
    },
    studyAway: async function () { ST.manualAway = !ST.manualAway; ST.state = curState(); paintStudy(); await sendBeat(); },
    studyEnd: async function () {
      if (!confirm('자습을 종료할까요?')) return; var sid = ST.sid; studyStopTimers(); camStop(); ST.sid = null;
      await sbc().rpc('ss_session_end', { p_session: sid }); toast('자습을 종료했어요'); render();
    },
    tab: function (t) { S.tab = t; S.selQ = null; resetComposer(); render(); },
    subj: function (s) { S.subj = s; var t = document.getElementById('ss-title'), b = document.getElementById('ss-body'); var tv = t && t.value, bv = b && b.value; render().then(function () { if (t) document.getElementById('ss-title').value = tv || ''; if (b) document.getElementById('ss-body').value = bv || ''; }); },
    setMode: function (m) { var b = document.getElementById('ss-body'), bv = b && b.value, t = document.getElementById('ss-title'), tv = t && t.value; S.mode = m; render().then(function () { var b2 = document.getElementById('ss-body'); if (b2) b2.value = bv || ''; var t2 = document.getElementById('ss-title'); if (t2) t2.value = tv || ''; }); },
    clearPad: function () { if (S.pen) S.pen.clear(); },
    pickFiles: async function (el) { for (var i = 0; i < el.files.length; i++) await addImageFile(el.files[i]); el.value = ''; },
    rmPend: function (i) { var p = S.pend.splice(i, 1)[0]; if (p && p.url) URL.revokeObjectURL(p.url); paintThumbs(); },
    pickPart: function (id) { S.selPart = id; S.selQ = null; S.subjFilter = ''; resetComposer(); render(); },
    filter: function (s) { S.subjFilter = s; render(); },
    openQ: function (id) { S.selQ = (S.selQ === id) ? null : id; resetComposer(); render(); },
    consent: async function (sid) {
      var r = await sbc().rpc('ss_give_consent', { p_student: sid, p_version: POLICY }); if (r.error) { fail(r); return; }
      toast('동의가 기록되었습니다'); render();
    },
    ask: async function () {
      var btn = document.getElementById('ss-send'); var stu = window._activeStudent; if (!stu || !S.me) return;
      var title = (document.getElementById('ss-title').value || '').trim(), body = (document.getElementById('ss-body').value || '').trim();
      var atts = await collectAttachments();
      if (!title && !body && !atts.length) { toast('질문 내용을 입력해 주세요'); return; }
      btn.disabled = true;
      try {
        var qid = uuid(), files = await uploadAll(atts, S.me.academy_id, stu.id, qid);
        var r = await sbc().from('selfstudy_questions').insert({ id: qid, academy_id: S.me.academy_id, student_id: stu.id, subject: S.subj, title: title || null, body: body || null, mode: S.mode, attachments: files, status: 'open' });
        if (r.error) throw r.error;
        resetComposer(); S.tab = 'list'; S.selQ = qid; S.mode = 'text'; toast('질문을 보냈어요'); render();
      } catch (e) { alert('질문을 보내지 못했습니다: ' + (e.message || e)); btn.disabled = false; }
    },
    reply: async function () {
      var btn = document.getElementById('ss-send'); var body = (document.getElementById('ss-body').value || '').trim(); var atts = await collectAttachments();
      if (!body && !atts.length) { toast('내용을 입력해 주세요'); return; }
      var q = S.qs.filter(function (x) { return x.id === S.selQ; })[0]; if (!q) return; btn.disabled = true;
      try {
        var uid = await myUid(), files = await uploadAll(atts, q.academy_id, q.student_id, q.id);
        var r = await sbc().from('selfstudy_messages').insert({ question_id: q.id, academy_id: q.academy_id, student_id: q.student_id, sender_role: isStu() ? 'student' : 'supervisor', sender_uid: uid, body: body || null, attachments: files });
        if (r.error) throw r.error;
        resetComposer(); S.mode = 'text'; toast('전송했어요'); render();
      } catch (e) { alert('전송하지 못했습니다: ' + (e.message || e)); btn.disabled = false; }
    },
    close: async function (id) {
      if (!confirm('이 질문을 종결할까요? 종결 후에는 대화를 이어갈 수 없습니다.')) return;
      var r = await sbc().from('selfstudy_questions').update({ status: 'closed' }).eq('id', id); if (r.error) { fail(r); return; } toast('종결했습니다'); render();
    },
    endPart: async function (id) {
      if (!confirm('참여를 종료할까요? 종료해도 데이터는 그대로 보관되며, [파기 관리]에서 시기를 보고 직접 파기합니다.')) return;
      var r = await sbc().from('selfstudy_participants').update({ active: false, ended_at: new Date().toISOString() }).eq('id', id); if (r.error) { fail(r); return; } toast('참여를 종료했습니다'); render();
    },
    purge: async function (sid) {
      var p = S.parts.filter(function (x) { return x.student_id === sid; })[0]; if (!p) return;
      var name = p.students.name;
      var typed = prompt(name + ' 학생의 독학관리 질문·답변·첨부파일을 영구 삭제합니다. 되돌릴 수 없습니다.\n계속하려면 학생 이름을 입력해 주세요.');
      if (typed == null) return; if (typed.trim() !== name) { alert('이름이 일치하지 않아 취소했습니다.'); return; }
      try {
        var f = await sbc().rpc('ss_purge_files', { p_student: sid }); if (f.error) throw f.error;
        var paths = f.data || [];
        for (var i = 0; i < paths.length; i += 100) {
          var rm = await sbc().storage.from(BUCKET).remove(paths.slice(i, i + 100)); if (rm.error) throw rm.error;
        }
        var r = await sbc().rpc('ss_purge_student', { p_student: sid }); if (r.error) throw r.error;
        toast('파기했습니다 (질문 ' + (r.data.questions || 0) + '건 · 답변 ' + (r.data.messages || 0) + '건 · 파일 ' + paths.length + '개)'); S.selQ = null; render();
      } catch (e) { alert('파기하지 못했습니다: ' + (e.message || e)); }
    },
    purgeRecords: async function () {
      if (!confirm('퇴원 후 1년이 지난 동의·파기 기록을 삭제합니다. 계속할까요?')) return;
      var r = await sbc().rpc('ss_purge_records'); if (r.error) { fail(r); return; }
      toast('동의 기록 ' + (r.data.consents_deleted || 0) + '건 · 파기 기록 ' + (r.data.logs_deleted || 0) + '건을 정리했습니다');
    },
    addPart: function () { openAddPart(); }
  };

  /* ----------------------------- 참여 학생 지정(원장·매니저) ----------------------------- */
  async function openAddPart() {
    var have = {}; S.parts.forEach(function (p) { have[p.student_id] = 1; });
    var r = await sbc().from('students').select('id,name,grade,school').eq('academy_id', window._acadId).is('withdraw_date', null).order('name').limit(2000);
    if (r.error) { fail(r); return; }
    var studs = (r.data || []).filter(function (s) { return !have[s.id]; }), picked = null;
    var ov = document.createElement('div'); ov.className = 'ss-ov';
    function list(q) { q = (q || '').trim(); var a = studs.filter(function (s) { return !q || (s.name || '').indexOf(q) >= 0; }).slice(0, 200);
      return a.length ? a.map(function (s) { return '<div data-id="' + s.id + '" class="' + (picked === s.id ? 'on' : '') + '">' + esc(s.name) + ' <small style="color:#8b95a1">' + esc(s.grade || '') + (s.school ? ' · ' + esc(s.school) : '') + '</small></div>'; }).join('') : '<div style="cursor:default;color:#8b95a1">대상 학생이 없습니다.</div>'; }
    ov.innerHTML = '<div class="box ss"><h3>독학관리 참여 학생 지정</h3><label>학생 선택</label><input type="text" id="ss-aq" placeholder="이름 검색"><div class="lst" id="ss-al">' + list('') + '</div>'
      + '<label>담당 감독자</label><select id="ss-am">' + S.cands.map(function (c) { return '<option value="' + c.uid + '">' + esc(c.name) + '</option>'; }).join('') + '</select>'
      + '<div class="alert">지정 후 <b>보호자(학부모 앱)와 학생이 각각 동의</b>해야 질문 기능이 열립니다.</div>'
      + '<div class="row" style="justify-content:flex-end;margin-top:14px;gap:8px"><button class="btn" id="ss-ax">취소</button><button class="btn pri" id="ss-ao">지정</button></div></div>';
    document.body.appendChild(ov);
    var close = function () { ov.remove(); };
    ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
    ov.querySelector('#ss-ax').onclick = close;
    ov.querySelector('#ss-aq').oninput = function () { ov.querySelector('#ss-al').innerHTML = list(this.value); };
    ov.querySelector('#ss-al').onclick = function (e) { var t = e.target.closest('[data-id]'); if (!t) return; picked = t.getAttribute('data-id'); ov.querySelector('#ss-al').innerHTML = list(ov.querySelector('#ss-aq').value); };
    ov.querySelector('#ss-ao').onclick = async function () {
      if (!picked) { alert('학생을 선택해 주세요.'); return; }
      var sup = ov.querySelector('#ss-am').value; if (!sup) { alert('담당 감독자를 선택해 주세요.'); return; }
      var uid = await myUid();
      var ex = await sbc().from('selfstudy_participants').select('id').eq('student_id', picked).limit(1), rr;
      if (ex.data && ex.data[0]) rr = await sbc().from('selfstudy_participants').update({ active: true, ended_at: null, supervisor_uid: sup }).eq('id', ex.data[0].id);
      else rr = await sbc().from('selfstudy_participants').insert({ academy_id: window._acadId, student_id: picked, supervisor_uid: sup, created_by: uid });
      if (rr.error) { fail(rr); return; }
      close(); toast('참여 학생으로 지정했어요. 동의 절차를 안내해 주세요.'); render();
    };
  }

  /* ----------------------------- 학부모 앱: 보호자 동의 ----------------------------- */
  window.openSelfStudyConsent = async function (stu) {
    css(); if (!sbc() || !stu) return;
    var ov = document.createElement('div'); ov.className = 'ss-ov'; document.body.appendChild(ov);
    ov.addEventListener('click', function (e) { if (e.target === ov) ov.remove(); });
    async function paint() {
      var pr = await sbc().from('selfstudy_participants').select('id,active,ended_at').eq('student_id', stu.id).limit(1); var p = pr.data && pr.data[0];
      var body;
      if (!p || !p.active || p.ended_at) body = '<div class="hint">현재 독학관리에 참여 지정된 자녀가 아닙니다. 학원에 문의해 주세요.</div>';
      else {
        var cr = await sbc().from('selfstudy_consents').select('kind,agreed_at').eq('participant_id', p.id), k = {}; (cr.data || []).forEach(function (c) { k[c.kind] = c; });
        body = '<div style="font-size:13px;color:#4e5968;line-height:1.7">독학 관리는 자습 중 <b>질문·답변</b>과 <b>학습 상태(자리 유지·학습 시간 등)</b>를 감독 선생님과 공유하는 프로그램입니다.<br>· 카메라 영상은 <b>저장하지 않습니다</b>.<br>· 수강 종료(퇴원) 후 <b>약 15일이 지나면</b> 학원 관리자가 관련 데이터를 파기합니다.<br>· 동의 기록은 퇴원 후 1년간 보관됩니다.</div>'
          + '<div class="row" style="margin-top:12px"><span class="chip ' + (k.guardian ? 'ok' : 'no') + '">보호자 동의 ' + (k.guardian ? '완료' : '대기') + '</span><span class="chip ' + (k.student ? 'ok' : 'no') + '">학생 동의 ' + (k.student ? '완료' : '대기') + '</span></div>'
          + (k.guardian ? '' : '<div style="margin-top:14px"><button class="btn pri" id="ss-pc">보호자로서 동의합니다</button></div>');
      }
      ov.innerHTML = '<div class="box ss"><h3>독학 관리 참여 동의 · ' + esc(stu.name || '') + '</h3>' + body + '<div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn" id="ss-px">닫기</button></div></div>';
      ov.querySelector('#ss-px').onclick = function () { ov.remove(); };
      var b = ov.querySelector('#ss-pc'); if (b) b.onclick = async function () { b.disabled = true; var r = await sbc().rpc('ss_give_consent', { p_student: stu.id, p_version: POLICY }); if (r.error) { fail(r); b.disabled = false; return; } toast('동의가 기록되었습니다'); paint(); };
    }
    paint();
  };

  /* ----------------------------- 답변 도착 알림 (학생) ----------------------------- */
  var NW = { seen: null, timer: null }; var NWK = ['selfstudy', 'selfstudy_plan', 'selfstudy_report', 'selfstudy_cheer'];
  async function newsCheck() {
    try {
      if (!isStu() || !window._activeStudent || !sbc() || document.hidden) return;
      var r = await sbc().from('app_notifications').select('id,title,kind,created_at').eq('recipient', 'stu').in('kind', NWK).eq('read', false).eq('student_id', window._activeStudent.id).order('created_at', { ascending: false }).limit(20);
      var rows = r.data || []; if (r.error) return;
      var ids = rows.map(function (x) { return x.id; });
      if (NW.seen === null) { NW.seen = ids; if (rows.length) newsBanner(rows[0].title || '새 알림이 있어요', rows.length, rows[0].kind); return; }
      var fresh = rows.filter(function (x) { return NW.seen.indexOf(x.id) < 0; });
      NW.seen = ids;
      if (fresh.length) {
        newsBanner(fresh[0].title || '새 알림이 있어요', rows.length, fresh[0].kind);
        try { if (window.notifPoll) window.notifPoll(); } catch (e) {}
        var mounted = S.host && document.body.contains(S.host) && S.host.offsetParent !== null;
        var typing = document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) && S.host && S.host.contains(document.activeElement);
        if (mounted && !typing && (S.tab === 'study' || S.tab === 'list' || S.tab === 'plan' || S.tab === 'rec')) render();
      }
    } catch (e) {}
  }
  function newsBanner(title, n, kind) {
    var b = document.getElementById('ss-news');
    if (!b) { b = document.createElement('div'); b.id = 'ss-news'; b.style.cssText = 'position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:99999;background:#0B7A6B;color:#fff;border-radius:14px;padding:12px 16px;font:700 14px/1.4 inherit;box-shadow:0 8px 24px rgba(0,0,0,.25);display:flex;gap:12px;align-items:center;max-width:92vw;cursor:pointer'; document.body.appendChild(b); }
    b.innerHTML = '<span>💬 ' + esc(title) + (n > 1 ? ' 외 ' + (n - 1) + '건' : '') + '</span><span style="background:#fff;color:#0B7A6B;border-radius:99px;padding:4px 12px;font-size:12.5px">확인</span><span id="ss-news-x" style="opacity:.8;padding:0 2px">✕</span>';
    b.style.display = 'flex';
    b.onclick = function (ev) {
      b.style.display = 'none'; if (ev.target && ev.target.id === 'ss-news-x') return;
      try { if (window.goView && document.getElementById('v-selfstudy')) goView('selfstudy'); else if (window.show) { var pn = document.getElementById('p-ask'); if (pn) window.show('ask'); } } catch (e) {}
      S.tab = kind === 'selfstudy_plan' ? 'plan' : kind === 'selfstudy_report' ? 'rec' : kind === 'selfstudy_cheer' ? 'study' : 'list'; S.selQ = null; if (S.host && document.body.contains(S.host)) render();
      sbc().from('app_notifications').update({ read: true }).eq('recipient', 'stu').in('kind', NWK).eq('read', false).eq('student_id', window._activeStudent.id).then(function () { NW.seen = []; if (window.notifPoll) window.notifPoll(); });
    };
  }
  if (!NW.timer) { NW.timer = setInterval(newsCheck, 20000); setTimeout(newsCheck, 4000); }

  /* ----------------------------- 학습 리포트 (주간·월간·종합) ----------------------------- */
  var KIND = { weekly: '주간', monthly: '월간', summary: '종합' };
  function dotDate(d) { return String(d || '').replace(/-/g, '.'); }
  function periodLabel(r) { return dotDate(r.period_start) + ' ~ ' + dotDate(r.period_end); }
  function pctDelta(cur, prev) {
    if (prev == null || !(prev > 0) || cur == null) return '';
    var d = Math.round((cur - prev) * 100 / prev); if (d === 0) return '<span class="dl">지난 기간과 비슷해요</span>';
    return '<span class="dl ' + (d > 0 ? 'up' : 'dn') + '">지난 기간 대비 ' + (d > 0 ? '▲' : '▼') + Math.abs(d) + '%</span>';
  }
  function ptDelta(cur, prev) {
    if (prev == null || cur == null) return ''; var d = cur - prev; if (d === 0) return '<span class="dl">지난 기간과 같아요</span>';
    return '<span class="dl ' + (d > 0 ? 'up' : 'dn') + '">지난 기간 대비 ' + (d > 0 ? '▲' : '▼') + Math.abs(d) + '%p</span>';
  }
  function reportRow(r) {
    return '<button class="rl" onclick="SS.openReport(\'' + r.id + '\')"><span><b>' + KIND[r.kind] + ' 학습 리포트</b><br><span class="hint">' + periodLabel(r) + '</span></span><span class="chip ok">' + (r.published_at ? fdt(r.published_at) + ' 발송' : '보기') + '</span></button>';
  }
  function reportHTML(r, name, opts) {
    var m = r.metrics || {}, p = m.plan || {}, q = m.q || {}, pv = m.prev || {}, tot = m.total_sec || 0, h = '';
    h += '<div class="rp"><div class="rp-k">' + KIND[r.kind] + ' 학습 리포트</div><div class="rp-t">' + esc(name || '') + '</div><div class="rp-p">' + periodLabel(r) + (opts && opts.draft ? ' · <b style="color:#e8590c">초안 (아직 발송 전)</b>' : '') + '</div>';
    h += '<div class="kg">'
      + '<div class="kp"><span>순공 시간</span><b>' + fmtDur(m.focus_sec || 0) + '</b>' + pctDelta(m.focus_sec, pv.focus_sec) + '</div>'
      + '<div class="kp"><span>자습한 날</span><b>' + (m.days_studied || 0) + ' / ' + (m.days || 0) + '일</b><small>하루 평균 ' + fmtDur(m.avg_focus_per_day_sec || 0) + '</small></div>'
      + '<div class="kp"><span>학습 자세 유지율</span><b style="color:#0B7A6B">' + (m.hold_pct == null ? '-' : m.hold_pct + '%') + '</b>' + ptDelta(m.hold_pct, pv.hold_pct) + '</div>'
      + '<div class="kp"><span>계획 달성률</span><b style="color:#1b64da">' + (p.rate == null ? '-' : p.rate + '%') + '</b>' + (p.total ? '<small>' + p.done + ' / ' + p.total + '개 완료</small>' : '<small>확정된 계획 없음</small>') + '</div>'
      + '<div class="kp"><span>질문</span><b>' + (q.total || 0) + '건</b><small>답변 ' + (q.answered || 0) + '건' + (q.avg_answer_min ? ' · 평균 ' + q.avg_answer_min + '분' : '') + '</small></div>'
      + '<div class="kp"><span>자습 횟수</span><b>' + (m.sessions || 0) + '회</b></div></div>';
    var useWeek = (m.days || 0) > 35, arr = useWeek ? (m.weekly || []) : (m.daily || []), mx = 1;
    arr.forEach(function (x) { if (x.f > mx) mx = x.f; });
    h += '<h4>' + (useWeek ? '주별' : '일별') + ' 순공 시간</h4><div class="bars">' + arr.map(function (x) { return '<div class="' + (x.f ? '' : 'z') + '" style="height:' + Math.max(2, Math.round(x.f * 100 / mx)) + '%" title="' + (x.d || x.w) + ' · ' + fmtDur(x.f) + '"></div>'; }).join('') + '</div>'
      + '<div class="blab">' + arr.map(function (x) { return '<span>' + (useWeek ? (x.w || '').slice(5).replace('-', '/') : (x.d || '').slice(8)) + '</span>'; }).join('') + '</div>';
    if (tot > 0) {
      function w(v) { return (v * 100 / tot).toFixed(1) + '%'; }
      h += '<h4>학습 상태 비율</h4><div class="stk"><i style="width:' + w(m.focus_sec) + ';background:#0B7A6B"></i><i style="width:' + w(m.distracted_sec) + ';background:#e6a700"></i><i style="width:' + w(m.drowsy_sec) + ';background:#e0561f"></i><i style="width:' + w(m.away_sec) + ';background:#adb5bd"></i></div>'
        + '<div class="legend"><span><i style="background:#0B7A6B"></i>학습 중 ' + fmtDur(m.focus_sec) + '</span><span><i style="background:#e6a700"></i>이탈 의심 ' + fmtDur(m.distracted_sec) + '</span><span><i style="background:#e0561f"></i>졸음 의심 ' + fmtDur(m.drowsy_sec) + '</span><span><i style="background:#adb5bd"></i>자리 비움·휴식 ' + fmtDur(m.away_sec) + '</span></div>';
    }
    var subs = {}; Object.keys(p.by_subject || {}).forEach(function (k) { subs[k] = 1; }); Object.keys(q.by_subject || {}).forEach(function (k) { subs[k] = 1; });
    var sk = Object.keys(subs);
    if (sk.length) h += '<h4>과목별 현황</h4><table class="rt"><tr><th>과목</th><th>계획 완료</th><th>완료한 학습 시간</th><th>질문</th></tr>' + sk.map(function (k) { var ps = (p.by_subject || {})[k] || {}; return '<tr><td>' + esc(k) + '</td><td>' + (ps.total ? ps.done + ' / ' + ps.total + '개' : '-') + '</td><td>' + (ps.minutes_done ? fmtDur(ps.minutes_done * 60) : '-') + '</td><td>' + ((q.by_subject || {})[k] || 0) + '건</td></tr>'; }).join('') + '</table>';
    if (p.total && p.late) h += '<div class="hint" style="margin-top:8px">기한이 지났지만 체크되지 않은 학습이 ' + p.late + '개 있어요.</div>';
    if ((m.reflections || []).length) h += '<h4>학생이 남긴 소감</h4>' + m.reflections.map(function (x) { return '<div class="tk"><span><b>' + esc(x.subject) + '</b> · ' + esc(x.title) + '<br><span class="hint">' + esc(x.text) + '</span></span></div>'; }).join('');
    if (r.comment) h += '<div class="rp-cm"><b>선생님 종합 의견</b><div>' + esc(r.comment) + '</div></div>';
    h += '<div class="rp-note">※ 학습 상태(이탈·졸음 의심 등)는 카메라·자리 신호로 자동 판정하는 <b>참고 지표</b>이며 실제와 다를 수 있습니다. 순공 시간은 "학습 중"으로 기록된 시간입니다.</div></div>';
    return h;
  }
  function draftComment(r, name) {
    var m = r.metrics || {}, p = m.plan || {}, q = m.q || {}, pv = m.prev || {}, L = [];
    L.push(name + ' 학생은 ' + periodLabel(r) + ' 동안 총 ' + fmtDur(m.focus_sec || 0) + ' 순공했고, ' + (m.days_studied || 0) + '일 자습에 참여했습니다.');
    if (pv.focus_sec > 0) { var d = Math.round(((m.focus_sec || 0) - pv.focus_sec) * 100 / pv.focus_sec); if (d >= 5) L.push('지난 기간보다 순공 시간이 약 ' + d + '% 늘어 꾸준히 성장하고 있습니다.'); else if (d <= -5) L.push('지난 기간보다 순공 시간이 약 ' + Math.abs(d) + '% 줄었습니다. 원인을 함께 살펴보겠습니다.'); }
    if (p.rate != null) L.push('계획 달성률은 ' + p.rate + '%(' + p.done + '/' + p.total + '개)입니다.' + (p.rate >= 80 ? ' 계획을 성실히 실천했습니다.' : p.rate < 50 ? ' 계획 분량과 시간 배분을 다시 조율해 보겠습니다.' : ''));
    if (q.total) L.push('질문은 ' + q.total + '건 남겼고 ' + (q.answered || 0) + '건에 답변했습니다. 막히는 부분을 적극적으로 물어보는 점이 좋습니다.');
    if (m.hold_pct != null && m.hold_pct < 70) L.push('학습 자세 유지율이 ' + m.hold_pct + '%로 다소 낮아, 집중이 흐트러지는 시간대를 함께 점검하겠습니다.');
    L.push('앞으로도 ' + name + ' 학생이 자기주도적으로 학습할 수 있도록 지도하겠습니다.');
    return L.join('\n');
  }
  function showReportOverlay(r, name, opts) {
    css(); var ov = document.createElement('div'); ov.className = 'ss-ov'; document.body.appendChild(ov);
    ov.addEventListener('click', function (e) { if (e.target === ov) ov.remove(); });
    ov.innerHTML = '<div class="box wide ss"><div id="rp-body">' + reportHTML(r, name, opts) + '</div><div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn" id="rp-print">인쇄 / PDF 저장</button><button class="btn pri" id="rp-close">닫기</button></div></div>';
    ov.querySelector('#rp-close').onclick = function () { ov.remove(); };
    ov.querySelector('#rp-print').onclick = function () { printHTML(ov.querySelector('#rp-body').innerHTML); };
  }
  function printHTML(html) {
    var w = window.open('', '_blank'); if (!w) { alert('팝업이 차단되어 인쇄 창을 열 수 없어요. 팝업을 허용해 주세요.'); return; }
    var st = document.getElementById('ss-css'); w.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>학습 리포트</title><style>' + (st ? st.textContent : '') + 'body{margin:20px;font-family:sans-serif}.ss .rp{border:0}</style></head><body><div class="ss">' + html + '</div></body></html>');
    w.document.close(); setTimeout(function () { try { w.print(); } catch (e) {} }, 400);
  }

  /* 감독 화면: 리포트 탭 */
  function ymdL(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function rpDefaults() {
    var t = new Date(); t.setHours(0, 0, 0, 0);
    var mon = new Date(t); mon.setDate(t.getDate() - ((t.getDay() + 6) % 7) - 7); var sun = new Date(mon); sun.setDate(mon.getDate() + 6);
    var pm = new Date(t.getFullYear(), t.getMonth() - 1, 1);
    var s90 = new Date(t); s90.setDate(t.getDate() - 90); var e1 = new Date(t); e1.setDate(t.getDate() - 1);
    return { wk: ymdL(mon), month: pm.getFullYear() + '-' + pad(pm.getMonth() + 1), s: ymdL(s90), e: ymdL(e1) };
  }
  async function renderReports() {
    var h = S.host; S.rp = S.rp || { sid: null, kind: 'weekly', open: null }; var R = S.rp, D = rpDefaults();
    var pr = await sbc().from('selfstudy_participants').select('student_id, students(id,name,grade)').eq('active', true).is('ended_at', null);
    var parts = (pr.data || []).filter(function (x) { return x.students; });
    if (!parts.length) { h.innerHTML = '<div class="ss">' + staffTabs('brief') + '<div class="empty">참여 학생이 없습니다.</div></div>'; return; }
    if (!R.sid || !parts.some(function (x) { return x.student_id === R.sid; })) { R.sid = parts[0].student_id; R.open = null; }
    var stu = parts.filter(function (x) { return x.student_id === R.sid; })[0].students; R.name = stu.name;
    var lr = await sbc().from('selfstudy_reports').select('*').eq('student_id', R.sid).order('created_at', { ascending: false }).limit(50);
    S.repCache = {}; (lr.data || []).forEach(function (x) { S.repCache[x.id] = x; });
    var o = '<div class="ss">' + staffTabs('brief');
    o += '<div class="row" style="margin-top:12px;gap:6px"><span class="hint">학생</span>' + parts.map(function (x) { return '<button class="pill' + (x.student_id === R.sid ? ' on' : '') + '" onclick="SS.rpSel(\'' + x.student_id + '\')">' + esc(x.students.name) + '</button>'; }).join('') + '</div>';
    var cur = R.open && S.repCache[R.open];
    if (cur) {
      o += '<div class="row rowb" style="margin-top:12px"><button class="btn sm" onclick="SS.rpBack()">‹ 목록</button><span class="chip ' + (cur.status === 'published' ? 'ok' : 'gr') + '">' + (cur.status === 'published' ? '발송됨 · ' + fdt(cur.published_at) : '초안') + '</span></div>';
      o += '<div style="margin-top:10px">' + reportHTML(cur, stu.name, { draft: cur.status !== 'published' }) + '</div>';
      o += '<div class="card"><div class="h3">선생님 종합 의견</div><textarea id="rp-cm" rows="7" maxlength="2000" style="width:100%;margin-top:8px;border:1px solid #e5e8eb;border-radius:10px;padding:10px;font:inherit;font-size:13px" placeholder="학부모와 학생에게 전달할 종합 의견을 적어 주세요.">' + esc(cur.comment || '') + '</textarea>'
        + '<div class="row" style="margin-top:10px;gap:8px"><button class="btn sm" onclick="SS.rpDraft()">✍️ 초안 문구 넣기</button>' + (cur.status !== 'published' ? '<button class="btn sm" onclick="SS.rpRefresh()">↻ 수치 새로고침</button>' : '') + '<button class="btn sm" onclick="SS.rpPrint()">인쇄 / PDF</button></div>'
        + '<div class="row" style="margin-top:12px;gap:8px;justify-content:flex-end">'
        + (cur.status === 'published' ? '<button class="btn" onclick="SS.rpSave(\'published\')">의견 수정 저장</button><button class="btn warn" onclick="SS.rpSave(\'draft\')">발송 취소(비공개)</button>' : '<button class="btn" onclick="SS.rpSave(\'draft\')">임시 저장</button><button class="btn pri" onclick="SS.rpSave(\'published\')">학부모·학생에게 발송</button><button class="btn warn" onclick="SS.rpDel()">삭제</button>')
        + '</div><div class="hint" style="margin-top:8px">발송하면 학부모(학원앱)와 학생(독학관리 → 내 기록)이 열람할 수 있고, 학생에게 알림이 갑니다.</div></div></div>';
      h.innerHTML = o; return;
    }
    o += '<div class="card"><div class="h3">새 리포트 만들기 — ' + esc(stu.name) + '</div><div class="row" style="margin-top:8px;gap:6px">'
      + ['weekly', 'monthly', 'summary'].map(function (k) { return '<button class="pill' + (R.kind === k ? ' on' : '') + '" onclick="SS.rpKind(\'' + k + '\')">' + KIND[k] + ' 리포트</button>'; }).join('') + '</div><div class="row" style="margin-top:10px;gap:8px">';
    if (R.kind === 'weekly') o += '<span class="hint">주 시작(월요일)</span><input type="date" id="rp-s" value="' + D.wk + '" style="width:auto">';
    else if (R.kind === 'monthly') o += '<span class="hint">대상 월</span><input type="month" id="rp-m" value="' + D.month + '" style="width:auto">';
    else o += '<span class="hint">기간</span><input type="date" id="rp-s" value="' + D.s + '" style="width:auto"><span>~</span><input type="date" id="rp-e" value="' + D.e + '" style="width:auto">';
    o += '<button class="btn pri" onclick="SS.rpBuild()">리포트 만들기</button></div><div class="hint" style="margin-top:6px">자습·질문·계획 기록을 자동 집계해 초안을 만듭니다. 종합 의견을 쓰고 발송하면 학부모·학생에게 공개됩니다.</div></div>';
    var L = lr.data || [];
    o += '<div class="card"><div class="h3">' + esc(stu.name) + ' 리포트 (' + L.length + ')</div>' + (L.length ? L.map(function (x) { return '<button class="rl" onclick="SS.rpOpen(\'' + x.id + '\')"><span><b>' + KIND[x.kind] + ' 리포트</b><br><span class="hint">' + periodLabel(x) + '</span></span><span class="chip ' + (x.status === 'published' ? 'ok' : 'gr') + '">' + (x.status === 'published' ? '발송됨' : '초안') + '</span></button>'; }).join('') : '<div class="hint" style="margin-top:8px">아직 만든 리포트가 없어요.</div>') + '</div></div>';
    h.innerHTML = o;
  }

  /* 학생: 받은 응원 */
  async function paintCheer() {
    var box = document.getElementById('ss-cheer'); if (!box) return;
    var r = await sbc().from('app_notifications').select('body,created_at').eq('recipient', 'stu').eq('kind', 'selfstudy_cheer').eq('student_id', window._activeStudent.id).order('created_at', { ascending: false }).limit(3);
    var rows = r.data || []; if (!rows.length) { box.innerHTML = ''; return; }
    box.innerHTML = '<div class="card" style="border-color:#f1c85a;background:#fffbea"><div class="h3">💌 부모님의 응원</div>' + rows.map(function (x) { return '<div style="margin-top:8px;font-size:14px">“' + esc(x.body || '') + '” <span class="hint">' + fdt(x.created_at) + '</span></div>'; }).join('') + '</div>';
  }

  /* ----------------------------- 학부모: 실시간 + 응원 + 리포트 ----------------------------- */
  window.openSelfStudyParent = async function (stu) {
    css(); if (!sbc() || !stu) return;
    var ov = document.createElement('div'); ov.className = 'ss-ov'; document.body.appendChild(ov);
    var tab = 'live', timer = null;
    function close() { if (timer) clearInterval(timer); ov.remove(); }
    ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
    var PRESET = ['오늘도 화이팅! 💪', '힘든데 잘하고 있어 ❤️', '끝나고 맛있는 거 먹자 🍗', '물 한 잔 마시고 천천히 하자 😊'];
    async function paintLiveBox() {
      var box = ov.querySelector('#pv-live'); if (!box) return;
      var r = await sbc().rpc('ss_parent_live', { p_student: stu.id });
      if (r.error) { box.innerHTML = '<div class="empty">' + esc(r.error.message || '불러오지 못했습니다.') + '</div>'; ov.querySelector('#pv-cheer') && (ov.querySelector('#pv-cheer').style.display = 'none'); return; }
      var x = r.data || {}, st = x.online ? (STATE[x.cur_state] || STATE.focus) : ['자습 안 함', 'gr'], tot = (x.focus_sec || 0) + (x.distracted_sec || 0) + (x.drowsy_sec || 0) + (x.away_sec || 0), pc = tot ? Math.round(x.focus_sec * 100 / tot) : null;
      var logs = (x.strip || []);
      box.innerHTML = '<div class="row rowb"><div><div style="font-size:18px;font-weight:800">' + esc(x.name || stu.name || '') + ' <span class="hint">' + esc(x.grade || '') + '</span></div><div class="hint">' + hm(new Date()) + ' 기준 · 30초마다 자동 갱신</div></div><span class="chip ' + st[1] + '" style="font-size:13px">' + st[0] + '</span></div>'
        + (x.online ? '<div style="margin-top:6px;font-size:13px;color:#4e5968">지금 자습 ' + Math.round((x.session_sec || 0) / 60) + '분째입니다.</div>' : '<div style="margin-top:6px;font-size:13px;color:#4e5968">지금은 자습 중이 아니에요.</div>')
        + '<div class="kg"><div class="kp"><span>오늘 순공</span><b>' + fmtDur(x.focus_sec || 0) + '</b></div><div class="kp"><span>학습 자세 유지율</span><b style="color:#0B7A6B">' + (pc == null ? '-' : pc + '%') + '</b></div>'
        + '<div class="kp"><span>오늘 할 일</span><b>' + (x.task_total ? x.task_done + ' / ' + x.task_total : '-') + '</b><small>' + (x.task_total ? '완료 / 전체' : '예정된 학습 없음') + '</small></div>'
        + '<div class="kp"><span>이탈·졸음 의심</span><b style="font-size:17px">' + fmtDur((x.distracted_sec || 0) + (x.drowsy_sec || 0)) + '</b></div></div>'
        + '<div class="card"><div class="h3">최근 60분</div>' + stripHTML(logs) + LEGEND + '</div>'
        + '<div class="rp-note">※ 학습 상태는 카메라·자리 신호로 자동 판정하는 참고 지표입니다. 이탈·졸음 의심은 오판일 수 있으니, 걱정되는 경우 학원 선생님께 먼저 확인해 보세요. 영상은 저장되지 않습니다.</div>';
    }
    function paintTab() {
      var body = ov.querySelector('#pv-body'); if (timer) { clearInterval(timer); timer = null; }
      ov.querySelectorAll('.pv-tab').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-t') === tab); });
      if (tab === 'live') {
        body.innerHTML = '<div id="pv-live"><div class="hint">불러오는 중…</div></div><div id="pv-cheer" class="card"><div class="h3">💌 응원 메시지 보내기</div><div class="hint" style="margin-top:2px">자녀의 독학관리 화면에 알림으로 전달돼요. (하루 20건까지)</div><div class="cheer-chips">'
          + PRESET.map(function (t, k) { return '<button class="pill" data-k="' + k + '">' + esc(t) + '</button>'; }).join('') + '</div><div class="row" style="margin-top:10px;gap:8px"><input type="text" id="pv-ci" maxlength="100" placeholder="직접 적어 보내기 (100자 이내)" style="flex:1"><button class="btn pri" id="pv-cs">보내기</button></div></div>';
        paintLiveBox(); timer = setInterval(function () { if (!document.body.contains(ov)) { clearInterval(timer); return; } if (!document.hidden) paintLiveBox(); }, 30000);
        async function send(t) { var rr = await sbc().rpc('ss_parent_cheer', { p_student: stu.id, p_body: t }); if (rr.error) { alert(rr.error.message || '보내지 못했습니다.'); return; } toast('응원을 보냈어요 💌'); ov.querySelector('#pv-ci').value = ''; }
        body.querySelectorAll('.cheer-chips .pill').forEach(function (b) { b.onclick = function () { send(PRESET[+b.getAttribute('data-k')]); }; });
        body.querySelector('#pv-cs').onclick = function () { var t = (body.querySelector('#pv-ci').value || '').trim(); if (!t) { toast('응원 메시지를 적어 주세요'); return; } send(t); };
      } else {
        body.innerHTML = '<div class="hint">불러오는 중…</div>';
        sbc().from('selfstudy_reports').select('*').eq('student_id', stu.id).order('period_end', { ascending: false }).limit(50).then(function (rr) {
          var L = rr.data || []; S.repCache = {}; L.forEach(function (x) { S.repCache[x.id] = x; });
          body.innerHTML = L.length ? L.map(function (x) { return '<button class="rl" data-id="' + x.id + '"><span><b>' + KIND[x.kind] + ' 학습 리포트</b><br><span class="hint">' + periodLabel(x) + '</span></span><span class="chip ok">' + (x.published_at ? fdt(x.published_at) + ' 발송' : '보기') + '</span></button>'; }).join('') : '<div class="empty">아직 발송된 리포트가 없어요.<br><span class="hint">선생님이 주간·월간·종합 리포트를 발송하면 여기에 나타나요.</span></div>';
          body.querySelectorAll('.rl').forEach(function (b) { b.onclick = function () { showReportOverlay(S.repCache[b.getAttribute('data-id')], stu.name); }; });
        });
      }
    }
    ov.innerHTML = '<div class="box wide ss"><div class="row rowb"><h3 style="margin:0">📚 독학관리 · ' + esc(stu.name || '') + '</h3><button class="btn" id="pv-x">닫기</button></div>'
      + '<div class="tabs" style="margin-top:10px"><button class="tab pv-tab on" data-t="live">실시간 현황</button><button class="tab pv-tab" data-t="rep">학습 리포트</button></div><div id="pv-body"></div></div>';
    ov.querySelector('#pv-x').onclick = close;
    ov.querySelectorAll('.pv-tab').forEach(function (b) { b.onclick = function () { tab = b.getAttribute('data-t'); paintTab(); }; });
    paintTab();
  };

  /* ----------------------------- 마운트 ----------------------------- */
  window.SS = SS;
  window.mountSelfStudy = function (host) {
    if (!host) return; css(); S.host = host; S.busy = false; S.selQ = null; S.tab = isStu() ? 'study' : 'ask'; S.stTab = 'live'; stopLive(); studyStopTimers(); S.mode = 'text'; resetComposer();
    if (!sbc()) { host.innerHTML = '<div class="ss"><div class="empty">DB 연결 전입니다. 새로고침 해주세요.</div></div>'; return; }
    host.innerHTML = '<div class="ss"><div class="hint" style="padding:14px">불러오는 중…</div></div>'; render();
  };
})();
