/* ============================================================================
 * arche_selfstudy_cam.js · 독학관리 카메라 자세 판정 v1 (독서실 개별 카메라)
 * - 브라우저(기기) 안에서만 처리합니다. 영상·사진은 저장·전송하지 않고, 판정 라벨(4상태)만 서버로 갑니다.
 * - MediaPipe FaceLandmarker(얼굴 랜드마크·눈 깜빡임 수치)를 사용해 얼굴 유무·고개 방향·눈 감김 비율을 봅니다.
 * - 결과: focus(학습 중) / distracted(이탈 의심) / drowsy(졸음 의심) / away(자리 비움)
 * - 이 값은 '참고 지표'입니다. 종이 필기 집중도·딴생각은 판단할 수 없습니다.
 * 호출: SSCam.start(videoEl, onState) → Promise<{stop}>, SSCam.classify(samples, base)
 * ==========================================================================*/
(function () {
  'use strict';
  if (window.SSCam) return;
  var VER = '0.10.14';
  var CFG = {
    sampleMs: 500,        // 표본 간격
    windowSec: 20,        // 판정 창
    awayFaceRatio: 0.3,   // 창 안에서 얼굴이 보인 비율이 이보다 낮으면 자리 비움
    yawDev: 0.28,         // 기준 대비 좌우 회전(눈 간격 대비 비율)
    pitchUpDev: 0.30,     // 기준 대비 위로 든 정도
    blinkOn: 0.55,        // 눈 감김 수치(0~1) 이 값 이상이면 '감김'
    perclos: 0.40,        // 창 안 감김 비율이 이 이상이면 졸음 의심
    distractRatio: 0.5    // 창 안에서 시선 이탈 표본 비율
  };
  function avg(a) { return a.length ? a.reduce(function (x, y) { return x + y; }, 0) / a.length : 0; }

  /* 랜드마크 → 표본 (순수 함수: 테스트 가능) */
  function toSample(lm, blend, t) {
    if (!lm || lm.length < 300) return { t: t, face: false };
    var nose = lm[1], le = lm[33], re = lm[263], mu = lm[13], md = lm[14];
    var eyeW = Math.abs(re.x - le.x) || 1e-6, mid = (le.x + re.x) / 2, eyeY = (le.y + re.y) / 2, mouthY = (mu.y + md.y) / 2;
    var yaw = (nose.x - mid) / eyeW;
    var pitch = (nose.y - eyeY) / Math.max(1e-6, (mouthY - eyeY));
    var bl = 0; if (blend) { var l = 0, r = 0; for (var i = 0; i < blend.length; i++) { if (blend[i].categoryName === 'eyeBlinkLeft') l = blend[i].score; if (blend[i].categoryName === 'eyeBlinkRight') r = blend[i].score; } bl = (l + r) / 2; }
    return { t: t, face: true, yaw: yaw, pitch: pitch, blink: bl };
  }

  /* 기준값(앞 10초 정면 학습 자세) */
  function makeBase(samples) {
    var f = samples.filter(function (s) { return s.face; });
    if (f.length < 6) return null;
    return { yaw: avg(f.map(function (s) { return s.yaw; })), pitch: avg(f.map(function (s) { return s.pitch; })), blink: avg(f.map(function (s) { return s.blink; })) };
  }

  /* 창(최근 표본들) → 상태 */
  function classify(win, base) {
    if (!win.length) return 'focus';
    var f = win.filter(function (s) { return s.face; });
    if (f.length / win.length < CFG.awayFaceRatio) return 'away';
    var b = base || { yaw: 0, pitch: avg(f.map(function (s) { return s.pitch; })), blink: 0 };
    var closed = f.filter(function (s) { return (s.blink - b.blink * 0.5) >= CFG.blinkOn; }).length / f.length;
    if (closed >= CFG.perclos) return 'drowsy';
    var off = f.filter(function (s) { return Math.abs(s.yaw - b.yaw) > CFG.yawDev || (b.pitch - s.pitch) > CFG.pitchUpDev; }).length / f.length;
    if (off >= CFG.distractRatio) return 'distracted';
    return 'focus';
  }

  var lib = null;
  async function loadLib() {
    if (lib) return lib;
    var m = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + VER + '/vision_bundle.mjs');
    var fs = await m.FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + VER + '/wasm');
    var lm = await m.FaceLandmarker.createFromOptions(fs, {
      baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task', delegate: 'CPU' },
      runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true
    });
    lib = lm; return lib;
  }

  /* 시작: 카메라를 열고 주기적으로 상태를 onState(state, info)로 전달 */
  async function start(videoEl, onState) {
    var stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 320, height: 240 }, audio: false });
    videoEl.srcObject = stream; videoEl.muted = true; videoEl.setAttribute('playsinline', ''); await videoEl.play();
    var lm = await loadLib();
    var samples = [], base = null, t0 = Date.now(), stopped = false, lastTs = 0;
    var timer = setInterval(function () {
      if (stopped || videoEl.readyState < 2) return;
      var now = Date.now(), ts = Math.max(lastTs + 1, performance.now()); lastTs = ts;
      var res; try { res = lm.detectForVideo(videoEl, ts); } catch (e) { return; }
      var s = toSample(res.faceLandmarks && res.faceLandmarks[0], res.faceBlendshapes && res.faceBlendshapes[0] && res.faceBlendshapes[0].categories, now);
      samples.push(s);
      var cut = now - CFG.windowSec * 1000; while (samples.length && samples[0].t < cut) samples.shift();
      if (!base && now - t0 > 10000) base = makeBase(samples);
      var st = (now - t0 < 10000) ? 'focus' : classify(samples, base);
      onState(st, { calibrating: !base, face: s.face });
    }, CFG.sampleMs);
    return { stream: stream, stop: function () { stopped = true; clearInterval(timer); try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {} videoEl.srcObject = null; } };
  }
  window.SSCam = { start: start, classify: classify, toSample: toSample, makeBase: makeBase, CFG: CFG };
})();
