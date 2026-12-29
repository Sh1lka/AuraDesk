(function () {
  const DEFAULT_CONFIG = {
    clock: { format24h: true, showSeconds: true, blinkColon: true, showDate: true, showWeekday: true, fontFamily: 'Outfit', clockScale: 1.0 },
    layout: { mode: 'landscape', showForecast: true, showHumidity: true, showWind: true, burnInProtection: true, nightDimEnabled: false, nightStart: '23:00', nightEnd: '07:00', nightOpacity: 0.45 },
    theme: { preset: 'amoled', bgStyle: 'pure-black', accentColor: '#38bdf8', indoorColor: '#34d399', outdoorColor: '#fbbf24', textColor: '#f8fafc', animatedIcons: true, glowIntensity: 0.55 },
    sensor: { mode: 'tuya-sharing', ip: '192.168.1.66', port: 6668, path: '/', deviceId: 'bf6ee1eeae7c01e567dynh', localKey: '', tuyaUserCode: '', tempKey: 'temperature', humidityKey: 'humidity', pollIntervalSec: 15, tempOffset: 0.0, demoFallback: true, roomLabel: 'Дома' },
    weather: { cityName: 'Москва', latitude: 55.7558, longitude: 37.6173, updateIntervalMin: 15, units: 'celsius' },
    radar: { enabled: true, showWhenClear: true, alertRadiusKm: 250, pollIntervalSec: 60, soundEnabled: false, uavSound: 'tactical-ping', missileSound: 'air-raid', soundVolume: 0.7, soundCooldownMin: 5 },
    gemini: { enabled: true, wakeWordEnabled: true, speakReplies: true, apiKey: '', model: 'gemini-2.5-flash' }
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

  function pushPreview() {
    if (previewFrame && previewFrame.contentWindow) {
      previewFrame.contentWindow.postMessage({ type: 'APPLY_CONFIG', config: cfg }, '*');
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
    document.getElementById('nightOpVal').textContent = Math.round((cfg.layout.nightOpacity ?? 0.45) * 100) + '%';
    const sv = document.getElementById('soundVolVal');
    if (sv) sv.textContent = Math.round((cfg.radar.soundVolume ?? 0.7) * 100) + '%';
    document.querySelectorAll('.preset-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.preset === cfg.theme.preset);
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
    bindValue('burnInProtection', () => cfg.layout.burnInProtection, (v) => (cfg.layout.burnInProtection = v));
    bindValue('nightDimEnabled', () => cfg.layout.nightDimEnabled, (v) => (cfg.layout.nightDimEnabled = v));
    bindValue('nightStart', () => cfg.layout.nightStart, (v) => (cfg.layout.nightStart = v));
    bindValue('nightEnd', () => cfg.layout.nightEnd, (v) => (cfg.layout.nightEnd = v));
    bindValue('nightOpacity', () => cfg.layout.nightOpacity, (v) => (cfg.layout.nightOpacity = Number(v)), Number);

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

    // Weather
    bindValue('cityName', () => cfg.weather.cityName, (v) => (cfg.weather.cityName = v));
    bindValue('latitude', () => cfg.weather.latitude, (v) => (cfg.weather.latitude = Number(v)), Number);
    bindValue('longitude', () => cfg.weather.longitude, (v) => (cfg.weather.longitude = Number(v)), Number);
    bindValue('weatherUnits', () => cfg.weather.units, (v) => (cfg.weather.units = v));
    bindValue('updateIntervalMin', () => cfg.weather.updateIntervalMin, (v) => (cfg.weather.updateIntervalMin = Number(v) || 15), Number);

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
    bindValue('geminiApiKey', () => cfg.gemini.apiKey, (v) => (cfg.gemini.apiKey = v.trim()));
    bindValue('geminiModel', () => cfg.gemini.model, (v) => (cfg.gemini.model = v));

    updateLabels();
  }

  // Preset clicks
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
    });
  });

  // Save & Reset
  async function saveConfig() {
    localStorage.setItem('mi9_widget_config', JSON.stringify(cfg));
    try {
      await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cfg)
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

  // GitHub Update Check
  async function checkUpdates(manual = false) {
    const verBadge = document.getElementById('appVersionBadge');
    const upPill = document.getElementById('updateAvailablePill');
    const btn = document.getElementById('checkUpdatesBtn');
    if (manual && btn) btn.textContent = '⏳ Проверка…';
    try {
      const r = await fetch('/api/update-check', { cache: 'no-store' });
      const d = await r.json();
      if (verBadge && d.currentVersion) {
        verBadge.textContent = 'v' + d.currentVersion;
      }
      if (d.ok && d.updateAvailable && upPill) {
        upPill.textContent = `🆕 Доступна v${d.latestVersion}`;
        upPill.href = d.releaseUrl || 'https://github.com/Sh1lka/AuraDesk/releases';
        upPill.classList.add('visible');
        if (btn) btn.textContent = '🔄 Обновления';
      } else {
        upPill?.classList.remove('visible');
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
          cfg.weather.cityName = item.name;
          cfg.weather.latitude = Number(item.latitude.toFixed(4));
          cfg.weather.longitude = Number(item.longitude.toFixed(4));
          document.getElementById('cityName').value = cfg.weather.cityName;
          document.getElementById('latitude').value = cfg.weather.latitude;
          document.getElementById('longitude').value = cfg.weather.longitude;
          document.getElementById('citySearch').value = item.name;
          box.innerHTML = '';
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
    refreshTuyaStatus();
  });

  // Load Gemini models dynamically from API key
  document.getElementById('refreshGeminiModelsBtn')?.addEventListener('click', async () => {
    const key = (document.getElementById('geminiApiKey')?.value || cfg.gemini.apiKey || '').trim();
    const st = document.getElementById('geminiModelStatus');
    const sel = document.getElementById('geminiModel');
    if (!key) {
      st.textContent = 'Сначала вставьте Gemini API Key выше';
      st.style.color = 'var(--danger)';
      return;
    }
    st.textContent = 'Загрузка моделей…';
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
      sel.innerHTML = '';

      function classifyGeminiModel(id) {
        const s = id.toLowerCase();
        if (s.includes('tts') || s.includes('image') || s.includes('robotics') || s.includes('computer-use')) {
          return { rank: 5, tag: '🔧 Спец. модель (не для обычного чата)' };
        }
        if (s === 'gemini-2.5-flash' || s === 'gemini-flash-latest') {
          return { rank: 1, tag: '⭐ Для умной колонки · Бесплатно (лимит)' };
        }
        if (s.includes('flash-lite')) {
          return { rank: 2, tag: '⚡ Сверхбыстрая для колонки · Бесплатно (лимит)' };
        }
        if (s.includes('flash') && !s.includes('preview')) {
          return { rank: 3, tag: '💬 Для диалогов · Бесплатно (лимит)' };
        }
        if (s.includes('gemma')) {
          return { rank: 4, tag: '💬 Открытая модель · Бесплатно (лимит)' };
        }
        if (s.includes('pro')) {
          return { rank: 4, tag: '💎 Умная/медленнее · Платно или строгий лимит' };
        }
        return { rank: 4, tag: '🧪 Preview / экспериментальная' };
      }

      const sorted = [...d.models].map((m) => ({ ...m, meta: classifyGeminiModel(m.id) }))
        .sort((a, b) => a.meta.rank - b.meta.rank || a.id.localeCompare(b.id));

      sorted.forEach((m) => {
        sel.add(new Option(`${m.name} — ${m.meta.tag} [${m.id}]`, m.id));
      });
      if (sorted.some((m) => m.id === prev)) {
        sel.value = prev;
      } else {
        cfg.gemini.model = sel.value;
      }
      st.textContent = `✓ Загружено моделей: ${d.models.length}`;
      st.style.color = 'var(--success)';
      pushPreview();
    } catch (err) {
      st.textContent = err.message;
      st.style.color = 'var(--danger)';
    }
  });

  refreshTuyaStatus();

  // Detect geolocation
  document.getElementById('detectGeoBtn').addEventListener('click', () => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        cfg.weather.latitude = Number(pos.coords.latitude.toFixed(4));
        cfg.weather.longitude = Number(pos.coords.longitude.toFixed(4));
        document.getElementById('latitude').value = cfg.weather.latitude;
        document.getElementById('longitude').value = cfg.weather.longitude;
        cfg.weather.cityName = 'Моё местоположение';
        document.getElementById('cityName').value = cfg.weather.cityName;
        pushPreview();
      },
      async () => {
        try {
          const r = await fetch('https://ipapi.co/json/');
          const d = await r.json();
          if (d.latitude && d.longitude) {
            cfg.weather.latitude = Number(d.latitude.toFixed(4));
            cfg.weather.longitude = Number(d.longitude.toFixed(4));
            cfg.weather.cityName = d.city || 'Моё местоположение';
            document.getElementById('latitude').value = cfg.weather.latitude;
            document.getElementById('longitude').value = cfg.weather.longitude;
            document.getElementById('cityName').value = cfg.weather.cityName;
            pushPreview();
          }
        } catch (_) {}
      }
    );
  });

  async function init() {
    try {
      const res = await fetch('/api/config', { cache: 'no-store' });
      if (res.ok) {
        const loaded = await res.json();
        cfg = {
          clock: { ...DEFAULT_CONFIG.clock, ...(loaded.clock || {}) },
          layout: { ...DEFAULT_CONFIG.layout, ...(loaded.layout || {}) },
          theme: { ...DEFAULT_CONFIG.theme, ...(loaded.theme || {}) },
          sensor: { ...DEFAULT_CONFIG.sensor, ...(loaded.sensor || {}) },
          weather: { ...DEFAULT_CONFIG.weather, ...(loaded.weather || {}) },
          radar: { ...DEFAULT_CONFIG.radar, ...(loaded.radar || {}) },
          gemini: { ...DEFAULT_CONFIG.gemini, ...(loaded.gemini || {}) }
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
