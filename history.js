/* Progress history: keeps a short record of each session in this browser, and draws it.
   Each record: { id, at, secs, bpm, kind, cam, level, swing, steady, blue, read, done }
   swing in beats a minute, steady and blue 0..1, read = seconds the pulse was readable. */
(function (root) {
  'use strict';
  const HKEY = 'resonance-lamp.history.v1', MAX = 1000;
  const $ = id => document.getElementById(id);

  function load() {
    try {
      const a = JSON.parse(localStorage.getItem(HKEY) || '[]');
      return Array.isArray(a) ? a.filter(r => r && r.at > 0 && r.secs > 0 && r.bpm > 0).sort((x, y) => x.at - y.at) : [];
    } catch (e) { return []; }
  }
  function store(a) { try { localStorage.setItem(HKEY, JSON.stringify(a.slice(-MAX))); return true; } catch (e) { return false; } }
  function add(rec) {
    rec.id = rec.at + '-' + Math.random().toString(36).slice(2, 7);
    const ok = store(load().concat(rec));
    try { if (ok && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) {}
    return ok;
  }

  // ---------- figures ----------
  const dayKey = d => d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
  function stats(a, now) {
    const days = new Set(a.map(r => dayKey(new Date(r.at))));
    const d = new Date(now); d.setHours(12, 0, 0, 0);
    if (!days.has(dayKey(d))) d.setDate(d.getDate() - 1);        // today not done yet: the run still stands
    let streak = 0;
    while (days.has(dayKey(d))) { streak++; d.setDate(d.getDate() - 1); }
    const from = new Date(now); from.setHours(0, 0, 0, 0); from.setDate(from.getDate() - 6);
    return { week: a.filter(r => r.at >= from.getTime()).length, minutes: Math.round(a.reduce((s, r) => s + r.secs, 0) / 60), streak };
  }
  const MEASURES = {
    swing: { get: r => r.swing, text: v => v.toFixed(1), unit: 'beats a minute', note: 'How far your heart rate rose and fell with each breath, on average. A bigger swing is a stronger response.' },
    blue: { get: r => r.blue * 100, text: v => Math.round(v) + '%', unit: 'of readable time', note: 'Depends on the difficulty you chose, so compare sessions at the same level.' }
  };
  // Pace tests run at five paces on purpose, so they are listed but not part of the trend.
  const charted = a => a.filter(r => r.kind !== 'test' && r.cam && r.read >= 30);

  // ---------- drawing ----------
  let measure = 'swing', all = false, undo = null;
  const dateText = at => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const fullDate = at => new Date(at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const mins = s => (s < 60 ? Math.round(s) + ' s' : (s / 60).toFixed(1).replace(/\.0$/, '') + ' min');
  const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const svg = (tag, at) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in at) e.setAttribute(k, at[k]); return e; };

  function drawChart(a) {
    const box = $('histChart'), M = MEASURES[measure], rows = charted(a).slice(-30), read = $('histRead');
    box.textContent = '';
    $('histNote').textContent = M.note;
    if (rows.length < 2) {
      read.textContent = '';
      box.appendChild(make('p', 'hint', rows.length ? 'One session with a pulse reading so far. The trend line starts after your second.' : 'The trend line starts after two sessions with a pulse reading.'));
      return;
    }
    const W = 340, H = 170, L = 34, R = 14, T = 12, B = 26, vals = rows.map(M.get);
    const step = measure === 'blue' ? 50 : [1, 2, 5, 10, 20].find(s => Math.max(...vals) / s <= 4) || 20;
    const top = measure === 'blue' ? 100 : Math.max(step, Math.ceil(Math.max(...vals) / step) * step);
    const x = i => L + (W - L - R) * i / (rows.length - 1), y = v => H - B - (H - T - B) * v / top;
    const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: '0', 'aria-label': `Trend over ${rows.length} sessions, from ${M.text(vals[0])} to ${M.text(vals[vals.length - 1])} ${M.unit}. Every value is in the list below.` });
    for (let v = 0; v <= top + 1e-9; v += step) {
      g.appendChild(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: v ? 'h-grid' : 'h-base' }));
      const t = svg('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end' }); t.textContent = v + (measure === 'blue' ? '%' : ''); g.appendChild(t);
    }
    [[0, 'start'], [rows.length - 1, 'end']].forEach(([i, anchor]) => { const t = svg('text', { x: x(i), y: H - 6, 'text-anchor': anchor }); t.textContent = dateText(rows[i].at); g.appendChild(t); });
    g.appendChild(svg('path', { d: vals.map((v, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1)).join(''), class: 'h-line' }));
    const cross = svg('line', { y1: T, y2: H - B, class: 'h-cross' }), dot = svg('circle', { r: 5, class: 'h-dot' });
    g.appendChild(cross); g.appendChild(dot);
    let cur = rows.length - 1;
    const show = i => {
      cur = Math.max(0, Math.min(rows.length - 1, i));
      cross.setAttribute('x1', x(cur)); cross.setAttribute('x2', x(cur));
      dot.setAttribute('cx', x(cur)); dot.setAttribute('cy', y(vals[cur]));
      read.textContent = '';
      read.append(make('b', '', M.text(vals[cur])), ' ' + M.unit, make('span', '', dateText(rows[cur].at) + ', ' + rows[cur].bpm.toFixed(1) + ' breaths a min'));
    };
    const near = e => { const b = g.getBoundingClientRect(); show(Math.round(((e.clientX - b.left) / b.width * W - L) / (W - L - R) * (rows.length - 1))); };
    g.addEventListener('pointermove', near); g.addEventListener('pointerdown', near);
    g.addEventListener('keydown', e => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); show(cur + d); } });
    show(cur);
    box.appendChild(g);
  }

  function render() {
    const a = load(), s = stats(a, Date.now());
    $('histEmpty').hidden = a.length > 0; $('histBody').hidden = a.length === 0;
    $('histUndo').hidden = !undo;
    if (undo) $('histUndoText').textContent = undo.text;
    if (!a.length) return;
    $('hWeek').textContent = s.week; $('hMins').textContent = s.minutes; $('hStreak').textContent = s.streak;
    drawChart(a);
    const list = $('histList'); list.textContent = '';
    a.slice().reverse().slice(0, all ? MAX : 20).forEach(r => {
      const li = make('li'), main = make('div', 'h-main');
      main.appendChild(make('b', '', fullDate(r.at)));
      const bits = [r.kind === 'test' ? 'Pace test, best ' + r.bpm.toFixed(1) : mins(r.secs) + ' at ' + r.bpm.toFixed(1) + ' breaths a min'];
      if (r.kind !== 'test' && !r.done) bits.push('ended early');
      if (r.cam && r.read >= 30) { bits.push('swing ' + r.swing.toFixed(1)); if (r.kind !== 'test') bits.push(Math.round(r.blue * 100) + '% blue' + (r.level ? ' (' + r.level + ')' : '')); }
      else bits.push(r.cam ? 'no clear pulse' : 'no camera');
      main.appendChild(make('span', '', bits.join(' · ')));
      const del = make('button', 'h-del', 'Remove'); del.type = 'button'; del.setAttribute('aria-label', 'Remove session from ' + fullDate(r.at));
      del.addEventListener('click', () => { const now = load(); undo = { rows: now.filter(q => q.id === r.id), text: 'Session removed.' }; store(now.filter(q => q.id !== r.id)); render(); $('histUndoBtn').focus(); });
      li.append(main, del); list.appendChild(li);
    });
    $('histMore').hidden = all || a.length <= 20;
    $('histMore').textContent = 'Show all ' + a.length;
  }

  function csv(a) {
    return ['Date,Type,Seconds,Breaths a minute,Swing (beats a minute),Steadiness %,Blue %,Readable seconds,Level,Finished']
      .concat(a.map(r => { const p = r.cam && r.read >= 30; return [new Date(r.at).toISOString(), r.kind, Math.round(r.secs), r.bpm.toFixed(1), p ? r.swing.toFixed(1) : '', p ? Math.round(r.steady * 100) : '', p && r.kind !== 'test' ? Math.round(r.blue * 100) : '', Math.round(r.read), r.level || '', r.done ? 'yes' : 'no'].join(','); })).join('\n');
  }

  function init() {
    const dlg = $('history');
    const open = () => { undo = null; all = false; $('histCopy').textContent = 'Copy for a spreadsheet'; render(); if (dlg.showModal && !dlg.open) dlg.showModal(); };
    document.querySelectorAll('[data-open-history]').forEach(b => b.addEventListener('click', open));
    $('closeHist').addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
    document.querySelectorAll('input[name=hmeasure]').forEach(r => r.addEventListener('change', () => { measure = r.value; render(); }));
    $('histMore').addEventListener('click', () => { all = true; render(); });
    $('histUndoBtn').addEventListener('click', () => { if (undo) store(load().concat(undo.rows).sort((x, y) => x.at - y.at)); undo = null; render(); $('closeHist').focus(); });
    $('histClear').addEventListener('click', () => { undo = { rows: load(), text: 'All history cleared.' }; store([]); render(); $('histUndoBtn').focus(); });
    $('histCopy').addEventListener('click', async () => { let ok = true; try { await navigator.clipboard.writeText(csv(load())); } catch (e) { ok = false; } $('histCopy').textContent = ok ? 'Copied' : 'Could not copy'; });
  }
  root.Progress = { add, load, stats, init };
})(typeof self !== 'undefined' ? self : this);
