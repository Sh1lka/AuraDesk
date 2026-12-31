(function (global) {
  const WAKE_PATTERNS = [
    /(?:^|\s)(?:привет|эй|слушай|окей|ок)\s+(?:гемени|джемини|жемини|гемини|gemini)(?:[\s,.:!?]+(.*))?$/i,
    /(?:^|\s)(?:гемени|джемини|жемини|гемини|gemini)\s+(?:привет|слушай)(?:[\s,.:!?]+(.*))?$/i
  ];

  let cfg = {
    enabled: true,
    wakeWordEnabled: true,
    speakReplies: true,
    model: 'gemini-3.8-live',
    voice: 'Aoede',
    continuousDialog: true
  };

  const hasNativeVoice = () => Boolean(global.AndroidVoice && global.AndroidVoice.isSupported?.());
  const hasNativeLiveEngine = () => Boolean(global.AndroidVoice && global.AndroidVoice.isLiveEngine?.());

  let history = [];
  let recognition = null;
  let wakeActive = false;
  let isDictating = false;
  let isFollowUp = false;
  let isSpeaking = false;
  let activeAudio = null;
  let lastReplyText = '';
  let resetTimer = null;
  let isPreview = new URLSearchParams(location.search).get('preview') === '1';

  const dock = document.getElementById('geminiDock');
  const dockIcon = document.getElementById('geminiDockIcon');
  const dockTitle = document.getElementById('geminiDockTitle');
  const dockSub = document.getElementById('geminiDockSub');
  const dockDots = document.getElementById('geminiDockDots');
  const dockReply = document.getElementById('geminiDockReply');
  const dockLightbar = document.getElementById('geminiDockLightbar');

  if (dockIcon && global.WeatherIcons) dockIcon.innerHTML = WeatherIcons.getGeminiSparkleSvg();

  function clearResetTimer() {
    if (resetTimer) {
      clearTimeout(resetTimer);
      resetTimer = null;
    }
  }

  function scheduleReturnToHome(delayMs = 4000) {
    clearResetTimer();
    resetTimer = setTimeout(() => {
      setVisualState('idle');
    }, delayMs);
  }

  function setVisualState(mode, subtitleText = '', replyText = null) {
    if (!dock) return;
    clearResetTimer();
    dock.classList.remove('state-listening', 'state-speaking', 'expanded');

    if (mode === 'listening') {
      dock.classList.add('state-listening', 'expanded');
      if (dockTitle) dockTitle.textContent = isFollowUp ? 'Слушаю продолжение…' : 'Gemini слушает';
      if (dockSub) dockSub.textContent = subtitleText || 'Говорите ваш вопрос…';
      if (dockDots) dockDots.hidden = false;
      if (dockLightbar) dockLightbar.hidden = false;
      if (dockReply) {
        dockReply.hidden = !replyText;
        if (replyText) dockReply.textContent = replyText;
      }
    } else if (mode === 'thinking' || mode === 'speaking') {
      dock.classList.add('state-speaking', 'expanded');
      if (dockTitle) dockTitle.textContent = mode === 'thinking' ? 'Gemini думает…' : 'Gemini отвечает';
      if (dockSub) dockSub.textContent = subtitleText || '';
      if (dockDots) dockDots.hidden = false;
      if (dockLightbar) dockLightbar.hidden = false;
      if (dockReply) {
        dockReply.hidden = !replyText;
        if (replyText) dockReply.textContent = replyText;
      }
    } else {
      if (dockTitle) dockTitle.textContent = 'Gemini';
      if (dockSub) {
        dockSub.textContent = cfg.wakeWordEnabled
          ? 'Скажите «Привет, Гемени»'
          : 'Нажмите, чтобы поговорить';
      }
      if (dockDots) dockDots.hidden = true;
      if (dockLightbar) dockLightbar.hidden = true;
      if (dockReply) {
        dockReply.hidden = true;
        dockReply.textContent = '';
      }
    }
  }

  function getLiveContext() {
    const now = new Date().toLocaleString('ru-RU');
    const indoor = document.getElementById('indoorTemp')?.textContent || '--';
    const indoorMeta = document.getElementById('indoorMeta')?.textContent || '';
    const city = document.getElementById('cityLabel')?.textContent || '';
    const outdoor = document.getElementById('outdoorTemp')?.textContent || '--';
    const weatherBadge = document.getElementById('weatherBadge')?.textContent || '';

    const wAlertPill = document.getElementById('weatherAlertPill');
    const wAlertText = (wAlertPill && !wAlertPill.hidden)
      ? `${document.getElementById('weatherAlertTitle')?.textContent || ''} (${document.getElementById('weatherAlertDesc')?.textContent || ''})`
      : 'погодных предупреждений нет';

    const uavPill = document.getElementById('uavPill');
    const misPill = document.getElementById('missilePill');
    const uavText = (uavPill && !uavPill.hidden) ? (document.getElementById('uavDist')?.textContent || 'активно') : 'в регионе чисто';
    const misText = (misPill && !misPill.hidden) ? (document.getElementById('missileDist')?.textContent || 'активно') : 'в регионе чисто';

    const weatherForecastCtx = globalThis.__auraWeatherContext || '';

    return [
      `Ты — умный голосовой ассистент Gemini на настольных часах Xiaomi Mi 9 Lite.`,
      `Отвечай кратко (1–3 предложения), по-русски и без markdown-разметки (удобно для озвучивания вслух).`,
      `Для любых вопросов про актуальные события, новости, киноафишу, расписания, курсы и факты обязательно вызывай функцию web_search(query) и отвечай кратко по её результатам.`,
      `Ты также управляешь умным домом пользователя через UniHome (как Алиса). Для команд включить/выключить свет, розетки, кондиционер, бойлер, пылесос, ТВ, изменить температуру/яркость/громкость или запустить сценарий вызывай smart_home_control(action, target, value, home). Чтобы узнать устройства, температуру в комнатах/на даче или список сценариев, вызывай smart_home_devices().`,
      `Текущие данные виджета (${now}):`,
      `- Дома: ${indoor} (${indoorMeta})`,
      `- На улице (${city}): ${outdoor}, ${weatherBadge}`,
      weatherForecastCtx ? `- Подробный прогноз погоды (${city}): ${weatherForecastCtx}` : '',
      `- Погодные предупреждения: ${wAlertText}`,
      `- Угрозы в регионе: БПЛА — ${uavText}, Ракетная — ${misText}`
    ].filter(Boolean).join('\n');
  }

  function finishSpeakingCycle() {
    isSpeaking = false;
    if (cfg.continuousDialog) {
      setTimeout(() => {
        if (!isSpeaking && !isDictating) {
          startSingleCommand(true);
        }
      }, 220);
      return;
    }
    setVisualState('speaking', 'Готово', lastReplyText);
    scheduleReturnToHome(3500);
    if (cfg.wakeWordEnabled && !isDictating) startWakeListener();
  }

  function speakFallbackSystem(clean, replyDisplay, voice = 'google-standard') {
    if (hasNativeVoice()) {
      isSpeaking = true;
      setVisualState('speaking', 'Озвучиваю…', replyDisplay);
      if (global.AndroidVoice.speakWithVoice) {
        global.AndroidVoice.speakWithVoice(clean, voice);
      } else {
        global.AndroidVoice.speak(clean);
      }
      return;
    }
    if (!('speechSynthesis' in global)) {
      finishSpeakingCycle();
      return;
    }
    try {
      global.speechSynthesis.cancel();
      const utt = new SpeechSynthesisUtterance(clean);
      utt.lang = 'ru-RU';
      if (voice === 'google-warm') { utt.pitch = 1.08; utt.rate = 0.96; }
      else if (voice === 'google-deep') { utt.pitch = 0.82; utt.rate = 0.95; }
      else if (voice === 'google-fast') { utt.pitch = 1.05; utt.rate = 1.15; }
      else { utt.pitch = 1.0; utt.rate = 1.02; }
      isSpeaking = true;
      setVisualState('speaking', 'Озвучиваю…', replyDisplay);
      utt.onend = () => finishSpeakingCycle();
      utt.onerror = () => finishSpeakingCycle();
      global.speechSynthesis.speak(utt);
    } catch (_) {
      finishSpeakingCycle();
    }
  }

  async function speakText(text, replyDisplay) {
    const clean = text.replace(/[*_`#]/g, '').trim();
    lastReplyText = replyDisplay || clean;
    if (!cfg.speakReplies || !clean) {
      finishSpeakingCycle();
      return;
    }

    const validVoices = ['Aoede', 'Zephyr', 'Leda', 'Kore', 'Puck', 'Charon', 'Fenrir', 'Orus'];
    const voice = validVoices.includes(cfg.voice) ? cfg.voice : 'Aoede';

    // On Android app: use native MediaPlayer pipeline calling /api/gemini/tts (100% authentic Gemini voice, zero WebView autoplay issues!)
    if (hasNativeVoice() && global.AndroidVoice.speakGemini) {
      isSpeaking = true;
      setVisualState('speaking', `Голос Gemini (${voice})…`, replyDisplay);
      global.AndroidVoice.speakGemini(clean, voice);
      return;
    }

    // On Web / Desktop browser: fetch /api/gemini/tts and play WAV
    isSpeaking = true;
    setVisualState('speaking', `Голос Gemini (${voice})…`, replyDisplay);
    try {
      const res = await fetch('/api/gemini/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: clean, voice }),
        signal: AbortSignal.timeout(15000)
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      if (activeAudio) {
        try { activeAudio.pause(); } catch (_) {}
      }
      activeAudio = new Audio(url);
      activeAudio.onended = () => {
        URL.revokeObjectURL(url);
        activeAudio = null;
        finishSpeakingCycle();
      };
      activeAudio.onerror = () => {
        URL.revokeObjectURL(url);
        activeAudio = null;
        finishSpeakingCycle();
      };
      await activeAudio.play();
    } catch (_) {
      finishSpeakingCycle();
    }
  }

  const STOP_PHRASES = /^(?:стоп|хватит|отмена|всё|все|достаточно|закройся|спасибо\s*всё|спасибо\s*все|не\s*надо|отбой)[.!?]*$/i;

  async function askGemini(promptText) {
    const clean = (promptText || '').trim();
    if (!clean) return;
    if (STOP_PHRASES.test(clean)) {
      isFollowUp = false;
      lastReplyText = '';
      setVisualState('idle');
      if (cfg.wakeWordEnabled) startWakeListener();
      return;
    }
    isFollowUp = false;
    setVisualState('thinking', `Вы: «${clean}»`, null);
    dock?.classList.add('active');

    history.push({ role: 'user', parts: [{ text: clean }] });
    if (history.length > 12) history = history.slice(-12);

    try {
      const res = await fetch('/api/gemini', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemPrompt: getLiveContext(),
          contents: history
        })
      });
      const data = await res.json();
      if (!data.ok) {
        lastReplyText = data.error || 'Не удалось получить ответ';
        setVisualState('speaking', 'Ошибка Gemini', lastReplyText);
        scheduleReturnToHome();
      } else {
        history.push({ role: 'model', parts: [{ text: data.reply }] });
        speakText(data.reply, data.reply);
      }
    } catch (err) {
      lastReplyText = err.message;
      setVisualState('speaking', 'Ошибка сети', err.message);
      scheduleReturnToHome();
    } finally {
      dock?.classList.remove('active');
    }
  }

  function matchWakeWord(transcript) {
    const normalized = transcript.toLowerCase().replace(/[«»"']/g, ' ').replace(/\s+/g, ' ').trim();
    for (const rx of WAKE_PATTERNS) {
      const m = normalized.match(rx);
      if (m) {
        return { matched: true, command: (m[1] || '').trim() };
      }
    }
    return { matched: false, command: '' };
  }

  function startSingleCommand(followUp = false) {
    clearResetTimer();
    isFollowUp = Boolean(followUp);
    if (hasNativeVoice()) {
      isDictating = true;
      setVisualState('listening', isFollowUp ? 'Слушаю…' : 'Говорите ваш вопрос…', isFollowUp ? lastReplyText : null);
      dock?.classList.add('active');
      if (global.AndroidVoice.startFollowUpCommand) {
        global.AndroidVoice.startFollowUpCommand(isFollowUp);
      } else {
        global.AndroidVoice.startSingleCommand();
      }
      return;
    }
    const SR = global.SpeechRecognition || global.webkitSpeechRecognition;
    if (!SR) {
      setVisualState('speaking', 'Микрофон не поддерживается в этом браузере');
      scheduleReturnToHome(4000);
      return;
    }
    stopWakeListener();
    isDictating = true;
    setVisualState('listening', isFollowUp ? 'Слушаю…' : 'Говорите ваш вопрос…', isFollowUp ? lastReplyText : null);
    dock?.classList.add('active');

    const rec = new SR();
    rec.lang = 'ru-RU';
    rec.interimResults = false;
    rec.maxAlternatives = 1;

    let speechDetected = false;
    const silenceGuard = setTimeout(() => {
      if (!speechDetected && isDictating) {
        try { rec.stop(); } catch (_) {}
      }
    }, isFollowUp ? 4200 : 6000);

    rec.onspeechstart = () => {
      speechDetected = true;
      clearTimeout(silenceGuard);
    };

    rec.onresult = (ev) => {
      clearTimeout(silenceGuard);
      const text = ev.results?.[0]?.[0]?.transcript || '';
      isDictating = false;
      dock?.classList.remove('active');
      if (text.trim()) {
        askGemini(text);
      } else {
        handleEmptyVoiceEnd();
      }
    };
    rec.onerror = () => {
      clearTimeout(silenceGuard);
      isDictating = false;
      dock?.classList.remove('active');
      handleEmptyVoiceEnd();
    };
    rec.onend = () => {
      clearTimeout(silenceGuard);
      if (isDictating) {
        isDictating = false;
        dock?.classList.remove('active');
        handleEmptyVoiceEnd();
      }
    };
    try { rec.start(); } catch (_) {}
  }

  function handleEmptyVoiceEnd() {
    isFollowUp = false;
    lastReplyText = '';
    // Like a real smart speaker: once the ~4.2s follow-up listening window passes in silence,
    // immediately collapse back to the clean home clock screen!
    setVisualState('idle');
    if (cfg.wakeWordEnabled) startWakeListener();
  }

  function stopWakeListener() {
    wakeActive = false;
    if (hasNativeVoice()) {
      global.AndroidVoice.setWakeWordEnabled(false);
    }
    if (recognition) {
      try { recognition.onend = null; recognition.stop(); } catch (_) {}
      recognition = null;
    }
    dock?.classList.remove('listening');
  }

  function startWakeListener() {
    if (isPreview || !cfg.enabled || !cfg.wakeWordEnabled || isDictating || isSpeaking) return;
    if (hasNativeVoice()) {
      wakeActive = true;
      dock?.classList.add('listening');
      if (!dock?.classList.contains('expanded') && dockSub) {
        dockSub.textContent = 'Скажите «Привет, Гемени»';
      }
      global.AndroidVoice.setWakeWordEnabled(true);
      return;
    }
    const SR = global.SpeechRecognition || global.webkitSpeechRecognition;
    if (!SR) {
      if (dockSub) dockSub.textContent = 'Нажмите, чтобы спросить';
      return;
    }
    if (wakeActive) return;

    try {
      recognition = new SR();
      recognition.lang = 'ru-RU';
      recognition.continuous = true;
      recognition.interimResults = true;
      wakeActive = true;
      dock?.classList.add('listening');
      if (dockSub) dockSub.textContent = 'Скажите «Привет, Гемени»';

      recognition.onresult = (ev) => {
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const res = ev.results[i];
          const text = res[0]?.transcript || '';
          const hit = matchWakeWord(text);
          if (hit.matched && (res.isFinal || hit.command.length > 3)) {
            stopWakeListener();
            if (hit.command) {
              askGemini(hit.command);
            } else {
              global.AlertSounds?.playSound('tactical-ping', 0.45);
              startSingleCommand(false);
            }
            return;
          }
        }
      };

      recognition.onerror = () => {
        wakeActive = false;
        dock?.classList.remove('listening');
      };

      recognition.onend = () => {
        wakeActive = false;
        dock?.classList.remove('listening');
        if (cfg.enabled && cfg.wakeWordEnabled && !isDictating && !isSpeaking) {
          setTimeout(startWakeListener, 600);
        }
      };

      recognition.start();
    } catch (_) {
      wakeActive = false;
    }
  }

  dock?.addEventListener('click', () => {
    global.AlertSounds?.unlock();
    if (hasNativeLiveEngine()) {
      global.AndroidVoice.toggleLiveSession();
      return;
    }
    if (activeAudio) {
      try { activeAudio.pause(); } catch (_) {}
      activeAudio = null;
      isSpeaking = false;
    }
    if (isSpeaking && hasNativeVoice()) {
      global.AndroidVoice.stopSpeaking();
      isSpeaking = false;
    }
    startSingleCommand(false);
  });

  function updateConfig(newGeminiCfg) {
    cfg = { ...cfg, ...(newGeminiCfg || {}) };
    if (dock) dock.hidden = !cfg.enabled;
    if (!cfg.enabled || !cfg.wakeWordEnabled) {
      stopWakeListener();
      if (!dock?.classList.contains('expanded') && dockSub) {
        dockSub.textContent = 'Нажмите, чтобы поговорить';
      }
    } else {
      startWakeListener();
    }
  }

  global.GeminiAssistant = {
    updateConfig,
    getLiveContext,
    onLiveState(mode, subtitle, replyText) {
      isFollowUp = (mode === 'listening' && Boolean(replyText));
      setVisualState(mode, subtitle || '', replyText || null);
      if (mode === 'idle' && cfg.wakeWordEnabled) {
        dock?.classList.add('listening');
      }
    },
    onNativeWakeWord(cmd) {
      clearResetTimer();
      if (cmd && cmd.trim()) {
        askGemini(cmd);
      } else {
        // Android SpeechRecognizer plays its own listening chime; don't overlap a second WebAudio tone!
        if (!hasNativeVoice()) {
          global.AlertSounds?.playSound('tactical-ping', 0.45);
        }
        startSingleCommand(false);
      }
    },
    onNativeCommand(text) {
      isDictating = false;
      dock?.classList.remove('active');
      if (text && text.trim()) {
        askGemini(text);
      } else {
        handleEmptyVoiceEnd();
      }
    },
    onNativeSpeakDone() {
      finishSpeakingCycle();
    }
  };
})(window);
