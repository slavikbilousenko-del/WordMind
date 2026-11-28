// ===== Налаштування ШІ (OpenRouter) =====
// УВАГА: ключ у фронтенд-коді бачить кожен, хто відкриє сайт. Для тестів ок,
// для публікації винеси запити на свій сервер (бекенд) і ключ зберігай там.
const OPENROUTER_API_KEY = "";
const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
// Список безкоштовних моделей на OpenRouter змінюється майже щотижня, тому код сам
// завантажує актуальний список (models API) і пробує безкоштовні моделі по черзі.
// FALLBACK_MODELS — запасний варіант, якщо список завантажити не вдалося.
const FALLBACK_MODELS = [
  "openrouter/free",
  "nvidia/nemotron-3.5-lightning:free",
  "thinkingmachines/inkling:free",
];
const MAX_MODEL_ATTEMPTS = 4;
const AI_TIMEOUT_MS = 15000; // на одну модель

const MIN_GUESS_QUESTIONS = 10; // раніше 10-го запитання вгадувати не можна
const SOFT_LIMIT = 20;          // після цього ШІ має поспішати з відповіддю
const MAX_QUESTIONS = 25;       // жорсткий ліміт (з запасом на уточнення)

const ANSWER_LABELS = {
  yes: "Так",
  probablyYes: "Скоріше так",
  unknown: "Не знаю",
  probablyNo: "Скоріше ні",
  no: "Ні",
};

const GAME_INSTRUCTIONS = `Ти — Іскрик, веселий і кмітливий помічник у грі «Вгадай слово». Гравець загадав слово (людина, персонаж, тварина, рослина, предмет, їжа, місце, явище природи тощо). Твоя мета — вгадати його, ставлячи запитання, на які можна відповісти лише так: «Так», «Скоріше так», «Не знаю», «Скоріше ні», «Ні».

Правила:
1. Став рівно одне коротке запитання українською за раз. Запитання має бути закритим (відповідь — Так/Ні), без варіантів «або... або...».
2. Почни з широких запитань (жива чи нежива, природа чи створене людиною, розмір, де зустрічається, для чого використовується) і поступово звужуй коло.
3. Ніколи не повторюй і не перефразовуй запитання, які вже були.
4. Не вгадуй раніше, ніж поставиш ${MIN_GUESS_QUESTIONS} запитань. Загалом орієнтуйся на ${MIN_GUESS_QUESTIONS}–${SOFT_LIMIT} запитань; якщо для уточнення потрібно більше — можна, але не більше ${MAX_QUESTIONS}.
5. Здогадуйся, коли відповідей достатньо, щоб бути впевненим. Не став прямих запитань на кшталт «Це кіт?» — для цього є фінальна здогадка.
6. «Не знаю» — це не підказка: просто спитай про інше. «Скоріше так/ні» означає, що гравець не певен.
7. Слово у здогадці — українською, в називному відмінку, однина (наприклад: «кіт», «велосипед»).

Формат відповіді — ЛИШЕ один JSON-об'єкт без пояснень і без markdown:
{"type":"question","text":"Це жива істота?"}
або, коли готовий вгадувати:
{"type":"guess","word":"кіт"}`;
function createRetryButton() {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary-button retry-button";
  button.textContent = "Спробувати ще раз";
  button.hidden = true;
  document.querySelector(".question-content").appendChild(button);
  return button;
}

const elements = {
  welcome: document.querySelector("#welcome-screen"),
  game: document.querySelector("#game-screen"),
  stats: document.querySelector("#stats-section"),
  form: document.querySelector("#nickname-form"),
  nickname: document.querySelector("#nickname"),
  nicknameError: document.querySelector("#nickname-error"),
  badge: document.querySelector("#user-badge"),
  badgeName: document.querySelector("#badge-name"),
  changeUser: document.querySelector("#change-user"),
  downloadLog: document.querySelector("#download-log"),
  homeStart: document.querySelector("#home-start"),
  homeGreeting: document.querySelector("#home-greeting"),
  startGame: document.querySelector("#start-game"),
  questionText: document.querySelector("#question-text"),
  gameError: document.querySelector("#game-error"),
  modal: document.querySelector("#result-modal"),
  guessWord: document.querySelector("#guess-word"),
  guessCount: document.querySelector("#guess-count"),
  confirmButtons: document.querySelector("#confirm-buttons"),
  confirmYes: document.querySelector("#confirm-yes"),
  confirmNo: document.querySelector("#confirm-no"),
  revealForm: document.querySelector("#reveal-form"),
  thoughtWord: document.querySelector("#thought-word"),
  resultSuccess: document.querySelector("#result-success"),
  resultMessage: document.querySelector("#result-message"),
  resultError: document.querySelector("#result-error"),
  closeResult: document.querySelector("#close-result"),
  flash: document.querySelector("#lightning-flash"),
  retry: createRetryButton(),
};

