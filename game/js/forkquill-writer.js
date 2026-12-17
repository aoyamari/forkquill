// Forkquill writer panel: premise + cast, play through branches, export to RPG Maker MV.
// Plain DOM overlay next to the MV canvas. In static (recorded) mode it is read-only.
(function () {
  'use strict';
  var el = function (tag, attrs, kids) {
    var n = document.createElement(tag);
    for (var k in attrs || {}) { if (k === 'text') n.textContent = attrs[k]; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), attrs[k]); else n.setAttribute(k, attrs[k]); }
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  };
  var css = [
    '#fq-writer{position:fixed;top:0;left:0;bottom:0;width:300px;overflow:auto;z-index:20;background:#12131a;color:#e6e6ee;font:13px/1.4 GameFont,sans-serif;padding:12px;box-sizing:border-box;border-right:1px solid #2a2c38}',
    '#fq-writer.fq-hidden{transform:translateX(-300px);overflow:visible;border:0}',
    '#fq-writer h1{font-size:18px;margin:0 0 2px}#fq-writer h2{font-size:13px;margin:14px 0 4px;color:#9fa3c0;text-transform:uppercase;letter-spacing:.05em}',
    '#fq-writer textarea,#fq-writer input{width:100%;box-sizing:border-box;background:#1c1e28;color:#fff;border:1px solid #333649;border-radius:4px;padding:5px;font:inherit}',
    '#fq-writer textarea{height:70px;resize:vertical}',
    '#fq-writer button{background:#3d4a8c;color:#fff;border:0;border-radius:4px;padding:6px 9px;margin:3px 3px 0 0;font:inherit;cursor:pointer}',
    '#fq-writer button:disabled{opacity:.4;cursor:default}',
    '#fq-writer .fq-row{display:flex;gap:4px;margin-bottom:4px}#fq-writer .fq-row input:first-child{width:34%}',
    '#fq-writer .fq-note{color:#9fa3c0;font-size:12px}#fq-writer .fq-credit{color:#f0c674;font-size:12px;margin-top:10px}',
    '#fq-writer ol{padding-left:18px;margin:4px 0}#fq-writer li{margin:2px 0;color:#cfd2e6}',
    '#fq-toggle{position:absolute;top:6px;right:2px;width:16px;padding:0!important;background:none!important;color:#9fa3c0!important}',
    '#fq-writer.fq-hidden #fq-toggle{top:84px;right:-20px;width:20px;height:40px;background:#12131a!important;border-radius:0 4px 4px 0!important;margin:0}',
  ].join('\n');

  var state = { mode: 'recorded', health: null, story: null };
  var ui = {};

  function castRow(c) {
    var name = el('input', { placeholder: 'Name', value: c.name || '' });
    var look = el('input', { placeholder: 'Look (portrait prompt)', value: c.look || '' });
    var row = el('div', { class: 'fq-row' }, [name, look, el('button', { text: 'x', title: 'Remove', onclick: function () { row.remove(); } })]);
    row._get = function () {
      var o = { name: name.value.trim(), look: look.value.trim() };
      // Keep the recording key (recordedLook) only while name and look are the ones it was saved with.
      if (c.recordedLook != null && o.name === (c.name || '') && o.look === (c.look || '')) o.recordedLook = c.recordedLook;
      return o;
    };
    return row;
  }
  function readStory() {
    return {
      premise: ui.premise.value.trim(),
      cast: Array.prototype.map.call(ui.cast.children, function (r) { return r._get(); }).filter(function (c) { return c.name; }),
    };
  }
  function setNote(t) { ui.note.textContent = t; }

  function build() {
    document.head.appendChild(el('style', { text: css }));
    ui.premise = el('textarea', { placeholder: 'Premise: one or two sentences.' });
    ui.cast = el('div');
    ui.note = el('div', { class: 'fq-note' });
    ui.branches = el('ol');
    ui.credit = el('div', { class: 'fq-credit' });
    ui.mode = el('div', { class: 'fq-note' });
    ui.btnAdd = el('button', { text: '+ Character', onclick: function () { ui.cast.appendChild(castRow({})); } });
    ui.btnPregen = el('button', { text: 'Prepare cast art', onclick: pregen });
    ui.btnStart = el('button', { text: 'Start story', onclick: start });
    ui.btnExport = el('button', { text: 'Export to RPG Maker MV', onclick: exportMV });
    var panel = el('div', { id: 'fq-writer' }, [
      el('button', { id: 'fq-toggle', text: '\u2194', title: 'Hide / show the writer panel', onclick: function () { panel.classList.toggle('fq-hidden'); document.body.classList.toggle('fq-with-writer'); relayout(); } }),
      el('h1', { text: 'Forkquill' }),
      el('div', { class: 'fq-note', text: 'OpenUI Lang scenes, streamed into native RPG Maker MV windows.' }),
      ui.mode,
      el('h2', { text: 'Premise' }), ui.premise,
      el('h2', { text: 'Cast' }), ui.cast, ui.btnAdd,
      el('h2', { text: 'Play' }), ui.btnPregen, ui.btnStart, ui.note,
      el('h2', { text: 'Recorded branches' }), ui.branches,
      el('h2', { text: 'Export' }), ui.btnExport,
      el('div', { class: 'fq-note', text: 'Downloads CommonEvents.json (Show Text / Show Choices / Control Switches / Control Variables / Show Picture) for every recorded branch.' }),
      ui.credit,
    ]);
    document.body.appendChild(panel);
    document.body.classList.add('fq-with-writer');
    if (window.innerWidth < 300 + 640) { panel.classList.add('fq-hidden'); document.body.classList.remove('fq-with-writer'); }
    relayout();
  }
  // the game canvas is laid out in the area right of the open panel (ForkquillScreen.js)
  function relayout() { if (window.ForkquillScreen) window.ForkquillScreen.relayout(); }

  function fill(story) {
    ui.premise.value = story.premise || '';
    ui.cast.innerHTML = '';
    (story.cast || []).forEach(function (c) { ui.cast.appendChild(castRow(c)); });
  }

  function refreshBranches() {
    var core = window.Forkquill.core, s = readStory();
    return fetch('forkquill/stories/' + core.storyKey(s) + '.json', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : { branches: {} }; })
      .then(function (m) {
        ui.branches.innerHTML = '';
        var list = Object.keys(m.branches || {}).map(function (k) { return m.branches[k]; })
          .sort(function (a, b) { return a.path.length - b.path.length || a.path.join('/').localeCompare(b.path.join('/')); });
        list.forEach(function (b) { ui.branches.appendChild(el('li', { text: (b.path.length ? b.path.join(' > ') : '(opening scene)') + ' · ' + b.model })); });
        if (!list.length) ui.branches.appendChild(el('li', { text: 'none yet' }));
        state.manifest = m;
        return m;
      });
  }

  function pregen() {
    var s = readStory();
    ui.btnPregen.disabled = true; setNote('Generating portraits with Monid (about 20 s each)...');
    fetch('api/pregen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cast: s.cast }) })
      .then(function (r) { return r.json(); })
      .then(function (out) { setNote('Cast art: ' + out.map(function (o) { return o.error ? 'error' : o.source; }).join(', ')); })
      .catch(function (e) { setNote('Pregen failed: ' + e.message); })
      .then(function () { ui.btnPregen.disabled = false; });
  }

  function start() {
    var s = readStory();
    setNote('');
    window.Forkquill.start({ mode: state.mode, serverUp: !!state.health, premise: s.premise, cast: s.cast });
  }

  function exportMV() {
    var core = window.Forkquill.core, s = readStory();
    setNote('Exporting...');
    refreshBranches().then(function (m) {
      var keys = Object.keys(m.branches || {});
      return Promise.all([
        Promise.all(keys.map(function (k) { return fetch('forkquill/recordings/' + k + '.json').then(function (r) { return r.json(); }); })),
        fetch('forkquill/assets.json').then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; }),
      ]);
    }).then(function (res) {
      var recordings = {};
      res[0].forEach(function (r) { recordings[r.branchKey] = r; });
      var out = core.exportMV(s, recordings, res[1], $dataSystem.switches.map(function (n, i) { return i < 4 ? n : ''; }));
      var problems = core.validateEventList(out.list);
      var data = { commonEvents: core.toCommonEvents(out.list), switches: out.switches, pictures: out.pictures, stats: out.stats, problems: problems };
      window.$fqExport = data;
      var blob = new Blob([JSON.stringify(data.commonEvents)], { type: 'application/json' });
      var a = el('a', { href: URL.createObjectURL(blob), download: 'CommonEvents.json' });
      document.body.appendChild(a); a.click(); a.remove();
      setNote('Exported ' + out.list.length + ' commands, ' + out.stats.scenes + ' scenes, ' + out.stats.choices + ' choice blocks' + (problems.length ? ', problems: ' + problems.join('; ') : ', valid') + '. Copy img/pictures for the art (CLI: npm run export).');
    }).catch(function (e) { setNote('Export failed: ' + e.message); });
  }

  window.ForkquillWriter = {
    init: function (health, mode, story) {
      state.health = health; state.mode = mode;
      if (!ui.premise) build();
      fill(story);
      var live = mode === 'live' && !(health && health.static); // the static site's live mode cannot edit the story
      ui.mode.textContent = live ? 'Live mode: local server, real model (' + (health.chain[0] || 'no provider') + ').' : mode === 'recorded' ? 'Recorded mode: replays real model streams with their original timing. Editing needs the local server (see README).' : 'Fixture mode (tests).';
      [ui.premise, ui.btnAdd, ui.btnPregen].forEach(function (n) { n.disabled = !live; });
      Array.prototype.forEach.call(ui.cast.querySelectorAll('input,button'), function (n) { n.disabled = !live; });
      ui.btnPregen.disabled = !live || !health.monid;
      refreshBranches();
    },
    onStart: function (d) {
      if (!ui.premise) return; // panel not built (hidden in recorded mode)
      ui.credit.textContent = 'Art generated with Monid: ' + ((state.health && state.health.tool) || 'minimax /v1/image_generation');
      clearInterval(state.timer);
      var seen = '';
      state.timer = setInterval(function () {
        var k = d.depth + ':' + d.done;
        if (d.done && k !== seen && state.mode === 'live') refreshBranches();
        seen = k;
        if (d.credit) ui.credit.textContent = d.credit;
      }, 1000);
    },
  };
})();
