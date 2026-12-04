// SikaTrack v0.1 — simple bookkeeping for Ghanaian small businesses.
// All data lives in localStorage on this device. Nothing is sent anywhere.

const KEY = 'sikatrack.entries.v1';
const SAMPLES_KEY = 'sikatrack.samples.v1';

// Clearly-marked sample entries, seeded once on a fresh install so the
// totals can be seen working. They are labelled SAMPLE and clearable.
function seedSamples() {
  try {
    if (localStorage.getItem(SAMPLES_KEY) === 'cleared') return;
  } catch (e) {
    return;
  }
  if (entries.length) return;
  const today = dateStr(new Date());
  entries = [
    { id: Date.now() - 2, type: 'sale', amount: 120, category: 'Provisions', note: '2 bags of rice', date: today, sample: true },
    { id: Date.now() - 1, type: 'sale', amount: 85, category: 'Drinks', note: 'Pack of Malta Guinness', date: today, sample: true },
    { id: Date.now(), type: 'expense', amount: 40, category: 'Transport', note: 'Trotro to the market', date: today, sample: true },
  ];
  save();
}

const SALE_CATEGORIES = ['Provisions', 'Foodstuffs', 'Drinks', 'Services', 'Other'];
const EXPENSE_CATEGORIES = ['Stock / Inventory', 'Transport', 'Airtime & Data', 'Rent', 'Utilities', 'Other'];

// VOICE-PARSER-START — pure functions for voice dictation parsing.
// No DOM or browser APIs are used here, so this block is also loaded
// by the node test harness (see /tmp/test-voice-parser.js).
// Keep it dependency-free.

const VOICE_SALE_TOKENS = new Set([
  "m'atɔn", 'matɔn', "m'aton", 'maton', 'tɔn',
  'sold', 'sell', 'sale', 'sales',
]);
const VOICE_EXPENSE_TOKENS = new Set([
  "m'atɔ", 'matɔ', "m'ato", 'mato', 'tɔ',
  'bought', 'buy', 'spent', 'paid', 'pay', 'expense', 'expenses',
]);
const VOICE_FILLERS = new Set([
  'for', 'on', 'of', 'na', 'wɔ', 'wo', 'mu', 'the', 'a', 'an',
  'i', 'me', 'my', 'to', 'bi', 'ne', 'and', 'please', 'ma', 'ɛ', 'e',
]);

// Number words: English plus Fante. "ne"/"and" are connectors inside
// combinations such as "ɔha ne aduonu" (120).
const VOICE_NUMBER_WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90,
  baako: 1, ebien: 2, ebiasa: 3, anan: 4, enum: 5, esia: 6, esuon: 7,
  'awɔtwe': 8, awotwe: 8, akron: 9,
  aduonu: 20, aduasa: 30, aduanan: 40, aduonum: 50, aduosia: 60,
  'aduosɔn': 70, aduoson: 70, 'aduowɔtwe': 80, aduowotwe: 80, aduonkron: 90,
};

function voiceNumberWordsValue(words) {
  let result = 0;
  let current = 0;
  let used = false;
  for (const w of words) {
    if (w === 'ne' || w === 'and') continue;
    if (w === 'hundred') {
      current = (current || 1) * 100;
      used = true;
      continue;
    }
    if (w === 'thousand') {
      result += (current || 1) * 1000;
      current = 0;
      used = true;
      continue;
    }
    if (w === 'ɔha' || w === 'oha') {
      current = (current || 1) * 100;
      used = true;
      continue;
    }
    if (w === 'apem') {
      result += (current || 1) * 1000;
      current = 0;
      used = true;
      continue;
    }
    const v = VOICE_NUMBER_WORDS[w];
    if (v == null) return null;
    current += v;
    used = true;
  }
  return used ? result + current : null;
}

// Split into tokens, keeping apostrophes and ɔ/ɛ/₵ inside words.
// Each token carries its start offset in the raw string, so the amount
// span can be mapped back onto tokens.
function voiceTokenize(raw) {
  const tokens = [];
  const re = /[^\s,.;:!?()"]+/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    tokens.push({ text: m[0], index: m.index });
  }
  return tokens;
}

