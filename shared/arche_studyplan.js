/* ============================================================================
 * arche_studyplan.js · 학습 스케줄러 (자기주도학습 관리)
 * ----------------------------------------------------------------------------
 * 흐름 A: 학생 작성(또는 엑셀 업로드) → 제출 → 강사 조율(메시지·직접 수정) → 최종 확정 → 학생 완료체크·소감 → 강사 코멘트·응원
 * 흐름 B: 강사가 직접 작성(또는 엑셀 업로드) → 학생에게 보내기(학생 확인 대기) → 학생이 확인하고 [시작] = 확정 (또는 수정 요청 → 조율)
 * 의존 전역: window.sb, window._acadId, window._myUid, window._role('stu'|…), window._activeStudent,
 *            window._isOwner, window._myRole ('owner'|'manager'|'staff'…)
 * DB: study_mentees / study_plans / study_items / study_plan_msgs + RPC sp_set_status(submit|offer|accept|decline|revise|confirm|reopen), sp_my_mentor, sp_mentor_candidates
 * 엑셀: SheetJS(window.XLSX, 없으면 cdnjs에서 필요할 때 로드)
 * 제공: window.mountStudyPlanner(host)
 * ==========================================================================*/
(function(){
  "use strict";
  var DAYS=['월','화','수','목','금','토','일'];
  var SUBJ=['국어','수학','영어','과학','사회','기타'];
  var SJC={'국어':'k','수학':'m','영어':'e','과학':'s','사회':'h','기타':'x'};
  var CHEERS=['👏','🔥','💪','🌟','❤️'];
  var STATUS={draft:'작성 중',proposed:'강사 검토 대기',revising:'조율 중 (수정 요청)',confirmed:'최종 확정',offered:'학생 확인 대기'};

  function esc(s){ return (s==null?'':String(s)).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];}); }
  function sbc(){ return window.sb; }
  function pad(n){ return n<10?'0'+n:''+n; }
  function ymd(d){ return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate()); }
  function parseYmd(s){ var p=String(s).split('-'); return new Date(+p[0],+p[1]-1,+p[2]); }
  function addDays(d,n){ var x=new Date(d.getFullYear(),d.getMonth(),d.getDate()); x.setDate(x.getDate()+n); return x; }
  function todayStart(){ var n=new Date(); return new Date(n.getFullYear(),n.getMonth(),n.getDate()); }
  function isoDow(d){ return ((d.getDay()+6)%7)+1; }
  /* 계획 구간 = 시작일(week_start)부터 7일. dow(1=월..7=일)는 요일 그대로이고, 날짜는 시작일 이후 처음 오는 해당 요일 */
  function dateOf(start,dow){ var a=parseYmd(start); return addDays(a,(dow-isoDow(a)+7)%7); }
  function dowOrder(start){ var a=isoDow(parseYmd(start)),r=[],i; for(i=0;i<7;i++) r.push(((a-1+i)%7)+1); return r; }
  function md(d){ return (d.getMonth()+1)+'/'+d.getDate(); }
  function weekLabel(start){ var a=parseYmd(start),b=addDays(a,6); return md(a)+'('+DAYS[isoDow(a)-1]+') ~ '+md(b)+'('+DAYS[isoDow(b)-1]+')'; }
  function hhmm(t){ return t?String(t).slice(0,5):''; }
  /* 완료 시각 표시: '✓ 완료 10/30 14:32' (예정일 이후 완료면 '· 기한 후') */
  function doneTag(x,dt){
    if(!x.done||!x.done_at) return '';
    var d=new Date(x.done_at); if(isNaN(d)) return '';
    var late=ymd(d)>ymd(dt);
    return '<div class="dtm'+(late?' late':'')+'">✓ 완료 '+md(d)+' '+pad(d.getHours())+':'+pad(d.getMinutes())+(late?' · 기한 후 완료':'')+'</div>';
  }

  /* ----------------------------- 상태 ----------------------------- */
  var S={ host:null, ref:ymd(todayStart()), starts:[], sel:null, form:null, busy:false,
          mentees:[], cands:[], plans:{}, items:{}, cur:null, msgs:[], mentor:null, filter:'',
          vs:null, mv:false, nw:false, ns:null, finishing:false, nextNote:null,
          grp:'plain', ss:{} };   // grp=강사 목록 구분(all|plain=일반 스케줄러|ss=독학관리), ss=독학관리 참여 중인 학생 id 맵   // vs=강사가 보고 있는 계획 시작일, mv=시작일 변경 입력창, nw=새 계획 입력창, ns=새 계획 시작일, finishing=다음 주 계획 생성 중, nextNote=방금 자동 생성된 계획 id

  /* 학생의 계획 시작일 목록(오름차순)에서 '지금 보여줄 계획' 고르기: 오늘이 속한 계획 → 가장 가까운 예정 계획 → 가장 최근 지난 계획 */
  function pickStart(starts,t){
    if(!starts||!starts.length) return null;
    var i; for(i=starts.length-1;i>=0;i--){ if(starts[i]<=t&&t<=ymd(addDays(parseYmd(starts[i]),6))) return starts[i]; }
    var up=starts.filter(function(x){return x>t;}); if(up.length) return up[0];
    return starts[starts.length-1];
  }
  function defaultNs(){
    var n=ymd(todayStart());
    if(S.starts&&S.starts.length){ var e=ymd(addDays(parseYmd(S.starts[S.starts.length-1]),7)); if(e>n) n=e; }
    return n;
  }
  function weekShort(start){ var a=parseYmd(start),b=addDays(a,6); return md(a)+'~'+md(b); }

  /* 관리 학생 구분: 독학관리(selfstudy_participants) 참여 중인 학생 = '독학관리', 그 외 = '일반 스케줄러' */
  function isSS(m){ return !!S.ss[m.student_id]; }
  function baseList(){ var l=S.mentees; if(isMgr()&&S.filter) l=l.filter(function(m){return m.mentor_uid===S.filter;}); return l; }
  function mineList(){
    var b=baseList();
    if(S.embed) return b.filter(isSS);   // 독학관리 메뉴 안에 들어간 스케줄러: 독학관리 참여 학생만
    if(!S.ssN&&S.grp==='ss') return b;   // 독학관리 학생이 없으면 구분 없이 전체
    if(S.grp==='plain') return b.filter(function(m){return !isSS(m);});
    if(S.grp==='ss') return b.filter(isSS);
    return b;
  }
  function grpLoad(){ try{ var v=localStorage.getItem('spl_grp'); if(v==='all'||v==='plain'||v==='ss') S.grp=v; }catch(e){} }
  function grpSave(){ try{ localStorage.setItem('spl_grp',S.grp); }catch(e){} }
  function grpTabs(){
    var b=baseList(), n=b.length, nss=b.filter(isSS).length;
    if(S.embed||!S.ssN) return '';   // 독학관리 메뉴 안이거나 독학관리 참여 학생이 한 명도 없으면 구분 탭을 보여주지 않음
    function t(k,label,c){ return '<button class="btn sm'+(S.grp===k?' pri':'')+'" onclick="SPL.grp(\''+k+'\')">'+label+' '+c+'</button>'; }
    return '<div class="row" style="gap:6px;margin-top:8px">'+t('plain','일반',n-nss)+t('ss','📚 독학관리',nss)+t('all','전체',n)+'</div>';
  }
  function isStu(){ return window._role==='stu'; }
  function isMgr(){ return window._isOwner===true || window._myRole==='manager' || window._canManage===true; }
  function myUid(){ return window._myUid||null; }

  function toast(t,ms){
    var e=document.getElementById('spl-toast'); if(!e){ e=document.createElement('div'); e.id='spl-toast'; e.className='spl-toast'; document.body.appendChild(e); }
    e.textContent=t; e.classList.add('show'); clearTimeout(toast._t); toast._t=setTimeout(function(){ e.classList.remove('show'); },ms||1900);
  }
  function fail(r,fallback){ var m=(r&&r.error&&(r.error.message||r.error))||fallback||'처리하지 못했습니다.'; alert(m); }

  /* ----------------------------- 스타일 ----------------------------- */
  function css(){
    if(document.getElementById('spl-css')) return;
    var s=document.createElement('style'); s.id='spl-css';
    s.textContent=[
    '.spl{font-size:14px;line-height:1.5;color:var(--ink,#191f28)}',
    '.spl *{box-sizing:border-box}',
    '.spl button{font-family:inherit;cursor:pointer}',
    '.spl .card{background:#fff;border:1px solid #e5e8eb;border-radius:14px;padding:16px;margin-top:12px}',
    '.spl .row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}',
    '.spl .rowb{justify-content:space-between}',
    '.spl .h3{font-size:15px;font-weight:800;margin:0}',
    '.spl .hint{font-size:12px;color:#8b95a1}',
    '.spl .chip{display:inline-flex;align-items:center;font-size:11.5px;font-weight:800;padding:3px 9px;border-radius:99px;white-space:nowrap}',
    '.spl .c-draft{background:#eef0f3;color:#4e5968}.spl .c-proposed{background:#f0ebff;color:#6741d9}',
    '.spl .c-revising{background:#fff1e6;color:#e8590c}.spl .c-confirmed{background:#e6f6ec;color:#12a150}.spl .c-none{background:#f1f3f5;color:#8b95a1}',
    '.spl .c-offered{background:#e0f7fa;color:#0b7285}',
    '.spl .ssb{background:#eef1ff;color:#3b4cca;font-weight:800;font-size:10.5px;padding:1px 6px;border-radius:99px}',
    '.spl .btn{border:1px solid #e5e8eb;background:#fff;color:#191f28;padding:8px 14px;border-radius:9px;font-size:13px;font-weight:700}',
    '.spl .btn:hover{background:#f7f9fc}',
    '.spl .btn.pri{background:#1b64da;border-color:#1b64da;color:#fff}.spl .btn.pri:hover{background:#1757bd}',
    '.spl .btn.ok{background:#12a150;border-color:#12a150;color:#fff}',
    '.spl .btn.warn{border-color:#e8590c;color:#e8590c}',
    '.spl .btn.sm{padding:4px 10px;font-size:12px;border-radius:7px}',
    '.spl .btn[disabled]{opacity:.5;cursor:not-allowed}',
    '.spl .steps{display:flex;gap:6px;margin-top:12px;flex-wrap:wrap}',
    '.spl .step{flex:1;min-width:110px;border-radius:10px;padding:8px 11px;background:#f1f3f6;color:#8b95a1;font-size:12px;font-weight:700;border:1.5px solid transparent}',
    '.spl .step i{font-style:normal;display:block;font-size:10.5px;font-weight:600}',
    '.spl .step.done{background:#e6f6ec;color:#12a150}.spl .step.now{background:#e8f1ff;color:#1b64da;border-color:#1b64da}',
    '.spl .bar{height:9px;background:#edf0f4;border-radius:99px;overflow:hidden;margin-top:8px}',
    '.spl .bar>span{display:block;height:100%;background:linear-gradient(90deg,#4c9aff,#1b64da);border-radius:99px;transition:width .35s}',
    '.spl .bar.ok>span{background:linear-gradient(90deg,#51cf66,#12a150)}',
    '.spl .stat{display:flex;gap:20px;flex-wrap:wrap;margin-top:12px}',
    '.spl .stat b{font-size:19px;display:block}.spl .stat span{font-size:11.5px;color:#8b95a1}',
    '.spl .alert{display:flex;gap:10px;align-items:flex-start;background:#fff1e6;border:1px solid #ffc9a3;color:#8f3a05;border-radius:12px;padding:11px 14px;margin-top:12px;font-size:13px}',
    '.spl .alert.info{background:#e8f1ff;border-color:#b9d3ff;color:#174a9c}',
    '.spl .alert b{font-weight:800}',
    '.spl .board{display:grid;grid-template-columns:repeat(auto-fit,minmax(142px,1fr));gap:8px;margin-top:12px}',
    '.spl .day{background:#f8f9fb;border:1px solid #e5e8eb;border-radius:12px;padding:8px;min-height:140px;display:flex;flex-direction:column;gap:7px}',
    '.spl .day.today{border-color:#1b64da;background:#f3f8ff}',
    '.spl .dh{display:flex;justify-content:space-between;align-items:center;font-weight:800;font-size:13px}',
    '.spl .dh small{color:#8b95a1;font-weight:600;font-size:11px}',
    '.spl .day.today .dh span:first-child{color:#1b64da}',
    '.spl .it{background:#fff;border:1px solid #e5e8eb;border-radius:10px;padding:8px 9px;font-size:12.5px;position:relative}',
    '.spl .it.done{background:#f1faf4;border-color:#b7e4c7}.spl .it.late{border-color:#ffb98a;background:#fffaf5}',
    '.spl .it .t{font-weight:700;word-break:keep-all;padding-right:34px}',
    '.spl .it .m{color:#8b95a1;font-size:11px;margin-top:2px}',
    '.spl .sj{display:inline-block;font-size:10.5px;font-weight:800;padding:1px 7px;border-radius:99px;margin-right:4px}',
    '.spl .sj.k{background:#fff0f0;color:#c92a2a}.spl .sj.m{background:#e7f5ff;color:#1864ab}.spl .sj.e{background:#fff9db;color:#946200}',
    '.spl .sj.s{background:#ebfbee;color:#2b8a3e}.spl .sj.h{background:#f3f0ff;color:#5f3dc4}.spl .sj.x{background:#f1f3f5;color:#495057}',
    '.spl .chk{display:flex;gap:8px;align-items:flex-start;cursor:pointer}',
    '.spl .chk input{width:18px;height:18px;margin-top:1px;accent-color:#12a150;flex:none;cursor:pointer}',
    '.spl .tools{position:absolute;top:4px;right:5px;display:flex;gap:2px}',
    '.spl .tools button{border:0;background:transparent;color:#adb5bd;font-size:13px;line-height:1;padding:2px 3px}',
    '.spl .tools button:hover{color:#1b64da}.spl .tools button.x:hover{color:#e03131}',
    '.spl .add{border:1.5px dashed #c8d0da;background:transparent;color:#8b95a1;border-radius:10px;padding:6px;font-size:12px;font-weight:700}',
    '.spl .add:hover{border-color:#1b64da;color:#1b64da}',
    '.spl .frm{background:#fff;border:1.5px solid #1b64da;border-radius:10px;padding:8px;display:flex;flex-direction:column;gap:6px}',
    '.spl input[type=text],.spl input[type=time],.spl input[type=number],.spl select,.spl textarea{width:100%;border:1px solid #e5e8eb;border-radius:7px;padding:6px 8px;font:inherit;font-size:12.5px;background:#fff;color:#191f28}',
    '.spl textarea{resize:vertical;min-height:50px}',
    '.spl .two{display:grid;grid-template-columns:1fr 1fr;gap:6px}',
    '.spl .refl{margin-top:7px;background:#fff;border:1px dashed #9bd8b2;border-radius:8px;padding:6px 8px}',
    '.spl .refl label{font-size:10.5px;font-weight:800;color:#12a150;display:block;margin-bottom:3px}',
    '.spl .refl .txt{font-size:12px;color:#4e5968;white-space:pre-wrap}',
    '.spl .cm{margin-top:7px;background:#fff8e1;border:1px solid #f1dc9a;border-radius:8px;padding:6px 8px;font-size:12px}',
    '.spl .cm b{color:#b7791f;font-size:11px}',
    '.spl .cheers{display:flex;gap:3px;flex-wrap:wrap;margin-top:6px}',
    '.spl .cheers button{border:1px solid #e5e8eb;background:#fff;border-radius:99px;padding:2px 7px;font-size:14px}',
    '.spl .cheers button.on{background:#fff8e1;border-color:#f1c85a}',
    '.spl .late-tag{font-size:10.5px;font-weight:800;color:#e8590c}',
    '.spl .thread{display:flex;flex-direction:column;gap:8px;max-height:300px;overflow:auto;padding:2px;margin-top:8px}',
    '.spl .msg{max-width:86%;padding:8px 11px;border-radius:12px;font-size:13px;white-space:pre-wrap;word-break:break-word}',
    '.spl .msg .n{font-size:10.5px;font-weight:800;margin-bottom:1px;opacity:.75}',
    '.spl .msg.student{background:#e8f1ff;align-self:flex-start;border-top-left-radius:3px}',
    '.spl .msg.mentor{background:#fff3d6;align-self:flex-end;border-top-right-radius:3px}',
    '.spl .msg.sys{background:#f1f3f6;color:#4e5968;align-self:center;font-size:12px;text-align:center;max-width:96%}',
    '.spl .send{display:flex;gap:6px;margin-top:10px}',
    '.spl .send input{flex:1;border:1px solid #e5e8eb;border-radius:9px;padding:9px 11px;font:inherit;font-size:13px}',
    '.spl .mgrid{display:grid;grid-template-columns:290px minmax(0,1fr);gap:14px;margin-top:12px}',
    '.spl .sl{display:flex;flex-direction:column;gap:8px;margin-top:8px}',
    '.spl .si{border:1.5px solid #e5e8eb;background:#fff;border-radius:12px;padding:11px 12px;text-align:left;width:100%}',
    '.spl .si.on{border-color:#1b64da;background:#f3f8ff}',
    '.spl .si .nm{font-weight:800;display:flex;justify-content:space-between;align-items:center;gap:6px}',
    '.spl .si .mt{font-size:11.5px;color:#8b95a1;margin:2px 0 0}',
    '.spl .badge{background:#e03131;color:#fff;font-size:10.5px;font-weight:800;padding:1px 7px;border-radius:99px}',
    '.spl .kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-top:12px}',
    '.spl .kpi{background:#fff;border:1px solid #e5e8eb;border-radius:12px;padding:12px}',
    '.spl .kpi b{font-size:22px;display:block}.spl .kpi span{font-size:11.5px;color:#8b95a1}',
    '.spl .empty{border:1.5px dashed #d5dae1;border-radius:14px;padding:34px 20px;text-align:center;background:#fff;margin-top:12px;color:#4e5968}',
    '.spl .empty .big{font-size:30px}',
    '.spl .weeknav{display:flex;align-items:center;gap:8px}',
    '.spl .dtm{margin-top:4px;font-size:11.5px;font-weight:700;color:#12a150}','.spl .dtm.late{color:#e8590c}',
    '.spl .weeknav b{font-size:15px}',
    '.spl .ov{position:fixed;inset:0;background:rgba(15,20,30,.45);z-index:3000;display:flex;align-items:center;justify-content:center;padding:16px}',
    '.spl-ov{position:fixed;inset:0;background:rgba(15,20,30,.45);z-index:3000;display:flex;align-items:center;justify-content:center;padding:16px}',
    '.spl-ov .box{background:#fff;border-radius:16px;padding:20px;width:100%;max-width:460px;max-height:88vh;overflow:auto;font-size:14px}',
    '.spl-ov .box.wide{max-width:640px}',
    '.spl-ov .box *{box-sizing:border-box}',
    '.spl-ov .box h3{font-size:16px;font-weight:800;margin:0 0 10px}',
    '.spl-ov .box label{display:block;font-size:12px;font-weight:700;color:#4e5968;margin:10px 0 4px}',
    '.spl-ov .box input,.spl-ov .box select{width:100%;border:1px solid #e5e8eb;border-radius:8px;padding:8px 10px;font:inherit;font-size:13px}',
    '.spl-ov .lst{border:1px solid #e5e8eb;border-radius:10px;max-height:220px;overflow:auto;margin-top:6px}',
    '.spl-ov .lst div{padding:8px 11px;border-bottom:1px solid #f1f3f5;cursor:pointer;font-size:13px}',
    '.spl-ov .lst div:last-child{border-bottom:0}.spl-ov .lst div:hover{background:#f3f8ff}.spl-ov .lst div.on{background:#e8f1ff;font-weight:800}',
    '.spl-ov .btn{border:1px solid #e5e8eb;background:#fff;color:#191f28;padding:8px 14px;border-radius:9px;font-size:13px;font-weight:700;cursor:pointer;font-family:inherit}',
    '.spl-ov .btn.pri{background:#1b64da;border-color:#1b64da;color:#fff}.spl-ov .btn.ok{background:#12a150;border-color:#12a150;color:#fff}.spl-ov .btn.sm{padding:5px 10px;font-size:12px}',
    '.spl-ov .btn[disabled]{opacity:.45;cursor:not-allowed}',
    '.spl-ov .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}',
    '.spl-ov .hint{font-size:12px;color:#8b95a1}',
    '.spl-ov .pv{border:1px solid #e5e8eb;border-radius:10px;margin-top:10px;max-height:300px;overflow:auto}',
    '.spl-ov .pv table{width:100%;border-collapse:collapse;font-size:12.5px}.spl-ov .pv th{background:#f4f6f8;text-align:left;padding:6px 8px;position:sticky;top:0}.spl-ov .pv td{padding:6px 8px;border-top:1px solid #f1f3f5;vertical-align:top}',
    '.spl-ov .errs{background:#fff1e6;border:1px solid #ffc9a3;color:#8f3a05;border-radius:10px;padding:9px 12px;margin-top:10px;font-size:12.5px}',
    '.spl-ov .okb{background:#e6f6ec;border:1px solid #b7e4c7;color:#0b6b36;border-radius:10px;padding:9px 12px;margin-top:10px;font-size:12.5px}',
    '.spl-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#191f28;color:#fff;padding:10px 18px;border-radius:99px;font-size:13px;font-weight:700;opacity:0;pointer-events:none;transition:.25s;z-index:4000;max-width:90vw}',
    '.spl-toast.show{opacity:1}',
    '@media(max-width:900px){.spl .board{grid-template-columns:1fr}.spl .day{min-height:0}.spl .mgrid{grid-template-columns:1fr}.spl .kpis{grid-template-columns:repeat(2,1fr)}}'
    ].join('\n');
    document.head.appendChild(s);
  }

  /* ----------------------------- 계산 ----------------------------- */
  function rate(items){ var n=items.length,d=items.filter(function(x){return x.done;}).length; return {n:n,d:d,pct:n?Math.round(d*100/n):0}; }
  function minsDone(items){ return items.filter(function(x){return x.done;}).reduce(function(a,x){return a+(x.minutes||0);},0); }
  function lateItems(plan,items){
    if(!plan||plan.status!=='confirmed') return [];
    var t=todayStart();
    return items.filter(function(x){ return !x.done && dateOf(plan.week_start,x.dow)<t; });
  }
  function chip(s){ return '<span class="chip c-'+s+'">'+(STATUS[s]||'계획 없음')+'</span>'; }
  function sortItems(a){ return a.slice().sort(function(x,y){ return (x.dow-y.dow)||String(x.start_time||'').localeCompare(String(y.start_time||''))||(x.sort-y.sort); }); }

  /* ----------------------------- 공통 조각 ----------------------------- */
  function curWin(){
    var p=S.cur&&S.cur.plan; var st=p?p.week_start:S.ref;
    return {start:st,end:ymd(addDays(parseYmd(st),6)),plan:p};
  }
  function weekBar(){
    var t=ymd(todayStart());
    if(isStu()){
      var w=curWin(), has=w.start<=t&&t<=w.end, hasPrev=S.starts.some(function(x){return x<w.start;});
      return '<div class="weeknav"><button class="btn sm" '+(hasPrev?'':'disabled ')+'onclick="SPL.week(-1)">‹ 이전 계획</button><b>'+weekLabel(w.start)+(has?' · 오늘 포함':'')+'</b>'
        +'<button class="btn sm" onclick="SPL.week(1)">다음 7일 ›</button>'+(has?'':'<button class="btn sm" onclick="SPL.week(0)">오늘로</button>')+'</div>';
    }
    return '';
  }
  var DATE_CSS='border:1px solid #e5e8eb;border-radius:7px;padding:4px 7px;font:inherit;font-size:12.5px';
  /* 시작일 변경 입력줄 (강사·학생 공통) */
  function mvRow(plan){
    if(!S.mv||!plan) return '';
    return '<div class="row" style="gap:8px;margin-top:10px;background:#f3f8ff;border:1px solid #b9d3ff;border-radius:10px;padding:8px 10px"><b style="font-size:12.5px">📅 새 시작일</b>'
      +'<input type="date" id="spl-mv" value="'+plan.week_start+'" style="'+DATE_CSS+'">'
      +'<button class="btn pri sm" onclick="SPL.moveStart()">변경</button><button class="btn sm" onclick="SPL.toggleMv()">닫기</button>'
      +'<span class="hint">요일별 항목이 같은 간격만큼 함께 이동해요 (예: 11/21 토 → 11/23 월 시작이면 모든 항목이 +2일)</span></div>';
  }
  /* 강사용: 선택 학생의 계획 이동바 (이전/다음 계획 · 시작일 변경 · 새 계획) */
  function planBar(plan){
    var ws=plan.week_start, i=S.starts.indexOf(ws), t=ymd(todayStart());
    var has=ws<=t&&t<=ymd(addDays(parseYmd(ws),6));
    var h='<div class="weeknav" style="flex-wrap:wrap;margin-top:10px"><button class="btn sm" '+(i>0?'':'disabled ')+'onclick="SPL.week(-1)">‹ 이전 계획</button>'
      +'<b>'+weekLabel(ws)+(has?' · 오늘 포함':(ws>t?' · 예정':' · 지난 계획'))+'</b>'
      +'<button class="btn sm" '+(i>=0&&i<S.starts.length-1?'':'disabled ')+'onclick="SPL.week(1)">다음 계획 ›</button>'
      +(has?'':'<button class="btn sm" onclick="SPL.week(0)">오늘로</button>')
      +'<button class="btn sm" onclick="SPL.toggleMv()">📅 시작일 변경</button><button class="btn sm" onclick="SPL.toggleNw()">＋ 새 계획</button></div>';
    return h+mvRow(plan)+nwRow();
  }
  /* 강사용: 새 계획 생성 입력줄 (시작일 선택) */
  function nwRow(){
    if(!S.nw) return '';
    var v=S.ns||defaultNs();
    return '<div class="row" style="gap:8px;margin-top:10px;background:#f6fbf8;border:1px solid #b7e4c7;border-radius:10px;padding:8px 10px"><b style="font-size:12.5px">＋ 새 계획 시작일</b>'
      +'<input type="date" value="'+v+'" style="'+DATE_CSS+'" onchange="SPL.setNs(this.value)">'
      +'<button class="btn pri sm" onclick="SPL.newPlan()">초안 만들기</button><button class="btn sm" onclick="SPL.newPlan(true)">지난 계획 복사해서</button><button class="btn sm" onclick="SPL.toggleNw()">닫기</button></div>';
  }
  function stepper(plan){
    var s=plan?plan.status:'none', i=(s==='draft'||s==='none')?0:(s==='confirmed'?3:1);
    var L=[['① 작성','학생 또는 강사'],['② 확인·조율','제출/전달 후 상의'],['③ 확정','확인하고 시작'],['④ 실천·기록','체크·소감·코멘트']];
    return '<div class="steps">'+L.map(function(x,k){ var c=k<i?'done':(k===i?'now':''); return '<div class="step '+c+'">'+(k<i?'✓ ':'')+x[0]+'<i>'+x[1]+'</i></div>'; }).join('')+'</div>';
  }
  function progress(plan,items){
    var r=rate(items), l=lateItems(plan,items).length, mn=minsDone(items);
    return '<div class="card"><div class="row rowb"><div class="h3">주간 달성률</div><b style="font-size:20px;color:'+(r.pct>=70?'#12a150':'#1b64da')+'">'+r.pct+'%</b></div>'
      +'<div class="bar '+(r.pct>=70?'ok':'')+'"><span style="width:'+r.pct+'%"></span></div>'
      +'<div class="stat"><div><b>'+r.d+' / '+r.n+'</b><span>완료 / 전체 항목</span></div><div><b>'+Math.floor(mn/60)+'시간 '+(mn%60)+'분</b><span>실제 학습 시간</span></div>'
      +'<div><b style="color:'+(l?'#e8590c':'#12a150')+'">'+l+'개</b><span>기한 지난 미완료</span></div></div></div>';
  }
  function thread(msgs,ph){
    return '<div class="card"><div class="h3">📨 조율 대화 <span class="hint" style="font-weight:600">· 학생과 강사가 계획을 상의하는 공간</span></div><div class="thread" id="spl-thr">'
      +(msgs.length?msgs.map(function(m){
        return m.kind==='system'?'<div class="msg sys">'+esc(m.body)+'</div>':'<div class="msg '+(m.author_role==='student'?'student':'mentor')+'"><div class="n">'+esc(m.author_name||'')+'</div>'+esc(m.body)+'</div>';
      }).join(''):'<div class="hint" style="text-align:center;padding:10px">아직 대화가 없습니다.</div>')
      +'</div><div class="send"><input type="text" id="spl-mi" maxlength="500" placeholder="'+esc(ph)+'" onkeydown="if(event.key===\'Enter\')SPL.send()"><button class="btn pri" onclick="SPL.send()">보내기</button></div></div>';
  }
  function afterPaint(){ var t=document.getElementById('spl-thr'); if(t) t.scrollTop=t.scrollHeight; }
  function xlBtns(){ return '<button class="btn sm" onclick="SPL.tpl()">📥 엑셀 양식 받기</button><button class="btn sm" onclick="SPL.upload()">📤 엑셀로 올리기</button>'; }

  /* ----------------------------- 주간 보드 ----------------------------- */
  function wgoalRow(plan,editable){
    var g=plan.goal||'';
    return '<div class="row" style="gap:8px;margin:8px 0 2px;align-items:center"><span class="hint" style="font-weight:700">🎯 이번 주 목표</span>'
      +(editable?'<input type="text" maxlength="100" value="'+esc(g)+'" placeholder="예) 수학 오답노트 2회 + 영단어 매일 30개" onchange="SPL.wgoal(this.value)" style="flex:1;min-width:200px;border:1px solid #e5e8eb;border-radius:8px;padding:6px 10px;font:inherit;font-size:13px">'
        :'<span style="font-size:13px">'+(g?esc(g):'<span class="hint">아직 정하지 않았어요</span>')+'</span>')+'</div>';
  }
  function board(plan,items,me){
    var st=plan.status;
    var editable=(me==='stu')?(st==='draft'||st==='revising'):(st!=='confirmed');
    var conf=(st==='confirmed'), today=todayStart(), h='<div class="board">';
    var sorted=sortItems(items);
    dowOrder(plan.week_start).forEach(function(d,i){
      var dt=addDays(parseYmd(plan.week_start),i), isToday=(ymd(dt)===ymd(today));
      h+='<div class="day'+(isToday?' today':'')+'"><div class="dh"><span>'+DAYS[d-1]+(isToday?' · 오늘':'')+'</span><small>'+md(dt)+'</small></div>';
      sorted.filter(function(x){return x.dow===d;}).forEach(function(x){
        if(S.form&&S.form.id===x.id) h+=formHTML(S.form); else h+=itemHTML(plan,x,me,editable,conf,dt,today);
      });
      if(editable){
        if(S.form&&!S.form.id&&S.form.dow===d) h+=formHTML(S.form);
        else h+='<button class="add" onclick="SPL.form(null,'+d+')">+ 항목</button>';
      }
      h+='</div>';
    });
    return h+'</div>';
  }
  function formHTML(f){
    return '<div class="frm"><select id="spl-f-subj">'+SUBJ.map(function(k){return '<option'+(f.subject===k?' selected':'')+'>'+k+'</option>';}).join('')+'</select>'
      +'<input type="text" id="spl-f-title" maxlength="200" placeholder="무엇을 할까요? (예: 미분 유제 20문항)" value="'+esc(f.title||'')+'">'
      +'<div class="two"><input type="time" id="spl-f-time" value="'+esc(hhmm(f.start_time))+'"><input type="number" id="spl-f-min" min="1" max="720" placeholder="분" value="'+esc(f.minutes||'')+'"></div>'
      +'<div class="row" style="gap:6px"><button class="btn pri sm" onclick="SPL.saveItem()">'+(f.id?'저장':'추가')+'</button><button class="btn sm" onclick="SPL.cancel()">취소</button></div></div>';
  }
  function itemHTML(plan,x,me,editable,conf,dt,today){
    var isLate=conf&&!x.done&&dt<today;
    var canCheck=conf&&me==='stu'&&dt<=today;
    var h='<div class="it'+(x.done?' done':'')+(isLate?' late':'')+'">';
    if(editable) h+='<div class="tools"><button title="수정" onclick="SPL.form(\''+x.id+'\')">✎</button><button class="x" title="삭제" onclick="SPL.del(\''+x.id+'\')">×</button></div>';
    if(canCheck) h+='<label class="chk"><input type="checkbox" '+(x.done?'checked':'')+' onchange="SPL.toggle(\''+x.id+'\')"><span class="t">'+esc(x.title)+'</span></label>';
    else h+='<div class="t">'+(conf&&me==='men'?(x.done?'✅ ':'⬜ '):'')+esc(x.title)+'</div>';
    h+='<div class="m"><span class="sj '+(SJC[x.subject]||'x')+'">'+esc(x.subject||'기타')+'</span>'+(x.start_time?hhmm(x.start_time):'')+(x.minutes?' · '+x.minutes+'분':'')+(isLate?' <span class="late-tag">· 미완료</span>':'')+'</div>';
    h+=doneTag(x,dt);
    if(conf&&x.done){
      if(me==='stu'){
        h+='<div class="refl"><label>✍️ 오늘 인상 깊었던 점</label><textarea maxlength="500" placeholder="짧게 적어보세요 (선택)" onchange="SPL.refl(\''+x.id+'\',this.value)">'+esc(x.reflection||'')+'</textarea></div>';
        if(x.mentor_comment||x.cheer) h+='<div class="cm"><b>'+esc(x.cheer||'💬')+' '+esc(x.comment_by_name||'선생님')+'</b><div>'+esc(x.mentor_comment||'')+'</div></div>';
      } else {
        h+=x.reflection?'<div class="refl"><label>✍️ 학생 소감</label><div class="txt">'+esc(x.reflection)+'</div></div>':'<div class="m" style="margin-top:5px">소감 없음</div>';
        h+='<div class="cheers">'+CHEERS.map(function(c){return '<button class="'+(x.cheer===c?'on':'')+'" onclick="SPL.cheer(\''+x.id+'\',\''+c+'\')">'+c+'</button>';}).join('')+'</div>'
          +'<input type="text" maxlength="500" style="margin-top:6px" placeholder="짧은 코멘트 (Enter)" value="'+esc(x.mentor_comment||'')+'" onkeydown="if(event.key===\'Enter\')this.blur()" onchange="SPL.cm(\''+x.id+'\',this.value)">';
      }
    }
    if(conf&&!x.done){
      // 미완료 항목: 강사 독려 코멘트 (이모지 응원은 완료 항목 전용)
      if(me==='men'){
        h+='<input type="text" maxlength="500" style="margin-top:6px" placeholder="'+(isLate?'독려 메시지 (Enter)':'미리 남기는 한마디 (Enter)')+'" value="'+esc(x.mentor_comment||'')+'" onkeydown="if(event.key===\'Enter\')this.blur()" onchange="SPL.cm(\''+x.id+'\',this.value)">';
      } else if(x.mentor_comment){
        h+='<div class="cm"><b>💬 '+esc(x.comment_by_name||'선생님')+'</b><div>'+esc(x.mentor_comment)+'</div></div>';
      }
    }
    return h+'</div>';
  }

  /* ----------------------------- 데이터 로드 ----------------------------- */
  async function loadPlanFor(sid){
    // 기준일(S.ref)이 속한 7일 구간의 계획: week_start ∈ [ref-6, ref]
    var lo=ymd(addDays(parseYmd(S.ref),-6));
    var r=await sbc().from('study_plans').select('*').eq('student_id',sid).gte('week_start',lo).lte('week_start',S.ref).order('week_start',{ascending:false}).limit(1);
    if(r.error){ fail(r); return {plan:null,items:[],msgs:[]}; }
    var sr=await sbc().from('study_plans').select('week_start').eq('student_id',sid).order('week_start');
    S.starts=(sr.data||[]).map(function(x){return x.week_start;});
    var plan=r.data&&r.data[0]; if(!plan) return {plan:null,items:[],msgs:[]};
    var q=await Promise.all([
      sbc().from('study_items').select('*').eq('plan_id',plan.id).order('dow').order('start_time',{nullsFirst:true}),
      sbc().from('study_plan_msgs').select('*').eq('plan_id',plan.id).order('created_at')]);
    return { plan:plan, items:q[0].data||[], msgs:q[1].data||[] };
  }
  async function createPlan(sid,start){
    var st=start||S.ref, nxt=S.starts.filter(function(x){return x>st&&x<=ymd(addDays(parseYmd(st),6));})[0];
    if(nxt){ toast('다음 계획('+md(parseYmd(nxt))+' 시작)과 기간이 겹쳐요. 시작일을 '+md(addDays(parseYmd(nxt),-7))+' 이전으로 골라주세요.'); return null; }
    var r=await sbc().from('study_plans').insert({student_id:sid,week_start:st}).select().limit(1);
    if(r.error){ fail(r); return null; }
    return (r.data&&r.data[0])||{week_start:st};
  }
  async function copyPrev(sid,planId,start){
    var p=await sbc().from('study_plans').select('id,week_start').eq('student_id',sid).lt('week_start',start).order('week_start',{ascending:false}).limit(1);
    if(p.error){ fail(p); return; }
    if(!p.data||!p.data[0]){ toast('복사할 지난 계획이 없습니다.'); return; }
    var it=await sbc().from('study_items').select('dow,start_time,minutes,subject,title,detail,sort').eq('plan_id',p.data[0].id);
    if(it.error){ fail(it); return; }
    if(!it.data||!it.data.length){ toast('지난 계획에 항목이 없습니다.'); return; }
    var rows=it.data.map(function(x){ return {plan_id:planId,student_id:sid,dow:x.dow,start_time:x.start_time,minutes:x.minutes,subject:x.subject,title:x.title,detail:x.detail,sort:x.sort||0}; });
    var ins=await sbc().from('study_items').insert(rows);
    if(ins.error){ fail(ins); return; }
    toast('지난 계획('+weekLabel(p.data[0].week_start)+')을 요일 그대로 복사했어요.');
  }

  /* ----------------------------- 엑셀 양식·업로드 ----------------------------- */
  var XL_HEAD=['요일','시작시간','시간(분)','과목','학습 내용'];
  var XL_MAXROWS=150;
  function xlLoad(){
    if(window.XLSX) return Promise.resolve();
    return new Promise(function(ok,no){
      var s=document.createElement('script'); s.src='https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
      s.onload=function(){ ok(); }; s.onerror=function(){ no(new Error('엑셀 기능을 불러오지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.')); };
      document.head.appendChild(s);
    });
  }
  async function xlTemplate(){
    try{ await xlLoad(); }catch(e){ alert(e.message); return; }
    var X=window.XLSX, wb=X.utils.book_new();
    var rows=[XL_HEAD,
      ['월','16:00',90,'수학','(예시) 미분 유제 20문항 — 이 줄은 지우거나 덮어쓰세요'],
      ['월','19:00',60,'영어','(예시) 단어 30개 암기 + 지문 2개'],
      ['화','16:00',120,'국어','(예시) 비문학 지문 4개 풀이'],
      ['수','',60,'과학','(예시) 시작시간은 비워도 돼요'],
      ['토','10:00',180,'수학','(예시) 주간 오답 정리']];
    var ws=X.utils.aoa_to_sheet(rows); ws['!cols']=[{wch:8},{wch:12},{wch:12},{wch:10},{wch:56}];
    X.utils.book_append_sheet(wb,ws,'학습계획');
    var guide=[['학습 계획 엑셀 작성 방법'],[''],
      ['1. [학습계획] 시트에 한 줄에 학습 한 개씩 적어요. ("(예시)"로 시작하는 줄은 올릴 때 자동으로 빠져요)'],
      ['2. 요일 : 월·화·수·목·금·토·일 중 하나 (필수)'],
      ['3. 시작시간 : 14:00 처럼 적어요. 모르면 비워도 돼요.'],
      ['4. 시간(분) : 숫자만 (예: 90). 비워도 돼요. 1~720분.'],
      ['5. 과목 : 국어·수학·영어·과학·사회·기타 중 하나. 다르게 적으면 기타로 들어가요.'],
      ['6. 학습 내용 : 무엇을 할지 구체적으로 (필수, 200자 이내)'],
      ['7. 요일은 계획 시작일부터 7일 안의 해당 요일로 들어가요.'],
      ['8. 다 적었으면 앱의 [엑셀로 올리기]에서 이 파일을 올려요. 올리기 전에 내용을 한 번 더 확인할 수 있어요.']];
    var gs=X.utils.aoa_to_sheet(guide); gs['!cols']=[{wch:100}]; X.utils.book_append_sheet(wb,gs,'작성방법');
    X.writeFile(wb,'학습계획_양식.xlsx');
  }
  var DOWMAP={'월':1,'화':2,'수':3,'목':4,'금':5,'토':6,'일':7,'mon':1,'tue':2,'wed':3,'thu':4,'fri':5,'sat':6,'sun':7};
  function xlDow(v){
    var s=String(v==null?'':v).trim().toLowerCase(); if(!s) return 0;
    if(DOWMAP[s]) return DOWMAP[s];
    if(/^[월화수목금토일]요일$/.test(s)) return DOWMAP[s.charAt(0)];
    if(/^[a-z]{3,}$/.test(s) && DOWMAP[s.slice(0,3)]) return DOWMAP[s.slice(0,3)];
    return 0;
  }
  function xlTime(v){
    if(v==null||v==='') return {ok:true,v:null};
    if(typeof v==='number'){ if(v>=0&&v<1){ var mm=Math.round(v*1440); return {ok:true,v:pad(Math.floor(mm/60)%24)+':'+pad(mm%60)}; } return {ok:false}; }
    if(v instanceof Date) return {ok:true,v:pad(v.getHours())+':'+pad(v.getMinutes())};
    var s=String(v).trim(); if(!s) return {ok:true,v:null};
    var pm=/오후|pm/i.test(s), am=/오전|am/i.test(s);
    var m=s.match(/(\d{1,2})\s*[:시]\s*(\d{1,2})?/)||s.match(/^(\d{1,2})$/);
    if(!m) return {ok:false};
    var h=+m[1], mi=+(m[2]||0);
    if(pm&&h<12) h+=12; if(am&&h===12) h=0;
    if(h>23||mi>59) return {ok:false};
    return {ok:true,v:pad(h)+':'+pad(mi)};
  }
  function xlMin(v){
    if(v==null||v==='') return {ok:true,v:null};
    var n;
    if(typeof v==='number') n=Math.round(v);
    else {
      var s=String(v).trim(); if(!s) return {ok:true,v:null};
      var h=s.match(/(\d+(?:\.\d+)?)\s*시간/), mn=s.match(/(\d+)\s*분/);
      if(h||mn) n=Math.round((h?parseFloat(h[1])*60:0)+(mn?+mn[1]:0));
      else if(/^\d+$/.test(s)) n=+s; else return {ok:false};
    }
    return (n>=1&&n<=720)?{ok:true,v:n}:{ok:false};
  }
  function xlSubj(v){
    var s=String(v==null?'':v).trim(); if(!s) return '기타';
    if(SUBJ.indexOf(s)>=0) return s;
    var m={'국':'국어','수':'수학','영':'영어','과':'과학','사':'사회'}, k;
    for(k in m){ if(s.indexOf(k)===0) return m[k]; }
    if(/math/i.test(s)) return '수학'; if(/eng/i.test(s)) return '영어';
    return '기타';
  }
  function xlParse(buf){
    var X=window.XLSX, wb;
    try{ wb=X.read(buf,{type:'array'}); }catch(e){ return {error:'엑셀 파일을 읽지 못했어요. .xlsx 파일이 맞는지 확인해 주세요.'}; }
    var name=wb.SheetNames.filter(function(n){return /학습|계획|plan/i.test(n);})[0]||wb.SheetNames[0];
    var aoa=X.utils.sheet_to_json(wb.Sheets[name],{header:1,raw:true,defval:''});
    var hi=-1,i; for(i=0;i<Math.min(aoa.length,15);i++){ if(aoa[i].some(function(c){return String(c).replace(/\s/g,'')==='요일';})){ hi=i; break; } }
    if(hi<0) return {error:'[요일] 제목 줄을 찾지 못했어요. 앱에서 내려받은 양식을 사용해 주세요.'};
    var col={}; aoa[hi].forEach(function(c,k){
      var t=String(c).replace(/\s/g,'');
      if(t==='요일') col.dow=k; else if(/시작/.test(t)) col.time=k; else if(/시간|분/.test(t)&&col.min==null) col.min=k;
      else if(/과목/.test(t)) col.subj=k; else if(/내용|학습|할일/.test(t)&&col.title==null) col.title=k;
    });
    if(col.dow==null||col.title==null) return {error:'[요일]과 [학습 내용] 칸이 꼭 있어야 해요. 앱에서 내려받은 양식을 사용해 주세요.'};
    var items=[], errors=[];
    for(i=hi+1;i<aoa.length;i++){
      var row=aoa[i], cell=function(k){ return k==null?'':row[k]; };
      var title=String(cell(col.title)==null?'':cell(col.title)).trim();
      var empty=[col.dow,col.time,col.min,col.subj,col.title].every(function(k){ var v=cell(k); return v===''||v==null; });
      if(empty||/^\(예시\)/.test(title)) continue;
      var dow=xlDow(cell(col.dow)), tm=xlTime(cell(col.time)), mn=xlMin(cell(col.min)), why=[];
      if(!dow) why.push('요일을 확인해 주세요');
      if(!title) why.push('학습 내용이 비어 있어요'); else if(title.length>200) why.push('학습 내용이 200자를 넘어요');
      if(!tm.ok) why.push('시작시간을 확인해 주세요 (예: 14:00)');
      if(!mn.ok) why.push('시간(분)은 1~720 사이 숫자여야 해요');
      if(why.length){ errors.push({line:i+1,why:why.join(', ')}); continue; }
      items.push({line:i+1,dow:dow,time:tm.v,min:mn.v,subj:xlSubj(cell(col.subj)),title:title});
    }
    if(items.length>XL_MAXROWS) return {error:'한 번에 '+XL_MAXROWS+'개까지 올릴 수 있어요. (현재 '+items.length+'개)'};
    return {items:items,errors:errors};
  }
  /* 계획 생성/대체 + 항목 입력 + (선택) 상태 전환 */
  async function xlSave(sid,start,items,after){
    var stu=isStu();
    var lo=ymd(addDays(parseYmd(start),-6)), hi=ymd(addDays(parseYmd(start),6));
    var r=await sbc().from('study_plans').select('id,week_start,status').eq('student_id',sid).gte('week_start',lo).lte('week_start',hi);
    if(r.error){ fail(r); return false; }
    var ex=r.data&&r.data[0], pid, note='';
    if(ex){
      if(ex.status==='confirmed'){ alert(weekLabel(ex.week_start)+' 기간에는 이미 확정된 계획이 있어요.'+(stu?'\n선생님께 "다시 조율하기"를 요청해 주세요.':'\n[다시 조율하기]로 되돌린 뒤 올려 주세요.')); return false; }
      if(stu&&(ex.status==='proposed'||ex.status==='offered')){ alert('선생님이 검토 중인 계획이라 지금은 바꿀 수 없어요.'); return false; }
      if(!confirm(weekLabel(ex.week_start)+' 기간에 이미 작성된 계획이 있어요.\n기존 항목을 모두 지우고 엑셀 내용으로 바꿀까요?')) return false;
      var d=await sbc().from('study_items').delete().eq('plan_id',ex.id); if(d.error){ fail(d); return false; }
      pid=ex.id; start=ex.week_start;
    } else {
      var ins=await sbc().from('study_plans').insert({student_id:sid,week_start:start}).select().limit(1);
      if(ins.error){ fail(ins); return false; }
      pid=ins.data[0].id;
    }
    var rows=items.map(function(x,k){ return {plan_id:pid,student_id:sid,dow:x.dow,start_time:x.time,minutes:x.min,subject:x.subj,title:x.title,sort:k}; });
    var ii=await sbc().from('study_items').insert(rows); if(ii.error){ fail(ii); return false; }
    S.ref=start; if(!isStu()) S.vs=start;
    if(after){
      if(!ex||ex.status==='draft'||ex.status==='revising'){
        var s2=await sbc().rpc('sp_set_status',{p_plan:pid,p_action:after}); if(s2.error){ fail(s2); return true; }
        note=after==='submit'?'선생님께 제출했어요':'학생에게 보냈어요 (학생이 확인하면 시작돼요)';
      } else note='계획 내용을 바꿨어요 (현재 상태는 그대로예요)';
    } else note='초안으로 저장했어요';
    toast(items.length+'개 항목 · '+note);
    return true;
  }
  function upDefault(){
    if(isStu()) return S.ref;
    var p=S.cur&&S.cur.plan; return p?p.week_start:(S.ns||defaultNs());
  }
  function openUpload(){
    var sid=curStudentId(); if(!sid){ toast('학생을 먼저 선택해 주세요.'); return; }
    var stu=isStu(), parsed=null;
    var ov=document.createElement('div'); ov.className='spl-ov'; ov.id='spl-uov';
    ov.innerHTML='<div class="box wide"><h3>📤 엑셀로 학습 계획 올리기</h3>'
      +'<div class="hint">양식은 [📥 엑셀 양식 받기]로 내려받아 작성해요. 올리기 전에 내용을 확인할 수 있어요.</div>'
      +'<div class="row" style="margin-top:8px"><button class="btn sm" id="spl-ut">📥 엑셀 양식 받기</button></div>'
      +'<label>계획 시작일 (이 날부터 7일)</label><input type="date" id="spl-ud" value="'+upDefault()+'">'
      +'<label>엑셀 파일 (.xlsx)</label><input type="file" id="spl-uf" accept=".xlsx,.xls">'
      +'<div id="spl-upv"></div>'
      +'<div class="row" style="justify-content:flex-end;margin-top:16px"><button class="btn" id="spl-ux">취소</button>'
      +'<button class="btn" id="spl-us" disabled>초안으로 저장</button>'
      +'<button class="btn '+(stu?'pri':'ok')+'" id="spl-un" disabled>'+(stu?'저장하고 선생님께 제출':'저장하고 학생에게 보내기')+'</button></div></div>';
    document.body.appendChild(ov);
    var close=function(){ ov.remove(); };
    ov.addEventListener('click',function(e){ if(e.target===ov) close(); });
    ov.querySelector('#spl-ux').onclick=close;
    ov.querySelector('#spl-ut').onclick=xlTemplate;
    var bs=ov.querySelector('#spl-us'), bn=ov.querySelector('#spl-un');
    ov.querySelector('#spl-uf').onchange=async function(){
      var f=this.files&&this.files[0], pv=ov.querySelector('#spl-upv'); parsed=null; bs.disabled=true; bn.disabled=true;
      if(!f) { pv.innerHTML=''; return; }
      pv.innerHTML='<div class="hint" style="margin-top:10px">읽는 중…</div>';
      try{ await xlLoad(); }catch(e){ pv.innerHTML='<div class="errs">'+esc(e.message)+'</div>'; return; }
      var buf; try{ buf=await f.arrayBuffer(); }catch(e){ pv.innerHTML='<div class="errs">파일을 읽지 못했어요.</div>'; return; }
      var res=xlParse(buf);
      if(res.error){ pv.innerHTML='<div class="errs">'+esc(res.error)+'</div>'; return; }
      var h='';
      if(res.errors.length) h+='<div class="errs"><b>확인이 필요한 줄 '+res.errors.length+'개는 제외돼요.</b><br>'+res.errors.slice(0,8).map(function(e){ return e.line+'번째 줄: '+esc(e.why); }).join('<br>')+(res.errors.length>8?'<br>…':'')+'<br>엑셀을 고쳐서 다시 올리면 모두 포함할 수 있어요.</div>';
      if(!res.items.length){ pv.innerHTML=h+'<div class="errs">올릴 수 있는 학습 항목이 없어요.</div>'; return; }
      var cnt={}; res.items.forEach(function(x){ cnt[x.dow]=(cnt[x.dow]||0)+1; });
      h+='<div class="okb"><b>'+res.items.length+'개 항목</b>을 읽었어요 · '+DAYS.map(function(d,k){ return cnt[k+1]?d+' '+cnt[k+1]:''; }).filter(Boolean).join(' · ')+'</div>';
      var sorted=res.items.slice().sort(function(a,b){ return (a.dow-b.dow)||String(a.time||'').localeCompare(String(b.time||'')); });
      h+='<div class="pv"><table><tr><th>요일</th><th>시간</th><th>과목</th><th>학습 내용</th></tr>'
        +sorted.slice(0,60).map(function(x){ return '<tr><td>'+DAYS[x.dow-1]+'</td><td>'+(x.time||'')+(x.min?' · '+x.min+'분':'')+'</td><td>'+esc(x.subj)+'</td><td>'+esc(x.title)+'</td></tr>'; }).join('')
        +(sorted.length>60?'<tr><td colspan="4" class="hint">… 외 '+(sorted.length-60)+'개</td></tr>':'')+'</table></div>';
      pv.innerHTML=h; parsed=res.items; bs.disabled=false; bn.disabled=false;
    };
    var go=async function(after){
      if(!parsed||!parsed.length) return;
      var d=ov.querySelector('#spl-ud').value; if(!/^\d{4}-\d{2}-\d{2}$/.test(d||'')){ alert('계획 시작일을 선택해 주세요.'); return; }
      bs.disabled=true; bn.disabled=true;
      var ok=await xlSave(sid,d,parsed,after);
      if(ok){ close(); render(); } else { bs.disabled=false; bn.disabled=false; }
    };
    bs.onclick=function(){ go(null); };
    bn.onclick=function(){ go(stu?'submit':'offer'); };
  }

  /* ----------------------------- 학생 화면 ----------------------------- */
  async function renderStudent(){
    var h=S.host, stu=window._activeStudent;
    if(!stu){ h.innerHTML='<div class="spl"><div class="empty">학생 정보를 불러오지 못했습니다. 새로고침 후 다시 시도해 주세요.</div></div>'; return; }
    var mr=await sbc().rpc('sp_my_mentor'); var mentor=mr.data&&mr.data[0];
    if(!mentor||!mentor.active){
      h.innerHTML='<div class="spl"><div class="hint" style="font-weight:800;letter-spacing:1px;color:#1b64da">STUDY PLANNER</div><div style="font-size:22px;font-weight:800;margin:2px 0 4px">나의 학습 스케줄러</div>'
        +'<div class="empty"><div class="big">🗓️</div><div style="font-weight:800;font-size:15px;margin-top:6px">아직 학습 스케줄러 대상이 아니에요</div><div class="hint" style="margin-top:6px">자기주도학습 관리가 필요하면 담당 선생님께 신청해 보세요.</div></div></div>';
      return;
    }
    S.mentor=mentor;
    var d=await loadPlanFor(stu.id); S.cur=d; S.msgs=d.msgs;
    var plan=d.plan, items=d.items, late=lateItems(plan,items), o='';
    o+='<div class="spl"><div class="hint" style="font-weight:800;letter-spacing:1px;color:#1b64da">STUDY PLANNER</div><div style="font-size:22px;font-weight:800;margin:2px 0 4px">나의 학습 스케줄러</div>'
      +'<div style="color:#4e5968;font-size:13px">담당 선생님과 상의해서 오늘부터 7일간의 자기주도학습 계획을 만들고, 매일 실천한 만큼 체크해요.</div>';
    o+='<div class="card"><div class="row rowb">'+weekBar()+chip(plan?plan.status:'none')+'</div>'
      +'<div class="hint" style="margin-top:8px">담당 선생님 : '+esc(mentor.mentor_name)+(mentor.goal?' · 목표 : '+esc(mentor.goal):'')+'</div>'+stepper(plan)+'</div>';
    if(!plan){
      o+='<div class="empty"><div class="big">✏️</div><div style="font-weight:800;font-size:15px;margin-top:6px">이 기간의 계획이 아직 없어요</div><div class="hint" style="margin:6px 0 10px">시작일부터 7일 동안의 공부 계획을 직접 짜거나, 선생님과 함께 만든 엑셀을 올려 보세요.</div>'
        +'<div class="row" style="justify-content:center;margin-bottom:10px"><span class="hint">시작일</span><input type="date" value="'+S.ref+'" style="border:1px solid #e5e8eb;border-radius:7px;padding:5px 8px;font:inherit;font-size:13px" onchange="SPL.setRef(this.value)"></div>'
        +'<div class="row" style="justify-content:center"><button class="btn pri" onclick="SPL.newPlan()">계획 만들기</button><button class="btn" onclick="SPL.newPlan(true)">지난 계획 복사해서 시작</button></div>'
        +'<div class="row" style="justify-content:center;margin-top:8px">'+xlBtns()+'</div></div></div>';
      h.innerHTML=o; return;
    }
    var st=plan.status;
    if(st==='confirmed'&&late.length) o+='<div class="alert"><div style="font-size:18px">⏰</div><div><b>아직 체크하지 않은 학습이 '+late.length+'개 있어요.</b><br>'
      +late.map(function(x){return DAYS[x.dow-1]+' · '+esc(x.title);}).join('<br>')+'<br><span style="opacity:.8">했다면 체크하고, 못 했다면 선생님께 메시지로 알려주세요.</span></div></div>';
    if(st==='draft') o+='<div class="alert info"><div style="font-size:18px">✏️</div><div><b>요일별로 학습 계획을 직접 짜 보세요.</b><br>다 짰으면 [선생님께 제출]을 눌러요. 선생님과 상의해서 최종 확정해요. (엑셀로 올려도 돼요)</div></div>';
    if(st==='proposed') o+='<div class="alert info"><div style="font-size:18px">⏳</div><div><b>선생님이 계획을 검토하고 있어요.</b><br>검토 중에는 수정할 수 없어요. 궁금한 점은 아래 대화로 남겨주세요.</div></div>';
    if(st==='revising') o+='<div class="alert"><div style="font-size:18px">🛠️</div><div><b>선생님과 계획을 조율하는 중이에요.</b><br>아래 대화를 확인하고 계획을 고친 뒤 다시 제출해요.</div></div>';
    if(st==='offered') o+='<div class="alert info"><div style="font-size:18px">📩</div><div><b>선생님이 학습 계획을 보냈어요.</b><br>아래 계획표를 확인하고, 괜찮으면 <b>[이 계획으로 시작]</b>을 눌러 주세요. 고치고 싶은 부분이 있으면 <b>[수정 요청]</b>을 눌러 주세요.'
      +'<div class="row" style="margin-top:8px;gap:8px"><button class="btn ok" onclick="SPL.act(\'accept\')">이 계획으로 시작</button><button class="btn warn" onclick="SPL.act(\'decline\')">수정 요청</button></div></div></div>';
    if(S.nextNote&&S.nextNote===plan.id&&st==='draft') o+='<div class="alert info"><div style="font-size:18px">🎉</div><div><b>이번 주 학습 완료! 다음 주 계획 초안을 만들어 두었어요.</b><br>지난주 계획을 그대로 가져왔어요. 이번 주에 맞게 고친 뒤 [선생님께 제출]을 눌러 주세요.</div></div>';
    if(st==='confirmed'&&canFinishWeek(plan)) o+='<div class="alert info"><div style="font-size:18px">🏁</div><div><b>이번 주 마지막 날이에요.</b><br>학습을 모두 마쳤다면 바로 다음 주 계획을 만들 수 있어요.'
      +'<div class="row" style="margin-top:8px;gap:8px"><button class="btn ok" onclick="SPL.finishWeek()">✅ 이번 주 마무리하고 다음 주 계획 만들기</button></div></div></div>';
    if(st==='confirmed') o+=progress(plan,items);
    o+='<div class="card"><div class="row rowb"><div class="h3">계획표 <span class="hint" style="font-weight:600">· '+weekLabel(plan.week_start)+'</span></div>';
    if(st==='draft'||st==='revising'){
      o+='<div class="row" style="gap:8px">'+(items.length?'':'<button class="btn sm" onclick="SPL.copyPrev()">지난 계획 복사</button>')+xlBtns()+'<button class="btn sm" onclick="SPL.toggleMv()">📅 시작일 변경</button><button class="btn pri" onclick="SPL.act(\'submit\')">선생님께 제출</button></div>';
    }
    o+='</div>'+((st==='draft'||st==='revising')?mvRow(plan):'')+wgoalRow(plan,st==='draft'||st==='revising')+board(plan,items,'stu')+'</div>';
    o+=thread(d.msgs,'선생님께 하고 싶은 말을 적어보세요')+'</div>';
    h.innerHTML=o; afterPaint();
  }

  /* ----------------------------- 강사 화면 ----------------------------- */
  async function renderMentor(){
    var h=S.host;
    var r=await sbc().from('study_mentees').select('*, students(id,name,grade,school)').eq('active',true).order('created_at');
    if(r.error){ h.innerHTML='<div class="spl"><div class="empty">불러오지 못했습니다: '+esc(r.error.message)+'</div></div>'; return; }
    S.mentees=(r.data||[]).filter(function(m){return m.students;});
    var cr=await sbc().rpc('sp_mentor_candidates'); S.cands=cr.data||[];
    var ids=S.mentees.map(function(m){return m.student_id;});
    S.ss={}; S.ssN=0;
    if(ids.length){
      try{
        var sp=await sbc().from('selfstudy_participants').select('student_id,active,ended_at').in('student_id',ids);
        (sp.data||[]).forEach(function(x){ if(x.active&&!x.ended_at) S.ss[x.student_id]=1; });
        S.ssN=Object.keys(S.ss).length;
      }catch(e){ S.ss={}; S.ssN=0; }
    }
    S.plans={}; S.items={};
    if(ids.length){
      // 목록·KPI용: 학생별 '지금 보여줄 계획'(오늘 포함 → 가장 가까운 예정 → 최근 지난 계획). 최근 60일 이후 계획만 조회
      var tdy=ymd(todayStart());
      var pr=await sbc().from('study_plans').select('*').gte('week_start',ymd(addDays(todayStart(),-60))).in('student_id',ids).order('week_start');
      var byS={}; (pr.data||[]).forEach(function(p){ (byS[p.student_id]=byS[p.student_id]||[]).push(p); });
      var pids=[];
      ids.forEach(function(sid){
        var l=byS[sid]||[]; var st=pickStart(l.map(function(x){return x.week_start;}),tdy);
        if(st){ var p=l.filter(function(x){return x.week_start===st;})[0]; S.plans[sid]=p; pids.push(p.id); }
      });
      if(pids.length){
        var ir=await sbc().from('study_items').select('*').in('plan_id',pids);
        (ir.data||[]).forEach(function(x){ (S.items[x.plan_id]=S.items[x.plan_id]||[]).push(x); });
      }
    }
    var mine=mineList();
    if(!S.sel||!mine.some(function(m){return m.student_id===S.sel;})) S.sel=mine[0]?mine[0].student_id:null;
    var detail=null;
    if(S.sel){ detail=await loadDetail(S.sel); S.cur=detail; S.msgs=detail.msgs; }
    paintMentor(mine,detail);
  }
  /* 선택한 학생의 계획 상세: S.vs(보고 있는 시작일)가 있으면 그 계획, 없으면 자동 선택. 기준일(오늘) 제한 없이 학생의 모든 계획에서 고름 */
  async function loadDetail(sid){
    var sr=await sbc().from('study_plans').select('*').eq('student_id',sid).order('week_start');
    if(sr.error){ fail(sr); S.starts=[]; return {plan:null,items:[],msgs:[]}; }
    var all=sr.data||[]; S.starts=all.map(function(x){return x.week_start;});
    var ws=(S.vs&&S.starts.indexOf(S.vs)>=0)?S.vs:pickStart(S.starts,ymd(todayStart()));
    var plan=ws?all.filter(function(x){return x.week_start===ws;})[0]:null;
    if(!plan) return {plan:null,items:[],msgs:[]};
    var q=await Promise.all([
      sbc().from('study_items').select('*').eq('plan_id',plan.id).order('dow').order('start_time',{nullsFirst:true}),
      sbc().from('study_plan_msgs').select('*').eq('plan_id',plan.id).order('created_at')]);
    return { plan:plan, items:q[0].data||[], msgs:q[1].data||[] };
  }
  function mentorName(uid){ var c=S.cands.filter(function(x){return x.uid===uid;})[0]; return c?c.name:'담당 선생님'; }

  function paintMentor(mine,detail){
    var h=S.host, o='', wait=0, lateTot=0, tot=0, dn=0, alerts=[];
    mine.forEach(function(m){
      var p=S.plans[m.student_id], it=p?(S.items[p.id]||[]):[], nm=m.students.name;
      if(p&&p.status==='confirmed'){ var r=rate(it); tot+=r.n; dn+=r.d; }
      if(p&&p.status==='proposed'){ wait++; alerts.push('<b>'+esc(nm)+'</b> 계획 제출 — 검토·확정이 필요해요'); }
      var l=lateItems(p,it); lateTot+=l.length;
      if(l.length) alerts.push('<b>'+esc(nm)+'</b> '+l.length+'개 미완료 ('+l.slice(0,3).map(function(x){return DAYS[x.dow-1]+' '+esc(x.title);}).join(', ')+(l.length>3?' 외':'')+')');
    });
    o+='<div class="spl"><div class="hint" style="font-weight:800;letter-spacing:1px;color:#1b64da">STUDY PLANNER · MENTOR</div><div style="font-size:22px;font-weight:800;margin:2px 0 4px">학습 스케줄러 — 자기주도 관리</div>'
      +'<div style="color:#4e5968;font-size:13px">담당 학생의 주간 계획을 조율·확정하고, 학생이 완료한 학습에 코멘트와 응원을 남겨요.</div>';
    o+='<div class="row rowb" style="margin-top:12px"><span class="hint">학생을 선택하면 그 학생의 계획 시작일부터 7일이 표시돼요 (오늘 기준 · 예정 계획 포함)</span><button class="btn sm" onclick="SPL.reload()">↻ 새로고침</button></div>';
    o+='<div class="kpis"><div class="kpi"><b>'+mine.length+'명</b><span>관리 대상 학생</span></div>'
      +'<div class="kpi"><b style="color:'+(wait?'#6741d9':'inherit')+'">'+wait+'명</b><span>검토 대기 중인 계획</span></div>'
      +'<div class="kpi"><b>'+(tot?Math.round(dn*100/tot):0)+'%</b><span>확정 계획 평균 달성률</span></div>'
      +'<div class="kpi"><b style="color:'+(lateTot?'#e8590c':'#12a150')+'">'+lateTot+'개</b><span>기한 지난 미완료</span></div></div>';
    if(alerts.length) o+='<div class="alert"><div style="font-size:18px">🔔</div><div><b>확인이 필요한 항목</b><br>'+alerts.join('<br>')+'</div></div>';
    o+='<div class="mgrid"><div><div class="row rowb" style="margin-top:4px"><div class="h3">관리 대상 학생</div>'+((S.embed||(S.grp==='ss'&&S.ssN))?'':'<button class="btn sm" onclick="SPL.addMentee()">+ 학생 추가</button>')+'</div>';
    o+=grpTabs();
    if(!S.embed&&S.grp==='ss'&&S.ssN) o+='<div class="hint" style="margin-top:8px">독학관리 참여 학생이에요. 참여 지정·해제는 [독학관리] 메뉴에서 해요.</div>';
    if(isMgr()&&S.cands.length>1){
      var owners={}; S.mentees.forEach(function(m){owners[m.mentor_uid]=1;});
      o+='<select style="margin-top:8px;width:100%;border:1px solid #e5e8eb;border-radius:8px;padding:7px 9px;font:inherit;font-size:12.5px" onchange="SPL.filter(this.value)"><option value="">담당 강사: 전체</option>'
        +S.cands.filter(function(c){return owners[c.uid];}).map(function(c){return '<option value="'+c.uid+'"'+(S.filter===c.uid?' selected':'')+'>'+esc(c.name)+'</option>';}).join('')+'</select>';
    }
    o+='<div class="sl">';
    if(!mine.length) o+='<div class="empty" style="margin-top:0;padding:22px 12px"><div class="hint">'+((S.embed||(S.grp==='ss'&&S.ssN))?'독학관리 참여 학생이 없습니다.<br>[+ 참여 학생 지정]으로 먼저 지정해 주세요.':'관리 대상 학생이 없습니다.<br>[+ 학생 추가]로 지정해 주세요.')+'</div></div>';
    mine.forEach(function(m){
      var p=S.plans[m.student_id], it=p?(S.items[p.id]||[]):[], r=rate(it), l=lateItems(p,it).length;
      o+='<button class="si'+(S.sel===m.student_id?' on':'')+'" onclick="SPL.pick(\''+m.student_id+'\')"><div class="nm"><span>'+esc(m.students.name)+' <small style="color:#8b95a1;font-weight:600">'+esc(m.students.grade||'')+'</small>'+(isSS(m)?' <small class="ssb">📚 독학</small>':'')+'</span>'+(l?'<span class="badge">'+l+'</span>':'')+'</div>'
        +'<div class="mt">'+(p?weekShort(p.week_start)+' · '+STATUS[p.status]:'계획 없음')+(p&&p.status==='confirmed'?' · '+r.d+'/'+r.n+' 완료':'')+(isMgr()?' · '+esc(mentorName(m.mentor_uid)):'')+'</div>'
        +'<div class="bar'+(r.pct>=70?' ok':'')+'"><span style="width:'+(p&&p.status==='confirmed'?r.pct:0)+'%"></span></div></button>';
    });
    o+='</div></div><div>';
    if(!S.sel){ o+='<div class="empty" style="margin-top:4px"><div class="big">🗓️</div><div style="margin-top:6px">왼쪽에서 학생을 선택하거나 새로 추가하세요.</div></div>'; }
    else {
      var m=S.mentees.filter(function(x){return x.student_id===S.sel;})[0], plan=detail&&detail.plan, items=detail?detail.items:[];
      o+='<div class="card" style="margin-top:4px"><div class="row rowb"><div><div style="font-weight:800;font-size:16px">'+esc(m.students.name)+' · '+esc(m.students.grade||'')+(m.students.school?' · '+esc(m.students.school):'')+(isSS(m)?' <span class="ssb">📚 독학관리</span>':'')+'</div>'
        +'<div class="row" style="gap:6px;margin-top:6px"><span class="hint">목표</span><input type="text" id="spl-goal" maxlength="100" style="width:260px;max-width:100%;border:1px solid #e5e8eb;border-radius:7px;padding:5px 8px;font:inherit;font-size:12.5px" value="'+esc(m.goal||'')+'" placeholder="학습 목표 (선택)" onchange="SPL.goal(this.value)"></div></div>'
        +'<div class="row" style="gap:8px">'+chip(plan?plan.status:'none')
        +(isMgr()?'<select style="border:1px solid #e5e8eb;border-radius:7px;padding:5px 8px;font:inherit;font-size:12px" onchange="SPL.mentor(this.value)">'+S.cands.map(function(c){return '<option value="'+c.uid+'"'+(c.uid===m.mentor_uid?' selected':'')+'>'+esc(c.name)+'</option>';}).join('')+'</select>':'')
        +'<button class="btn sm" onclick="SPL.release()">관리 해제</button></div></div>'+stepper(plan)+'</div>';
      if(!plan){
        o+='<div class="empty"><div class="big">📝</div><div style="font-weight:800;margin-top:6px">아직 계획이 없어요</div><div class="hint" style="margin:6px 0 10px">학생이 작성하면 여기에 표시돼요. 강사가 먼저 초안을 만들거나, 학생과 함께 만든 엑셀을 올릴 수도 있어요. (시작일부터 7일 구간으로 생성)</div>'
          +'<div class="row" style="justify-content:center;margin-bottom:10px"><span class="hint">시작일</span><input type="date" value="'+(S.ns||defaultNs())+'" style="'+DATE_CSS+'" onchange="SPL.setNs(this.value)"></div>'
          +'<div class="row" style="justify-content:center"><button class="btn pri" onclick="SPL.newPlan()">초안 직접 만들기</button><button class="btn" onclick="SPL.newPlan(true)">지난 계획 복사해서 시작</button></div>'
          +'<div class="row" style="justify-content:center;margin-top:8px">'+xlBtns()+'</div></div>';
      } else {
        var st=plan.status;
        if(st==='confirmed') o+=progress(plan,items);
        o+='<div class="card"><div class="row rowb"><div class="h3">계획표 <span class="hint" style="font-weight:600">· '+weekLabel(plan.week_start)+'</span></div><div class="row" style="gap:8px">';
        if(st!=='confirmed') o+=xlBtns();
        if(st==='proposed') o+='<button class="btn warn" onclick="SPL.act(\'revise\')">수정 요청</button><button class="btn ok" onclick="SPL.act(\'confirm\')">이 계획으로 확정</button>';
        if(st==='draft'||st==='revising') o+='<button class="btn pri" onclick="SPL.act(\'offer\')">학생에게 확인 요청</button><button class="btn ok" onclick="SPL.act(\'confirm\')">바로 확정</button>';
        if(st==='offered') o+='<button class="btn ok" onclick="SPL.act(\'confirm\')">학생 확인 없이 바로 확정</button>';
        if(st==='confirmed') o+='<button class="btn sm" onclick="SPL.act(\'reopen\')">다시 조율하기</button>';
        o+='</div></div>'+planBar(plan);
        if(st==='proposed') o+='<div class="hint" style="margin-top:6px">학생이 제출한 계획입니다. 항목을 직접 고치거나(✎ 수정 · × 삭제 · + 항목), 메시지로 조율한 뒤 확정하세요.</div>';
        if(st==='draft') o+='<div class="hint" style="margin-top:6px">아직 제출·전달되지 않은 초안입니다. [학생에게 확인 요청]을 누르면 학생이 확인하고 시작해요. 바로 확정할 수도 있어요.</div>';
        if(st==='revising') o+='<div class="hint" style="margin-top:6px">조율 중입니다. 계획을 고친 뒤 [학생에게 확인 요청]으로 다시 보내거나 바로 확정하세요.</div>';
        if(st==='offered') o+='<div class="hint" style="margin-top:6px">학생에게 확인을 요청한 상태예요. 학생이 [이 계획으로 시작]을 누르면 확정되고, [수정 요청]을 누르면 조율 단계로 돌아와요.</div>';
        if(st==='confirmed') o+='<div class="hint" style="margin-top:6px">완료된 학습에 응원 이모지와 짧은 코멘트를 남기면 학생 화면에 바로 표시돼요.</div>';
        o+=wgoalRow(plan,true)+board(plan,items,'men')+'</div>'+thread(detail.msgs,'학생에게 보낼 메시지');
      }
    }
    o+='</div></div></div>';
    h.innerHTML=o; afterPaint();
  }

  /* ----------------------------- 렌더 진입 ----------------------------- */
  async function render(){
    if(!S.host) return;
    if(S.busy) return; S.busy=true;
    var y=window.scrollY;
    try{ if(isStu()) await renderStudent(); else await renderMentor(); }
    catch(e){ S.host.innerHTML='<div class="spl"><div class="empty">화면을 불러오지 못했습니다. ('+esc(e.message||e)+')</div></div>'; console.error('[studyplan]',e); }
    S.busy=false; try{ window.scrollTo(0,y); }catch(_e){}
  }
  async function rerenderLocal(){
    // 데이터 재조회 없이 현재 상태만 다시 그림 (폼 열기/닫기)
    var y=window.scrollY;
    if(isStu()){ await renderStudent(); }
    else {
      paintMentor(mineList(),S.cur);
    }
    try{ window.scrollTo(0,y); }catch(_e){}
  }
  function curStudentId(){ return isStu()?(window._activeStudent&&window._activeStudent.id):S.sel; }
  function findItem(id){ var a=(S.cur&&S.cur.items)||[]; for(var i=0;i<a.length;i++){ if(a[i].id===id) return a[i]; } return null; }

  /* ----------------------------- 동작(전역 SPL) ----------------------------- */
  var SPL={
    week:function(d){
      S.form=null; S.mv=false; var t=todayStart();
      if(!isStu()){   // 강사: 선택 학생의 이전/다음 계획으로 이동 (0=오늘 기준 자동 선택)
        if(d===0){ S.vs=null; }
        else {
          var cp=S.cur&&S.cur.plan, ci=cp?S.starts.indexOf(cp.week_start):-1, cj=ci+d;
          if(ci<0||cj<0||cj>=S.starts.length) return;
          S.vs=S.starts[cj];
        }
        render(); return;
      }
      if(d===0){ S.ref=ymd(t); }
      else {
        var w=curWin(), c;
        if(d<0){ c=S.starts.filter(function(x){return x<w.start;}); if(!c.length) return; S.ref=c[c.length-1]; }
        else { c=S.starts.filter(function(x){return x>w.start;}); var e1=addDays(parseYmd(w.end),1); S.ref=c.length?c[0]:ymd(e1>t?e1:t); }
      }
      render();
    },
    setRef:function(v){ if(!/^\d{4}-\d{2}-\d{2}$/.test(v||'')) return; S.form=null; S.ref=v; render(); },
    reload:function(){ render(); },
    pick:function(sid){ S.sel=sid; S.form=null; S.vs=null; S.mv=false; S.nw=false; S.ns=null; render(); },
    grp:function(k){ if(k!=='all'&&k!=='plain'&&k!=='ss') return; S.grp=k; grpSave(); S.sel=null; S.vs=null; S.mv=false; S.nw=false; S.form=null; render(); },
    filter:function(v){ S.filter=v||''; S.sel=null; S.vs=null; S.mv=false; S.nw=false; render(); },
    tpl:function(){ xlTemplate(); },
    upload:function(){ openUpload(); },
    form:function(id,dow){
      if(id){ var x=findItem(id); if(!x) return; S.form={id:x.id,dow:x.dow,subject:x.subject,title:x.title,start_time:x.start_time,minutes:x.minutes}; }
      else S.form={id:null,dow:dow,subject:'수학'};
      rerenderLocal().then(function(){ var t=document.getElementById('spl-f-title'); if(t) t.focus(); });
    },
    cancel:function(){ S.form=null; rerenderLocal(); },
    saveItem:async function(){
      var f=S.form; if(!f) return;
      var title=(document.getElementById('spl-f-title').value||'').trim();
      if(!title){ toast('할 일을 입력해 주세요'); return; }
      var row={ subject:document.getElementById('spl-f-subj').value, title:title,
                start_time:document.getElementById('spl-f-time').value||null,
                minutes:parseInt(document.getElementById('spl-f-min').value,10)||null };
      var r;
      if(f.id){ r=await sbc().from('study_items').update(row).eq('id',f.id); }
      else { row.plan_id=S.cur.plan.id; row.student_id=S.cur.plan.student_id; row.dow=f.dow; r=await sbc().from('study_items').insert(row); }
      if(r.error){ fail(r); return; }
      S.form=null; await reloadCur();
    },
    del:async function(id){
      if(!confirm('이 항목을 삭제할까요?')) return;
      var r=await sbc().from('study_items').delete().eq('id',id); if(r.error){ fail(r); return; }
      await reloadCur();
    },
    toggle:async function(id){
      var x=findItem(id); if(!x) return;
      var wasDone=!!x.done;
      var r=await sbc().from('study_items').update({done:!x.done}).eq('id',id); if(r.error){ fail(r); await reloadCur(); return; }
      if(!wasDone){
        x.done=true;
        // 이번 주 마지막 날에 오늘 학습을 모두 마치면 → 다음 주 계획 초안을 바로 만들어 준다
        if(isStu()){ var moved=false; try{ moved=await maybeAutoNext(x); }catch(e){ console.error('[studyplan] auto-next',e); } if(moved) return; }
        toast('완료! 오늘 인상 깊었던 점도 짧게 남겨보세요 ✍️');
      }
      await reloadCur();
    },
    refl:async function(id,v){
      var r=await sbc().from('study_items').update({reflection:(v||'').trim()||null}).eq('id',id); if(r.error){ fail(r); return; }
      var x=findItem(id); if(x) x.reflection=(v||'').trim()||null; toast('소감이 저장되었어요');
    },
    cm:async function(id,v){
      var r=await sbc().from('study_items').update({mentor_comment:(v||'').trim()||null}).eq('id',id); if(r.error){ fail(r); return; }
      toast('코멘트를 남겼어요'); await reloadCur();
    },
    cheer:async function(id,c){
      var x=findItem(id); if(!x) return; var nv=(x.cheer===c)?null:c;
      var r=await sbc().from('study_items').update({cheer:nv}).eq('id',id); if(r.error){ fail(r); return; }
      toast(nv?'응원을 보냈어요 '+nv:'응원을 취소했어요'); await reloadCur();
    },
    send:async function(){
      var el=document.getElementById('spl-mi'); var v=el&&el.value.trim(); if(!v||!S.cur||!S.cur.plan) return;
      var r=await sbc().from('study_plan_msgs').insert({plan_id:S.cur.plan.id,body:v}); if(r.error){ fail(r); return; }
      await reloadCur();
    },
    act:async function(a){
      var p=S.cur&&S.cur.plan; if(!p) return;
      var why=null;
      if(a==='confirm'&&!confirm('이 계획으로 확정할까요? 확정 후에는 학생이 체크·소감만 입력할 수 있어요.')) return;
      if(a==='offer'&&!confirm('이 계획을 학생에게 보낼까요?\n학생이 확인하고 [이 계획으로 시작]을 누르면 확정돼요.')) return;
      if(a==='accept'&&!confirm('이 계획으로 시작할까요?\n시작하면 계획 내용은 선생님만 바꿀 수 있고, 나는 완료 체크와 소감을 남겨요.')) return;
      if(a==='decline'){ why=prompt('어떤 부분을 고치고 싶은지 적어 주세요. (비워도 돼요)'); if(why===null) return; }
      var r=await sbc().rpc('sp_set_status',{p_plan:p.id,p_action:a}); if(r.error){ fail(r); return; }
      if(a==='decline'&&why&&why.trim()){ await sbc().from('study_plan_msgs').insert({plan_id:p.id,body:why.trim()}); }
      toast({submit:'선생님께 제출했어요',revise:'수정을 요청했어요',confirm:'계획을 확정했어요 ✅',reopen:'수정 단계로 되돌렸어요',offer:'학생에게 보냈어요',accept:'계획을 시작해요! 화이팅 💪',decline:'수정을 요청했어요'}[a]||'처리했어요');
      render();
    },
    newPlan:async function(copy){
      var sid=curStudentId(); if(!sid) return;
      var pl=await createPlan(sid,isStu()?S.ref:(S.ns||defaultNs())); if(!pl) return;
      if(copy){
        if(!pl.id){ var d=await loadPlanFor(sid); pl=d.plan||pl; }
        if(pl.id) await copyPrev(sid,pl.id,pl.week_start);
      }
      if(!isStu()){ S.vs=pl.week_start; S.nw=false; S.mv=false; S.ns=null; }
      render();
    },
    setNs:function(v){ if(/^\d{4}-\d{2}-\d{2}$/.test(v||'')) S.ns=v; },
    toggleMv:function(){ S.mv=!S.mv; S.nw=false; rerenderLocal(); },
    toggleNw:function(){ S.nw=!S.nw; S.mv=false; if(S.nw&&!S.ns) S.ns=defaultNs(); rerenderLocal(); },
    moveStart:async function(){
      var p=S.cur&&S.cur.plan; if(!p) return;
      var el=document.getElementById('spl-mv'); var v=el&&el.value;
      if(!/^\d{4}-\d{2}-\d{2}$/.test(v||'')){ toast('날짜를 선택해 주세요'); return; }
      if(v===p.week_start){ S.mv=false; rerenderLocal(); return; }
      var a=parseYmd(v);
      if(!confirm(weekLabel(p.week_start)+'\n→ '+weekLabel(v)+'\n\n시작일을 변경할까요? 요일별 항목이 같은 간격만큼 함께 이동합니다.')) return;
      var r=await sbc().rpc('sp_move_plan',{p_plan:p.id,p_new_start:v}); if(r.error){ fail(r); return; }
      S.mv=false; S.vs=v; S.ref=v; toast('시작일을 '+md(a)+'('+DAYS[isoDow(a)-1]+')로 변경했어요'); render();
    },
    finishWeek:async function(){
      var p=S.cur&&S.cur.plan; if(!p||!isStu()) return;
      var left=S.cur.items.filter(function(i){return !i.done;}).length;
      if(left&&!confirm('아직 체크하지 않은 학습이 '+left+'개 있어요.\n그래도 이번 주를 마무리하고 다음 주 계획을 만들까요?')) return;
      await makeNextWeek(false);
    },
    copyPrev:async function(){ if(!S.cur||!S.cur.plan) return; await copyPrev(S.cur.plan.student_id,S.cur.plan.id,S.cur.plan.week_start); render(); },
    wgoal:async function(v){
      var pl=S.cur&&S.cur.plan; if(!pl) return; var g=(v||'').trim()||null;
      var r=await sbc().from('study_plans').update({goal:g}).eq('id',pl.id); if(r.error){ fail(r); return; }
      pl.goal=g; toast('이번 주 목표를 저장했어요');
    },
    goal:async function(v){
      var m=S.mentees.filter(function(x){return x.student_id===S.sel;})[0]; if(!m) return;
      var r=await sbc().from('study_mentees').update({goal:(v||'').trim()||null}).eq('id',m.id); if(r.error){ fail(r); return; }
      m.goal=(v||'').trim()||null; toast('목표를 저장했어요');
    },
    mentor:async function(uid){
      var m=S.mentees.filter(function(x){return x.student_id===S.sel;})[0]; if(!m) return;
      var r=await sbc().from('study_mentees').update({mentor_uid:uid}).eq('id',m.id); if(r.error){ fail(r); render(); return; }
      toast('담당 강사를 변경했어요'); render();
    },
    release:async function(){
      var m=S.mentees.filter(function(x){return x.student_id===S.sel;})[0]; if(!m) return;
      if(!confirm(m.students.name+' 학생의 학습 스케줄러 관리를 해제할까요?\n(기존 계획·기록은 보존되며, 다시 지정하면 이어서 볼 수 있어요)')) return;
      var r=await sbc().from('study_mentees').update({active:false}).eq('id',m.id); if(r.error){ fail(r); return; }
      S.sel=null; toast('관리를 해제했어요'); render();
    },
    addMentee:function(){ openAdd(); }
  };
  /* ----------------------------- 다음 주 계획 자동 생성 ----------------------------- */
  // 확정된 계획의 마지막 날(week_start+6) 이후이고 그보다 뒤의 계획이 없으면 '마무리' 버튼을 보여준다
  function canFinishWeek(plan){
    if(!plan||plan.status!=='confirmed'||!isStu()) return false;
    var end=ymd(addDays(parseYmd(plan.week_start),6));
    if(ymd(todayStart())<end) return false;
    return !S.starts.some(function(s){return s>plan.week_start;});
  }
  // 현재 계획 다음 주(시작일 +7)의 초안을 만들고 지난 계획 항목을 복사한 뒤 그 계획 화면으로 이동
  async function makeNextWeek(auto){
    var p=S.cur&&S.cur.plan, sid=curStudentId(); if(!p||!sid||S.finishing) return false;
    var later=S.starts.filter(function(s){return s>p.week_start;});
    if(later.length){
      if(!auto){ toast('다음 주 계획이 이미 있어요. 그 계획으로 이동할게요.'); S.ref=later[0]; await render(); }
      return false;
    }
    S.finishing=true;
    try{
      var ns=ymd(addDays(parseYmd(p.week_start),7));
      var pl=await createPlan(sid,ns); if(!pl) return false;
      if(pl.id) await copyPrev(sid,pl.id,ns);
      S.ref=ns; S.nextNote=pl.id||null;
      toast('🎉 이번 주 학습 완료! 다음 주('+weekLabel(ns)+') 계획 초안을 만들었어요 · 확인·수정 후 제출해 주세요',4200);
      await render();
      return true;
    } finally { S.finishing=false; }
  }
  // 학생이 '마지막 날'의 학습을 체크했을 때: 그날 학습이 모두 끝났다면 다음 주 계획 생성
  async function maybeAutoNext(x){
    var p=S.cur&&S.cur.plan; if(!p||p.status!=='confirmed'||!isStu()) return false;
    var today=ymd(todayStart());
    if(today!==ymd(addDays(parseYmd(p.week_start),6))) return false;
    if(ymd(dateOf(p.week_start,x.dow))!==today) return false;
    var its=S.cur.items.filter(function(i){return ymd(dateOf(p.week_start,i.dow))===today;});
    if(!its.length||its.some(function(i){return i.id!==x.id&&!i.done;})) return false;
    return await makeNextWeek(true);
  }
  async function reloadCur(){ await render(); }

  /* ----------------------------- 학생 추가(관리 대상 지정) ----------------------------- */
  async function openAdd(){
    css();   // 스타일 누락 방지
    var old=document.getElementById('spl-ov'); if(old) old.remove();   // 중복 모달 방지
    var have={}; S.mentees.forEach(function(m){have[m.student_id]=1;});
    var studs=[];
    if(isMgr()){
      var r=await sbc().from('students').select('id,name,grade,school').eq('academy_id',window._acadId).order('name').limit(2000);
      if(r.error){ fail(r); return; } studs=r.data||[];
    } else {
      var c=await sbc().from('academy_classes').select('id').eq('teacher_id',myUid());
      var cids=(c.data||[]).map(function(x){return x.id;});
      if(cids.length){
        var e=await sbc().from('student_enrollments').select('student_id').in('class_id',cids);
        var sids=Array.from(new Set((e.data||[]).map(function(x){return x.student_id;})));
        if(sids.length){ var s2=await sbc().from('students').select('id,name,grade,school').in('id',sids).order('name'); studs=s2.data||[]; }
      }
    }
    studs=studs.filter(function(s){return !have[s.id];});
    var ov=document.createElement('div'); ov.className='spl-ov spl'; ov.id='spl-ov';
    var picked=null;
    function listHTML(q){
      q=(q||'').trim();
      var a=studs.filter(function(s){return !q||(s.name||'').indexOf(q)>=0;}).slice(0,200);
      return a.length?a.map(function(s){return '<div data-id="'+s.id+'" class="'+(picked===s.id?'on':'')+'">'+esc(s.name)+' <small style="color:#8b95a1">'+esc(s.grade||'')+(s.school?' · '+esc(s.school):'')+'</small></div>';}).join(''):'<div style="cursor:default;color:#8b95a1">대상 학생이 없습니다.'+(isMgr()?'':' (내가 담당하는 반의 학생만 표시돼요)')+'</div>';
    }
    ov.innerHTML='<div class="box"><h3>학습 스케줄러 관리 대상 추가</h3>'
      +'<label>학생 선택</label><input type="text" id="spl-aq" placeholder="이름 검색"><div class="lst" id="spl-al">'+listHTML('')+'</div>'
      +'<label>담당 강사(멘토)</label>'
      +(isMgr()?'<select id="spl-am">'+S.cands.map(function(c){return '<option value="'+c.uid+'"'+(c.uid===myUid()?' selected':'')+'>'+esc(c.name)+'</option>';}).join('')+'</select>'
               :'<input type="text" value="본인(내가 멘토)" disabled>')
      +'<label>학습 목표 (선택)</label><input type="text" id="spl-ag" maxlength="100" placeholder="예: 내신 수학 1등급 · 영어 단어 매일 30개">'
      +'<div class="row" style="justify-content:flex-end;margin-top:16px;gap:8px"><button type="button" class="btn spl-x" id="spl-ax">취소</button><button type="button" class="btn pri" id="spl-ao">지정</button></div></div>';
    document.body.appendChild(ov);
    var close=function(){ ov.remove(); };
    ov.addEventListener('click',function(e){ if(e.target===ov) close(); });
    ov.querySelector('#spl-ax').onclick=close;
    ov.querySelector('#spl-aq').oninput=function(){ ov.querySelector('#spl-al').innerHTML=listHTML(this.value); };
    ov.querySelector('#spl-al').onclick=function(e){ var t=e.target.closest('[data-id]'); if(!t) return; picked=t.getAttribute('data-id'); ov.querySelector('#spl-al').innerHTML=listHTML(ov.querySelector('#spl-aq').value); };
    ov.querySelector('#spl-ao').onclick=async function(){
      if(!picked){ alert('학생을 선택해 주세요.'); return; }
      var mentor=isMgr()?ov.querySelector('#spl-am').value:myUid();
      var goal=(ov.querySelector('#spl-ag').value||'').trim()||null;
      // 이전에 해제한 학생이면 되살리기
      var ex=await sbc().from('study_mentees').select('id').eq('student_id',picked).limit(1);
      var r;
      if(ex.data&&ex.data[0]) r=await sbc().from('study_mentees').update({active:true,mentor_uid:mentor,goal:goal}).eq('id',ex.data[0].id);
      else r=await sbc().from('study_mentees').insert({student_id:picked,mentor_uid:mentor,goal:goal,active:true,academy_id:window._acadId});
      if(r.error){
        if(r.error.code==='23505'||/duplicate|unique|row-level/i.test(r.error.message||'')) alert('이미 다른 강사가 관리했던 학생이라 지정할 수 없어요. 원장·실장님께 요청해 주세요.');
        else fail(r);
        return;
      }
      close(); S.sel=picked; toast('학습 스케줄러 대상으로 지정했어요'); render();
    };
  }

  /* ----------------------------- 마운트 ----------------------------- */
  window.SPL=SPL;
  window.mountStudyPlanner=function(host){
    if(!host) return; css();
    S.embed=(host.id==='ss-plan'); if(!S.embed) grpLoad(); S.host=host; S.form=null; S.busy=false; S.vs=null; S.mv=false; S.nw=false; S.ns=null; S.finishing=false; S.nextNote=null;
    if(!sbc()){ host.innerHTML='<div class="spl"><div class="empty">DB 연결 전입니다. 새로고침 해주세요.</div></div>'; return; }
    host.innerHTML='<div class="spl"><div class="hint" style="padding:14px">불러오는 중…</div></div>';
    render();
  };
})();