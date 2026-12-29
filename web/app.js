(function () {
  const DEFAULT_CONFIG = {
    clock: {
      format24h: true,
      showSeconds: true,
      blinkColon: true,
      showDate: true,
      showWeekday: true,
      fontFamily: 'Outfit',
      clockScale: 1.0
    },
    layout: {
      mode: 'landscape',
      showForecast: true,
      showHumidity: true,
      showWind: true,
      burnInProtection: true,
      nightDimEnabled: false,
      nightStart: '23:00',
      nightEnd: '07:00',
      nightOpacity: 0.45
    },
    theme: {
      preset: 'amoled',
      bgStyle: 'pure-black',
      accentColor: '#38bdf8',
      indoorColor: '#34d399',
      outdoorColor: '#fbbf24',
      textColor: '#f8fafc',
      animatedIcons: true,
      glowIntensity: 0.55
    },
    sensor: {
      mode: 'tuya-local',
      ip: '192.168.1.66',
      port: 6668,
      path: '/',
      deviceId: '',
      localKey: '',
      tempKey: 'temperature',
      humidityKey: 'humidity',
      pollIntervalSec: 15,
      tempOffset: 0.0,
      demoFallback: true,
      roomLabel: 'Дома'
    },
    weather: {
      cityName: 'Москва',
      latitude: 55.7558,
      longitude: 37.6173,
      updateIntervalMin: 15,
      units: 'celsius'
    },
    radar: {
      enabled: true,
      showWhenClear: true,
      alertRadiusKm: 250,
      pollIntervalSec: 60,
      soundEnabled: false,
      uavSound: 'tactical-ping',
      missileSound: 'air-raid',
      soundVolume: 0.7,
      soundCooldownMin: 5
    },
    gemini: {
      enabled: true,
      wakeWordEnabled: true,
      speakReplies: true,
      model: 'gemini-2.5-flash'
    }
  };

  const THEME_PRESETS = {
    amoled: {
      bg: '#000000',
      gradient: '#000000',
      cardBg: 'rgba(255,255,255,0.035)',
      cardBorder: 'rgba(255,255,255,0.08)'
    },
    aurora: {
      bg: '#050816',
      gradient: 'radial-gradient(circle at 15% 20%, #0f172a 0%, #020617 65%, #000000 100%)',
      cardBg: 'rgba(30,41,59,0.42)',
      cardBorder: 'rgba(56,189,248,0.18)'
    },
    amber: {
      bg: '#0c0704',
      gradient: 'radial-gradient(circle at 80% 20%, #1c1008 0%, #090502 70%, #000000 100%)',
      cardBg: 'rgba(251,191,36,0.05)',
      cardBorder: 'rgba(251,191,36,0.16)'
    },
    neon: {
      bg: '#070312',
      gradient: 'linear-gradient(135deg, #090418 0%, #041322 50%, #030712 100%)',
      cardBg: 'rgba(15,23,42,0.55)',
      cardBorder: 'rgba(168,85,247,0.28)'
    },
    glass: {
      bg: '#0f172a',
      gradient: 'linear-gradient(145deg, #1e293b 0%, #0f172a 55%, #020617 100%)',
      cardBg: 'rgba(255,255,255,0.08)',
      cardBorder: 'rgba(255,255,255,0.18)'
    }
  };

  let config = structuredClone(DEFAULT_CONFIG);
  let lastConfigHash = '';
  let sensorTimer = null;
  let weatherTimer = null;
  let radarTimer = null;
  let lastSensorCfgKey = '';
  let lastWeatherCfgKey = '';
  let lastRadarCfgKey = '';
  let radarState = { uav: [], missile: [], updatedAt: null, error: null };
  let lastAlertSoundAt = { uav: 0, missile: 0 };
  let activeTooltipKind = null;
  let isPreview = new URLSearchParams(location.search).get('preview') === '1';
  let layoutOverride = new URLSearchParams(location.search).get('layout');

  const el = {
    stage: document.getElementById('stage'),
    widgetRoot: document.getElementById('widgetRoot'),
    hudControls: document.getElementById('hudControls'),
    soundToggleBtn: document.getElementById('soundToggleBtn'),
    fullscreenBtn: document.getElementById('fullscreenBtn'),
    hours: document.getElementById('hours'),
    minutes: document.getElementById('minutes'),
    seconds: document.getElementById('seconds'),
    colon: document.getElementById('colon'),
    ampm: document.getElementById('ampm'),
    dateLine: document.getElementById('dateLine'),
    roomLabel: document.getElementById('roomLabel'),
    sensorBadge: document.getElementById('sensorBadge'),
    indoorTemp: document.getElementById('indoorTemp'),
    indoorMeta: document.getElementById('indoorMeta'),
    indoorIcon: document.getElementById('indoorIcon'),
    cityLabel: document.getElementById('cityLabel'),
    weatherBadge: document.getElementById('weatherBadge'),
    outdoorTemp: document.getElementById('outdoorTemp'),
    outdoorMeta: document.getElementById('outdoorMeta'),
    outdoorIcon: document.getElementById('outdoorIcon'),
    forecastStrip: document.getElementById('forecastStrip'),
    threatsBar: document.getElementById('threatsBar'),
    uavPill: document.getElementById('uavPill'),
    uavIcon: document.getElementById('uavIcon'),
    uavDist: document.getElementById('uavDist'),
    missilePill: document.getElementById('missilePill'),
    missileIcon: document.getElementById('missileIcon'),
    missileDist: document.getElementById('missileDist'),
    threatTooltip: document.getElementById('threatTooltip')
  };

  if (isPreview && el.hudControls) {
    el.hudControls.style.display = 'none';
  }

  function mergeDeep(target, source) {
    const out = { ...target };
    if (!source || typeof source !== 'object') return out;
    for (const k of Object.keys(source)) {
      if (source[k] && typeof source[k] === 'object' && !Array.isArray(source[k])) {
        out[k] = mergeDeep(target[k] || {}, source[k]);
      } else if (source[k] !== undefined) {
        out[k] = source[k];
      }
    }
    return out;
  }

  function applyConfig(newCfg) {
    config = mergeDeep(DEFAULT_CONFIG, newCfg);
    const rootStyle = document.documentElement.style;
    const preset = THEME_PRESETS[config.theme.preset] || THEME_PRESETS.amoled;

    let bgGrad = preset.gradient;
    let bgColor = preset.bg;
    if (config.theme.bgStyle === 'pure-black') {
      bgGrad = '#000000';
      bgColor = '#000000';
    }

    rootStyle.setProperty('--bg-color', bgColor);
    rootStyle.setProperty('--bg-gradient', bgGrad);
    rootStyle.setProperty('--card-bg', preset.cardBg);
    rootStyle.setProperty('--card-border', preset.cardBorder);
    rootStyle.setProperty('--accent-color', config.theme.accentColor);
    rootStyle.setProperty('--indoor-color', config.theme.indoorColor);
    rootStyle.setProperty('--outdoor-color', config.theme.outdoorColor);
    rootStyle.setProperty('--text-color', config.theme.textColor);
    rootStyle.setProperty('--clock-scale', String(config.clock.clockScale || 1));
    rootStyle.setProperty('--glow-intensity', String(config.theme.glowIntensity ?? 0.55));

    const fontMap = {
      Outfit: "'Outfit', system-ui, sans-serif",
      Inter: "'Inter', system-ui, sans-serif",
      'JetBrains Mono': "'JetBrains Mono', monospace",
      'Space Grotesk': "'Space Grotesk', sans-serif",
      System: "system-ui, -apple-system, sans-serif"
    };
    rootStyle.setProperty('--clock-font', fontMap[config.clock.fontFamily] || fontMap.Outfit);

    el.stage.classList.toggle('bg-mesh', config.theme.bgStyle === 'mesh');

    const activeLayout = layoutOverride || config.layout.mode || 'landscape';
    el.widgetRoot.className = `widget-root layout-${activeLayout}`;
    el.seconds.hidden = !config.clock.showSeconds;
    el.dateLine.hidden = !config.clock.showDate && !config.clock.showWeekday;
    el.forecastStrip.style.display = config.layout.showForecast ? 'grid' : 'none';

    el.roomLabel.textContent = config.sensor.roomLabel || 'Дома';
    el.cityLabel.textContent = config.weather.cityName || 'Погода';
    if (el.soundToggleBtn) {
      el.soundToggleBtn.textContent = config.radar?.soundEnabled ? '🔊 Звук' : '🔇 Звук';
    }

    el.indoorIcon.innerHTML = WeatherIcons.getIndoorSvg(config.theme.animatedIcons);

    updateClock();
    applyNightDim();

    const sKey = JSON.stringify([config.sensor.ip, config.sensor.port, config.sensor.path, config.sensor.tempKey, config.sensor.humidityKey, config.sensor.pollIntervalSec, config.sensor.tempOffset, config.sensor.demoFallback]);
    if (sKey !== lastSensorCfgKey) {
      lastSensorCfgKey = sKey;
      startSensorLoop();
    }

    const wKey = JSON.stringify([config.weather.latitude, config.weather.longitude, config.weather.updateIntervalMin, config.weather.units]);
    if (wKey !== lastWeatherCfgKey) {
      lastWeatherCfgKey = wKey;
      startWeatherLoop();
    }

    const rKey = JSON.stringify([config.radar.enabled, config.radar.showWhenClear, config.radar.alertRadiusKm, config.radar.pollIntervalSec, config.weather.latitude, config.weather.longitude, config.theme.animatedIcons]);
    if (rKey !== lastRadarCfgKey) {
      lastRadarCfgKey = rKey;
      startRadarLoop();
    } else {
      renderRadar();
    }

    globalThis.GeminiAssistant?.updateConfig(config.gemini);
  }

  function updateClock() {
    const now = new Date();
    let h = now.getHours();
    const m = now.getMinutes();
    const s = now.getSeconds();

    if (!config.clock.format24h) {
      el.ampm.hidden = false;
      el.ampm.textContent = h >= 12 ? 'PM' : 'AM';
      h = h % 12 || 12;
    } else {
      el.ampm.hidden = true;
    }

    el.hours.textContent = String(h).padStart(2, '0');
    el.minutes.textContent = String(m).padStart(2, '0');
    el.seconds.textContent = String(s).padStart(2, '0');

    if (config.clock.blinkColon) {
      el.colon.classList.toggle('dim', s % 2 === 1);
    } else {
      el.colon.classList.remove('dim');
    }

    const parts = [];
    if (config.clock.showWeekday) {
      parts.push(now.toLocaleDateString('ru-RU', { weekday: 'long' }));
    }
    if (config.clock.showDate) {
      parts.push(now.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }));
    }
    el.dateLine.textContent = parts.join(', ');
  }

  function applyNightDim() {
    if (!config.layout.nightDimEnabled) {
      el.stage.style.opacity = '1';
      return;
    }
    const now = new Date();
    const curMin = now.getHours() * 60 + now.getMinutes();
    const [sh, sm] = (config.layout.nightStart || '23:00').split(':').map(Number);
    const [eh, em] = (config.layout.nightEnd || '07:00').split(':').map(Number);
    const startMin = sh * 60 + sm;
    const endMin = eh * 60 + em;
    const inNight = startMin <= endMin
      ? (curMin >= startMin && curMin < endMin)
      : (curMin >= startMin || curMin < endMin);
    el.stage.style.opacity = inNight ? String(config.layout.nightOpacity ?? 0.45) : '1';
  }

  async function fetchSensor() {
    const s = config.sensor;
    let data = null;
    try {
      const res = await fetch('/api/sensor', { cache: 'no-store' });
      if (res.ok) {
        data = await res.json();
      }
    } catch (_) {}

    if (!data && location.protocol !== 'file:') {
      try {
        const portPart = s.port && Number(s.port) !== 80 ? `:${s.port}` : '';
        const p = s.path.startsWith('/') ? s.path : '/' + s.path;
        const r = await fetch(`http://${s.ip}${portPart}${p}`, { signal: AbortSignal.timeout(2500) });
        if (r.ok) {
          const j = await r.json();
          data = { ok: true, temperature: j[s.tempKey] ?? j.temperature ?? j.temp, humidity: j[s.humidityKey] ?? j.humidity };
        }
      } catch (_) {}
    }

    if (data && data.ok && data.temperature !== null && data.temperature !== undefined && !Number.isNaN(Number(data.temperature))) {
      const val = Number(data.temperature) + Number(s.tempOffset || 0);
      el.indoorTemp.textContent = `${val.toFixed(1)}°`;
      el.sensorBadge.textContent = s.ip;
      el.sensorBadge.className = 'badge live';
      const meta = [];
      if (config.layout.showHumidity && data.humidity !== null && data.humidity !== undefined) {
        meta.push(`Влажность ${Math.round(Number(data.humidity))}%`);
      }
      meta.push(`Датчик онлайн`);
      el.indoorMeta.textContent = meta.join(' · ');
    } else if (s.demoFallback) {
      const demoT = 23.4 + Number(s.tempOffset || 0);
      el.indoorTemp.textContent = `${demoT.toFixed(1)}°`;
      el.sensorBadge.textContent = 'DEMO';
      el.sensorBadge.className = 'badge demo';
      el.indoorMeta.textContent = config.layout.showHumidity
        ? `Влажность 46% · ${s.ip} недоступен`
        : `${s.ip} недоступен`;
    } else {
      el.indoorTemp.textContent = '--°';
      el.sensorBadge.textContent = 'OFFLINE';
      el.sensorBadge.className = 'badge offline';
      el.indoorMeta.textContent = `Нет ответа от ${s.ip}`;
    }
  }

  function startSensorLoop() {
    if (sensorTimer) clearInterval(sensorTimer);
    fetchSensor();
    const sec = Math.max(5, Number(config.sensor.pollIntervalSec || 15));
    sensorTimer = setInterval(fetchSensor, sec * 1000);
  }

  async function fetchWeather() {
    const w = config.weather;
    const unitParam = w.units === 'fahrenheit' ? '&temperature_unit=fahrenheit' : '';
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(w.latitude)}&longitude=${encodeURIComponent(w.longitude)}&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,weather_code&timezone=auto&forecast_days=3${unitParam}`;

    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const cur = data.current;
      const info = WeatherIcons.getWmoInfo(cur.weather_code);

      el.outdoorTemp.textContent = `${Math.round(cur.temperature_2m)}°`;
      el.weatherBadge.textContent = info.label;
      el.outdoorIcon.innerHTML = WeatherIcons.getWeatherSvg(cur.weather_code, cur.is_day, config.theme.animatedIcons);

      const meta = [`Ощущается ${Math.round(cur.apparent_temperature)}°`];
      if (config.layout.showHumidity) meta.push(`💧 ${Math.round(cur.relative_humidity_2m)}%`);
      if (config.layout.showWind) meta.push(`💨 ${Math.round(cur.wind_speed_10m)} км/ч`);
      el.outdoorMeta.textContent = meta.join(' · ');

      if (data.daily && data.daily.time) {
        el.forecastStrip.innerHTML = data.daily.time.map((dateStr, idx) => {
          const d = new Date(dateStr + 'T12:00:00');
          const dayName = idx === 0 ? 'Сегодня' : d.toLocaleDateString('ru-RU', { weekday: 'short' });
          const maxT = Math.round(data.daily.temperature_2m_max[idx]);
          const minT = Math.round(data.daily.temperature_2m_min[idx]);
          const code = data.daily.weather_code[idx];
          return `
            <div class="forecast-item">
              <div>
                <div class="forecast-day">${dayName}</div>
                <div class="forecast-temps">${maxT}°<span>${minT}°</span></div>
              </div>
              <div class="forecast-icon">${WeatherIcons.getWeatherSvg(code, 1, config.theme.animatedIcons)}</div>
            </div>
          `;
        }).join('');
      }
    } catch (err) {
      el.outdoorMeta.textContent = 'Не удалось обновить погоду';
    }
  }

  function startWeatherLoop() {
    if (weatherTimer) clearInterval(weatherTimer);
    fetchWeather();
    const mins = Math.max(5, Number(config.weather.updateIntervalMin || 15));
    weatherTimer = setInterval(fetchWeather, mins * 60 * 1000);
  }

  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  async function fetchRadar() {
    if (!config.radar?.enabled) {
      el.threatsBar.hidden = true;
      return;
    }
    try {
      const res = await fetch('/api/radar', { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const active = Array.isArray(data.active) ? data.active : [];
      const myLat = Number(config.weather.latitude);
      const myLon = Number(config.weather.longitude);

      const uavList = [];
      const missileList = [];

      active.forEach((item) => {
        const coords = Array.isArray(item.coordinates) && item.coordinates.length >= 2 ? item.coordinates : null;
        const distKm = coords ? Math.round(haversineKm(myLat, myLon, Number(coords[0]), Number(coords[1]))) : null;
        const kind = String(item.kind || '').toLowerCase();
        const text = item.lastEvent?.displayText || item.lastEvent?.text || item.region || '';
        const entry = {
          region: item.region || 'Неизвестный регион',
          distKm,
          text,
          updatedAt: item.updatedAt || item.lastEvent?.date || null,
          status: item.status || 'danger'
        };

        if (kind.includes('missile') || kind.includes('rocket') || /ракет/i.test(text)) {
          missileList.push(entry);
        } else {
          uavList.push(entry);
        }
      });

      const byDist = (a, b) => (a.distKm ?? 99999) - (b.distKm ?? 99999);
      uavList.sort(byDist);
      missileList.sort(byDist);

      radarState = { uav: uavList, missile: missileList, updatedAt: new Date(), error: null };
      maybePlayAlertSounds();
    } catch (err) {
      radarState.error = err.message;
    }
    renderRadar();
  }

  function maybePlayAlertSounds() {
    if (isPreview || !config.radar?.soundEnabled || !globalThis.AlertSounds) return;
    const alertKm = Number(config.radar.alertRadiusKm || 250);
    const cooldownMs = Math.max(1, Number(config.radar.soundCooldownMin || 5)) * 60 * 1000;
    const now = Date.now();
    const vol = config.radar.soundVolume ?? 0.7;

    const nearestMissile = radarState.missile[0];
    if (nearestMissile && (nearestMissile.distKm === null || nearestMissile.distKm <= alertKm)) {
      if (now - lastAlertSoundAt.missile >= cooldownMs) {
        lastAlertSoundAt.missile = now;
        AlertSounds.playSound(config.radar.missileSound || 'missile-klaxon', vol);
        return;
      }
    }

    const nearestUav = radarState.uav[0];
    if (nearestUav && (nearestUav.distKm === null || nearestUav.distKm <= alertKm)) {
      if (now - lastAlertSoundAt.uav >= cooldownMs) {
        lastAlertSoundAt.uav = now;
        AlertSounds.playSound(config.radar.uavSound || 'radar-ping', vol);
      }
    }
  }

  function renderRadar() {
    if (!config.radar?.enabled) {
      el.threatsBar.hidden = true;
      return;
    }
    el.threatsBar.hidden = false;
    const anim = config.theme.animatedIcons;
    const alertKm = Number(config.radar.alertRadiusKm || 250);
    const showClear = config.radar.showWhenClear !== false;

    function updatePill(pill, iconEl, distEl, list, svgFn) {
      const hasThreat = list.length > 0;
      if (!hasThreat && !showClear) {
        pill.style.display = 'none';
        return;
      }
      pill.style.display = 'inline-flex';
      iconEl.innerHTML = svgFn(anim, hasThreat);
      pill.className = 'threat-pill';

      if (!hasThreat) {
        pill.classList.add('clear');
        distEl.textContent = radarState.error ? 'Нет связи' : 'Чисто';
        return;
      }

      const nearest = list[0];
      if (nearest.distKm !== null && nearest.distKm <= alertKm) {
        pill.classList.add('danger-near');
      } else if (nearest.distKm !== null && nearest.distKm <= alertKm * 2) {
        pill.classList.add('danger-mid');
      } else {
        pill.classList.add('danger-far');
      }

      distEl.textContent = nearest.distKm !== null
        ? `${nearest.distKm} км (${list.length})`
        : `${list.length} рег.`;
    }

    updatePill(el.uavPill, el.uavIcon, el.uavDist, radarState.uav, WeatherIcons.getUavThreatSvg);
    updatePill(el.missilePill, el.missileIcon, el.missileDist, radarState.missile, WeatherIcons.getMissileThreatSvg);

    if (activeTooltipKind && !el.threatTooltip.hidden) {
      showTooltip(activeTooltipKind, activeTooltipKind === 'uav' ? el.uavPill : el.missilePill);
    }
  }

  function showTooltip(kind, anchorEl) {
    activeTooltipKind = kind;
    const list = kind === 'uav' ? radarState.uav : radarState.missile;
    const title = kind === 'uav' ? 'Угроза БПЛА' : 'Ракетная опасность';
    const city = config.weather.cityName || 'вас';
    const tt = el.threatTooltip;

    let html = `
      <div class="tt-header">
        <span class="tt-title">${title}</span>
        <span class="tt-badge ${list.length ? '' : 'clear'}">${list.length ? `Активно: ${list.length}` : 'Угроз нет'}</span>
      </div>
    `;

    if (list.length) {
      const top = list[0];
      const distText = top.distKm !== null ? `${top.distKm} км от г. ${city}` : 'расстояние неизвестно';
      html += `
        <div class="tt-nearest">
          <div class="tt-region">Ближайшая: ${top.region} (${distText})</div>
          <div class="tt-desc">${String(top.text).replace(/\n/g, '<br>')}</div>
        </div>
      `;
      if (list.length > 1) {
        html += `<div class="tt-list">` + list.slice(1, 6).map((item) =>
          `<div class="tt-row"><strong>${item.region}</strong><span>${item.distKm !== null ? item.distKm + ' км' : '—'}</span></div>`
        ).join('') + `</div>`;
      }
    } else {
      html += `<div class="tt-desc">По данным radar-russia.ru активных угроз данного типа сейчас не зафиксировано.</div>`;
    }

    const upd = radarState.updatedAt ? radarState.updatedAt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '—';
    html += `<div class="tt-footer"><span>Источник: radar-russia.ru</span><span>Обновлено: ${upd}</span></div>`;

    tt.innerHTML = html;
    tt.hidden = false;
    requestAnimationFrame(() => tt.classList.add('visible'));

    const rect = anchorEl.getBoundingClientRect();
    const ttRect = tt.getBoundingClientRect();
    let left = Math.min(Math.max(12, rect.left), window.innerWidth - ttRect.width - 12);
    let topPos = rect.bottom + 10;
    if (topPos + ttRect.height > window.innerHeight - 12) {
      topPos = Math.max(12, rect.top - ttRect.height - 10);
    }
    tt.style.left = left + 'px';
    tt.style.top = topPos + 'px';
  }

  function hideTooltip() {
    activeTooltipKind = null;
    el.threatTooltip.classList.remove('visible');
    setTimeout(() => {
      if (!activeTooltipKind) el.threatTooltip.hidden = true;
    }, 180);
  }

  function bindTooltipEvents(pill, kind) {
    pill.addEventListener('mouseenter', () => showTooltip(kind, pill));
    pill.addEventListener('mouseleave', () => {
      setTimeout(() => {
        if (!el.threatTooltip.matches(':hover') && !pill.matches(':hover')) hideTooltip();
      }, 120);
    });
    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      if (activeTooltipKind === kind && !el.threatTooltip.hidden) {
        hideTooltip();
      } else {
        showTooltip(kind, pill);
      }
    });
  }

  bindTooltipEvents(el.uavPill, 'uav');
  bindTooltipEvents(el.missilePill, 'missile');
  document.addEventListener('click', (e) => {
    if (!el.threatTooltip.contains(e.target)) hideTooltip();
  });

  function startRadarLoop() {
    if (radarTimer) clearInterval(radarTimer);
    fetchRadar();
    const sec = Math.max(15, Number(config.radar?.pollIntervalSec || 60));
    radarTimer = setInterval(fetchRadar, sec * 1000);
  }

  async function loadConfig() {
    try {
      const res = await fetch('/api/config', { cache: 'no-store' });
      if (res.ok) {
        const text = await res.text();
        if (text && text !== lastConfigHash) {
          lastConfigHash = text;
          const parsed = JSON.parse(text);
          localStorage.setItem('mi9_widget_config', text);
          applyConfig(parsed);
        }
        return;
      }
    } catch (_) {}

    const saved = localStorage.getItem('mi9_widget_config');
    if (saved && saved !== lastConfigHash) {
      lastConfigHash = saved;
      applyConfig(JSON.parse(saved));
    } else if (!lastConfigHash) {
      applyConfig(DEFAULT_CONFIG);
    }
  }

  // Listen for live preview messages from settings.html
  window.addEventListener('message', (ev) => {
    if (ev.data && ev.data.type === 'APPLY_CONFIG' && ev.data.config) {
      applyConfig(ev.data.config);
    }
  });

  // Burn-in protection: subtle pixel shift every 60s
  setInterval(() => {
    if (!config.layout.burnInProtection) {
      el.widgetRoot.style.transform = 'translate(0px, 0px)';
      return;
    }
    const dx = Math.floor(Math.random() * 7) - 3;
    const dy = Math.floor(Math.random() * 7) - 3;
    el.widgetRoot.style.transform = `translate(${dx}px, ${dy}px)`;
  }, 60000);

  // Wake Lock & Fullscreen
  async function requestWakeLock() {
    try {
      if ('wakeLock' in navigator) {
        await navigator.wakeLock.request('screen');
      }
    } catch (_) {}
  }

  if (el.soundToggleBtn) {
    el.soundToggleBtn.addEventListener('click', () => {
      globalThis.AlertSounds?.unlock();
      config.radar.soundEnabled = !config.radar.soundEnabled;
      el.soundToggleBtn.textContent = config.radar.soundEnabled ? '🔊 Звук' : '🔇 Звук';
      if (config.radar.soundEnabled) {
        globalThis.AlertSounds?.playSound(config.radar.uavSound || 'radar-ping', config.radar.soundVolume ?? 0.7);
      }
      fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config)
      }).catch(() => {});
    });
  }

  if (el.fullscreenBtn) {
    el.fullscreenBtn.addEventListener('click', () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.();
      } else {
        document.exitFullscreen?.();
      }
      requestWakeLock();
    });
  }

  // Auto-dim HUD buttons when idle
  let idleTimer;
  function pokeHud() {
    if (!el.hudControls) return;
    el.hudControls.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => el.hudControls.classList.add('idle'), 4000);
  }
  ['mousemove', 'touchstart', 'click'].forEach((evt) => window.addEventListener(evt, pokeHud, { passive: true }));
  pokeHud();

  loadConfig();
  if (!isPreview) {
    setInterval(loadConfig, 2500);
    requestWakeLock();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') requestWakeLock();
    });
  }
  setInterval(updateClock, 250);
  setInterval(applyNightDim, 30000);
})();
