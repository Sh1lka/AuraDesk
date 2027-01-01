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
      showPressure: true,
      burnInProtection: true,
      nightAutoMode: 'light',
      nightTemplate: 'ambient',
      nightTheme: 'amoled',
      nightDimEnabled: true,
      nightLuxThreshold: 8,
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
      locationMode: 'auto',
      cityName: 'Москва',
      regionName: '',
      latitude: 55.7558,
      longitude: 37.6173,
      updateIntervalMin: 15,
      units: 'celsius'
    },
    weatherAlerts: {
      enabled: true,
      showUpcomingPrecip: false
    },
    radar: {
      enabled: true,
      onlyMyRegion: true,
      myRegion: '',
      showWhenClear: false,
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
      model: 'gemini-3.8-live',
      voice: 'Aoede',
      continuousDialog: true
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
  let weatherAlertState = { alert: null, rawWeather: null, updatedAt: null, firstSeenKey: '', firstSeenAt: 0 };
  let lastAlertSoundAt = { uav: 0, missile: 0 };
  let activeTooltipKind = null;
  let sunState = { sunriseMin: null, sunsetMin: null, isDayApi: null };
  let autoGeoState = { resolved: false, latitude: null, longitude: null, cityName: '', regionName: '' };
  let isPreview = new URLSearchParams(location.search).get('preview') === '1';
  let layoutOverride = new URLSearchParams(location.search).get('layout');

  function getEffectiveWeatherLocation() {
    if (config.weather?.locationMode !== 'city' && autoGeoState.resolved && autoGeoState.latitude !== null && autoGeoState.longitude !== null) {
      return {
        latitude: autoGeoState.latitude,
        longitude: autoGeoState.longitude,
        cityName: autoGeoState.cityName || config.weather.cityName || 'Погода',
        regionName: autoGeoState.regionName || config.weather.regionName || ''
      };
    }
    return {
      latitude: Number(config.weather?.latitude || 55.7558),
      longitude: Number(config.weather?.longitude || 37.6173),
      cityName: config.weather?.cityName || 'Погода',
      regionName: config.weather?.regionName || ''
    };
  }

  async function refreshPhoneLocation(triggerWeatherUpdate = false) {
    try {
      const r = await fetch('/api/location?_t=' + Date.now(), { cache: 'no-store' });
      const d = await r.json();
      if (d.ok && d.latitude !== undefined && d.longitude !== undefined) {
        const changed = (
          Math.abs((autoGeoState.latitude || 0) - Number(d.latitude)) > 0.01 ||
          Math.abs((autoGeoState.longitude || 0) - Number(d.longitude)) > 0.01 ||
          autoGeoState.cityName !== (d.city || '')
        );
        autoGeoState = {
          resolved: true,
          latitude: Number(d.latitude),
          longitude: Number(d.longitude),
          cityName: d.city || config.weather?.cityName || 'Погода',
          regionName: d.region || ''
        };
        if (config.weather?.locationMode !== 'city') {
          el.cityLabel.textContent = autoGeoState.cityName;
          applyPresentation();
          refreshRadarRegionMatches();
          renderRadar();
          if (triggerWeatherUpdate && changed) {
            fetchWeather();
          }
        }
        return true;
      }
    } catch (_) {}
    return false;
  }

  const CITY_TO_REGION_HINTS = {
    'санкт-петербург': ['санкт-петербург', 'петербург', 'ленинградск'],
    'петербург': ['санкт-петербург', 'петербург', 'ленинградск'],
    'кронштадт': ['санкт-петербург', 'ленинградск'],
    'пушкин': ['санкт-петербург', 'ленинградск'],
    'петергоф': ['санкт-петербург', 'ленинградск'],
    'колпино': ['санкт-петербург', 'ленинградск'],
    'гатчина': ['ленинградск', 'санкт-петербург'],
    'выборг': ['ленинградск'],
    'всеволожск': ['ленинградск', 'санкт-петербург'],
    'мурино': ['ленинградск', 'санкт-петербург'],
    'кудрово': ['ленинградск', 'санкт-петербург'],
    'сосновый бор': ['ленинградск'],
    'кириши': ['ленинградск'],
    'тихвин': ['ленинградск'],
    'кингисепп': ['ленинградск'],
    'луга': ['ленинградск'],
    'москва': ['москва', 'московск'],
    'зеленоград': ['москва', 'московск'],
    'химки': ['москва', 'московск'],
    'балашиха': ['москва', 'московск'],
    'подольск': ['москва', 'московск'],
    'мытищи': ['москва', 'московск'],
    'королёв': ['москва', 'московск'],
    'королев': ['москва', 'московск'],
    'люберцы': ['москва', 'московск'],
    'красногорск': ['москва', 'московск'],
    'одинцово': ['москва', 'московск'],
    'домодедово': ['москва', 'московск'],
    'краснодар': ['краснодарск'],
    'сочи': ['краснодарск'],
    'анапа': ['краснодарск'],
    'новороссийск': ['краснодарск'],
    'геленджик': ['краснодарск'],
    'туапсе': ['краснодарск'],
    'армавир': ['краснодарск'],
    'ейск': ['краснодарск'],
    'темрюк': ['краснодарск'],
    'славянск-на-кубани': ['краснодарск'],
    'симферополь': ['крым'],
    'ялта': ['крым'],
    'керчь': ['крым'],
    'феодосия': ['крым'],
    'евпатория': ['крым'],
    'джанкой': ['крым'],
    'севастополь': ['севастополь', 'крым'],
    'ростов-на-дону': ['ростовск'],
    'таганрог': ['ростовск'],
    'шахты': ['ростовск'],
    'волгодонск': ['ростовск'],
    'новочеркасск': ['ростовск'],
    'батайск': ['ростовск'],
    'азов': ['ростовск'],
    'каменск-шахтинский': ['ростовск'],
    'миллерово': ['ростовск'],
    'морозовск': ['ростовск'],
    'казань': ['татарстан'],
    'набережные челны': ['татарстан'],
    'нижнекамск': ['татарстан'],
    'альметьевск': ['татарстан'],
    'елабуга': ['татарстан'],
    'уфа': ['башкортостан', 'башкир'],
    'стерлитамак': ['башкортостан'],
    'салават': ['башкортостан'],
    'екатеринбург': ['свердловск'],
    'нижний тагил': ['свердловск'],
    'каменск-уральский': ['свердловск'],
    'нижний новгород': ['нижегородск'],
    'дзержинск': ['нижегородск'],
    'арзамас': ['нижегородск'],
    'саров': ['нижегородск'],
    'великий новгород': ['новгородск'],
    'старая русса': ['новгородск'],
    'самара': ['самарск'],
    'тольятти': ['самарск'],
    'сызрань': ['самарск'],
    'донецк': ['донецк', 'днр'],
    'мариуполь': ['донецк', 'днр'],
    'луганск': ['луганск', 'лнр'],
    'мелитополь': ['запорожск'],
    'бердянск': ['запорожск'],
    'геническ': ['херсонск'],
    'петрозаводск': ['карели'],
    'сыктывкар': ['коми'],
    'ухта': ['коми'],
    'ставрополь': ['ставропольск'],
    'пятигорск': ['ставропольск'],
    'кисловодск': ['ставропольск'],
    'ессентуки': ['ставропольск'],
    'невинномысск': ['ставропольск'],
    'минеральные воды': ['ставропольск'],
    'нальчик': ['кабардино'],
    'грозный': ['чечен'],
    'махачкала': ['дагестан'],
    'дербент': ['дагестан'],
    'владикавказ': ['осети', 'алани'],
    'саранск': ['мордов'],
    'ижевск': ['удмурт'],
    'чебоксары': ['чуваш'],
    'йошкар-ола': ['марий'],
    'калининград': ['калининградск'],
    'белгород': ['белгородск'],
    'старый оскол': ['белгородск'],
    'губкин': ['белгородск'],
    'шебекино': ['белгородск'],
    'валуйки': ['белгородск'],
    'грайворон': ['белгородск'],
    'курск': ['курск'],
    'железногорск': ['курск'],
    'курчатов': ['курск'],
    'рыльск': ['курск'],
    'воронеж': ['воронежск'],
    'россошь': ['воронежск'],
    'борисоглебск': ['воронежск'],
    'лиски': ['воронежск'],
    'брянск': ['брянск'],
    'клинцы': ['брянск'],
    'орёл': ['орловск'],
    'орел': ['орловск'],
    'липецк': ['липецк'],
    'елец': ['липецк'],
    'тула': ['тульск'],
    'новомосковск': ['тульск'],
    'калуга': ['калужск'],
    'обнинск': ['калужск'],
    'рязань': ['рязанск'],
    'тамбов': ['тамбовск'],
    'тверь': ['тверск'],
    'ржев': ['тверск'],
    'торопец': ['тверск'],
    'смоленск': ['смоленск'],
    'псков': ['псковск'],
    'великие луки': ['псковск'],
    'архангельск': ['архангельск'],
    'северодвинск': ['архангельск'],
    'мурманск': ['мурманск'],
    'североморск': ['мурманск'],
    'вологда': ['вологодск'],
    'череповец': ['вологодск'],
    'ярославль': ['ярославск'],
    'рыбинск': ['ярославск'],
    'кострома': ['костромск'],
    'иваново': ['ивановск'],
    'владимир': ['владимирск'],
    'волгоград': ['волгоградск'],
    'волжский': ['волгоградск'],
    'саратов': ['саратовск'],
    'энгельс': ['саратовск'],
    'пенза': ['пензенск'],
    'ульяновск': ['ульяновск'],
    'оренбург': ['оренбургск'],
    'орск': ['оренбургск'],
    'астрахань': ['астраханск'],
    'пермь': ['пермск'],
    'челябинск': ['челябинск'],
    'магнитогорск': ['челябинск'],
    'тюмень': ['тюменск'],
    'омск': ['омск'],
    'новосибирск': ['новосибирск'],
    'томск': ['томск'],
    'кемерово': ['кемеровск', 'кузбасс'],
    'новокузнецк': ['кемеровск', 'кузбасс'],
    'барнаул': ['алтайск'],
    'красноярск': ['красноярск'],
    'иркутск': ['иркутск'],
    'хабаровск': ['хабаровск'],
    'владивосток': ['приморск']
  };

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
    feelsLikeBox: document.getElementById('feelsLikeBox'),
    feelsLikeVal: document.getElementById('feelsLikeVal'),
    outdoorMeta: document.getElementById('outdoorMeta'),
    outdoorIcon: document.getElementById('outdoorIcon'),
    forecastStrip: document.getElementById('forecastStrip'),
    threatsBar: document.getElementById('threatsBar'),
    weatherAlertPill: document.getElementById('weatherAlertPill'),
    weatherAlertIcon: document.getElementById('weatherAlertIcon'),
    weatherAlertTitle: document.getElementById('weatherAlertTitle'),
    weatherAlertSub: document.getElementById('weatherAlertSub'),
    weatherAlertDesc: document.getElementById('weatherAlertDesc'),
    uavPill: document.getElementById('uavPill'),
    uavIcon: document.getElementById('uavIcon'),
    uavTitle: document.getElementById('uavTitle'),
    uavDist: document.getElementById('uavDist'),
    missilePill: document.getElementById('missilePill'),
    missileIcon: document.getElementById('missileIcon'),
    missileTitle: document.getElementById('missileTitle'),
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

  function computeSunTimes(lat, lon, date = new Date()) {
    const rad = Math.PI / 180;
    const start = new Date(date.getFullYear(), 0, 0);
    const dayOfYear = Math.floor((date - start) / 86400000);
    const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1);
    const eqTime = 229.18 * (0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma) - 0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma));
    const decl = 0.006918 - 0.399912 * Math.cos(gamma) + 0.070257 * Math.sin(gamma) - 0.006758 * Math.cos(2 * gamma) + 0.000907 * Math.sin(2 * gamma);
    const cosHa = (Math.cos(90.833 * rad) / (Math.cos(lat * rad) * Math.cos(decl))) - Math.tan(lat * rad) * Math.tan(decl);
    if (cosHa > 1) return { polarNight: true, polarDay: false, sunriseMin: 720, sunsetMin: 720 };
    if (cosHa < -1) return { polarNight: false, polarDay: true, sunriseMin: 0, sunsetMin: 1440 };
    const haDeg = Math.acos(cosHa) / rad;
    const tzOffsetMin = -date.getTimezoneOffset();
    const sr = Math.round(720 - 4 * (lon + haDeg) - eqTime + tzOffsetMin);
    const ss = Math.round(720 - 4 * (lon - haDeg) - eqTime + tzOffsetMin);
    return { polarNight: false, polarDay: false, sunriseMin: (sr + 1440) % 1440, sunsetMin: (ss + 1440) % 1440 };
  }

  const lightState = {
    available: false,
    lux: null,
    isDark: false,
    pendingDark: null,
    pendingSince: 0
  };
  let lightConfirmTimer = null;

  function updateAmbientLux(rawLux) {
    const lux = Number(rawLux);
    if (!Number.isFinite(lux) || lux < 0) return;
    lightState.available = true;
    lightState.lux = lux;

    const enterThresh = Math.max(1, Number(config.layout?.nightLuxThreshold ?? 8));
    const exitThresh = Math.max(enterThresh + 8, Math.round(enterThresh * 2.2));
    let desired = lightState.isDark;
    if (!lightState.isDark && lux <= enterThresh) desired = true;
    else if (lightState.isDark && lux >= exitThresh) desired = false;

    if (desired === lightState.isDark) {
      lightState.pendingDark = null;
      if (lightConfirmTimer) {
        clearTimeout(lightConfirmTimer);
        lightConfirmTimer = null;
      }
      return;
    }

    const now = Date.now();
    if (lightState.pendingDark !== desired) {
      lightState.pendingDark = desired;
      lightState.pendingSince = now;
    }
    const holdMs = 3000;
    const elapsed = now - lightState.pendingSince;
    if (elapsed >= holdMs) {
      lightState.isDark = desired;
      lightState.pendingDark = null;
      applyPresentation();
    } else if (!lightConfirmTimer) {
      lightConfirmTimer = setTimeout(() => {
        lightConfirmTimer = null;
        if (lightState.lux !== null) updateAmbientLux(lightState.lux);
      }, holdMs - elapsed + 50);
    }
  }

  window.onAmbientLight = (lux) => updateAmbientLux(lux);

  async function pollAmbientLight() {
    try {
      const bridgeLux = globalThis.AndroidVoice?.getAmbientLux?.();
      if (typeof bridgeLux === 'number' && bridgeLux >= 0) {
        updateAmbientLux(bridgeLux);
        return;
      }
      const r = await fetch('/api/light', { cache: 'no-store' });
      const d = await r.json();
      if (d?.ok && d.available && Number(d.lux) >= 0) {
        updateAmbientLux(d.lux);
      }
    } catch (_) {}
  }

  function isNightActiveNow() {
    if (config._previewNight) return true;
    let mode = config.layout.nightAutoMode;
    if (!mode) {
      mode = config.layout.nightDimEnabled ? 'schedule' : 'off';
    }
    if (mode === 'off') return false;
    if (mode === 'light') return lightState.isDark;

    const now = new Date();
    const curMin = now.getHours() * 60 + now.getMinutes();

    // Schedule check
    const [sh, sm] = (config.layout.nightStart || '23:00').split(':').map(Number);
    const [eh, em] = (config.layout.nightEnd || '07:00').split(':').map(Number);
    const startMin = sh * 60 + sm;
    const endMin = eh * 60 + em;
    const inSchedule = startMin <= endMin
      ? (curMin >= startMin && curMin < endMin)
      : (curMin >= startMin || curMin < endMin);

    // Sun check (Open-Meteo sunrise/sunset first, astronomical formula fallback)
    let inSunNight = false;
    if (sunState.sunriseMin !== null && sunState.sunsetMin !== null) {
      inSunNight = (curMin >= sunState.sunsetMin || curMin < sunState.sunriseMin);
    } else {
      const loc = getEffectiveWeatherLocation();
      const calc = computeSunTimes(loc.latitude, loc.longitude, now);
      if (calc.polarNight) inSunNight = true;
      else if (calc.polarDay) inSunNight = false;
      else inSunNight = (curMin >= calc.sunsetMin || curMin < calc.sunriseMin);
    }

    if (mode === 'schedule') return inSchedule;
    if (mode === 'sun') return inSunNight;
    if (mode === 'sun_or_schedule') return inSunNight || inSchedule;
    if (mode === 'sun_and_schedule') return inSunNight && inSchedule;
    if (mode === 'light_or_schedule') return lightState.isDark || inSchedule;
    return false;
  }

  function applyPresentation() {
    const rootStyle = document.documentElement.style;
    const inNight = isNightActiveNow();

    const targetLayout = layoutOverride || (
      inNight && config.layout.nightTemplate && config.layout.nightTemplate !== 'same'
        ? config.layout.nightTemplate
        : (config.layout.mode || 'landscape')
    );

    const targetThemeName = (inNight && config.layout.nightTheme && config.layout.nightTheme !== 'same')
      ? config.layout.nightTheme
      : config.theme.preset;

    const preset = THEME_PRESETS[targetThemeName] || THEME_PRESETS.amoled;

    let bgGrad = preset.gradient;
    let bgColor = preset.bg;
    const usePureBlack = (config.theme.bgStyle === 'pure-black') || (inNight && targetThemeName === 'amoled') || (targetLayout === 'ambient');
    if (usePureBlack) {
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

    el.stage.classList.toggle('bg-mesh', config.theme.bgStyle === 'mesh' && !usePureBlack);
    el.stage.classList.toggle('night-crimson', targetLayout === 'ambient');
    el.widgetRoot.className = `widget-root layout-${targetLayout}`;
    el.stage.style.opacity = inNight ? String(config.layout.nightOpacity ?? 0.65) : '1';
  }

  function applyConfig(newCfg) {
    config = mergeDeep(DEFAULT_CONFIG, newCfg);
    const rootStyle = document.documentElement.style;

    const fontMap = {
      Outfit: "'Outfit', system-ui, sans-serif",
      Inter: "'Inter', system-ui, sans-serif",
      'JetBrains Mono': "'JetBrains Mono', monospace",
      'Space Grotesk': "'Space Grotesk', sans-serif",
      System: "system-ui, -apple-system, sans-serif"
    };
    rootStyle.setProperty('--clock-font', fontMap[config.clock.fontFamily] || fontMap.Outfit);

    applyPresentation();
    el.seconds.hidden = !config.clock.showSeconds;
    el.dateLine.hidden = !config.clock.showDate && !config.clock.showWeekday;
    el.forecastStrip.style.display = config.layout.showForecast ? 'grid' : 'none';

    el.roomLabel.textContent = config.sensor.roomLabel || 'Дома';
    el.cityLabel.textContent = getEffectiveWeatherLocation().cityName;
    if (el.soundToggleBtn) {
      el.soundToggleBtn.textContent = config.radar?.soundEnabled ? '🔊 Звук' : '🔇 Звук';
    }

    el.indoorIcon.innerHTML = WeatherIcons.getIndoorSvg(config.theme.animatedIcons);

    updateClock();

    const sKey = JSON.stringify([config.sensor.ip, config.sensor.port, config.sensor.path, config.sensor.tempKey, config.sensor.humidityKey, config.sensor.pollIntervalSec, config.sensor.tempOffset, config.sensor.demoFallback]);
    if (sKey !== lastSensorCfgKey) {
      lastSensorCfgKey = sKey;
      startSensorLoop();
    }

    const wKey = JSON.stringify([config.weather.locationMode, config.weather.latitude, config.weather.longitude, config.weather.updateIntervalMin, config.weather.units]);
    if (wKey !== lastWeatherCfgKey) {
      lastWeatherCfgKey = wKey;
      if (config.weather.locationMode !== 'city' && !autoGeoState.resolved) {
        refreshPhoneLocation(false).finally(() => startWeatherLoop());
      } else {
        startWeatherLoop();
      }
    } else {
      recomputeWeatherAlert();
    }

    const rKey = JSON.stringify([config.radar.enabled, config.radar.pollIntervalSec, config.weather.latitude, config.weather.longitude]);
    if (rKey !== lastRadarCfgKey) {
      lastRadarCfgKey = rKey;
      startRadarLoop();
    } else {
      refreshRadarRegionMatches();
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
    applyPresentation();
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
      el.sensorBadge.textContent = 'Онлайн';
      el.sensorBadge.className = 'badge live';
      const chips = [];
      if (config.layout.showHumidity && data.humidity !== null && data.humidity !== undefined) {
        chips.push(`<span class="meta-chip">💧 ${Math.round(Number(data.humidity))}%</span>`);
      }
      chips.push(`<span class="meta-chip">${data.deviceName || s.ip}</span>`);
      el.indoorMeta.innerHTML = chips.join('');
    } else if (s.demoFallback) {
      const demoT = 23.4 + Number(s.tempOffset || 0);
      el.indoorTemp.textContent = `${demoT.toFixed(1)}°`;
      el.sensorBadge.textContent = 'DEMO';
      el.sensorBadge.className = 'badge demo';
      const chips = [];
      if (config.layout.showHumidity) chips.push(`<span class="meta-chip">💧 46%</span>`);
      chips.push(`<span class="meta-chip">Демо-режим</span>`);
      el.indoorMeta.innerHTML = chips.join('');
    } else {
      el.indoorTemp.textContent = '--°';
      el.sensorBadge.textContent = 'Офлайн';
      el.sensorBadge.className = 'badge offline';
      el.indoorMeta.innerHTML = `<span class="meta-chip">Нет связи с датчиком</span>`;
    }
  }

  function startSensorLoop() {
    if (sensorTimer) clearInterval(sensorTimer);
    fetchSensor();
    const sec = Math.max(5, Number(config.sensor.pollIntervalSec || 15));
    sensorTimer = setInterval(fetchSensor, sec * 1000);
  }

  function syncAlertsBarVisibility() {
    if (!el.threatsBar) return;
    const anyVisible =
      Boolean(el.weatherAlertPill && !el.weatherAlertPill.hidden) ||
      Boolean(el.uavPill && !el.uavPill.hidden) ||
      Boolean(el.missilePill && !el.missilePill.hidden);
    el.threatsBar.hidden = !anyVisible;
    el.widgetRoot?.classList.toggle('has-threats', anyVisible);
  }

  function getDemoWeatherAlert(demoCat) {
    const map = {
      wind: { title: 'Штормовое предупреждение', subtitle: 'Предпросмотр', category: 'wind', severity: 2, description: 'Ожидаются порывы ветра до 21 м/с', details: 'Порывы ветра до 76 км/ч (21 м/с)' },
      hail: { title: 'Предупреждение о грозе с градом', subtitle: 'Предпросмотр', category: 'hail', severity: 3, description: 'Гроза, крупный град и шквалистое усиление ветра', details: 'Красный уровень погодной опасности' },
      thunder: { title: 'Предупреждение о грозе', subtitle: 'Предпросмотр', category: 'thunder', severity: 2, description: 'Неблагоприятные погодные условия в вашем районе', details: 'Грозовая активность в ближайшие часы' },
      ice: { title: 'Предупреждение о гололёде', subtitle: 'Предпросмотр', category: 'ice', severity: 2, description: 'Ледяной дождь и гололедица на дорогах (с 19:00)', details: 'Замерзающие осадки в ближайшие 9 часов' },
      snow: { title: 'Предупреждение о сильном снегопаде', subtitle: 'Предпросмотр', category: 'snow', severity: 2, description: 'Сильный снег, метель и ухудшение видимости', details: 'Интенсивный снегопад по прогнозу Open-Meteo' },
      rain: { title: 'Предупреждение о сильном дожде', subtitle: 'Предпросмотр', category: 'rain', severity: 2, description: 'Интенсивный ливень в вашем районе', details: 'Сильные ливневые осадки' },
      fog: { title: 'Предупреждение о тумане', subtitle: 'Предпросмотр', category: 'fog', severity: 1, description: 'Ожидается снижение видимости до 350 м', details: 'Густой туман и ограниченная видимость (< 1000 м)' },
      cold: { title: 'Предупреждение о сильном морозе', subtitle: 'Предпросмотр', category: 'cold', severity: 2, description: 'Ожидается температура около -28°C', details: 'Аномально низкая температура воздуха' },
      heat: { title: 'Предупреждение о сильной жаре', subtitle: 'Предпросмотр', category: 'heat', severity: 2, description: 'Ожидается температура около +34°C', details: 'Высокая тепловая нагрузка' }
    };
    return map[demoCat] || null;
  }

  function toCelsius(val) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return 0;
    const n = Number(val);
    return config.weather.units === 'fahrenheit' ? ((n - 32) * 5) / 9 : n;
  }

  // Exact Windows 11 RuWeatherWidget 9-hour weather warning detector
  function detectWeatherAlertFromData(data) {
    if (!data || !data.hourly || !Array.isArray(data.hourly.time)) return null;
    const times = data.hourly.time;
    const codes = data.hourly.weather_code || [];
    const vis = data.hourly.visibility || [];
    const gusts = data.hourly.wind_gusts_10m || [];
    const temps = data.hourly.temperature_2m || [];

    const curTimePrefix = String(data.current?.time || '').slice(0, 13);
    let startIdx = 0;
    if (curTimePrefix.length === 13) {
      const found = times.findIndex((t) => String(t).startsWith(curTimePrefix));
      if (found >= 0) startIdx = found;
    }
    const endIdx = Math.min(times.length - 1, startIdx + 9);

    let bestPri = 0;
    let firstHitIdx = -1;
    let minVis = 99999;
    let maxGustKm = 0;
    let extremeTempRaw = 0;
    let alert = null;

    // Priority order (from RuWeatherWidget): Thunder/Hail(6) > Ice(5) > Wind(4) > Heavy Snow/Rain(3) > Fog(2) > ExtremeTemp(1)
    for (let i = startIdx; i <= endIdx; i++) {
      const code = i === startIdx && data.current?.weather_code !== undefined
        ? Number(data.current.weather_code)
        : Number(codes[i] ?? 0);
      const v = vis[i] !== null && vis[i] !== undefined ? Number(vis[i]) : 99999;
      const gHour = Number(gusts[i] ?? 0);
      const gCur = i === startIdx ? Number(data.current?.wind_gusts_10m ?? 0) : 0;
      const g = Math.max(gHour, gCur);
      const tRaw = i === startIdx && data.current?.temperature_2m !== undefined
        ? Number(data.current.temperature_2m)
        : Number(temps[i] ?? 0);
      const tC = toCelsius(tRaw);

      if ((code === 95 || code === 96 || code === 99) && bestPri < 6) {
        bestPri = 6;
        firstHitIdx = i;
        const isHail = (code === 96 || code === 99);
        alert = {
          title: isHail ? 'Предупреждение о грозе с градом' : 'Предупреждение о грозе',
          category: isHail ? 'hail' : 'thunder',
          severity: isHail ? 3 : 2,
          description: ''
        };
      } else if ((code === 56 || code === 57 || code === 66 || code === 67) && bestPri < 5) {
        bestPri = 5;
        firstHitIdx = i;
        alert = {
          title: 'Предупреждение о гололёде',
          category: 'ice',
          severity: (code === 57 || code === 67) ? 3 : 2,
          description: 'Замерзающие осадки и гололедица на дорогах'
        };
      } else if (g >= 54.0 && bestPri <= 4) { // >= 15 m/s
        if (bestPri < 4) firstHitIdx = i;
        if (g > maxGustKm) maxGustKm = g;
        bestPri = 4;
        const ms = Math.round(maxGustKm / 3.6);
        alert = {
          title: maxGustKm >= 72.0 ? 'Штормовое предупреждение' : 'Предупреждение о сильном ветре',
          category: 'wind',
          severity: maxGustKm >= 85.0 ? 3 : (maxGustKm >= 72.0 ? 2 : 1),
          description: `Ожидаются порывы ветра до ${ms} м/с`
        };
      } else if ((code === 75 || code === 86 || code === 65 || code === 82) && bestPri < 3) {
        bestPri = 3;
        firstHitIdx = i;
        const isSnow = (code === 75 || code === 86);
        alert = {
          title: isSnow ? 'Предупреждение о сильном снегопаде' : 'Предупреждение о сильном дожде',
          category: isSnow ? 'snow' : 'rain',
          severity: 2,
          description: ''
        };
      } else if ((code === 45 || code === 48 || (v > 0 && v < 1000.0)) && bestPri <= 2) {
        if (bestPri < 2) firstHitIdx = i;
        if (v > 0 && v < minVis) minVis = v;
        bestPri = 2;
        const visRounded = minVis < 99999 ? Math.max(50, Math.round(minVis / 10) * 10) : null;
        alert = {
          title: 'Предупреждение о тумане',
          category: 'fog',
          severity: 1,
          description: visRounded
            ? `Ожидается снижение видимости до ${visRounded} м`
            : 'Ожидается густой туман и ухудшение видимости'
        };
      } else if ((tC >= 32.0 || tC <= -25.0) && bestPri < 1) {
        bestPri = 1;
        firstHitIdx = i;
        extremeTempRaw = tRaw;
        const isHeat = tC >= 32.0;
        const unitSym = config.weather.units === 'fahrenheit' ? '°F' : '°C';
        alert = {
          title: isHeat ? 'Предупреждение о сильной жаре' : 'Предупреждение о сильном морозе',
          category: isHeat ? 'heat' : 'cold',
          severity: (tC >= 36.0 || tC <= -32.0) ? 2 : 1,
          description: `Ожидается температура около ${Math.round(extremeTempRaw)}${unitSym}`
        };
      }
    }

    if (alert && firstHitIdx >= 0 && firstHitIdx < times.length) {
      const startHour = String(times[firstHitIdx]).length >= 16 ? String(times[firstHitIdx]).slice(11, 16) : '';
      if (!alert.description) {
        alert.description = firstHitIdx === startIdx
          ? 'Неблагоприятные погодные условия в вашем районе'
          : `Ожидается с ${startHour} по местному времени`;
      } else if (firstHitIdx > startIdx && startHour) {
        alert.description += ` (с ${startHour})`;
      }

      const key = `${getEffectiveWeatherLocation().cityName || ''}|${alert.category}`;
      if (weatherAlertState.firstSeenKey !== key) {
        weatherAlertState.firstSeenKey = key;
        weatherAlertState.firstSeenAt = Date.now();
      }
      const minsSinceSeen = (Date.now() - weatherAlertState.firstSeenAt) / 60000;
      alert.subtitle = firstHitIdx > startIdx && startHour
        ? `с ${startHour}`
        : (minsSinceSeen <= 45 ? 'Только выпущено' : 'Действует');
      return alert;
    }

    // Optional soft notice for upcoming ordinary precipitation (rain / snow within 9h) if enabled
    if (config.weatherAlerts?.showUpcomingPrecip) {
      const isPrecipCode = (c) => (c >= 51 && c <= 67) || (c >= 71 && c <= 77) || (c >= 80 && c <= 86);
      const isSnowCode = (c) => (c >= 71 && c <= 77) || c === 85 || c === 86;
      const curCode = Number(data.current?.weather_code ?? codes[startIdx] ?? 0);
      if (!isPrecipCode(curCode)) {
        for (let i = startIdx + 1; i <= endIdx; i++) {
          const c = Number(codes[i] ?? 0);
          if (isPrecipCode(c)) {
            const hm = String(times[i]).slice(11, 16);
            const snow = isSnowCode(c);
            const info = WeatherIcons.getWmoInfo(c);
            return {
              title: snow ? 'Ожидается снег' : 'Ожидаются осадки',
              subtitle: hm ? `с ${hm}` : 'Скоро',
              category: snow ? 'snow' : 'precip',
              severity: 0,
              description: `${info.label} ориентировочно с ${hm}`
            };
          }
        }
      }
    }

    weatherAlertState.firstSeenKey = '';
    return null;
  }

  function recomputeWeatherAlert() {
    if (config._demoWeatherAlert) {
      weatherAlertState.alert = getDemoWeatherAlert(config._demoWeatherAlert);
    } else if (config.weatherAlerts?.enabled === false) {
      weatherAlertState.alert = null;
    } else {
      weatherAlertState.alert = detectWeatherAlertFromData(weatherAlertState.rawWeather);
    }
    renderWeatherAlert();
  }

  function renderWeatherAlert() {
    if (!el.weatherAlertPill) return;
    const enabled = config.weatherAlerts?.enabled !== false || Boolean(config._demoWeatherAlert);
    const alert = enabled ? weatherAlertState.alert : null;

    if (!alert) {
      el.weatherAlertPill.hidden = true;
      if (activeTooltipKind === 'weather') hideTooltip();
      syncAlertsBarVisibility();
      return;
    }

    const sevClass = alert.severity >= 3 ? 'sev-3'
      : (alert.severity === 2 ? 'sev-2' : (alert.severity === 1 ? 'sev-1' : 'sev-info'));
    el.weatherAlertPill.className = `weather-alert-pill ${sevClass}`;
    el.weatherAlertIcon.innerHTML = WeatherIcons.getWeatherAlertSvg(
      alert.category,
      alert.severity || 1,
      config.theme.animatedIcons
    );
    el.weatherAlertTitle.textContent = alert.title;
    el.weatherAlertSub.textContent = alert.subtitle || 'Действует';
    el.weatherAlertSub.hidden = !alert.subtitle;
    el.weatherAlertDesc.textContent = alert.description || '';
    el.weatherAlertDesc.hidden = !alert.description;
    el.weatherAlertPill.hidden = false;

    if (activeTooltipKind === 'weather' && !el.threatTooltip.hidden) {
      showTooltip('weather', el.weatherAlertPill);
    }
    syncAlertsBarVisibility();
  }

  async function fetchWeather() {
    const w = config.weather;
    const loc = getEffectiveWeatherLocation();
    const unitParam = w.units === 'fahrenheit' ? '&temperature_unit=fahrenheit' : '';
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(loc.latitude)}&longitude=${encodeURIComponent(loc.longitude)}&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m,wind_gusts_10m,pressure_msl,surface_pressure&hourly=weather_code,visibility,wind_gusts_10m,temperature_2m,precipitation_probability&daily=temperature_2m_max,temperature_2m_min,weather_code,sunrise,sunset&timezone=auto&forecast_days=6${unitParam}`;

    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const cur = data.current;
      const info = WeatherIcons.getWmoInfo(cur.weather_code);

      weatherAlertState.rawWeather = data;
      weatherAlertState.updatedAt = new Date();
      recomputeWeatherAlert();

      // Build concise hourly + 3-day weather context for Gemini Live voice assistant
      try {
        const hTimes = data.hourly?.time || [];
        const hTemps = data.hourly?.temperature_2m || [];
        const hCodes = data.hourly?.weather_code || [];
        const curPrefix = String(cur.time || '').slice(0, 13);
        let hStart = hTimes.findIndex((t) => String(t).startsWith(curPrefix));
        if (hStart < 0) hStart = 0;
        const hourlySteps = [];
        for (let i = hStart; i <= Math.min(hTimes.length - 1, hStart + 21); i += 3) {
          const hm = String(hTimes[i]).slice(11, 16);
          const ht = Math.round(Number(hTemps[i] ?? cur.temperature_2m));
          const hCond = WeatherIcons.getWmoInfo(Number(hCodes[i] ?? 0)).label;
          hourlySteps.push(`${hm}: ${ht}° (${hCond})`);
        }
        const dailySteps = (data.daily?.time || []).map((ds, idx) => {
          const dName = idx === 0 ? 'Сегодня' : new Date(ds + 'T12:00:00').toLocaleDateString('ru-RU', { weekday: 'short' });
          return `${dName}: днём ${Math.round(data.daily.temperature_2m_max[idx])}°, ночью ${Math.round(data.daily.temperature_2m_min[idx])}° (${WeatherIcons.getWmoInfo(data.daily.weather_code[idx]).label})`;
        });
        const srHm = String(data.daily?.sunrise?.[0] || '').slice(11, 16);
        const ssHm = String(data.daily?.sunset?.[0] || '').slice(11, 16);
        const hpaCtx = Number(cur.pressure_msl ?? cur.surface_pressure);
        const mmhgCtx = Number.isFinite(hpaCtx) && hpaCtx > 0 ? Math.round(hpaCtx * 0.750062) : null;
        globalThis.__auraWeatherContext =
          (mmhgCtx ? `Давление сейчас: ${mmhgCtx} мм рт. ст. ` : '') +
          `Почасовой прогноз: ${hourlySteps.join('; ')}. ` +
          `По дням: ${dailySteps.join('; ')}. ` +
          (srHm && ssHm ? `Восход ${srHm}, закат ${ssHm}.` : '');
      } catch (_) {}

      if (data.daily?.sunrise?.[0] && data.daily?.sunset?.[0]) {
        const parseHm = (iso) => {
          const tPart = String(iso).split('T')[1] || '';
          const [hh, mm] = tPart.split(':').map(Number);
          return (!Number.isNaN(hh) && !Number.isNaN(mm)) ? (hh * 60 + mm) : null;
        };
        sunState = {
          sunriseMin: parseHm(data.daily.sunrise[0]),
          sunsetMin: parseHm(data.daily.sunset[0]),
          isDayApi: cur.is_day
        };
        applyPresentation();
      }

      el.outdoorTemp.textContent = `${Math.round(cur.temperature_2m)}°`;
      if (el.feelsLikeBox && el.feelsLikeVal) {
        const feels = Math.round(cur.apparent_temperature);
        el.feelsLikeVal.textContent = `${feels}°`;
        el.feelsLikeBox.hidden = !Number.isFinite(feels);
      }
      el.weatherBadge.textContent = info.label;
      el.outdoorIcon.innerHTML = WeatherIcons.getWeatherSvg(cur.weather_code, cur.is_day, config.theme.animatedIcons);

      const hTimes2 = data.hourly?.time || [];
      const hProb = data.hourly?.precipitation_probability || [];
      const curPref2 = String(cur.time || '').slice(0, 13);
      let pStart = hTimes2.findIndex((t) => String(t).startsWith(curPref2));
      if (pStart < 0) pStart = 0;
      let maxPrecipProb = 0;
      for (let i = pStart; i <= Math.min(hProb.length - 1, pStart + 5); i++) {
        const p = Number(hProb[i] ?? 0);
        if (Number.isFinite(p) && p > maxPrecipProb) maxPrecipProb = p;
      }

      const chips = [`<span class="meta-chip" title="Вероятность осадков в ближайшие 6 часов">☔ ${Math.round(maxPrecipProb)}%</span>`];
      if (config.layout.showHumidity) chips.push(`<span class="meta-chip">💧 ${Math.round(cur.relative_humidity_2m)}%</span>`);
      if (config.layout.showWind) chips.push(`<span class="meta-chip">💨 ${Math.round(cur.wind_speed_10m)} км/ч</span>`);
      if (config.layout.showPressure !== false) {
        const hpa = Number(cur.pressure_msl ?? cur.surface_pressure);
        if (Number.isFinite(hpa) && hpa > 0) {
          const mmhg = Math.round(hpa * 0.750062);
          chips.push(`<span class="meta-chip" title="Атмосферное давление: ${Math.round(hpa)} гПа">⏲ ${mmhg} мм</span>`);
        }
      }
      el.outdoorMeta.innerHTML = chips.join('');

      if (data.daily && data.daily.time) {
        el.forecastStrip.innerHTML = data.daily.time.slice(0, 6).map((dateStr, idx) => {
          const d = new Date(dateStr + 'T12:00:00');
          const dayName = idx === 0 ? 'Сегодня' : d.toLocaleDateString('ru-RU', { weekday: 'short' });
          const shortDate = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace(/\.$/, '');
          const maxT = Math.round(data.daily.temperature_2m_max[idx]);
          const minT = Math.round(data.daily.temperature_2m_min[idx]);
          const code = data.daily.weather_code[idx];
          const dayInfo = WeatherIcons.getWmoInfo(code);
          return `
            <div class="forecast-item">
              <div class="forecast-head">
                <span class="forecast-day">${dayName}</span>
                <span class="forecast-date">${shortDate}</span>
              </div>
              <div class="forecast-icon">${WeatherIcons.getWeatherSvg(code, 1, config.theme.animatedIcons)}</div>
              <div class="forecast-temps">${maxT}°<span>/ ${minT}°</span></div>
              <div class="forecast-cond">${dayInfo.label}</div>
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

  function normalizeRegionStem(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/\b(область|обл\.?|край|республика|респ\.?|автономный округ|ао|г\.|город)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isThreatInMyRegion(entry) {
    const regHaystack = normalizeRegionStem(
      [entry.region, ...(Array.isArray(entry.extraRegions) ? entry.extraRegions : [])].join(' ')
    );
    if (!regHaystack) return false;

    const customFilter = String(config.radar?.myRegion || '').trim();
    if (customFilter) {
      const parts = customFilter
        .split(/[,;/]+/)
        .map((s) => normalizeRegionStem(s))
        .filter((s) => s.length >= 2);
      if (parts.length > 0) {
        return parts.some((p) => regHaystack.includes(p) || (p.length >= 5 && regHaystack.includes(p.slice(0, 5))));
      }
    }

    const loc = getEffectiveWeatherLocation();
    const cityRaw = String(loc.cityName || '').trim().toLowerCase().replace(/ё/g, 'е');
    const regionNameStem = normalizeRegionStem(loc.regionName || '');

    if (regionNameStem && regionNameStem.length >= 4) {
      if (regHaystack.includes(regionNameStem)) return true;
      if (regionNameStem.length >= 5 && regHaystack.includes(regionNameStem.slice(0, 5))) return true;
    }

    const mappedHints = CITY_TO_REGION_HINTS[cityRaw];
    if (mappedHints) {
      return mappedHints.some((h) => regHaystack.includes(h.replace(/ё/g, 'е')));
    }

    if (cityRaw && cityRaw !== 'мое местоположение') {
      if (regHaystack.includes(cityRaw)) return true;
      if (cityRaw.length >= 5 && regHaystack.includes(cityRaw.slice(0, 5))) return true;
    }

    if (entry.distKm !== null && entry.distKm <= 105) {
      return true;
    }
    return false;
  }

  function refreshRadarRegionMatches() {
    ['uav', 'missile'].forEach((k) => {
      (radarState[k] || []).forEach((entry) => {
        entry.inMyRegion = isThreatInMyRegion(entry);
      });
    });
  }

  async function fetchRadar() {
    if (!config.radar?.enabled) {
      if (el.uavPill) el.uavPill.hidden = true;
      if (el.missilePill) el.missilePill.hidden = true;
      syncAlertsBarVisibility();
      return;
    }
    try {
      const res = await fetch('/api/radar', { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const active = Array.isArray(data.active) ? data.active : [];
      const loc = getEffectiveWeatherLocation();
      const myLat = Number(loc.latitude);
      const myLon = Number(loc.longitude);

      const uavList = [];
      const missileList = [];

      active.forEach((item) => {
        const st = String(item.status || 'danger').toLowerCase();
        if (st === 'clear' || st === 'ok' || st === 'safe') return;

        const coords = Array.isArray(item.coordinates) && item.coordinates.length >= 2 ? item.coordinates : null;
        const distKm = coords ? Math.round(haversineKm(myLat, myLon, Number(coords[0]), Number(coords[1]))) : null;
        const kind = String(item.kind || '').toLowerCase();
        const text = item.lastEvent?.regionText || item.lastEvent?.displayText || item.lastEvent?.text || item.region || '';
        const lowerAll = `${kind} ${text}`.toLowerCase();

        const isMissileOrHeavy =
          kind.includes('missile') || kind.includes('rocket') || kind.includes('ballistic') ||
          kind.includes('aviation') || kind.includes('artil') || kind.includes('shell') ||
          /ракет|баллист|авиацион|обстрел|артил/i.test(lowerAll);

        let label = 'БПЛА';
        if (isMissileOrHeavy) {
          if (kind.includes('aviation') || /авиацион/i.test(lowerAll)) label = 'Авиаопасность';
          else if (kind.includes('artil') || kind.includes('shell') || /обстрел|артил/i.test(lowerAll)) label = 'Обстрел';
          else label = 'Ракетная';
        } else if (kind.includes('balloon') || /воздушн.*шар/i.test(lowerAll)) {
          label = 'Аэростат / БПЛА';
        } else if (kind.includes('boat') || kind.includes('bek') || /катер|бэк/i.test(lowerAll)) {
          label = 'БЭК / БПЛА';
        }

        const entry = {
          region: item.region || 'Неизвестный регион',
          extraRegions: Array.isArray(item.lastEvent?.regions) ? item.lastEvent.regions : [],
          distKm,
          text,
          kind,
          label,
          updatedAt: item.updatedAt || item.lastEvent?.date || null,
          status: st,
          inMyRegion: false
        };
        entry.inMyRegion = isThreatInMyRegion(entry);

        if (isMissileOrHeavy) {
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

  function getDisplayedThreats(kind) {
    const all = kind === 'uav' ? radarState.uav : radarState.missile;
    if (config.radar?.onlyMyRegion !== false) {
      return all.filter((item) => item.inMyRegion);
    }
    return all;
  }

  function maybePlayAlertSounds() {
    if (isPreview || !config.radar?.soundEnabled || !globalThis.AlertSounds) return;
    const onlyRegion = config.radar?.onlyMyRegion !== false;
    const alertKm = Number(config.radar.alertRadiusKm || 250);
    const cooldownMs = Math.max(1, Number(config.radar.soundCooldownMin || 5)) * 60 * 1000;
    const now = Date.now();
    const vol = config.radar.soundVolume ?? 0.7;

    const misCandidates = getDisplayedThreats('missile');
    const nearestMissile = misCandidates[0];
    if (nearestMissile && (onlyRegion || nearestMissile.distKm === null || nearestMissile.distKm <= alertKm)) {
      if (now - lastAlertSoundAt.missile >= cooldownMs) {
        lastAlertSoundAt.missile = now;
        AlertSounds.playSound(config.radar.missileSound || 'missile-klaxon', vol);
        return;
      }
    }

    const uavCandidates = getDisplayedThreats('uav');
    const nearestUav = uavCandidates[0];
    if (nearestUav && (onlyRegion || nearestUav.distKm === null || nearestUav.distKm <= alertKm)) {
      if (now - lastAlertSoundAt.uav >= cooldownMs) {
        lastAlertSoundAt.uav = now;
        AlertSounds.playSound(config.radar.uavSound || 'radar-ping', vol);
      }
    }
  }

  function renderRadar() {
    if (!config.radar?.enabled) {
      if (el.uavPill) el.uavPill.hidden = true;
      if (el.missilePill) el.missilePill.hidden = true;
      syncAlertsBarVisibility();
      return;
    }

    const anim = config.theme.animatedIcons;
    const onlyRegion = config.radar?.onlyMyRegion !== false;
    const alertKm = Number(config.radar.alertRadiusKm || 250);
    // When "Only my region" is enabled, icons are strictly hidden unless a threat is declared in the selected region
    const showClear = !onlyRegion && (config.radar.showWhenClear === true);

    function updatePill(pill, iconEl, titleEl, distEl, defaultTitle, list, svgFn) {
      const hasThreat = list.length > 0;
      if (!hasThreat && !showClear) {
        pill.hidden = true;
        return;
      }
      pill.hidden = false;
      iconEl.innerHTML = svgFn(anim, hasThreat);
      pill.className = 'threat-pill';

      if (!hasThreat) {
        pill.classList.add('clear');
        if (titleEl) titleEl.textContent = defaultTitle;
        distEl.textContent = radarState.error ? 'Нет связи' : 'Чисто';
        return;
      }

      const nearest = list[0];
      if (titleEl) titleEl.textContent = nearest.label || defaultTitle;

      if (nearest.inMyRegion || (nearest.distKm !== null && nearest.distKm <= alertKm)) {
        pill.classList.add('danger-near');
      } else if (nearest.distKm !== null && nearest.distKm <= alertKm * 2) {
        pill.classList.add('danger-mid');
      } else {
        pill.classList.add('danger-far');
      }

      if (onlyRegion) {
        distEl.textContent = nearest.region;
      } else {
        distEl.textContent = nearest.distKm !== null
          ? `${nearest.distKm} км (${list.length})`
          : `${list.length} рег.`;
      }
    }

    const uavDisplayed = getDisplayedThreats('uav');
    const misDisplayed = getDisplayedThreats('missile');

    updatePill(el.uavPill, el.uavIcon, el.uavTitle, el.uavDist, 'БПЛА', uavDisplayed, WeatherIcons.getUavThreatSvg);
    updatePill(el.missilePill, el.missileIcon, el.missileTitle, el.missileDist, 'Ракетная', misDisplayed, WeatherIcons.getMissileThreatSvg);

    if (activeTooltipKind === 'uav' && el.uavPill.hidden) hideTooltip();
    if (activeTooltipKind === 'missile' && el.missilePill.hidden) hideTooltip();
    if ((activeTooltipKind === 'uav' || activeTooltipKind === 'missile') && !el.threatTooltip.hidden) {
      showTooltip(activeTooltipKind, activeTooltipKind === 'uav' ? el.uavPill : el.missilePill);
    }

    syncAlertsBarVisibility();
  }

  function showTooltip(kind, anchorEl) {
    activeTooltipKind = kind;
    const tt = el.threatTooltip;
    const city = getEffectiveWeatherLocation().cityName || 'вас';

    if (kind === 'weather') {
      const a = weatherAlertState.alert;
      if (!a) return;
      const sevLabel = a.severity >= 3 ? 'Красный уровень'
        : (a.severity === 2 ? 'Оранжевый уровень' : (a.severity === 1 ? 'Жёлтый уровень' : 'Прогноз осадков'));
      const sevBadgeCls = a.severity >= 3 ? 'sev-3'
        : (a.severity === 2 ? 'sev-2' : (a.severity === 1 ? 'sev-1' : 'sev-info'));
      const cur = weatherAlertState.rawWeather?.current;
      const extraRows = [];
      if (cur?.wind_gusts_10m !== undefined) {
        const gKm = Math.round(cur.wind_gusts_10m);
        const gMs = (cur.wind_gusts_10m / 3.6).toFixed(1);
        extraRows.push(`<div class="tt-row"><strong>Текущие порывы ветра</strong><span>${gMs} м/с (${gKm} км/ч)</span></div>`);
      }
      const curVis = weatherAlertState.rawWeather?.hourly?.visibility?.[0];
      if (curVis !== undefined && curVis !== null) {
        const visStr = curVis >= 1000 ? `${(curVis / 1000).toFixed(1)} км` : `${Math.round(curVis)} м`;
        extraRows.push(`<div class="tt-row"><strong>Горизонт анализа</strong><span>Ближайшие 9 часов</span></div>`);
        extraRows.push(`<div class="tt-row"><strong>Локация</strong><span>${city}</span></div>`);
      }
      const upd = weatherAlertState.updatedAt
        ? weatherAlertState.updatedAt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
        : '—';

      tt.innerHTML = `
        <div class="tt-header">
          <span class="tt-title">${a.title}</span>
          <span class="tt-badge ${sevBadgeCls}">${sevLabel}</span>
        </div>
        <div class="tt-nearest">
          <div class="tt-region">${city} · ${a.subtitle || 'Действует'}</div>
          <div class="tt-desc">${a.description || 'Неблагоприятные погодные условия в вашем районе'}</div>
        </div>
        ${extraRows.length ? `<div class="tt-list">${extraRows.join('')}</div>` : ''}
        <div class="tt-footer"><span>Погодные предупреждения Open-Meteo</span><span>Обновлено: ${upd}</span></div>
      `;
    } else {
      const list = getDisplayedThreats(kind);
      const title = kind === 'uav' ? 'Угроза БПЛА' : (list[0]?.label || 'Ракетная опасность');

      let html = `
        <div class="tt-header">
          <span class="tt-title">${title}</span>
          <span class="tt-badge ${list.length ? '' : 'clear'}">${list.length ? `Активно: ${list.length}` : 'Угроз нет'}</span>
        </div>
      `;

      if (list.length) {
        const top = list[0];
        const distText = top.distKm !== null ? `${top.distKm} км от г. ${city}` : 'в вашем регионе';
        html += `
          <div class="tt-nearest">
            <div class="tt-region">${top.region} (${distText})</div>
            <div class="tt-desc">${String(top.text).replace(/\n/g, '<br>')}</div>
          </div>
        `;
        if (list.length > 1) {
          html += `<div class="tt-list">` + list.slice(1, 6).map((item) =>
            `<div class="tt-row"><strong>${item.region}</strong><span>${item.distKm !== null ? item.distKm + ' км' : '—'}</span></div>`
          ).join('') + `</div>`;
        }
      } else {
        html += `<div class="tt-desc">В вашем регионе (${city}) активных угроз данного типа сейчас не объявлено.</div>`;
      }

      const upd = radarState.updatedAt ? radarState.updatedAt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '—';
      html += `<div class="tt-footer"><span>Источник: radar-russia.ru</span><span>Обновлено: ${upd}</span></div>`;
      tt.innerHTML = html;
    }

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

  if (el.weatherAlertPill) bindTooltipEvents(el.weatherAlertPill, 'weather');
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
      const res = await fetch('/api/config?_t=' + Date.now(), { cache: 'no-store' });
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

  // Automatic OTA update indicator right on the clock screen
  const otaBannerBtn = document.getElementById('otaBannerBtn');
  const otaBannerText = document.getElementById('otaBannerText');
  let screenLatestApkUrl = '';
  let screenLatestApkSize = 0;
  let screenLatestVersion = '';
  let screenOtaTimer = null;
  let screenOtaBusy = false;

  async function checkScreenOtaUpdate() {
    if (!otaBannerBtn || !otaBannerText || screenOtaBusy) return;
    try {
      const qs = new URLSearchParams();
      if (config.updates?.repo) qs.set('repo', config.updates.repo);
      if (config.updates?.token) qs.set('token', config.updates.token);
      const r = await fetch('/api/update-check?' + qs.toString(), { cache: 'no-store' });
      const d = await r.json();
      if (d.ok && d.updateAvailable) {
        screenLatestApkUrl = d.apkUrl || '';
        screenLatestApkSize = Number(d.apkSize || 0);
        screenLatestVersion = d.latestVersion || '';
        otaBannerText.textContent = `⬆ Обновить до v${d.latestVersion}`;
        otaBannerBtn.hidden = false;
      } else if (d.ok && !d.updateAvailable) {
        screenLatestApkUrl = '';
        screenLatestApkSize = 0;
        screenLatestVersion = '';
        otaBannerBtn.hidden = true;
      }
    } catch (_) {}
  }

  function pollScreenOtaStatus() {
    if (screenOtaTimer) clearInterval(screenOtaTimer);
    screenOtaTimer = setInterval(async () => {
      try {
        const sr = await fetch('/api/update-status', { cache: 'no-store' });
        const st = await sr.json();
        if (otaBannerText && st.message) otaBannerText.textContent = `📲 ${st.message}`;
        if (st.state === 'error' || st.state === 'confirm_required' || st.state === 'permission_required' || st.state === 'idle') {
          clearInterval(screenOtaTimer);
          screenOtaTimer = null;
          screenOtaBusy = false;
          if (st.state === 'confirm_required' && otaBannerText) {
            otaBannerText.textContent = `📲 Установите v${screenLatestVersion || ''} в окне Android`;
          }
        }
      } catch (_) {}
    }, 600);
  }

  if (otaBannerBtn) {
    otaBannerBtn.addEventListener('click', async () => {
      if (screenOtaBusy) return;
      screenOtaBusy = true;
      if (otaBannerText) otaBannerText.textContent = '⬇ Подготовка загрузки…';
      try {
        const r = await fetch('/api/update-install', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            apkUrl: screenLatestApkUrl || '',
            apkSize: screenLatestApkSize || 0,
            token: config.updates?.token || ''
          })
        });
        const d = await r.json();
        if (!d.ok) throw new Error(d.error || 'Ошибка OTA');
        pollScreenOtaStatus();
      } catch (e) {
        screenOtaBusy = false;
        if (otaBannerText) otaBannerText.textContent = '⚠ ' + (e.message || 'Ошибка');
      }
    });
  }

  loadConfig().finally(() => {
    if (!isPreview) {
      pollAmbientLight();
      setInterval(pollAmbientLight, 4000);
    }
    if (!isPreview && otaBannerBtn) {
      checkScreenOtaUpdate();
      setInterval(checkScreenOtaUpdate, 2 * 60 * 1000);
    }
  });
  if (!isPreview) {
    setInterval(loadConfig, 2500);
    setInterval(() => {
      if (config.weather?.locationMode !== 'city') refreshPhoneLocation(true);
    }, 30 * 60 * 1000);
    requestWakeLock();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        requestWakeLock();
        checkScreenOtaUpdate();
      }
    });
  }

  setInterval(updateClock, 250);
  setInterval(applyNightDim, 30000);
})();
