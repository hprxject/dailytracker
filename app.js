import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-auth.js';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  getFirestore,
  doc,
  setDoc,
  onSnapshot,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyCDeaSHQTRZXpCX9xmEa2ae0nT6ug_p_3c',
  authDomain: 'daily-tracker-4d749.firebaseapp.com',
  projectId: 'daily-tracker-4d749',
  storageBucket: 'daily-tracker-4d749.firebasestorage.app',
  messagingSenderId: '221448539227',
  appId: '1:221448539227:web:121a8569b1017a44a9837e'
};

let auth = null;
let db = null;
let currentUser = null;
let unsubscribeCloud = null;
let syncTimer = null;

try {
  const fbApp = initializeApp(firebaseConfig);
  auth = getAuth(fbApp);
  try {
    db = initializeFirestore(fbApp, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
    });
  } catch {
    db = getFirestore(fbApp);
  }
} catch (e) {
  console.warn('Firebase init fallback ke mode lokal:', e);
}

const STORAGE_KEY = 'habit_mood_tracker_v1';

const DEFAULT_HABITS = [
  { id: 'h_subuh', name: 'Bangun subuh' },
  { id: 'h_nophone', name: 'No phone 21.00' },
  { id: 'h_nogun', name: 'Nogun' },
  { id: 'h_english', name: 'Learn English' },
  { id: 'h_baca', name: 'Baca buku' }
];

const MONTH_NAMES = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

const DAY_NAMES_SHORT = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const DAY_NAMES_FULL = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const MOOD_LABELS = { 1: '1 · Berat', 2: '2 · Kurang', 3: '3 · Biasa', 4: '4 · Baik', 5: '5 · Mantap' };

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        theme: parsed.theme || 'dark',
        habits: Array.isArray(parsed.habits) && parsed.habits.length ? parsed.habits : [...DEFAULT_HABITS],
        days: parsed.days || {},
        recaps: parsed.recaps || {}
      };
    }
  } catch (e) {
    console.warn('Gagal membaca localStorage:', e);
  }
  return {
    theme: 'dark',
    habits: [...DEFAULT_HABITS],
    days: {},
    recaps: {}
  };
}

let state = loadState();
const now = new Date();
let currentYear = now.getFullYear();
let currentMonth = now.getMonth(); // 0-indexed
let selectedDay = now.getDate();
let deferredInstallPrompt = null;

// --- Helpers ---
function monthKey(y = currentYear, m = currentMonth) {
  return `${y}-${String(m + 1).padStart(2, '0')}`;
}

function dateKey(y, m, d) {
  return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function daysInMonth(y, m) {
  return new Date(y, m + 1, 0).getDate();
}

function getDayData(key) {
  return state.days[key] || { checks: {}, mood: null, journal: '' };
}

function setSaveStatus(text) {
  const el = document.getElementById('save-indicator');
  if (el) {
    el.textContent = text;
    el.style.opacity = '1';
  }
}

function scheduleCloudSync() {
  if (!db || !currentUser) return;
  setSaveStatus('Menyimpan...');
  clearTimeout(syncTimer);
  syncTimer = setTimeout(async () => {
    try {
      const ref = doc(db, 'users', currentUser.uid);
      await setDoc(ref, {
        theme: state.theme,
        habits: state.habits,
        days: state.days,
        recaps: state.recaps,
        updatedAt: serverTimestamp()
      });
      setSaveStatus('Tersimpan · Cloud');
    } catch (e) {
      console.warn('Cloud sync tertunda:', e);
      setSaveStatus('Offline · Lokal');
    }
  }, 450);
}

function saveState(skipCloud = false) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    if (!skipCloud && currentUser) {
      scheduleCloudSync();
    } else {
      setSaveStatus(currentUser ? 'Tersimpan · Cloud' : 'Tersimpan · Lokal');
    }
  } catch (e) {
    showToast('Gagal menyimpan data lokal');
  }
}

function showToast(msg) {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => {
    toast.hidden = true;
  }, 2400);
}

function calcStreak(habitId, y, m, upToDay) {
  let streak = 0;
  let d = upToDay;
  while (d >= 1) {
    const data = getDayData(dateKey(y, m, d));
    if (data.checks && data.checks[habitId]) {
      streak++;
      d--;
    } else {
      break;
    }
  }
  return streak;
}