// Sale markers are checked before expense markers: "tɔn" (sell)
// contains "tɔ" (buy), so a sale must never be read as a purchase.
// Matching is on whole tokens, so "m'atɔn" is never confused with "m'atɔ".
function voiceDetectType(words) {
  for (let i = 0; i < words.length; i++) {
    const t = words[i];
    if (VOICE_SALE_TOKENS.has(t)) return 'sale';
    if (t === 'ma' && (words[i + 1] === 'tɔn' || words[i + 1] === 'ton')) return 'sale';
  }
  for (let i = 0; i < words.length; i++) {
    const t = words[i];
    if (VOICE_EXPENSE_TOKENS.has(t)) return 'expense';
    if (t === 'ma' && words[i + 1] === 'tɔ') return 'expense';
  }
  return null;
}

// A number written in digits. Prefers a number next to a currency word
// ("150 cedis", "gh₵80") so a quantity ("2 bags") never wins over the
// price. Returns { value, index, length } or null.
function voiceDigitAmount(raw) {
  const re = /(\d[\d,]*(?:\.\d+)?)/g;
  const candidates = [];
  let m;
  while ((m = re.exec(raw)) !== null) {
    candidates.push({
      value: parseFloat(m[1].replace(/,/g, '')),
      index: m.index,
      length: m[0].length,
    });
  }
  if (!candidates.length) return null;
  const currencyRe = /(gh₵|ghc|cedis?|ghana)/;
  const anchored = candidates.find((c) => {
    const before = raw.slice(Math.max(0, c.index - 10), c.index);
    const after = raw.slice(c.index + c.length, c.index + c.length + 10);
    return currencyRe.test(before) || currencyRe.test(after);
  });
  return anchored || candidates[0];
}

// A number written in words ("two hundred", "ɔha ne aduonu").
// Returns { value, usedIndexes } or null.
function voiceWordAmount(tokens) {
  const isNum = (w) =>
    w === 'hundred' || w === 'thousand' || w === 'ɔha' || w === 'oha' ||
    w === 'apem' || w === 'ne' || w === 'and' || VOICE_NUMBER_WORDS[w] != null;
  let best = null;
  let i = 0;
  while (i < tokens.length) {
    if (!isNum(tokens[i].text)) {
      i++;
      continue;
    }
    const run = [];
    const indexes = [];
    while (i < tokens.length && isNum(tokens[i].text)) {
      run.push(tokens[i].text);
      indexes.push(i);
      i++;
    }
    const value = voiceNumberWordsValue(run);
    if (value != null && value > 0) {
      const prev = indexes[0] > 0 ? tokens[indexes[0] - 1].text : '';
      const next = indexes[indexes.length - 1] + 1 < tokens.length
        ? tokens[indexes[indexes.length - 1] + 1].text
        : '';
      const currencyNear =
        prev === 'cedis' || prev === 'cedi' || prev === 'gh₵' || prev === 'ghc' ||
        next === 'cedis' || next === 'cedi' || next === 'gh₵' || next === 'ghc';
      const candidate = { value, usedIndexes: new Set(indexes) };
      if (currencyNear) return candidate;
      if (!best) best = candidate;
    }
  }
  return best;
}

function voiceExtractItem(tokens, digitSpan, wordIndexes) {
  const kept = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const w = t.text;
    if (digitSpan) {
      const spanEnd = digitSpan.index + digitSpan.length;
      const tokenEnd = t.index + w.length;
      if (t.index < spanEnd && tokenEnd > digitSpan.index) continue;
    }
    if (wordIndexes && wordIndexes.has(i)) continue;
    if (w === 'gh₵' || w === 'ghc' || w === 'cedis' || w === 'cedi' || w === 'ghana') continue;
    if (VOICE_SALE_TOKENS.has(w) || VOICE_EXPENSE_TOKENS.has(w)) continue;
    if (VOICE_FILLERS.has(w)) continue;
    if (w === 'ma' && tokens[i + 1] &&
      (tokens[i + 1].text === 'tɔn' || tokens[i + 1].text === 'ton' || tokens[i + 1].text === 'tɔ')) continue;
    kept.push(w);
  }
  return kept.join(' ');
}

