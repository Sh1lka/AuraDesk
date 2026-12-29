(function (global) {
  const WAKE_PATTERNS = [
    /(?:^|\s)(?:привет|эй|слушай|окей|ок)\s+(?:гемени|джемини|жемини|гемини|gemini)(?:[\s,.:!?]+(.*))?$/i,
    /(?:^|\s)(?:гемени|джемини|жемини|гемини|gemini)\s+(?:привет|слушай)(?:[\s,.:!?]+(.*))?$/i
  ];

  let cfg = {
    enabled: true,
    wakeWordEnabled: true,
    speakReplies: true,
    model: 'gemini-2.5-flash'
  };

  let history = [];
  let recognition = null;
  let wakeActive = false;
  let isDictating = false;
  let isSpeaking = false;
  let isPreview = new URLSearchParams(location.search).get('preview') === '1';

  const dock = document.getElementById('geminiDock');
  const dockIcon = document.getElementById('geminiDockIcon');
  const dockSub = document.getElementById('geminiDockSub');
  const overlay = document.getElementById('geminiOverlay');
  const modal = document.getElementById('geminiModal');
  const voiceViz = document.getElementById('geminiVoiceViz');
  const modalIcon = document.getElementById('geminiModalIcon');
  const voiceState = document.getElementById('geminiVoiceState');
  const messagesEl = document.getElementById('geminiMessages');
  const textInput = document.getElementById('geminiTextInput');
  const sendBtn = document.getElementById('geminiSendBtn');
  const micBtn = document.getElementById('geminiMicBtn');
  const closeBtn = document.getElementById('geminiCloseBtn');

  if (dockIcon && global.WeatherIcons) dockIcon.innerHTML = WeatherIcons.getGeminiSparkleSvg();
  if (modalIcon && global.WeatherIcons) modalIcon.innerHTML = WeatherIcons.getGeminiSparkleSvg();

  function setVisualState(mode) {
    if (!modal || !voiceViz) return;
    modal.classList.remove('state-listening', 'state-speaking');
    if (mode === 'listening') {
      modal.classList.add('state-listening');
      voiceViz.hidden = false;
    } else if (mode === 'speaking' || mode === 'thinking') {
      modal.classList.add('state-speaking');
      voiceViz.hidden = false;
    } else {
      voiceViz.hidden = true;
    }
  }

  function getLiveContext() {
    const now = new Date().toLocaleString('ru-RU');
    const indoor = document.getElementById('indoorTemp')?.textContent || '--';
    const indoorMeta = document.getElementById('indoorMeta')?.textContent || '';
    const city = document.getElementById('cityLabel')?.textContent || '';
    const outdoor = document.getElementById('outdoorTemp')?.textContent || '--';
    const weatherBadge = document.getElementById('weatherBadge')?.textContent || '';
    const uav = document.getElementById('uavDist')?.textContent || '';
    const missile = document.getElementById('missileDist')?.textContent || '';
    return [
      `Ты — умный голосовой ассистент Gemini на настольных часах Xiaomi Mi 9 Lite.`,
      `Отвечай кратко, по-русски и по делу (удобно для озвучивания вслух).`,
      `Текущие данные виджета (${now}):`,
      `- Дома: ${indoor} (${indoorMeta})`,
      `- На улице (${city}): ${outdoor}, ${weatherBadge}`,
      `- Радар угроз: БПЛА — ${uav}, Ракетная — ${missile}`
    ].join('\n');
  }

  function addMessage(role, text) {
    if (!messagesEl) return;
    const div = document.createElement('div');
    div.className = `g-msg ${role}`;
    div.textContent = text;
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function speakText(text) {
    if (!cfg.speakReplies || !('speechSynthesis' in global)) return;
    try {
      global.speechSynthesis.cancel();
      const clean = text.replace(/[*_`#]/g, '').trim();
      const utt = new SpeechSynthesisUtterance(clean);
      utt.lang = 'ru-RU';
      utt.rate = 1.04;
      isSpeaking = true;
      setVisualState('speaking');
      if (voiceState) voiceState.textContent = 'Отвечаю…';
      utt.onend = () => {
        isSpeaking = false;
        setVisualState('idle');
        if (voiceState) voiceState.textContent = 'Готов';
        if (cfg.wakeWordEnabled && !isDictating) startWakeListener();
      };
      utt.onerror = () => { isSpeaking = false; setVisualState('idle'); };
      global.speechSynthesis.speak(utt);
    } catch (_) {
      isSpeaking = false;
    }
  }

  async function askGemini(promptText) {
    const clean = (promptText || '').trim();
    if (!clean) return;
    openOverlay();
    addMessage('user', clean);
    setVisualState('thinking');
    if (voiceState) voiceState.textContent = 'Думаю…';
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
        addMessage('model', 'Ошибка: ' + (data.error || 'Не удалось получить ответ'));
        setVisualState('idle');
        if (voiceState) voiceState.textContent = 'Ошибка';
      } else {
        history.push({ role: 'model', parts: [{ text: data.reply }] });
        addMessage('model', data.reply);
        if (cfg.speakReplies && 'speechSynthesis' in global) {
          speakText(data.reply);
        } else {
          setVisualState('idle');
          if (voiceState) voiceState.textContent = 'Готов';
        }
      }
    } catch (err) {
      addMessage('model', 'Ошибка сети: ' + err.message);
      setVisualState('idle');
      if (voiceState) voiceState.textContent = 'Ошибка';
    } finally {
      dock?.classList.remove('active');
    }
  }

  function openOverlay() {
    if (!overlay) return;
    overlay.hidden = false;
  }

  function closeOverlay() {
    if (!overlay) return;
    overlay.hidden = true;
    isDictating = false;
    if (cfg.wakeWordEnabled) startWakeListener();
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

  function startSingleCommand() {
    const SR = global.SpeechRecognition || global.webkitSpeechRecognition;
    if (!SR) {
      openOverlay();
      if (voiceState) voiceState.textContent = 'Микрофон не поддерживается';
      return;
    }
    stopWakeListener();
    isDictating = true;
    openOverlay();
    setVisualState('listening');
    if (voiceState) voiceState.textContent = 'Слушаю вопрос…';
    dock?.classList.add('active');

    const rec = new SR();
    rec.lang = 'ru-RU';
    rec.interimResults = false;
    rec.maxAlternatives = 1;

    rec.onresult = (ev) => {
      const text = ev.results?.[0]?.[0]?.transcript || '';
      isDictating = false;
      dock?.classList.remove('active');
      if (text.trim()) {
        askGemini(text);
      } else if (cfg.wakeWordEnabled) {
        startWakeListener();
      }
    };
    rec.onerror = () => {
      isDictating = false;
      setVisualState('idle');
      dock?.classList.remove('active');
      if (voiceState) voiceState.textContent = 'Готов';
      if (cfg.wakeWordEnabled) startWakeListener();
    };
    rec.onend = () => {
      if (isDictating) {
        isDictating = false;
        setVisualState('idle');
        dock?.classList.remove('active');
        if (voiceState) voiceState.textContent = 'Готов';
        if (cfg.wakeWordEnabled) startWakeListener();
      }
    };
    try { rec.start(); } catch (_) {}
  }

  function stopWakeListener() {
    wakeActive = false;
    if (recognition) {
      try { recognition.onend = null; recognition.stop(); } catch (_) {}
      recognition = null;
    }
    dock?.classList.remove('listening');
  }

  function startWakeListener() {
    if (isPreview || !cfg.enabled || !cfg.wakeWordEnabled || isDictating || isSpeaking) return;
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
          if (hit.matched) {
            if (res.isFinal || hit.command.length > 3) {
              stopWakeListener();
              if (hit.command) {
                askGemini(hit.command);
              } else {
                global.AlertSounds?.playSound('tactical-ping', 0.45);
                startSingleCommand();
              }
              return;
            }
          }
        }
      };

      recognition.onerror = (ev) => {
        wakeActive = false;
        dock?.classList.remove('listening');
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          if (dockSub) dockSub.textContent = 'Нет доступа к микрофону (нажмите)';
        }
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
    if (overlay && !overlay.hidden) {
      closeOverlay();
    } else {
      startSingleCommand();
    }
  });
  micBtn?.addEventListener('click', startSingleCommand);
  closeBtn?.addEventListener('click', closeOverlay);
  sendBtn?.addEventListener('click', () => {
    const v = textInput.value.trim();
    if (v) {
      textInput.value = '';
      askGemini(v);
    }
  });
  textInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') sendBtn.click();
  });

  function updateConfig(newGeminiCfg) {
    cfg = { ...cfg, ...(newGeminiCfg || {}) };
    if (dock) dock.hidden = !cfg.enabled;
    if (!cfg.enabled || !cfg.wakeWordEnabled) {
      stopWakeListener();
      if (dockSub) dockSub.textContent = 'Нажмите, чтобы поговорить';
    } else {
      startWakeListener();
    }
  }

  global.GeminiAssistant = { updateConfig };
})(window);