// --- Theme ---
function applyTheme() {
  document.documentElement.setAttribute('data-theme', state.theme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', state.theme === 'dark' ? '#0b1120' : '#f1f5f9');
  }
}

// --- Render Header & Day Strip ---
function renderHeader() {
  document.getElementById('month-label').textContent = `${MONTH_NAMES[currentMonth]} ${currentYear}`;
}

function renderDayStrip() {
  const strip = document.getElementById('day-strip');
  const totalDays = daysInMonth(currentYear, currentMonth);
  if (selectedDay > totalDays) selectedDay = totalDays;

  strip.innerHTML = '';
  for (let d = 1; d <= totalDays; d++) {
    const dt = new Date(currentYear, currentMonth, d);
    const key = dateKey(currentYear, currentMonth, d);
    const data = getDayData(key);
    const hasChecks = data.checks && Object.values(data.checks).some(Boolean);
    const hasAny = hasChecks || data.mood !== null || (data.journal && data.journal.trim().length > 0);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `day-chip${d === selectedDay ? ' active' : ''}${hasAny ? ' has-data' : ''}`;
    btn.innerHTML = `
      <span class="day-dow">${DAY_NAMES_SHORT[dt.getDay()]}</span>
      <span class="day-num">${d}</span>
      <span class="day-dot"></span>
    `;
    btn.addEventListener('click', () => {
      selectedDay = d;
      renderAll();
    });
    strip.appendChild(btn);
  }

  const activeChip = strip.children[selectedDay - 1];
  if (activeChip) {
    activeChip.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }
}

// --- Render Today Tab ---
function renderToday() {
  const dt = new Date(currentYear, currentMonth, selectedDay);
  const key = dateKey(currentYear, currentMonth, selectedDay);
  const data = getDayData(key);

  document.getElementById('selected-date-text').textContent =
    `${DAY_NAMES_FULL[dt.getDay()]}, ${selectedDay} ${MONTH_NAMES[currentMonth]} ${currentYear}`;

  const totalHabits = state.habits.length;
  const doneCount = state.habits.filter((h) => data.checks && data.checks[h.id]).length;
  const pct = totalHabits ? Math.round((doneCount / totalHabits) * 100) : 0;

  document.getElementById('perf-score').textContent = doneCount;
  document.getElementById('perf-max').textContent = totalHabits;
  document.getElementById('perf-pct').textContent = `${pct}%`;

  const ring = document.getElementById('ring-fg');
  const circumference = 2 * Math.PI * 30; // r=30 -> ~188.5
  ring.style.strokeDashoffset = circumference - (pct / 100) * circumference;

  const sub = document.getElementById('perf-subtitle');
  if (totalHabits === 0) sub.textContent = 'Tambahkan kebiasaan terlebih dahulu';
  else if (doneCount === 0) sub.textContent = 'Belum ada target selesai';
  else if (doneCount === totalHabits) sub.textContent = 'Semua target hari ini tercapai!';
  else sub.textContent = `${totalHabits - doneCount} target lagi menuju 100%`;

  // Habit list
  const listEl = document.getElementById('habit-list');
  listEl.innerHTML = '';
  state.habits.forEach((habit) => {
    const checked = !!(data.checks && data.checks[habit.id]);
    const streak = calcStreak(habit.id, currentYear, currentMonth, selectedDay);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `habit-item${checked ? ' checked' : ''}`;
    btn.innerHTML = `
      <span class="habit-item-left">
        <span class="habit-check">${checked ? '✓' : ''}</span>
        <span class="habit-name">${escapeHtml(habit.name)}</span>
      </span>
      <span class="habit-streak">${streak > 0 ? `🔥 ${streak}h` : ''}</span>
    `;
    btn.addEventListener('click', () => toggleHabit(habit.id));
    listEl.appendChild(btn);
  });

  // Mood
  const moodBadge = document.getElementById('mood-badge');
  moodBadge.textContent = data.mood ? MOOD_LABELS[data.mood] : 'Belum diisi';
  document.querySelectorAll('.mood-btn').forEach((btn) => {
    const val = Number(btn.dataset.mood);
    btn.classList.toggle('active', data.mood === val);
  });

  // Journal
  const journalEl = document.getElementById('journal-input');
  if (journalEl.value !== (data.journal || '')) {
    journalEl.value = data.journal || '';
  }
  document.getElementById('journal-chars').textContent = `${journalEl.value.length} karakter`;
}

