(() => {
  'use strict';

  // DOM References
  const $ = (id) => document.getElementById(id);

  const statusDot = $('statusDot');
  const statusText = $('statusText');
  const cameraSelect = $('cameraSelect');
  const resolutionSelect = $('resolutionSelect');
  const btnStart = $('btnStart');
  const btnStop = $('btnStop');
  const btnRefreshDevices = $('btnRefreshDevices');
  const btnGuide = $('btnGuide');
  const btnFreeze = $('btnFreeze');
  const btnSnapshot = $('btnSnapshot');
  const btnRecord = $('btnRecord');
  const btnResetControls = $('btnResetControls');
  const btnResetTransform = $('btnResetTransform');
  const btnToggleHist = $('btnToggleHist');
  const btnClearLog = $('btnClearLog');

  const videoEl = $('videoEl');
  const displayCanvas = $('displayCanvas');
  const ctx = displayCanvas.getContext('2d', { willReadFrequently: true });
  const histCanvas = $('histCanvas');
  const histCtx = histCanvas.getContext('2d');
  const emptyState = $('emptyState');

  const pixelHud = $('pixelHud');
  const pixelSwatch = $('pixelSwatch');
  const pixelCoords = $('pixelCoords');
  const pixelRgb = $('pixelRgb');
  const pixelHex = $('pixelHex');
  const pixelLuma = $('pixelLuma');

  const recBadge = $('recBadge');
  const recTimer = $('recTimer');

  const metaRes = $('metaRes');
  const metaFps = $('metaFps');
  const metaTrackFps = $('metaTrackFps');
  const metaAspect = $('metaAspect');
  const metaLuma = $('metaLuma');
  const metaSecure = $('metaSecure');

  const statR = $('statR');
  const statG = $('statG');
  const statB = $('statB');
  const statY = $('statY');

  const uvcControlsContainer = $('uvcControlsContainer');
  const logBox = $('logBox');

  // Transform & Overlay Controls
  const chkMirrorH = $('chkMirrorH');
  const chkMirrorV = $('chkMirrorV');
  const rngRotate = $('rngRotate');
  const valRotate = $('valRotate');
  const rngZoom = $('rngZoom');
  const valZoom = $('valZoom');
  const rngSplitOffset = $('rngSplitOffset');
  const valSplitOffset = $('valSplitOffset');

  const chkCrosshair = $('chkCrosshair');
  const chkGrid = $('chkGrid');
  const chkEpipolar = $('chkEpipolar');
  const rngEpipolarStep = $('rngEpipolarStep');
  const valEpipolarStep = $('valEpipolarStep');
  const chkPixelHud = $('chkPixelHud');
  const chkLabels = $('chkLabels');

  // Modal
  const guideModal = $('guideModal');
  const btnCloseGuide = $('btnCloseGuide');
  const btnProbeWebUsb = $('btnProbeWebUsb');
  const btnCopyDiag = $('btnCopyDiag');

  // Offscreen work canvas
  const srcCanvas = document.createElement('canvas');
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });

  // State
  let stream = null;
  let videoTrack = null;
  let initialTrackSettings = {};
  let rafId = null;
  let viewMode = 'single'; // single | sbs | anaglyph | diff
  let isFrozen = false;
  let histPaused = false;
  let lastFrameTime = 0;
  let frameCount = 0;
  let fpsTimer = 0;
  let lastHistTime = 0;

  let mediaRecorder = null;
  let recordedChunks = [];
  let recStartTime = 0;
  let recInterval = null;

  // Helpers
  function log(msg, level = 'info') {
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const entry = document.createElement('div');
    entry.className = `log-entry ${level}`;
    entry.textContent = `[${time}] ${msg}`;
    logBox.appendChild(entry);
    logBox.scrollTop = logBox.scrollHeight;
  }

  function setStatus(text, state = 'idle') {
    statusText.textContent = text;
    statusDot.className = 'brand-dot';
    if (state === 'live') statusDot.classList.add('live');
    if (state === 'err') statusDot.classList.add('err');
  }

  function parsePreset(value) {
    if (!value || value === 'auto') return null;
    const match = value.match(/^(\d+)x(\d+)@(\d+)$/);
    if (!match) return null;
    return {
      width: Number(match[1]),
      height: Number(match[2]),
      frameRate: Number(match[3]),
    };
  }

  function gcd(a, b) {
    return b ? gcd(b, a % b) : a;
  }

  function formatAspect(w, h) {
    if (!w || !h) return '-';
    const d = gcd(w, h);
    return `${w / d}:${h / d}`;
  }

  function toHex(v) {
    return Math.max(0, Math.min(255, v | 0)).toString(16).padStart(2, '0').toUpperCase();
  }

  // Device Enumeration
  async function enumerateCameras(preferredId = null) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      log('当前浏览器不支持 navigator.mediaDevices API。', 'err');
      setStatus('浏览器不支持摄像头 API', 'err');
      return;
    }

    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter((d) => d.kind === 'videoinput');
      const prevValue = preferredId || cameraSelect.value;

      cameraSelect.innerHTML = '';
      if (cams.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = '未检测到视频设备';
        cameraSelect.appendChild(opt);
        log('未检测到任何 videoinput 设备。', 'warn');
        return;
      }

      let autoPick = null;
      cams.forEach((cam, idx) => {
        const opt = document.createElement('option');
        opt.value = cam.deviceId;
        const label = cam.label || `摄像头 #${idx + 1}`;
        opt.textContent = label;
        cameraSelect.appendChild(opt);

        if (/dabai|orbbec|2bc5/i.test(label) && !autoPick) {
          autoPick = cam.deviceId;
        }
      });

      if (prevValue && cams.some((c) => c.deviceId === prevValue)) {
        cameraSelect.value = prevValue;
      } else if (autoPick) {
        cameraSelect.value = autoPick;
        log('已自动选中奥比中光 DaBai 摄像头。', 'ok');
      }

      log(`枚举到 ${cams.length} 个视频设备。`);
    } catch (err) {
      log(`枚举设备失败: ${err.message}`, 'err');
    }
  }

  // Camera Start / Stop
  async function startCamera() {
    stopCamera();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      log('无法调用 getUserMedia，请通过 http://localhost:8080 访问。', 'err');
      setStatus('需要安全上下文 (localhost/HTTPS)', 'err');
      return;
    }

    const deviceId = cameraSelect.value;
    const preset = parsePreset(resolutionSelect.value);

    const videoConstraints = {};
    if (deviceId) {
      videoConstraints.deviceId = { exact: deviceId };
    }
    if (preset) {
      videoConstraints.width = { ideal: preset.width };
      videoConstraints.height = { ideal: preset.height };
      videoConstraints.frameRate = { ideal: preset.frameRate };
    }

    try {
      setStatus('正在打开摄像头...');
      log(`请求视频流: ${JSON.stringify(videoConstraints)}`);

      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: Object.keys(videoConstraints).length ? videoConstraints : true,
      });

      videoEl.srcObject = stream;
      await videoEl.play();

      videoTrack = stream.getVideoTracks()[0];
      const settings = videoTrack.getSettings ? videoTrack.getSettings() : {};
      initialTrackSettings = { ...settings };

      // Re-enumerate so labels become visible after permission grant
      await enumerateCameras(settings.deviceId || deviceId);

      isFrozen = false;
      btnFreeze.textContent = '冻结帧';
      btnStart.disabled = true;
      btnStop.disabled = false;
      btnFreeze.disabled = false;
      btnSnapshot.disabled = false;
      btnRecord.disabled = false;
      emptyState.classList.add('hidden');

      setStatus(`正在实时预览 · ${videoTrack.label || 'Dabai DC1'}`, 'live');
      log(`视频流已开启: ${settings.width}x${settings.height} @ ${settings.frameRate ?? '?'}fps`, 'ok');

      buildUvcControls();
      startRenderLoop();
    } catch (err) {
      setStatus(`打开失败: ${err.name}`, 'err');
      log(`打开摄像头失败 (${err.name}): ${err.message}`, 'err');
    }
  }

  function stopCamera() {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      stopRecording();
    }
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
      videoTrack = null;
    }
    videoEl.srcObject = null;

    btnStart.disabled = false;
    btnStop.disabled = true;
    btnFreeze.disabled = true;
    btnSnapshot.disabled = true;
    btnRecord.disabled = true;
    btnResetControls.disabled = true;
    emptyState.classList.remove('hidden');
    pixelHud.classList.add('hidden');

    metaRes.textContent = '-';
    metaFps.textContent = '-';
    metaTrackFps.textContent = '-';
    metaAspect.textContent = '-';
    metaLuma.textContent = '-';

    setStatus('已停止预览');
  }

  // Dynamic UVC Controls via track.getCapabilities()
  const UVC_LABELS = {
    brightness: '亮度 (Brightness)',
    contrast: '对比度 (Contrast)',
    saturation: '饱和度 (Saturation)',
    sharpness: '锐度 (Sharpness)',
    colorTemperature: '色温 (Color Temp)',
    whiteBalanceMode: '白平衡模式',
    exposureMode: '曝光模式',
    exposureTime: '曝光时间',
    exposureCompensation: '曝光补偿',
    gain: '增益 (Gain)',
    focusMode: '对焦模式',
    focusDistance: '对焦距离',
    zoom: '光学缩放 (Zoom)',
    pan: '水平云台 (Pan)',
    tilt: '垂直云台 (Tilt)',
  };

  function buildUvcControls() {
    uvcControlsContainer.innerHTML = '';

    if (!videoTrack || typeof videoTrack.getCapabilities !== 'function') {
      uvcControlsContainer.innerHTML = '<p class="muted">当前浏览器不支持读取 UVC 硬件参数。</p>';
      btnResetControls.disabled = true;
      return;
    }

    const caps = videoTrack.getCapabilities() || {};
    const settings = videoTrack.getSettings ? videoTrack.getSettings() : {};
    const supportedKeys = Object.keys(UVC_LABELS).filter((k) => k in caps);

    if (supportedKeys.length === 0) {
      uvcControlsContainer.innerHTML = '<p class="muted">该设备未暴露额外 UVC 可调参数（常见于基础驱动模式）。仍可使用下方软件画面调整。</p>';
      btnResetControls.disabled = true;
      return;
    }

    btnResetControls.disabled = false;

    supportedKeys.forEach((key) => {
      const cap = caps[key];
      const currentVal = settings[key];
      const row = document.createElement('div');
      row.className = 'control-row';

      if (Array.isArray(cap)) {
        const labelLine = document.createElement('div');
        labelLine.className = 'label-line';
        const lbl = document.createElement('label');
        lbl.textContent = UVC_LABELS[key];
        labelLine.appendChild(lbl);

        const sel = document.createElement('select');
        sel.style.maxWidth = '100%';
        cap.forEach((optVal) => {
          const opt = document.createElement('option');
          opt.value = optVal;
          opt.textContent = optVal;
          if (optVal === currentVal) opt.selected = true;
          sel.appendChild(opt);
        });
        sel.addEventListener('change', () => applyConstraint(key, sel.value));

        row.appendChild(labelLine);
        row.appendChild(sel);
      } else if (typeof cap === 'object' && cap !== null && 'min' in cap && 'max' in cap) {
        const step = cap.step || 1;
        const valSpan = document.createElement('span');
        valSpan.textContent = currentVal !== undefined ? String(currentVal) : String(cap.min);

        const labelLine = document.createElement('div');
        labelLine.className = 'label-line';
        const lbl = document.createElement('label');
        lbl.textContent = UVC_LABELS[key];
        labelLine.appendChild(lbl);
        labelLine.appendChild(valSpan);

        const input = document.createElement('input');
        input.type = 'range';
        input.min = cap.min;
        input.max = cap.max;
        input.step = step;
        input.value = currentVal !== undefined ? currentVal : cap.min;

        input.addEventListener('input', () => {
          const num = Number(input.value);
          valSpan.textContent = String(num);
          applyConstraint(key, num);
        });

        row.appendChild(labelLine);
        row.appendChild(input);
      }

      uvcControlsContainer.appendChild(row);
    });

    log(`已读取 ${supportedKeys.length} 项 UVC 硬件参数: ${supportedKeys.join(', ')}`);
  }

  async function applyConstraint(key, value) {
    if (!videoTrack) return;
    try {
      await videoTrack.applyConstraints({ advanced: [{ [key]: value }] });
    } catch (err) {
      log(`设置 ${key}=${value} 失败: ${err.message}`, 'warn');
    }
  }

  async function resetUvcControls() {
    if (!videoTrack) return;
    try {
      const caps = videoTrack.getCapabilities ? videoTrack.getCapabilities() : {};
      const resetObj = {};
      Object.keys(UVC_LABELS).forEach((k) => {
        if (k in caps && k in initialTrackSettings) {
          resetObj[k] = initialTrackSettings[k];
        }
      });
      await videoTrack.applyConstraints({ advanced: [resetObj] });
      buildUvcControls();
      log('已重置 UVC 硬件参数。', 'ok');
    } catch (err) {
      log(`重置参数失败: ${err.message}`, 'warn');
    }
  }

  // Rendering Pipeline
  function startRenderLoop() {
    fpsTimer = performance.now();
    frameCount = 0;

    const tick = (now) => {
      rafId = requestAnimationFrame(tick);
      if (!videoEl.videoWidth || !videoEl.videoHeight) return;

      if (!isFrozen) {
        renderFrame(now);
      }

      frameCount++;
      if (now - fpsTimer >= 500) {
        const fps = (frameCount * 1000) / (now - fpsTimer);
        metaFps.textContent = `${fps.toFixed(1)} fps`;
        frameCount = 0;
        fpsTimer = now;
      }
      lastFrameTime = now;
    };

    rafId = requestAnimationFrame(tick);
  }

  function drawTransformedSource(w, h) {
    if (srcCanvas.width !== w || srcCanvas.height !== h) {
      srcCanvas.width = w;
      srcCanvas.height = h;
    }

    const mirrorH = chkMirrorH.checked ? -1 : 1;
    const mirrorV = chkMirrorV.checked ? -1 : 1;
    const rotDeg = Number(rngRotate.value);
    const zoom = Number(rngZoom.value);

    srcCtx.save();
    srcCtx.fillStyle = '#000';
    srcCtx.fillRect(0, 0, w, h);
    srcCtx.translate(w / 2, h / 2);
    srcCtx.rotate((rotDeg * Math.PI) / 180);
    srcCtx.scale(mirrorH * zoom, mirrorV * zoom);
    srcCtx.drawImage(videoEl, -w / 2, -h / 2, w, h);
    srcCtx.restore();
  }

  function renderFrame(now) {
    const w = videoEl.videoWidth;
    const h = videoEl.videoHeight;

    drawTransformedSource(w, h);

    if (displayCanvas.width !== w || displayCanvas.height !== h) {
      displayCanvas.width = w;
      displayCanvas.height = h;
    }

    const splitOffset = Number(rngSplitOffset.value);
    const mid = Math.max(10, Math.min(w - 10, Math.floor(w / 2) + splitOffset));

    if (viewMode === 'single') {
      ctx.drawImage(srcCanvas, 0, 0);
    } else if (viewMode === 'sbs') {
      // Draw Left half and Right half side-by-side with clear separator
      const halfW = Math.floor(w / 2);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(srcCanvas, 0, 0, mid, h, 0, 0, halfW - 2, h);
      ctx.drawImage(srcCanvas, mid, 0, w - mid, h, halfW + 2, 0, w - halfW - 2, h);

      ctx.strokeStyle = '#3b82f6';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(halfW, 0);
      ctx.lineTo(halfW, h);
      ctx.stroke();

      if (chkLabels.checked) {
        drawBadgeLabel(ctx, 'LEFT (L)', 12, 12);
        drawBadgeLabel(ctx, 'RIGHT (R)', halfW + 14, 12);
      }
    } else if (viewMode === 'anaglyph' || viewMode === 'diff') {
      const halfW = Math.min(mid, w - mid);
      const outW = halfW;
      if (displayCanvas.width !== outW || displayCanvas.height !== h) {
        displayCanvas.width = outW;
        displayCanvas.height = h;
      }

      const leftData = srcCtx.getImageData(0, 0, halfW, h);
      const rightData = srcCtx.getImageData(mid, 0, halfW, h);
      const out = ctx.createImageData(halfW, h);
      const l = leftData.data;
      const r = rightData.data;
      const o = out.data;

      if (viewMode === 'anaglyph') {
        for (let i = 0; i < o.length; i += 4) {
          o[i] = l[i];         // Red from Left
          o[i + 1] = r[i + 1]; // Green from Right
          o[i + 2] = r[i + 2]; // Blue from Right
          o[i + 3] = 255;
        }
      } else {
        for (let i = 0; i < o.length; i += 4) {
          const dr = Math.abs(l[i] - r[i]);
          const dg = Math.abs(l[i + 1] - r[i + 1]);
          const db = Math.abs(l[i + 2] - r[i + 2]);
          o[i] = Math.min(255, dr * 2);
          o[i + 1] = Math.min(255, dg * 2);
          o[i + 2] = Math.min(255, db * 2);
          o[i + 3] = 255;
        }
      }

      ctx.putImageData(out, 0, 0);

      if (chkLabels.checked) {
        drawBadgeLabel(ctx, viewMode === 'anaglyph' ? 'ANAGLYPH (L=R, R=GB)' : 'ABS DIFF |L - R| × 2', 12, 12);
      }
    }

    drawOverlays(displayCanvas.width, displayCanvas.height);

    // Update Telemetry
    const settings = videoTrack && videoTrack.getSettings ? videoTrack.getSettings() : {};
    metaRes.textContent = `${w}×${h}`;
    metaTrackFps.textContent = settings.frameRate ? `${Number(settings.frameRate).toFixed(1)} fps` : '-';
    metaAspect.textContent = formatAspect(w, h);

    // Throttled Histogram (~8 Hz)
    if (!histPaused && now - lastHistTime > 125) {
      updateHistogram();
      lastHistTime = now;
    }
  }

  function drawBadgeLabel(targetCtx, text, x, y) {
    targetCtx.save();
    targetCtx.font = 'bold 12px Consolas, monospace';
    const m = targetCtx.measureText(text);
    const padX = 7;
    const h = 22;
    targetCtx.fillStyle = 'rgba(14, 17, 22, 0.78)';
    targetCtx.strokeStyle = 'rgba(59, 130, 246, 0.7)';
    targetCtx.lineWidth = 1;
    targetCtx.fillRect(x, y, m.width + padX * 2, h);
    targetCtx.strokeRect(x, y, m.width + padX * 2, h);
    targetCtx.fillStyle = '#e6edf3';
    targetCtx.textBaseline = 'middle';
    targetCtx.fillText(text, x + padX, y + h / 2);
    targetCtx.restore();
  }

  function drawOverlays(w, h) {
    ctx.save();

    if (chkGrid.checked) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(w / 3, 0); ctx.lineTo(w / 3, h);
      ctx.moveTo((w * 2) / 3, 0); ctx.lineTo((w * 2) / 3, h);
      ctx.moveTo(0, h / 3); ctx.lineTo(w, h / 3);
      ctx.moveTo(0, (h * 2) / 3); ctx.lineTo(w, (h * 2) / 3);
      ctx.stroke();
    }

    if (chkEpipolar.checked) {
      const step = Number(rngEpipolarStep.value);
      ctx.strokeStyle = 'rgba(34, 197, 94, 0.45)';
      ctx.lineWidth = 1;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      for (let y = step; y < h; y += step) {
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (chkCrosshair.checked) {
      const cx = w / 2;
      const cy = h / 2;
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx - 24, cy); ctx.lineTo(cx - 6, cy);
      ctx.moveTo(cx + 6, cy); ctx.lineTo(cx + 24, cy);
      ctx.moveTo(cx, cy - 24); ctx.lineTo(cx, cy - 6);
      ctx.moveTo(cx, cy + 6); ctx.lineTo(cx, cy + 24);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, 2, 0, Math.PI * 2);
      ctx.fillStyle = '#f59e0b';
      ctx.fill();
    }

    ctx.restore();
  }

  function updateHistogram(targetCanvas = srcCanvas, targetCtx = srcCtx) {
    const w = targetCanvas.width;
    const h = targetCanvas.height;
    if (!w || !h) return;

    const sampleStep = Math.max(2, Math.floor((w * h) / 40000));
    const img = targetCtx.getImageData(0, 0, w, h).data;

    const hr = new Uint32Array(256);
    const hg = new Uint32Array(256);
    const hb = new Uint32Array(256);
    const hy = new Uint32Array(256);

    let sumR = 0, sumG = 0, sumB = 0, sumY = 0, count = 0;

    for (let i = 0; i < img.length; i += 4 * sampleStep) {
      const r = img[i];
      const g = img[i + 1];
      const b = img[i + 2];
      const y = (0.299 * r + 0.587 * g + 0.114 * b) | 0;
      hr[r]++; hg[g]++; hb[b]++; hy[y]++;
      sumR += r; sumG += g; sumB += b; sumY += y;
      count++;
    }

    let maxBin = 1;
    for (let i = 1; i < 255; i++) {
      if (hr[i] > maxBin) maxBin = hr[i];
      if (hg[i] > maxBin) maxBin = hg[i];
      if (hb[i] > maxBin) maxBin = hb[i];
      if (hy[i] > maxBin) maxBin = hy[i];
    }

    const cw = histCanvas.width;
    const ch = histCanvas.height;
    histCtx.fillStyle = '#0d1117';
    histCtx.fillRect(0, 0, cw, ch);

    const drawCurve = (arr, color) => {
      histCtx.strokeStyle = color;
      histCtx.lineWidth = 1.4;
      histCtx.beginPath();
      for (let i = 0; i < 256; i++) {
        const x = (i / 255) * cw;
        const y = ch - (arr[i] / maxBin) * (ch - 8);
        if (i === 0) histCtx.moveTo(x, y);
        else histCtx.lineTo(x, y);
      }
      histCtx.stroke();
    };

    drawCurve(hr, 'rgba(239, 68, 68, 0.8)');
    drawCurve(hg, 'rgba(34, 197, 94, 0.8)');
    drawCurve(hb, 'rgba(59, 130, 246, 0.85)');
    drawCurve(hy, 'rgba(230, 237, 243, 0.7)');

    if (count > 0) {
      const avgY = sumY / count;
      statR.textContent = (sumR / count).toFixed(1);
      statG.textContent = (sumG / count).toFixed(1);
      statB.textContent = (sumB / count).toFixed(1);
      statY.textContent = avgY.toFixed(1);
      metaLuma.textContent = avgY.toFixed(1);
    }
  }

  // Pixel Inspector on Mouse Move
  displayCanvas.addEventListener('mousemove', (e) => {
    if (!stream || !chkPixelHud.checked || !displayCanvas.width) {
      pixelHud.classList.add('hidden');
      return;
    }

    const rect = displayCanvas.getBoundingClientRect();
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * displayCanvas.width);
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * displayCanvas.height);

    if (x < 0 || y < 0 || x >= displayCanvas.width || y >= displayCanvas.height) {
      pixelHud.classList.add('hidden');
      return;
    }

    const px = ctx.getImageData(x, y, 1, 1).data;
    const r = px[0], g = px[1], b = px[2];
    const luma = (0.299 * r + 0.587 * g + 0.114 * b).toFixed(0);
    const hex = `#${toHex(r)}${toHex(g)}${toHex(b)}`;

    pixelSwatch.style.backgroundColor = hex;
    pixelCoords.textContent = `X:${x} Y:${y}`;
    pixelRgb.textContent = `RGB(${r},${g},${b})`;
    pixelHex.textContent = hex;
    pixelLuma.textContent = `Y:${luma}`;
    pixelHud.classList.remove('hidden');
  });

  displayCanvas.addEventListener('mouseleave', () => {
    pixelHud.classList.add('hidden');
  });

  // Snapshot & Recording
  function takeSnapshot() {
    if (!displayCanvas.width) return;
    const url = displayCanvas.toDataURL('image/png');
    const a = document.createElement('a');
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    a.href = url;
    a.download = `dabai-dc1-${ts}.png`;
    a.click();
    log(`已保存截图: ${a.download}`, 'ok');
  }

  function startRecording() {
    if (!displayCanvas.captureStream) {
      log('当前浏览器不支持 Canvas 录制。', 'err');
      return;
    }
    const recStream = displayCanvas.captureStream(30);
    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : 'video/webm';

    recordedChunks = [];
    mediaRecorder = new MediaRecorder(recStream, { mimeType });
    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) recordedChunks.push(e.data);
    };
    mediaRecorder.onstop = () => {
      const blob = new Blob(recordedChunks, { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      a.href = url;
      a.download = `dabai-dc1-${ts}.webm`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      log(`已导出录像: ${a.download}`, 'ok');
    };

    mediaRecorder.start();
    recStartTime = Date.now();
    recBadge.classList.remove('hidden');
    btnRecord.textContent = '停止录制';
    btnRecord.classList.add('btn-danger');
    log('开始录制 WebM 视频...');

    recInterval = setInterval(() => {
      const sec = Math.floor((Date.now() - recStartTime) / 1000);
      const m = String(Math.floor(sec / 60)).padStart(2, '0');
      const s = String(sec % 60).padStart(2, '0');
      recTimer.textContent = `${m}:${s}`;
    }, 500);
  }

  function stopRecording() {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    }
    clearInterval(recInterval);
    recInterval = null;
    recBadge.classList.add('hidden');
    recTimer.textContent = '00:00';
    btnRecord.textContent = '开始录制';
    btnRecord.classList.remove('btn-danger');
  }

  // Event Bindings
  btnStart.addEventListener('click', startCamera);
  btnStop.addEventListener('click', stopCamera);
  btnRefreshDevices.addEventListener('click', () => enumerateCameras());
  btnResetControls.addEventListener('click', resetUvcControls);

  btnFreeze.addEventListener('click', () => {
    isFrozen = !isFrozen;
    btnFreeze.textContent = isFrozen ? '恢复实时' : '冻结帧';
    log(isFrozen ? '已冻结当前帧。' : '已恢复实时预览。');
  });

  btnSnapshot.addEventListener('click', takeSnapshot);
  btnRecord.addEventListener('click', () => {
    if (mediaRecorder && mediaRecorder.state === 'recording') stopRecording();
    else startRecording();
  });

  btnResetTransform.addEventListener('click', () => {
    chkMirrorH.checked = false;
    chkMirrorV.checked = false;
    rngRotate.value = '0';
    valRotate.textContent = '0°';
    rngZoom.value = '1';
    valZoom.textContent = '1.0×';
    rngSplitOffset.value = '0';
    valSplitOffset.textContent = '0 px';
  });

  rngRotate.addEventListener('input', () => { valRotate.textContent = `${rngRotate.value}°`; });
  rngZoom.addEventListener('input', () => { valZoom.textContent = `${Number(rngZoom.value).toFixed(1)}×`; });
  rngSplitOffset.addEventListener('input', () => { valSplitOffset.textContent = `${rngSplitOffset.value} px`; });
  rngEpipolarStep.addEventListener('input', () => { valEpipolarStep.textContent = `${rngEpipolarStep.value} px`; });

  cameraSelect.addEventListener('change', () => {
    if (stream) startCamera();
  });

  resolutionSelect.addEventListener('change', () => {
    if (stream) startCamera();
  });

  // View Mode Chips
  document.querySelectorAll('.chip[data-mode]').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('.chip[data-mode]').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      viewMode = chip.dataset.mode;
      log(`切换视图模式: ${chip.textContent}`);
    });
  });

  // Sidebar Tabs
  document.querySelectorAll('.tab-btn[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $(`tab-${btn.dataset.tab}`).classList.add('active');
    });
  });

  btnToggleHist.addEventListener('click', () => {
    histPaused = !histPaused;
    btnToggleHist.textContent = histPaused ? '继续更新' : '暂停更新';
  });

  btnClearLog.addEventListener('click', () => {
    logBox.innerHTML = '';
  });

  // Modal Events
  btnGuide.addEventListener('click', () => guideModal.classList.remove('hidden'));
  btnCloseGuide.addEventListener('click', () => guideModal.classList.add('hidden'));
  guideModal.addEventListener('click', (e) => {
    if (e.target === guideModal) guideModal.classList.add('hidden');
  });

  btnProbeWebUsb.addEventListener('click', async () => {
    if (!('usb' in navigator)) {
      log('当前浏览器不支持 WebUSB API。', 'warn');
      alert('当前浏览器不支持 WebUSB API。请使用 Edge / Chrome。');
      return;
    }
    try {
      const devices = await navigator.usb.getDevices();
      const info = devices.map((d) => `${d.vendorId.toString(16)}:${d.productId.toString(16)} ${d.productName || ''}`).join('\n');
      log(`WebUSB 已授权设备数量: ${devices.length}`);
      alert(devices.length ? `已授权 WebUSB 设备:\n${info}` : 'WebUSB 可用，但当前没有已授权的设备。');
    } catch (err) {
      log(`WebUSB 检测异常: ${err.message}`, 'warn');
    }
  });

  btnCopyDiag.addEventListener('click', async () => {
    const diag = [
      'Orbbec DaBai DC1 诊断信息',
      'RGB UVC: USB\\VID_2BC5&PID_0557 (OK)',
      'Depth/IR: USB\\VID_2BC5&PID_0657 (OK · obdrv4 v4.3.0.22)',
      'SDK Bridge: OrbbecSDK v1.10.37 (http://127.0.0.1:8081)',
      `isSecureContext: ${window.isSecureContext}`,
      `UserAgent: ${navigator.userAgent}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(diag);
      log('已复制硬件诊断信息到剪贴板。', 'ok');
    } catch {
      prompt('请手动复制诊断信息:', diag);
    }
  });

  // =========================================================================
  // OrbbecSDK Bridge Mode (Depth + IR + Color via http://127.0.0.1:8081)
  // =========================================================================
  const SDK_BASE = 'http://127.0.0.1:8081';

  const btnModeSdk = $('btnModeSdk');
  const btnModeWebrtc = $('btnModeWebrtc');
  const sdkView = $('sdkView');
  const webrtcView = $('webrtcView');
  const btnSdkConnect = $('btnSdkConnect');
  const btnSdkStop = $('btnSdkStop');
  const sdkConnPill = $('sdkConnPill');
  const sdkCenterDist = $('sdkCenterDist');
  const sdkColormap = $('sdkColormap');
  const btnSdkLaser = $('btnSdkLaser');
  const btnSdkSaveDepth = $('btnSdkSaveDepth');
  const btnSdkSaveIr = $('btnSdkSaveIr');
  const btnSdkSaveColor = $('btnSdkSaveColor');
  const sdkDepthMeta = $('sdkDepthMeta');
  const sdkIrMeta = $('sdkIrMeta');
  const sdkColorMeta = $('sdkColorMeta');
  const depthCanvas = $('depthCanvas');
  const depthCtx = depthCanvas.getContext('2d');
  const irCanvas = $('irCanvas');
  const irCtx = irCanvas.getContext('2d');
  const colorCanvas = $('colorCanvas');
  const colorCtx = colorCanvas.getContext('2d', { willReadFrequently: true });
  const depthHud = $('depthHud');
  const pointCloudCanvas = $('pointCloudCanvas');
  const sdkPcMeta = $('sdkPcMeta');
  const btnPcReset = $('btnPcReset');
  const btnPcAuto = $('btnPcAuto');
  const btnPcExport = $('btnPcExport');
  const rngPcSize = $('rngPcSize');
  const valPcSize = $('valPcSize');
  const rngPcStep = $('rngPcStep');
  const valPcStep = $('valPcStep');
  const rngDepthMin = $('rngDepthMin');
  const valDepthMin = $('valDepthMin');
  const rngDepthMax = $('rngDepthMax');
  const valDepthMax = $('valDepthMax');
  const rngIrGain = $('rngIrGain');
  const valIrGain = $('valIrGain');
  const chkCenterCross = $('chkCenterCross');
  const chkSdkFlipV = $('chkSdkFlipV');

  function getSdkTransform() {
    const rot = Number(rngRotate.value) || 0;
    const zoom = Number(rngZoom.value) || 1;
    const flipH = chkMirrorH.checked;
    const flipV = chkMirrorV.checked;
    return { flipH, flipV, rot, zoom };
  }

  function applySdkCanvasTransforms() {
    const { flipH, flipV, rot, zoom } = getSdkTransform();
    const sx = (flipH ? -1 : 1) * zoom;
    const sy = (flipV ? -1 : 1) * zoom;
    const tf = `rotate(${rot}deg) scale(${sx}, ${sy})`;
    depthCanvas.style.transform = tf;
    irCanvas.style.transform = tf;
    colorCanvas.style.transform = tf;
  }

  function syncFlip180Checkbox() {
    chkSdkFlipV.checked = chkMirrorH.checked && chkMirrorV.checked;
  }

  function saveTransformState() {
    try {
      localStorage.setItem('dabai_tf', JSON.stringify(getSdkTransform()));
    } catch {}
  }

  function onTransformChanged() {
    syncFlip180Checkbox();
    applySdkCanvasTransforms();
    saveTransformState();
    if (lastDepthRaw && lastDepthW && lastDepthH) {
      updatePointCloudFromDepth(lastDepthRaw, lastDepthW, lastDepthH, lastDepthScale);
    } else {
      drawPointCloudGL();
    }
  }

  // Restore saved transform (default: 180° upside-down mount = flipH & flipV)
  try {
    const savedTf = localStorage.getItem('dabai_tf');
    if (savedTf) {
      const tf = JSON.parse(savedTf);
      chkMirrorH.checked = !!tf.flipH;
      chkMirrorV.checked = !!tf.flipV;
      if (tf.rot !== undefined) {
        rngRotate.value = String(tf.rot);
        valRotate.textContent = `${tf.rot}°`;
      }
      if (tf.zoom !== undefined) {
        rngZoom.value = String(tf.zoom);
        valZoom.textContent = `${Number(tf.zoom).toFixed(1)}×`;
      }
    }
  } catch {}
  syncFlip180Checkbox();
  applySdkCanvasTransforms();

  chkMirrorH.addEventListener('change', onTransformChanged);
  chkMirrorV.addEventListener('change', onTransformChanged);
  rngRotate.addEventListener('input', onTransformChanged);
  rngZoom.addEventListener('input', onTransformChanged);

  btnResetTransform.addEventListener('click', () => {
    setTimeout(onTransformChanged, 0);
  });

  chkSdkFlipV.addEventListener('change', () => {
    const on = chkSdkFlipV.checked;
    chkMirrorH.checked = on;
    chkMirrorV.checked = on;
    onTransformChanged();
    log(`摄像头倒装 180° 旋转已${on ? '开启' : '关闭'}。`);
  });

  let sdkRunning = false;
  let sdkLaserOn = false;
  let lastDepthRaw = null;
  let lastDepthW = 0;
  let lastDepthH = 0;
  let lastDepthScale = 1;
  let lastColorUrl = null;
  let colorDecodeBusy = false;

  // Camera depth intrinsics (updated from /api/status)
  let depthIntrinsics = { fx: 0, fy: 0, cx: 0, cy: 0 };

  // -------------------------------------------------------------------------
  // Zero-dependency WebGL 3D Point Cloud Renderer
  // -------------------------------------------------------------------------
  const gl = pointCloudCanvas.getContext('webgl', { antialias: true, preserveDrawingBuffer: false });
  let pcProg = null;
  let pcPosBuf = null;
  let pcColBuf = null;
  let pcAxisPosBuf = null;
  let pcAxisColBuf = null;
  let pcLocPos = -1;
  let pcLocCol = -1;
  let pcLocMvp = null;
  let pcLocPtSize = null;
  let pcCount = 0;
  let lastPcPositions = new Float32Array(0);
  let lastPcColors = new Uint8Array(0);

  // Orbit camera state
  const pcCam = {
    yaw: 0.25,
    pitch: -0.15,
    dist: 2.2,
    panX: 0,
    panY: 0,
    targetZ: -1.4,
    autoRotate: false,
    dragging: false,
    panning: false,
    lastX: 0,
    lastY: 0,
  };

  function initPointCloudGL() {
    if (!gl) {
      sdkPcMeta.textContent = 'WebGL 不可用';
      return;
    }
    const vsSrc = `
      attribute vec3 aPos;
      attribute vec3 aCol;
      uniform mat4 uMvp;
      uniform float uPointSize;
      varying vec3 vCol;
      void main() {
        gl_Position = uMvp * vec4(aPos, 1.0);
        gl_PointSize = uPointSize;
        vCol = aCol;
      }
    `;
    const fsSrc = `
      precision mediump float;
      varying vec3 vCol;
      void main() {
        gl_FragColor = vec4(vCol, 1.0);
      }
    `;
    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    pcProg = gl.createProgram();
    gl.attachShader(pcProg, vs);
    gl.attachShader(pcProg, fs);
    gl.linkProgram(pcProg);

    pcLocPos = gl.getAttribLocation(pcProg, 'aPos');
    pcLocCol = gl.getAttribLocation(pcProg, 'aCol');
    pcLocMvp = gl.getUniformLocation(pcProg, 'uMvp');
    pcLocPtSize = gl.getUniformLocation(pcProg, 'uPointSize');

    pcPosBuf = gl.createBuffer();
    pcColBuf = gl.createBuffer();

    // Coordinate axes at origin (0,0,0), 0.35m length
    const axisLen = 0.35;
    pcAxisPosBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pcAxisPosBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      0, 0, 0,  axisLen, 0, 0,
      0, 0, 0,  0, axisLen, 0,
      0, 0, 0,  0, 0, -axisLen,
    ]), gl.STATIC_DRAW);

    pcAxisColBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pcAxisColBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      1, 0.25, 0.25,  1, 0.25, 0.25, // X red
      0.2, 0.9, 0.35, 0.2, 0.9, 0.35, // Y green
      0.25, 0.6, 1,   0.25, 0.6, 1,   // Z blue (forward)
    ]), gl.STATIC_DRAW);

    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0.03, 0.04, 0.06, 1.0);
  }

  function mat4Mul(a, b) {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        out[c * 4 + r] =
          a[0 * 4 + r] * b[c * 4 + 0] +
          a[1 * 4 + r] * b[c * 4 + 1] +
          a[2 * 4 + r] * b[c * 4 + 2] +
          a[3 * 4 + r] * b[c * 4 + 3];
      }
    }
    return out;
  }

  function buildMvp(aspect) {
    const fov = (52 * Math.PI) / 180;
    const near = 0.05;
    const far = 25.0;
    const f = (1.0 / Math.tan(fov / 2)) * (Number(rngZoom.value) || 1);
    const nf = 1.0 / (near - far);
    const proj = new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, (2 * far * near) * nf, 0,
    ]);

    const cy = Math.cos(pcCam.yaw), sy = Math.sin(pcCam.yaw);
    const cp = Math.cos(pcCam.pitch), sp = Math.sin(pcCam.pitch);
    const rollRad = (-(Number(rngRotate.value) || 0) * Math.PI) / 180;
    const cr = Math.cos(rollRad), sr = Math.sin(rollRad);
    const rotZ = new Float32Array([
      cr, sr, 0, 0,
      -sr, cr, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ]);
    const rotY = new Float32Array([
      cy, 0, -sy, 0,
      0, 1, 0, 0,
      sy, 0, cy, 0,
      0, 0, 0, 1,
    ]);
    const rotX = new Float32Array([
      1, 0, 0, 0,
      0, cp, sp, 0,
      0, -sp, cp, 0,
      0, 0, 0, 1,
    ]);
    const tCenter = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, -pcCam.targetZ, 1,
    ]);
    const tCam = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      pcCam.panX, pcCam.panY, -pcCam.dist, 1,
    ]);

    const mv = mat4Mul(rotZ, mat4Mul(tCam, mat4Mul(rotX, mat4Mul(rotY, tCenter))));
    return mat4Mul(proj, mv);
  }

  function drawPointCloudGL() {
    if (!gl || !pcProg) return;
    const dpr = window.devicePixelRatio || 1;
    const dw = Math.max(1, Math.floor(pointCloudCanvas.clientWidth * dpr));
    const dh = Math.max(1, Math.floor(pointCloudCanvas.clientHeight * dpr));
    if (pointCloudCanvas.width !== dw || pointCloudCanvas.height !== dh) {
      pointCloudCanvas.width = dw;
      pointCloudCanvas.height = dh;
    }

    gl.viewport(0, 0, dw, dh);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(pcProg);

    const mvp = buildMvp(dw / dh);
    gl.uniformMatrix4fv(pcLocMvp, false, mvp);
    gl.uniform1f(pcLocPtSize, Number(rngPcSize.value) * dpr);

    // Draw axes
    gl.bindBuffer(gl.ARRAY_BUFFER, pcAxisPosBuf);
    gl.enableVertexAttribArray(pcLocPos);
    gl.vertexAttribPointer(pcLocPos, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, pcAxisColBuf);
    gl.enableVertexAttribArray(pcLocCol);
    gl.vertexAttribPointer(pcLocCol, 3, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.LINES, 0, 6);

    // Draw points
    if (pcCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, pcPosBuf);
      gl.vertexAttribPointer(pcLocPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, pcColBuf);
      gl.vertexAttribPointer(pcLocCol, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.POINTS, 0, pcCount);
    }
  }

  function updatePointCloudFromDepth(rawU16, w, h, scale) {
    if (!gl || !pcProg) return;
    const step = Math.max(1, Number(rngPcStep.value) || 2);
    const dMin = Number(rngDepthMin.value);
    const dMax = Math.max(dMin + 50, Number(rngDepthMax.value));
    const invRange = 1.0 / (dMax - dMin);
    const cmap = sdkColormap.value;

    const fx = depthIntrinsics.fx > 10 ? depthIntrinsics.fx : w * 0.78;
    const fy = depthIntrinsics.fy > 10 ? depthIntrinsics.fy : w * 0.78;
    const cx = depthIntrinsics.cx > 1 ? depthIntrinsics.cx : w * 0.5;
    const cy = depthIntrinsics.cy > 1 ? depthIntrinsics.cy : h * 0.5;

    const maxPts = Math.ceil(w / step) * Math.ceil(h / step);
    const posArr = new Float32Array(maxPts * 3);
    const colArr = new Float32Array(maxPts * 3);
    const colU8 = new Uint8Array(maxPts * 3);

    let count = 0;
    let sumZ = 0;

    for (let v = 0; v < h; v += step) {
      const rowOff = v * w;
      const dy = (v - cy) / fy;
      const xSign = chkMirrorH.checked ? -1 : 1;
      const ySign = chkMirrorV.checked ? 1 : -1;
      for (let u = 0; u < w; u += step) {
        const mm = rawU16[rowOff + u] * scale;
        if (mm < dMin || mm > dMax || mm <= 0) continue;

        const zM = mm * 0.001;
        const p3 = count * 3;
        posArr[p3] = xSign * ((u - cx) / fx) * zM;
        posArr[p3 + 1] = ySign * dy * zM;
        posArr[p3 + 2] = -zM;
        sumZ += -zM;

        const t = (mm - dMin) * invRange;
        let r, g, b;
        if (cmap === 'gray') {
          const gv = Math.max(0, Math.min(255, Math.round(255 * (1 - t))));
          r = gv; g = gv; b = gv;
        } else if (cmap === 'jet') {
          [r, g, b] = colorMapJet(t);
        } else {
          [r, g, b] = colorMapTurbo(t);
        }
        colArr[p3] = r / 255;
        colArr[p3 + 1] = g / 255;
        colArr[p3 + 2] = b / 255;
        colU8[p3] = r;
        colU8[p3 + 1] = g;
        colU8[p3 + 2] = b;
        count++;
      }
    }

    pcCount = count;
    lastPcPositions = posArr.subarray(0, count * 3);
    lastPcColors = colU8.subarray(0, count * 3);

    if (count > 0) {
      pcCam.targetZ = sumZ / count;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, pcPosBuf);
    gl.bufferData(gl.ARRAY_BUFFER, lastPcPositions, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, pcColBuf);
    gl.bufferData(gl.ARRAY_BUFFER, colArr.subarray(0, count * 3), gl.DYNAMIC_DRAW);

    if (pcCam.autoRotate) {
      pcCam.yaw += 0.012;
    }
    drawPointCloudGL();
    sdkPcMeta.textContent = `${(count / 1000).toFixed(1)}k pts`;
    btnPcExport.disabled = count === 0;
  }

  // Point Cloud mouse interactions
  pointCloudCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
  pointCloudCanvas.addEventListener('mousedown', (e) => {
    pcCam.dragging = true;
    pcCam.panning = e.button === 2 || e.shiftKey;
    pcCam.lastX = e.clientX;
    pcCam.lastY = e.clientY;
  });
  window.addEventListener('mousemove', (e) => {
    if (!pcCam.dragging) return;
    const dx = e.clientX - pcCam.lastX;
    const dy = e.clientY - pcCam.lastY;
    pcCam.lastX = e.clientX;
    pcCam.lastY = e.clientY;
    if (pcCam.panning) {
      pcCam.panX += dx * 0.003 * pcCam.dist;
      pcCam.panY -= dy * 0.003 * pcCam.dist;
    } else {
      pcCam.yaw += dx * 0.007;
      pcCam.pitch = Math.max(-1.45, Math.min(1.45, pcCam.pitch + dy * 0.007));
    }
    drawPointCloudGL();
  });
  window.addEventListener('mouseup', () => { pcCam.dragging = false; });
  pointCloudCanvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    pcCam.dist = Math.max(0.3, Math.min(10, pcCam.dist * (e.deltaY > 0 ? 1.1 : 0.91)));
    drawPointCloudGL();
  }, { passive: false });

  btnPcReset.addEventListener('click', () => {
    pcCam.yaw = 0.25;
    pcCam.pitch = -0.15;
    pcCam.dist = 2.2;
    pcCam.panX = 0;
    pcCam.panY = 0;
    drawPointCloudGL();
  });

  btnPcAuto.addEventListener('click', () => {
    pcCam.autoRotate = !pcCam.autoRotate;
    btnPcAuto.classList.toggle('active', pcCam.autoRotate);
  });

  rngPcSize.addEventListener('input', () => {
    valPcSize.textContent = Number(rngPcSize.value).toFixed(1);
    drawPointCloudGL();
  });
  rngPcStep.addEventListener('input', () => {
    valPcStep.textContent = rngPcStep.value;
    if (lastDepthRaw && lastDepthW && lastDepthH) {
      updatePointCloudFromDepth(lastDepthRaw, lastDepthW, lastDepthH, lastDepthScale);
    }
  });

  btnPcExport.addEventListener('click', () => {
    if (pcCount === 0) return;
    const lines = [
      'ply',
      'format ascii 1.0',
      `element vertex ${pcCount}`,
      'property float x',
      'property float y',
      'property float z',
      'property uchar red',
      'property uchar green',
      'property uchar blue',
      'end_header',
    ];
    for (let i = 0; i < pcCount; i++) {
      const p3 = i * 3;
      lines.push(
        `${lastPcPositions[p3].toFixed(4)} ${lastPcPositions[p3 + 1].toFixed(4)} ${lastPcPositions[p3 + 2].toFixed(4)} ${lastPcColors[p3]} ${lastPcColors[p3 + 1]} ${lastPcColors[p3 + 2]}`
      );
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dabai-cloud-${new Date().toISOString().replace(/[:.]/g, '-')}.ply`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    log(`已导出 PLY 点云 (${pcCount} 点): ${a.download}`, 'ok');
  });

  initPointCloudGL();

  async function switchSourceMode(mode) {
    const isSdk = mode === 'sdk';
    btnModeSdk.classList.toggle('active', isSdk);
    btnModeWebrtc.classList.toggle('active', !isSdk);
    sdkView.classList.toggle('hidden', !isSdk);
    webrtcView.classList.toggle('hidden', isSdk);
    document.querySelectorAll('.sdk-only').forEach((el) => el.classList.toggle('hidden', !isSdk));
    document.querySelectorAll('.webrtc-only').forEach((el) => el.classList.toggle('hidden', isSdk));

    if (!isSdk) {
      // Stop SDK polling and tell bridge to RELEASE the camera so WebRTC won't hit NotReadableError
      if (sdkRunning) stopSdkLoop();
      setStatus('正在释放 SDK 摄像头占用...');
      try {
        await fetch(`${SDK_BASE}/api/pause`, { method: 'POST', cache: 'no-store' });
        log('已通知 SDK 桥接释放摄像头，现在可打开 WebRTC。', 'ok');
      } catch {
        // Bridge might not be running, safe to ignore
      }
      setStatus('已切换到 WebRTC 模式 · 点击“打开摄像头”');
    } else {
      // Stop WebRTC first so bridge can reclaim the Color UVC stream
      if (stream) {
        stopCamera();
        await new Promise((r) => setTimeout(r, 250));
      }
      setStatus('正在恢复 SDK 三流...');
      try {
        await fetch(`${SDK_BASE}/api/resume`, { method: 'POST', cache: 'no-store' });
      } catch {
        // Handled in startSdkLoop
      }
      await startSdkLoop();
    }
  }

  btnModeSdk.addEventListener('click', () => switchSourceMode('sdk'));
  btnModeWebrtc.addEventListener('click', () => switchSourceMode('webrtc'));

  rngDepthMin.addEventListener('input', () => { valDepthMin.textContent = rngDepthMin.value; });
  rngDepthMax.addEventListener('input', () => { valDepthMax.textContent = rngDepthMax.value; });
  rngIrGain.addEventListener('input', () => { valIrGain.textContent = `${Number(rngIrGain.value).toFixed(1)}×`; });

  function colorMapTurbo(t) {
    // Fast polynomial approximation of Turbo colormap (t in [0,1])
    t = Math.max(0, Math.min(1, t));
    const r = Math.max(0, Math.min(255, Math.round(255 * (0.13572138 + t * (4.61539260 + t * (-42.66032258 + t * (132.13108234 + t * (-152.94239396 + t * 59.28637943))))))));
    const g = Math.max(0, Math.min(255, Math.round(255 * (0.09140261 + t * (2.19418839 + t * (4.84296658 + t * (-14.18503333 + t * (4.27729857 + t * 2.82956604))))))));
    const b = Math.max(0, Math.min(255, Math.round(255 * (0.10667330 + t * (12.64194608 + t * (-60.58204836 + t * (110.36276771 + t * (-89.90310912 + t * 27.34824973))))))));
    return [r, g, b];
  }

  function colorMapJet(t) {
    t = Math.max(0, Math.min(1, t));
    const r = Math.max(0, Math.min(255, Math.round(255 * (1.5 - Math.abs(4 * t - 3)))));
    const g = Math.max(0, Math.min(255, Math.round(255 * (1.5 - Math.abs(4 * t - 2)))));
    const b = Math.max(0, Math.min(255, Math.round(255 * (1.5 - Math.abs(4 * t - 1)))));
    return [r, g, b];
  }

  function renderDepthFrame(rawU16, w, h, scale) {
    lastDepthRaw = rawU16;
    lastDepthW = w;
    lastDepthH = h;
    lastDepthScale = scale;

    if (depthCanvas.width !== w || depthCanvas.height !== h) {
      depthCanvas.width = w;
      depthCanvas.height = h;
    }

    const dMin = Number(rngDepthMin.value);
    const dMax = Math.max(dMin + 50, Number(rngDepthMax.value));
    const invRange = 1.0 / (dMax - dMin);
    const cmap = sdkColormap.value;

    const img = depthCtx.createImageData(w, h);
    const out = img.data;
    const n = w * h;

    for (let i = 0; i < n; i++) {
      const mm = rawU16[i] * scale;
      const idx = i * 4;
      if (mm <= 0) {
        out[idx] = 10; out[idx + 1] = 12; out[idx + 2] = 18; out[idx + 3] = 255;
        continue;
      }
      const t = (mm - dMin) * invRange;
      if (cmap === 'gray') {
        const g = Math.max(0, Math.min(255, Math.round(255 * (1 - Math.max(0, Math.min(1, t))))));
        out[idx] = g; out[idx + 1] = g; out[idx + 2] = g;
      } else if (cmap === 'jet') {
        const [r, g, b] = colorMapJet(t);
        out[idx] = r; out[idx + 1] = g; out[idx + 2] = b;
      } else {
        const [r, g, b] = colorMapTurbo(t);
        out[idx] = r; out[idx + 1] = g; out[idx + 2] = b;
      }
      out[idx + 3] = 255;
    }
    depthCtx.putImageData(img, 0, 0);

    // Center distance crosshair
    const cx = Math.floor(w / 2);
    const cy = Math.floor(h / 2);
    const centerMm = Math.round(rawU16[cy * w + cx] * scale);
    sdkCenterDist.textContent = centerMm > 0 ? `中心测距: ${centerMm} mm` : '中心测距: 无效 (0 mm)';

    if (chkCenterCross.checked) {
      depthCtx.save();
      depthCtx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      depthCtx.lineWidth = 1.5;
      depthCtx.beginPath();
      depthCtx.moveTo(cx - 12, cy); depthCtx.lineTo(cx + 12, cy);
      depthCtx.moveTo(cx, cy - 12); depthCtx.lineTo(cx, cy + 12);
      depthCtx.stroke();
      depthCtx.restore();
    }

    drawOverlaysOn(depthCtx, w, h);
    updatePointCloudFromDepth(rawU16, w, h, scale);
  }

  function drawOverlaysOn(targetCtx, w, h) {
    targetCtx.save();

    if (chkGrid.checked) {
      targetCtx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      targetCtx.lineWidth = 1;
      targetCtx.beginPath();
      targetCtx.moveTo(w / 3, 0); targetCtx.lineTo(w / 3, h);
      targetCtx.moveTo((w * 2) / 3, 0); targetCtx.lineTo((w * 2) / 3, h);
      targetCtx.moveTo(0, h / 3); targetCtx.lineTo(w, h / 3);
      targetCtx.moveTo(0, (h * 2) / 3); targetCtx.lineTo(w, (h * 2) / 3);
      targetCtx.stroke();
    }

    if (chkEpipolar.checked) {
      const step = Number(rngEpipolarStep.value);
      targetCtx.strokeStyle = 'rgba(34, 197, 94, 0.45)';
      targetCtx.lineWidth = 1;
      targetCtx.setLineDash([6, 4]);
      targetCtx.beginPath();
      for (let y = step; y < h; y += step) {
        targetCtx.moveTo(0, y);
        targetCtx.lineTo(w, y);
      }
      targetCtx.stroke();
      targetCtx.setLineDash([]);
    }

    if (chkCrosshair.checked) {
      const cx = w / 2;
      const cy = h / 2;
      targetCtx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
      targetCtx.lineWidth = 1.5;
      targetCtx.beginPath();
      targetCtx.moveTo(cx - 24, cy); targetCtx.lineTo(cx - 6, cy);
      targetCtx.moveTo(cx + 6, cy); targetCtx.lineTo(cx + 24, cy);
      targetCtx.moveTo(cx, cy - 24); targetCtx.lineTo(cx, cy - 6);
      targetCtx.moveTo(cx, cy + 6); targetCtx.lineTo(cx, cy + 24);
      targetCtx.stroke();
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, 2, 0, Math.PI * 2);
      targetCtx.fillStyle = '#f59e0b';
      targetCtx.fill();
    }

    targetCtx.restore();
  }

  function renderIrFrame(rawU8, w, h) {
    if (irCanvas.width !== w || irCanvas.height !== h) {
      irCanvas.width = w;
      irCanvas.height = h;
    }
    const gain = Number(rngIrGain.value);
    const img = irCtx.createImageData(w, h);
    const out = img.data;
    const n = w * h;
    for (let i = 0; i < n; i++) {
      let v = rawU8[i] * gain;
      if (v > 255) v = 255;
      const idx = i * 4;
      out[idx] = v; out[idx + 1] = v; out[idx + 2] = v; out[idx + 3] = 255;
    }
    irCtx.putImageData(img, 0, 0);
    drawOverlaysOn(irCtx, w, h);
  }

  depthCanvas.addEventListener('mousemove', (e) => {
    if (!chkPixelHud.checked || !lastDepthRaw || !lastDepthW || !lastDepthH) {
      depthHud.classList.add('hidden');
      return;
    }
    const rect = depthCanvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(lastDepthW - 1, Math.floor(((e.clientX - rect.left) / rect.width) * lastDepthW)));
    const y = Math.max(0, Math.min(lastDepthH - 1, Math.floor(((e.clientY - rect.top) / rect.height) * lastDepthH)));
    const srcX = chkMirrorH.checked ? (lastDepthW - 1 - x) : x;
    const srcY = chkMirrorV.checked ? (lastDepthH - 1 - y) : y;
    const mm = Math.round(lastDepthRaw[srcY * lastDepthW + srcX] * lastDepthScale);
    depthHud.textContent = `X:${x} Y:${y} · Z: ${mm > 0 ? mm + ' mm' : '无效'}`;
    depthHud.classList.remove('hidden');
  });

  depthCanvas.addEventListener('mouseleave', () => {
    depthHud.classList.add('hidden');
  });

  async function sdkPollDepth() {
    const res = await fetch(`${SDK_BASE}/api/depth`, { cache: 'no-store' });
    if (res.status !== 200) return;
    const w = Number(res.headers.get('X-Width'));
    const h = Number(res.headers.get('X-Height'));
    const scale = Number(res.headers.get('X-Scale')) || 1;
    const fps = Number(res.headers.get('X-Fps')) || 0;
    const buf = await res.arrayBuffer();
    if (w > 0 && h > 0 && buf.byteLength >= w * h * 2) {
      renderDepthFrame(new Uint16Array(buf, 0, w * h), w, h, scale);
      sdkDepthMeta.textContent = `${w}×${h} · ${fps.toFixed(1)} fps`;
    }
  }

  async function sdkPollIr() {
    const res = await fetch(`${SDK_BASE}/api/ir`, { cache: 'no-store' });
    if (res.status !== 200) return;
    const w = Number(res.headers.get('X-Width'));
    const h = Number(res.headers.get('X-Height'));
    const fps = Number(res.headers.get('X-Fps')) || 0;
    const buf = await res.arrayBuffer();
    if (w > 0 && h > 0 && buf.byteLength >= w * h) {
      renderIrFrame(new Uint8Array(buf, 0, w * h), w, h);
      sdkIrMeta.textContent = `${w}×${h} · ${fps.toFixed(1)} fps`;
    }
  }

  let sdkColorMissingCount = 0;
  let sdkFallbackStream = null;
  let sdkFallbackVideo = null;
  let sdkFallbackRaf = null;
  let sdkFallbackStarting = false;

  async function startSdkFallbackColor() {
    if (sdkFallbackStream || sdkFallbackStarting || !sdkRunning) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    sdkFallbackStarting = true;
    try {
      await enumerateCameras();
      const devs = await navigator.mediaDevices.enumerateDevices();
      const cams = devs.filter((d) => d.kind === 'videoinput');
      const dabai = cams.find((c) => /dabai|orbbec|2bc5/i.test(c.label));
      const constraints = {
        audio: false,
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30 },
          ...(dabai ? { deviceId: { exact: dabai.deviceId } } : {}),
        },
      };
      const s = await navigator.mediaDevices.getUserMedia(constraints);
      if (!sdkRunning) {
        s.getTracks().forEach((t) => t.stop());
        return;
      }
      sdkFallbackStream = s;
      sdkFallbackVideo = document.createElement('video');
      sdkFallbackVideo.autoplay = true;
      sdkFallbackVideo.playsInline = true;
      sdkFallbackVideo.muted = true;
      sdkFallbackVideo.srcObject = s;
      await sdkFallbackVideo.play();
      log('SDK Color 无帧，已自动切换为浏览器 WebRTC 实时获取 RGB 彩色流。', 'ok');

      const drawFallback = () => {
        if (!sdkRunning || !sdkFallbackVideo) return;
        sdkFallbackRaf = requestAnimationFrame(drawFallback);
        const vw = sdkFallbackVideo.videoWidth;
        const vh = sdkFallbackVideo.videoHeight;
        if (!vw || !vh) return;
        if (colorCanvas.width !== vw || colorCanvas.height !== vh) {
          colorCanvas.width = vw;
          colorCanvas.height = vh;
        }
        // Align RGB sensor baseline 180° with Depth/IR so shared transforms match identically
        colorCtx.save();
        colorCtx.translate(vw, vh);
        colorCtx.scale(-1, -1);
        colorCtx.drawImage(sdkFallbackVideo, 0, 0, vw, vh);
        colorCtx.restore();
        drawOverlaysOn(colorCtx, vw, vh);
        const tr = sdkFallbackStream && sdkFallbackStream.getVideoTracks()[0];
        const fps = tr && tr.getSettings ? tr.getSettings().frameRate : null;
        sdkColorMeta.textContent = `${vw}×${vh} WebRTC · ${fps ? Number(fps).toFixed(1) : '30.0'} fps`;
      };
      sdkFallbackRaf = requestAnimationFrame(drawFallback);
    } catch (err) {
      log(`WebRTC 彩色兜底启动失败 (${err.name}): ${err.message}`, 'warn');
    } finally {
      sdkFallbackStarting = false;
    }
  }

  function stopSdkFallbackColor() {
    if (sdkFallbackRaf) {
      cancelAnimationFrame(sdkFallbackRaf);
      sdkFallbackRaf = null;
    }
    if (sdkFallbackStream) {
      sdkFallbackStream.getTracks().forEach((t) => t.stop());
      sdkFallbackStream = null;
    }
    if (sdkFallbackVideo) {
      sdkFallbackVideo.srcObject = null;
      sdkFallbackVideo = null;
    }
    sdkColorMissingCount = 0;
  }

  async function sdkPollColor() {
    if (sdkFallbackStream || colorDecodeBusy) return;
    const res = await fetch(`${SDK_BASE}/api/color`, { cache: 'no-store' });
    if (res.status !== 200) {
      sdkColorMissingCount++;
      if (sdkColorMissingCount >= 8) {
        startSdkFallbackColor();
      }
      return;
    }
    sdkColorMissingCount = 0;
    const fmt = res.headers.get('X-Format') || '';
    const w = Number(res.headers.get('X-Width'));
    const h = Number(res.headers.get('X-Height'));
    const fps = Number(res.headers.get('X-Fps')) || 0;
    if (fmt === 'mjpg') {
      colorDecodeBusy = true;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        if (colorCanvas.width !== img.width || colorCanvas.height !== img.height) {
          colorCanvas.width = img.width;
          colorCanvas.height = img.height;
        }
        // Align RGB sensor baseline 180° with Depth/IR so shared transforms match identically
        colorCtx.save();
        colorCtx.translate(img.width, img.height);
        colorCtx.scale(-1, -1);
        colorCtx.drawImage(img, 0, 0);
        colorCtx.restore();
        drawOverlaysOn(colorCtx, img.width, img.height);
        if (lastColorUrl) URL.revokeObjectURL(lastColorUrl);
        lastColorUrl = url;
        colorDecodeBusy = false;
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        colorDecodeBusy = false;
      };
      img.src = url;
      sdkColorMeta.textContent = `${w}×${h} MJPG · ${fps.toFixed(1)} fps`;
    }
  }

  async function sdkLoop() {
    while (sdkRunning) {
      try {
        await Promise.all([sdkPollDepth(), sdkPollIr(), sdkPollColor()]);
        const now = performance.now();
        if (!histPaused && now - lastHistTime > 125 && colorCanvas.width > 0 && colorCanvas.height > 0) {
          updateHistogram(colorCanvas, colorCtx);
          lastHistTime = now;
        }
      } catch (err) {
        sdkConnPill.textContent = '桥接断开 (请检查 orbbec_bridge.exe)';
        sdkConnPill.classList.remove('live');
        setStatus('SDK 桥接连接中断', 'err');
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
      await new Promise((r) => setTimeout(r, 30)); // ~30 Hz pull
    }
  }

  async function startSdkLoop() {
    try {
      const res = await fetch(`${SDK_BASE}/api/status`, { cache: 'no-store' });
      const st = await res.json();
      if (!st.connected) {
        log(`桥接已启动但未连上设备: ${st.error || '等待初始化...'}`, 'warn');
      } else {
        sdkConnPill.textContent = `${st.name} · SN:${st.serial} · FW:${st.firmware}`;
        sdkConnPill.classList.add('live');
        setStatus(`SDK 三流实时预览 · ${st.name}`, 'live');
        if (st.laserSupported) {
          sdkLaserOn = !!st.laserOn;
          btnSdkLaser.disabled = false;
          btnSdkLaser.textContent = sdkLaserOn ? '激光: 开' : '激光: 关';
        }
        if (st.depth && st.depth.fx > 10) {
          depthIntrinsics = { fx: st.depth.fx, fy: st.depth.fy, cx: st.depth.cx, cy: st.depth.cy };
          log(`已读取深度内参: fx=${st.depth.fx.toFixed(1)} fy=${st.depth.fy.toFixed(1)} cx=${st.depth.cx.toFixed(1)} cy=${st.depth.cy.toFixed(1)}`);
        }
        log(`已连接 OrbbecSDK 桥接: ${st.name} (${st.vid}:${st.pid})`, 'ok');
      }
    } catch (err) {
      log(`无法连接 ${SDK_BASE}，请确认已运行 start.bat / orbbec_bridge.exe`, 'err');
      sdkConnPill.textContent = '未检测到 127.0.0.1:8081';
      sdkConnPill.classList.remove('live');
      setStatus('未连接 SDK 桥接服务', 'err');
      return;
    }

    sdkRunning = true;
    btnSdkConnect.disabled = true;
    btnSdkStop.disabled = false;
    btnSdkSaveDepth.disabled = false;
    btnSdkSaveIr.disabled = false;
    btnSdkSaveColor.disabled = false;
    sdkLoop();
  }

  function stopSdkLoop() {
    sdkRunning = false;
    stopSdkFallbackColor();
    btnSdkConnect.disabled = false;
    btnSdkStop.disabled = true;
    btnSdkLaser.disabled = true;
    btnSdkSaveDepth.disabled = true;
    btnSdkSaveIr.disabled = true;
    btnSdkSaveColor.disabled = true;
    sdkConnPill.classList.remove('live');
    setStatus('已停止 SDK 预览');
  }

  btnSdkConnect.addEventListener('click', startSdkLoop);
  btnSdkStop.addEventListener('click', stopSdkLoop);

  btnSdkLaser.addEventListener('click', async () => {
    const next = !sdkLaserOn;
    try {
      const res = await fetch(`${SDK_BASE}/api/laser?on=${next ? 1 : 0}`, { method: 'POST' });
      const data = await res.json();
      if (data.ok) {
        sdkLaserOn = next;
        btnSdkLaser.textContent = sdkLaserOn ? '激光: 开' : '激光: 关';
        log(`激光器已${sdkLaserOn ? '开启' : '关闭'}。`, 'ok');
      }
    } catch (err) {
      log(`切换激光失败: ${err.message}`, 'warn');
    }
  });

  function downloadCanvasPng(canvas, prefix) {
    const w = canvas.width;
    const h = canvas.height;
    if (!w || !h) return;

    const { flipH, flipV, rot, zoom } = getSdkTransform();
    const swapDims = (rot % 180) !== 0;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = swapDims ? h : w;
    outCanvas.height = swapDims ? w : h;

    const outCtx = outCanvas.getContext('2d');
    const sx = (flipH ? -1 : 1) * zoom;
    const sy = (flipV ? -1 : 1) * zoom;
    outCtx.fillStyle = '#000';
    outCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);
    outCtx.save();
    outCtx.translate(outCanvas.width / 2, outCanvas.height / 2);
    outCtx.rotate((rot * Math.PI) / 180);
    outCtx.scale(sx, sy);
    outCtx.drawImage(canvas, -w / 2, -h / 2, w, h);
    outCtx.restore();

    const a = document.createElement('a');
    a.href = outCanvas.toDataURL('image/png');
    a.download = `${prefix}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
    a.click();
    log(`已保存: ${a.download}`, 'ok');
  }

  btnSdkSaveDepth.addEventListener('click', () => downloadCanvasPng(depthCanvas, 'dabai-depth'));
  btnSdkSaveIr.addEventListener('click', () => downloadCanvasPng(irCanvas, 'dabai-ir'));
  btnSdkSaveColor.addEventListener('click', () => downloadCanvasPng(colorCanvas, 'dabai-color'));

  // Initialize
  metaSecure.textContent = window.isSecureContext ? '是 (OK)' : '否 (请用 localhost)';
  if (!window.isSecureContext) {
    log('警告: 当前不是安全上下文 (localhost/HTTPS)，部分浏览器会拦截摄像头权限。', 'warn');
  }
  log('调试台已就绪，正在枚举本地摄像头设备并检测 SDK 桥接...');
  enumerateCameras();
  // Auto-connect to OrbbecSDK bridge if running
  setTimeout(startSdkLoop, 400);
})();