// Suggest a category for the parsed item, using the same lists as the
// manual form. Falls back to "Other".
function suggestCategory(type, item) {
  const text = ' ' + String(item || '').toLowerCase() + ' ';
  if (type === 'expense') {
    if (/(trotro|transport|petrol|fuel|taxi|fare|diesel|\bkar\b)/.test(text)) return 'Transport';
    if (/(airtime|data|mtn|vodafone|airteltigo|bundle)/.test(text)) return 'Airtime & Data';
    if (/\brent\b/.test(text)) return 'Rent';
    if (/(electricity|light|water bill|utility|utilities|\bbill\b)/.test(text)) return 'Utilities';
    if (/(stock|goods|inventory|rice|bread|burodo|sugar|nsukɔm|milk|oil|flour|soap|samina|biscuit|provisions|gari|yam|plantain|tomato|onion|pepper|beans|egg|fish|meat|fruit|toffee|drink|malta|water|nsuo|juice|soda)/.test(text)) return 'Stock / Inventory';
    return 'Other';
  }
  if (type === 'sale') {
    if (/(drink|malta|water|nsuo|juice|soda|beer|fanta|coca)/.test(text)) return 'Drinks';
    if (/(yam|plantain|tomato|onion|pepper|gari|beans|egg|fish|meat|fruit|foodstuff)/.test(text)) return 'Foodstuffs';
    if (/(rice|bread|burodo|sugar|nsukɔm|milk|oil|flour|soap|samina|biscuit|provisions|toffee)/.test(text)) return 'Provisions';
    if (/(hair|braid|sew|repair|lesson|service|delivery)/.test(text)) return 'Services';
    return 'Other';
  }
  return 'Other';
}

function voiceDetectLang(raw) {
  return /(m'atɔn|matɔn|m'atɔ|matɔ|tɔn|tɔ|ɔha|apem|burodo|samina|nsukɔm|aduonu|aduasa|aduanan|aduonum|aduosia|aduosɔn|aduowɔtwe|aduonkron|baako|ebien|ebiasa)/.test(raw)
    ? 'fante'
    : 'english';
}