function toggleHabit(habitId) {
  const key = dateKey(currentYear, currentMonth, selectedDay);
  const data = getDayData(key);
  const nextChecks = { ...(data.checks || {}), [habitId]: !(data.checks && data.checks[habitId]) };
  state.days[key] = { ...data, checks: nextChecks };
  saveState();
  renderAll();
}

// --- Render Monthly Tab ---
function renderMonthly() {
  const totalDays = daysInMonth(currentYear, currentMonth);
  document.getElementById('monthly-days-label').textContent = `${totalDays} hari`;

  const barsEl = document.getElementById('monthly-habit-bars');
  barsEl.innerHTML = '';
  state.habits.forEach((habit) => {
    let count = 0;
    for (let d = 1; d <= totalDays; d++) {
      const data = getDayData(dateKey(currentYear, currentMonth, d));
      if (data.checks && data.checks[habit.id]) count++;
    }
    const pct = Math.round((count / totalDays) * 100);
    const row = document.createElement('div');
    row.className = 'bar-row';
    row.innerHTML = `
      <div class="bar-row-top">
        <span>${escapeHtml(habit.name)}</span>
        <span>${count}/${totalDays} (${pct}%)</span>
      </div>
      <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
    `;
    barsEl.appendChild(row);
  });

  // Calendar grid (Mon-Sun)
  const grid = document.getElementById('calendar-grid');
  grid.innerHTML = '';
  const firstDow = new Date(currentYear, currentMonth, 1).getDay(); // 0=Sun..6=Sat
  const offset = (firstDow + 6) % 7; // Mon=0..Sun=6
  for (let i = 0; i < offset; i++) {
    const empty = document.createElement('div');
    empty.className = 'cal-cell empty';
    grid.appendChild(empty);
  }

  const maxH = state.habits.length || 1;
  for (let d = 1; d <= totalDays; d++) {
    const data = getDayData(dateKey(currentYear, currentMonth, d));
    const done = state.habits.filter((h) => data.checks && data.checks[h.id]).length;
    const ratio = done / maxH;
    let lvl = 0;
    if (ratio > 0 && ratio <= 0.25) lvl = 1;
    else if (ratio > 0.25 && ratio <= 0.5) lvl = 2;
    else if (ratio > 0.5 && ratio < 1) lvl = 3;
    else if (ratio >= 1 && done > 0) lvl = 4;

    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = `cal-cell lvl-${lvl}${d === selectedDay ? ' selected' : ''}`;
    cell.textContent = d;
    cell.title = `Tanggal ${d}: ${done}/${maxH}`;
    cell.addEventListener('click', () => {
      selectedDay = d;
      switchTab('tab-today');
      renderAll();
    });
    grid.appendChild(cell);
  }
}

// --- Render Stats & Charts Tab ---
function renderStats() {
  const totalDays = daysInMonth(currentYear, currentMonth);
  const moodPoints = [];
  const perfPoints = [];
  let activeDays = 0;

  for (let d = 1; d <= totalDays; d++) {
    const data = getDayData(dateKey(currentYear, currentMonth, d));
    const done = state.habits.filter((h) => data.checks && data.checks[h.id]).length;
    const hasMood = typeof data.mood === 'number';
    if (done > 0 || hasMood || (data.journal && data.journal.trim())) activeDays++;

    moodPoints.push({ day: d, val: hasMood ? data.mood : null });
    perfPoints.push({ day: d, val: done > 0 ? done : null });
  }

  const validMoods = moodPoints.filter((p) => p.val !== null).map((p) => p.val);
  const validPerfs = perfPoints.filter((p) => p.val !== null).map((p) => p.val);

  const avgMood = validMoods.length
    ? (validMoods.reduce((a, b) => a + b, 0) / validMoods.length).toFixed(1)
    : '-';
  const avgPerf = validPerfs.length
    ? (validPerfs.reduce((a, b) => a + b, 0) / validPerfs.length).toFixed(1)
    : '-';

  let bestHabitName = '-';
  let bestHabitCount = 0;
  state.habits.forEach((h) => {
    let c = 0;
    for (let d = 1; d <= totalDays; d++) {
      const data = getDayData(dateKey(currentYear, currentMonth, d));
      if (data.checks && data.checks[h.id]) c++;
    }
    if (c > bestHabitCount) {
      bestHabitCount = c;
      bestHabitName = h.name;
    }
  });

  document.getElementById('stat-avg-mood').textContent = avgMood;
  document.getElementById('stat-avg-perf').textContent = avgPerf;
  document.getElementById('stat-avg-perf-sub').textContent = `dari ${state.habits.length} target`;
  document.getElementById('stat-active-days').textContent = activeDays;
  document.getElementById('stat-best-habit').textContent = bestHabitName;
  document.getElementById('stat-best-habit-count').textContent = `${bestHabitCount} kali bulan ini`;
  document.getElementById('perf-chart-range').textContent = `0 – ${state.habits.length}`;

  renderLineChart('mood-chart-wrap', moodPoints, 1, 5, '#3b82f6');
  renderLineChart('perf-chart-wrap', perfPoints, 0, Math.max(state.habits.length, 1), '#10b981');
}

