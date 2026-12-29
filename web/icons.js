(function (global) {
  const WMO_INFO = {
    0: { label: 'Ясно', type: 'clear' },
    1: { label: 'Преимущественно ясно', type: 'partly' },
    2: { label: 'Переменная облачность', type: 'partly' },
    3: { label: 'Пасмурно', type: 'cloudy' },
    45: { label: 'Туман', type: 'fog' },
    48: { label: 'Изморозь', type: 'fog' },
    51: { label: 'Лёгкая морось', type: 'drizzle' },
    53: { label: 'Морось', type: 'drizzle' },
    55: { label: 'Сильная морось', type: 'rain' },
    56: { label: 'Ледяная морось', type: 'sleet' },
    57: { label: 'Сильная ледяная морось', type: 'sleet' },
    61: { label: 'Небольшой дождь', type: 'rain' },
    63: { label: 'Дождь', type: 'rain' },
    65: { label: 'Сильный дождь', type: 'heavy-rain' },
    66: { label: 'Ледяной дождь', type: 'sleet' },
    67: { label: 'Сильный ледяной дождь', type: 'sleet' },
    71: { label: 'Небольшой снег', type: 'snow' },
    73: { label: 'Снег', type: 'snow' },
    75: { label: 'Сильный снег', type: 'heavy-snow' },
    77: { label: 'Снежная крупа', type: 'snow' },
    80: { label: 'Ливневый дождь', type: 'rain' },
    81: { label: 'Ливень', type: 'heavy-rain' },
    82: { label: 'Сильный ливень', type: 'heavy-rain' },
    85: { label: 'Снегопад', type: 'snow' },
    86: { label: 'Сильный снегопад', type: 'heavy-snow' },
    95: { label: 'Гроза', type: 'thunder' },
    96: { label: 'Гроза с градом', type: 'thunder' },
    99: { label: 'Сильная гроза', type: 'thunder' }
  };

  function getWmoInfo(code) {
    return WMO_INFO[code] || { label: 'Облачно', type: 'cloudy' };
  }

  function sunGroup(cx, cy, r) {
    const rays = [];
    for (let i = 0; i < 8; i++) {
      const a = (i * 45) * Math.PI / 180;
      const x1 = cx + Math.cos(a) * (r + 5);
      const y1 = cy + Math.sin(a) * (r + 5);
      const x2 = cx + Math.cos(a) * (r + 11);
      const y2 = cy + Math.sin(a) * (r + 11);
      rays.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#fbbf24" stroke-width="3" stroke-linecap="round"/>`);
    }
    return `
      <g class="anim-sun-rays" style="transform-origin:${cx}px ${cy}px">
        ${rays.join('')}
      </g>
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#sunGrad)" class="anim-sun-core"/>
    `;
  }

  function moonGroup(cx, cy) {
    return `
      <g class="anim-moon">
        <path d="M${cx + 4} ${cy - 14}a15 15 0 1 0 16 19 12 12 0 0 1-16-19z" fill="url(#moonGrad)"/>
      </g>
      <g class="anim-stars">
        <circle cx="${cx - 16}" cy="${cy - 14}" r="1.8" fill="#fef08a" class="star-1"/>
        <circle cx="${cx + 18}" cy="${cy - 10}" r="1.4" fill="#e0f2fe" class="star-2"/>
        <circle cx="${cx + 14}" cy="${cy + 14}" r="1.6" fill="#fef08a" class="star-3"/>
      </g>
    `;
  }

  function cloudPath(cls, dx = 0, dy = 0, scale = 1, fill = 'url(#cloudGrad)') {
    return `
      <g transform="translate(${dx}, ${dy}) scale(${scale})" class="${cls}">
        <path d="M25 56h36a12 12 0 0 0 2-23.8A16 16 0 0 0 32.5 28 13 13 0 0 0 25 56z" fill="${fill}"/>
      </g>
    `;
  }

  function rainDrops(heavy = false) {
    const drops = heavy
      ? [[26, 60, 'd1'], [35, 62, 'd2'], [44, 59, 'd3'], [53, 62, 'd4'], [62, 60, 'd5']]
      : [[30, 60, 'd1'], [42, 62, 'd2'], [54, 60, 'd3']];
    return drops.map(([x, y, cls]) =>
      `<line x1="${x}" y1="${y}" x2="${x - 3}" y2="${y + 11}" stroke="#38bdf8" stroke-width="2.8" stroke-linecap="round" class="anim-rain ${cls}"/>`
    ).join('');
  }

  function snowFlakes(heavy = false) {
    const flakes = heavy
      ? [[26, 62, 's1'], [36, 66, 's2'], [46, 61, 's3'], [56, 66, 's4'], [64, 62, 's5']]
      : [[30, 62, 's1'], [44, 65, 's2'], [57, 62, 's3']];
    return flakes.map(([x, y, cls]) =>
      `<circle cx="${x}" cy="${y}" r="2.7" fill="#e0f2fe" class="anim-snow ${cls}"/>`
    ).join('');
  }

  function getWeatherSvg(code, isDay = 1, animated = true) {
    const info = getWmoInfo(Number(code));
    const cls = animated ? 'weather-svg animated' : 'weather-svg static';

    const defs = `
      <defs>
        <radialGradient id="sunGrad" cx="40%" cy="40%" r="60%">
          <stop offset="0%" stop-color="#fef08a"/>
          <stop offset="55%" stop-color="#fbbf24"/>
          <stop offset="100%" stop-color="#f59e0b"/>
        </radialGradient>
        <linearGradient id="moonGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#fef9c3"/>
          <stop offset="100%" stop-color="#cbd5e1"/>
        </linearGradient>
        <linearGradient id="cloudGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#f8fafc"/>
          <stop offset="100%" stop-color="#94a3b8"/>
        </linearGradient>
        <linearGradient id="darkCloudGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#cbd5e1"/>
          <stop offset="100%" stop-color="#64748b"/>
        </linearGradient>
      </defs>
    `;

    let body = '';
    switch (info.type) {
      case 'clear':
        body = isDay ? sunGroup(44, 42, 15) : moonGroup(44, 42);
        break;
      case 'partly':
        body = (isDay ? sunGroup(56, 30, 11) : moonGroup(56, 28)) + cloudPath('anim-cloud-front', -2, 6, 0.96);
        break;
      case 'cloudy':
        body = cloudPath('anim-cloud-back', 12, -2, 0.82, 'url(#darkCloudGrad)') + cloudPath('anim-cloud-front', -4, 7, 0.98);
        break;
      case 'fog':
        body = cloudPath('anim-cloud-front', -2, -2, 0.95) + `
          <line x1="18" y1="62" x2="66" y2="62" stroke="#94a3b8" stroke-width="3" stroke-linecap="round" class="anim-fog f1"/>
          <line x1="24" y1="69" x2="72" y2="69" stroke="#cbd5e1" stroke-width="3" stroke-linecap="round" class="anim-fog f2"/>
        `;
        break;
      case 'drizzle':
      case 'rain':
        body = cloudPath('anim-cloud-front', -2, 0, 0.98, 'url(#darkCloudGrad)') + rainDrops(false);
        break;
      case 'heavy-rain':
        body = cloudPath('anim-cloud-front', -2, 0, 0.98, 'url(#darkCloudGrad)') + rainDrops(true);
        break;
      case 'sleet':
        body = cloudPath('anim-cloud-front', -2, 0, 0.98, 'url(#darkCloudGrad)') + rainDrops(false) + snowFlakes(false);
        break;
      case 'snow':
        body = cloudPath('anim-cloud-front', -2, 0, 0.98) + snowFlakes(false);
        break;
      case 'heavy-snow':
        body = cloudPath('anim-cloud-front', -2, 0, 0.98) + snowFlakes(true);
        break;
      case 'thunder':
        body = cloudPath('anim-cloud-front', -2, 0, 0.98, 'url(#darkCloudGrad)') +
          `<polygon points="46,52 38,65 45,65 41,78 55,61 48,61" fill="#fde047" class="anim-lightning"/>`;
        break;
      default:
        body = cloudPath('anim-cloud-front', -2, 4, 0.96);
    }

    return `<svg viewBox="0 0 88 88" class="${cls}" aria-hidden="true">${defs}${body}</svg>`;
  }

  function getIndoorSvg(animated = true) {
    const cls = animated ? 'indoor-svg animated' : 'indoor-svg static';
    return `
      <svg viewBox="0 0 88 88" class="${cls}" aria-hidden="true">
        <defs>
          <linearGradient id="homeRoof" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#6ee7b7"/>
            <stop offset="100%" stop-color="#10b981"/>
          </linearGradient>
        </defs>
        <path d="M14 43 L44 18 L74 43" fill="none" stroke="url(#homeRoof)" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M23 41 V69 A4 4 0 0 0 27 73 H61 A4 4 0 0 0 65 69 V41" fill="rgba(16,185,129,0.10)" stroke="#34d399" stroke-width="3.2" stroke-linejoin="round"/>
        <rect x="40.5" y="34" width="7" height="22" rx="3.5" fill="none" stroke="#a7f3d0" stroke-width="2.4"/>
        <circle cx="44" cy="60" r="6.5" fill="#10b981" class="anim-thermo-bulb"/>
        <rect x="42.5" y="42" width="3" height="14" rx="1.5" fill="#34d399" class="anim-thermo-bar"/>
      </svg>
    `;
  }

  function getUavThreatSvg(animated = true, isDanger = false) {
    const cls = animated ? 'threat-svg animated' : 'threat-svg static';
    const color = isDanger ? '#f87171' : '#34d399';
    const pulseRing = isDanger
      ? `<circle cx="32" cy="32" r="22" fill="none" stroke="${color}" stroke-width="2" class="anim-radar-ring"/>`
      : '';
    return `
      <svg viewBox="0 0 64 64" class="${cls}" aria-hidden="true">
        ${pulseRing}
        <g class="anim-uav-body" style="color:${color}">
          <!-- Drone / UAV arms & rotors -->
          <line x1="16" y1="18" x2="48" y2="46" stroke="${color}" stroke-width="2.6" stroke-linecap="round"/>
          <line x1="48" y1="18" x2="16" y2="46" stroke="${color}" stroke-width="2.6" stroke-linecap="round"/>
          <rect x="27" y="25" width="10" height="14" rx="4" fill="${color}"/>
          <circle cx="15" cy="17" r="6" fill="none" stroke="${color}" stroke-width="2" stroke-dasharray="6 3" class="anim-rotor" style="transform-origin:15px 17px"/>
          <circle cx="49" cy="17" r="6" fill="none" stroke="${color}" stroke-width="2" stroke-dasharray="6 3" class="anim-rotor" style="transform-origin:49px 17px"/>
          <circle cx="15" cy="47" r="6" fill="none" stroke="${color}" stroke-width="2" stroke-dasharray="6 3" class="anim-rotor" style="transform-origin:15px 47px"/>
          <circle cx="49" cy="47" r="6" fill="none" stroke="${color}" stroke-width="2" stroke-dasharray="6 3" class="anim-rotor" style="transform-origin:49px 47px"/>
        </g>
      </svg>
    `;
  }

  function getMissileThreatSvg(animated = true, isDanger = false) {
    const cls = animated ? 'threat-svg animated' : 'threat-svg static';
    const color = isDanger ? '#fb923c' : '#34d399';
    const pulseRing = isDanger
      ? `<circle cx="32" cy="32" r="22" fill="none" stroke="#ef4444" stroke-width="2" class="anim-radar-ring"/>`
      : '';
    return `
      <svg viewBox="0 0 64 64" class="${cls}" aria-hidden="true">
        ${pulseRing}
        <g class="anim-missile-body" transform="rotate(45 32 32)">
          <!-- Rocket body -->
          <path d="M32 10 C37 18, 37 28, 36 39 H28 C27 28, 27 18, 32 10 Z" fill="${color}"/>
          <!-- Nose cone -->
          <path d="M32 10 C34.5 14, 35.5 17, 36 20 H28 C28.5 17, 29.5 14, 32 10 Z" fill="#fef08a" opacity="0.85"/>
          <!-- Fins -->
          <path d="M28 31 L21 40 L28 39 Z" fill="${color}"/>
          <path d="M36 31 L43 40 L36 39 Z" fill="${color}"/>
          <!-- Exhaust flame -->
          <path d="M29 40 Q32 52 35 40 Z" fill="${isDanger ? '#fde047' : color}" class="anim-missile-flame" style="transform-origin:32px 40px"/>
        </g>
      </svg>
    `;
  }

  function getGeminiSparkleSvg() {
    return `
      <svg viewBox="0 0 64 64" class="gemini-svg" aria-hidden="true">
        <defs>
          <linearGradient id="geminiGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#4285f4"/>
            <stop offset="48%" stop-color="#9b72cb"/>
            <stop offset="100%" stop-color="#d96570"/>
          </linearGradient>
        </defs>
        <path class="gemini-star" d="M32 4 C34.5 21 43 29.5 60 32 C43 34.5 34.5 43 32 60 C29.5 43 21 34.5 4 32 C21 29.5 29.5 21 32 4 Z" fill="url(#geminiGrad)"/>
      </svg>
    `;
  }

  global.WeatherIcons = {
    getWmoInfo,
    getWeatherSvg,
    getIndoorSvg,
    getUavThreatSvg,
    getMissileThreatSvg,
    getGeminiSparkleSvg
  };
})(window);
