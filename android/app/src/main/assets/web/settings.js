(function () {
  const DEFAULT_CONFIG = {
    clock: { format24h: true, showSeconds: true, blinkColon: true, showDate: true, showWeekday: true, fontFamily: 'Outfit', clockScale: 1.0 },
    layout: { mode: 'landscape', showForecast: true, showHumidity: true, showWind: true, showPressure: true, burnInProtection: true, nightAutoMode: 'light', nightTemplate: 'ambient', nightTheme: 'amoled', nightDimEnabled: true, nightLuxThreshold: 8, nightStart: '23:00', nightEnd: '07:00', nightOpacity: 0.45 },
    theme: { preset: 'amoled', bgStyle: 'pure-black', accentColor: '#38bdf8', indoorColor: '#34d399', outdoorColor: '#fbbf24', textColor: '#f8fafc', animatedIcons: true, glowIntensity: 0.55 },
    sensor: { mode: 'tuya-sharing', ip: '192.168.1.66', port: 6668, path: '/', deviceId: '', localKey: '', tuyaUserCode: '', tempKey: 'temperature', humidityKey: 'humidity', pollIntervalSec: 15, tempOffset: 0.0, demoFallback: true, roomLabel: 'Дома' },
    weather: { locationMode: 'auto', cityName: 'Москва', regionName: '', latitude: 55.7558, longitude: 37.6173, updateIntervalMin: 15, units: 'celsius' },
    weatherAlerts: { enabled: true, showUpcomingPrecip: false },
    radar: { enabled: true, onlyMyRegion: true, myRegion: '', showWhenClear: false, alertRadiusKm: 250, pollIntervalSec: 60, soundEnabled: false, uavSound: 'tactical-ping', missileSound: 'air-raid', soundVolume: 0.7, soundCooldownMin: 5 },
    gemini: { enabled: true, wakeWordEnabled: true, speakReplies: true, apiKey: '', model: 'gemini-3.8-live', voice: 'Aoede', continuousDialog: true, tvNoiseFilter: 'strong' },
    unihome: { enabled: true, url: 'http://127.0.0.1:8788', token: '' },
    updates: { repo: 'Sh1lka/AuraDesk', token: '' }
  };

  let cfg = structuredClone(DEFAULT_CONFIG);
  const previewFrame = document.getElementById('previewFrame');
  const phoneFrame = document.getElementById('phoneFrame');
  const saveStatus = document.getElementById('saveStatus');

  // Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.section-card').forEach((s) => s.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
    });
  });

  // Preview orientation toggle
  document.getElementById('previewLandscapeBtn').addEventListener('click', () => phoneFrame.classList.remove('portrait'));
  document.getElementById('previewPortraitBtn').addEventListener('click', () => phoneFrame.classList.add('portrait'));

  let previewForceNight = false;
  let previewDemoWeatherAlert = '';

  function computeSunTimes(lat, lon, date = new Date()) {
    const rad = Math.PI / 180;
    const start = new Date(date.getFullYear(), 0, 0);
    const dayOfYear = Math.floor((date - start) / 86400000);
    const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1);
    const eqTime = 229.18 * (0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma) - 0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma));
    const decl = 0.006918 - 0.399912 * Math.cos(gamma) + 0.070257 * Math.sin(gamma) - 0.006758 * Math.cos(2 * gamma) + 0.000907 * Math.sin(2 * gamma);
    const cosHa = (Math.cos(90.833 * rad) / (Math.cos(lat * rad) * Math.cos(decl))) - Math.tan(lat * rad) * Math.tan(decl);
    if (cosHa > 1) return { text: 'Полярная ночь' };
    if (cosHa < -1) return { text: 'Полярный день' };
    const haDeg = Math.acos(cosHa) / rad;
    const tzOffsetMin = -date.getTimezoneOffset();
    const sr = ((Math.round(720 - 4 * (lon + haDeg) - eqTime + tzOffsetMin) % 1440) + 1440) % 1440;
    const ss = ((Math.round(720 - 4 * (lon - haDeg) - eqTime + tzOffsetMin) % 1440) + 1440) % 1440;
    const fmt = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    return { text: `☀ Восход: ${fmt(sr)} · 🌇 Закат: ${fmt(ss)}` };
  }

  function pushPreview() {
    if (previewFrame && previewFrame.contentWindow) {
      previewFrame.contentWindow.postMessage({
        type: 'APPLY_CONFIG',
        config: {
          ...cfg,
          _previewNight: previewForceNight,
          _demoWeatherAlert: previewDemoWeatherAlert
        }
      }, '*');
    }
  }

  function bindValue(id, getter, setter, transform = (v) => v) {
    const el = document.getElementById(id);
    if (!el) return;
    if (el.type === 'checkbox') {
      el.checked = Boolean(getter());
      el.addEventListener('change', () => { setter(el.checked); pushPreview(); });
    } else {
      el.value = getter() ?? '';
      el.addEventListener('input', () => { setter(transform(el.value)); updateLabels(); pushPreview(); });
    }
  }

  function updateLabels() {
    document.getElementById('glowVal').textContent = Math.round((cfg.theme.glowIntensity ?? 0.55) * 100) + '%';
    document.getElementById('scaleVal').textContent = Number(cfg.clock.clockScale || 1).toFixed(2).replace(/\.00$/, '.0') + 'x';
    document.getElementById('nightOpVal').textContent = Math.round((cfg.layout.nightOpacity ?? 0.65) * 100) + '%';
    const luxValEl = document.getElementById('nightLuxVal');
    if (luxValEl) luxValEl.textContent = (cfg.layout.nightLuxThreshold ?? 8) + ' лк';
    const sv = document.getElementById('soundVolVal');
    if (sv) sv.textContent = Math.round((cfg.radar.soundVolume ?? 0.7) * 100) + '%';
    const sunEl = document.getElementById('sunTimesInfo');
    if (sunEl) {
      sunEl.textContent = computeSunTimes(Number(cfg.weather.latitude || 55.75), Number(cfg.weather.longitude || 37.61)).text;
    }
    const regHint = document.getElementById('radarRegionAutoHint');
    if (regHint) {
      const custom = (cfg.radar?.myRegion || '').trim();
      const autoLabel = [cfg.weather?.cityName, cfg.weather?.regionName].filter(Boolean).join(', ') || 'выбранный город';
      regHint.textContent = custom
        ? `Фильтр вручную: ${custom}`
        : `Авто-определение региона по локации: ${autoLabel} (и прилегающая область)`;
    }
    const clearRow = document.getElementById('radarShowClearRow');
    if (clearRow) {
      const onlyReg = cfg.radar?.onlyMyRegion !== false;
      clearRow.style.opacity = onlyReg ? '0.45' : '1';
      clearRow.style.pointerEvents = onlyReg ? 'none' : 'auto';
    }
    document.querySelectorAll('.preset-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.preset === cfg.theme.preset);
    });
    document.querySelectorAll('.template-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.template === cfg.layout.mode);
    });
  }

  function populateForm() {
    // Theme
    bindValue('bgStyle', () => cfg.theme.bgStyle, (v) => (cfg.theme.bgStyle = v));
    bindValue('accentColor', () => cfg.theme.accentColor, (v) => (cfg.theme.accentColor = v));
    bindValue('textColor', () => cfg.theme.textColor, (v) => (cfg.theme.textColor = v));
    bindValue('indoorColor', () => cfg.theme.indoorColor, (v) => (cfg.theme.indoorColor = v));
    bindValue('outdoorColor', () => cfg.theme.outdoorColor, (v) => (cfg.theme.outdoorColor = v));
    bindValue('glowIntensity', () => cfg.theme.glowIntensity, (v) => (cfg.theme.glowIntensity = Number(v)), Number);
    bindValue('animatedIcons', () => cfg.theme.animatedIcons, (v) => (cfg.theme.animatedIcons = v));

    // Clock & layout
    bindValue('layoutMode', () => cfg.layout.mode, (v) => (cfg.layout.mode = v));
    bindValue('fontFamily', () => cfg.clock.fontFamily, (v) => (cfg.clock.fontFamily = v));
    bindValue('clockScale', () => cfg.clock.clockScale, (v) => (cfg.clock.clockScale = Number(v)), Number);
    bindValue('format24h', () => cfg.clock.format24h, (v) => (cfg.clock.format24h = v));
    bindValue('showSeconds', () => cfg.clock.showSeconds, (v) => (cfg.clock.showSeconds = v));
    bindValue('blinkColon', () => cfg.clock.blinkColon, (v) => (cfg.clock.blinkColon = v));
    bindValue('showDate', () => cfg.clock.showDate, (v) => (cfg.clock.showDate = v));
    bindValue('showWeekday', () => cfg.clock.showWeekday, (v) => (cfg.clock.showWeekday = v));
    bindValue('showForecast', () => cfg.layout.showForecast, (v) => (cfg.layout.showForecast = v));
    bindValue('showHumidity', () => cfg.layout.showHumidity, (v) => (cfg.layout.showHumidity = v));
    bindValue('showWind', () => cfg.layout.showWind, (v) => (cfg.layout.showWind = v));
    bindValue('showPressure', () => cfg.layout.showPressure !== false, (v) => (cfg.layout.showPressure = v));
    bindValue('burnInProtection', () => cfg.layout.burnInProtection, (v) => (cfg.layout.burnInProtection = v));
    if (!cfg.layout.nightAutoMode) {
      cfg.layout.nightAutoMode = cfg.layout.nightDimEnabled ? 'schedule' : 'light';
    }
    bindValue('nightAutoMode', () => cfg.layout.nightAutoMode, (v) => {
      cfg.layout.nightAutoMode = v;
      cfg.layout.nightDimEnabled = (v !== 'off');
    });
    bindValue('nightLuxThreshold', () => cfg.layout.nightLuxThreshold ?? 8, (v) => (cfg.layout.nightLuxThreshold = Number(v) || 8), Number);
    bindValue('nightTemplate', () => cfg.layout.nightTemplate || 'ambient', (v) => (cfg.layout.nightTemplate = v));
    bindValue('nightTheme', () => cfg.layout.nightTheme || 'amoled', (v) => (cfg.layout.nightTheme = v));
    bindValue('nightStart', () => cfg.layout.nightStart, (v) => (cfg.layout.nightStart = v));
    bindValue('nightEnd', () => cfg.layout.nightEnd, (v) => (cfg.layout.nightEnd = v));
    bindValue('nightOpacity', () => cfg.layout.nightOpacity ?? 0.65, (v) => (cfg.layout.nightOpacity = Number(v)), Number);

    const prevNightChk = document.getElementById('previewNightToggle');
    if (prevNightChk) {
      prevNightChk.checked = previewForceNight;
      prevNightChk.addEventListener('change', () => {
        previewForceNight = prevNightChk.checked;
        pushPreview();
      });
    }

    // Sensor
    bindValue('sensorMode', () => cfg.sensor.mode, (v) => (cfg.sensor.mode = v));
    bindValue('tuyaUserCode', () => cfg.sensor.tuyaUserCode, (v) => (cfg.sensor.tuyaUserCode = v.trim()));
    bindValue('sensorIp', () => cfg.sensor.ip, (v) => (cfg.sensor.ip = v.trim()));
    bindValue('sensorPort', () => cfg.sensor.port, (v) => (cfg.sensor.port = Number(v) || 6668), Number);
    bindValue('deviceId', () => cfg.sensor.deviceId, (v) => (cfg.sensor.deviceId = v.trim()));
    bindValue('localKey', () => cfg.sensor.localKey, (v) => (cfg.sensor.localKey = v.trim()));
    bindValue('sensorPath', () => cfg.sensor.path, (v) => (cfg.sensor.path = v.trim() || '/'));
    bindValue('roomLabel', () => cfg.sensor.roomLabel, (v) => (cfg.sensor.roomLabel = v));
    bindValue('tempKey', () => cfg.sensor.tempKey, (v) => (cfg.sensor.tempKey = v.trim()));
    bindValue('humidityKey', () => cfg.sensor.humidityKey, (v) => (cfg.sensor.humidityKey = v.trim()));
    bindValue('pollIntervalSec', () => cfg.sensor.pollIntervalSec, (v) => (cfg.sensor.pollIntervalSec = Number(v) || 15), Number);
    bindValue('tempOffset', () => cfg.sensor.tempOffset, (v) => (cfg.sensor.tempOffset = Number(v) || 0), Number);
    bindValue('demoFallback', () => cfg.sensor.demoFallback, (v) => (cfg.sensor.demoFallback = v));

    // Weather & Windows 11 Weather Alerts
    if (!cfg.weatherAlerts) cfg.weatherAlerts = { ...DEFAULT_CONFIG.weatherAlerts };
    bindValue('locationMode', () => cfg.weather.locationMode || 'auto', (v) => { cfg.weather.locationMode = v; updateLabels(); });
    bindValue('cityName', () => cfg.weather.cityName, (v) => { cfg.weather.cityName = v; updateLabels(); });
    bindValue('latitude', () => cfg.weather.latitude, (v) => (cfg.weather.latitude = Number(v)), Number);
    bindValue('longitude', () => cfg.weather.longitude, (v) => (cfg.weather.longitude = Number(v)), Number);
    bindValue('weatherUnits', () => cfg.weather.units, (v) => (cfg.weather.units = v));
    bindValue('updateIntervalMin', () => cfg.weather.updateIntervalMin, (v) => (cfg.weather.updateIntervalMin = Number(v) || 15), Number);
    bindValue('weatherAlertsEnabled', () => cfg.weatherAlerts.enabled !== false, (v) => (cfg.weatherAlerts.enabled = v));
    bindValue('showUpcomingPrecip', () => Boolean(cfg.weatherAlerts.showUpcomingPrecip), (v) => (cfg.weatherAlerts.showUpcomingPrecip = v));

    const prevAlertSel = document.getElementById('previewWeatherAlert');
    if (prevAlertSel) {
      prevAlertSel.value = previewDemoWeatherAlert;
      prevAlertSel.addEventListener('change', () => {
        previewDemoWeatherAlert = prevAlertSel.value;
        pushPreview();
      });
    }

    // Radar & Sounds
    const uavSel = document.getElementById('uavSound');
    const misSel = document.getElementById('missileSound');
    if (globalThis.AlertSounds && uavSel && misSel && !uavSel.options.length) {
      AlertSounds.SOUND_LIST.forEach((s) => {
        uavSel.add(new Option(s.name, s.id));
        misSel.add(new Option(s.name, s.id));
      });
    }
    bindValue('radarEnabled', () => cfg.radar.enabled, (v) => (cfg.radar.enabled = v));
    bindValue('radarOnlyMyRegion', () => cfg.radar.onlyMyRegion !== false, (v) => { cfg.radar.onlyMyRegion = v; updateLabels(); });
    bindValue('radarMyRegion', () => cfg.radar.myRegion || '', (v) => { cfg.radar.myRegion = v.trim(); updateLabels(); });
    bindValue('radarShowWhenClear', () => cfg.radar.showWhenClear, (v) => (cfg.radar.showWhenClear = v));
    bindValue('alertRadiusKm', () => cfg.radar.alertRadiusKm, (v) => (cfg.radar.alertRadiusKm = Number(v) || 250), Number);
    bindValue('radarPollSec', () => cfg.radar.pollIntervalSec, (v) => (cfg.radar.pollIntervalSec = Number(v) || 60), Number);
    bindValue('soundEnabled', () => cfg.radar.soundEnabled, (v) => (cfg.radar.soundEnabled = v));
    bindValue('uavSound', () => cfg.radar.uavSound, (v) => (cfg.radar.uavSound = v));
    bindValue('missileSound', () => cfg.radar.missileSound, (v) => (cfg.radar.missileSound = v));
    bindValue('soundVolume', () => cfg.radar.soundVolume, (v) => (cfg.radar.soundVolume = Number(v)), Number);
    bindValue('soundCooldownMin', () => cfg.radar.soundCooldownMin, (v) => (cfg.radar.soundCooldownMin = Number(v) || 5), Number);

    // Gemini
    bindValue('geminiEnabled', () => cfg.gemini.enabled, (v) => (cfg.gemini.enabled = v));
    bindValue('geminiWakeWord', () => cfg.gemini.wakeWordEnabled, (v) => (cfg.gemini.wakeWordEnabled = v));
    bindValue('geminiSpeak', () => cfg.gemini.speakReplies, (v) => (cfg.gemini.speakReplies = v));
    bindValue('geminiContinuous', () => cfg.gemini.continuousDialog, (v) => (cfg.gemini.continuousDialog = v));
    bindValue('geminiTvNoiseFilter', () => cfg.gemini.tvNoiseFilter || 'strong', (v) => (cfg.gemini.tvNoiseFilter = v));
    bindValue('geminiVoice', () => cfg.gemini.voice, (v) => (cfg.gemini.voice = v));
    bindValue('geminiApiKey', () => cfg.gemini.apiKey, (v) => (cfg.gemini.apiKey = v.trim()));
    bindValue('geminiModel', () => cfg.gemini.model, (v) => (cfg.gemini.model = v));

    // UniHome Smart-Home Bridge
    if (!cfg.unihome) cfg.unihome = { ...DEFAULT_CONFIG.unihome };
    bindValue('unihomeEnabled', () => cfg.unihome.enabled !== false, (v) => (cfg.unihome.enabled = v));
    bindValue('unihomeUrl', () => cfg.unihome.url || 'http://127.0.0.1:8788', (v) => (cfg.unihome.url = v.trim()));
    bindValue('unihomeToken', () => cfg.unihome.token || '', (v) => (cfg.unihome.token = v.trim()));

    // Updates (OTA)
    if (!cfg.updates) cfg.updates = { ...DEFAULT_CONFIG.updates };
    const repoSel = document.getElementById('updatesRepoPreset');
    const repoInp = document.getElementById('updatesRepo');
    if (repoSel && repoInp) {
      const curRepo = cfg.updates.repo || 'Sh1lka/AuraDesk';
      if (curRepo === 'Sh1lka/AuraDesk-Family' || curRepo === 'Sh1lka/AuraDesk') {
        repoSel.value = curRepo;
        repoInp.style.display = 'none';
      } else {
        repoSel.value = 'custom';
        repoInp.style.display = 'block';
      }
      repoInp.value = curRepo;
      repoSel.addEventListener('change', () => {
        if (repoSel.value === 'custom') {
          repoInp.style.display = 'block';
        } else {
          repoInp.style.display = 'none';
          cfg.updates.repo = repoSel.value;
          repoInp.value = repoSel.value;
        }
      });
      repoInp.addEventListener('input', () => {
        cfg.updates.repo = repoInp.value.trim();
      });
    }
    bindValue('updatesToken', () => cfg.updates.token || '', (v) => (cfg.updates.token = v.trim()));

    updateLabels();
  }

  // Template layout preset clicks (auto-saves immediately to smartphone!)
  document.querySelectorAll('.template-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tpl = btn.dataset.template;
      cfg.layout.mode = tpl;
      const sel = document.getElementById('layoutMode');
      if (sel) sel.value = tpl;
      if (tpl === 'portrait') {
        phoneFrame.classList.add('portrait');
      } else if (tpl === 'landscape') {
        phoneFrame.classList.remove('portrait');
      }
      updateLabels();
      pushPreview();
      saveConfig();
    });
  });

  // Preset clicks (auto-saves immediately to smartphone!)
  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = btn.dataset.preset;
      cfg.theme.preset = p;
      if (p === 'amoled') {
        cfg.theme.bgStyle = 'pure-black';
        cfg.theme.accentColor = '#38bdf8';
      } else if (p === 'aurora') {
        cfg.theme.bgStyle = 'mesh';
        cfg.theme.accentColor = '#38bdf8';
      } else if (p === 'amber') {
        cfg.theme.bgStyle = 'gradient';
        cfg.theme.accentColor = '#f59e0b';
        cfg.theme.outdoorColor = '#fbbf24';
      } else if (p === 'neon') {
        cfg.theme.bgStyle = 'mesh';
        cfg.theme.accentColor = '#c084fc';
      } else if (p === 'glass') {
        cfg.theme.bgStyle = 'gradient';
        cfg.theme.accentColor = '#60a5fa';
      }
      document.getElementById('bgStyle').value = cfg.theme.bgStyle;
      document.getElementById('accentColor').value = cfg.theme.accentColor;
      document.getElementById('outdoorColor').value = cfg.theme.outdoorColor;
      updateLabels();
      pushPreview();
      saveConfig();
    });
  });

  // Save & Reset
  async function saveConfig() {
    const cleanCfg = structuredClone(cfg);
    delete cleanCfg._previewNight;
    delete cleanCfg._demoWeatherAlert;
    localStorage.setItem('mi9_widget_config', JSON.stringify(cleanCfg));
    try {
      await fetch('/api/config?_t=' + Date.now(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cleanCfg)
      });
    } catch (_) {}
    saveStatus.classList.add('show');
    setTimeout(() => saveStatus.classList.remove('show'), 2200);
  }

  document.getElementById('saveBtn').addEventListener('click', saveConfig);
  document.getElementById('resetBtn').addEventListener('click', () => {
    cfg = structuredClone(DEFAULT_CONFIG);
    location.reload();
  });

  // GitHub Update Check & OTA
  let latestApkUrl = '';
  let latestApkSize = 0;
  let otaPollTimer = null;
  let otaBusy = false;

  function setOtaButtonsDisabled(disabled) {
    otaBusy = disabled;
    const otaHdrBtn = document.getElementById('otaInstallHeaderBtn');
    const otaCardBtn = document.getElementById('otaGithubBtn');
    if (otaHdrBtn) otaHdrBtn.disabled = disabled;
    if (otaCardBtn) otaCardBtn.disabled = disabled;
  }

  function pollOtaStatus() {
    if (otaPollTimer) clearInterval(otaPollTimer);
    const stEl = document.getElementById('otaStatusText');
    otaPollTimer = setInterval(async () => {
      try {
        const r = await fetch('/api/update-status', { cache: 'no-store' });
        const d = await r.json();
        if (stEl) {
          const msg = d.message || d.state || '';
          const showPct = d.state === 'downloading' && d.progress > 0 && !msg.includes('%');
          stEl.textContent = `📲 OTA: ${msg}${showPct ? ` (${d.progress}%)` : ''}`;
          stEl.style.color = d.state === 'error'
            ? 'var(--danger)'
            : ((d.state === 'installed' || d.state === 'confirm_required') ? 'var(--success)' : 'var(--accent)');
        }
        if (d.state === 'installed' || d.state === 'error' || d.state === 'confirm_required' || d.state === 'permission_required' || d.state === 'idle') {
          clearInterval(otaPollTimer);
          otaPollTimer = null;
          setOtaButtonsDisabled(false);
        }
      } catch (_) {}
    }, 600);
  }

  async function startOtaFromGithub() {
    if (otaBusy) return;
    setOtaButtonsDisabled(true);
    const stEl = document.getElementById('otaStatusText');
    if (stEl) { stEl.textContent = '📲 OTA: запуск загрузки с GitHub…'; stEl.style.color = 'var(--accent)'; }
    try {
      const r = await fetch('/api/update-install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apkUrl: latestApkUrl,
          apkSize: latestApkSize,
          token: cfg.updates?.token || ''
        })
      });
      const d = await r.json();
      if (!d.ok) throw new Error(d.error || 'Ошибка запуска OTA');
      pollOtaStatus();
    } catch (err) {
      setOtaButtonsDisabled(false);
      if (stEl) { stEl.textContent = '📲 OTA ошибка: ' + err.message; stEl.style.color = 'var(--danger)'; }
    }
  }

  document.getElementById('otaInstallHeaderBtn')?.addEventListener('click', startOtaFromGithub);
  document.getElementById('otaGithubBtn')?.addEventListener('click', startOtaFromGithub);

  document.getElementById('otaApkFile')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const stEl = document.getElementById('otaStatusText');
    if (stEl) { stEl.textContent = `📲 Отправка ${file.name} на смартфон…`; stEl.style.color = 'var(--accent)'; }
    try {
      const r = await fetch('/api/update-upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/vnd.android.package-archive' },
        body: file
      });
      const d = await r.json();
      if (!d.ok && d.state === 'error') throw new Error(d.message || d.error || 'Ошибка установки');
      pollOtaStatus();
    } catch (err) {
      if (stEl) { stEl.textContent = '📲 Ошибка загрузки APK: ' + err.message; stEl.style.color = 'var(--danger)'; }
    } finally {
      e.target.value = '';
    }
  });

  async function checkUpdates(manual = false) {
    const verBadge = document.getElementById('appVersionBadge');
    const upPill = document.getElementById('updateAvailablePill');
    const otaHdrBtn = document.getElementById('otaInstallHeaderBtn');
    const otaCardBtn = document.getElementById('otaGithubBtn');
    const btn = document.getElementById('checkUpdatesBtn');
    const stEl = document.getElementById('otaStatusText');
    if (manual && btn) btn.textContent = '⏳ Проверка…';
    try {
      const qs = new URLSearchParams();
      if (cfg.updates?.repo) qs.set('repo', cfg.updates.repo);
      if (cfg.updates?.token) qs.set('token', cfg.updates.token);
      const r = await fetch('/api/update-check?' + qs.toString(), { cache: 'no-store' });
      const d = await r.json();
      if (verBadge && d.currentVersion) {
        verBadge.textContent = 'v' + d.currentVersion;
      }
      latestApkUrl = d.apkUrl || '';
      latestApkSize = Number(d.apkSize || 0);
      if (d.ok && d.updateAvailable && upPill) {
        upPill.textContent = `🆕 Доступна v${d.latestVersion}`;
        upPill.href = d.releaseUrl || `https://github.com/${d.repo || 'Sh1lka/AuraDesk'}/releases`;
        upPill.classList.add('visible');
        if (latestApkUrl) {
          if (otaHdrBtn) otaHdrBtn.style.display = 'inline-flex';
          if (otaCardBtn) otaCardBtn.style.display = 'inline-flex';
        }
        if (stEl) {
          stEl.textContent = `📲 Найдена новая версия v${d.latestVersion} (${d.repo})`;
          stEl.style.color = 'var(--success)';
        }
        if (btn) btn.textContent = '🔄 Обновления';
      } else {
        upPill?.classList.remove('visible');
        if (otaHdrBtn) otaHdrBtn.style.display = 'none';
        if (otaCardBtn) otaCardBtn.style.display = 'none';
        if (manual && !d.ok && stEl) {
          stEl.textContent = `📲 Ошибка проверки (${d.repo || ''}): ${d.error || 'нет доступа'}`;
          stEl.style.color = 'var(--danger)';
        } else if (manual && d.ok && stEl) {
          stEl.textContent = `📲 Установлена актуальная версия v${d.currentVersion} (${d.repo})`;
          stEl.style.color = 'var(--success)';
        }
        if (manual && btn) {
          btn.textContent = d.ok ? '✓ Актуально' : '⚠ Ошибка';
          setTimeout(() => { btn.textContent = '🔄 Обновления'; }, 2500);
        }
      }
    } catch (_) {
      if (manual && btn) {
        btn.textContent = '⚠ Ошибка';
        setTimeout(() => { btn.textContent = '🔄 Обновления'; }, 2500);
      }
    }
  }

  document.getElementById('checkUpdatesBtn')?.addEventListener('click', () => checkUpdates(true));
  checkUpdates(false);

  async function pollLightSensorInfo() {
    const elInfo = document.getElementById('lightSensorLiveInfo');
    if (!elInfo) return;
    try {
      const r = await fetch('/api/light', { cache: 'no-store' });
      const d = await r.json();
      if (d?.ok && d.available && Number(d.lux) >= 0) {
        const thresh = Number(cfg.layout.nightLuxThreshold ?? 8);
        const lux = Number(d.lux);
        const stateText = lux <= thresh ? 'темно → ночь' : 'светло → день';
        elInfo.textContent = `🔦 Сейчас: ${lux.toFixed(1)} лк (${stateText})`;
        elInfo.style.color = lux <= thresh ? '#f87171' : 'var(--success)';
      } else {
        elInfo.textContent = '🔦 Датчик света: нет данных';
        elInfo.style.color = 'var(--muted)';
      }
    } catch (_) {}
  }
  pollLightSensorInfo();
  setInterval(pollLightSensorInfo, 2000);

  // Network URL display
  async function loadNetworkInfo() {
    const inp = document.getElementById('settingsUrlDisplay');
    if (!inp) return;
    inp.value = location.origin + '/settings.html';
    try {
      const r = await fetch('/api/network', { cache: 'no-store' });
      const d = await r.json();
      if (d.settingsUrl) inp.value = d.settingsUrl;
    } catch (_) {}
  }

  document.getElementById('copySettingsUrlBtn')?.addEventListener('click', async () => {
    const inp = document.getElementById('settingsUrlDisplay');
    const btn = document.getElementById('copySettingsUrlBtn');
    if (!inp) return;
    try {
      await navigator.clipboard.writeText(inp.value);
      btn.textContent = '✓ Скопировано';
      setTimeout(() => { btn.textContent = '📋 Копировать'; }, 2000);
    } catch (_) {
      inp.select();
    }
  });

  loadNetworkInfo();

  // Test sensor button
  document.getElementById('testSensorBtn').addEventListener('click', async () => {
    const out = document.getElementById('sensorTestResult');
    const s = cfg.sensor;
    const p = s.path.startsWith('/') ? s.path : '/' + s.path;
    const portPart = s.port && Number(s.port) !== 80 ? `:${s.port}` : '';
    const targetUrl = `http://${s.ip}${portPart}${p}`;
    out.textContent = `Запрос к ${targetUrl}...`;
    try {
      const qs = new URLSearchParams({
        mode: s.mode || 'tuya-local',
        ip: s.ip,
        port: String(s.port || 6668),
        deviceId: s.deviceId || '',
        localKey: s.localKey || '',
        url: targetUrl,
        tempKey: s.tempKey,
        humidityKey: s.humidityKey
      });
      const res = await fetch('/api/sensor?' + qs.toString(), { cache: 'no-store' });
      const data = await res.json();
      out.textContent = JSON.stringify(data, null, 2);
    } catch (err) {
      out.textContent = 'Ошибка проверки (локальный сервер не запущен или датчик недоступен): ' + err.message;
    }
  });

  // City search (button + live autocomplete as you type)
  let citySearchTimer = null;
  let citySearchAbort = null;

  async function runCitySearch(q) {
    const box = document.getElementById('cityResults');
    if (!q || q.length < 2) {
      box.innerHTML = '';
      return;
    }
    if (citySearchAbort) citySearchAbort.abort();
    citySearchAbort = new AbortController();
    box.innerHTML = '<div style="font-size:0.8rem;color:var(--muted)">Поиск…</div>';
    try {
      const r = await fetch(
        `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=ru&format=json`,
        { signal: citySearchAbort.signal }
      );
      const data = await r.json();
      if (!data.results || !data.results.length) {
        box.innerHTML = '<div style="font-size:0.8rem;color:var(--muted)">Ничего не найдено</div>';
        return;
      }
      box.innerHTML = '';
      data.results.forEach((item) => {
        const b = document.createElement('button');
        b.className = 'city-item';
        b.textContent = `${item.name}${item.admin1 ? ', ' + item.admin1 : ''} (${item.country_code || ''})`;
        b.addEventListener('click', () => {
          cfg.weather.locationMode = 'city';
          cfg.weather.cityName = item.name;
          cfg.weather.regionName = item.admin1 || '';
          cfg.weather.latitude = Number(item.latitude.toFixed(4));
          cfg.weather.longitude = Number(item.longitude.toFixed(4));
          const lmEl = document.getElementById('locationMode');
          if (lmEl) lmEl.value = 'city';
          document.getElementById('cityName').value = cfg.weather.cityName;
          document.getElementById('latitude').value = cfg.weather.latitude;
          document.getElementById('longitude').value = cfg.weather.longitude;
          document.getElementById('citySearch').value = item.name;
          box.innerHTML = '';
          updateLabels();
          pushPreview();
        });
        box.appendChild(b);
      });
    } catch (err) {
      if (err.name !== 'AbortError') {
        box.innerHTML = `<div style="font-size:0.8rem;color:var(--danger)">Ошибка: ${err.message}</div>`;
      }
    }
  }

  document.getElementById('searchCityBtn').addEventListener('click', () => {
    runCitySearch(document.getElementById('citySearch').value.trim());
  });

  document.getElementById('citySearch').addEventListener('input', (e) => {
    const q = e.target.value.trim();
    clearTimeout(citySearchTimer);
    citySearchTimer = setTimeout(() => runCitySearch(q), 280);
  });

  // Sound test buttons
  document.getElementById('testUavSoundBtn')?.addEventListener('click', () => {
    globalThis.AlertSounds?.playSound(cfg.radar.uavSound || 'tactical-ping', cfg.radar.soundVolume ?? 0.7);
  });
  document.getElementById('testMissileSoundBtn')?.addEventListener('click', () => {
    globalThis.AlertSounds?.playSound(cfg.radar.missileSound || 'air-raid', cfg.radar.soundVolume ?? 0.7);
  });

  // Tuya Sharing QR login
  let tuyaPollTimer = null;
  async function refreshTuyaStatus() {
    const st = document.getElementById('tuyaStatusText');
    const outBtn = document.getElementById('tuyaLogoutBtn');
    if (!st) return;
    try {
      const r = await fetch('/api/tuya/status', { cache: 'no-store' });
      const d = await r.json();
      if (d.connected) {
        st.textContent = `✓ Подключён (${d.username || 'Tuya'})`;
        st.style.color = 'var(--success)';
        if (outBtn) outBtn.style.display = 'inline-flex';
      } else {
        st.textContent = 'Не подключён';
        st.style.color = 'var(--muted)';
        if (outBtn) outBtn.style.display = 'none';
      }
    } catch (_) {
      st.textContent = 'Сервер недоступен';
    }
  }

  document.getElementById('tuyaQrBtn')?.addEventListener('click', async () => {
    const uc = (document.getElementById('tuyaUserCode')?.value || '').trim();
    const st = document.getElementById('tuyaStatusText');
    const qrBox = document.getElementById('tuyaQrBox');
    const qrImg = document.getElementById('tuyaQrImg');
    if (!uc) {
      st.textContent = 'Введите User Code';
      st.style.color = 'var(--danger)';
      return;
    }
    cfg.sensor.tuyaUserCode = uc;
    st.textContent = 'Запрос QR-кода…';
    st.style.color = 'var(--muted)';
    try {
      const r = await fetch(`/api/tuya/qr?userCode=${encodeURIComponent(uc)}`, { method: 'POST' });
      const d = await r.json();
      if (!d.ok) {
        st.textContent = d.error || 'Ошибка QR';
        st.style.color = 'var(--danger)';
        return;
      }
      qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(d.qrContent)}`;
      qrBox.style.display = 'flex';
      st.textContent = 'Ожидание сканирования…';
      if (tuyaPollTimer) clearInterval(tuyaPollTimer);
      tuyaPollTimer = setInterval(async () => {
        try {
          const pr = await fetch(`/api/tuya/poll?userCode=${encodeURIComponent(uc)}&qrToken=${encodeURIComponent(d.qrToken)}`);
          const pd = await pr.json();
          if (pd.confirmed) {
            clearInterval(tuyaPollTimer);
            qrBox.style.display = 'none';
            cfg.sensor.mode = 'tuya-sharing';
            document.getElementById('sensorMode').value = 'tuya-sharing';
            await saveConfig();
            await refreshTuyaStatus();
            document.getElementById('testSensorBtn')?.click();
          }
        } catch (_) {}
      }, 2000);
    } catch (err) {
      st.textContent = err.message;
      st.style.color = 'var(--danger)';
    }
  });

  document.getElementById('tuyaLogoutBtn')?.addEventListener('click', async () => {
    await fetch('/api/tuya/logout', { method: 'POST' }).catch(() => {});
    document.getElementById('testUniHomeBtn')?.addEventListener('click', async () => {
    const st = document.getElementById('unihomeStatusText');
    const url = (cfg.unihome?.url || 'http://127.0.0.1:8788').trim();
    const tok = (cfg.unihome?.token || '').trim();
    if (st) { st.textContent = 'Проверка связи с UniHome…'; st.style.color = 'var(--muted)'; }
    try {
      const qs = new URLSearchParams({ url, token: tok });
      const r = await fetch('/api/unihome/test?' + qs.toString(), { cache: 'no-store' });
      const d = await r.json();
      if (d.ok) {
        if (st) {
          st.textContent = `✓ Подключено к UniHome v${d.version || ''} (${d.devicesCount || 0} устр., ${d.scenariosCount || 0} сцен.)`;
          st.style.color = 'var(--success)';
        }
      } else {
        throw new Error(d.error || 'Нет ответа от UniHome');
      }
    } catch (err) {
      if (st) { st.textContent = '⚠ ' + err.message; st.style.color = 'var(--danger)'; }
    }
  });

  refreshTuyaStatus();
  });

  // Test Gemini voice button (authentic Gemini 3.8 TTS voices)
  document.getElementById('testGeminiVoiceBtn')?.addEventListener('click', async () => {
    const voice = cfg.gemini.voice || 'Aoede';
    const st = document.getElementById('geminiVoiceStatus');
    if (st) { st.textContent = `Синтез голоса Gemini (${voice})…`; st.style.color = 'var(--muted)'; }
    try {
      const r = await fetch('/api/gemini/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Привет! Я твой домашний голосовой помощник Gemini.', voice })
      });
      if (!r.ok) {
        const errData = await r.json().catch(() => ({}));
        throw new Error(errData.error || ('HTTP ' + r.status));
      }
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.onended = () => URL.revokeObjectURL(url);
      await audio.play();
      if (st) { st.textContent = `✓ Озвучено голосом Gemini: ${voice}`; st.style.color = 'var(--success)'; }
    } catch (err) {
      if (st) { st.textContent = 'Ошибка TTS: ' + err.message; st.style.color = 'var(--danger)'; }
    }
  });

  // Load & filter only verified smart-speaker Gemini Live & Flash-Lite models
  const SMART_SPEAKER_MODELS = {
    'gemini-3.8-live': {
      rank: 1,
      label: 'Gemini 3.8 Live — ⭐ Мгновенный живой голос (~0.4с) · Бесплатно'
    },
    'gemini-4-live': {
      rank: 2,
      label: 'Gemini 4 Live — 🚀 Флагманский живой голос (~0.5с) · Бесплатно'
    },
    'gemini-3.1-flash-live-preview': {
      rank: 3,
      label: 'Gemini 3.1 Flash Live — ⚡ Лёгкий живой голос (~0.5с) · Бесплатно'
    },
    'gemini-flash-lite-latest': {
      rank: 4,
      label: 'Gemini 3.5 Flash-Lite — 💬 Классический режим (~0.8с) · Бесплатно'
    },
    'gemini-3-flash-preview': {
      rank: 5,
      label: 'Gemini 3 Flash — 🧠 Умная текстовая (~1.2с) · Бесплатно'
    }
  };

  document.getElementById('refreshGeminiModelsBtn')?.addEventListener('click', async () => {
    const key = (document.getElementById('geminiApiKey')?.value || cfg.gemini.apiKey || '').trim();
    const st = document.getElementById('geminiModelStatus');
    const sel = document.getElementById('geminiModel');
    if (!key) {
      st.textContent = 'Сначала вставьте Gemini API Key выше';
      st.style.color = 'var(--danger)';
      return;
    }
    st.textContent = 'Проверка актуальных моделей для умной колонки…';
    st.style.color = 'var(--muted)';
    try {
      const r = await fetch(`/api/gemini/models?key=${encodeURIComponent(key)}`, { cache: 'no-store' });
      const d = await r.json();
      if (!d.ok || !Array.isArray(d.models) || !d.models.length) {
        st.textContent = d.error || 'Не удалось загрузить модели';
        st.style.color = 'var(--danger)';
        return;
      }
      const prev = cfg.gemini.model;
      const available = d.models
        .filter((m) => Boolean(SMART_SPEAKER_MODELS[m.id]))
        .sort((a, b) => SMART_SPEAKER_MODELS[a.id].rank - SMART_SPEAKER_MODELS[b.id].rank);

      if (!available.length) {
        st.textContent = 'Ни одна из быстрых моделей не найдена для этого ключа';
        st.style.color = 'var(--danger)';
        return;
      }

      sel.innerHTML = '';
      available.forEach((m) => {
        sel.add(new Option(SMART_SPEAKER_MODELS[m.id].label, m.id));
      });
      if (available.some((m) => m.id === prev)) {
        sel.value = prev;
      } else {
        sel.value = available[0].id;
        cfg.gemini.model = sel.value;
      }
      st.textContent = `✓ Доступно проверенных моделей для колонки: ${available.length} (устаревшие скрыты)`;
      st.style.color = 'var(--success)';
      pushPreview();
    } catch (err) {
      st.textContent = err.message;
      st.style.color = 'var(--danger)';
    }
  });

  document.getElementById('testUniHomeBtn')?.addEventListener('click', async () => {
    const st = document.getElementById('unihomeStatusText');
    const url = (cfg.unihome?.url || 'http://127.0.0.1:8788').trim();
    const tok = (cfg.unihome?.token || '').trim();
    if (st) { st.textContent = 'Проверка связи с UniHome…'; st.style.color = 'var(--muted)'; }
    try {
      const qs = new URLSearchParams({ url, token: tok });
      const r = await fetch('/api/unihome/test?' + qs.toString(), { cache: 'no-store' });
      const d = await r.json();
      if (d.ok) {
        if (st) {
          st.textContent = `✓ Подключено к UniHome v${d.version || ''} (${d.devicesCount || 0} устр., ${d.scenariosCount || 0} сцен.)`;
          st.style.color = 'var(--success)';
        }
      } else {
        throw new Error(d.error || 'Нет ответа от UniHome');
      }
    } catch (err) {
      if (st) { st.textContent = '⚠ ' + err.message; st.style.color = 'var(--danger)'; }
    }
  });

  refreshTuyaStatus();

  // Detect geolocation (smartphone native GPS/network /api/location first, then browser fallback)
  async function applyDetectedLocation(lat, lon, city, region, source) {
    cfg.weather.locationMode = 'auto';
    cfg.weather.latitude = Number(Number(lat).toFixed(4));
    cfg.weather.longitude = Number(Number(lon).toFixed(4));
    cfg.weather.cityName = city || 'Моё местоположение';
    cfg.weather.regionName = region || '';
    const lmEl = document.getElementById('locationMode');
    if (lmEl) lmEl.value = 'auto';
    document.getElementById('cityName').value = cfg.weather.cityName;
    document.getElementById('latitude').value = cfg.weather.latitude;
    document.getElementById('longitude').value = cfg.weather.longitude;
    const st = document.getElementById('geoDetectStatus');
    if (st) {
      st.textContent = `✓ Определено: ${cfg.weather.cityName}${cfg.weather.regionName ? ' (' + cfg.weather.regionName + ')' : ''} [${cfg.weather.latitude}, ${cfg.weather.longitude}]`;
      st.style.color = 'var(--success)';
    }
    updateLabels();
    pushPreview();
  }

  document.getElementById('detectGeoBtn').addEventListener('click', async () => {
    const st = document.getElementById('geoDetectStatus');
    if (st) { st.textContent = '📍 Определяю местоположение смартфона…'; st.style.color = 'var(--muted)'; }

    try {
      const r = await fetch('/api/location?_t=' + Date.now(), { cache: 'no-store' });
      const d = await r.json();
      if (d.ok && d.latitude !== undefined && d.longitude !== undefined) {
        await applyDetectedLocation(d.latitude, d.longitude, d.city, d.region, d.source);
        return;
      }
    } catch (_) {}

    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          await applyDetectedLocation(pos.coords.latitude, pos.coords.longitude, 'Моё местоположение', '', 'browser');
        },
        async () => {
          try {
            const r = await fetch('https://ipwho.is/?lang=ru');
            const d = await r.json();
            if (d.success && d.latitude && d.longitude) {
              await applyDetectedLocation(d.latitude, d.longitude, d.city, d.region, 'ip');
              return;
            }
          } catch (_) {}
          if (st) { st.textContent = '⚠ Не удалось определить координаты'; st.style.color = 'var(--danger)'; }
        },
        { timeout: 6000 }
      );
      return;
    }

    if (st) { st.textContent = '⚠ Геолокация недоступна'; st.style.color = 'var(--danger)'; }
  });

  async function init() {
    try {
      const res = await fetch('/api/config?_t=' + Date.now(), { cache: 'no-store' });
      if (res.ok) {
        const loaded = await res.json();
        cfg = {
          clock: { ...DEFAULT_CONFIG.clock, ...(loaded.clock || {}) },
          layout: { ...DEFAULT_CONFIG.layout, ...(loaded.layout || {}) },
          theme: { ...DEFAULT_CONFIG.theme, ...(loaded.theme || {}) },
          sensor: { ...DEFAULT_CONFIG.sensor, ...(loaded.sensor || {}) },
          weather: { ...DEFAULT_CONFIG.weather, ...(loaded.weather || {}) },
          weatherAlerts: { ...DEFAULT_CONFIG.weatherAlerts, ...(loaded.weatherAlerts || {}) },
          radar: { ...DEFAULT_CONFIG.radar, ...(loaded.radar || {}) },
          gemini: { ...DEFAULT_CONFIG.gemini, ...(loaded.gemini || {}) },
          unihome: { ...DEFAULT_CONFIG.unihome, ...(loaded.unihome || {}) },
          updates: { ...DEFAULT_CONFIG.updates, ...(loaded.updates || {}) }
        };
      }
    } catch (_) {
      const saved = localStorage.getItem('mi9_widget_config');
      if (saved) cfg = JSON.parse(saved);
    }
    populateForm();
    previewFrame.addEventListener('load', pushPreview);
    if (cfg.gemini?.apiKey) {
      document.getElementById('refreshGeminiModelsBtn')?.click();
    }
  }

  init();
})();