function renderLineChart(containerId, points, minVal, maxVal, color) {
  const wrap = document.getElementById(containerId);
  const w = 480;
  const h = 165;
  const padL = 26;
  const padR = 12;
  const padT = 14;
  const padB = 24;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const n = points.length;

  const xOf = (i) => padL + (i / Math.max(n - 1, 1)) * plotW;
  const yOf = (val) => padT + plotH - ((val - minVal) / Math.max(maxVal - minVal, 1)) * plotH;

  let gridSvg = '';
  const steps = maxVal - minVal;
  for (let v = minVal; v <= maxVal; v++) {
    if (steps > 6 && v % 2 !== 0 && v !== maxVal) continue;
    const y = yOf(v);
    gridSvg += `
      <line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="3,3" stroke-width="1"/>
      <text x="${padL - 6}" y="${y + 4}" text-anchor="end" fill="var(--text-muted)" font-size="10">${v}</text>
    `;
  }

  let xLabels = '';
  [1, 5, 10, 15, 20, 25, n].forEach((d) => {
    if (d <= n) {
      xLabels += `<text x="${xOf(d - 1)}" y="${h - 6}" text-anchor="middle" fill="var(--text-muted)" font-size="10">${d}</text>`;
    }
  });

  // Build polyline segments skipping nulls
  let pathD = '';
  let dots = '';
  let open = false;
  points.forEach((p, idx) => {
    if (p.val === null) {
      open = false;
      return;
    }
    const x = xOf(idx).toFixed(1);
    const y = yOf(p.val).toFixed(1);
    pathD += `${open ? 'L' : 'M'}${x},${y} `;
    open = true;
    dots += `<circle cx="${x}" cy="${y}" r="3.5" fill="${color}" stroke="var(--surface)" stroke-width="1.5"><title>Tgl ${p.day}: ${p.val}</title></circle>`;
  });

  const emptyMsg = !dots
    ? `<text x="${w / 2}" y="${h / 2}" text-anchor="middle" fill="var(--text-muted)" font-size="12">Belum ada data bulan ini</text>`
    : '';

  wrap.innerHTML = `
    <svg class="chart-svg" viewBox="0 0 ${w} ${h}">
      ${gridSvg}
      ${xLabels}
      ${pathD ? `<path d="${pathD}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>` : ''}
      ${dots}
      ${emptyMsg}
    </svg>
  `;
}

// --- Render Weekly Recap Tab ---
function renderRecap() {
  const mk = monthKey();
  const monthRecaps = state.recaps[mk] || {};
  const list = document.getElementById('recap-list');
  list.innerHTML = '';

  const weeks = [
    { id: 'w1', label: 'Minggu 1 (Tgl 1–7)' },
    { id: 'w2', label: 'Minggu 2 (Tgl 8–14)' },
    { id: 'w3', label: 'Minggu 3 (Tgl 15–21)' },
    { id: 'w4', label: `Minggu 4 (Tgl 22–${daysInMonth(currentYear, currentMonth)})` }
  ];

  weeks.forEach((wk) => {
    const rec = monthRecaps[wk.id] || { good: '', change: '' };
    const card = document.createElement('div');
    card.className = 'card recap-card';
    card.innerHTML = `
      <h4>${wk.label}</h4>
      <div class="recap-field">
        <label>Yang jalan</label>
        <textarea data-week="${wk.id}" data-field="good" placeholder="Hal-hal baik yang berhasil dilakukan minggu ini...">${escapeHtml(rec.good)}</textarea>
      </div>
      <div class="recap-field">
        <label>Mau diubah</label>
        <textarea data-week="${wk.id}" data-field="change" placeholder="Perbaikan atau penyesuaian untuk minggu depan...">${escapeHtml(rec.change)}</textarea>
      </div>
    `;
    card.querySelectorAll('textarea').forEach((ta) => {
      ta.addEventListener('input', (e) => {
        const wId = e.target.dataset.week;
        const field = e.target.dataset.field;
        if (!state.recaps[mk]) state.recaps[mk] = {};
        if (!state.recaps[mk][wId]) state.recaps[mk][wId] = { good: '', change: '' };
        state.recaps[mk][wId][field] = e.target.value;
        saveState();
      });
    });
    list.appendChild(card);
  });
}

// --- Manage Habits Modal ---
function renderManageHabits() {
  const list = document.getElementById('manage-habits-list');
  list.innerHTML = '';
  state.habits.forEach((h) => {
    const row = document.createElement('div');
    row.className = 'manage-habit-row';
    row.innerHTML = `
      <span>${escapeHtml(h.name)}</span>
      <button type="button" class="danger-btn">Hapus</button>
    `;
    row.querySelector('.danger-btn').addEventListener('click', () => {
      if (state.habits.length <= 1) {
        showToast('Minimal harus ada 1 kebiasaan');
        return;
      }
      state.habits = state.habits.filter((item) => item.id !== h.id);
      saveState();
      renderManageHabits();
      renderAll();
    });
    list.appendChild(row);
  });
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function switchTab(tabId) {
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === tabId));
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabId));
}

function renderAll() {
  renderHeader();
  renderDayStrip();
  renderToday();
  renderMonthly();
  renderStats();
  renderRecap();
}

// --- Event Listeners ---
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

document.getElementById('prev-month-btn').addEventListener('click', () => {
  currentMonth--;
  if (currentMonth < 0) {
    currentMonth = 11;
    currentYear--;
  }
  selectedDay = 1;
  renderAll();
});

document.getElementById('next-month-btn').addEventListener('click', () => {
  currentMonth++;
  if (currentMonth > 11) {
    currentMonth = 0;
    currentYear++;
  }
  selectedDay = 1;
  renderAll();
});

document.getElementById('today-jump-btn').addEventListener('click', () => {
  const t = new Date();
  currentYear = t.getFullYear();
  currentMonth = t.getMonth();
  selectedDay = t.getDate();
  renderAll();
});

document.getElementById('theme-toggle-btn').addEventListener('click', () => {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  applyTheme();
  saveState();
});

document.querySelectorAll('.mood-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const val = Number(btn.dataset.mood);
    const key = dateKey(currentYear, currentMonth, selectedDay);
    const data = getDayData(key);
    state.days[key] = { ...data, mood: data.mood === val ? null : val };
    saveState();
    renderAll();
  });
});

document.getElementById('journal-input').addEventListener('input', (e) => {
  const key = dateKey(currentYear, currentMonth, selectedDay);
  const data = getDayData(key);
  state.days[key] = { ...data, journal: e.target.value };
  document.getElementById('journal-chars').textContent = `${e.target.value.length} karakter`;
  saveState();
});

// Modals
function openModal(id) {
  document.getElementById(id).hidden = false;
}

function closeModal(id) {
  document.getElementById(id).hidden = true;
}

document.querySelectorAll('[data-close]').forEach((el) => {
  el.addEventListener('click', () => closeModal(el.dataset.close));
});

document.getElementById('manage-habits-btn').addEventListener('click', () => {
  renderManageHabits();
  openModal('habits-modal');
});

document.getElementById('settings-btn').addEventListener('click', () => {
  openModal('settings-modal');
});

document.getElementById('add-habit-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = document.getElementById('new-habit-input');
  const name = input.value.trim();
  if (!name) return;
  state.habits.push({ id: `h_${Date.now()}`, name });
  input.value = '';
  saveState();
  renderManageHabits();
  renderAll();
});

// Export / Import
document.getElementById('export-json-btn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  downloadBlob(blob, `tracker-backup-${monthKey()}.json`);
  showToast('Backup JSON berhasil diunduh');
});

document.getElementById('export-csv-btn').addEventListener('click', () => {
  const totalDays = daysInMonth(currentYear, currentMonth);
  const headers = ['Tanggal', ...state.habits.map((h) => h.name), 'Performa', 'Mood', 'Jurnal'];
  const rows = [headers];

  for (let d = 1; d <= totalDays; d++) {
    const key = dateKey(currentYear, currentMonth, d);
    const data = getDayData(key);
    const checks = state.habits.map((h) => (data.checks && data.checks[h.id] ? 'TRUE' : 'FALSE'));
    const perf = state.habits.filter((h) => data.checks && data.checks[h.id]).length;
    const mood = data.mood ?? '';
    const journal = `"${(data.journal || '').replaceAll('"', '""')}"`;
    rows.push([key, ...checks, perf, mood, journal]);
  }

  const csv = rows.map((r) => r.join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  downloadBlob(blob, `tracker-${monthKey()}.csv`);
  showToast('CSV bulan ini berhasil diunduh');
});

