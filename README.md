# AuraDesk

**Умные AMOLED-часы, климат Tuya, радар угроз и голосовой ассистент Gemini из старого смартфона**  
**Smart AMOLED Desk Clock, Tuya Climate, Threat Radar & Gemini Voice Assistant**

[🇷🇺 Русский](#русский) | [🇬🇧 English](#english)

---

![AuraDesk Landscape](screenshots/widget-landscape.png)

<p align="center">
  <img src="screenshots/widget-portrait.png" alt="AuraDesk Portrait" width="340" />
</p>

![AuraDesk Settings Studio](screenshots/settings-studio.png)

---

<a name="русский"></a>
## 🇷🇺 Русский

**AuraDesk** превращает старый смартфон (например, Xiaomi Mi 9 Lite с AMOLED-экраном) в настольные часы и умную панель с веб-студией настройки. Работает без установки сторонних программ на ПК — достаточно встроенного PowerShell.

### Основные возможности
- **AMOLED-часы и защита экрана:**
  - 4 макета (`Горизонтальный`, `Вертикальный`, `Минимал`, `Ночной Ambient`), выбор шрифтов, масштаба и 5 цветовых тем (`AMOLED`, `Сияние`, `Янтарь`, `Неон`, `Стекло`).
  - Защита от выгорания OLED (периодический микро-сдвиг пикселей), Wake Lock (экран не гаснет) и ночное затемнение по расписанию.
- **Анимированная погода (Open-Meteo):**
  - Красивые анимированные SVG-иконки (солнце, луна и звёзды, облака, дождь, снег, гроза, туман) + прогноз на 3 дня.
  - Автоподстановка города по мере ввода, определение местоположения по GPS/IP.
- **Температура и влажность в комнате (Tuya / HTTP):**
  - **Tuya Sharing (по QR-коду):** вход без поиска ключей — достаточно ввести User Code и отсканировать QR-код в приложении Smart Life / Tuya Smart.
  - **Tuya Локальный (порт 6668):** прямой опрос устройства по AES-128-ECB (`Device ID` + `Local Key`).
  - **HTTP JSON:** поддержка любых локальных HTTP-датчиков, калибровка `±°C` и демо-режим.
- **Радар угроз БПЛА и ракетной опасности (`radar-russia.ru`):**
  - Анимированные иконки БПЛА и ракетной опасности с расчётом расстояния в **км** от вашего города.
  - Собственный интерактивный тултип (при наведении или нажатии) со списком ближайших регионов и описанием.
  - Серьёзные звуковые оповещения (Сирена ГО, Тактический радар, EAS, Клаксон, Ревун, СПО) с отдельным выбором звука для БПЛА и ракет.
- **Голосовой ассистент Gemini:**
  - Фирменная кнопка Gemini и оригинальная Google-анимация при прослушивании и ответе.
  - Голосовая активация по фразе **«Привет, Гемени»** / **«Гемени, привет»** и озвучивание ответов.
  - Gemini автоматически знает текущую температуру дома, погоду и статус угроз.
  - Выбор и обновление списка моделей прямо в настройках (с подсказками по скорости и бесплатным/платным тарифам).
- **Проверка обновлений и адрес веб-панели:**
  - В шапке студии настроек отображается **прямой сетевой адрес веб-панели** (`http://<IP>:8787/settings.html`) с кнопкой копирования — удобно при размещении панели на самом смартфоне.
  - Встроенная кнопка **«🔄 Обновления»** и визуальный индикатор новой версии на GitHub.

### Быстрый старт
1. Скопируйте `config.example.json` в `config.json` (или просто запустите сервер — он создаст файл автоматически).
2. Запустите `start.bat` (для доступа со смартфона по Wi-Fi запустите от имени администратора).
3. Откройте:
   - Виджет: `http://localhost:8787/`
   - Студию настроек: `http://localhost:8787/settings.html`

---

<a name="english"></a>
## 🇬🇧 English

**AuraDesk** turns an old smartphone (such as a Xiaomi Mi 9 Lite with an AMOLED display) into a smart desk clock, indoor climate monitor, threat radar, and voice assistant — complete with a live web-based Settings Studio. Runs on Windows using built-in PowerShell with zero external dependencies.

### Key Features
- **AMOLED Clock & Burn-in Protection:**
  - 4 layouts (`Landscape`, `Portrait`, `Minimal`, `Ambient Night`), custom fonts, scaling, and 5 theme presets (`AMOLED`, `Aurora`, `Amber`, `Neon`, `Glass`).
  - Periodic pixel-shift OLED burn-in protection, Screen Wake Lock, and scheduled night dimming.
- **Animated Weather (Open-Meteo):**
  - Handcrafted animated SVG weather icons + 3-day forecast.
  - Live city autocomplete as you type and geolocation support.
- **Indoor Climate Sensor (Tuya / HTTP):**
  - **Tuya Sharing (QR Login):** scan a QR code with Smart Life / Tuya Smart without manually extracting local keys.
  - **Tuya Local (port 6668):** direct AES-128-ECB local polling (`Device ID` + `Local Key`).
  - **HTTP JSON:** generic local HTTP sensor support with temperature offset calibration.
- **UAV & Missile Threat Radar (`radar-russia.ru`):**
  - Animated UAV and missile icons with Haversine distance calculation in **km** from your city.
  - Custom glassmorphic tooltip on hover/tap showing nearest active regions and details.
  - Configurable Web Audio alert sounds (Air-Raid Siren, Tactical Ping, EAS Tone, Klaxon, Industrial Horn, RWR).
- **Gemini Voice Assistant:**
  - Google-style Gemini sparkle button and authentic listening/speaking animations.
  - Hands-free wake-word activation (*"Привет, Гемени"* / *"Гемени, привет"*) with spoken replies and live widget telemetry context.
  - Dynamic model switcher in Settings with recommendations and free/paid tier hints.
- **GitHub Update Checker & Web Panel Address:**
  - Displays the live **Settings Web Panel URL** (`http://<IP>:8787/settings.html`) with a one-click Copy button right in Settings (ideal when hosted directly on the smartphone).
  - Built-in **Check Updates** button and visual new-version badge in the Settings Studio header.

### Quick Start
1. Run `start.bat` (run as Administrator to listen on your LAN IP for smartphone access).
2. Open:
   - Widget: `http://localhost:8787/`
   - Settings Studio: `http://localhost:8787/settings.html`