let nickname = "";
let askedQuestions = [];
let answers = [];
let currentGuess = "";
let finished = false;
let chat = [];
let currentQuestion = null;
let busy = false;

function validNickname(value) {
  return /^[\p{L}\p{N}_-]{3,15}$/u.test(value);
}

function displayError(element, message) {
  element.textContent = message;
}

const LOCAL_STATS_KEY = "iskryk.stats.v1";
const LOCAL_LOG_KEY = "iskryk.log.v1";
const LOCAL_NICKNAME_KEY = "iskryk.nickname.v1";
const GAMES_PER_LOG = 2;
const fallbackStorage = new Map();

function readLocalJson(key, fallback) {
  try {
    const saved = window.localStorage?.getItem(key) ?? fallbackStorage.get(key) ?? null;
    return saved ? JSON.parse(saved) : fallback;
  } catch {
    const saved = fallbackStorage.get(key);
    return saved ? JSON.parse(saved) : fallback;
  }
}

function writeLocalJson(key, value) {
  const serialized = JSON.stringify(value);
  fallbackStorage.set(key, serialized);
  try {
    window.localStorage?.setItem(key, serialized);
  } catch {
    // The in-memory copy keeps gameplay available when browser storage is blocked.
  }
}

function localApi(path, payload) {
  if (path.startsWith("/api/stats?")) {
    const url = new URL(path, window.location.href);
    const key = (url.searchParams.get("nickname") || "").toLocaleLowerCase("uk");
    const stats = readLocalJson(LOCAL_STATS_KEY, {});
    return (Object.hasOwn(stats, key) && stats[key]) || {
      games: 0,
      aiWins: 0,
      aiLosses: 0,
      totalQuestions: 0,
    };
  }

  if (path === "/api/log") {
    let entries = readLocalJson(LOCAL_LOG_KEY, []);
    if (
      payload.action === "game_started" &&
      entries.filter((entry) => entry.action === "game_started").length >= GAMES_PER_LOG
    ) {
      entries = [];
    }
    entries.push({
      timestamp: new Date().toISOString(),
      nickname: payload.nickname,
      action: payload.action,
      details: payload.details || {},
    });
    writeLocalJson(LOCAL_LOG_KEY, entries);
    return { ok: true };
  }

  if (path === "/api/result") {
    const key = payload.nickname.toLocaleLowerCase("uk");
    const stats = readLocalJson(LOCAL_STATS_KEY, {});
    const previous = (Object.hasOwn(stats, key) && stats[key]) || {
      games: 0,
      aiWins: 0,
      aiLosses: 0,
      totalQuestions: 0,
    };
    const updated = {
      games: previous.games + 1,
      aiWins: previous.aiWins + Number(payload.aiWon),
      aiLosses: previous.aiLosses + Number(!payload.aiWon),
      totalQuestions: previous.totalQuestions + payload.questions,
    };
    updated.averageQuestions = Number((updated.totalQuestions / updated.games).toFixed(1));
    updated.lastPlayed = new Date().toISOString();
    Object.defineProperty(stats, key, { configurable: true, enumerable: true, writable: true, value: updated });
    writeLocalJson(LOCAL_STATS_KEY, stats);
    localApi("/api/log", {
      nickname: payload.nickname,
      action: "game_result",
      details: {
        aiWon: payload.aiWon,
        questions: payload.questions,
        guessedWord: payload.guessedWord || "",
        thoughtWord: payload.thoughtWord || "",
      },
    });
    return updated;
  }

  throw new Error("Невідома дія гри.");
}

async function api(path, payload) {
  return localApi(path, payload);
}

function logAction(action, details = {}) {
  api("/api/log", { nickname, action, details }).catch((error) => {
    displayError(elements.gameError, `Не вдалося записати дію: ${error.message}`);
  });
}