// Turn a dictated transcript into { type, amount, item, category, lang }.
// type and amount are null when they could not be heard; item is '' when
// nothing is left after removing markers and the amount. Never guesses.
function parseVoiceEntry(transcript) {
  const raw = String(transcript || '').toLowerCase().replace(/[’‘`]/g, "'").trim();
  const empty = { type: null, amount: null, item: '', category: 'Other', lang: 'english' };
  if (!raw) return empty;
  const tokens = voiceTokenize(raw);
  const words = tokens.map((t) => t.text);
  const type = voiceDetectType(words);
  const lang = voiceDetectLang(raw);
  let amount = null;
  let digitSpan = null;
  let wordIndexes = null;
  const digit = voiceDigitAmount(raw);
  if (digit && digit.value > 0) {
    amount = Math.round(digit.value * 100) / 100;
    digitSpan = { index: digit.index, length: digit.length };
  } else {
    const wordAmount = voiceWordAmount(tokens);
    if (wordAmount) {
      amount = Math.round(wordAmount.value * 100) / 100;
      wordIndexes = wordAmount.usedIndexes;
    }
  }
  const item = voiceExtractItem(tokens, digitSpan, wordIndexes);
  return {
    type,
    amount,
    item,
    category: suggestCategory(type, item),
    lang,
  };
}
// VOICE-PARSER-END


let entries = load();
seedSamples();
let formType = 'sale';

const $ = (id) => document.getElementById(id);

function load() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || [];
  } catch (e) {
    return [];
  }
}

function save() {
  localStorage.setItem(KEY, JSON.stringify(entries));
}

function formatGHS(n) {
  return 'GH₵' + Number(n).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

// Local YYYY-MM-DD (avoids UTC shifting the day).
function dateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

function weekStartStr() {
  const d = new Date();
  const offset = (d.getDay() + 6) % 7; // Monday = start of week
  d.setDate(d.getDate() - offset);
  return dateStr(d);
}

function monthStartStr() {
  const d = new Date();
  d.setDate(1);
  return dateStr(d);
}

function sumsSince(start) {
  let sales = 0;
  let expenses = 0;
  for (const e of entries) {
    if (e.date >= start) {
      if (e.type === 'sale') sales += e.amount;
      else expenses += e.amount;
    }
  }
  return { sales, expenses, profit: sales - expenses };
}

function dayLabel(date) {
  const today = dateStr(new Date());
  const y = new Date();
  y.setDate(y.getDate() - 1);
  const yesterday = dateStr(y);
  if (date === today) return 'Today';
  if (date === yesterday) return 'Yesterday';
  return new Date(date + 'T12:00:00').toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function render() {
  const today = dateStr(new Date());
  const t = sumsSince(today);
  const w = sumsSince(weekStartStr());
  const m = sumsSince(monthStartStr());

  $('salesToday').textContent = formatGHS(t.sales);
  $('expensesToday').textContent = formatGHS(t.expenses);
  $('profitToday').textContent = formatGHS(t.profit);

  $('sumSalesToday').textContent = formatGHS(t.sales);
  $('sumExpToday').textContent = formatGHS(t.expenses);
  $('sumProfitToday').textContent = formatGHS(t.profit);
  $('sumSalesWeek').textContent = formatGHS(w.sales);
  $('sumExpWeek').textContent = formatGHS(w.expenses);
  $('sumProfitWeek').textContent = formatGHS(w.profit);
  $('sumSalesMonth').textContent = formatGHS(m.sales);
  $('sumExpMonth').textContent = formatGHS(m.expenses);
  $('sumProfitMonth').textContent = formatGHS(m.profit);

  $('clearSamplesBtn').classList.toggle('hidden', !entries.some((e) => e.sample));

  renderHistory();
}

function renderHistory() {
  const list = $('historyList');
  list.innerHTML = '';
  $('emptyState').style.display = entries.length ? 'none' : 'block';

  const sorted = [...entries].sort((a, b) =>
    b.date.localeCompare(a.date) || b.id - a.id
  );

  let currentDay = null;
  for (const e of sorted) {
    if (e.date !== currentDay) {
      currentDay = e.date;
      const heading = document.createElement('div');
      heading.className = 'history-day';
      heading.textContent = dayLabel(e.date);
      list.appendChild(heading);
    }

    const row = document.createElement('div');
    row.className = 'entry';

    const info = document.createElement('div');
    info.className = 'info';
    const cat = document.createElement('div');
    cat.className = 'cat';
    cat.textContent = e.category;
    info.appendChild(cat);
    if (e.note) {
      const note = document.createElement('div');
      note.className = 'note';
      note.textContent = e.note;
      info.appendChild(note);
    }
    if (e.sample) {
      const badge = document.createElement('span');
      badge.className = 'sample-badge';
      badge.textContent = 'SAMPLE';
      info.appendChild(badge);
    }

    const amount = document.createElement('span');
    amount.className = 'amount ' + e.type;
    amount.textContent = (e.type === 'sale' ? '+' : '−') + formatGHS(e.amount);

    const del = document.createElement('button');
    del.className = 'delete-btn';
    del.textContent = '×';
    del.setAttribute('aria-label', 'Delete entry');
    del.addEventListener('click', () => {
      if (confirm('Delete this entry?')) {
        entries = entries.filter((x) => x.id !== e.id);
        save();
        render();
      }
    });

    row.appendChild(info);
    row.appendChild(amount);
    row.appendChild(del);
    list.appendChild(row);
  }
}

function openForm(type) {
  formType = type;
  // A manual entry replaces any in-progress voice entry.
  stopDictation();
  $('voiceSection').classList.add('hidden');
  const isSale = type === 'sale';
  $('formTitle').textContent = isSale ? 'Add Sale' : 'Add Expense';
  $('saveBtn').textContent = isSale ? 'Save Sale' : 'Save Expense';
  $('saveBtn').classList.toggle('expense-mode', !isSale);

  const select = $('category');
  select.innerHTML = '';
  for (const c of isSale ? SALE_CATEGORIES : EXPENSE_CATEGORIES) {
    const opt = document.createElement('option');
    opt.value = c;
    opt.textContent = c;
    select.appendChild(opt);
  }

  $('entryDate').value = dateStr(new Date());
  $('formSection').classList.remove('hidden');
  $('amount').value = '';
  $('note').value = '';
  $('amount').focus();
  $('formSection').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function closeForm() {
  $('formSection').classList.add('hidden');
}

$('addSaleBtn').addEventListener('click', () => openForm('sale'));
$('addExpenseBtn').addEventListener('click', () => openForm('expense'));
$('cancelBtn').addEventListener('click', closeForm);

$('entryForm').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const amount = parseFloat($('amount').value);
  if (!amount || amount <= 0) {
    alert('Enter an amount above GH₵0.00');
    return;
  }
  entries.push({
    id: Date.now(),
    type: formType,
    amount: Math.round(amount * 100) / 100,
    category: $('category').value,
    note: $('note').value.trim(),
    date: $('entryDate').value || dateStr(new Date()),
  });
  save();
  closeForm();
  render();
});

$('clearSamplesBtn').addEventListener('click', () => {
  entries = entries.filter((e) => !e.sample);
  try {
    localStorage.setItem(SAMPLES_KEY, 'cleared');
  } catch (e) {}
  save();
  render();
});

// Install prompt: show the install button when the browser offers it,
// otherwise show the manual "Add to Home screen" steps.
let deferredPrompt = null;
const isStandalone =
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
if (!isStandalone) {
  $('installBanner').classList.remove('hidden');
  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
    deferredPrompt = ev;
    $('installBtn').classList.remove('hidden');
  });
  setTimeout(() => {
    if (!deferredPrompt) {
      $('installBtn').classList.add('hidden');
      $('installHint').classList.remove('hidden');
    }
  }, 1500);
}
$('installBtn').addEventListener('click', async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  $('installBanner').classList.add('hidden');
});

// ---------- Voice dictation ----------
// Uses the phone's speech recognition (Web Speech API). Nothing is saved
// from voice until the user taps Save on the confirmation card.

const SpeechRecognition =
  window.SpeechRecognition || window.webkitSpeechRecognition;

let voiceRecognition = null;
let voiceListening = false;
let voiceSession = 0;
let voiceSessionDone = false;
let voiceCurrentLang = 'ak-GH';
let voiceTriedEnglish = false;
let voiceFinalTranscript = '';
let voicePresetType = null;

function voiceSupported() {
  return !!SpeechRecognition;
}

function showVoiceStatus(message, showRetry) {
  $('voiceStatus').textContent = message;
  $('voiceStatus').classList.remove('hidden');
  $('voiceStartBtn').classList.toggle('hidden', !showRetry);
}

function hideVoiceStatus() {
  $('voiceStatus').classList.add('hidden');
}

function endVoiceListeningUI() {
  voiceListening = false;
  $('voiceListening').classList.add('hidden');
}

// Stop any in-progress recognition. Safe to call when nothing is running.
function stopDictation() {
  voiceSessionDone = true;
  voiceListening = false;
  if (voiceRecognition) {
    try {
      voiceRecognition.stop();
    } catch (e) {}
  }
  endVoiceListeningUI();
}

function startDictation() {
  if (!voiceSupported()) return;
  stopDictation();
  voiceTriedEnglish = false;
  voiceFinalTranscript = '';
  $('voiceTranscript').textContent = '';
  $('voiceConfirm').classList.add('hidden');
  hideVoiceStatus();
  $('voiceStartBtn').classList.add('hidden');
  $('voiceListening').classList.remove('hidden');
  $('voiceSection').classList.remove('hidden');
  startRecognition('ak-GH');
}

// Try one language. On "language-not-supported", or on an empty result,
// retry once with 'en-GH'. The session id guards against late events
// from a previous recognition object firing after a retry started.
function startRecognition(lang) {
  const session = ++voiceSession;
  voiceSessionDone = false;
  voiceCurrentLang = lang;
  let rec;
  try {
    rec = new SpeechRecognition();
  } catch (e) {
    endVoiceListeningUI();
    showVoiceStatus('Speech recognition could not start on this device. Type your entry instead.', true);
    return;
  }
  voiceRecognition = rec;
  rec.lang = lang;
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  voiceListening = true;

  rec.onresult = (ev) => {
    if (session !== voiceSession || voiceSessionDone) return;
    let interim = '';
    let fin = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const r = ev.results[i];
      if (r.isFinal) fin += r[0].transcript;
      else interim += r[0].transcript;
    }
    if (interim) $('voiceTranscript').textContent = interim;
    if (fin) {
      voiceFinalTranscript = fin.trim();
      $('voiceTranscript').textContent = voiceFinalTranscript;
    }
  };

  rec.onerror = (ev) => {
    if (session !== voiceSession || voiceSessionDone) return;
    const err = (ev && ev.error) || '';
    if (err === 'not-allowed' || err === 'service-not-allowed') {
      voiceSessionDone = true;
      endVoiceListeningUI();
      showVoiceStatus('Microphone permission was denied. Allow the microphone in your browser settings, or type the entry instead.', true);
    } else if (err === 'language-not-supported') {
      voiceSessionDone = true;
      if (lang === 'ak-GH') {
        startRecognition('en-GH');
      } else {
        endVoiceListeningUI();
        showVoiceStatus('Speech recognition is not supported in this browser. Type your entry instead.', true);
      }
    } else if (err === 'audio-capture') {
      voiceSessionDone = true;
      endVoiceListeningUI();
      showVoiceStatus('No microphone was found on this device. Type your entry instead.', true);
    } else if (err === 'network') {
      voiceSessionDone = true;
      endVoiceListeningUI();
      showVoiceStatus('Speech recognition needs an internet connection. Check your connection, or type the entry instead.', true);
    } else if (err === 'no-speech') {
      voiceSessionDone = true;
      finishListeningEmpty();
    } else {
      voiceSessionDone = true;
      endVoiceListeningUI();
      showVoiceStatus('Dictation stopped unexpectedly. Try again, or type the entry instead.', true);
    }
  };

  rec.onend = () => {
    if (session !== voiceSession || voiceSessionDone) return;
    voiceSessionDone = true;
    endVoiceListeningUI();
    if (voiceFinalTranscript) {
      showVoiceConfirm(voiceFinalTranscript);
    } else {
      finishListeningEmpty();
    }
  };

  try {
    rec.start();
  } catch (e) {
    voiceSessionDone = true;
    endVoiceListeningUI();
    showVoiceStatus('Speech recognition could not start on this device. Type your entry instead.', true);
  }
}

function finishListeningEmpty() {
  endVoiceListeningUI();
  if (voiceCurrentLang === 'ak-GH' && !voiceTriedEnglish) {
    voiceTriedEnglish = true;
    showVoiceStatus('Did not catch that in Fante — trying English…', false);
    startRecognition('en-GH');
    return;
  }
  showVoiceStatus('I didn\'t hear anything. Tap “Start dictation” to try again, or type the entry instead.', true);
}

function openVoice(presetType) {
  voicePresetType = presetType;
  closeForm();
  $('voiceSection').classList.remove('hidden');
  $('voiceSection').scrollIntoView({ behavior: 'smooth', block: 'center' });
  startDictation();
}

function populateVoiceCategories(preferred) {
  const type = $('voiceType').value;
  const sel = $('voiceCategory');
  sel.innerHTML = '';
  const list = type === 'sale' ? SALE_CATEGORIES : type === 'expense' ? EXPENSE_CATEGORIES : [];
  if (!list.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Choose a type first';
    sel.appendChild(opt);
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  for (const c of list) {
    const opt = document.createElement('option');
    opt.value = c;
    opt.textContent = c;
    sel.appendChild(opt);
  }
  sel.value = list.indexOf(preferred) !== -1 ? preferred : 'Other';
  $('voiceSaveBtn').textContent = type === 'expense' ? 'Save Expense' : 'Save Sale';
  $('voiceSaveBtn').classList.toggle('expense-mode', type === 'expense');
}

function showVoiceConfirm(transcript) {
  const parsed = parseVoiceEntry(transcript);
  $('voiceHeard').textContent = 'I heard: “' + transcript + '”';
  const type = parsed.type || voicePresetType || '';
  $('voiceType').value = type;
  // If the type came from the form preset rather than the words,
  // re-suggest the category for that type.
  const category = parsed.type ? parsed.category : suggestCategory(type, parsed.item);
  populateVoiceCategories(category);
  $('voiceAmount').value = parsed.amount != null ? parsed.amount : '';
  $('voiceNote').value = parsed.item || '';
  const missing = [];
  if (!type) missing.push('the type (sale or expense)');
  if (parsed.amount == null) missing.push('the amount');
  const unclear = $('voiceUnclear');
  if (missing.length) {
    unclear.textContent = 'I couldn\'t hear ' + missing.join(' and ') + ' — please fill it in below.';
    unclear.classList.remove('hidden');
  } else {
    unclear.classList.add('hidden');
  }
  $('voiceConfirm').classList.remove('hidden');
  hideVoiceStatus();
  $('voiceStartBtn').classList.add('hidden');
  $('voiceConfirm').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// Save exactly like a manual entry: same key, same shape, today's date.
function saveVoiceEntry() {
  const type = $('voiceType').value;
  const amount = parseFloat($('voiceAmount').value);
  if (!type) {
    alert('Choose Sale or Expense first.');
    return;
  }
  if (!amount || amount <= 0) {
    alert('Enter an amount above GH₵0.00');
    return;
  }
  entries.push({
    id: Date.now(),
    type: type,
    amount: Math.round(amount * 100) / 100,
    category: $('voiceCategory').value || 'Other',
    note: $('voiceNote').value.trim(),
    date: dateStr(new Date()),
  });
  save();
  $('voiceSection').classList.add('hidden');
  $('voiceConfirm').classList.add('hidden');
  render();
}

function discardVoice() {
  stopDictation();
  $('voiceSection').classList.add('hidden');
  $('voiceConfirm').classList.add('hidden');
  hideVoiceStatus();
}

$('speakBtn').addEventListener('click', () => openVoice(null));
$('formMicBtn').addEventListener('click', () => openVoice(formType));
$('voiceStartBtn').addEventListener('click', () => startDictation());
$('voiceStopBtn').addEventListener('click', () => {
  stopDictation();
  showVoiceStatus('Dictation stopped. Tap “Start dictation” to try again, or type the entry instead.', true);
});
$('voiceSaveBtn').addEventListener('click', saveVoiceEntry);
$('voiceDiscardBtn').addEventListener('click', discardVoice);
$('voiceType').addEventListener('change', () => {
  populateVoiceCategories(suggestCategory($('voiceType').value, $('voiceNote').value));
});

// No speech recognition in this browser: disable the mic buttons and
// say so, instead of letting them fail. The manual form still works.
if (!voiceSupported()) {
  for (const id of ['speakBtn', 'formMicBtn', 'voiceStartBtn']) {
    $(id).disabled = true;
  }
  $('voiceUnsupported').classList.remove('hidden');
}

render();
