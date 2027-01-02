'use strict';

// ---------- Constantes ----------
const DAY = 86400000;
const STEPS = [1, 3, 7, 16, 35, 80];       // jours entre deux révisions réussies
const ACQUIS = STEPS.length - 1;           // réussi après 35 j : le mot est acquis, il revient tous les 80 j
const STORE = 'n5.progress.v1';
const PRACTICE = 20;                       // cartes par séance d'entraînement libre
const LESSONS = Array.from({ length: 12 }, (_, i) => i + 1);
const BLOCS_PAR_SEMAINE = 5;
const MOTS_PAR_BLOC = 8;
const EXAM = new Date(2027, 6, 4);         // JLPT de juillet 2027 (date probable)

let VOCAB = [];        // mots N5 + mots Genki + mots perso
let BY_ID = {};
let KANJI = [];
let K_BY = {};
let N5K = new Set();
let BLOCS = [];
let BLOC_OF = {};      // id de mot -> numéro de bloc
let state = load();
let ui = { screen: 'home', lesson: 1, query: '', session: null, pending: new Set(), flash: '', bloc: null, recall: null };

// ---------- Stockage ----------
function load() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem(STORE)); } catch (e) { /* stockage indisponible */ }
  if (!s || !s.cards) s = { cards: {}, mode: 'clavier', lastExport: null, created: Date.now() };
  s.blocs = s.blocs || {};
  s.custom = s.custom || [];
  return s;
}
function save() {
  try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { alert('Sauvegarde impossible sur ce téléphone.'); }
}

// ---------- Dates ----------
function startOfDay(t) { const d = new Date(t); d.setHours(4, 0, 0, 0); if (d.getTime() > t) d.setDate(d.getDate() - 1); return d.getTime(); }
// Les révisions espacées sont dues dès 4 h du matin du jour prévu.
function dueInDays(now, days) { return startOfDay(now) + days * DAY; }
function fmtDate(t) { return new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }); }

// ---------- Cartes ----------
// Une carte est un mot (id du mot) ou un kanji : « k:本:lec » (lecture) et « k:本:ecr » (écriture).
const isKanjiCard = id => id.startsWith('k:');
function addCard(id, now = Date.now()) {
  if (state.cards[id]) return;
  state.cards[id] = { step: -1, due: now, added: now, reviews: 0, lapses: 0 };
}
function removeCard(id) { delete state.cards[id]; }
function grade(id, success, now = Date.now()) {
  const c = state.cards[id];
  c.reviews++;
  c.last = now;
  if (success) {
    c.step = Math.min(c.step + 1, STEPS.length - 1);
    c.due = dueInDays(now, STEPS[c.step]);
  } else {
    c.lapses++;
    c.step = -1;
    c.due = dueInDays(now, 1);
  }
}
function dueIds(now = Date.now()) {
  return Object.entries(state.cards)
    .filter(([, c]) => c.due <= now)
    .sort(([, a], [, b]) => (b.reviews === 0) - (a.reviews === 0) || a.due - b.due)
    .map(([id]) => id);
}
function nextDue() {
  const ds = Object.values(state.cards).map(c => c.due).filter(d => d > Date.now());
  return ds.length ? Math.min(...ds) : null;
}
const isAcquis = c => c && c.step >= ACQUIS;

// ---------- Écriture des mots ----------
// Un mot n'est écrit en kanji que si tous ses kanji sont au programme du N5 ; sinon en kana.
const KANJI_RE = /[\u3400-\u9fff]/g;
function first(s) { return String(s || '').split(/\s*[;；]\s*/)[0]; }
function disp(v) {
  if (v.custom) return v.jp || v.kana;
  const ks = v.jp.match(KANJI_RE) || [];
  return ks.every(k => N5K.has(k)) ? v.jp : first(v.kana);
}
function kata2hira(s) { return s.replace(/[\u30a1-\u30f6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60)); }
function jpNorm(s) { return kata2hira(String(s || '').replace(/[\s　。、．.]/g, '')); }
function jpCorrect(answer, v) {
  const a = jpNorm(answer);
  if (!a) return false;
  return [v.jp, ...String(v.alt || '').split(/[;；]/), ...String(v.kana || '').split(/[;；]/)].some(x => jpNorm(x) === a);
}