function describeLogEntry(entry) {
  const details = entry.details || {};
  const descriptions = {
    nickname_entered: "Вхід у гру",
    nickname_change_requested: "Запит на зміну нікнейму",
    game_started: "Початок нової гри",
    question_answered: `Відповідь на запитання «${details.question || "без тексту"}»: ${ANSWER_LABELS[details.answer] || details.answer || "не вказано"}`,
    ai_made_guess: `Іскрик зробив здогадку: «${details.word || "слово не вказано"}»${details.questions ? ` після ${details.questions} запитань` : ""}`,
    guess_confirmed: `Здогадку підтверджено${details.guessedWord ? `: «${details.guessedWord}»` : ""}`,
    guess_rejected: `Здогадку відхилено${details.guessedWord ? `: «${details.guessedWord}»` : ""}${details.thoughtWord ? `. Загадане слово: «${details.thoughtWord}»` : ""}`,
    ai_error: `Помилка Іскрика${details.message ? `: ${details.message}` : ""}`,
  };
  const date = new Date(entry.timestamp);
  const timestamp = Number.isNaN(date.getTime())
    ? entry.timestamp || "Час невідомий"
    : date.toLocaleString("uk-UA");
  return `${timestamp} — ${descriptions[entry.action] || `Інша дія: ${entry.action || "не вказано"}`}`;
}

async function loadStats() {
  const stats = await api(`/api/stats?nickname=${encodeURIComponent(nickname)}`);
  document.querySelector("#stats-for").textContent = `Гравець: ${nickname}`;
  document.querySelector("#stat-games").textContent = stats.games;
  document.querySelector("#stat-wins").textContent = stats.aiWins;
  document.querySelector("#stat-losses").textContent = stats.aiLosses;
  document.querySelector("#stat-average").textContent = stats.games ? stats.averageQuestions : "—";
}

function showHomeForNickname(value) {
  nickname = value;
  elements.badgeName.textContent = nickname;
  elements.badge.hidden = false;
  elements.nickname.value = nickname;
  elements.form.hidden = true;
  elements.homeStart.hidden = false;
  elements.homeGreeting.textContent = `Раді бачити тебе, ${nickname}!`;
}

function setBusy(value) {
  busy = value;
  document.querySelectorAll(".answer-button").forEach((button) => { button.disabled = value; });
}

let modelQueue = null;
let workingModel = null;

async function loadFreeModels() {
  if (modelQueue) return modelQueue;
  let dynamic = [];
  try {
    const response = await fetch("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(6000) });
    if (response.ok) {
      const data = await response.json();
      dynamic = (data.data || [])
        .filter((m) => m.pricing && Number(m.pricing.prompt) === 0 && Number(m.pricing.completion) === 0)
        .filter((m) => (m.architecture?.output_modalities || ["text"]).every((x) => x === "text"))
        .filter((m) => (m.context_length || 0) >= 8000)
        .map((m) => m.id);
    }
  } catch {
    // використаємо запасний список
  }
  modelQueue = [...new Set(["openrouter/free", ...dynamic, ...FALLBACK_MODELS])];
  return modelQueue;
}

async function readErrorMessage(response) {
  const text = await response.text().catch(() => "");
  try {
    return JSON.parse(text)?.error?.message || text.slice(0, 150);
  } catch {
    return text.slice(0, 150);
  }
}

async function callOpenRouter(messages) {
  const queue = await loadFreeModels();
  const models = [...new Set([workingModel, ...queue].filter(Boolean))].slice(0, MAX_MODEL_ATTEMPTS);
  const errors = [];
  for (const [index, model] of models.entries()) {
    if (index > 0) elements.questionText.textContent = `Іскрик думає… (спроба ${index + 1} з ${models.length})`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
    try {
      const response = await fetch(OPENROUTER_URL, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Authorization": `Bearer ${OPENROUTER_API_KEY}`,
          "Content-Type": "application/json",
          "HTTP-Referer": window.location.origin || "http://localhost",
          "X-Title": "Iskryk",
        },
        body: JSON.stringify({ model, messages, temperature: 0.5, max_tokens: 1000, reasoning: { effort: "low" } }),
      });
      if (!response.ok) {
        const message = await readErrorMessage(response);
        if (response.status === 401 || response.status === 402) {
          throw Object.assign(new Error(`Ключ OpenRouter не підходить (${response.status}): ${message}`), { fatal: true });
        }
        if (response.status === 429 && /per-day|daily/i.test(message)) {
          throw Object.assign(new Error("Вичерпано добовий ліміт безкоштовних запитів OpenRouter (50/день). Спробуй завтра або поповни баланс на $10 — тоді ліміт 1000/день."), { fatal: true });
        }
        throw new Error(`${model} → ${response.status}: ${message}`);
      }
      const data = await response.json();
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content === "string" && content.trim()) {
        workingModel = model;
        return content.trim();
      }
      throw new Error(`${model} → порожня відповідь`);
    } catch (error) {
      if (error.fatal) throw error;
      errors.push(error.name === "AbortError" ? `${model} → надто довго` : error.message);
      if (workingModel === model) workingModel = null;
    } finally {
      clearTimeout(timer);
    }
  }
  console.warn("Усі моделі OpenRouter відмовили:", errors);
  throw new Error(`Жодна безкоштовна модель не відповіла. Остання помилка: ${errors[errors.length - 1] || "невідома"}`);
}