document.getElementById('import-json-input').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const imported = JSON.parse(reader.result);
      if (!imported || !Array.isArray(imported.habits)) {
        throw new Error('Format tidak valid');
      }
      state = {
        theme: imported.theme || state.theme,
        habits: imported.habits,
        days: imported.days || {},
        recaps: imported.recaps || {}
      };
      saveState();
      applyTheme();
      renderAll();
      closeModal('settings-modal');
      showToast('Data backup berhasil dipulihkan');
    } catch {
      showToast('File backup tidak valid');
    }
  };
  reader.readAsText(file);
  e.target.value = '';
});

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// PWA Install & Service Worker
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  document.getElementById('install-pwa-btn').hidden = false;
});

document.getElementById('install-pwa-btn').addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  document.getElementById('install-pwa-btn').hidden = true;
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// --- Firebase Auth & Real-time Sync ---
function updateCloudUI(user) {
  const titleEl = document.getElementById('cloud-status-title');
  const descEl = document.getElementById('cloud-status-desc');
  const loginBtn = document.getElementById('google-login-btn');
  const logoutBtn = document.getElementById('google-logout-btn');

  if (user) {
    titleEl.textContent = user.displayName || 'Akun Terhubung';
    descEl.textContent = `Sinkronisasi aktif (${user.email})`;
    loginBtn.hidden = true;
    logoutBtn.hidden = false;
    setSaveStatus('Tersimpan · Cloud');
  } else {
    titleEl.textContent = 'Sinkronisasi Cloud';
    descEl.textContent = 'Masuk dengan Google agar data HP & PC otomatis sama.';
    loginBtn.hidden = false;
    logoutBtn.hidden = true;
    setSaveStatus('Tersimpan · Lokal');
  }
}