// ---------- Correction du mode clavier ----------
const STOP = /^(le|la|les|l|un|une|des|du|de|d|se|s|qqch|qqn|etre|faire)$/;
function norm(s) {
  return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/œ/g, 'oe').replace(/\([^)]*\)/g, ' ').replace(/[~…'’.!?]/g, ' ')
    .replace(/[^a-z0-9 -]/g, ' ').replace(/\s+/g, ' ').trim();
}
function core(s) { return norm(s).split(' ').filter(w => w && !STOP.test(w)).join(' '); }
function senses(fr) { return fr.split(/[;,]/).map(s => s.trim()).filter(Boolean); }
function isCorrect(answer, fr) {
  const a = core(answer);
  if (!a) return false;
  return senses(fr).some(s => { const c = core(s); return c && (c === a || (a.length >= 4 && c.split(' ').includes(a))); });
}

// ---------- Blocs ----------
const blocDone = n => !!state.blocs[n];
const nextBloc = () => BLOCS.find(b => !blocDone(b.n)) || null;
const blocWords = b => [...b.dessin.map(x => x.id), ...b.cartes.map(x => x.id)];
// Mots dessinés en premier, puis les mots en cartes, dans un ordre mélangé à chaque fois.
function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// Fin du rappel : « Je savais » → revient dans 3 jours ; « Pas encore » → demain matin.
// Un mot déjà en révision garde sa progression, sauf s'il est raté.
function validateBloc(b, results, now = Date.now()) {
  for (const id of blocWords(b)) {
    const ok = !!results[id];
    const c = state.cards[id];
    if (!c) state.cards[id] = { step: ok ? 1 : -1, due: dueInDays(now, ok ? 3 : 1), added: now, reviews: 1, lapses: ok ? 0 : 1, last: now };
    else if (!ok) grade(id, false, now);
  }
  for (const kind of ['lec', 'ecr']) {
    const id = `k:${b.kanji}:${kind}`;
    if (!state.cards[id]) state.cards[id] = { step: -1, due: dueInDays(now, 1), added: now, reviews: 0, lapses: 0 };
  }
  state.blocs[b.n] = { done: now, ok: Object.values(results).filter(Boolean).length };
  save();
}

// ---------- Kanji : QCM comme au JLPT ----------
// Kanji qui se ressemblent, pour les mauvaises réponses de la carte « écriture ».
const LOOK = {
  一: '二三', 二: '三工', 三: '二川', 四: '西匹', 五: '王互', 六: '大穴', 七: '匕化', 八: '人入', 九: '丸力', 十: '千干',
  百: '白自', 千: '干午', 万: '方力', 円: '内丹', 時: '持詩', 人: '入八', 上: '土止', 下: '不卜', 土: '士工', 中: '申虫',
  日: '目白', 月: '用肉', 木: '本休', 水: '氷永', 火: '灰炎', 本: '木体', 半: '羊平', 金: '全銀', 女: '安好', 山: '出岩',
  川: '州三', 天: '夫大', 今: '令会', 気: '汽丸', 行: '待後', 男: '田町', 見: '貝目', 食: '良飲', 大: '犬太', 出: '山凶',
  右: '石左', 左: '右在', 北: '比化', 外: '夕処', 生: '先牛', 先: '生洗', 西: '四酉', 学: '字覚', 国: '玉困', 東: '車束',
  南: '幸商', 入: '人八', 子: '字予', 小: '少水', 父: '交文', 母: '毎海', 毎: '母海', 校: '交学', 高: '京商', 語: '話読',
  休: '体木', 車: '東軍', 何: '可河', 電: '雷雪', 聞: '問間', 読: '語続', 午: '牛千', 友: '左反', 白: '百自', 名: '各夕',
  来: '米未', 雨: '両電', 前: '首煎', 後: '彼待', 書: '昼害', 間: '問聞', 話: '語舌', 年: '午牛', 長: '辰張',
};
const pick = a => a[Math.floor(Math.random() * a.length)];
function kanjiWords(k) {
  return VOCAB.filter(v => !v.custom && v.id.startsWith('v') && !/[~〜]/.test(v.jp + v.kana) && disp(v).includes(k) && disp(v) !== first(v.kana));
}
function makeQcm(id) {
  const [, k, kind] = id.split(':');
  const all = kanjiWords(k);
  const studied = all.filter(v => state.cards[v.id]);
  const v = pick(studied.length ? studied : all);
  if (!v) return null;
  const word = disp(v), reading = first(v.kana);
  const opts = new Set();
  let question, answer;
  if (kind === 'lec') {
    answer = reading; opts.add(answer);
    for (const w of shuffle(all)) { if (opts.size >= 4) break; opts.add(first(w.kana)); }
    const pool = shuffle(VOCAB.filter(w => w.id.startsWith('v') && !/[~〜]/.test(w.kana) && Math.abs(first(w.kana).length - reading.length) <= 1 && /^[\u3041-\u3096ー]+$/.test(first(w.kana))));
    for (const w of pool) { if (opts.size >= 4) break; opts.add(first(w.kana)); }
    question = `<div class="q">${esc(word).split(esc(k)).join(`<u>${esc(k)}</u>`)}</div><div class="muted">Comment se lit ce mot ?</div>`;
  } else {
    answer = word; opts.add(answer);
    const swaps = [...(LOOK[k] || ''), ...shuffle(KANJI.map(x => x.k).filter(x => x !== k))];
    for (const s of swaps) { if (opts.size >= 4) break; opts.add(word.split(k).join(s)); }
    question = `<div class="q">${esc(reading)}</div><div class="fr">${esc(v.fr)}</div><div class="muted">Comment s'écrit ce mot ?</div>`;
  }
  return { question, answer, options: shuffle([...opts]), chosen: null, word: v, k };
}

// ---------- Rendu ----------
const $app = document.getElementById('app');
// iOS fait défiler la page à l'ouverture du clavier : on garde le haut de l'écran visible.
function focusTop(el) { el.focus({ preventScroll: true }); window.scrollTo(0, 0); setTimeout(() => window.scrollTo(0, 0), 300); }
// Résultat d'une réponse tapée au clavier : un encadré vert ou rouge bien visible.
function resultBox(ok, typed, answerHtml) {
  return ok
    ? `<div class="res ok"><div class="t"><span class="ic">✓</span>Bien joué !</div>${answerHtml ? `<div class="ans">${answerHtml}</div>` : ''}</div>`
    : `<div class="res ko"><div class="t"><span class="ic">✗</span>Pas encore</div>
      ${typed ? `<div class="line">Tu as écrit : <s>${esc(typed)}</s></div>` : ''}
      ${answerHtml ? `<div class="line">La bonne réponse :</div><div class="ans">${answerHtml}</div>` : ''}</div>`;
}
function h(html) { $app.innerHTML = html; window.scrollTo(0, 0); }
function esc(s) { return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function fmtWhen(t) {
  if (!t) return '';
  const d = new Date(t), now = new Date();
  const hm = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `aujourd'hui à ${hm}`;
  const tom = new Date(now); tom.setDate(now.getDate() + 1);
  if (d.toDateString() === tom.toDateString()) return 'demain';
  return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
}
function wordLine(v, extra = '') {
  const w = disp(v), k = first(v.kana);
  return `<span class="w-jp">${esc(w)}</span>${k !== w ? ` <span class="w-sub jp">${esc(k)}</span>` : ''}${extra}<br><span class="w-sub">${esc(v.fr)}</span>`;
}

function render() {
  const screens = { home, add: addScreen, review: reviewScreen, done: doneScreen, backup: backupScreen,
    bloc: blocScreen, blocs: blocsScreen, recall: recallScreen, recallDone: recallDoneScreen, progress: progressScreen };
  return (screens[ui.screen] || home)();
}
function bindGo() { $app.querySelectorAll('[data-go]').forEach(b => b.onclick = () => { ui.screen = b.dataset.go; render(); }); }

// Accueil en deux sections : 1 · Dessiner, 2 · Réviser. Un seul bouton principal :
// le bloc tant que celui du jour n'est pas fait, puis la révision.
function estimateTotalBlocs() {
  const n5 = VOCAB.filter(v => v.id.startsWith('v')).length;
  const done = BLOCS.filter(x => blocDone(x.n));
  const covered = new Set(done.flatMap(blocWords).filter(id => id.startsWith('v')));
  return done.length + Math.ceil((n5 - covered.size) / MOTS_PAR_BLOC);
}
// Mots ajoutés avant les blocs (leçon 1 de Genki, octobre) : retirés une fois, à la demande de Juliette (janvier 2027).
// On garde les mots d'un bloc fait, les mots perso et tout ce qui a été ajouté depuis l'arrivée des blocs.
const BLOCS_START = Date.UTC(2026, 11, 31, 21, 0);
function dropOldWords() {
  if (state.oldDropped) return;
  for (const [id, c] of Object.entries(state.cards)) {
    if (isKanjiCard(id) || BY_ID[id]?.custom || c.added >= BLOCS_START) continue;
    if (BLOC_OF[id] && blocDone(BLOC_OF[id])) continue;
    delete state.cards[id];
  }
  state.oldDropped = true;
}
function home() {
  const now = Date.now();
  const due = dueIds().length;
  const total = Object.keys(state.cards).length;
  const nd = nextDue();
  const ndCount = nd ? Object.values(state.cards).filter(c => c.due > now && startOfDay(c.due) === startOfDay(nd)).length : 0;
  const nb = nextBloc();
  const doneList = BLOCS.filter(x => blocDone(x.n)).sort((x, y) => state.blocs[y.n].done - state.blocs[x.n].done);
  const last = doneList[0];
  const doneToday = last && state.blocs[last.n].done >= startOfDay(now);
  const exportOld = total > 0 && now - (state.lastExport || state.created) > 7 * DAY;
  const blocFirst = !doneToday && nb;
  const current = doneToday ? last.n : nb ? nb.n : BLOCS.length;
  let dessin;
  if (doneToday) {
    const r = state.blocs[last.n];
    dessin = `<div><span class="done-pill">✓ Bloc ${last.n} fait</span></div>
      <div class="muted">${r.ok} mots sur ${blocWords(last).length} retrouvés.${nb ? ` Prochain : bloc ${nb.n}, ${esc(nb.titre)}.` : ''}</div>
      ${nb ? `<button class="link" data-bloc="${nb.n}">Faire le bloc ${nb.n} en avance</button>` : ''}`;
  } else if (nb) {
    dessin = `<div class="muted">Bloc du jour</div>
      <h2>Bloc ${nb.n} : ${esc(nb.titre)}</h2>
      <div class="muted">${nb.dessin.length} mots à dessiner · ${nb.cartes.length} en cartes · kanji <span class="jp">${esc(nb.kanji)}</span> · 15 min</div>
      <button class="primary" data-bloc="${nb.n}">Commencer le bloc ${nb.n}</button>`;
  } else {
    dessin = `<h2>Tous les blocs prévus sont faits</h2><div class="muted">Les blocs suivants arrivent bientôt.</div>`;
  }
  const revCls = blocFirst ? '' : 'primary';

  let revision;
  if (due) {
    revision = `<div class="row" style="align-items:flex-end"><div style="flex:none" class="count">${due}</div><div>${due === 1 ? 'mot à revoir' : 'mots à revoir'} aujourd'hui</div></div>
      <div class="muted">Des mots de tes blocs déjà faits qui reviennent juste avant que tu les oublies.</div>
      <button class="${revCls}" data-start>Réviser ${due === 1 ? 'le mot' : `les ${due} mots`}</button>`;
  } else if (total) {
    revision = `<h2>Rien à revoir 🎉</h2>
      ${nd ? `<div class="muted">Prochaine révision ${fmtWhen(nd)} (${ndCount} ${ndCount > 1 ? 'mots' : 'mot'}).</div>` : ''}
      <button data-practice>S'entraîner quand même</button>`;
  } else {
    revision = `<h2>Rien à revoir pour l'instant</h2><div class="muted">Les mots de tes blocs arriveront ici.</div>`;
  }
  h(`
    <div class="top"><h1>N5 · bloc ${current} sur ~${estimateTotalBlocs()}</h1><span></span></div>
    ${ui.flash ? `<div class="notice">${esc(ui.flash)}</div>` : ''}
    <div class="sec-title">1 · Dessiner</div>
    <section class="panel sec">${dessin}<button class="link" data-go="blocs">Tous les blocs</button></section>
    <div class="sec-title">2 · Réviser</div>
    <section class="panel sec">${revision}</section>
    ${exportOld ? `<div class="notice">Pense à exporter ta sauvegarde : sur iPhone, les données d'un site peuvent être effacées. <button class="link" data-go="backup">Exporter</button></div>` : ''}
    <div class="foot"><button class="link" data-go="add">+ Mot Genki</button><button class="link" data-go="progress">Progression</button><button class="link" data-go="backup">Sauvegarde</button></div>`);
  bindGo();
  $app.querySelectorAll('[data-bloc]').forEach(b => b.onclick = () => { ui.bloc = +b.dataset.bloc; ui.screen = 'bloc'; render(); });
  const st = $app.querySelector('[data-start]');
  if (st) st.onclick = () => startSession(false);
  const pr = $app.querySelector('[data-practice]');
  if (pr) pr.onclick = () => startSession(true);
  ui.flash = '';
}

// Bouton de l'écran de révision pour passer du mode Clavier au mode Rapide.
function modeBtn() { return `<button class="link" id="mode">${state.mode === 'clavier' ? 'Clavier' : 'Rapide'} ⇄</button>`; }
function bindMode(rerender) {
  const m = $app.querySelector('#mode');
  if (m) m.onclick = () => { state.mode = state.mode === 'clavier' ? 'rapide' : 'clavier'; save(); rerender(); };
}

// ---------- Écran d'un bloc ----------
function blocScreen() {
  const b = BLOCS.find(x => x.n === ui.bloc);
  const k = K_BY[b.kanji] || { fr: '', on: [], kun: [] };
  const done = state.blocs[b.n];
  h(`
    <div class="top"><button class="link" data-go="home">‹ Accueil</button><span class="muted">${done ? "Bloc fait" : "À faire"}</span></div>
    <h1>Bloc ${b.n} : ${esc(b.titre)}</h1>
    ${done ? `<div class="notice">Validé le ${fmtDate(done.done)} : ${done.ok} mots sur ${blocWords(b).length} retrouvés.</div>` : ''}
    <section class="panel">
      <p><strong>La scène :</strong> ${esc(b.scene)}</p>
      ${b.devant ? `<p><strong>Devant / derrière :</strong> ${esc(b.devant)}</p>` : ''}
      <p class="muted"><strong>Technique :</strong> ${esc(b.technique)}</p>
    </section>
    <h2>À dessiner</h2>
    <ul class="words plain">
      ${b.dessin.map(x => `<li>${wordLine(BY_ID[x.id])}<div class="role">${esc(x.role)}</div></li>`).join('')}
    </ul>
    <h2>En cartes</h2>
    <ul class="words plain">
      ${b.cartes.map(x => `<li>${wordLine(BY_ID[x.id])}${x.aide ? `<div class="role">${esc(x.aide)}</div>` : ''}</li>`).join('')}
    </ul>
    <section class="panel kanji-box">
      <div class="kanji-big jp">${esc(b.kanji)}</div>
      <div><strong>${esc(k.fr)}</strong><div class="muted jp">${esc([...k.kun, ...k.on].map(r => r.replace(/[.-]/g, '')).filter((r, i, a) => a.indexOf(r) === i).slice(0, 4).join('、'))}</div>
      <p>${esc(b.astuce)}</p></div>
    </section>
    <p class="muted">Déroulé : lis les mots à voix haute (1 min), dessine la scène en écrivant le mot en kana à côté de chaque objet (12 min), puis fais le rappel ci-dessous.</p>
    <div class="sticky">
      <button class="primary" id="recall">${done ? 'Refaire le rappel (entraînement)' : "J'ai fini le dessin : rappel"}</button>
    </div>`);
  bindGo();
  $app.querySelector('#recall').onclick = () => {
    ui.recall = { n: b.n, practice: !!done, items: [...shuffle(b.dessin.map(x => x.id)), ...shuffle(b.cartes.map(x => x.id))], i: 0, revealed: false, results: {}, answer: '', verdict: null };
    ui.screen = 'recall'; render();
  };
}

function blocsScreen() {
  h(`
    <div class="top"><button class="link" data-go="home">‹ Accueil</button><h1>Blocs</h1><span></span></div>
    <ul class="words">
      ${BLOCS.map(b => `<li><button class="list-item" data-bloc="${b.n}">
        <span>Bloc ${b.n} : ${esc(b.titre)} ${blocDone(b.n) ? '<span class="tag">fait</span>' : ''}<br>
        <span class="w-sub jp">${blocWords(b).map(id => esc(disp(BY_ID[id]))).join('・')}</span></span></button></li>`).join('')}
    </ul>
    <p class="muted">Les blocs suivants seront ajoutés au fur et à mesure.</p>`);
  bindGo();
  $app.querySelectorAll('[data-bloc]').forEach(b => b.onclick = () => { ui.bloc = +b.dataset.bloc; ui.screen = 'bloc'; render(); });
}

// ---------- Rappel de fin de bloc ----------
// Le français s'affiche, tu dis le mot japonais, tu révèles et tu te notes.
function recallScreen() {
  const r = ui.recall;
  const b = BLOCS.find(x => x.n === r.n);
  if (r.i >= r.items.length) {
    if (!r.practice) validateBloc(b, r.results);
    ui.screen = 'recallDone'; return render();
  }
  const id = r.items[r.i], v = BY_ID[id];
  const d = b.dessin.find(x => x.id === id);
  const kb = state.mode === 'clavier';
  const pct = Math.round(100 * r.i / r.items.length);
  const back = r.revealed && !(kb && r.verdict !== null) ? `<div class="q">${esc(disp(v))}</div>${first(v.kana) !== disp(v) ? `<div class="kana">${esc(first(v.kana))}</div>` : ''}` : '';
  let controls;
  if (!r.revealed) {
    controls = kb ? `
      <form id="f"><input type="text" id="ans" lang="ja" placeholder="En kana ou en kanji" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done"></form>
      <div class="row"><button id="show">Voir le mot</button><button class="primary" id="check">Valider</button></div>`
      : `<button class="primary" id="show">Voir le mot</button>`;
  } else if (kb && r.verdict !== null) {
    controls = `
      ${resultBox(r.verdict, r.answer, `<span class="jp">${esc(disp(v))}</span>${first(v.kana) !== disp(v) ? ` <span class="kana-s">${esc(first(v.kana))}</span>` : ''}`)}
      ${r.verdict ? '' : '<button class="link" id="override" style="align-self:center">J\'avais raison</button>'}
      <button class="${r.verdict ? 'ok' : 'primary'}" id="next">Continuer</button>`;
  } else {
    controls = `<div class="row"><button class="ko" id="no">Pas encore</button><button class="ok" id="yes">Je savais</button></div>`;
  }
  h(`
    <div class="top"><button class="link" id="quit">‹ Arrêter</button>${r.revealed ? '' : modeBtn()}<span class="muted" style="text-align:right">Rappel bloc ${r.n}${r.practice ? ' (entraînement)' : ''} · ${r.i + 1} / ${r.items.length}</span></div>
    <div class="progress"><div style="width:${pct}%"></div></div>
    <section class="card${kb ? ' compact' : ''}">
      <div class="fr" style="font-size:30px">${esc(v.fr)}</div>
      ${d ? `<div class="muted">${r.hint || r.revealed ? `Dans ta scène : ${esc(d.role)}` : '<button class="link" id="hint">Indice : son rôle dans la scène</button>'}</div>` : '<div class="muted">Mot en cartes</div>'}
      <div lang="ja">${back}</div>
    </section>
    <div class="${kb && (!r.revealed || r.verdict !== null) ? 'typing' : 'sticky'}">${controls}</div>`);
  $app.querySelector('#quit').onclick = () => {
    if (r.i && !r.practice && !confirm('Arrêter le rappel ? Le bloc ne sera pas validé.')) return;
    ui.screen = 'bloc'; render();
  };
  bindMode(recallScreen);
  const hint = $app.querySelector('#hint');
  if (hint) hint.onclick = () => { r.hint = true; recallScreen(); };
  const next = ok => { r.results[id] = ok; r.i++; r.revealed = false; r.hint = false; r.answer = ''; r.verdict = null; recallScreen(); };
  const show = $app.querySelector('#show');
  if (show) show.onclick = () => { r.revealed = true; r.verdict = null; r.answer = ''; recallScreen(); };
  if (kb && !r.revealed) {
    const inp = $app.querySelector('#ans');
    focusTop(inp);
    const check = () => { r.answer = inp.value.trim(); if (!r.answer) return; r.verdict = jpCorrect(r.answer, v); r.revealed = true; recallScreen(); };
    $app.querySelector('#f').onsubmit = e => { e.preventDefault(); check(); };
    $app.querySelector('#check').onclick = check;
  }
  const nx = $app.querySelector('#next');
  if (nx) nx.onclick = () => next(r.verdict);
  const o = $app.querySelector('#override');
  if (o) o.onclick = () => next(true);
  const y = $app.querySelector('#yes');
  if (y) { y.onclick = () => next(true); $app.querySelector('#no').onclick = () => next(false); }
}

function recallDoneScreen() {
  const r = ui.recall;
  const b = BLOCS.find(x => x.n === r.n);
  const ok = Object.values(r.results).filter(Boolean).length, n = r.items.length;
  const missed = r.items.filter(id => !r.results[id]);
  const nb = nextBloc();
  h(`
    <h1>${r.practice ? 'Rappel terminé' : `Bloc ${b.n} validé`}</h1>
    <div class="stats">
      <section class="panel"><h2 style="color:var(--ok)">${ok}</h2><div class="muted">retrouvés</div></section>
      <section class="panel"><h2 style="color:var(--ko)">${n - ok}</h2><div class="muted">pas encore</div></section>
    </div>
    ${r.practice ? '<p class="muted">Entraînement : tes dates de révision ne changent pas.</p>' : `
    <p>Les ${n} mots sont dans tes révisions. ${missed.length ? 'Ceux que tu n\'as pas retrouvés reviennent demain matin, les autres dans 3 jours.' : 'Ils reviennent dans 3 jours.'}</p>
    <p>Kanji <span class="jp">${esc(b.kanji)}</span> débloqué : ses cartes de lecture et d'écriture arrivent demain.</p>`}
    ${missed.length ? `<ul class="words plain">${missed.map(id => `<li>${wordLine(BY_ID[id])}</li>`).join('')}</ul>` : ''}
    <p class="muted">Demain matin, regarde ton dessin sans les étiquettes et retrouve les mots.</p>
    <div class="sticky">
      <button class="primary" data-go="home">Retour à l'accueil</button>
      ${nb && !r.practice ? `<button data-bloc="${nb.n}">Voir le bloc ${nb.n}</button>` : ''}
    </div>`);
  bindGo();
  $app.querySelectorAll('[data-bloc]').forEach(x => x.onclick = () => { ui.bloc = +x.dataset.bloc; ui.screen = 'bloc'; render(); });
}

// ---------- Progression ----------
function progressScreen() {
  const n5 = VOCAB.filter(v => v.id.startsWith('v'));
  const cards = state.cards;
  const acquis = n5.filter(v => isAcquis(cards[v.id])).length;
  const enCours = n5.filter(v => cards[v.id] && !isAcquis(cards[v.id])).length;
  const extra = VOCAB.filter(v => !v.id.startsWith('v') && cards[v.id]).length;
  const doneBlocs = BLOCS.filter(b => blocDone(b.n));
  const kUnlocked = KANJI.filter(k => cards[`k:${k.k}:lec`]);
  const kAcquis = kUnlocked.filter(k => isAcquis(cards[`k:${k.k}:lec`]) && isAcquis(cards[`k:${k.k}:ecr`])).length;
  // Projection : mots N5 pas encore couverts par un bloc fait, 8 par bloc, au rythme réel (5 par semaine par défaut).
  const covered = new Set(doneBlocs.flatMap(blocWords).filter(id => id.startsWith('v')));
  const left = n5.length - covered.size;
  const blocsLeft = Math.ceil(left / MOTS_PAR_BLOC);
  const firstDone = Math.min(...doneBlocs.map(b => state.blocs[b.n].done));
  const weeks = doneBlocs.length ? (Date.now() - firstDone) / (7 * DAY) : 0;
  const rate = weeks >= 2 ? Math.max(doneBlocs.length / weeks, 0.5) : BLOCS_PAR_SEMAINE;
  const end = Date.now() + (blocsLeft / rate) * 7 * DAY;
  const pct = x => Math.round(100 * x / n5.length);
  h(`
    <div class="top"><button class="link" data-go="home">‹ Accueil</button><h1>Progression</h1><span></span></div>
    <section class="panel">
      <div class="big">${acquis}</div><div>mots acquis sur ${n5.length}</div>
      <div class="bar"><div class="b-ok" style="width:${pct(acquis)}%"></div><div class="b-mid" style="width:${pct(enCours)}%"></div></div>
      <div class="muted">${enCours} en cours d'apprentissage${extra ? ` · ${extra} mots Genki ou perso en plus` : ''}</div>
    </section>
    <div class="stats">
      <section class="panel"><h2>${doneBlocs.length}</h2><div class="muted">blocs faits (${blocsLeft} restants environ)</div></section>
      <section class="panel"><h2>${kUnlocked.length} / ${KANJI.length}</h2><div class="muted">kanji débloqués, ${kAcquis} acquis</div></section>
    </div>
    <section class="panel">
      <h2>Fin des blocs prévue vers le ${fmtDate(end)}</h2>
      <p class="muted">Au rythme de ${rate.toFixed(1).replace('.', ',')} blocs par semaine${weeks >= 2 ? ' (ton rythme réel)' : ' (rythme prévu)'}. Un mot est acquis environ 2 mois après son bloc. Examen visé : ${fmtDate(EXAM)}.</p>
      ${end > EXAM.getTime() ? '<div class="notice">À ce rythme, les derniers blocs tombent après l\'examen.</div>' : ''}
    </section>
    <p class="muted">Un mot est « acquis » quand tu l'as retrouvé 35 jours après la révision précédente, soit 5 réussites d'affilée. Il revient ensuite tous les 80 jours. Une erreur le renvoie au début.</p>`);
  bindGo();
}

// ---------- Ajout de mots (Genki ou perso) ----------
function wordsForView() {
  const q = core(ui.query) || '';
  const qRaw = ui.query.trim();
  if (qRaw) {
    const qj = jpNorm(qRaw);
    return VOCAB.filter(v => v.alt.includes(qRaw) || v.jp.includes(qRaw) || jpNorm(v.kana).includes(qj) || (q && core(v.fr).includes(q)));
  }
  if (ui.lesson === 'autres') return VOCAB.filter(v => !v.l || v.l > 12);
  return VOCAB.filter(v => v.l === ui.lesson);
}
function statusTag(v) {
  if (v.custom) return ' <span class="tag">mot perso</span>';
  const n = BLOC_OF[v.id];
  if (n) return ` <span class="tag ${blocDone(n) ? '' : 'later'}">${blocDone(n) ? `dessiné au bloc ${n}` : `bloc ${n}`}</span>`;
  if (v.id.startsWith('v')) return ' <span class="tag later">liste N5</span>';
  return '';
}
function exactMatches(qRaw) {
  const qj = jpNorm(qRaw);
  if (!qj || !/[\u3040-\u30ff\u3400-\u9fff]/.test(qRaw)) return null;
  return VOCAB.filter(v => [v.jp, ...v.alt.split(/[;；]/), ...v.kana.split(/[;；]/)].some(x => jpNorm(x) === qj));
}

// Les mots cochés restent en attente (ui.pending) jusqu'au bouton « Ajouter » ;
// décocher un mot déjà ajouté le retire tout de suite.
function addScreen() {
  const list = wordsForView();
  const on = v => !!state.cards[v.id] || ui.pending.has(v.id);
  const allOn = list.length && list.every(on);
  const n = ui.pending.size;
  const qRaw = ui.query.trim();
  const exact = exactMatches(qRaw);
  let banner = '';
  if (exact && exact.length) {
    const v = exact[0], b = BLOC_OF[v.id];
    banner = `<div class="notice">« ${esc(qRaw)} » est déjà dans ${v.id.startsWith('v') ? 'la liste N5' : v.custom ? 'tes mots perso' : 'les mots Genki'}${b ? (blocDone(b) ? `, dessiné au bloc ${b}` : `, prévu au bloc ${b}`) : ''}${state.cards[v.id] ? ', et déjà dans tes révisions' : ''}.</div>`;
  } else if (exact) {
    const isKana = /^[\u3040-\u30ffー]+$/.test(qRaw);
    banner = `<form class="panel newword" id="nw">
      <div><strong>« ${esc(qRaw)} » n'est pas dans la liste N5.</strong> Ajoute-le comme mot perso :</div>
      <input type="text" id="nw-kana" lang="ja" placeholder="Lecture en kana" value="${isKana ? esc(qRaw) : ''}" required>
      <input type="text" id="nw-jp" lang="ja" placeholder="Écriture en kanji (facultatif)" value="${isKana ? '' : esc(qRaw)}">
      <input type="text" id="nw-fr" placeholder="Traduction" required>
      <select id="nw-l"><option value="">Leçon Genki…</option>${LESSONS.map(l => `<option value="${l}">Leçon ${l}</option>`).join('')}</select>
      <button class="primary" type="submit">Ajouter à mes révisions</button>
    </form>`;
  }
  h(`
    <div class="top"><button class="link" id="back">‹ Accueil</button><h1>Ajouter un mot</h1><span></span></div>
    <input type="search" id="q" lang="ja" placeholder="Tape le mot de Genki : いぬ, 犬, chien…" value="${esc(ui.query)}" autocomplete="off">
    ${banner}
    ${ui.query ? '' : `<div class="chips" role="group">
      ${LESSONS.map(l => `<button data-l="${l}" aria-pressed="${ui.lesson === l}">Leçon ${l}</button>`).join('')}
      <button data-l="autres" aria-pressed="${ui.lesson === 'autres'}">Autres mots N5</button>
    </div>`}
    <div class="row"><span class="muted" id="count"></span>
      ${list.length ? `<button class="link" id="all" style="text-align:right">${allOn ? 'Tout décocher' : 'Tout cocher'}</button>` : ''}</div>
    <ul class="words">
      ${list.map(v => `<li><label><input type="checkbox" data-id="${v.id}" ${on(v) ? 'checked' : ''}>
        <span>${wordLine(v, statusTag(v) + (state.cards[v.id] ? ' <span class="tag">en révision</span>' : ''))}</span></label></li>`).join('')}
    </ul>
    ${list.length || exact ? '' : '<p class="muted">Aucun mot trouvé.</p>'}
    <div class="sticky"><button class="primary" id="commit"></button></div>`);
  const refresh = () => {
    const k = ui.pending.size;
    const nOn = list.filter(on).length;
    $app.querySelector('#count').textContent = `${list.length} mot${list.length > 1 ? 's' : ''} · ${nOn} coché${nOn > 1 ? 's' : ''}`;
    const b = $app.querySelector('#commit');
    b.disabled = !k;
    b.textContent = k ? `Ajouter ${k} mot${k > 1 ? 's' : ''} à mes révisions` : 'Coche les mots vus dans Genki';
  };
  refresh();
  $app.querySelector('#back').onclick = () => {
    if (n && !confirm(`Quitter sans ajouter les ${ui.pending.size} mots cochés ?`)) return;
    ui.pending.clear(); ui.query = ''; ui.screen = 'home'; render();
  };
  $app.querySelector('#commit').onclick = () => {
    const now = Date.now(), k = ui.pending.size;
    ui.pending.forEach(id => addCard(id, now));
    ui.pending.clear(); save();
    ui.flash = `${k} mot${k > 1 ? 's' : ''} ajouté${k > 1 ? 's' : ''} : tu peux les réviser dès maintenant.`;
    ui.query = ''; ui.screen = 'home'; render();
  };
  const nw = $app.querySelector('#nw');
  if (nw) nw.onsubmit = e => {
    e.preventDefault();
    const kana = $app.querySelector('#nw-kana').value.trim(), fr = $app.querySelector('#nw-fr').value.trim();
    if (!kana || !fr) return;
    const jp = $app.querySelector('#nw-jp').value.trim() || kana;
    const l = +$app.querySelector('#nw-l').value || null;
    const v = { id: 'p' + Date.now().toString(36), jp, alt: jp, kana, fr, l, custom: true };
    state.custom.push(v); addVocab(v); addCard(v.id); save();
    ui.flash = `« ${jp} » ajouté à tes mots perso : tu peux le réviser dès maintenant.`;
    ui.query = ''; ui.screen = 'home'; render();
  };
  const q = $app.querySelector('#q');
  q.oninput = () => { ui.query = q.value; const pos = q.selectionStart; addScreen(); const nq = $app.querySelector('#q'); nq.focus(); nq.setSelectionRange(pos, pos); };
  $app.querySelectorAll('[data-l]').forEach(b => b.onclick = () => { ui.lesson = b.dataset.l === 'autres' ? 'autres' : +b.dataset.l; addScreen(); });
  $app.querySelectorAll('input[data-id]').forEach(cb => cb.onchange = () => {
    const id = cb.dataset.id, c = state.cards[id];
    if (cb.checked) { if (!c) ui.pending.add(id); }
    else if (ui.pending.has(id)) ui.pending.delete(id);
    else if (c.reviews === 0 || confirm('Retirer ce mot et sa progression ?')) { removeCard(id); save(); return addScreen(); }
    else cb.checked = true;
    refresh();
  });
  const all = $app.querySelector('#all');
  if (all) all.onclick = () => {
    if (allOn) {
      const added = list.filter(v => state.cards[v.id]);
      const reviewed = added.filter(v => state.cards[v.id].reviews > 0).length;
      if (added.length && !confirm(`Retirer ${added.length} mots déjà ajoutés${reviewed ? `, dont ${reviewed} déjà révisés` : ''} ?`)) return;
      list.forEach(v => { ui.pending.delete(v.id); removeCard(v.id); });
      save();
    } else list.forEach(v => { if (!state.cards[v.id]) ui.pending.add(v.id); });
    addScreen();
  };
}

// ---------- Session de révision ----------
// Entraînement libre : les cartes les plus proches de leur prochaine révision, sans toucher au planning.
function startSession(practice) {
  const ids = practice
    ? Object.entries(state.cards).sort(([, a], [, b]) => a.due - b.due).slice(0, PRACTICE).map(([id]) => id)
    : dueIds();
  ui.session = { practice, queue: ids, retried: new Set(), i: 0, total: ids.length, ok: 0, ko: 0, revealed: false, answer: '', verdict: null, qcm: null };
  ui.screen = 'review';
  render();
}

function reviewScreen() {
  const s = ui.session;
  if (s.i >= s.queue.length) { ui.screen = 'done'; return render(); }
  const id = s.queue[s.i];
  if (isKanjiCard(id)) return kanjiScreen();
  const v = BY_ID[id];
  const pct = Math.round(100 * Math.min(s.i, s.total) / Math.max(s.total, 1));
  const back = s.revealed ? `
      ${first(v.kana) !== disp(v) ? `<div class="kana">${esc(first(v.kana))}</div>` : ''}
      <div class="fr">${esc(v.fr)}</div>
      <div class="muted">${BLOC_OF[id] ? `Bloc ${BLOC_OF[id]}` : v.custom ? 'Mot perso' : v.l ? `Genki leçon ${v.l}` : 'Liste N5'}</div>` : '';
  // En mode clavier, le mot et le champ restent en haut de l'écran pour rester visibles au-dessus du clavier.
  const typing = state.mode === 'clavier';
  let controls;
  if (state.mode === 'clavier') {
    controls = s.revealed ? `
      ${resultBox(s.verdict, s.answer, '')}
      ${s.verdict ? '' : '<button class="link" id="override" style="align-self:center">J\'avais raison</button>'}
      <button class="${s.verdict ? 'ok' : 'primary'}" id="next">Continuer</button>` : `
      <form id="f"><input type="text" id="ans" placeholder="Traduction en français" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done"></form>
      <div class="row"><button id="idk">Je ne sais pas</button><button class="primary" id="check">Valider</button></div>`;
  } else {
    controls = s.revealed ? `
      <div class="row"><button class="ko" id="no">Je ne savais pas</button><button class="ok" id="yes">Je savais</button></div>` : `
      <button class="primary" id="show">Voir la réponse</button>`;
  }
  h(`
    <div class="top"><button class="link" id="quit">‹ Arrêter</button>${s.revealed ? '' : modeBtn()}<span class="muted" style="text-align:right">${Math.min(s.i + 1, s.queue.length)} / ${s.queue.length}</span></div>
    <div class="progress"><div style="width:${pct}%"></div></div>
    <section class="card${typing ? ' compact' : ''}" lang="ja"><div class="q">${esc(disp(v))}</div><div lang="fr">${back}</div></section>
    <div class="${typing ? 'typing' : 'sticky'}">${controls}</div>`);
  $app.querySelector('#quit').onclick = () => { ui.screen = s.ok + s.ko ? 'done' : 'home'; render(); };
  bindMode(reviewScreen);
  if (state.mode === 'clavier') {
    if (!s.revealed) {
      const inp = $app.querySelector('#ans');
      focusTop(inp);
      const check = () => { s.answer = inp.value.trim(); if (!s.answer) return; s.verdict = isCorrect(s.answer, v.fr); s.revealed = true; reviewScreen(); };
      $app.querySelector('#f').onsubmit = e => { e.preventDefault(); check(); };
      $app.querySelector('#check').onclick = check;
      $app.querySelector('#idk').onclick = () => { s.answer = ''; s.verdict = false; s.revealed = true; reviewScreen(); };
    } else {
      $app.querySelector('#next').onclick = () => answerAndNext(id, s.verdict);
      const o = $app.querySelector('#override');
      if (o) o.onclick = () => answerAndNext(id, true);
    }
  } else if (!s.revealed) {
    $app.querySelector('#show').onclick = () => { s.revealed = true; reviewScreen(); };
  } else {
    $app.querySelector('#yes').onclick = () => answerAndNext(id, true);
    $app.querySelector('#no').onclick = () => answerAndNext(id, false);
  }
}
function answerAndNext(id, ok) {
  const s = ui.session;
  record(id, ok); s.i++; s.revealed = false; s.answer = ''; s.verdict = null; s.qcm = null; reviewScreen();
}

// Carte kanji : 4 réponses, comme au JLPT. La question est tirée une fois par passage.
function kanjiScreen() {
  const s = ui.session, id = s.queue[s.i];
  if (!s.qcm) s.qcm = makeQcm(id);
  const q = s.qcm;
  if (!q) { s.i++; return reviewScreen(); }
  const pct = Math.round(100 * Math.min(s.i, s.total) / Math.max(s.total, 1));
  const answered = q.chosen !== null;
  const kinfo = K_BY[q.k] || { fr: '' };
  h(`
    <div class="top"><button class="link" id="quit">‹ Arrêter</button><span class="muted" style="text-align:right">Kanji ${esc(q.k)} · ${Math.min(s.i + 1, s.queue.length)} / ${s.queue.length}</span></div>
    <div class="progress"><div style="width:${pct}%"></div></div>
    <section class="card" lang="ja">${q.question}
      ${answered ? `<div class="muted" lang="fr"><span class="jp">${esc(disp(q.word))}</span> (${esc(first(q.word.kana))}) : ${esc(q.word.fr)} · <span class="jp">${esc(q.k)}</span> = ${esc(kinfo.fr)}</div>` : ''}
    </section>
    <div class="qcm">
      ${q.options.map((o, i) => `<button class="jp ${answered ? (o === q.answer ? 'ok' : o === q.chosen ? 'ko' : '') : ''}" data-o="${i}" ${answered ? 'disabled' : ''}>${esc(o)}</button>`).join('')}
    </div>
    <div class="sticky">${answered ? `<div class="verdict ${q.chosen === q.answer ? 'ok' : 'ko'}">${q.chosen === q.answer ? 'Correct' : 'Pas tout à fait'}</div><button class="primary" id="next">Continuer</button>` : ''}</div>`);
  $app.querySelector('#quit').onclick = () => { ui.screen = s.ok + s.ko ? 'done' : 'home'; render(); };
  $app.querySelectorAll('[data-o]').forEach(b => b.onclick = () => { q.chosen = q.options[+b.dataset.o]; kanjiScreen(); });
  const nx = $app.querySelector('#next');
  if (nx) nx.onclick = () => answerAndNext(id, q.chosen === q.answer);
}

// Une carte ratée revient une fois en fin de session ; seule la première réponse compte pour l'espacement.
function record(id, ok) {
  const s = ui.session;
  if (s.retried.has(id)) return;
  if (!s.practice) grade(id, ok);
  ok ? s.ok++ : s.ko++;
  if (!ok) { s.retried.add(id); s.queue.push(id); }
  save();
}

function doneScreen() {
  const s = ui.session;
  const nd = nextDue();
  h(`
    <h1>Session terminée</h1>
    <div class="stats">
      <section class="panel"><h2 style="color:var(--ok)">${s.ok}</h2><div class="muted">réussies</div></section>
      <section class="panel"><h2 style="color:var(--ko)">${s.ko}</h2><div class="muted">${s.practice ? 'à retravailler' : 'à revoir demain'}</div></section>
    </div>
    ${dueIds().length ? `<p>Il reste ${dueIds().length} révisions dues.</p>` : nd ? `<p class="muted">Prochaine révision ${fmtWhen(nd)}.</p>` : ''}
    <div class="sticky"><button class="primary" data-go="home">Retour à l'accueil</button></div>`);
  bindGo();
}

// ---------- Sauvegarde ----------
function backupScreen() {
  h(`
    <div class="top"><button class="link" data-go="home">‹ Accueil</button><h1>Sauvegarde</h1><span></span></div>
    <p>Ta progression (révisions, blocs faits et mots perso) est enregistrée uniquement sur ce téléphone. Exporte-la chaque semaine dans Fichiers ou iCloud Drive pour ne rien perdre.</p>
    <p class="muted">Dernier export : ${state.lastExport ? new Date(state.lastExport).toLocaleDateString('fr-FR') : 'jamais'}</p>
    <button class="primary" id="exp">Exporter ma progression</button>
    <label class="btn" style="text-align:center">Importer une sauvegarde<input type="file" id="imp" accept="application/json,.json" hidden></label>`);
  bindGo();
  $app.querySelector('#exp').onclick = async () => {
    const data = JSON.stringify({ app: 'n5-revisions', exported: Date.now(), state }, null, 1);
    const name = `n5-sauvegarde-${new Date().toISOString().slice(0, 10)}.json`;
    const file = new File([data], name, { type: 'application/json' });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: name });
      else { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click(); }
      state.lastExport = Date.now(); save(); backupScreen();
    } catch (e) { if (e.name !== 'AbortError') alert('Export impossible : ' + e.message); }
  };
  $app.querySelector('#imp').onchange = async e => {
    try {
      const d = JSON.parse(await e.target.files[0].text());
      if (d.app !== 'n5-revisions' || !d.state || !d.state.cards) throw new Error('fichier non reconnu');
      if (!confirm(`Remplacer la progression actuelle par cette sauvegarde (${Object.keys(d.state.cards).length} cartes) ?`)) return;
      localStorage.setItem(STORE, JSON.stringify(d.state));
      location.reload();
    } catch (err) { alert('Import impossible : ' + err.message); }
  };
}

// ---------- Démarrage ----------
function addVocab(v) { VOCAB.push(v); BY_ID[v.id] = v; }
async function init() {
  const get = async f => (await fetch(f)).json();
  const [voc, kan, blo] = await Promise.all([get('data/vocab.json'), get('data/kanji.json'), get('data/blocs.json')]);
  VOCAB = voc.vocab;
  BY_ID = Object.fromEntries(VOCAB.map(v => [v.id, v]));
  state.custom.forEach(addVocab);
  KANJI = kan.kanji;
  K_BY = Object.fromEntries(KANJI.map(k => [k.k, k]));
  N5K = new Set(KANJI.map(k => k.k));
  BLOCS = blo.blocs;
  for (const b of BLOCS) for (const id of blocWords(b)) BLOC_OF[id] = BLOC_OF[id] || b.n;
  for (const id of Object.keys(state.cards)) if (!isKanjiCard(id) && !BY_ID[id]) delete state.cards[id];
  dropOldWords();
  save();
  render();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ui.screen === 'home') home(); });
}
init().catch(e => h(`<p>Impossible de charger l'app : ${esc(e.message)}</p>`));