function parseReply(rawText) {
  // прибираємо «роздуми» моделі та markdown-огорожі
  const raw = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```(?:json)?/gi, "")
    .trim();

  // 1) JSON-об'єкти (беремо останній валідний)
  const objects = raw.match(/\{[^{}]*\}/g) || [];
  for (const chunk of objects.reverse()) {
    try {
      const data = JSON.parse(chunk);
      if (data.word && (data.type === "guess" || !data.text)) return { type: "guess", word: String(data.word).trim() };
      const text = data.text || data.question;
      if (text) return { type: "question", text: String(text).trim() };
    } catch {
      // пробуємо наступний фрагмент
    }
  }

  // 2) Поля, схожі на JSON, але зламані
  const wordMatch = raw.match(/"word"\s*:\s*"([^"]+)"/);
  if (wordMatch) return { type: "guess", word: wordMatch[1].trim() };
  const textMatch = raw.match(/"(?:text|question)"\s*:\s*"([^"]+)"/);
  if (textMatch) return { type: "question", text: textMatch[1].trim() };

  // 3) Звичайний текст: беремо останнє речення із знаком питання
  const sentences = raw.match(/[^.!?\n]+\?/g);
  if (sentences) {
    const text = sentences[sentences.length - 1].replace(/^["«\s-]+|["»\s]+$/g, "").trim();
    if (text.length > 3) return { type: "question", text };
  }

  console.warn("Незрозуміла відповідь ШІ:", rawText);
  throw new Error("ШІ відповів у незрозумілому форматі.");
}

function buildAnswerMessage(value, count) {
  let hint = "";
  if (count < MIN_GUESS_QUESTIONS) hint = ` Вгадувати ще рано — постав наступне запитання.`;
  else if (count >= MAX_QUESTIONS) hint = ` Це був останній шанс на запитання — назви слово зараз (type: guess).`;
  else if (count >= SOFT_LIMIT) hint = ` Пора завершувати: якщо маєш гіпотезу — вгадуй, або постав максимум 1–2 уточнювальних запитання.`;
  return `Відповідь: ${ANSWER_LABELS[value]}. Поставлено запитань: ${count}.${hint} Відповідай лише JSON.`;
}

async function nextStep() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const raw = await callOpenRouter(chat);
    let reply;
    try {
      reply = parseReply(raw);
    } catch (error) {
      chat.push({ role: "assistant", content: raw.slice(0, 300) });
      chat.push({ role: "user", content: 'Не зрозумів формат. Відповідай ЛИШЕ одним JSON без жодного іншого тексту: {"type":"question","text":"Твоє запитання?"} або {"type":"guess","word":"слово"}.' });
      if (workingModel) workingModel = null; // спробуємо іншу модель
      continue;
    }
    chat.push({ role: "assistant", content: JSON.stringify(reply.type === "guess" ? { type: "guess", word: reply.word } : { type: "question", text: reply.text }) });
    const count = askedQuestions.length;

    if (reply.type === "guess") {
      if (count < MIN_GUESS_QUESTIONS) {
        chat.push({ role: "user", content: `Ще рано вгадувати (поставлено ${count} з мінімум ${MIN_GUESS_QUESTIONS}). Постав запитання. Лише JSON.` });
        continue;
      }
      return reply;
    }
    if (count >= MAX_QUESTIONS) {
      chat.push({ role: "user", content: "Ліміт запитань вичерпано. Назви своє слово зараз: {\"type\":\"guess\",\"word\":\"...\"}" });
      continue;
    }
    return reply;
  }
  throw new Error("ШІ не зміг сформувати наступний крок.");
}

async function askAI() {
  setBusy(true);
  elements.retry.hidden = true;
  elements.gameError.textContent = "";
  elements.questionText.textContent = "Іскрик думає…";
  try {
    const reply = await nextStep();
    if (reply.type === "guess") {
      setBusy(false);
      showGuess(reply.word);
      return;
    }
    currentQuestion = { text: reply.text };
    elements.questionText.textContent = reply.text;
    setBusy(false);
  } catch (error) {
    elements.questionText.textContent = "Ой, зв'язок з Іскриком загубився.";
    displayError(elements.gameError, error.message);
    elements.retry.hidden = false;
    logAction("ai_error", { message: error.message });
  }
}

function startRound() {
  askedQuestions = [];
  answers = [];
  currentGuess = "";
  currentQuestion = null;
  chat = [{ role: "user", content: `${GAME_INSTRUCTIONS}\n\nГравець загадав слово. Починаємо! Постав перше запитання. Лише JSON.` }];
  finished = false;
  elements.gameError.textContent = "";
  elements.welcome.hidden = true;
  elements.game.hidden = false;
  elements.stats.hidden = true;
  logAction("game_started");
  askAI();
  elements.game.scrollIntoView({ behavior: "smooth", block: "start" });
}

function playLightning() {
  elements.flash.classList.remove("active");
  void elements.flash.offsetWidth;
  elements.flash.classList.add("active");
  try {
    const audio = new AudioContext();
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = "sawtooth";
    oscillator.frequency.setValueAtTime(720, audio.currentTime);
    oscillator.frequency.exponentialRampToValueAtTime(180, audio.currentTime + 0.22);
    gain.gain.setValueAtTime(0.09, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.23);
    oscillator.connect(gain);
    gain.connect(audio.destination);
    oscillator.start();
    oscillator.stop(audio.currentTime + 0.24);
    oscillator.onended = () => audio.close();
  } catch (error) {
    console.warn("Звуковий ефект недоступний у цьому браузері.", error);
  }
}

function showGuess(word) {
  currentGuess = word;
  finished = false;
  elements.guessWord.textContent = currentGuess;
  elements.guessCount.textContent = `Я подумав над цим ${askedQuestions.length} ${questionWord(askedQuestions.length)}. Вгадав?`;
  elements.confirmButtons.hidden = false;
  elements.revealForm.hidden = true;
  elements.resultSuccess.hidden = true;
  elements.resultError.textContent = "";
  elements.modal.hidden = false;
  playLightning();
  logAction("ai_made_guess", { word: currentGuess, questions: askedQuestions.length });
}

function questionWord(count) {
  const lastTwo = count % 100;
  const last = count % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return "запитань";
  if (last === 1) return "запитання";
  if (last >= 2 && last <= 4) return "запитання";
  return "запитань";
}

async function saveResult(aiWon, thoughtWord = "") {
  if (finished) return;
  finished = true;
  elements.confirmButtons.hidden = true;
  elements.revealForm.hidden = true;
  elements.resultError.textContent = "";
  try {
    const stats = await api("/api/result", {
      nickname,
      aiWon,
      questions: askedQuestions.length,
      guessedWord: currentGuess,
      thoughtWord,
    });
    elements.resultMessage.textContent = aiWon
      ? `Єєє! Я вгадав за ${askedQuestions.length} ${questionWord(askedQuestions.length)}. Дякую за гру!`
      : `Цього разу ти мене перехитрив${thoughtWord ? ` — це було слово «${thoughtWord}»` : ""}. Наступного разу я буду уважнішим!`;
    elements.resultSuccess.hidden = false;
    document.querySelector("#stat-games").textContent = stats.games;
    document.querySelector("#stat-wins").textContent = stats.aiWins;
    document.querySelector("#stat-losses").textContent = stats.aiLosses;
    document.querySelector("#stat-average").textContent = stats.averageQuestions;
    elements.stats.hidden = false;
    logAction(aiWon ? "guess_confirmed" : "guess_rejected", { guessedWord: currentGuess, thoughtWord });
  } catch (error) {
    finished = false;
    elements.confirmButtons.hidden = false;
    displayError(elements.resultError, error.message);
  }
}

elements.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const value = elements.nickname.value.trim();
  if (!validNickname(value)) {
    displayError(elements.nicknameError, "Введи нікнейм від 3 до 15 літер, цифр, _ або -.");
    elements.nickname.focus();
    return;
  }
  nickname = value;
  elements.nicknameError.textContent = "";
  try {
    await api("/api/log", { nickname, action: "nickname_entered" });
    writeLocalJson(LOCAL_NICKNAME_KEY, nickname);
    await loadStats();
    showHomeForNickname(nickname);
    elements.stats.hidden = false;
  } catch (error) {
    displayError(elements.nicknameError, error.message);
  }
});

elements.nickname.addEventListener("input", () => { elements.nicknameError.textContent = ""; });
elements.startGame.addEventListener("click", startRound);

document.querySelectorAll(".answer-button").forEach((button) => {
  button.addEventListener("click", () => {
    if (busy || !currentQuestion) return;
    const value = button.dataset.answer;
    askedQuestions.push(currentQuestion);
    answers.push({ question: currentQuestion, value });
    logAction("question_answered", { question: currentQuestion.text, answer: value });
    chat.push({ role: "user", content: buildAnswerMessage(value, askedQuestions.length) });
    currentQuestion = null;
    askAI();
  });
});
elements.retry.addEventListener("click", askAI);

elements.confirmYes.addEventListener("click", () => saveResult(true));
elements.confirmNo.addEventListener("click", () => {
  elements.confirmButtons.hidden = true;
  elements.revealForm.hidden = false;
  elements.thoughtWord.focus();
});
elements.revealForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const thoughtWord = elements.thoughtWord.value.trim();
  if (!thoughtWord) {
    elements.thoughtWord.focus();
    return;
  }
  saveResult(false, thoughtWord);
});
elements.closeResult.addEventListener("click", () => {
  if (!finished) return;
  elements.modal.hidden = true;
  elements.game.hidden = true;
  elements.welcome.hidden = false;
  elements.stats.hidden = false;
});
elements.changeUser.addEventListener("click", async () => {
  if (!finished && !elements.game.hidden) {
    displayError(elements.gameError, "Заверши поточний раунд, перш ніж змінити нікнейм.");
    return;
  }
  try {
    await api("/api/log", { nickname, action: "nickname_change_requested" });
  } catch (error) {
    displayError(elements.nicknameError, error.message);
    return;
  }
  nickname = "";
  writeLocalJson(LOCAL_NICKNAME_KEY, "");
  elements.badge.hidden = true;
  elements.stats.hidden = true;
  elements.game.hidden = true;
  elements.welcome.hidden = false;
  elements.form.hidden = false;
  elements.homeStart.hidden = true;
  elements.nickname.value = "";
  elements.nickname.focus();
});

elements.downloadLog.addEventListener("click", () => {
  try {
    const entries = readLocalJson(LOCAL_LOG_KEY, []);
    const contents = [
      "Журнал дій у грі «Іскрик»",
      `Нікнейм: ${nickname}`,
      `Усього записів: ${entries.length}`,
      "",
      ...(entries.length
        ? entries.map((entry, index) => `${index + 1}. ${describeLogEntry(entry)}`)
        : ["Поки що дій немає."]),
    ].join("\n");
    const file = new Blob([contents], { type: "text/plain;charset=utf-8" });
    const downloadUrl = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = downloadUrl;
    link.download = "zhurnal-diy-iskryk.txt";
    link.click();
    URL.revokeObjectURL(downloadUrl);
  } catch (error) {
    displayError(elements.nicknameError, error.message);
  }
});

const savedNickname = readLocalJson(LOCAL_NICKNAME_KEY, "");
if (validNickname(savedNickname)) {
  showHomeForNickname(savedNickname);
  elements.stats.hidden = false;
  loadStats().catch((error) => {
    displayError(elements.nicknameError, error.message);
  });
}