if (auth && db) {
  document.getElementById('google-login-btn').addEventListener('click', async () => {
    try {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);
      showToast('Login berhasil, menyinkronkan data...');
    } catch (e) {
      console.error('Login gagal:', e);
      showToast('Login dibatalkan atau gagal');
    }
  });

  document.getElementById('google-logout-btn').addEventListener('click', async () => {
    try {
      await signOut(auth);
      showToast('Berhasil keluar dari akun');
    } catch {
      showToast('Gagal keluar');
    }
  });

  onAuthStateChanged(auth, (user) => {
    currentUser = user;
    updateCloudUI(user);

    if (unsubscribeCloud) {
      unsubscribeCloud();
      unsubscribeCloud = null;
    }

    if (!user) return;

    const userDocRef = doc(db, 'users', user.uid);
    unsubscribeCloud = onSnapshot(userDocRef, async (snap) => {
      if (!snap.exists()) {
        // First time login: upload local state to cloud
        await setDoc(userDocRef, {
          theme: state.theme,
          habits: state.habits,
          days: state.days,
          recaps: state.recaps,
          updatedAt: serverTimestamp()
        });
        setSaveStatus('Tersimpan · Cloud');
        return;
      }

      if (snap.metadata.hasPendingWrites) return;

      const cloud = snap.data();
      state = {
        theme: cloud.theme || state.theme,
        habits: Array.isArray(cloud.habits) && cloud.habits.length ? cloud.habits : state.habits,
        days: cloud.days || {},
        recaps: cloud.recaps || {}
      };
      saveState(true);
      applyTheme();
      renderAll();
      setSaveStatus('Tersimpan · Cloud');
    }, (err) => {
      console.warn('Firestore listener error:', err);
      setSaveStatus('Offline · Lokal');
    });
  });
}

// Init
applyTheme();
renderAll();

