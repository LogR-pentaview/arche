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
  var ATTL = { present: ['출석', 'ok'], late: ['지각', 'no'], early: ['조퇴', 'gr'], absent: ['결석', 'no'] };
  function attChip(st, src) { var a = ATTL[st]; return a ? '<span class="chip ' + a[1] + '">' + a[0] + (src === 'manual' ? ' · 선생님 확인' : '') + '</span>' : '<span class="chip gr">출석 미확인</span>'; }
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
  function qChip(q, staff) {
    if (q.status === 'open') return ['답변 대기', 'no'];
    if (q.status === 'answered') return [staff ? '이해 확인 중' : '답변 도착 · 이해 확인', 'bl'];
    return [q.resolved_by === 'student' ? '해결 완료 (이해 확인)' : '해결 완료', 'ok'];
  }
  function qChipH(q, staff) { var c = qChip(q, staff); return '<span class="chip ' + c[1] + '">' + c[0] + '</span>'; }
  function csvCell(v) { if (v == null) return ''; v = String(v); return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  function downloadCSV(name, head, rows) {
    var txt = '\ufeff' + [head].concat(rows).map(function (r) { return r.map(csvCell).join(','); }).join('\r\n');
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'text/csv;charset=utf-8' })); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function mins(sec) { return Math.round((sec || 0) / 60); }
  function kstHM(t) { var x = new Date(new Date(t).getTime() + 9 * 3600 * 1000); return pad(x.getUTCHours()) + ':' + pad(x.getUTCMinutes()); }
  function kstNowHMS() { var x = new Date(Date.now() + 9 * 3600 * 1000); return pad(x.getUTCHours()) + ':' + pad(x.getUTCMinutes()) + ':' + pad(x.getUTCSeconds()); }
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
      '.ss .an-kg{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-top:12px}',
      '.ss .tk{display:flex;gap:10px;align-items:center;background:#f7f9fb;border-radius:10px;padding:10px 12px;margin-top:8px}.ss .tk.done{color:#8b95a1;text-decoration:line-through}.ss .tk input{width:20px;height:20px;accent-color:#0B7A6B}',
      '.ss .mn{display:flex;gap:10px;align-items:center;border:1.5px solid #e5e8eb;background:#fff;border-radius:12px;padding:8px 10px;margin-top:8px;width:100%;text-align:left}.ss .mn.on{border-color:#0B7A6B;background:#f4fbf9}.ss .mn img{width:56px;height:56px;border-radius:10px;object-fit:cover;background:#eef0f3;flex:none}',
      '.ss .dr{border:1.5px dashed #f1c85a;background:#fffbea;border-radius:12px;padding:12px;margin-top:10px}.ss .dr textarea{background:#fff}',
      '.ss .fb{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px}.ss .fb input[type=date],.ss .fb input[type=search],.ss .fb select{width:auto;border:1px solid #e5e8eb;border-radius:8px;padding:6px 9px;font:inherit;font-size:13px;background:#fff}',
      '.ss .sbar{display:flex;height:14px;border-radius:99px;overflow:hidden;background:#e9ecef;margin-top:6px}.ss .sbar i{display:block;height:100%}',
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
    o += '<div class="tabs">' + tb('study', S.tab === 'study', '홈') + tb('plan', S.tab === 'plan', '학습 계획') + tb('ask', inQ, '질문하기' + (S.qs.filter(function (q) { return q.status === 'answered'; }).length ? ' ●' : '')) + tb('rec', S.tab === 'rec', '내 기록') + tb('meal', S.tab === 'meal', '식사신청') + '</div>';
    if (S.tab === 'plan') { h.innerHTML = o + '<div id="ss-plan"></div></div>'; mountPlan(document.getElementById('ss-plan')); return; }
    if (S.tab === 'study') { h.innerHTML = o + '<div id="ss-nudge"></div><div id="ss-kpi"></div><div id="ss-study"></div><div id="ss-tasks"></div><div id="ss-ans"></div><div id="ss-cheer"></div></div>'; await studyInit(); return; }
    if (S.tab === 'meal') { h.innerHTML = o + '<div id="ss-meal"></div></div>'; await paintMeal(); return; }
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
      return '<div class="q' + (q.id === S.selQ ? ' on' : '') + '" onclick="SS.openQ(\'' + q.id + '\')"><div class="row rowb"><b>[' + esc(q.subject) + '] ' + esc(q.title || '(제목 없음)') + '</b>' + qChipH(q, false) + '</div><div class="hint">' + fdt(q.created_at) + '</div></div>';
    }).join('') : '<div class="empty">아직 질문이 없어요.</div>');
    if (sel) {
      var msgs = S.msgs; o += '<div class="card"><div class="h3">[' + esc(sel.subject) + '] ' + esc(sel.title || '') + '</div><div style="margin-top:8px;white-space:pre-wrap">' + esc(sel.body || '') + '</div>' + await attHTML(sel.attachments) + await threadHTML(msgs);
      if (sel.status === 'answered') o += '<div class="alert" style="background:#f4fbf9;border-color:#bfe3dc;color:#0b5f54"><b>답변을 확인했나요?</b> 이해했다면 [해결 완료]를 눌러 주세요. 더 궁금하면 아래에 <b>추가 질문</b>을 보내면 선생님께 다시 전달돼요.<div style="margin-top:8px"><button class="btn pri sm" onclick="SS.resolve(\'' + sel.id + '\')">✅ 이해했어요 (해결 완료)</button></div></div>';
      if (sel.status === 'closed') o += '<div class="hint" style="margin-top:10px">' + (sel.resolved_by === 'student' ? '이해 확인으로 해결 완료된 질문이에요.' : '선생님이 종결한 질문이에요.') + '</div>';
      if (sel.status !== 'closed') o += '<div style="margin-top:10px">' + composer('ss-comp', sel.status === 'answered' ? '추가로 궁금한 점이 있으면 적어주세요 (추가 질문)' : '추가로 궁금한 점') + '<div class="row" style="margin-top:8px;justify-content:flex-end"><button class="btn pri" id="ss-send" onclick="SS.reply()">보내기</button></div></div>';
      o += '</div>';
    }
    o += '</div></div></div>'; h.innerHTML = o; if (sel && sel.status !== 'closed') setupComposer();
  }

  /* ----------------------------- 감독자 화면 ----------------------------- */
  var SO = { open: 0, seen: null, timer: null };
  function staffTabs(act) {
    function t(k, lab) { return '<button class="tab' + (act === k ? ' on' : '') + '" onclick="SS.stTab(\'' + k + '\')">' + lab + '</button>'; }
    return '<div class="tabs">' + t('live', '실시간 자습 현황') + t('ask', '질문·답변' + (SO.open ? ' <span style="background:#e03131;color:#fff;border-radius:99px;padding:1px 7px;font-size:11px;font-weight:800">' + SO.open + '</span>' : '')) + t('qa', '질문 조회') + t('plan', '학습 스케줄러') + t('meal', '식사') + t('exp', '일일 집계') + t('ana', '학생 분석 지도') + t('brief', '리포트')
      + (isAdmin() ? '<button class="btn sm pri" style="margin-left:auto" onclick="SS.addPart()">+ 참여 학생 지정</button>' : '') + '</div>';
  }
  /* ----------------------------- 학생 분석 지도 (감독자) ----------------------------- */
  var AN_DOW = ['', '월', '화', '수', '목', '금', '토', '일'];
  function anFlags(m, qOpen) {
    // 목록용 요약 신호 — 자세한 지도 포인트는 anPoints(상세)
    var f = [], tot = m.total_sec || 0, days = m.days || 14, p = m.plan || {}, q = m.q || {}, pv = m.prev || {};
    if (m.days_studied < 3 && tot < 3600) { return { warn: 0, note: '기록이 아직 적어요', lv: 'gr' }; }
    if (m.days_studied / days < 0.35) f.push('자습 빈도 낮음');
    if (m.hold_pct != null && m.hold_pct < 60) f.push('자세 유지율 낮음');
    if (m.hold_pct != null && pv.hold_pct != null && pv.hold_pct - m.hold_pct >= 10) f.push('유지율 하락');
    if (tot && m.drowsy_sec / tot >= 0.12) f.push('졸음 의심 많음');
    if (tot && (m.away_sec + m.distracted_sec) / tot >= 0.3) f.push('이탈·자리비움 많음');
    if (p.total >= 5 && p.rate != null && p.rate < 60) f.push('계획 달성 낮음');
    if ((p.late || 0) >= 3) f.push('밀린 계획 ' + p.late + '개');
    if (qOpen > 0) f.push('답변 대기 ' + qOpen + '건');
    return { warn: f.length, list: f, lv: f.length >= 3 ? 'bad' : f.length ? 'warn' : 'ok' };
  }
  function anPoints(ins) {
    var m = ins.m || {}, tot = m.total_sec || 0, days = ins.days, p = m.plan || {}, q = m.q || {}, pv = m.prev || {}, P = [];
    function add(lv, t, ev, act) { P.push({ lv: lv, t: t, ev: ev, act: act }); }
    if (m.days_studied < 3 && tot < 3600) { add('info', '아직 분석할 기록이 적어요', '최근 ' + days + '일 중 자습 ' + m.days_studied + '일 · ' + fmtDur(tot), '자습 기록이 쌓이면(2주 이상) 더 정확해집니다. 지금은 자습 습관 만들기에 집중해 주세요.'); return P; }
    var ratio = m.days_studied / days;
    if (ratio < 0.35) add('warn', '자습 빈도가 낮아요', '최근 ' + days + '일 중 ' + m.days_studied + '일만 자습 (' + Math.round(ratio * 100) + '%)', '고정 자습 요일·시간을 학생과 정하고, 학습 스케줄러에 먼저 넣어 보세요.');
    else if (ratio >= 0.7) add('good', '꾸준히 자습하고 있어요', '최근 ' + days + '일 중 ' + m.days_studied + '일 자습 (' + Math.round(ratio * 100) + '%)', '꾸준함을 칭찬해 주고, 하루 목표를 조금씩 올려 보세요.');
    var h = m.hold_pct;
    if (h != null) {
      if (h < 60) add('warn', '학습 자세 유지율이 낮아요', '유지율 ' + h + '%' + (pv.hold_pct != null ? ' (직전 기간 ' + pv.hold_pct + '%)' : ''), '면담으로 원인(과제 난이도·피로·환경)을 먼저 확인하세요. 한 번에 길게보다 25~30분 단위로 나눠 시작하는 방법이 있습니다.');
      else if (h >= 80) add('good', '자세 유지가 안정적이에요', '유지율 ' + h + '%', '난도 있는 과제를 한 단계 올려 볼 수 있어요.');
      if (pv.hold_pct != null && pv.hold_pct - h >= 10) add('warn', '직전 기간보다 유지율이 떨어졌어요', pv.hold_pct + '% → ' + h + '% (' + (pv.hold_pct - h) + '%p 하락)', '시험·수면·컨디션 변화가 있었는지 학생에게 먼저 물어보세요.');
      else if (h - (pv.hold_pct == null ? h : pv.hold_pct) >= 10) add('good', '직전 기간보다 유지율이 올랐어요', pv.hold_pct + '% → ' + h + '%', '무엇이 도움이 됐는지 학생에게 물어 기록해 두세요.');
    }
    var hr = ins.hour || [];
    if (tot && m.drowsy_sec / tot >= 0.12) {
      var pk = hr.slice().sort(function (a, b) { return b.dr - a.dr; })[0];
      add('warn', '졸음 의심이 많아요', '전체의 ' + Math.round(m.drowsy_sec * 100 / tot) + '% (' + fmtDur(m.drowsy_sec) + ')' + (pk && pk.dr ? ' · 가장 많은 시간대 ' + pk.h + '시대' : ''), (pk && pk.dr ? pk.h + '시대에는 암기·정리처럼 가벼운 과목을 두고, ' : '') + '쉬는 시간·스트레칭을 넣어 보세요. 수면 시간은 학부모와 확인이 필요할 수 있어요.');
    }
    if (tot && (m.away_sec + m.distracted_sec) / tot >= 0.3) {
      var pk2 = hr.slice().sort(function (a, b) { return (b.aw + b.di) - (a.aw + a.di); })[0];
      add('warn', '이탈·자리 비움이 많아요', '전체의 ' + Math.round((m.away_sec + m.distracted_sec) * 100 / tot) + '%' + (pk2 && (pk2.aw + pk2.di) ? ' · 가장 많은 시간대 ' + pk2.h + '시대' : ''), '카메라 판독은 오판일 수 있으니 학생에게 먼저 확인하세요. 쉬는 시간을 계획에 포함해 “정식 휴식”으로 만들면 줄어드는 경우가 많습니다.');
    }
    var good = hr.filter(function (x) { return x.t >= 1800; }).map(function (x) { return { h: x.h, r: x.f / x.t, t: x.t }; });
    if (good.length >= 2) {
      good.sort(function (a, b) { return b.r - a.r; });
      var b = good[0], w = good[good.length - 1];
      if (b.r - w.r >= 0.15) add('info', '집중이 잘 되는 시간대가 있어요', b.h + '시대 유지율 ' + Math.round(b.r * 100) + '% · ' + w.h + '시대 ' + Math.round(w.r * 100) + '%', b.h + '시대에 어려운 과목·새 개념을, ' + w.h + '시대에는 복습·정리를 배치해 보세요.');
    }
    var dw = (ins.dow || []).filter(function (x) { return x.t >= 3600 && x.n >= 2; }).map(function (x) { return { d: x.dow, r: x.f / x.t }; });
    if (dw.length >= 3) { dw.sort(function (a, b) { return a.r - b.r; }); if (dw[dw.length - 1].r - dw[0].r >= 0.2) add('info', AN_DOW[dw[0].d] + '요일 유지율이 가장 낮아요', AN_DOW[dw[0].d] + ' ' + Math.round(dw[0].r * 100) + '% · ' + AN_DOW[dw[dw.length - 1].d] + ' ' + Math.round(dw[dw.length - 1].r * 100) + '%', AN_DOW[dw[0].d] + '요일은 학교·학원 일정으로 피곤한지 확인하고 분량을 줄여 보세요.'); }
    if (p.total >= 5) {
      if (p.rate != null && p.rate < 60) add('warn', '계획 달성률이 낮아요', '달성 ' + p.rate + '% (' + p.done + '/' + p.total + '개)' + (pv.rate != null ? ' · 직전 ' + pv.rate + '%' : ''), '계획이 너무 빡빡하지 않은지 점검하고, 하루 할 일 수를 줄여 “완료 경험”부터 쌓아 보세요.');
      else if (p.rate != null && p.rate >= 85) add('good', '계획을 잘 지키고 있어요', '달성 ' + p.rate + '% (' + p.done + '/' + p.total + '개)', '다음 주 계획의 양이나 난도를 조금 올려 볼 수 있어요.');
      if ((p.late || 0) >= 3) add('warn', '밀린 계획이 쌓이고 있어요', '기한이 지난 미완료 ' + p.late + '개', '밀린 것 중 꼭 필요한 것만 남기고 정리(삭제·이월)하도록 도와주세요.');
      var low = Object.keys(p.by_subject || {}).map(function (k) { var v = p.by_subject[k]; return { k: k, t: v.total, r: v.total ? v.done / v.total : 1 }; }).filter(function (x) { return x.t >= 3 && x.r < 0.5; }).sort(function (a, b) { return a.r - b.r; })[0];
      if (low) add('info', low.k + ' 계획 달성이 낮아요', low.k + ' ' + Math.round(low.r * 100) + '% (' + low.t + '개 중)', '이 과목이 부담스럽거나 분량이 큰지 물어보고, 쉬운 단위로 쪼개 보세요.');
    }
    var qs = Object.keys(q.by_subject || {}).map(function (k) { return { k: k, c: q.by_subject[k] }; }).sort(function (a, b) { return b.c - a.c; });
    if (ins.q_open > 0) add('warn', '답변 대기 질문이 있어요', '아직 답변하지 못한 질문 ' + ins.q_open + '건', '질문·답변 탭에서 먼저 답해 주세요. 답변 속도가 학생의 질문 습관에 영향을 줍니다.');
    if (q.total >= 3 && qs[0] && qs[0].c / q.total >= 0.4) add('info', qs[0].k + ' 질문이 몰려 있어요', qs[0].k + ' ' + qs[0].c + '건 / 전체 ' + q.total + '건', '반복되는 개념이 있는지 질문 목록을 살피고, 짧은 보충 설명이나 개념 정리 과제를 내 보세요.');
    if ((q.total || 0) === 0 && m.days_studied >= 5 && h != null && h < 70) add('info', '질문이 거의 없어요', '최근 ' + days + '일 질문 0건 · 유지율 ' + h + '%', '막혀도 그냥 넘기고 있을 수 있어요. “오늘 막힌 것 하나”를 질문으로 남기게 해 보세요.');
    if (q.avg_answer_min >= 720) add('info', '질문 답변이 오래 걸렸어요', '평균 ' + Math.round(q.avg_answer_min / 60) + '시간', '질문 확인 시간을 하루 1~2회로 정해 두면 학생 기다림이 줄어듭니다.');
    var order = { warn: 0, info: 1, good: 2 }; P.sort(function (a, b) { return order[a.lv] - order[b.lv]; });
    return P;
  }
  async function renderAnalysis() {
    var h = S.host, A = S.an = S.an || { sid: null, days: 28 };
    if (!A.sid) {
      var r = await sbc().rpc('ss_insight_overview', { p_days: 14 });
      if (r.error) { h.innerHTML = '<div class="ss">' + staffTabs('ana') + '<div class="empty">불러오지 못했습니다: ' + esc(r.error.message) + '</div></div>'; return; }
      var rows = ((r.data && r.data.rows) || []).map(function (x) { x.fl = anFlags(x.m || {}, x.q_open || 0); return x; });
      rows.sort(function (a, b) { return (b.fl.warn || 0) - (a.fl.warn || 0); }); S.anNames = {}; rows.forEach(function (x) { S.anNames[x.student_id] = x.name; });
      var o = '<div class="ss">' + staffTabs('ana') + '<div class="card"><div class="h3">학생별 지도 우선순위</div><div class="hint" style="margin-top:4px">최근 14일 자습·질문·계획 기록 기준 · 주의 신호가 많은 학생이 위에 보입니다. 카메라 판독은 참고 지표이며 오판일 수 있으니, 지도 전에 학생에게 먼저 확인해 주세요.</div></div>';
      if (!rows.length) o += '<div class="empty">참여 학생이 없습니다.</div>';
      rows.forEach(function (x) {
        var m = x.m || {}, fl = x.fl, chip = fl.lv === 'bad' ? '<span class="chip" style="background:#ffe3e3;color:#c92a2a">주의 ' + fl.warn + '</span>' : fl.lv === 'warn' ? '<span class="chip" style="background:#fff3bf;color:#a86400">확인 ' + fl.warn + '</span>' : fl.lv === 'ok' ? '<span class="chip ok">양호</span>' : '<span class="chip gr">기록 적음</span>';
        o += '<button class="rl" onclick="SS.anOpen(\'' + x.student_id + '\')" style="display:block;width:100%;text-align:left"><div class="row rowb"><b>' + esc(x.name) + ' <small style="color:#8b95a1;font-weight:600">' + esc(x.grade || '') + '</small></b>' + chip + '</div>'
          + '<div class="hint" style="margin-top:6px">순공 ' + fmtDur(m.focus_sec || 0) + ' · 자습 ' + (m.days_studied || 0) + '일 · 유지율 ' + (m.hold_pct == null ? '-' : m.hold_pct + '%') + ' · 계획 ' + ((m.plan && m.plan.rate != null) ? m.plan.rate + '%' : '-') + ' · 질문 ' + ((m.q && m.q.total) || 0) + '건</div>'
          + (fl.list && fl.list.length ? '<div style="margin-top:6px;font-size:12px;color:#a86400">⚠ ' + fl.list.map(esc).join(' · ') + '</div>' : (fl.note ? '<div class="hint" style="margin-top:6px">' + esc(fl.note) + '</div>' : ''))
          + '<div class="hint" style="margin-top:4px">지도 메모 ' + (x.notes || 0) + '건' + (x.last_note ? ' · 최근 ' + fdt(x.last_note) : '') + '</div></button>';
      });
      h.innerHTML = o + '</div>'; return;
    }
    var rr = await sbc().rpc('ss_insight', { p_student: A.sid, p_days: A.days });
    if (rr.error) { h.innerHTML = '<div class="ss">' + staffTabs('ana') + '<div class="empty">불러오지 못했습니다: ' + esc(rr.error.message) + '<br><button class="btn sm" onclick="SS.anBack()">‹ 목록</button></div></div>'; return; }
    var ins = rr.data, m = ins.m || {}, p = m.plan || {}, q = m.q || {}, pv = m.prev || {}, tot = m.total_sec || 0; S.anIns = ins;
    var nm = A.name || '';
    var o2 = '<div class="ss">' + staffTabs('ana') + '<div class="row rowb" style="margin-top:12px"><button class="btn sm" onclick="SS.anBack()">‹ 목록</button><div class="row" style="gap:6px"><span class="hint">분석 기간</span>' + [14, 28, 60].map(function (d) { return '<button class="pill' + (A.days === d ? ' on' : '') + '" onclick="SS.anDays(' + d + ')">' + d + '일</button>'; }).join('') + '</div></div>';
    o2 += '<div class="card"><div class="h3">' + esc(nm) + ' · 학습 지도 분석</div><div class="hint" style="margin-top:4px">' + ins.start + ' ~ ' + ins.end + ' (' + ins.days + '일) · 참고 지표(카메라 판독은 오판일 수 있음)</div>'
      + '<div class="an-kg">'
      + '<div class="kp"><span>순공 시간</span><b>' + fmtDur(m.focus_sec || 0) + '</b><small>하루 평균 ' + fmtDur(m.avg_focus_per_day_sec || 0) + '</small></div>'
      + '<div class="kp"><span>자습한 날</span><b>' + (m.days_studied || 0) + ' / ' + ins.days + '일</b></div>'
      + '<div class="kp"><span>학습 자세 유지율</span><b style="color:#0B7A6B">' + (m.hold_pct == null ? '-' : m.hold_pct + '%') + '</b>' + (pv.hold_pct != null ? '<small>직전 ' + pv.hold_pct + '%</small>' : '') + '</div>'
      + '<div class="kp"><span>계획 달성률</span><b style="color:#1b64da">' + (p.rate == null ? '-' : p.rate + '%') + '</b>' + (p.total ? '<small>' + p.done + '/' + p.total + '개</small>' : '') + '</div>'
      + '<div class="kp"><span>질문</span><b>' + (q.total || 0) + '건</b><small>답변 대기 ' + (ins.q_open || 0) + '건</small></div></div></div>';
    var pts = anPoints(ins), LV = { warn: ['#fff3bf', '#a86400', '확인 필요'], info: ['#e7f5ff', '#1864ab', '참고'], good: ['#e6fcf5', '#0b7a6b', '잘하고 있어요'] };
    o2 += '<div class="card"><div class="h3">자동 지도 포인트</div><div class="hint" style="margin-top:4px">기록에서 규칙으로 뽑은 제안입니다. 학생 면담 후 선생님이 판단해 주세요.</div>';
    o2 += pts.length ? pts.map(function (x) { var c = LV[x.lv]; return '<div style="border:1px solid #e5e8eb;border-left:4px solid ' + c[1] + ';border-radius:10px;padding:10px 12px;margin-top:8px"><div class="row" style="gap:8px"><span class="chip" style="background:' + c[0] + ';color:' + c[1] + '">' + c[2] + '</span><b style="font-size:14px">' + esc(x.t) + '</b></div><div class="hint" style="margin-top:4px">근거 · ' + esc(x.ev) + '</div><div style="margin-top:4px;font-size:13px">➜ ' + esc(x.act) + '</div></div>'; }).join('') : '<div class="hint" style="margin-top:8px">특이사항이 없습니다.</div>';
    o2 += '</div>';
    // 시간대별
    var hrs = (ins.hour || []).filter(function (x) { return x.t > 0; }), mxT = 1; hrs.forEach(function (x) { if (x.t > mxT) mxT = x.t; });
    o2 += '<div class="card"><div class="h3">시간대별 학습 상태</div>' + (hrs.length ? '<div class="hint" style="margin:4px 0 8px">막대 길이 = 그 시간대 자습량 · 색 = 상태 비율</div>' + hrs.map(function (x) {
      function w(v) { return (v * 100 / mxT).toFixed(1) + '%'; }
      return '<div class="row" style="gap:8px;margin-top:5px;flex-wrap:nowrap"><span style="width:38px;font-size:12px;color:#4e5968">' + x.h + '시</span><div style="flex:1;display:flex;height:14px;background:#f1f3f5;border-radius:6px;overflow:hidden"><i style="width:' + w(x.f) + ';background:#0B7A6B"></i><i style="width:' + w(x.di) + ';background:#e6a700"></i><i style="width:' + w(x.dr) + ';background:#e0561f"></i><i style="width:' + w(x.aw) + ';background:#adb5bd"></i></div><span style="width:78px;font-size:11.5px;color:#8b95a1;text-align:right">' + fmtDur(x.t) + ' · ' + Math.round(x.f * 100 / x.t) + '%</span></div>';
    }).join('') + LEGEND : '<div class="hint" style="margin-top:8px">자습 기록이 없습니다.</div>') + '</div>';
    // 요일별
    var dw = ins.dow || [];
    if (dw.some(function (x) { return x.t > 0; })) {
      var mxD = 1; dw.forEach(function (x) { if (x.t > mxD) mxD = x.t; });
      o2 += '<div class="card"><div class="h3">요일별 자습</div><div class="bars" style="margin-top:8px">' + [1, 2, 3, 4, 5, 6, 7].map(function (d) { var x = dw.filter(function (y) { return y.dow === d; })[0] || { f: 0, t: 0, n: 0 }; return '<div class="' + (x.f ? '' : 'z') + '" style="height:' + Math.max(2, Math.round(x.f * 100 / mxD)) + '%" title="' + AN_DOW[d] + ' · 순공 ' + fmtDur(x.f) + (x.t ? ' · 유지율 ' + Math.round(x.f * 100 / x.t) + '%' : '') + '"></div>'; }).join('') + '</div><div class="blab">' + [1, 2, 3, 4, 5, 6, 7].map(function (d) { return '<span>' + AN_DOW[d] + '</span>'; }).join('') + '</div></div>';
    }
    // 질문 패턴
    var qsub = Object.keys(q.by_subject || {}).map(function (k) { return { k: k, c: q.by_subject[k] }; }).sort(function (a, b) { return b.c - a.c; });
    o2 += '<div class="card"><div class="h3">질문 패턴</div>';
    if (qsub.length) { var mq = qsub[0].c; o2 += '<div style="margin-top:8px">' + qsub.map(function (x) { return '<div class="row" style="gap:8px;flex-wrap:nowrap;margin-top:4px"><span style="width:56px;font-size:12.5px">' + esc(x.k) + '</span><div style="flex:1;background:#f1f3f5;border-radius:6px;height:12px"><i style="display:block;height:100%;width:' + (x.c * 100 / mq) + '%;background:#1b64da;border-radius:6px"></i></div><span style="width:34px;text-align:right;font-size:12px">' + x.c + '건</span></div>'; }).join('') + '</div>'; } else o2 += '<div class="hint" style="margin-top:8px">이 기간 질문이 없습니다.</div>';
    if ((ins.qrecent || []).length) o2 += '<div style="margin-top:10px;font-size:12px;color:#4e5968;font-weight:700">최근 질문</div>' + ins.qrecent.map(function (x) { return '<div class="hint" style="margin-top:3px;color:#4e5968">· [' + esc(x.subject) + '] ' + esc(x.title || '(제목 없음)') + ' <span style="color:#8b95a1">' + fdt(x.at) + (x.answered ? '' : ' · <b style="color:#e8590c">답변 대기</b>') + '</span></div>'; }).join('');
    o2 += '</div>';
    // 계획 과목별
    var psub = Object.keys(p.by_subject || {});
    if (psub.length) o2 += '<div class="card"><div class="h3">과목별 계획 달성</div>' + psub.map(function (k) { var v = p.by_subject[k], r = v.total ? Math.round(v.done * 100 / v.total) : 0; return '<div class="row" style="gap:8px;flex-wrap:nowrap;margin-top:6px"><span style="width:56px;font-size:12.5px">' + esc(k) + '</span><div style="flex:1;background:#f1f3f5;border-radius:6px;height:12px"><i style="display:block;height:100%;width:' + r + '%;background:' + (r < 50 ? '#e8590c' : '#12a150') + ';border-radius:6px"></i></div><span style="width:86px;text-align:right;font-size:12px">' + r + '% (' + v.done + '/' + v.total + ')</span></div>'; }).join('') + '</div>';
    if ((m.reflections || []).length) o2 += '<div class="card"><div class="h3">학생 소감 (최근)</div>' + m.reflections.map(function (x) { return '<div style="margin-top:8px;font-size:13px"><b>[' + esc(x.subject) + '] ' + esc(x.title || '') + '</b><div class="hint" style="color:#4e5968;margin-top:2px">“' + esc(x.text || '') + '”</div></div>'; }).join('') + '</div>';
    // 지도 메모
    o2 += '<div class="card"><div class="h3">지도 메모</div><div class="hint" style="margin-top:4px">면담·지도 내용을 남겨 두세요. 선생님들만 볼 수 있고, 학생·학부모에게는 공개되지 않습니다.</div>'
      + '<textarea id="an-note" rows="3" maxlength="1000" style="width:100%;margin-top:8px;border:1px solid #e5e8eb;border-radius:10px;padding:10px;font:inherit;font-size:13px" placeholder="예) 수학 오답노트를 시작하기로 함 / 화요일 졸음 — 수면 시간 확인 필요"></textarea>'
      + '<div class="row" style="justify-content:flex-end;margin-top:8px"><button class="btn pri sm" onclick="SS.anNoteAdd()">메모 저장</button></div>'
      + (ins.notes || []).map(function (n) { return '<div style="border-top:1px solid #f1f3f5;margin-top:10px;padding-top:8px"><div class="row rowb"><span class="hint">' + fdt(n.at) + '</span>' + (n.mine ? '<button class="btn sm" onclick="SS.anNoteDel(\'' + n.id + '\')">삭제</button>' : '') + '</div><div style="font-size:13px;white-space:pre-wrap;margin-top:3px">' + esc(n.body) + '</div></div>'; }).join('')
      + '</div></div>';
    h.innerHTML = o2;
  }
  async function renderStaff() {
    var h = S.host; if (!S.stTab) S.stTab = 'live';
    if (S.stTab !== 'live') stopLive();
    if (S.stTab === 'plan') { h.innerHTML = '<div class="ss">' + staffTabs('plan') + '<div id="ss-plan"></div></div>'; mountPlan(document.getElementById('ss-plan')); return; }
    if (S.stTab === 'brief') { await renderReports(); return; }
    if (S.stTab === 'qa') { await renderQA(); return; }
    if (S.stTab === 'meal') { await renderMeal(); return; }
    if (S.stTab === 'exp') { renderExport(); return; }
    if (S.stTab === 'ana') { await renderAnalysis(); return; }
    if (S.stTab === 'live') { h.innerHTML = '<div class="ss">' + staffTabs('live') + '<div id="ss-live"></div></div>'; startLive(); return; }
    var pr = await sbc().from('selfstudy_participants').select('*, students(id,name,grade,school,withdraw_date)').order('created_at');
    if (pr.error) { h.innerHTML = '<div class="ss"><div class="empty">불러오지 못했습니다: ' + esc(pr.error.message) + '</div></div>'; return; }
    S.parts = (pr.data || []).filter(function (p) { return p.students; });
    var ids = S.parts.map(function (p) { return p.student_id; });
    var cr = await sbc().from('selfstudy_consents').select('participant_id,kind'); S.cons = {};
    (cr.data || []).forEach(function (c) { (S.cons[c.participant_id] = S.cons[c.participant_id] || {})[c.kind] = 1; });
    S.hasParent = {}; if (ids.length) { var pa = await sbc().from('parent_accounts').select('student_id').in('student_id', ids); (pa.data || []).forEach(function (x) { S.hasParent[x.student_id] = 1; }); }
    var qr = await sbc().from('selfstudy_questions').select('*').order('created_at', { ascending: false }).limit(500); S.qs = qr.data || [];
    var stq = await sbc().from('selfstudy_settings').select('ai_draft').eq('academy_id', window._acadId).limit(1); S.aiOn = !!(stq.data && stq.data[0] && stq.data[0].ai_draft);
    var dq = await sbc().from('selfstudy_answer_drafts').select('*').eq('status', 'draft').order('created_at'); S.drafts = dq.error ? [] : (dq.data || []);
    if (S.pendStu) { var pps = S.parts.filter(function (x) { return x.student_id === S.pendStu; })[0]; if (pps) S.selPart = pps.id; S.pendStu = null; }
    var cd = await sbc().rpc('sp_mentor_candidates'); S.cands = cd.data || [];
    if (!S.selPart || !S.parts.some(function (p) { return p.id === S.selPart; })) S.selPart = S.parts[0] ? S.parts[0].id : null;
    var part = S.parts.filter(function (p) { return p.id === S.selPart; })[0];
    var o = '<div class="ss">' + staffTabs('ask') + '<div class="hint" style="font-weight:800;letter-spacing:1px;color:#1b64da">SELF STUDY · SUPERVISOR</div><div style="font-size:22px;font-weight:800;margin:2px 0 4px">독학 관리 — 질문·답변</div>'
      + '<div class="row rowb"><div style="color:#4e5968;font-size:13px">참여 학생의 질문에 답변하고, 과목별 질문 현황을 확인합니다.</div><div class="row"><button class="btn sm" onclick="SS.reload()">↻ 새로고침</button></div></div>';
    if (isAdmin()) o += '<div class="card"><label class="row" style="gap:8px;cursor:pointer"><input type="checkbox" ' + (S.aiOn ? 'checked ' : '') + 'onchange="SS.aiSet(this.checked)" style="width:18px;height:18px"><span><b>AI 예상답변 자동 생성</b> <span class="hint">· 학생 질문이 오면 AI가 답변 초안을 만들어 [검수 대기]에 넣어요. 선생님이 승인해야 학생에게 전달됩니다.</span></span></label><div class="hint" style="margin-top:6px">켜면 질문 내용(글·첨부 이미지)이 AI(Google Gemini)로 전달되어 처리됩니다. 학생 이름은 전달하지 않아요. 학부모 동의 안내 문구에 반영한 뒤 사용을 권장합니다.</div></div>';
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
        + (isAdmin() ? '<button class="btn sm" onclick="SS.endPart(\'' + part.id + '\')">명단 제외(참여 종료)</button>' : '') + '</div></div>'
        + (!k2.guardian && !S.hasParent[part.student_id] ? '<div class="alert w">이 학생은 <b>학부모 계정이 없습니다.</b> 보호자 동의를 받으려면 학부모 계정을 먼저 만들어 주세요.</div>' : '')
        + (wd ? '<div class="alert w">퇴원일 ' + esc(wd) + ' · 권장 파기일 <b>' + purgeDate(wd) + '</b>' + (isAdmin() ? ' — 아래 [파기 관리]에서 직접 파기합니다.' : ' — 원장·매니저가 파기합니다. 필요한 자료는 그 전에 보관하세요.') + '</div>' : '') + '</div>';
      if (!ready2) o += '<div class="alert w">보호자·학생 동의가 모두 완료되어야 질문 기능이 열립니다.</div>';
      var mine = S.qs.filter(function (q) { return q.student_id === part.student_id; }), cnt = {};
      mine.forEach(function (q) { cnt[q.subject] = (cnt[q.subject] || 0) + 1; });
      o += '<div class="card"><div class="h3">과목별 질문 현황 <span class="hint" style="font-weight:600">· 총 ' + mine.length + '건</span></div><div class="tabs"><button class="tab' + (!S.subjFilter ? ' on' : '') + '" onclick="SS.filter(\'\')">전체 ' + mine.length + '</button>'
        + SUBJ.map(function (s) { return '<button class="tab' + (S.subjFilter === s ? ' on' : '') + '" onclick="SS.filter(\'' + s + '\')">' + s + ' ' + (cnt[s] || 0) + '</button>'; }).join('') + '</div>';
      var shown = mine.filter(function (q) { return !S.subjFilter || q.subject === S.subjFilter; });
      o += shown.length ? shown.map(function (q) {
        return '<div class="q' + (q.id === S.selQ ? ' on' : '') + '" onclick="SS.openQ(\'' + q.id + '\')"><div class="row rowb"><b>[' + esc(q.subject) + '] ' + esc(q.title || '(제목 없음)') + '</b>' + qChipH(q, true) + (draftsOf(q.id).length ? ' <span class="chip" style="background:#fff3bf;color:#a86400">예상답변 ' + draftsOf(q.id).length + '</span>' : '') + '</div><div class="hint">' + fdt(q.created_at) + '</div></div>';
      }).join('') : '<div class="hint" style="margin-top:10px">질문이 없습니다.</div>';
      o += '</div>';
      var sel = mine.filter(function (q) { return q.id === S.selQ; })[0];
      if (sel) {
        o += '<div class="card"><div class="row rowb"><div class="h3">[' + esc(sel.subject) + '] ' + esc(sel.title || '') + '</div>' + (sel.status !== 'closed' ? '<button class="btn sm" onclick="SS.close(\'' + sel.id + '\')">해결 완료 처리</button>' : '<span class="chip ok">' + (sel.resolved_by === 'student' ? '학생이 이해 확인' : '해결 완료') + '</span>') + '</div>'
          + '<div style="margin-top:8px;white-space:pre-wrap">' + esc(sel.body || '') + '</div>' + await attHTML(sel.attachments) + await threadHTML(S.msgs);
        if (sel.status !== 'closed' && ready2) o += draftPanel(sel);
        if (sel.status !== 'closed' && ready2) o += '<div style="margin-top:10px">' + composer('ss-comp', '설명을 입력하세요') + '<div class="row" style="margin-top:8px;justify-content:flex-end"><button class="btn pri" id="ss-send" onclick="SS.reply()">답변 보내기</button></div></div>';
        o += '</div>';
      }
    }
    o += '</div></div></div>'; h.innerHTML = o; if (S.qs.length && document.getElementById('ss-comp')) setupComposer();
  }


  /* ----------------------------- 예상답변 (감독자 전용) ----------------------------- */
  function draftsOf(qid) { return (S.drafts || []).filter(function (d) { return d.question_id === qid; }); }
  function stdHint(d) {
    var a = d && d.standards; if (!a || !a.length) return '';
    var m = a.some(function (x) { return x.matched; });
    return '<div class="hint" style="margin-top:4px">📚 적용 성취기준(2022 개정)' + (m ? '' : ' · 질문과 직접 일치 항목 없음(수준 참고용)') + ': ' + a.slice(0, 6).map(function (x) { return '<span title="' + esc(x.standard || '') + '">' + esc(x.code) + '</span>'; }).join(', ') + '</div>';
  }
  function draftPanel(sel) {
    var L = draftsOf(sel.id), o = '<div class="dr"><div class="row rowb"><div class="h3">📝 예상답변 <span class="hint" style="font-weight:600">· 감독자에게만 보여요. [승인]해야 학생에게 전달됩니다</span></div><button class="btn sm" id="ss-aibtn" onclick="SS.aiDraft()">🤖 AI 초안 만들기</button></div>';
    o += L.map(function (d) {
      return '<div style="margin-top:10px"><div class="hint">' + (d.author_name === 'AI 초안' ? '<span class="chip bl">AI 초안</span> 사실·풀이를 꼭 확인한 뒤 승인해 주세요' : '작성 ' + esc(d.author_name || '선생님')) + ' · ' + fdt(d.created_at) + ' · <b style="color:#a86400">검수 대기</b></div>' + stdHint(d)
        + '<textarea id="dr-' + d.id + '" maxlength="2000" style="margin-top:4px">' + esc(d.body || '') + '</textarea>'
        + '<div class="row" style="margin-top:6px;gap:6px;justify-content:flex-end"><button class="btn sm" onclick="SS.drReject(\'' + d.id + '\')">반려</button><button class="btn sm" onclick="SS.drSave(\'' + d.id + '\')">저장</button><button class="btn sm pri" onclick="SS.drApprove(\'' + d.id + '\')">승인하고 학생에게 보내기</button></div></div>';
    }).join('');
    o += '<div style="margin-top:10px"><textarea id="dr-new" maxlength="2000" placeholder="예상답변을 직접 작성해 두세요 (학생에게는 보이지 않아요)"></textarea><div class="row" style="margin-top:6px;justify-content:flex-end"><button class="btn sm" onclick="SS.drNew()">예상답변 저장 (검수 대기)</button></div></div></div>';
    return o;
  }

  /* ----------------------------- 질문·답변 조회 ----------------------------- */
  async function renderQA() {
    var h = S.host, F = S.qaF = S.qaF || { from: '', to: '', q: '', st: '', sid: '' };
    var pr = await sbc().from('selfstudy_participants').select('student_id, students(name,grade)'), nm = {}, plist = [];
    (pr.data || []).forEach(function (x) { if (x.students) { nm[x.student_id] = x.students.name; plist.push({ id: x.student_id, name: x.students.name }); } });
    var qy = sbc().from('selfstudy_questions').select('*').order('created_at', { ascending: false }).limit(1000);
    if (F.from) qy = qy.gte('created_at', F.from + 'T00:00:00+09:00');
    if (F.to) qy = qy.lte('created_at', F.to + 'T23:59:59+09:00');
    if (F.sid) qy = qy.eq('student_id', F.sid);
    var qr = await qy, rows = qr.data || [], kw = (F.q || '').trim().toLowerCase();
    if (kw) rows = rows.filter(function (q) { return ((q.title || '') + ' ' + (q.body || '') + ' ' + (q.subject || '') + ' ' + (nm[q.student_id] || '')).toLowerCase().indexOf(kw) >= 0; });
    var cnt = { open: 0, answered: 0, closed: 0 }; rows.forEach(function (q) { cnt[q.status] = (cnt[q.status] || 0) + 1; });
    var shown = F.st ? rows.filter(function (q) { return q.status === F.st; }) : rows; S.qaRows = shown.map(function (q) { q._name = nm[q.student_id] || ''; return q; });
    function pill(k, lab) { return '<button class="pill' + (F.st === k ? ' on' : '') + '" onclick="SS.qaSet(\'st\',\'' + k + '\')">' + lab + '</button>'; }
    var o = '<div class="ss">' + staffTabs('qa') + '<div class="card"><div class="h3">질문·답변 조회</div><div class="fb">'
      + '<input type="date" value="' + esc(F.from) + '" onchange="SS.qaSet(\'from\',this.value)"><span>~</span><input type="date" value="' + esc(F.to) + '" onchange="SS.qaSet(\'to\',this.value)">'
      + '<select onchange="SS.qaSet(\'sid\',this.value)"><option value="">전체 학생</option>' + plist.map(function (x) { return '<option value="' + x.id + '"' + (F.sid === x.id ? ' selected' : '') + '>' + esc(x.name) + '</option>'; }).join('') + '</select>'
      + '<input type="search" placeholder="제목·내용·학생 검색" value="' + esc(F.q) + '" onchange="SS.qaSet(\'q\',this.value)" style="min-width:180px">'
      + '<button class="btn sm" onclick="SS.qaCsv()">CSV 내려받기</button></div>'
      + '<div class="row" style="margin-top:10px;gap:6px">' + pill('', '전체 ' + rows.length) + pill('open', '답변 대기 ' + cnt.open) + pill('answered', '이해 확인 중 ' + cnt.answered) + pill('closed', '해결 완료 ' + cnt.closed) + '</div></div>';
    o += shown.length ? shown.slice(0, 300).map(function (q) {
      return '<button class="rl" onclick="SS.qaOpen(\'' + q.id + '\',\'' + q.student_id + '\')"><span><b>[' + esc(q.subject) + '] ' + esc(q.title || '(제목 없음)') + '</b><br><span class="hint">' + esc(nm[q.student_id] || '') + ' · ' + fdt(q.created_at) + (q.answered_at ? ' · 답변 ' + fdt(q.answered_at) : '') + '</span></span>' + qChipH(q, true) + '</button>';
    }).join('') + (shown.length > 300 ? '<div class="hint" style="margin-top:8px">상위 300건만 표시했어요. CSV에는 전체가 담깁니다.</div>' : '') : '<div class="empty">조건에 맞는 질문이 없어요.</div>';
    h.innerHTML = o + '</div>';
  }

  /* ----------------------------- 식사 (감독자) ----------------------------- */
  function mealPhoto(path) { if (!path) return ''; if (window.ARCHE_MEAL_IMG && window.ARCHE_MEAL_IMG[path]) return window.ARCHE_MEAL_IMG[path]; if (/^(https?:|data:|meals\/)/.test(path)) return path; var r = sbc().storage.from('selfstudy-meal').getPublicUrl(path); return r && r.data ? r.data.publicUrl : ''; }
  var SLOT = { lunch: '점심', dinner: '저녁' };
  async function renderMeal() {
    var h = S.host, aid = window._acadId, M = S.meal = S.meal || { date: kstDay(new Date()) }, adm = isAdmin();
    var sr = await sbc().from('meal_settings').select('*').eq('academy_id', aid).limit(1), set = (sr.data && sr.data[0]) || { enabled: false, lunch_deadline: '10:30:00', dinner_deadline: '16:30:00' };
    var mr = await sbc().from('meal_menus').select('*').eq('academy_id', aid).order('slot').order('sort').order('created_at'), menus = mr.data || [];
    var orr = await sbc().from('meal_orders').select('*').eq('academy_id', aid).eq('order_date', M.date).eq('status', 'ordered'), orders = orr.data || [];
    var pr = await sbc().from('selfstudy_participants').select('student_id, students(name)'), nm = {}; (pr.data || []).forEach(function (x) { if (x.students) nm[x.student_id] = x.students.name; });
    S.mealRows = orders.map(function (x) { return [M.date, SLOT[x.slot], nm[x.student_id] || '학생', x.menu_name || '', x.qty, x.price == null ? '' : x.price * x.qty, x.note || '']; });
    var o = '<div class="ss">' + staffTabs('meal') + '<div class="card"><div class="h3">🍱 식사 신청 현황</div><div class="fb"><input type="date" value="' + M.date + '" onchange="SS.mealDate(this.value)"><button class="btn sm" onclick="SS.mealCsv()">CSV 내려받기</button></div>';
    ['lunch', 'dinner'].forEach(function (sl) {
      var L = orders.filter(function (x) { return x.slot === sl; }), by = {};
      L.forEach(function (x) { (by[x.menu_name || '(메뉴 삭제됨)'] = by[x.menu_name || '(메뉴 삭제됨)'] || []).push((nm[x.student_id] || '학생') + (x.qty > 1 ? 'x' + x.qty : '')); });
      o += '<div style="margin-top:14px"><b>' + SLOT[sl] + '</b> <span class="hint">총 ' + L.reduce(function (a, x) { return a + x.qty; }, 0) + '개 · 마감 ' + String(sl === 'lunch' ? set.lunch_deadline : set.dinner_deadline).slice(0, 5) + '</span>'
        + (Object.keys(by).length ? Object.keys(by).map(function (k) { return '<div class="tk" style="margin-top:6px"><span><b>' + esc(k) + '</b> ' + by[k].length + '건<br><span class="hint">' + by[k].map(esc).join(', ') + '</span></span></div>'; }).join('') : '<div class="hint" style="margin-top:6px">신청이 없어요.</div>') + '</div>';
    });
    o += '</div>';
    if (adm) {
      o += '<div class="card"><div class="h3">신청 설정</div><div class="fb"><label><input type="checkbox" id="ml-en"' + (set.enabled ? ' checked' : '') + '> 학생 식사 신청 사용</label>'
        + '<span class="hint">점심 마감</span><input type="time" id="ml-lt" value="' + String(set.lunch_deadline).slice(0, 5) + '" style="width:auto"><span class="hint">저녁 마감</span><input type="time" id="ml-dt" value="' + String(set.dinner_deadline).slice(0, 5) + '" style="width:auto">'
        + '<button class="btn pri sm" onclick="SS.mealSet()">저장</button></div><div class="hint" style="margin-top:6px">마감 시각(한국 시간)이 지나면 학생이 신청·취소할 수 없어요. 독학관리 동의가 완료된 학생만 신청할 수 있어요.</div></div>';
    }
    o += '<div class="card"><div class="h3">메뉴 관리</div>';
    if (adm) o += '<div class="fb"><select id="ml-slot"><option value="lunch">점심</option><option value="dinner">저녁</option></select><input type="text" id="ml-name" maxlength="40" placeholder="메뉴 이름" style="width:180px"><input type="number" id="ml-price" placeholder="가격(원)" style="width:110px;border:1px solid #e5e8eb;border-radius:8px;padding:6px 9px"><input type="file" id="ml-photo" accept="image/*" style="width:190px"><button class="btn pri sm" onclick="SS.mealAdd()">메뉴 추가</button></div>';
    o += menus.length ? menus.map(function (m) {
      var ph = mealPhoto(m.photo_path);
      return '<div class="mn" style="cursor:default">' + (ph ? '<img src="' + esc(ph) + '">' : '<img alt="">') + '<span style="flex:1"><b>' + esc(m.name) + '</b> <span class="chip gr">' + SLOT[m.slot] + '</span><br><span class="hint">' + (m.price == null ? '가격 미입력' : Number(m.price).toLocaleString() + '원') + ' · ' + (m.active ? '사용' : '중지') + ' · ' + (m.is_public ? '학생 공개' : '비공개') + '</span></span>'
        + (adm ? '<button class="btn sm" onclick="SS.mealTog(\'' + m.id + '\',\'active\',' + (!m.active) + ')">' + (m.active ? '중지' : '사용') + '</button><button class="btn sm" onclick="SS.mealTog(\'' + m.id + '\',\'is_public\',' + (!m.is_public) + ')">' + (m.is_public ? '비공개' : '공개') + '</button><button class="btn sm" onclick="SS.mealDel(\'' + m.id + '\')">삭제</button>' : '') + '</div>';
    }).join('') : '<div class="hint" style="margin-top:8px">등록된 메뉴가 없어요.</div>';
    h.innerHTML = o + '</div></div>';
  }

  /* ----------------------------- 일일 집계 CSV ----------------------------- */
  function kstFull(t) { return kstDay(new Date(t)) + ' ' + kstHM(t); }
  var EXP = {
    summary: ['일일종합', ['학생', '학년', '총 자습(분)', '순공(분)', '이탈 의심(분)', '졸음 의심(분)', '자리비움(분)', '자세 유지율(%)', '계획 완료', '계획 전체', '새 질문', '답변 대기', '점심', '저녁'],
      function (x) { return [x.name, x.grade, mins(x.total_sec), mins(x.focus_sec), mins(x.distracted_sec), mins(x.drowsy_sec), mins(x.away_sec), x.hold_pct, x.plan_done, x.plan_total, x.q_new, x.q_open, x.lunch, x.dinner]; }],
    subjects: ['과목별집계', ['학생', '과목', '학습(분)', '휴식(분)'], function (x) { return [x.name, x.subject, mins(x.study_sec), mins(x.rest_sec)]; }],
    segments: ['학습구간', ['학생', '과목', '구분', '시작', '종료', '시간(분)'], function (x) { return [x.name, x.subject, x.kind === 'rest' ? '휴식' : '학습', kstFull(x.start), kstFull(x.end), mins(x.sec)]; }],
    plans: ['학습계획', ['학생', '과목', '계획', '시작 시각', '분량(분)', '완료'], function (x) { return [x.name, x.subject, x.title, x.start_time, x.minutes, x.done ? '완료' : '미완료']; }],
    questions: ['질문현황', ['학생', '과목', '제목', '상태', '질문 시각', '답변 시각'], function (x) { return [x.name, x.subject, x.title, qChip({ status: x.status, resolved_by: x.resolved_by }, true)[0], kstFull(x.created_at), x.answered_at ? kstFull(x.answered_at) : '']; }]
  };
  function renderExport() {
    var h = S.host, E = S.exp = S.exp || { date: kstDay(new Date()), until: 22, data: null };
    var o = '<div class="ss">' + staffTabs('exp') + '<div class="card"><div class="h3">일일 집계 내려받기</div><div class="fb"><input type="date" value="' + E.date + '" onchange="SS.expSet(\'date\',this.value)">'
      + '<select onchange="SS.expSet(\'until\',this.value)"><option value="22"' + (E.until == 22 ? ' selected' : '') + '>22시까지 집계</option><option value="24"' + (E.until == 24 ? ' selected' : '') + '>하루 전체(24시)</option></select><button class="btn pri sm" onclick="SS.expLoad()">집계 불러오기</button></div>'
      + '<div class="hint" style="margin-top:6px">한국 시간 기준이며, 내가 볼 수 있는 학생만 포함돼요. 엑셀에서 바로 열 수 있는 CSV(한글 지원)로 저장됩니다.</div></div>';
    if (E.data) {
      o += '<div class="card"><div class="h3">' + esc(E.data.date) + ' (' + E.data.until + '시까지)</div>' + Object.keys(EXP).map(function (k) {
        var n = (E.data[k] || []).length; return '<div class="row rowb" style="margin-top:8px"><span><b>' + EXP[k][0] + '</b> <span class="hint">' + n + '행</span></span><button class="btn sm"' + (n ? '' : ' disabled') + ' onclick="SS.expCsv(\'' + k + '\')">CSV</button></div>';
      }).join('') + '<div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn pri sm" onclick="SS.expAll()">5종 모두 내려받기</button></div><div class="hint" style="margin-top:6px">여러 파일 다운로드 허용 팝업이 뜨면 [허용]을 눌러 주세요.</div></div>';
    }
    h.innerHTML = o + '</div>';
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
        + '<span class="chip ' + (due ? 'no' : 'gr') + '">' + (due ? '파기 시기 도래' : '권장일까지 ' + d + '일') + '</span></div><div class="row" style="gap:6px">' + (p.ended_at && !p.students.withdraw_date ? '<button class="btn sm" onclick="SS.rejoin(\'' + p.id + '\')">다시 참여</button>' : '') + '<button class="btn sm" onclick="SS.purge(\'' + p.student_id + '\')">데이터 파기</button></div></div>';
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
  var ST = { sid: null, state: 'focus', t0: 0, tick: null, beat: null, hidden: false, manualAway: false, cam: null, camOn: false, camState: 'focus', camMsg: '', cur: null, subjToday: {}, prevSubj: null };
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
      + subjHTML() + '<div style="margin-top:14px;border-top:1px solid #eef1f4;padding-top:12px"><button class="btn sm" onclick="SS.camToggle()">' + (ST.camOn ? '📷 카메라 자동 판정 끄기' : '📷 카메라 자동 판정 켜기') + '</button>'
      + '<div class="hint" style="margin-top:6px;line-height:1.6">' + (ST.camOn ? '내 기기 안에서만 분석하고 <b>영상은 저장·전송되지 않아요.</b> 판정 결과(학습 중·졸음 의심 등)만 선생님께 공유돼요.' + (ST.camMsg ? '<br>' + esc(ST.camMsg) : '') : '켜면 졸음·자리 비움을 자동으로 기록해요. (선택 · 영상은 저장되지 않아요)') + '</div>'
      + '<video id="ss-cam" playsinline muted aria-hidden="true" style="position:absolute;width:2px;height:2px;opacity:0;pointer-events:none;left:-9999px;top:0"></video></div></div>';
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
    await loadSubj();
    paintStudy();
    paintKpi(); paintTasks(); paintAns(); paintCheer(); paintNudge(); paintMeal();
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
    var sgq = await sbc().from('selfstudy_subject_logs').select('subject,kind,t_start,t_end').gte('t_start', since), sbm = {}, restS = 0;
    (sgq.data || []).forEach(function (l) { var sec = Math.max(0, ((l.t_end ? new Date(l.t_end) : new Date()) - new Date(l.t_start)) / 1000); if (l.kind === 'rest') restS += sec; else sbm[l.subject] = (sbm[l.subject] || 0) + sec; });
    var subjCard = '<div class="card"><div class="h3">과목별 학습 시간 <span class="hint" style="font-weight:600">· 최근 7일</span></div><div class="row" style="margin-top:8px;gap:8px">' + (Object.keys(sbm).length ? Object.keys(sbm).sort(function (a, b) { return sbm[b] - sbm[a]; }).map(function (k) { return '<span class="chip ok">' + esc(k) + ' ' + fmtDur(sbm[k]) + '</span>'; }).join('') + (restS ? '<span class="chip gr">휴식 ' + fmtDur(restS) + '</span>' : '') : '<span class="hint">자습 중 과목을 고르면 여기에 쌓여요.</span>') + '</div></div>';
    box.innerHTML = '<div class="card"><div class="h3">📄 학습 리포트</div>' + (rlist.length ? rlist.map(function (x) { return reportRow(x); }).join('') : '<div class="hint" style="margin-top:8px">선생님이 발송한 리포트가 여기에 모여요.</div>') + '</div>'
      + '<div class="card"><div class="h3">최근 7일 자습 기록</div>' + days.map(function (d, i) {
      var sm = sums[i]; return '<div style="margin-top:10px"><div class="row rowb"><b style="font-size:13px">' + d.slice(5).replace('-', '/') + (i === 0 ? ' (오늘)' : '') + '</b><span class="hint">순공 ' + fmtDur(sm.focus) + ' · 전체 ' + fmtDur(sm.total) + (sm.total ? ' · 유지율 ' + holdPct(sm) + '%' : '') + '</span></div>'
        + '<div style="height:9px;background:#edf0f4;border-radius:99px;overflow:hidden;margin-top:4px;display:flex"><span style="width:' + (sm.focus * 100 / mx) + '%;background:#0B7A6B"></span><span style="width:' + ((sm.total - sm.focus) * 100 / mx) + '%;background:#cfd6de"></span></div></div>';
    }).join('') + LEGEND.replace(/<span><i style="background:#e6a700"><\/i>이탈 의심<\/span><span><i style="background:#e0561f"><\/i>졸음 의심<\/span>/, '') .replace('자리 비움·휴식', '그 외(이탈·졸음·휴식)') + '</div>'
      + subjCard + '<div class="card"><div class="h3">과목별 질문</div><div class="row" style="margin-top:8px;gap:8px">' + (Object.keys(cnt).length ? Object.keys(cnt).map(function (k) { return '<span class="chip gr">' + esc(k) + ' ' + cnt[k] + '건</span>'; }).join('') : '<span class="hint">아직 질문이 없어요.</span>') + '</div></div>';
  }


  /* ----------------------------- 과목별 타이머 (학생) ----------------------------- */
  function subjSec(sub) { var v = ST.subjToday[sub] || 0; if (ST.cur && ST.cur.kind === 'study' && ST.cur.subject === sub) v += (Date.now() - ST.cur.since) / 1000; return v; }
  function subjClk() {
    if (!ST.cur) return '';
    if (ST.cur.kind === 'rest') return '☕ 휴식 중 ' + fmtClock((Date.now() - ST.cur.since) / 1000);
    return '📖 ' + esc(ST.cur.subject) + ' · 오늘 누적 ' + fmtClock(subjSec(ST.cur.subject));
  }
  function subjHTML() {
    var chips = SUBJ.filter(function (x) { return subjSec(x) >= 60; }).map(function (x) { return '<span class="chip gr">' + x + ' ' + fmtDur(subjSec(x)) + '</span>'; }).join('');
    return '<div style="margin-top:14px;border-top:1px solid #eef1f4;padding-top:12px"><div class="hint">지금 공부하는 과목을 고르면 과목별 학습 시간이 기록돼요 (선택)</div><div class="row" style="justify-content:center;margin-top:8px;gap:6px">'
      + SUBJ.map(function (x) { return '<button class="pill' + (ST.cur && ST.cur.kind === 'study' && ST.cur.subject === x ? ' on' : '') + '" onclick="SS.subjPick(\'' + x + '\')">' + x + '</button>'; }).join('')
      + '</div><div id="ss-subclk" class="hint" style="margin-top:6px">' + subjClk() + '</div>' + (chips ? '<div class="row" style="justify-content:center;margin-top:6px;gap:6px">' + chips + '</div>' : '') + '</div>';
  }
  async function subjSwitch(subject, kind) {
    var now = Date.now();
    if (ST.cur) { var k = ST.cur.kind === 'rest' ? '__rest' : ST.cur.subject; ST.subjToday[k] = (ST.subjToday[k] || 0) + (now - ST.cur.since) / 1000; }
    ST.cur = subject ? { subject: subject, kind: kind || 'study', since: now } : null; paintStudy();
    if (!ST.sid) return;
    var r = await sbc().rpc('ss_subject_switch', { p_session: ST.sid, p_subject: subject, p_kind: kind || 'study' }); if (r.error) console.warn('[selfstudy] subject', r.error.message);
  }
  async function loadSubj() {
    ST.subjToday = {}; ST.cur = null;
    var r = await sbc().from('selfstudy_subject_logs').select('subject,kind,t_start,t_end').gte('t_start', dayStartISO()).order('t_start');
    (r.data || []).forEach(function (l) {
      var st = new Date(l.t_start).getTime();
      if (!l.t_end) { if (ST.sid) ST.cur = { subject: l.subject, kind: l.kind, since: st }; return; }
      var sec = (new Date(l.t_end).getTime() - st) / 1000, k = l.kind === 'rest' ? '__rest' : l.subject; ST.subjToday[k] = (ST.subjToday[k] || 0) + sec;
    });
  }
  async function checkEnded() {
    if (!ST.sid) return false;
    var r = await sbc().from('selfstudy_sessions').select('ended_at').eq('id', ST.sid).limit(1), x = r.data && r.data[0];
    if (x && x.ended_at) { studyStopTimers(); camStop(); ST.sid = null; ST.cur = null; toast('선생님이 자습을 종료했어요'); render(); return true; }
    return false;
  }
  async function tickBeat() { if (await checkEnded()) return; sendBeat(); }
  async function paintNudge() {
    var box = document.getElementById('ss-nudge'); if (!box || !window._activeStudent) return;
    var r = await sbc().from('selfstudy_nudges').select('*').eq('student_id', window._activeStudent.id).is('acked_at', null).gte('created_at', new Date(Date.now() - 86400000).toISOString()).order('created_at', { ascending: false }).limit(5);
    var rows = r.data || []; if (!rows.length) { box.innerHTML = ''; return; }
    box.innerHTML = rows.map(function (n) {
      var lab = n.kind === 'check' ? '📍 자리 확인 요청' : n.kind === 'ended' ? '⏹ 자습 종료 안내' : '💪 선생님의 응원';
      return '<div class="card" style="border-color:#f1c85a;background:#fffbea"><div class="row rowb"><div><b>' + lab + '</b> <span class="hint">' + hm(n.created_at) + (n.sender_name ? ' · ' + esc(n.sender_name) : '') + '</span><div style="margin-top:4px;font-size:13.5px">' + esc(n.body || '') + '</div></div><button class="btn pri sm" onclick="SS.nudgeAck(\'' + n.id + '\')">확인했어요</button></div></div>';
    }).join('');
  }
  async function paintMeal() {
    var box = document.getElementById('ss-meal'); if (!box || !window._activeStudent) return;
    var sr = await sbc().from('meal_settings').select('*').limit(1), set = sr.data && sr.data[0];
    if (sr.error || !set || !set.enabled) { box.innerHTML = '<div class="card"><div class="h3">🍱 식사 신청</div><div class="hint" style="margin-top:6px">지금은 식사 신청을 받지 않아요.</div></div>'; return; }
    var mr = await sbc().from('meal_menus').select('*').order('sort').order('created_at'), menus = (mr.data || []).filter(function (m) { return m.active && m.is_public; });
    var orr = await sbc().from('meal_orders').select('*').eq('student_id', window._activeStudent.id).eq('order_date', kstDay(new Date())).eq('status', 'ordered'), ord = {}; (orr.data || []).forEach(function (x) { ord[x.slot] = x; });
    var now = kstNowHMS(), o = '<div class="card"><div class="h3">🍱 오늘의 식사 신청</div>';
    ['lunch', 'dinner'].forEach(function (sl) {
      var dl = String(sl === 'lunch' ? set.lunch_deadline : set.dinner_deadline), open = now < dl, L = menus.filter(function (m) { return m.slot === sl; }), cur = ord[sl];
      o += '<div style="margin-top:12px"><div class="row rowb"><b>' + SLOT[sl] + '</b><span class="chip ' + (open ? 'ok' : 'gr') + '">' + (open ? '신청 가능 · ' + dl.slice(0, 5) + '까지' : '마감 ' + dl.slice(0, 5)) + '</span></div>';
      if (cur) o += '<div class="alert" style="margin-top:6px">신청 완료: <b>' + esc(cur.menu_name || '') + '</b>' + (open ? ' <button class="btn sm" onclick="SS.mealCancel(\'' + sl + '\')" style="margin-left:6px">취소</button>' : '') + '</div>';
      if (!L.length) { o += cur ? '' : '<div class="hint" style="margin-top:6px">등록된 메뉴가 없어요.</div>'; }
      else o += (open ? '' : '<div class="hint" style="margin-top:6px">마감되어 신청할 수 없어요. 메뉴만 볼 수 있어요.</div>') + L.map(function (m) { var ph = mealPhoto(m.photo_path); return '<button class="mn' + (cur && cur.menu_id === m.id ? ' on' : '') + '"' + (open ? ' onclick="SS.mealOrder(\'' + sl + '\',\'' + m.id + '\')"' : ' disabled style="opacity:.55;cursor:default"') + '>' + (ph ? '<img src="' + esc(ph) + '">' : '') + '<span style="flex:1"><b>' + esc(m.name) + '</b><br><span class="hint">' + (m.price == null ? '' : Number(m.price).toLocaleString() + '원') + '</span></span>' + (open ? '<span class="chip bl">' + (cur && cur.menu_id === m.id ? '선택됨' : cur ? '바꾸기' : '신청') + '</span>' : '') + '</button>'; }).join('');
      o += '</div>';
    });
    box.innerHTML = o + '</div>';
  }

  function startTimers() {
    studyStopTimers(); document.addEventListener('visibilitychange', onVis);
    ST.tick = setInterval(function () { var c = document.getElementById('ss-clock'); if (c) c.textContent = fmtClock((Date.now() - ST.t0) / 1000); var sc = document.getElementById('ss-subclk'); if (sc) sc.innerHTML = subjClk(); }, 1000);
    ST.beat = setInterval(tickBeat, 30000);
  }

  /* ----------------------------- 실시간 현황 (감독자) ----------------------------- */
  var LV = { timer: null };
  function stopLive() { if (LV.timer) clearInterval(LV.timer); LV.timer = null; }
  async function paintLive() {
    var box = document.getElementById('ss-live'); if (!box) { stopLive(); return; }
    var r = await sbc().rpc('ss_live'); if (r.error) { box.innerHTML = '<div class="empty">불러오지 못했습니다: ' + esc(r.error.message) + '</div>'; return; }
    var rows = r.data || [], ids = rows.map(function (x) { return x.student_id; });
    var attM = {}; try { var ar = await sbc().rpc('ss_att_today'); (ar.data || []).forEach(function (a) { attM[a.student_id] = a; }); } catch (e) {}
    rows.forEach(function (x) { x.att = attM[x.student_id] || null; });
    var logs = {}, qopen = [];
    if (ids.length) {
      var since = new Date(Date.now() - 3600000).toISOString();
      var lr = await sbc().from('selfstudy_state_log').select('student_id,state,t_start,t_end').in('student_id', ids).gte('t_end', since).order('t_start');
      (lr.data || []).forEach(function (l) { (logs[l.student_id] = logs[l.student_id] || []).push(l); });
      var qr = await sbc().from('selfstudy_questions').select('id,student_id,subject,created_at').eq('status', 'open').order('created_at'); qopen = qr.data || [];
    }
    var nm = {}; rows.forEach(function (x) { nm[x.student_id] = x.name; });
    var subL = {}, ngL = {};
    if (ids.length) {
      var sj = await sbc().from('selfstudy_subject_logs').select('student_id,subject,kind,t_start,t_end').in('student_id', ids).gte('t_start', dayStartISO()).order('t_start');
      (sj.data || []).forEach(function (l) { (subL[l.student_id] = subL[l.student_id] || []).push(l); });
      var ng0 = await sbc().from('selfstudy_nudges').select('student_id,kind,body,created_at,acked_at').in('student_id', ids).gte('created_at', dayStartISO()).order('created_at', { ascending: false });
      (ng0.data || []).forEach(function (n) { (ngL[n.student_id] = ngL[n.student_id] || []).push(n); });
    }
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
      + '<div class="kp"><span>오늘 출석</span><b style="color:#0B7A6B">' + rows.filter(function (x) { return x.att && (x.att.att_status === 'present' || x.att.att_status === 'late'); }).length + ' / ' + rows.length + '명</b><small>미확인 ' + rows.filter(function (x) { return !x.att || !x.att.att_status; }).length + '명 (자습 시작 시 자동 출석)</small></div>'
      + '<div class="kp"><span>답변 대기 질문</span><b style="color:#1b64da">' + qopen.length + '건</b><small>' + (qopen.length ? '가장 오래된 질문 ' + oldest + '분' : '대기 없음') + '</small></div></div>';
    o += LEGEND;
    if (!rows.length) return void (box.innerHTML = o + '<div class="empty">참여 학생이 없습니다.</div>');
    o += '<div class="lg"><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px;align-content:start">' + rows.map(function (x) {
      var st = x.online ? (STATE[x.cur_state] || STATE.focus) : ['자습 안 함', 'gr'], isW = x.online && (x.cur_state === 'distracted' || x.cur_state === 'drowsy');
      var tot = x.focus_sec_today + x.distracted_sec_today + x.drowsy_sec_today + x.away_sec_today, pc = tot ? Math.round(x.focus_sec_today * 100 / tot) : 0;
      return '<button class="lc' + (LV.sel === x.student_id ? ' on' : '') + (isW ? ' warn' : '') + '" onclick="SS.liveSel(\'' + x.student_id + '\')"><div class="row rowb"><b>' + esc(x.name) + ' <small style="color:#8b95a1;font-weight:600">' + esc(x.grade || '') + '</small></b><span class="chip ' + st[1] + '">' + st[0] + '</span></div>'
        + '<div style="font-size:26px;font-weight:800;margin-top:6px">' + (tot ? pc + '%' : '-') + ' <span class="hint" style="font-weight:600">자세 유지율</span></div><div class="hint">오늘 순공 ' + fmtDur(x.focus_sec_today) + '</div><div style="margin-top:4px">' + attChip(x.att && x.att.att_status, x.att && x.att.att_source) + '</div>' + stripHTML(logs[x.student_id]) + '</button>';
    }).join('') + '</div><div>';
    var sel = rows.filter(function (x) { return x.student_id === LV.sel; })[0];
    if (sel) {
      var sst = sel.online ? (STATE[sel.cur_state] || STATE.focus) : ['자습 안 함', 'gr'], rs = Math.round(runSec(sel) / 60);
      var sl0 = subL[sel.student_id] || [], tot2 = {}, openL = null; sl0.forEach(function (l) { var e0 = l.t_end ? new Date(l.t_end).getTime() : Date.now(); if (!l.t_end && sel.online) openL = l; if (l.kind === 'study') tot2[l.subject] = (tot2[l.subject] || 0) + (e0 - new Date(l.t_start).getTime()) / 1000; });
      var selExtra = '';
      if (openL) selExtra += '<div style="margin-top:8px;font-size:13px">지금 과목: <b>' + (openL.kind === 'rest' ? '휴식' : esc(openL.subject)) + '</b> <span class="hint">(' + Math.round((Date.now() - new Date(openL.t_start).getTime()) / 60000) + '분째)</span></div>';
      var tk0 = Object.keys(tot2); if (tk0.length) selExtra += '<div class="row" style="margin-top:6px;gap:6px">' + tk0.map(function (k) { return '<span class="chip gr">' + esc(k) + ' ' + fmtDur(tot2[k]) + '</span>'; }).join('') + '</div>';
      var ng1 = (ngL[sel.student_id] || []).slice(0, 3); if (ng1.length) selExtra += '<div style="margin-top:8px;font-size:12px">' + ng1.map(function (n) { return '<div>' + (n.kind === 'check' ? '자리 확인 요청' : n.kind === 'ended' ? '타이머 종료' : '격려') + ' · ' + hm(n.created_at) + (n.kind === 'ended' ? '' : ' — ' + (n.acked_at ? '<b style="color:#12a150">확인했어요 ' + hm(n.acked_at) + '</b>' : '<span style="color:#e8590c">아직 확인 전</span>')) + '</div>'; }).join('') + '</div>';
      o += '<div class="card" style="margin-top:0"><div class="row rowb"><div class="h3">' + esc(sel.name) + ' <span class="hint">' + esc(sel.grade || '') + '</span></div><span class="chip ' + sst[1] + '">' + sst[0] + '</span></div>'
        + '<div style="margin-top:6px;font-size:13px;color:#4e5968">' + (!sel.online ? '지금은 자습 중이 아닙니다.' : sel.cur_state === 'focus' ? '학습 자세를 유지하고 있습니다.' : sel.cur_state === 'away' ? '자리 비움·휴식 상태입니다.' : (sel.cur_state === 'drowsy' ? '졸음이 의심됩니다' : '이탈이 의심됩니다') + (rs ? ' (' + rs + '분째)' : '') + '. 자리 확인이 필요할 수 있어요.') + '</div>'
        + '<div class="kg" style="grid-template-columns:repeat(3,1fr)"><div class="kp"><span>순공</span><b style="font-size:15px">' + fmtDur(sel.focus_sec_today) + '</b></div><div class="kp"><span>이탈·졸음 의심</span><b style="font-size:15px">' + fmtDur(sel.distracted_sec_today + sel.drowsy_sec_today) + '</b></div><div class="kp"><span>자리 비움</span><b style="font-size:15px">' + fmtDur(sel.away_sec_today) + '</b></div></div>'
        + '<div class="card" style="margin:10px 0 0;padding:10px"><div class="row rowb"><div style="font-size:13px"><b>오늘 출석</b> ' + attChip(sel.att && sel.att.att_status, sel.att && sel.att.att_source) + (sel.att && sel.att.first_in_at ? ' <span class="hint">' + hm(sel.att.first_in_at) + ' 등원</span>' : '') + '</div></div>'
        + '<div class="hint" style="margin-top:4px">자습 시작 시 자동 출석 처리됩니다. 직접 확인한 결과로 바꿀 수 있어요.</div>'
        + (sel.att && (sel.att.class_present + sel.att.class_late + sel.att.class_absent + sel.att.class_early) ? '<div class="hint" style="margin-top:4px">오늘 수업 출석부: 출석 ' + sel.att.class_present + ' · 지각 ' + sel.att.class_late + ' · 조퇴 ' + sel.att.class_early + ' · 결석 ' + sel.att.class_absent + '</div>' : '')
        + '<div class="row" style="margin-top:8px;gap:6px;flex-wrap:wrap">' + [['present', '출석'], ['late', '지각'], ['early', '조퇴'], ['absent', '결석']].map(function (b) { return '<button class="btn sm' + (sel.att && sel.att.att_status === b[0] ? ' pri' : '') + '" onclick="SS.attSet(\'' + sel.student_id + '\',\'' + b[0] + '\')">' + b[1] + '</button>'; }).join('') + (sel.att && sel.att.att_status ? '<button class="btn sm" onclick="SS.attSet(\'' + sel.student_id + '\',null)">기록 취소</button>' : '') + '</div></div>'
        + selExtra + '<div class="row" style="margin-top:12px;gap:8px"><button class="btn pri" onclick="SS.liveMsg(\'' + sel.student_id + '\',\'cheer\')">격려 메시지 보내기</button><button class="btn" onclick="SS.liveMsg(\'' + sel.student_id + '\',\'check\')">자리 확인 요청</button>' + (sel.online ? '<button class="btn" onclick="SS.liveEnd(\'' + sel.student_id + '\')">⏹ 자습 타이머 종료</button>' : '') + (isAdmin() ? '<button class="btn" style="margin-left:auto;color:#c0392b" onclick="SS.dropPart(\'' + sel.student_id + '\')">명단에서 제외</button>' : '') + '</div></div>';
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
    anOpen: function (sid) { var A = S.an = S.an || {}; A.sid = sid; A.name = (S.anNames || {})[sid] || ''; render(); },
    anBack: function () { S.an.sid = null; render(); },
    anDays: function (d) { S.an.days = d; render(); },
    anNoteAdd: async function () { var el = document.getElementById('an-note'), t = el && el.value.trim(); if (!t) { alert('내용을 입력해 주세요.'); return; } var r = await sbc().rpc('ss_note_add', { p_student: S.an.sid, p_body: t }); if (r.error) { fail(r); return; } toast('메모를 저장했습니다.'); render(); },
    anNoteDel: async function (id) { if (!confirm('이 메모를 삭제할까요?')) return; var r = await sbc().rpc('ss_note_delete', { p_id: id }); if (r.error) { fail(r); return; } render(); },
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
    rpCsv: function () { var cur = S.repCache[S.rp.open]; if (cur) reportCsv(cur, S.rp.name, S.rpx); },
    rpPrint: function () { var cur = S.repCache[S.rp.open]; var b = S.host.querySelector('.rp'); if (b) printHTML(b.outerHTML); },
    rpSave: async function (status) {
      var el = document.getElementById('rp-cm'), c = el ? el.value : '';
      if (status === 'published' && !confirm('학부모와 학생이 이 리포트를 볼 수 있게 됩니다. 발송할까요?')) return;
      if (status === 'draft' && S.repCache[S.rp.open] && S.repCache[S.rp.open].status === 'published' && !confirm('발송을 취소하면 학부모·학생에게 더 이상 보이지 않습니다. 취소할까요?')) return;
      var r = await sbc().rpc('ss_report_save', { p_id: S.rp.open, p_comment: c, p_status: status }); if (r.error) { fail(r); return; }
      toast(status === 'published' ? '발송했어요' : '저장했어요'); render();
    },
    rpDel: async function () { if (!confirm('이 초안을 삭제할까요?')) return; var r = await sbc().rpc('ss_report_delete', { p_id: S.rp.open }); if (r.error) { fail(r); return; } S.rp.open = null; render(); },
    attSet: async function (sid, st) {
      var note = null; if (st === 'absent' || st === 'late' || st === 'early') { note = prompt('메모를 입력하세요 (선택, 비워도 됩니다)'); if (note === null) return; }
      var r = await sbc().rpc('ss_att_set', { p_student: sid, p_status: st, p_date: null, p_note: note || null });
      if (r.error) { fail(r, '출석을 저장하지 못했습니다.'); return; } toast(st ? '출석을 저장했어요' : '기록을 취소했어요'); paintLive();
    },
    liveRefresh: function () { paintLive(); },
    liveSel: function (sid) { LV.sel = sid; paintLive(); },
    liveMsg: async function (sid, kind) {
      var body = null; if (kind === 'cheer') { body = prompt('학생에게 보낼 격려 메시지를 입력하세요'); if (!body) return; }
      var r = await sbc().rpc('ss_nudge_send', { p_student: sid, p_kind: kind, p_body: body });
      if (r.error) { fail(r, '메시지를 보내지 못했습니다.'); return; } toast('보냈어요'); paintLive();
    },
    liveEnd: async function (sid) {
      if (!confirm('진행 중인 자습 타이머를 종료할까요? 학생 화면에도 종료 안내가 표시됩니다.')) return;
      var r = await sbc().rpc('ss_force_end', { p_student: sid }); if (r.error) { fail(r); return; }
      toast(r.data ? '자습을 종료했어요' : '진행 중인 자습이 없어요'); paintLive();
    },
    resolve: async function (id) {
      if (!confirm('이해했나요? [해결 완료]로 처리하면 이 질문은 닫혀요.')) return;
      var r = await sbc().rpc('ss_q_resolve', { p_q: id }); if (r.error) { fail(r); return; } toast('해결 완료로 처리했어요'); render();
    },
    aiSet: async function (on) {
      var r = await sbc().from('selfstudy_settings').upsert({ academy_id: window._acadId, ai_draft: !!on, updated_at: new Date().toISOString() }, { onConflict: 'academy_id' });
      if (r.error) { fail(r); render(); return; } S.aiOn = !!on; toast(on ? 'AI 예상답변 자동 생성을 켰어요' : '자동 생성을 껐어요');
    },
    aiDraft: async function () {
      if (!S.selQ) return; var b = document.getElementById('ss-aibtn'); if (b) { b.disabled = true; b.textContent = '생성 중… (최대 1분)'; }
      try {
        var r = await sbc().functions.invoke('ss-draft-ai', { body: { question_id: S.selQ } });
        if (r.error || (r.data && r.data.error)) throw new Error((r.data && r.data.error) || r.error.message);
        if (r.data && r.data.skipped) toast('이미 초안이 있거나 생성할 수 없는 상태예요'); else toast('AI 초안을 만들었어요. 검수 후 승인해 주세요');
      } catch (e) { alert('AI 초안을 만들지 못했습니다: ' + (e.message || e)); }
      render();
    },
    drNew: async function () {
      var el = document.getElementById('dr-new'), t = el && el.value.trim(); if (!t) { toast('내용을 입력해 주세요'); return; }
      var r = await sbc().rpc('ss_draft_save', { p_question: S.selQ, p_body: t }); if (r.error) { fail(r); return; } toast('예상답변을 저장했어요 (검수 대기)'); render();
    },
    drSave: async function (id) {
      var el = document.getElementById('dr-' + id), t = el && el.value.trim(); if (!t) { toast('내용을 입력해 주세요'); return; }
      var r = await sbc().rpc('ss_draft_save', { p_question: S.selQ, p_body: t, p_id: id }); if (r.error) { fail(r); return; } toast('저장했어요');
    },
    drApprove: async function (id) {
      var el = document.getElementById('dr-' + id), t = el ? el.value.trim() : ''; if (!t) { toast('내용을 입력해 주세요'); return; }
      var isAI = (S.drafts || []).some(function (d) { return d.id === id && d.author_name === 'AI 초안'; });
      if (!confirm((isAI ? 'AI가 만든 초안입니다. 내용(풀이·사실관계)을 확인하셨나요?\n' : '') + '이 답변을 승인하고 학생에게 보낼까요? 승인하면 학생에게 바로 보입니다.')) return;
      var r = await sbc().rpc('ss_draft_approve', { p_id: id, p_body: t, p_force: false }); if (r.error) { fail(r); return; }
      if (r.data && r.data.conflict) {
        if (!confirm('예상답변을 쓴 뒤 학생이 새 메시지(' + r.data.new_msgs + '건)를 보냈어요.\n대화를 확인하지 않고 그대로 보낼까요?\n(취소하면 새 메시지를 먼저 확인할 수 있어요)')) { toast('학생의 새 메시지를 먼저 확인해 주세요'); render(); return; }
        r = await sbc().rpc('ss_draft_approve', { p_id: id, p_body: t, p_force: true }); if (r.error) { fail(r); return; }
      }
      toast('승인하고 학생에게 보냈어요'); render();
    },
    drReject: async function (id) {
      var note = prompt('반려 사유를 적어 주세요 (선택)'); if (note === null) return;
      var r = await sbc().rpc('ss_draft_reject', { p_id: id, p_note: note }); if (r.error) { fail(r); return; } toast('반려했어요'); render();
    },
    qaSet: function (k, v) { S.qaF = S.qaF || {}; S.qaF[k] = v; render(); },
    qaOpen: function (qid, sid) { S.stTab = 'ask'; S.selQ = qid; S.pendStu = sid; S.subjFilter = ''; resetComposer(); render(); },
    qaCsv: function () {
      var rows = (S.qaRows || []).map(function (q) { return [kstFull(q.created_at), q._name, q.subject, q.title || '', qChip(q, true)[0], q.answered_at ? kstFull(q.answered_at) : '']; });
      downloadCSV('질문조회_' + kstDay(new Date()) + '.csv', ['질문 시각', '학생', '과목', '제목', '상태', '답변 시각'], rows);
    },
    mealDate: function (v) { S.meal.date = v || kstDay(new Date()); render(); },
    mealCsv: function () { downloadCSV('식사주문_' + S.meal.date + '.csv', ['날짜', '구분', '학생', '메뉴', '수량', '금액', '메모'], S.mealRows || []); },
    mealSet: async function () {
      var v = function (id) { return document.getElementById(id); };
      var r = await sbc().from('meal_settings').upsert({ academy_id: window._acadId, enabled: !!v('ml-en').checked, lunch_deadline: v('ml-lt').value || '10:30', dinner_deadline: v('ml-dt').value || '16:30', updated_at: new Date().toISOString() }, { onConflict: 'academy_id' });
      if (r.error) { fail(r); return; } toast('저장했어요'); render();
    },
    mealAdd: async function () {
      var v = function (id) { return document.getElementById(id); }, name = (v('ml-name').value || '').trim(); if (!name) { toast('메뉴 이름을 입력해 주세요'); return; }
      var path = null, f = v('ml-photo').files && v('ml-photo').files[0];
      try {
        if (f) { var b = await shrinkImage(f); path = window._acadId + '/' + uuid() + '.jpg'; var up = await sbc().storage.from('selfstudy-meal').upload(path, b, { contentType: 'image/jpeg', upsert: false }); if (up.error) throw up.error; }
        var pr = v('ml-price').value; var r = await sbc().from('meal_menus').insert({ academy_id: window._acadId, slot: v('ml-slot').value, name: name, price: pr === '' ? null : Math.max(0, parseInt(pr, 10) || 0), photo_path: path });
        if (r.error) throw r.error; toast('메뉴를 추가했어요'); render();
      } catch (e) { alert('메뉴를 추가하지 못했습니다: ' + (e.message || e)); }
    },
    mealTog: async function (id, col, val) { var u = {}; u[col] = val; var r = await sbc().from('meal_menus').update(u).eq('id', id); if (r.error) { fail(r); return; } render(); },
    mealDel: async function (id) { if (!confirm('이 메뉴를 삭제할까요? 이미 신청된 주문 기록은 메뉴 이름으로 남아요.')) return; var r = await sbc().from('meal_menus').delete().eq('id', id); if (r.error) { fail(r); return; } render(); },
    expSet: function (k, v) { S.exp = S.exp || {}; S.exp[k] = k === 'until' ? parseInt(v, 10) : v; S.exp.data = null; render(); },
    expLoad: async function () {
      var E = S.exp, r = await sbc().rpc('ss_daily_export', { p_date: E.date, p_until: E.until }); if (r.error) { fail(r); return; } E.data = r.data; render();
    },
    expCsv: function (k) { var E = S.exp; if (!E || !E.data) return; var c = EXP[k]; downloadCSV(c[0] + '_' + E.date + '.csv', c[1], (E.data[k] || []).map(c[2])); },
    expAll: function () { var ks = Object.keys(EXP), i = 0; (function nx() { if (i >= ks.length) return; var k = ks[i++]; if ((S.exp.data[k] || []).length) SS.expCsv(k); setTimeout(nx, 500); })(); },
    subjPick: function (sub) {
      if (!ST.sid) return; if (ST.cur && ST.cur.kind === 'study' && ST.cur.subject === sub) return;
      if (ST.manualAway) { ST.manualAway = false; ST.prevSubj = null; ST.state = curState(); }
      subjSwitch(sub, 'study').then(sendBeat);
    },
    nudgeAck: async function (id) { var r = await sbc().rpc('ss_nudge_ack', { p_id: id }); if (r.error) { fail(r); return; } toast('확인했어요'); paintNudge(); },
    mealOrder: async function (slot, id) { var r = await sbc().rpc('meal_order', { p_slot: slot, p_menu: id, p_qty: 1, p_note: null }); if (r.error) { fail(r); paintMeal(); return; } toast('신청했어요'); paintMeal(); },
    mealCancel: async function (slot) { if (!confirm('신청을 취소할까요?')) return; var r = await sbc().rpc('meal_cancel', { p_slot: slot }); if (r.error) { fail(r); paintMeal(); return; } toast('취소했어요'); paintMeal(); },
    taskToggle: async function (id, v) { var r = await sbc().from('study_items').update({ done: !!v }).eq('id', id); if (r.error) { fail(r); } paintTasks(); },
    openAns: function (qid) { S.tab = 'list'; S.selQ = qid; resetComposer(); render(); },
    stTab: function (t) { S.stTab = t; render(); },
    studyStart: async function () {
      var r = await sbc().rpc('ss_session_start', { p_source: 'manual' }); if (r.error) { fail(r); return; }
      ST.sid = r.data; ST.t0 = Date.now(); ST.manualAway = false; ST.hidden = document.hidden; ST.state = curState(); await loadSubj(); paintStudy(); startTimers(); sendBeat();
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
    studyAway: async function () {
      ST.manualAway = !ST.manualAway; ST.state = curState();
      if (ST.manualAway) { ST.prevSubj = (ST.cur && ST.cur.kind === 'study') ? ST.cur.subject : null; await subjSwitch('휴식', 'rest'); }
      else { await subjSwitch(ST.prevSubj || null, 'study'); ST.prevSubj = null; }
      paintStudy(); await sendBeat();
    },
    studyEnd: async function () {
      if (!confirm('자습을 종료할까요?')) return; var sid = ST.sid; studyStopTimers(); camStop(); ST.sid = null; ST.cur = null;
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
    /* 실시간 현황 화면에서 중도 이탈 학생을 명단에서 제외(참여 종료) — 기록은 보관, 파기 관리에서 별도 파기 */
    dropPart: async function (sid) {
      if (!isAdmin()) return;
      var pr = await sbc().from('selfstudy_participants').select('id,students(name)').eq('student_id', sid).eq('active', true).limit(1); var p = pr.data && pr.data[0];
      if (!p) { alert('이미 명단에서 제외된 학생입니다.'); render(); return; }
      var nm = (p.students && p.students.name) || '이 학생';
      if (!confirm(nm + ' 학생을 독학관리 명단에서 제외할까요?\n\n· 실시간 현황·질문 목록에서 빠지고, 학생은 독학관리를 쓸 수 없게 됩니다.\n· 질문·답변·학습 기록은 삭제되지 않고 보관됩니다. (삭제는 [파기 관리]에서)\n· 나중에 [+ 참여 학생 지정] 또는 [파기 관리]의 [다시 참여]로 되돌릴 수 있습니다.')) return;
      var r = await sbc().from('selfstudy_participants').update({ active: false, ended_at: new Date().toISOString() }).eq('id', p.id); if (r.error) { fail(r); return; }
      LV.sel = null; toast(nm + ' 학생을 명단에서 제외했습니다'); render();
    },
    rejoin: async function (id) {
      if (!isAdmin()) return;
      if (!confirm('이 학생을 독학관리 명단에 다시 포함할까요? (기존 동의 기록이 그대로 유지됩니다)')) return;
      var r = await sbc().from('selfstudy_participants').update({ active: true, ended_at: null }).eq('id', id); if (r.error) { fail(r); return; } toast('다시 참여 학생으로 지정했습니다'); render();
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

  /* ----------------------------- 학생·학부모 계정 자동 발급 ----------------------------- */
  async function callFn(name, body) {
    var s = await sbc().auth.getSession(); var t = s && s.data && s.data.session ? s.data.session.access_token : '';
    if (!t) throw new Error('로그인이 필요합니다.');
    var url = (window.SB_URL || 'https://dvxepjctjazobrkjrkdw.supabase.co') + '/functions/v1/' + name;
    var r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + t }, body: JSON.stringify(body) });
    return await r.json();
  }
  /* 학생 계정 → 학부모 계정 순으로 확인·발급(이미 있으면 기존 아이디만 반환) */
  async function ensureAccounts(sid) {
    var out = { stu: null, par: null, err: null };
    try {
      var d = await callFn('create-student', { student_id: sid });
      if (d && d.need_code) { var c = prompt('학원 고유기호를 설정하세요 (영문/숫자, 예: PV). 이후 학생 아이디는 이 기호+번호로 자동 생성됩니다.'); if (c) d = await callFn('create-student', { student_id: sid, set_code: c.toUpperCase() }); }
      if (!d || d.error || !d.login_id) { out.err = '학생 계정: ' + ((d && d.error) || '발급 실패'); return out; }
      out.stu = { id: d.login_id, pw: d.existed ? null : (d.pw || '000000') };
      var p = await callFn('create-parent', { student_id: sid });
      if (!p || p.error || !p.login_id) { out.err = '학부모 계정: ' + ((p && p.error) || '발급 실패'); return out; }
      out.par = { id: p.login_id, pw: p.existed ? null : (p.pw || '000000') };
    } catch (e) { out.err = String((e && e.message) || e); }
    return out;
  }
  function showAccounts(name, acc) {
    var ov = document.createElement('div'); ov.className = 'ss-ov'; document.body.appendChild(ov);
    function row(lab, a) { return '<tr><td style="padding:6px 8px;font-weight:700">' + lab + '</td><td style="padding:6px 8px">' + (a ? esc(a.id) : '-') + '</td><td style="padding:6px 8px">' + (a ? (a.pw ? esc(a.pw) : '기존 계정(변경했을 수 있음)') : '-') + '</td></tr>'; }
    var ok = acc.stu && acc.par;
    var txt = ok ? ('[목동비전교육 독학관리 로그인 안내]\n' + name + ' 학생\n· 학생 아이디: ' + acc.stu.id + (acc.stu.pw ? ' / 초기 비밀번호: ' + acc.stu.pw : '') + '\n· 학부모 아이디: ' + acc.par.id + (acc.par.pw ? ' / 초기 비밀번호: ' + acc.par.pw : '') + '\n\n로그인: arche.penta-view.com → 로그인 → 학원 → 학부모는 「재원생 부모」, 학생은 「재원생」 선택 후 위 아이디 입력\n첫 로그인 후 비밀번호를 변경해 주세요.') : '';
    ov.innerHTML = '<div class="box ss"><h3>' + esc(name) + ' · 독학관리 지정 완료</h3>'
      + (ok ? '<div class="hint" style="margin-bottom:6px">학생·학부모 로그인 아이디가 준비되었습니다. 아래 안내를 학부모님께 전달해 주세요.</div>'
        + '<table style="width:100%;border-collapse:collapse;font-size:13px;margin:6px 0"><tr style="background:#eef1f6"><th style="text-align:left;padding:6px 8px">구분</th><th style="text-align:left;padding:6px 8px">아이디</th><th style="text-align:left;padding:6px 8px">초기 비밀번호</th></tr>' + row('학생', acc.stu) + row('학부모', acc.par) + '</table>'
        + '<div class="hint">초기 비밀번호는 첫 로그인 후 변경하도록 안내됩니다. 로그인 방법: 아르케 메인 → 로그인 → 학원 → 재원생 부모 / 재원생</div>'
        : '<div class="alert" style="color:#c0392b">참여 지정은 완료됐지만 계정 발급이 끝나지 않았습니다.<br>' + esc(acc.err || '') + '<br>[학생 관리]에서 학생 계정과 학부모 계정을 발급해 주세요.</div>')
      + '<div class="row" style="justify-content:flex-end;margin-top:14px;gap:8px">' + (ok ? '<button class="btn" id="ss-cp">안내문 복사</button>' : '') + '<button class="btn pri" id="ss-cx">확인</button></div></div>';
    ov.querySelector('#ss-cx').onclick = function () { ov.remove(); };
    var cp = ov.querySelector('#ss-cp');
    if (cp) cp.onclick = function () { var done = function () { toast('안내문을 복사했어요'); }; try { navigator.clipboard.writeText(txt).then(done, function () { window.prompt('복사해 사용하세요', txt); }); } catch (e) { window.prompt('복사해 사용하세요', txt); } };
  }

  /* ----------------------------- 참여 학생 지정(원장·매니저) ----------------------------- */
  async function openAddPart() {
    // 어느 탭에서 열어도 동작하도록 참여자·감독자 후보를 필요할 때 직접 불러온다
    { var pq = await sbc().from('selfstudy_participants').select('id,student_id,active,ended_at'); if (!pq.error) S.parts = pq.data || []; else if (!S.parts) S.parts = []; }
    var candErr = null;
    if (!S.cands || !S.cands.length) { var cq = await sbc().rpc('sp_mentor_candidates'); if (cq.error) candErr = cq.error; else S.cands = cq.data || []; if (!S.cands) S.cands = []; }
    var have = {}; S.parts.forEach(function (p) { if (p.active !== false && !p.ended_at) have[p.student_id] = 1; });
    var r = await sbc().from('students').select('id,name,grade,school').eq('academy_id', window._acadId).is('withdraw_date', null).order('name').limit(2000);
    if (r.error) { fail(r); return; }
    var studs = (r.data || []).filter(function (s) { return !have[s.id]; }), picked = null;
    var ov = document.createElement('div'); ov.className = 'ss-ov';
    function list(q) { q = (q || '').trim(); var a = studs.filter(function (s) { return !q || (s.name || '').indexOf(q) >= 0; }).slice(0, 200);
      return a.length ? a.map(function (s) { return '<div data-id="' + s.id + '" class="' + (picked === s.id ? 'on' : '') + '">' + esc(s.name) + ' <small style="color:#8b95a1">' + esc(s.grade || '') + (s.school ? ' · ' + esc(s.school) : '') + '</small></div>'; }).join('') : '<div style="cursor:default;color:#8b95a1">대상 학생이 없습니다.</div>'; }
    ov.innerHTML = '<div class="box ss"><h3>독학관리 참여 학생 지정</h3>'
      + '<div class="row" id="ss-mode" style="gap:6px;margin:4px 0 8px"><button class="btn pri" data-m="old" type="button">기존 학생 선택</button><button class="btn" data-m="new" type="button">신규 학생 등록</button></div>'
      + '<div id="ss-old"><label>학생 선택</label><input type="text" id="ss-aq" placeholder="이름 검색"><div class="lst" id="ss-al">' + list('') + '</div></div>'
      + '<div id="ss-new" style="display:none"><label>이름 (필수)</label><input type="text" id="ss-nn" placeholder="학생 이름"><label>학년</label><select id="ss-ng"><option value="">학년 선택</option><option>중1</option><option>중2</option><option>중3</option><option>고1</option><option>고2</option><option>고3</option><option>N수</option></select><label>학교 (선택)</label><input type="text" id="ss-ns" placeholder="예: 고촌고"><div class="hint">지역·성별 등 상세 정보는 [학생 관리]에서 나중에 입력할 수 있어요.</div></div>'
      + '<label>담당 감독자</label><select id="ss-am">' + (S.cands.length ? '<option value="">감독자를 선택하세요</option>' + S.cands.map(function (c) { return '<option value="' + c.uid + '">' + esc(c.name) + (c.role === 'owner' ? ' (원장)' : '') + '</option>'; }).join('') : '<option value="">감독자 목록을 불러오지 못했습니다</option>') + '</select>'
      + (S.cands.length ? '' : '<div class="hint" style="color:#c0392b">' + (candErr ? '불러오기 실패: ' + esc(candErr.message || candErr) + ' — ' : '') + '로그아웃 후 다시 로그인하고 새로고침(Ctrl+Shift+R)해 주세요.</div>')
      + '<div class="alert">지정하면 <b>학생·학부모 로그인 아이디가 자동 생성</b>됩니다. 이후 <b>보호자(학부모 앱)와 학생이 각각 동의</b>해야 질문 기능이 열립니다.</div>'
      + '<div class="row" style="justify-content:flex-end;margin-top:14px;gap:8px"><button class="btn" id="ss-ax">취소</button><button class="btn pri" id="ss-ao">지정</button></div></div>';
    document.body.appendChild(ov);
    var close = function () { ov.remove(); };
    ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
    ov.querySelector('#ss-ax').onclick = close;
    ov.querySelector('#ss-aq').oninput = function () { ov.querySelector('#ss-al').innerHTML = list(this.value); };
    ov.querySelector('#ss-al').onclick = function (e) { var t = e.target.closest('[data-id]'); if (!t) return; picked = t.getAttribute('data-id'); ov.querySelector('#ss-al').innerHTML = list(ov.querySelector('#ss-aq').value); };
    var mode = 'old';
    ov.querySelector('#ss-mode').onclick = function (e) { var t = e.target.closest('[data-m]'); if (!t) return; mode = t.getAttribute('data-m');
      [].forEach.call(ov.querySelectorAll('#ss-mode [data-m]'), function (x) { x.classList.toggle('pri', x.getAttribute('data-m') === mode); });
      ov.querySelector('#ss-old').style.display = mode === 'old' ? '' : 'none'; ov.querySelector('#ss-new').style.display = mode === 'new' ? '' : 'none'; };
    ov.querySelector('#ss-ao').onclick = async function () {
      var btn = this, newName = '';
      if (mode === 'new') { newName = (ov.querySelector('#ss-nn').value || '').replace(/\s+/g, ' ').trim(); if (!newName) { alert('신규 학생의 이름을 입력해 주세요.'); return; }
        var same = (r.data || []).filter(function (s) { return (s.name || '') === newName; });
        if (same.length && !confirm('같은 이름의 학생(' + same.length + '명)이 이미 등록되어 있습니다.\n그래도 새 학생으로 등록할까요?\n(이미 있는 학생이면 [기존 학생 선택]에서 지정해 주세요)')) return; }
      else if (!picked) { alert('학생을 선택해 주세요.'); return; }
      var sup = ov.querySelector('#ss-am').value; if (!sup) { alert('담당 감독자를 선택해 주세요.'); return; }
      btn.disabled = true; btn.textContent = '처리 중…';
      var uid = await myUid(), sid = picked;
      if (mode === 'new') {
        var srow = { academy_id: window._acadId, name: newName, grade: ov.querySelector('#ss-ng').value || null, school: (ov.querySelector('#ss-ns').value || '').trim() || null };
        if (window._myUid) srow.consultant_uid = window._myUid;
        var ns = await sbc().from('students').insert(srow).select('id').single();
        if (ns.error || !ns.data) { btn.disabled = false; btn.textContent = '지정'; fail(ns); return; }
        sid = ns.data.id;
      }
      var ex = await sbc().from('selfstudy_participants').select('id').eq('student_id', sid).limit(1), rr;
      if (ex.data && ex.data[0]) rr = await sbc().from('selfstudy_participants').update({ active: true, ended_at: null, supervisor_uid: sup }).eq('id', ex.data[0].id);
      else rr = await sbc().from('selfstudy_participants').insert({ academy_id: window._acadId, student_id: sid, supervisor_uid: sup, created_by: uid });
      if (rr.error) { btn.disabled = false; btn.textContent = '지정'; fail(rr); return; }
      btn.textContent = '아이디 생성 중…';
      var acc = await ensureAccounts(sid);
      var nm = newName || ((r.data || []).filter(function (s) { return s.id === sid; })[0] || {}).name || '학생';
      close(); showAccounts(nm, acc); render();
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

  /* ----------------------------- 새 질문 알림 (감독자·관리자) ----------------------------- */
  var BASE_TITLE = null;
  async function staffCheck() {
    try {
      if (isStu() || !sbc() || !(window._acadId || window._academy) || document.hidden) return;
      var r = await sbc().from('selfstudy_questions').select('id,title,student_id,created_at,students(name)').eq('status', 'open').order('created_at', { ascending: false }).limit(50);
      if (r.error) return; var rows = r.data || [];
      SO.open = rows.length;
      if (BASE_TITLE === null) BASE_TITLE = document.title.replace(/^\(\d+\)\s*/, '');
      document.title = (rows.length ? '(' + rows.length + ') ' : '') + BASE_TITLE;
      var ids = rows.map(function (x) { return x.id; });
      var first = SO.seen === null; var fresh = first ? rows : rows.filter(function (x) { return SO.seen.indexOf(x.id) < 0; });
      SO.seen = ids;
      var b = document.getElementById('ss-qalert');
      if (!rows.length) { if (b) b.style.display = 'none'; }
      else if (fresh.length || (b && b.style.display === 'none' && false)) {
        if (!b) { b = document.createElement('div'); b.id = 'ss-qalert'; b.style.cssText = 'position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:99999;background:#e03131;color:#fff;border-radius:14px;padding:12px 16px;font-weight:700;font-size:14px;box-shadow:0 6px 24px rgba(0,0,0,.25);cursor:pointer;display:flex;gap:12px;align-items:center;max-width:92vw'; document.body.appendChild(b); }
        var top = rows[0], nm = top.students && top.students.name ? top.students.name : '학생';
        b.innerHTML = '<span>📩 ' + (first ? '답변 대기 질문 ' + rows.length + '건' : '새 질문 · ' + esc(nm) + ': ' + esc(String(top.title || '질문').slice(0, 30)) + (fresh.length > 1 ? ' 외 ' + (fresh.length - 1) + '건' : '')) + '</span><span style="background:#fff;color:#e03131;border-radius:99px;padding:4px 12px;font-size:12.5px">확인하기</span><span id="ss-qalert-x" style="opacity:.8;padding:0 4px">✕</span>';
        b.style.display = 'flex';
        b.onclick = function (ev) {
          b.style.display = 'none'; if (ev.target && ev.target.id === 'ss-qalert-x') return;
          try { if (window.goView && document.getElementById('v-selfstudy')) goView('selfstudy'); } catch (e) {}
          S.stTab = 'ask'; S.selQ = top.id; if (S.host && document.body.contains(S.host)) render();
        };
        try { var ac = new (window.AudioContext || window.webkitAudioContext)(); var o = ac.createOscillator(), g = ac.createGain(); o.connect(g); g.connect(ac.destination); o.frequency.value = 880; g.gain.value = 0.05; o.start(); o.stop(ac.currentTime + 0.18); } catch (e) {}
      }
      var mounted = S.host && document.body.contains(S.host) && S.host.offsetParent !== null;
      var typing = document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
      if (fresh.length && !first && mounted && !typing && (S.stTab === 'ask' || S.stTab === 'live')) render();
    } catch (e) {}
  }
  if (!SO.timer) { SO.timer = setInterval(staffCheck, 20000); setTimeout(staffCheck, 5000); }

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

  /* 리포트 보강: 주차별 학습·과목 비중·질문 이해·주간 목표 */
  var SUBC = ['#0B7A6B', '#1b64da', '#e6a700', '#e0561f', '#7048e8', '#adb5bd'];
  function extraHTML(x) {
    if (!x) return ''; var h = '', wk = x.weekly || [], sj = x.subjects || [], q = x.q || {}, gl = x.goals || [];
    if (wk.length > 1) {
      var mx = 1; wk.forEach(function (w) { if (w.focus_sec > mx) mx = w.focus_sec; });
      h += '<h4>주차별 순공 시간</h4><div class="bars">' + wk.map(function (w) { return '<div style="height:' + Math.max(2, Math.round(w.focus_sec * 100 / mx)) + '%" title="' + w.w + '주 · ' + fmtDur(w.focus_sec) + '"></div>'; }).join('') + '</div><div class="blab">' + wk.map(function (w) { return '<span>' + String(w.w).slice(5).replace('-', '/') + '</span>'; }).join('') + '</div>'
        + '<div class="legend">' + wk.map(function (w) { return '<span>' + String(w.w).slice(5).replace('-', '/') + '주 ' + fmtDur(w.focus_sec) + '</span>'; }).join('') + '</div>';
    }
    var st = sj.reduce(function (a, y) { return a + y.study_sec; }, 0);
    if (st > 0) {
      h += '<h4>과목별 학습 비중</h4><div class="sbar">' + sj.map(function (y, i) { return '<i style="width:' + (y.study_sec * 100 / st).toFixed(1) + '%;background:' + SUBC[i % SUBC.length] + '"></i>'; }).join('') + '</div><div class="legend">'
        + sj.map(function (y, i) { return '<span><i style="background:' + SUBC[i % SUBC.length] + '"></i>' + esc(y.subject) + ' ' + fmtDur(y.study_sec) + ' (' + Math.round(y.study_sec * 100 / st) + '%)</span>'; }).join('') + '</div>';
    }
    if (q.total) h += '<h4>질문·이해 확인</h4><div class="kg"><div class="kp"><span>질문</span><b>' + q.total + '건</b></div><div class="kp"><span>해결 완료</span><b style="color:#12a150">' + (q.resolved || 0) + '건</b><small>학생 이해 확인 ' + (q.by_student || 0) + '건</small></div><div class="kp"><span>이해 확인 중</span><b>' + (q.checking || 0) + '건</b></div><div class="kp"><span>답변 대기</span><b>' + (q.waiting || 0) + '건</b></div></div>';
    gl = gl.filter(function (g) { return g.goal || g.total; });
    if (gl.length) h += '<h4>주간 목표와 계획 실천</h4><table class="rt"><tr><th>주 시작</th><th>주간 목표</th><th>완료</th></tr>' + gl.map(function (g) { return '<tr><td>' + String(g.week_start).slice(5).replace('-', '/') + '</td><td>' + esc(g.goal || '-') + '</td><td>' + (g.total ? g.done + ' / ' + g.total + '개 (' + Math.round(g.done * 100 / g.total) + '%)' : '-') + '</td></tr>'; }).join('') + '</table>';
    return h;
  }
  async function fetchExtra(r) {
    try { var x = await sbc().rpc('ss_report_extra', { p_student: r.student_id, p_start: r.period_start, p_end: r.period_end }); return x.error ? null : x.data; } catch (e) { return null; }
  }
  function reportCsv(r, name, ex) {
    var m = r.metrics || {}, p = m.plan || {}, q = m.q || {}, rows = [['순공 시간(분)', mins(m.focus_sec)], ['총 자습(분)', mins(m.total_sec)], ['자습한 날', (m.days_studied || 0) + '/' + (m.days || 0)], ['자세 유지율(%)', m.hold_pct == null ? '' : m.hold_pct], ['이탈 의심(분)', mins(m.distracted_sec)], ['졸음 의심(분)', mins(m.drowsy_sec)], ['자리 비움(분)', mins(m.away_sec)], ['계획 완료', (p.done || 0) + '/' + (p.total || 0)], ['계획 달성률(%)', p.rate == null ? '' : p.rate], ['질문(건)', q.total || 0], ['답변(건)', q.answered || 0]];
    if (ex) { (ex.weekly || []).forEach(function (w) { rows.push(['주차 ' + w.w + ' 순공(분)', mins(w.focus_sec)]); }); (ex.subjects || []).forEach(function (y) { rows.push(['과목 ' + y.subject + ' 학습(분)', mins(y.study_sec)]); }); (ex.goals || []).forEach(function (g) { rows.push(['주간 목표 ' + g.week_start, (g.goal || '') + ' (' + g.done + '/' + g.total + ')']); }); }
    rows.push(['선생님 종합 의견', r.comment || '']);
    downloadCSV((name || '학생') + '_' + KIND[r.kind] + '리포트_' + r.period_start + '.csv', ['항목', '값'], rows);
  }

  function reportHTML(r, name, opts, ex) {
    var m = r.metrics || {}, p = m.plan || {}, q = m.q || {}, pv = m.prev || {}, tot = m.total_sec || 0, h = '';
    h += '<div class="rp"><div class="rp-k">' + KIND[r.kind] + ' 학습 리포트</div><div class="rp-t">' + esc(name || '') + '</div><div class="rp-p">' + periodLabel(r) + (opts && opts.draft ? ' · <b style="color:#e8590c">초안 (아직 발송 전)</b>' : '') + '</div>';
    h += '<div class="kg">'
      + '<div class="kp"><span>순공 시간</span><b>' + fmtDur(m.focus_sec || 0) + '</b>' + pctDelta(m.focus_sec, pv.focus_sec) + '</div>'
      + '<div class="kp"><span>자습한 날</span><b>' + (m.days_studied || 0) + ' / ' + (m.days || 0) + '일</b><small>하루 평균 ' + fmtDur(m.avg_focus_per_day_sec || 0) + '</small></div>'
      + '<div class="kp"><span>학습 자세 유지율</span><b style="color:#0B7A6B">' + (m.hold_pct == null ? '-' : m.hold_pct + '%') + '</b>' + ptDelta(m.hold_pct, pv.hold_pct) + '</div>'
      + '<div class="kp"><span>계획 달성률</span><b style="color:#1b64da">' + (p.rate == null ? '-' : p.rate + '%') + '</b>' + (p.total ? '<small>' + p.done + ' / ' + p.total + '개 완료</small>' : '<small>확정된 계획 없음</small>') + '</div>'
      + '<div class="kp"><span>질문</span><b>' + (q.total || 0) + '건</b><small>답변 ' + (q.answered || 0) + '건' + (q.avg_answer_min ? ' · 평균 ' + q.avg_answer_min + '분' : '') + '</small></div>'
      + '<div class="kp"><span>자습 횟수</span><b>' + (m.sessions || 0) + '회</b></div>'
      + (m.att ? '<div class="kp"><span>관독 출석</span><b>' + ((m.att.ss_present || 0) + (m.att.ss_late || 0) + (m.att.ss_early || 0)) + '일</b><small>지각 ' + (m.att.ss_late || 0) + ' · 조퇴 ' + (m.att.ss_early || 0) + ' · 결석 ' + (m.att.ss_absent || 0) + '</small></div>'
        + '<div class="kp"><span>수업 출석부</span><b>' + ((m.att.class_present || 0) + (m.att.class_late || 0) + (m.att.class_early || 0)) + '회</b><small>지각 ' + (m.att.class_late || 0) + ' · 조퇴 ' + (m.att.class_early || 0) + ' · 결석 ' + (m.att.class_absent || 0) + '</small></div>' : '') + '</div>';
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
    h += extraHTML(ex);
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
    fetchExtra(r).then(function (ex) { if (ex && document.body.contains(ov)) { var b = ov.querySelector('#rp-body'); if (b) b.innerHTML = reportHTML(r, name, opts, ex); } });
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
    var cur = R.open && S.repCache[R.open], rex = null;
    if (cur) { rex = await fetchExtra(cur); S.rpx = rex; }
    if (cur) {
      o += '<div class="row rowb" style="margin-top:12px"><button class="btn sm" onclick="SS.rpBack()">‹ 목록</button><span class="chip ' + (cur.status === 'published' ? 'ok' : 'gr') + '">' + (cur.status === 'published' ? '발송됨 · ' + fdt(cur.published_at) : '초안') + '</span></div>';
      o += '<div style="margin-top:10px">' + reportHTML(cur, stu.name, { draft: cur.status !== 'published' }, rex) + '</div>';
      o += '<div class="card"><div class="h3">선생님 종합 의견</div><textarea id="rp-cm" rows="7" maxlength="2000" style="width:100%;margin-top:8px;border:1px solid #e5e8eb;border-radius:10px;padding:10px;font:inherit;font-size:13px" placeholder="학부모와 학생에게 전달할 종합 의견을 적어 주세요.">' + esc(cur.comment || '') + '</textarea>'
        + '<div class="row" style="margin-top:10px;gap:8px"><button class="btn sm" onclick="SS.rpDraft()">✍️ 초안 문구 넣기</button>' + (cur.status !== 'published' ? '<button class="btn sm" onclick="SS.rpRefresh()">↻ 수치 새로고침</button>' : '') + '<button class="btn sm" onclick="SS.rpPrint()">인쇄 / PDF</button><button class="btn sm" onclick="SS.rpCsv()">CSV</button></div>'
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
        + '<div style="margin-top:6px;font-size:13px">오늘 등원: ' + (ATTL[x.att_status] ? '<span class="chip ' + ATTL[x.att_status][1] + '">' + ATTL[x.att_status][0] + '</span>' + (x.att_in ? ' <span class="hint">' + hm(x.att_in) + '</span>' : '') : '<span class="chip gr">확인 전</span>') + '</div>'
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