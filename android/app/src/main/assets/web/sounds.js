(function (global) {
  let audioCtx = null;

  function getCtx() {
    if (!audioCtx) {
      const Ctx = global.AudioContext || global.webkitAudioContext;
      if (Ctx) audioCtx = new Ctx();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  const SOUND_LIST = [
    { id: 'tactical-ping', name: 'Тактический радар (строгий)' },
    { id: 'air-raid', name: 'Воздушная тревога (Сирена ГО)' },
    { id: 'eas-tone', name: 'Сигнал оповещения (EAS 853/960 Гц)' },
    { id: 'klaxon', name: 'Тяжёлый клаксон (2x)' },
    { id: 'bunker', name: 'Индустриальный ревун' },
    { id: 'radar-lock', name: 'Бортовой сигнал СПО (RWR)' }
  ];

  function playFilteredVoice(ctx, master, {
    freqs,
    freqEnds,
    start = 0,
    dur = 0.8,
    type = 'sawtooth',
    filterStart = 900,
    filterEnd = 900,
    gainPeak = 0.5,
    attack = 0.04,
    release = 0.12
  }) {
    const t0 = ctx.currentTime + start;
    const t1 = t0 + dur;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 1.8;
    filter.frequency.setValueAtTime(filterStart, t0);
    if (filterEnd !== filterStart) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(80, filterEnd), t1);
    }

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(gainPeak, t0 + attack);
    env.gain.setValueAtTime(gainPeak, Math.max(t0 + attack, t1 - release));
    env.gain.exponentialRampToValueAtTime(0.0001, t1);

    filter.connect(env);
    env.connect(master);

    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(f, t0);
      const fEnd = freqEnds ? freqEnds[idx] : f;
      if (fEnd !== f) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(40, fEnd), t1);
      }
      osc.connect(filter);
      osc.start(t0);
      osc.stop(t1 + 0.03);
    });
  }

  function playSound(id, volume = 0.7) {
    const ctx = getCtx();
    if (!ctx) return false;
    const vol = Math.max(0.05, Math.min(1, Number(volume) || 0.7));

    const master = ctx.createGain();
    master.gain.value = vol * 0.65;
    master.connect(ctx.destination);

    switch (id) {
      case 'air-raid':
        playFilteredVoice(ctx, master, {
          freqs: [210, 212.5],
          freqEnds: [620, 624],
          start: 0.0,
          dur: 1.25,
          type: 'sawtooth',
          filterStart: 380,
          filterEnd: 1350,
          gainPeak: 0.55,
          attack: 0.18,
          release: 0.08
        });
        playFilteredVoice(ctx, master, {
          freqs: [620, 624],
          freqEnds: [230, 232],
          start: 1.25,
          dur: 1.35,
          type: 'sawtooth',
          filterStart: 1350,
          filterEnd: 350,
          gainPeak: 0.55,
          attack: 0.04,
          release: 0.35
        });
        break;

      case 'eas-tone':
        playFilteredVoice(ctx, master, {
          freqs: [853, 960],
          start: 0.0,
          dur: 0.65,
          type: 'triangle',
          filterStart: 1600,
          filterEnd: 1600,
          gainPeak: 0.55,
          attack: 0.015,
          release: 0.03
        });
        playFilteredVoice(ctx, master, {
          freqs: [853, 960],
          start: 0.82,
          dur: 0.65,
          type: 'triangle',
          filterStart: 1600,
          filterEnd: 1600,
          gainPeak: 0.55,
          attack: 0.015,
          release: 0.04
        });
        break;

      case 'klaxon':
        [0.0, 0.55].forEach((offset) => {
          playFilteredVoice(ctx, master, {
            freqs: [165, 247.5, 330],
            start: offset,
            dur: 0.42,
            type: 'sawtooth',
            filterStart: 850,
            filterEnd: 650,
            gainPeak: 0.5,
            attack: 0.025,
            release: 0.07
          });
        });
        break;

      case 'bunker':
        playFilteredVoice(ctx, master, {
          freqs: [130, 195, 131.5],
          freqEnds: [142, 213, 143.5],
          start: 0.0,
          dur: 1.4,
          type: 'sawtooth',
          filterStart: 520,
          filterEnd: 420,
          gainPeak: 0.6,
          attack: 0.1,
          release: 0.35
        });
        break;

      case 'radar-lock':
        [0.0, 0.22, 0.44].forEach((offset) => {
          playFilteredVoice(ctx, master, {
            freqs: [587, 880],
            start: offset,
            dur: 0.14,
            type: 'triangle',
            filterStart: 1400,
            filterEnd: 900,
            gainPeak: 0.55,
            attack: 0.008,
            release: 0.04
          });
        });
        break;

      case 'tactical-ping':
      default:
        playFilteredVoice(ctx, master, {
          freqs: [440, 220],
          start: 0.0,
          dur: 0.55,
          type: 'sine',
          filterStart: 1100,
          filterEnd: 400,
          gainPeak: 0.7,
          attack: 0.01,
          release: 0.42
        });
        playFilteredVoice(ctx, master, {
          freqs: [440, 220],
          start: 0.62,
          dur: 0.65,
          type: 'sine',
          filterStart: 900,
          filterEnd: 350,
          gainPeak: 0.45,
          attack: 0.01,
          release: 0.5
        });
        break;
    }
    return true;
  }

  global.AlertSounds = {
    SOUND_LIST,
    playSound,
    unlock: getCtx
  };
})(window);
