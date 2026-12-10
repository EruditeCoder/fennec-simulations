/* The report page's script. It reads the run (and, when one was given, the run it is set against) from the JSON block and draws
   them. Everything a run said reaches the page through textContent, never as markup. */
(function () {
  'use strict';
  var D = JSON.parse(document.getElementById('data').textContent);
  var R = D.run, B = D.before, C = D.cmp;
  var NS = 'http://www.w3.org/2000/svg';
  var WORDS = { good: 'good', bad: 'bad', unchecked: 'not checked', unfinished: 'not finished' };

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function add(parent) { for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]); return parent; }
  function sv(tag, attrs) { var e = document.createElementNS(NS, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); return e; }

  /* a day's mark: a shape first, a colour second. Good is a disc, bad a triangle, not checked a ring, not finished a dash */
  function mark(v) {
    var cls = v === 'good' ? 'better' : v === 'bad' ? 'worse' : v === 'unchecked' ? 'same' : 'skipped';
    var s = sv('svg', { viewBox: '0 0 14 14', 'class': 'mk mk-' + cls, 'aria-hidden': 'true' });
    var line = { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' };
    if (v === 'bad') s.appendChild(sv('path', { d: 'M1.5 3h11L7 12.5z', fill: 'currentColor' }));
    else if (v === 'good') s.appendChild(sv('circle', { cx: 7, cy: 7, r: 5.5, fill: 'currentColor' }));
    else if (v === 'unchecked') s.appendChild(sv('circle', Object.assign({ cx: 7, cy: 7, r: 5.2 }, line)));
    else s.appendChild(sv('path', Object.assign({ d: 'M3 7h8', 'stroke-linecap': 'round' }, line)));
    return s;
  }

  /* whose doing a thing was: the world's is a diamond, a person's a square, the agent's a disc, a plain note a dash */
  function who(kind) {
    var s = sv('svg', { viewBox: '0 0 14 14', 'class': 'mk who', 'aria-hidden': 'true' });
    if (kind === 'world') s.appendChild(sv('path', { d: 'M7 1.5L12.5 7 7 12.5 1.5 7z', fill: 'currentColor' }));
    else if (kind === 'person') s.appendChild(sv('rect', { x: 2.5, y: 2.5, width: 9, height: 9, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8' }));
    else if (kind === 'agent') s.appendChild(sv('circle', { cx: 7, cy: 7, r: 4.6, fill: 'currentColor' }));
    else s.appendChild(sv('path', { d: 'M3.5 7h7', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round' }));
    return s;
  }
  var WHO = { world: 'the world', person: 'a person', agent: 'the agent' };
  function clock(iso) { var d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: R.zone || 'UTC' }); }

  function usd(n) { return n === null || n === undefined ? null : '$' + (n >= 1 ? n.toFixed(2) : n >= 0.01 ? n.toFixed(3) : n.toFixed(4)); }
  function count(n, one, many) { return n + ' ' + (n === 1 ? one : many || one + 's'); }
  function num(v, unit) {
    if (v === null || v === undefined) return '–';
    var s = Math.abs(v) >= 1000 ? Math.round(v).toLocaleString() : Number.isInteger(v) ? String(v) : v.toFixed(Math.abs(v) < 10 ? 2 : 1);
    return unit === '$' ? (v < 0 ? '-$' + s.slice(1) : '$' + s) : s;
  }
  function dayDate(iso) { var d = new Date(iso + 'T12:00:00Z'); return isNaN(d) ? iso : d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }); }
  function longDate(iso) { var d = new Date(iso + 'T12:00:00Z'); return isNaN(d) ? iso : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); }

  var main = document.querySelector('main');
  var n = R.days.length;

  /* ---- the head ---- */
  add(main, el('h1', null, R.name + ': ' + count(n, 'simulated day') + (R.variant ? ' as ' + R.variant : '')));
  var meta = [];
  if (n) meta.push(longDate(R.days[0].date) + ' to ' + longDate(R.days[n - 1].date));
  if (R.scenario && R.scenario.name) meta.push('scenario ' + R.scenario.name);
  meta.push('seed ' + R.seed);
  if (R.totals.maxUsd !== null) meta.push('spend cap ' + usd(R.totals.maxUsd));
  if (B) meta.push(B.variant ? 'set against the variant "' + B.variant + '" (' + count(B.days.length, 'day') + ')' : 'set against an earlier run of ' + count(B.days.length, 'day'));
  add(main, el('p', 'meta', meta.join(' · ')));
  if (R.note) add(main, el('p', 'meta', R.note));
  /* two runs of different scenarios are not a before and an after of one change: said before any figure is compared */
  if (C && C.scenario && C.scenario.length) {
    var differ = add(el('div', 'band'), el('div', null, 'The two runs did not run the same scenario, so what differs below is not all the agent\'s doing.'));
    C.scenario.forEach(function (line) { add(differ, el('div', 'differs', line)); });
    add(main, differ);
  }
  if (R.stopped) add(main, add(el('div', 'band'), el('div', null, 'Stopped on day ' + R.stopped.day + ': ' + R.stopped.why + '. ' + count(R.asked, 'day') + ' were asked for.')));

  var tally = el('section', 'tally');
  function cell(nv, word, m, zero) { var c = el('div', zero ? 'zero' : ''); add(c, el('div', 'n', nv), add(el('div', 'w'), m, el('span', null, word))); tally.appendChild(c); }
  if (R.checks.length) {
    cell(R.totals.good, R.totals.good === 1 ? 'good day' : 'good days', mark('good'), !R.totals.good);
    cell(R.totals.bad, R.totals.bad === 1 ? 'bad day' : 'bad days', mark('bad'), !R.totals.bad);
  }
  if (C) {
    cell(C.fixed, C.fixed === 1 ? 'day turned good' : 'days turned good', mark('good'), !C.fixed);
    cell(C.broke, C.broke === 1 ? 'day turned bad' : 'days turned bad', mark('bad'), !C.broke);
  }
  cell(R.totals.turns, R.totals.turns === 1 ? 'turn taken' : 'turns taken', null, !R.totals.turns);
  main.appendChild(tally);

  var money = el('p', 'money');
  function say(text, strong, tail) { add(money, document.createTextNode(text), strong ? el('b', null, strong) : null, document.createTextNode(tail || '')); }
  if (R.totals.calls) {
    say('The agent made ', count(R.totals.calls, 'model call'), R.totals.cached ? ', ' : '. ');
    if (R.totals.cached) say('', String(R.totals.cached), ' answered from the reply cache at no cost. ');
    if (R.totals.usd !== null) say('This run spent ', usd(R.totals.usd), '. ');
    if (C && C.usdBefore !== null && B) say('The run it is set against spent ', usd(C.usdBefore), '. ');
  }
  if (C) {
    if (C.partsAt === null) say('The two runs never differ in what happened.');
    else if (C.partsAt === 1) say('The two runs differ from the first day.');
    else say('The two runs are the same for ', count(C.partsAt - 1, 'day'), ' and part on day ' + C.partsAt + '.');
  }
  if (money.childNodes.length) main.appendChild(money);

  /* ---- who played what: each played part, the brief it was played from, and how it decided ---- */
  var actorKeys = Object.keys(R.actors || {});
  if (actorKeys.length) {
    add(main, el('h2', 'sec', 'The played parts'));
    var partsBox = el('section', 'parts');
    actorKeys.forEach(function (key) {
      var a = R.actors[key], all = [];
      R.days.forEach(function (d) { (d.decisions || []).forEach(function (x) { if (x.actor === key) all.push(x); }); });
      var by = { model: 0, scenario: 0, rule: 0 };
      all.forEach(function (x) { by[x.by]++; });
      var card = el('div', 'part');
      add(card, add(el('div', 'nm'), who(a.plays === 'world' ? 'world' : 'person'), el('b', null, a.name), el('span', 'quiet', a.plays === 'world' ? 'the world' : 'a person')));
      var how = [];
      if (by.model) how.push(by.model + ' by a model playing the part');
      if (by.scenario) how.push(by.scenario + ' by the scenario');
      if (by.rule) how.push(by.rule + ' by the simulation\'s own rule');
      add(card, el('div', 'say', all.length ? count(all.length, 'decision') + ': ' + how.join(', ') + '.' : 'It was never asked to decide.'));
      /* how its answers fell: for each decision, the answers it gave and how often. A part that says yes to everything shows here */
      var tallies = {};
      all.forEach(function (x) {
        var word = null;
        for (var k in x.answer) { if (typeof x.answer[k] === 'string' && x.answer[k].length <= 24) { word = x.answer[k]; break; } if (typeof x.answer[k] === 'boolean') { word = x.answer[k] ? 'yes' : 'no'; break; } }
        if (word === null) return;
        tallies[x.decision] = tallies[x.decision] || {};
        tallies[x.decision][word] = (tallies[x.decision][word] || 0) + 1;
      });
      Object.keys(tallies).forEach(function (dn) {
        var t = tallies[dn];
        add(card, add(el('div', 'tallyline'), el('span', 'mono quiet', dn), document.createTextNode(' ' + Object.keys(t).map(function (w) { return w + ' ' + t[w]; }).join(' · '))));
      });
      var brief = el('div', 'brief'), open = false, btn = el('button', 'pick', 'Show its brief');
      btn.setAttribute('aria-expanded', 'false');
      btn.onclick = function () {
        open = !open;
        brief.textContent = '';
        if (open) { add(brief, el('pre', null, a.brief)); (a.added || []).forEach(function (x) { add(brief, el('div', 'quiet', 'Added on day ' + x.day + ':'), el('pre', null, x.text)); }); }
        btn.textContent = open ? 'Hide its brief' : 'Show its brief';
        btn.setAttribute('aria-expanded', String(open));
      };
      add(card, btn, brief);
      partsBox.appendChild(card);
    });
    main.appendChild(partsBox);
  }

  /* ---- the tools on trial: tools the agent does not have yet, each with how often the model reached for it ---- */
  if (R.trial) {
    add(main, el('h2', 'sec', 'Tools on trial'));
    var tried = [];
    R.days.forEach(function (d) { (d.trials || []).forEach(function (x) { tried.push(x); }); });
    add(main, el('p', 'money', 'The agent does not have these tools yet. Its model was offered them, and the simulation answered each call.'));
    var toolsBox = el('section', 'parts');
    Object.keys(R.trial.tools).forEach(function (name) {
      var mine = tried.filter(function (x) { return x.tool === name; }), refused = mine.filter(function (x) { return x.error; }).length;
      var card = el('div', 'part');
      add(card, add(el('div', 'nm'), el('b', 'mono', name)));
      add(card, el('div', 'say', R.trial.tools[name].description));
      add(card, el('div', 'tallyline', mine.length ? 'Called ' + count(mine.length, 'time') + (refused ? ', ' + refused + ' refused' : '') + '.' : 'Never called.'));
      toolsBox.appendChild(card);
    });
    main.appendChild(toolsBox);
  }

  /* ---- the strip: one mark a day ---- */
  var rows = {};
  function openDay(day) { var r = rows[day]; if (!r) return; if (r.getAttribute('aria-expanded') !== 'true') r.click(); r.scrollIntoView({ block: 'start', behavior: 'auto' }); r.focus(); }
  function lane(label, run, pressable) {
    var marks = el('div', 'marks');
    for (var i = 0; i < Math.max(n, B ? B.days.length : 0); i++) {
      var d = run.days[i];
      if (!d) { marks.appendChild(el('span', 'none')); continue; }
      var b = pressable ? el('button') : el('span', 'none');
      b.title = 'Day ' + d.day + ', ' + dayDate(d.date) + ': ' + WORDS[d.verdict];
      if (pressable) { b.setAttribute('aria-label', b.title); b.onclick = (function (day) { return function () { openDay(day); }; })(d.day); }
      add(b, mark(d.verdict));
      marks.appendChild(b);
    }
    return add(el('div', 'lane'), el('span', null, label), marks);
  }
  if (n && R.checks.length && B) {
    add(main, el('h2', 'sec', 'Before and now, day for day'));
    var strip = el('section', 'strip' + (B ? '' : ' solo'));
    if (B) strip.appendChild(lane('Before', B, false));
    strip.appendChild(lane('Now', R, true));
    main.appendChild(strip);
  }

  /* ---- the calendar: time as it went, a cell a day, with what the world, the people and the agent did in it ---- */
  if (n) {
    add(main, el('h2', 'sec', 'The days as they went'));
    var cal = el('section', 'cal');
    var names7 = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    names7.forEach(function (w) { cal.appendChild(el('div', 'wd', w)); });
    var lead = (new Date(R.days[0].date + 'T12:00:00Z').getUTCDay() + 6) % 7;
    for (var b0 = 0; b0 < lead; b0++) cal.appendChild(el('div', 'cell blank'));
    R.days.forEach(function (d) {
      var c = el('button', 'cell');
      c.setAttribute('aria-label', 'Day ' + d.day + ', ' + dayDate(d.date) + ': ' + WORDS[d.verdict]);
      c.onclick = function () { openDay(d.day); };
      add(c, add(el('div', 'dayhd'), el('b', null, d.day), el('span', 'dt', dayDate(d.date).replace(/^\w+,? /, '')), mark(d.verdict)));
      var lanes = el('div', 'lanes');
      [['world', d.events.filter(function (e) { return e.kind === 'world'; }).length], ['person', d.events.filter(function (e) { return e.kind === 'person'; }).length], ['agent', d.turns.length]].forEach(function (l) {
        if (!l[1]) return;
        var lane = el('span', 'lane-' + l[0]);
        lane.title = l[1] + ' by ' + WHO[l[0]];
        for (var k = 0; k < Math.min(l[1], 4); k++) lane.appendChild(who(l[0]));
        if (l[1] > 4) lane.appendChild(el('i', null, '+' + (l[1] - 4)));
        lanes.appendChild(lane);
      });
      c.appendChild(lanes);
      var firstWorld = d.events.filter(function (e) { return e.kind === 'world' || e.kind === 'person'; })[0];
      if (firstWorld) c.appendChild(el('div', 'ev', firstWorld.text));
      cal.appendChild(c);
    });
    main.appendChild(cal);
    var key = el('div', 'calkey');
    /* the key names only the marks this run drew */
    var drew = { world: R.days.some(function (d) { return d.events.some(function (e) { return e.kind === 'world'; }); }), person: R.days.some(function (d) { return d.events.some(function (e) { return e.kind === 'person'; }); }), agent: R.totals.turns > 0 };
    [['world', 'the world did something'], ['person', 'a person did'], ['agent', 'the agent took a turn']].forEach(function (k) { if (drew[k[0]]) add(key, add(el('span'), who(k[0]), document.createTextNode(k[1]))); });
    main.appendChild(key);
  }

  /* ---- the metric lines ---- */
  function chart(name, m) {
    var W = 600, H = 96, pad = 4;
    var now = R.days.map(function (d) { return d.metrics[name]; });
    var was = B ? B.days.map(function (d) { return d.metrics[name]; }) : [];
    var all = now.concat(was).filter(function (v) { return typeof v === 'number'; });
    var lo = Math.min.apply(null, all), hi = Math.max.apply(null, all);
    if (lo === hi) { lo -= 1; hi += 1; }
    var span = Math.max(now.length, was.length);
    function x(i) { return span <= 1 ? W / 2 : (i / (span - 1)) * W; }
    function y(v) { return pad + (1 - (v - lo) / (hi - lo)) * (H - 2 * pad); }
    function path(vs) {
      var d = '', pen = false;
      vs.forEach(function (v, i) { if (typeof v !== 'number') { pen = false; return; } d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1); pen = true; });
      return d;
    }
    var s = sv('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none', 'class': 'chart', role: 'img' });
    s.appendChild(sv('line', { x1: 0, x2: W, y1: H - 0.5, y2: H - 0.5, 'class': 'base' }));
    if (was.length) s.appendChild(sv('path', { d: path(was), 'class': 'was' }));
    s.appendChild(sv('path', { d: path(now), 'class': 'now' }));
    var back = el('div', 'back');
    (D.backward[name] || []).forEach(function (day) { var i = el('i'); i.style.left = (span <= 1 ? 50 : ((day - 1) / (span - 1)) * 100) + '%'; i.title = 'Day ' + day + ': went the wrong way'; back.appendChild(i); });
    return { svg: s, back: back, lo: lo, hi: hi, any: all.length > 0 };
  }
  var names = Object.keys(R.metrics);
  if (names.length && n) {
    add(main, el('h2', 'sec', 'Where it got to'));
    var grid = el('section', 'metrics');
    names.forEach(function (name) {
      var m = R.metrics[name], vs = R.days.map(function (d) { return d.metrics[name]; }).filter(function (v) { return typeof v === 'number'; });
      var card = el('div', 'metric');
      add(card, el('div', 'nm', name + (m.better === 'up' ? ' (higher is better)' : ' (lower is better)')));
      var end = el('div', 'end', vs.length ? num(vs[vs.length - 1], m.unit) : '–');
      if (m.unit && m.unit !== '$') end.appendChild(el('small', null, m.unit));
      card.appendChild(end);
      var back = D.backward[name] || [], line = el('div', 'say');
      if (!vs.length) line.textContent = 'Never read in this run.';
      else {
        add(line, document.createTextNode('From ' + num(vs[0], m.unit) + ' on the first day. '));
        add(line, document.createTextNode(back.length ? 'Went the wrong way on ' : 'Never went the wrong way.'), back.length ? el('b', null, count(back.length, 'day')) : null, document.createTextNode(back.length ? ' of ' + n + '. ' : ' '));
        if (C) { var mc = C.metrics.filter(function (q) { return q.name === name; })[0]; if (mc && mc.before !== null) add(line, document.createTextNode('Before, it ended at '), el('b', null, num(mc.before, m.unit)), document.createTextNode(mc.change === 'same' ? ': the same.' : mc.change === 'better' ? ': now better.' : mc.change === 'worse' ? ': now worse.' : '.')); }
      }
      card.appendChild(line);
      var ch = chart(name, m);
      if (ch.any) {
        ch.svg.setAttribute('aria-label', name + ' across ' + count(n, 'day') + (vs.length ? ', from ' + num(vs[0], m.unit) + ' to ' + num(vs[vs.length - 1], m.unit) : ''));
        add(card, ch.svg, ch.back);
        var key = el('div', 'key');
        if (B) add(key, add(el('span'), el('i', 'ln'), document.createTextNode('now')), add(el('span'), el('i', 'ln was'), document.createTextNode('before')));
        if (back.length) add(key, add(el('span'), el('i', 'tri'), document.createTextNode('a day it went the wrong way')));
        if (key.childNodes.length) card.appendChild(key);
      }
      grid.appendChild(card);
    });
    main.appendChild(grid);
  }

  /* ---- the days ---- */
  function detail(d, i) {
    var box = el('div', 'detail');
    var before = B && B.days[i];
    if (d.broken.length) add(box, add(el('div', 'band'), el('div', null, 'Broken at the end of the day:'), el('div', 'mono', d.broken.join(' · '))));
    if (d.checks.length) {
      add(box, el('h2', null, 'Checks'));
      var t = el('div', 'grid checks');
      add(t, add(el('div', 'r head'), el('span', null, 'Check'), el('span', null, before ? 'Before' : ''), el('span', null, 'Now'), el('span')));
      d.checks.forEach(function (k) {
        var was = before && before.checks.filter(function (q) { return q.name === k.name; })[0];
        var wasCell = el('span', 'st');
        if (was) add(wasCell, mark(was.pass ? 'good' : 'bad'), el('span', null, was.pass ? 'passes' : 'fails'));
        add(t, add(el('div', 'r'), el('span', null, k.name), wasCell, add(el('span', 'st'), mark(k.pass ? 'good' : 'bad'), el('span', null, k.pass ? 'passes' : 'fails')), k.note ? el('span', 'note', k.note) : null));
      });
      box.appendChild(t);
    }
    if (d.events.length) {
      add(box, el('h2', null, 'What happened'));
      var ul = el('ul', 'events');
      d.events.forEach(function (e) { ul.appendChild(add(el('li'), el('span', 'tm mono', clock(e.at)), who(e.kind), add(el('span'), document.createTextNode(e.text), e.by && e.by !== 'model' ? document.createTextNode(' ') : null, e.by && e.by !== 'model' ? el('span', 'chip', e.by === 'scenario' ? 'the scenario decided' : 'decided by rule') : null))); });
      box.appendChild(ul);
    }
    add(box, el('h2', null, d.turns.length ? (d.turns.length === 1 ? 'The agent\'s turn' : 'The agent\'s ' + d.turns.length + ' turns') : 'The agent took no turn'));
    d.turns.forEach(function (tr) {
      var card = el('div', 'turn'), hd = el('div', 'hd');
      add(hd, el('span', 'tm mono', clock(tr.at)), el('span', 'chip', tr.kind), el('span', null, count(tr.calls, 'model call') + (tr.cached ? ', ' + tr.cached + ' from the cache' : '')), tr.tools.length ? el('span', null, '· ' + tr.tools.join(', ')) : null, tr.usd !== null && tr.usd > 0 ? el('span', null, '· ' + usd(tr.usd)) : null);
      add(card, hd, tr.error ? el('div', 'err', tr.error) : null, tr.text ? el('pre', null, tr.text) : null);
      box.appendChild(card);
    });
    if (names.length) {
      add(box, el('h2', null, 'Readings at the end of the day'));
      var g = el('div', 'grid readings');
      var prev = i > 0 ? R.days[i - 1] : null;
      add(g, add(el('div', 'r head'), el('span'), el('span', null, 'The day before'), el('span', null, 'This day')));
      names.forEach(function (name) { var m = R.metrics[name]; add(g, add(el('div', 'r'), el('span', 'quiet', name), el('span', 'num', prev ? num(prev.metrics[name], m.unit) : '–'), el('span', 'num', num(d.metrics[name], m.unit)))); });
      box.appendChild(g);
    }
    return box;
  }

  if (n) {
    add(main, el('h2', 'sec', 'Day by day'));
    var list = el('ol', 'cases');
    R.days.forEach(function (d, i) {
      var li = el('li'), row = el('button', 'row');
      row.setAttribute('aria-expanded', 'false');
      row.setAttribute('aria-label', 'Day ' + d.day + ': ' + WORDS[d.verdict]);
      rows[d.day] = row;
      var fails = d.checks.filter(function (k) { return !k.pass; }).map(function (k) { return k.name + (k.note ? ' (' + k.note + ')' : ''); }).concat(d.broken);
      var why = fails.length ? fails.join(' · ') : d.events.length ? d.events.map(function (e) { return e.text; }).join(' · ') : d.turns.length ? count(d.turns.length, 'turn') : 'Nothing happened.';
      var id = add(el('div', 'id'), el('b', null, 'Day ' + d.day), el('span', 'quiet', dayDate(d.date)));
      var was = el('span', 'fig');
      if (B && B.days[i] && B.days[i].verdict !== d.verdict) add(was, add(el('span', 'was-now'), document.createTextNode('was '), mark(B.days[i].verdict)));
      add(row, mark(d.verdict), add(el('div', 'what'), id, el('div', 'why', why)), was, el('span', 'fig', d.usd ? usd(d.usd) : ''), el('span', 'chev'));
      var open = null;
      row.onclick = function () {
        if (open) { open.remove(); open = null; } else { open = detail(d, i); li.appendChild(open); }
        row.setAttribute('aria-expanded', String(!!open));
      };
      add(li, row);
      list.appendChild(li);
    });
    main.appendChild(list);
  } else add(main, el('p', 'meta', 'No day ran.'));

  /* ---- light or dark: the system's until the reader picks; the button says what a press gives ---- */
  var root = document.documentElement, pick = document.getElementById('theme');
  function dark() { return root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches; }
  function label() { pick.textContent = dark() ? 'Light' : 'Dark'; }
  try { var kept = localStorage.getItem('fennec-theme'); if (kept) root.dataset.theme = kept; } catch (e) { /* a file opened from disk may have no storage */ }
  pick.onclick = function () { root.dataset.theme = dark() ? 'light' : 'dark'; try { localStorage.setItem('fennec-theme', root.dataset.theme); } catch (e) { /* as above */ } label(); };
  label();
})();
