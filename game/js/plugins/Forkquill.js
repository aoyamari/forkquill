//=============================================================================
// Forkquill.js — stream OpenUI Lang scenes into native RPG Maker MV windows
// License: MIT
//=============================================================================
/*:
 * @plugindesc v0.1.0 Forkquill: a model streams the scene as OpenUI Lang and the
 * game draws it live with native windows (Window_Message, a command window, pictures).
 * @author Forkquill
 *
 * @param choiceVariable
 * @desc Game variable that receives the picked choice (1-based).
 * @default 1
 *
 * @param depthVariable
 * @desc Game variable that counts branches played.
 * @default 2
 *
 * @param autoAdvanceFrames
 * @desc While the model is still writing, narration pages advance by themselves after this many frames.
 * @default 75
 *
 * @help
 * Requires js/libs/forkquill-core.js (official @openuidev/lang-core parser + the
 * Forkquill component library) and the ForkquillLayout plugin (lean window layout),
 * both loaded before this plugin.
 *
 * Modes (URL ?mode=):
 *   live      the local Forkquill server streams from a real model (default when the server is up)
 *   recorded  replays real model streams with their real chunk timing (default on a static host)
 *   fixture   hand-written test scenes with simulated timing (tests only)
 *
 * OpenUI Lang -> MV mapping:
 *   Scene(title, beats, background)  Picture #1 (fades in)
 *   Narration(text)                  Window_Message page(s)
 *   Speaker(name, line, portrait)    Window_Message (name in colour 6) + Picture #2
 *                                    (cut-out portraits only; no portrait = text only)
 *   ChoiceMenu(prompt, choices)      prompt = last message page (skipped if the scene
 *                                    already ends with it), kept on screen while the
 *                                    command window takes the pick; the command window
 *                                    opens as soon as the first Choice label parses,
 *                                    dimmed until the stream ends
 *   Choice(label, action)            @ToAssistant(msg, {flag}) -> switch named <flag>,
 *                                    variable 1 = choice, variable 2 = depth
 *   unknown component                red "[Not supported here: X]" line
 */

(function () {
  'use strict';
  var params = PluginManager.parameters('Forkquill');
  var VAR_CHOICE = Number(params.choiceVariable || 1);
  var VAR_DEPTH = Number(params.depthVariable || 2);
  var AUTO_FRAMES = Number(params.autoAdvanceFrames || 75);
  var PIC_BG = 1, PIC_PORTRAIT = 2;

  // Lean VN layout (816x624), sizes from ForkquillLayout.js: one-line status bar on top (32 px), message
  // window at the bottom (3 lines, full width, 114 px), portrait bottom-aligned on the right with its face
  // above the message window, and a compact choice list on the left directly above the message window.
  var LEAN = window.ForkquillLean;
  var LAYOUT = {
    statusH: 32, statusFont: 14,
    msgH: LEAN.msgH, msgTop: LEAN.msgTop,
    portraitH: 520, faceShare: 0.45, margin: LEAN.margin,
  };
  // Portrait placement: face (top 45%) fully between the status bar and the message window.
  function portraitFit(w, h) {
    var top = LAYOUT.statusH + LAYOUT.margin, bottom = Graphics.boxHeight;
    var H = Math.min(LAYOUT.portraitH, bottom - top);
    var minH = (bottom - LAYOUT.msgTop() + LAYOUT.margin) / (1 - LAYOUT.faceShare);
    H = Math.max(H, minH);
    var s = H / h;
    return { scale: s, x: Graphics.boxWidth - w * s - LAYOUT.margin, y: bottom - h * s };
  }
  var TOOL_CREDIT = 'minimax /v1/image_generation';
  var query = new URLSearchParams(location.search);
  var core = function () { return window.Forkquill.core; };

  // ---------------------------------------------------------------------------
  // Text helpers
  // ---------------------------------------------------------------------------
  var measurer = null;
  function textWidth(s) {
    if (!measurer) { measurer = new Bitmap(1, 1); measurer.fontSize = LEAN.msgFont; measurer.fontFace = 'GameFont'; }
    return measurer.measureTextWidth(s);
  }
  function escapeMV(s) { return String(s).replace(/\\/g, '\\\\'); }
  function wrap(text, maxWidth) {
    var words = String(text).split(/\s+/), lines = [], cur = '';
    words.forEach(function (w) {
      var next = cur ? cur + ' ' + w : w;
      if (cur && textWidth(next) > maxWidth) { lines.push(cur); cur = w; } else { cur = next; }
    });
    if (cur) lines.push(cur);
    return lines;
  }
  // Message pages of LEAN.msgRows text lines. A speaker page starts with a \C[6]Name\C[0] line, which
  // ForkquillLayout.js moves into the name tab above the message window (so the body keeps 3 lines).
  function pages(header, text, color) {
    var max = LEAN.msgTextWidth() - 8;
    var lines = wrap(text, max), out = [], per = LEAN.msgRows;
    for (var i = 0; i < lines.length || i === 0; i += per) {
      var chunk = lines.slice(i, i + per).map(function (l) { return (color ? '\\C[' + color + ']' : '') + escapeMV(l); });
      out.push(header ? ['\\C[6]' + escapeMV(header) + '\\C[0]'].concat(chunk) : chunk);
    }
    return out;
  }
  function isEl(n) { return n && n.type === 'element'; }
  function norm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
  function firstSentence(s) { var m = String(s || '').match(/^.*?[.!?](\s|$)/); return (m ? m[0] : String(s || '')).trim().slice(0, 140); }

  // ---------------------------------------------------------------------------
  // Transport: live / fixture (server stream) and recorded (static files, real timing)
  // ---------------------------------------------------------------------------
  function getJSON(url) { return fetch(url, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error(url + ' HTTP ' + r.status); return r.json(); }); }

  // ---------------------------------------------------------------------------
  // Director
  // ---------------------------------------------------------------------------
  function Director(opts) {
    this.mode = opts.mode;
    this.serverUp = opts.serverUp;
    this.story = { premise: opts.premise || '', cast: opts.cast || [] };
    this.path = [];
    this.summaries = [];
    this.log = [];
    this.assets = {};
    this.assetIndex = opts.assetIndex || null;      // static/recorded: assetKey -> {name, tool}
    this.recordedKeys = opts.recordedKeys || null;  // recorded: set of branch keys that exist
    this.staticLive = !!opts.staticLive;            // live mode on the static site (serverless /api/scene)
    this.live = opts.live || null;                  // { left, cap }: live scenes left today (static site)
    this.liveOff = opts.liveOff || null;            // why live mode is off (shown in the status bar)
    this.credit = '';
    this.depth = 0;
    this.lastPick = null;
    this.reset();
  }

  Director.prototype.reset = function () {
    this.parser = core().createStreamingParser();
    this.text = '';
    this.result = null;
    this.streaming = false;
    this.done = false;
    this.chunks = 0;
    this.refs = null;            // ordered statement ids from root's beats list
    this.refPos = 0;
    this.queue = [];             // pending Window_Message pages
    this.menu = null;
    this.labels = [];
    this.menuShown = false;
    this.source = '';
    this.sourceLabel = '';
    this.bgRequested = false;
    this.unknownShown = {};
    this.requestedAt = performance.now();
    this.firstChunkAt = 0;
    this.title = '';
    this.sceneSpeakers = [];
    this.sceneFacts = [];
    this.promptQueued = false;   // the menu's prompt went into the message queue (or was already shown)
    this.promptOnScreen = false; // the page in the message window is the prompt
    this.lastBeatText = '';      // text of the last narration/speaker beat, to avoid repeating the prompt
    this.pageSpeaker = '';       // speaker of the page in the message window ('' for narration)
  };

  Director.prototype.mark = function (type, data) {
    var e = { t: Math.round(performance.now()), type: type, depth: this.depth, streaming: this.streaming, chars: this.text.length, chunks: this.chunks };
    for (var k in data) e[k] = data[k];
    this.log.push(e);
  };

  Director.prototype.branchBody = function (pick) {
    return { premise: this.story.premise, cast: this.story.cast, path: this.path.slice(), story: this.summaries.slice(), pick: pick || null };
  };

  Director.prototype.request = function (pick) {
    var self = this;
    if (this.controller) this.controller.abort();
    if (this.timers) this.timers.forEach(clearTimeout);
    this.timers = [];
    this.reset();
    this.streaming = true;
    this.controller = new AbortController();
    var body = this.branchBody(pick);
    var key = core().branchKey(body);
    this.branchKey = key;
    this.mark('request', { pick: pick ? pick.label : null, branchKey: key, mode: this.mode });

    // Writer mode keeps the story stable: branches already recorded replay (with their real timing),
    // only unexplored branches stream live. ?fresh=1 streams everything live (the first take stays canonical).
    var replay = this.mode === 'recorded' || (this.mode === 'live' && this.recordedKeys && this.recordedKeys.has(key) && !query.get('fresh'));
    if (replay) {
      getJSON('forkquill/recordings/' + key + '.json').then(function (rec) {
        self.source = 'recorded:' + rec.provider + ':' + rec.model;
        self.sourceLabel = (self.mode === 'live' ? (self.staticLive ? 'RECORDED branch · ' : 'RECORDED (saved branch) · ') : 'RECORDED real stream · ') + rec.model + ' · ' + String(rec.recordedAt).slice(0, 10) + ' · original timing';
        var pos = 0;
        rec.timing.forEach(function (t, i) {
          var slice = rec.text.slice(pos, pos + t[1]); pos += t[1];
          var last = i === rec.timing.length - 1;
          var tail = last ? rec.text.slice(pos) : '';
          self.timers.push(setTimeout(function () { self.feed(slice + tail, last); }, t[0]));
        });
      }).catch(function (e) { self.fail('This branch was not recorded (' + e.message + ').'); });
      return;
    }

    var url = 'api/scene' + (this.mode === 'fixture' ? '?provider=fixture' : (query.get('provider') ? '?provider=' + encodeURIComponent(query.get('provider')) : ''));
    if (query.get('fresh')) body.noRecord = true; // a fresh take is shown live but never replaces the story tree
    if (this.mode === 'fixture') { body.fixtureCharsPerSec = Number(query.get('cps') || 120); if (query.get('fixture') && !pick) body.fixture = query.get('fixture'); }
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: this.controller.signal })
      .then(function (res) {
        self.source = res.headers.get('X-Source') || '';
        var parts = self.source.split(':');
        self.sourceLabel = parts[0] === 'fixture' ? 'SIMULATED fixture (not a model) · ' + parts.slice(1).join(':') : 'LIVE · ' + parts.slice(1).join(' ');
        var fb = res.headers.get('X-Fallback');
        if (fb) self.sourceLabel += ' (fallback after ' + fb + ')';
        var left = res.headers.get('X-Live-Remaining');
        if (left && self.staticLive && self.live) self.live.left = Number(left);
        // static site: a cap, a rate limit or no model answering sends the player back to the recorded demo
        if (!res.ok && (self.staticLive || res.headers.get('X-Fallback-Recorded'))) {
          return res.text().then(function (t) {
            var j = {}; try { j = JSON.parse(t); } catch (e) { /* Netlify's own rate-limit page */ }
            self.liveFallback(j.reason || (res.status === 429 ? 'rate-limited' : 'http-' + res.status), j.error || (res.status === 429 ? 'too many live scenes in a short time.' : 'the live endpoint answered HTTP ' + res.status + '.'));
          });
        }
        if (!res.ok) return res.text().then(function (t) { throw new Error('scene HTTP ' + res.status + ' ' + t.slice(0, 120)); });
        var reader = res.body.getReader(), dec = new TextDecoder();
        function pump() {
          return reader.read().then(function (r) {
            if (r.done) { self.feed('', true); return; }
            self.feed(dec.decode(r.value, { stream: true }), false);
            return pump();
          });
        }
        return pump();
      })
      .catch(function (e) {
        if (e.name === 'AbortError') return;
        if (self.staticLive) self.liveFallback('network', 'the live endpoint did not answer.');
        else self.fail('Stream error: ' + e.message);
      });
  };

  // Live mode on the static site is not available any more (daily cap, per-IP cap, rate limit, no model):
  // go back to the last scene of this path that is in the recorded demo and replay it, with a notice.
  Director.prototype.liveFallback = function (reason, message) {
    this.mark('live-fallback', { reason: reason });
    this.mode = 'recorded'; this.staticLive = false; this.liveOff = liveOffText(reason);
    if (this._recIndex) { this.assetIndex = this._recIndex; this._recIndex = null; }
    setUrlMode('recorded');
    this.backToRecorded('Live mode stopped: ' + message + ' Back to the recorded demo.');
  };
  // Replay the last scene of this path that is in the recorded demo (the open menu and the held page of
  // the scene on screen are closed first).
  Director.prototype.backToRecorded = function (message) {
    var self = this, keyOf = function () { return core().branchKey({ premise: self.story.premise, cast: self.story.cast, path: self.path }); };
    while (this.path.length && !(this.recordedKeys && this.recordedKeys.has(keyOf()))) { this.path.pop(); this.summaries.pop(); }
    this.depth = this.path.length;
    $gameVariables.setValue(VAR_DEPTH, this.depth);
    var mw = SceneManager._scene && SceneManager._scene._messageWindow;
    if (mw) { mw._fqHold = false; if (mw.isOpen()) mw.terminateMessage(); }
    $gameMessage.clear();
    var w = fqWindows(); if (w.choices) w.choices.closeMenu();
    this.portraitOwner = null; Portrait.hide();
    this.request(null);
    if (message) this.notice(message);
  };

  // --- Recorded demo <-> live mode, without a page reload (status bar button, L key, OK on a locked
  // choice). Live mode needs a live endpoint: the static site's serverless function (static.json "live")
  // or the local server. On the static site the status endpoint is asked first: a cap or an error keeps
  // the recorded demo running, with a notice and the reason in the status bar.
  Director.prototype.canGoLive = function () {
    if (this.mode !== 'recorded' && this.mode !== 'live') return false;
    var st = Forkquill.staticInfo;
    return st ? !!st.live : !!this.serverUp;
  };
  Director.prototype.toggleLive = function () {
    if (!this.canGoLive() || this.switching) return Promise.resolve(false);
    return this.setLive(this.mode !== 'live');
  };
  // the scene on screen keeps playing; only its label and the menu's locks change
  Director.prototype.relabel = function () {
    if (!/^recorded:/.test(this.source)) return;
    this.sourceLabel = this.sourceLabel.replace(/^RECORDED (real stream|branch|\(saved branch\)) · /,
      this.mode === 'live' ? (this.staticLive ? 'RECORDED branch · ' : 'RECORDED (saved branch) · ') : 'RECORDED real stream · ');
  };
  Director.prototype.refreshMenu = function () {
    var w = fqWindows().choices;
    if (this.menuShown && w && w.isOpen()) w.refreshFrom(this);
  };
  Director.prototype.setLive = function (on) {
    var self = this;
    if (on === (this.mode === 'live')) return Promise.resolve(true);
    if (!on) {
      this.mark('mode-switch', { to: 'recorded' });
      this.mode = 'recorded'; this.staticLive = false; this.liveOff = null;
      if (this._recIndex) { this.assetIndex = this._recIndex; this._recIndex = null; }
      setUrlMode('recorded');
      // a scene that is not in the recorded demo (generated live, or still streaming) goes back to the
      // last recorded scene of the path
      if (this.recordedKeys && this.recordedKeys.has(this.branchKey)) { this.relabel(); this.refreshMenu(); }
      else this.backToRecorded('Back to the recorded demo.');
      return Promise.resolve(true);
    }
    var st = Forkquill.staticInfo;
    this.switching = true;
    var ask = st ? (st.live ? getJSON(st.live.status) : Promise.resolve({ live: false, message: 'this build has no live endpoint.' }))
      : Promise.resolve(this.serverUp ? { live: true, local: true } : { live: false, message: 'no live server.' });
    return ask.catch(function () { return { live: false, reason: 'network', message: 'the live endpoint did not answer.' }; }).then(function (s) {
      self.switching = false;
      if (!s.live) {
        self.liveOff = liveOffText(s.reason);
        self.mark('live-refused', { reason: s.reason || null });
        self.notice('Live mode is not available: ' + (s.message || 'no live endpoint.') + ' Staying in the recorded demo.');
        return false;
      }
      self.mode = 'live'; self.liveOff = null;
      if (s.local) { self.staticLive = false; self._recIndex = self.assetIndex; self.assetIndex = null; }
      else { self.staticLive = true; self.live = { left: s.remainingToday, cap: s.limits.dailyGenerations }; }
      setUrlMode('live');
      self.relabel(); self.refreshMenu();
      self.mark('mode-switch', { to: 'live', left: self.live ? self.live.left : null });
      return true;
    });
  };
  // OK on a locked choice: switch to live mode, then generate exactly that branch.
  Director.prototype.pickLocked = function (label) {
    var self = this;
    this.mark('locked-pick', { label: label });
    return this.setLive(true).then(function (ok) {
      var n = self.labels.indexOf(label);
      if (ok && n >= 0 && self.done) self.onPick(n);
      return ok;
    });
  };
  function setUrlMode(mode) {
    try {
      var u = new URL(location.href);
      if (mode === 'live') u.searchParams.set('mode', 'live'); else u.searchParams.delete('mode');
      history.replaceState(null, '', u.toString());
    } catch (e) { /* no history API (file://): the switch still works */ }
  }
  // Status bar tag: live scenes left today while live mode is on, or why it is off.
  Director.prototype.liveTag = function () {
    if (this.staticLive && this.live) return this.live.left + '/' + this.live.cap + ' live scenes left today';
    if (this.liveOff) return 'live off: ' + this.liveOff;
    return '';
  };
  Director.prototype.notice = function (msg) {
    pages('', msg, 14).forEach(function (pg) { this.queue.push({ lines: pg }); }, this);
    this.mark('notice', { message: msg });
  };

  Director.prototype.fail = function (msg) {
    this.queue.push({ lines: pages('', msg, 2)[0] });
    this.streaming = false; this.done = true;
    this.mark('error', { message: msg });
  };

  Director.prototype.feed = function (chunk, complete) {
    if (chunk) { this.chunks++; if (!this.firstChunkAt) { this.firstChunkAt = performance.now(); this.mark('first-chunk', {}); } }
    this.text += chunk;
    this.result = this.parser.push(chunk, complete);
    if (complete) {
      this.streaming = false; this.done = true; this.mark('stream-end', {});
      // local live mode saves the stream as a recording; the static site keeps nothing
      if (this.mode === 'live' && !this.staticLive && this.recordedKeys && /^live:/.test(this.source)) this.recordedKeys.add(this.branchKey);
    }
    this.sync();
  };

  // Ordered statement ids of root's beats list, read from the root line once it is complete.
  Director.prototype.rootRefs = function () {
    if (this.refs) return this.refs;
    var nl = this.text.indexOf('\n');
    if (nl < 0 && !this.done) return null;
    var line = nl < 0 ? this.text : this.text.slice(0, nl);
    var m = line.match(/\[([^\]]*)\]/);
    if (!m) return null;
    var ids = m[1].split(',').map(function (s) { return s.trim(); }).filter(function (s) { return /^[A-Za-z_][A-Za-z0-9_]*$/.test(s); });
    this.refs = ids.length ? ids : null;
    return this.refs;
  };

  // A statement is final when a newline follows its line (or the stream ended).
  Director.prototype.lineComplete = function (id) {
    if (this.done) return true;
    var re = new RegExp('(^|\\n)' + id + '\\s*=[^\\n]*\\n');
    return re.test(this.text);
  };

  Director.prototype.sync = function () {
    var r = this.result;
    if (!r || !isEl(r.root)) return;
    var root = r.root, props = root.props || {};
    this.title = props.title || this.title;

    // Background: request as soon as the root line is complete.
    if (!this.bgRequested && typeof props.background === 'string' && props.background && this.text.indexOf('\n') > 0) {
      this.bgRequested = true;
      this.loadAsset('background', '', props.background);
    }

    var byId = {};
    (props.beats || []).forEach(function (b) { if (isEl(b) && b.statementId) byId[b.statementId] = b; });
    var unknown = {};
    (r.meta.errors || []).forEach(function (e) { if (e.code === 'unknown-component' && e.statementId) unknown[e.statementId] = e.component; });

    var refs = this.rootRefs();
    if (!refs) return;
    while (this.refPos < refs.length) {
      var id = refs[this.refPos];
      if (unknown[id] && this.lineComplete(id)) { this.showUnknown(unknown[id]); this.refPos++; continue; }
      var el = byId[id];
      if (!el) { if (this.done) { this.refPos++; continue; } break; }
      if (el.typeName === 'ChoiceMenu') { this.menu = el; this.updateMenu(); if (this.lineComplete(id)) this.queuePrompt(); break; }
      if (!this.lineComplete(id)) break;
      this.commitBeat(el);
      this.refPos++;
    }
    if (this.done && this.menu) { this.updateMenu(); this.queuePrompt(); }
  };

  Director.prototype.showUnknown = function (name) {
    if (this.unknownShown[name]) return;
    this.unknownShown[name] = true;
    this.queue.push({ lines: ['\\C[2][Not supported here: ' + escapeMV(name) + ']\\C[0]'] });
    this.mark('unknown-component', { component: name });
  };

  // The menu's prompt is shown as the last message page (the command window has no prompt of its own),
  // unless the scene's last beat already ends with that text.
  Director.prototype.queuePrompt = function () {
    if (this.promptQueued || !this.menu) return;
    this.promptQueued = true;
    var prompt = String(this.menu.props.prompt || '').trim();
    var dup = !prompt || (norm(prompt) && norm(this.lastBeatText).slice(-norm(prompt).length) === norm(prompt));
    if (!dup) pages('', prompt).forEach(function (pg) { this.queue.push({ lines: pg, prompt: true }); }, this);
    this.mark('prompt', { shown: !dup, duplicate: !!prompt && dup });
  };

  Director.prototype.commitBeat = function (b) {
    var p = b.props || {};
    if (b.typeName === 'Narration') {
      pages('', p.text || '').forEach(function (pg) { this.queue.push({ lines: pg }); }, this);
      if (this.sceneFacts.length < 3) this.sceneFacts.push(firstSentence(p.text));
      this.lastBeatText = p.text || '';
    } else if (b.typeName === 'Speaker') {
      var asset = p.portrait ? this.loadAsset('portrait', p.name || '', p.portrait) : null;
      pages(p.name || '???', p.line || '').forEach(function (pg) { this.queue.push({ lines: pg, speaker: p.name || '???', portrait: asset }); }, this);
      this.lastBeatText = p.line || '';
      if (!this.sceneSpeakers.some(function (s) { return s.name === p.name; })) this.sceneSpeakers.push({ name: p.name, portrait: p.portrait || '' });
      if (this.sceneFacts.length < 3) this.sceneFacts.push((p.name || '') + ': "' + firstSentence(p.line) + '"');
    }
    this.mark('beat', { component: b.typeName, id: b.statementId });
  };

  Director.prototype.choiceElements = function () {
    return ((this.menu && this.menu.props.choices) || []).filter(isEl);
  };

  Director.prototype.choiceRecorded = function (label) {
    if (this.mode !== 'recorded' || !this.recordedKeys) return true;
    var body = { premise: this.story.premise, cast: this.story.cast, path: this.path.concat([label]) };
    return this.recordedKeys.has(core().branchKey(body));
  };

  Director.prototype.updateMenu = function () {
    var labels = this.choiceElements().map(function (c) { return String(c.props.label || ''); }).filter(Boolean);
    var changed = labels.join('\n') !== this.labels.join('\n');
    this.labels = labels;
    var w = fqWindows().choices;
    if (!labels.length || !w) return;
    if (!this.menuShown) {
      this.menuShown = true;
      w.openFor(this);
      this.mark('menu-open', { count: labels.length, live: this.streaming });
    } else if (changed || this.done) {
      w.refreshFrom(this);
    }
    if (changed) this.mark('choices', { count: labels.length, live: this.streaming, labels: labels.slice() });
  };

  // Called every frame from Scene_Map.update.
  Director.prototype.update = function () {
    var w = fqWindows();
    var waiting = this.streaming && !this.firstVisible();
    if (w.writing) w.writing.setWaiting(waiting ? (performance.now() - this.requestedAt) / 1000 : -1);
    if (waiting && this.writingMarked !== this.depth) { this.writingMarked = this.depth; this.mark('writing-indicator', {}); }
    if (!$gameMessage.isBusy() && this.queue.length) {
      var page = this.queue.shift();
      $gameMessage.setPositionType(2); // bottom, full width
      $gameMessage.setBackground(0);
      page.lines.forEach(function (l) { $gameMessage.add(l); });
      this.promptOnScreen = !!page.prompt;
      this.pageSpeaker = page.speaker || ''; // shown in the name tab; narration and the prompt have none
      // a speaker without a usable cut-out speaks with no portrait (never someone else's face)
      if (page.speaker) { if (page.portrait) this.showPortrait(page.portrait); else this.hidePortrait('no portrait in the scene'); }
      this.mark('page', { left: this.queue.length });
    }
    if (w.choices && this.menuShown) w.choices.updateState(this);
    if (w.help && w.choices) w.help.follow(w.choices);
    // a page that arrives behind a held page (e.g. a stream error) releases the hold so it can be read
    var mw = SceneManager._scene._messageWindow;
    if (mw && mw._fqHold && this.queue.length) { mw.terminateMessage(); this.mark('hold-released', {}); }
  };

  Director.prototype.firstVisible = function () { return this.menuShown || this.log.some(function (e) { return e.type === 'page' && e.depth === this.depth; }, this); };
  // All pages read; the last page may stay on screen (held) while the menu takes the pick.
  Director.prototype.narrationDone = function () {
    var mw = SceneManager._scene && SceneManager._scene._messageWindow;
    return this.queue.length === 0 && (!$gameMessage.isBusy() || !!(mw && mw._fqHold));
  };

  Director.prototype.onPick = function (n) {
    var el = this.choiceElements()[n];
    var label = this.labels[n];
    var stepMsg = label, context = null;
    try {
      var plan = el && core().evaluate(el).props.action;
      var step = plan && plan.steps && plan.steps.filter(function (s) { return s.type === 'continue_conversation'; })[0];
      if (step) { stepMsg = step.message || label; context = step.context || null; }
    } catch (e) { /* action is optional */ }
    $gameVariables.setValue(VAR_CHOICE, n + 1);
    this.depth++;
    $gameVariables.setValue(VAR_DEPTH, this.depth);
    var sid = context && context.flag ? switchFor(String(context.flag)) : 0;
    if (sid > 0) $gameSwitches.setValue(sid, true);
    this.summaries.push({ title: this.title, speakers: this.sceneSpeakers.slice(), facts: this.sceneFacts.slice(), picked: label });
    this.path.push(label);
    var pick = { label: label, message: stepMsg, context: context, index: n };
    this.lastPick = pick;
    this.mark('pick', { index: n, label: label, flag: context && context.flag, switchId: sid, variable: $gameVariables.value(VAR_CHOICE) });
    fqWindows().choices.closeMenu();
    var mw = SceneManager._scene._messageWindow;
    if (mw && mw._fqHold) { mw._fqHold = false; mw.terminateMessage(); }
    this.portraitOwner = null;
    Portrait.hide(); // fades out while the next scene is requested
    this.request(pick);
  };

  // --- assets (Monid via server, or the static asset index) ---
  Director.prototype.loadAsset = function (kind, character, prompt) {
    var self = this, k = core().assetKey(kind, character, prompt);
    var holder = this.assets[k];
    if (holder) { holder.depth = this.depth; if (holder.ready && kind === 'background') this.showBackground(holder); return holder; }
    holder = { kind: kind, prompt: prompt, character: character, ready: false, data: null, wantShow: false, depth: this.depth };
    this.assets[k] = holder;
    if (kind === 'background' && !$gameScreen.picture(PIC_BG)) this.showPlaceholderBackground();
    var p;
    if (this.assetIndex) {
      var hit = this.assetIndex[k];
      // live scenes on the static site describe new art; use cached Monid art of the same character
      if (!hit && this.staticLive) hit = nearestAsset(this.assetIndex, kind, character);
      // a portrait that is not in the recorded set (or has no passing cut-out) is not shown at all
      p = Promise.resolve(hit && hit.name ? { name: hit.name, kind: kind, tool: hit.tool, mask: hit.mask || null, source: 'cache' }
        : kind === 'portrait' ? { name: null, kind: kind, source: 'none', reason: hit ? 'no passing cut-out' : 'not in recorded asset set' }
        : { name: 'placeholder_bg', kind: kind, source: 'placeholder', reason: 'not in recorded asset set' });
    } else {
      p = fetch('api/asset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: kind, prompt: prompt, character: character }) }).then(function (r) { return r.json(); });
    }
    p.then(function (data) {
      if (data.error) throw new Error(data.error);
      holder.data = data; holder.ready = true;
      if (data.source === 'none') { /* no art for this one: credit unchanged */ }
      else if (data.source !== 'placeholder') self.credit = 'Art generated with Monid: ' + (data.tool || TOOL_CREDIT) + (data.source === 'cache' ? ' (cached)' : '');
      else if (!self.credit) self.credit = 'Art: placeholder (' + data.reason + ')';
      self.mark('asset', { kind: kind, source: data.source, name: data.name, ref: data.subjectReference || null, ms: Math.round(performance.now() - self.requestedAt) });
      if (holder.depth !== self.depth) { self.mark('asset-stale', { kind: kind, name: data.name }); return; }
      if (kind === 'background') self.showBackground(holder);
      else if (holder.wantShow) self.showPortrait(holder);
    }).catch(function (e) { self.mark('asset-error', { kind: kind, message: e.message }); });
    return holder;
  };

  // The picture most used for this character (or background) in the recorded demo: the scenes' own art,
  // not a stray older take. Ties go to the first key in sort order.
  function liveOffText(reason) {
    return ({ 'daily-cap': 'daily limit reached', 'ip-daily-cap': 'your daily limit reached', 'compute-cap': 'daily budget used',
      'provider-rate-limited': 'models rate-limited', 'provider-error': 'no model answered', 'rate-limited': 'too many requests',
      'live-off': 'switched off', 'no-key': 'not configured', network: 'no answer' })[reason] || 'unavailable';
  }
  function nearestAsset(index, kind, character) {
    var prefix = kind + '|' + (kind === 'portrait' ? character : '') + '|', count = {}, first = {};
    Object.keys(index).sort().forEach(function (k) {
      var e = index[k];
      if (k.indexOf(prefix) !== 0 || !e || !e.name) return;
      count[e.name] = (count[e.name] || 0) + 1;
      if (!first[e.name]) first[e.name] = e;
    });
    var best = Object.keys(first).sort(function (a, b) { return count[b] - count[a]; })[0];
    return best ? first[best] : null;
  }

  function fitPicture(id, name, fit, fadeFrames) {
    var bmp = ImageManager.loadPicture(name);
    bmp.addLoadListener(function () {
      var f = fit(bmp.width, bmp.height);
      var s = f.scale * 100;
      $gameScreen.showPicture(id, name, 0, f.x, f.y, s, s, fadeFrames ? 0 : 255, 0);
      if (fadeFrames) $gameScreen.movePicture(id, 0, f.x, f.y, s, s, 255, 0, fadeFrames);
    });
  }
  function coverFit(w, h) { var s = Math.max(Graphics.width / w, Graphics.height / h); return { scale: s, x: (Graphics.width - w * s) / 2, y: (Graphics.height - h * s) / 2 }; }

  // ---------------------------------------------------------------------------
  // Portrait motion (time-based, so it runs the same at any frame rate). Enter: fade in + slide 24 px in
  // from the right, 250 ms ease-out. Exit (speaker change, a speaker with no portrait, a pick): fade out,
  // 160 ms, then the next portrait enters. Idle: very slight breathing, scale 1.000-1.006 over 4 s,
  // anchored at the bottom centre. Reduced motion (?reducedMotion=1 or the OS setting): no slide, no
  // breathing, opacity fades only. ?motionSlow=N stretches every duration N times (frame captures).
  // ---------------------------------------------------------------------------
  var MOTION = { enterMs: 250, exitMs: 160, slide: 24, breathAmp: 0.006, breathMs: 4000 };
  MOTION.reduced = query.get('reducedMotion') === '1' || (query.get('reducedMotion') !== '0' && !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches));
  MOTION.slow = Math.max(1, Number(query.get('motionSlow')) || 1);
  function easeOutCubic(p) { return 1 - Math.pow(1 - p, 3); }
  function easeInQuad(p) { return p * p; }
  var Portrait = {
    phase: 'none', name: null, base: null, t0: 0, from: 0, next: null, token: 0,
    mark: function (type, data) { if (window.$fq) window.$fq.mark(type, data); },
    // the picture that is (or will be) on screen once motion settles
    target: function () { return this.phase === 'exit' ? (this.next || null) : this.name; },
    show: function (name) {
      if (this.target() === name) return false;
      if (this.phase === 'none') this.enter(name);
      else if (this.phase === 'exit') this.next = name;
      else { this.next = name; this.exit(); }
      return true;
    },
    hide: function () {
      if (this.phase === 'exit') { this.next = null; return; }
      if (this.phase !== 'none') { this.next = null; this.exit(); }
    },
    clear: function () { this.token++; this.phase = 'none'; this.name = null; this.next = null; $gameScreen.erasePicture(PIC_PORTRAIT); },
    enter: function (name) {
      var self = this, token = ++this.token;
      this.phase = 'loading'; this.name = name; this.next = null;
      var bmp = ImageManager.loadPicture(name);
      bmp.addLoadListener(function () {
        if (token !== self.token) return;
        var f = portraitFit(bmp.width, bmp.height);
        self.base = { x: f.x, y: f.y, s: f.scale * 100, w: bmp.width * f.scale, h: bmp.height * f.scale };
        var dx = MOTION.reduced ? 0 : MOTION.slide;
        $gameScreen.showPicture(PIC_PORTRAIT, name, 0, f.x + dx, f.y, self.base.s, self.base.s, 0, 0);
        self.phase = 'enter'; self.t0 = performance.now();
        self.mark('portrait-enter', { name: name, slide: dx, ms: MOTION.enterMs * MOTION.slow, reduced: MOTION.reduced });
      });
    },
    exit: function () {
      var pic = $gameScreen.picture(PIC_PORTRAIT);
      this.token++;
      if (!pic || !pic.name()) { this.phase = 'none'; this.name = null; if (this.next) this.enter(this.next); return; }
      this.phase = 'exit'; this.t0 = performance.now(); this.from = pic.opacity();
      this.mark('portrait-exit', { name: this.name });
    },
    update: function () {
      var pic = $gameScreen.picture(PIC_PORTRAIT), now = performance.now(), b = this.base;
      if (this.phase === 'enter' || this.phase === 'idle' || this.phase === 'exit') { if (!pic || pic.name() !== this.name) { this.phase = 'none'; return; } }
      if (this.phase === 'enter') {
        var p = Math.min(1, (now - this.t0) / (MOTION.enterMs * MOTION.slow)), e = easeOutCubic(p);
        pic._opacity = 255 * e;
        pic._x = b.x + (MOTION.reduced ? 0 : MOTION.slide * (1 - e));
        if (p >= 1) { this.phase = 'idle'; this.mark('portrait-entered', { name: this.name, ms: Math.round(now - this.t0) }); this.t0 = now; }
      } else if (this.phase === 'idle') {
        if (MOTION.reduced) return;
        var k = 1 + MOTION.breathAmp * (1 - Math.cos(2 * Math.PI * (now - this.t0) / MOTION.breathMs)) / 2;
        pic._scaleX = pic._scaleY = b.s * k;
        pic._x = b.x + b.w * (1 - k) / 2; // bottom centre stays put
        pic._y = b.y + b.h * (1 - k);
      } else if (this.phase === 'exit') {
        var q = Math.min(1, (now - this.t0) / (MOTION.exitMs * MOTION.slow));
        pic._opacity = this.from * (1 - easeInQuad(q));
        if (q >= 1) {
          $gameScreen.erasePicture(PIC_PORTRAIT);
          this.phase = 'none'; this.name = null;
          this.mark('portrait-exited', { ms: Math.round(now - this.t0) });
          if (this.next) this.enter(this.next);
        }
      }
    },
  };
  window.ForkquillMotion = { MOTION: MOTION, Portrait: Portrait };

  Director.prototype.showPlaceholderBackground = function () { fitPicture(PIC_BG, 'placeholder_bg', coverFit, 0); };
  Director.prototype.showBackground = function (holder) { fitPicture(PIC_BG, holder.data.name, coverFit, 40); this.mark('background-shown', { name: holder.data.name, source: holder.data.source }); };
  // Cut-out portraits only. No usable cut-out (no passing magenta key and no passing portrait of the same
  // character) means no portrait: the line is shown as text only, never in a box.
  Director.prototype.showPortrait = function (holder) {
    holder.wantShow = true;
    if (!holder.ready) { if (Portrait.target() && this.portraitOwner !== holder) this.hidePortrait('art loading'); return; }
    if (holder.depth !== this.depth) return;
    if (!holder.data.name) { this.hidePortrait(holder.data.reason || 'no portrait'); return; }
    this.portraitOwner = holder;
    // same portrait already on screen (or entering): no re-fade; else fade the old one out, slide this in
    if (Portrait.show(holder.data.name)) this.mark('portrait-shown', { name: holder.data.name, source: holder.data.source });
  };
  Director.prototype.hidePortrait = function (reason) {
    this.portraitOwner = null;
    if (!Portrait.target()) return;
    Portrait.hide();
    this.mark('portrait-hidden', { reason: reason });
  };

  // Flag name -> switch id. Named switches win; new flags take the first unnamed slot.
  function switchFor(flag) {
    var names = $dataSystem.switches, id = names.indexOf(flag);
    if (id > 0) return id;
    for (var i = 1; i < names.length; i++) if (!names[i]) { names[i] = flag; return i; }
    return 0;
  }

  // Load generated pictures with their real extension (.png with alpha, .jpg backgrounds), smoothed like
  // MV's own pictures (they are always drawn scaled).
  var _loadPicture = ImageManager.loadPicture;
  ImageManager.loadPicture = function (filename, hue) {
    if (!/\.(png|jpg)$/.test(filename)) return _loadPicture.call(this, filename, hue);
    var bmp = this.loadNormalBitmap('img/pictures/' + encodeURIComponent(filename), hue || 0);
    bmp.smooth = true;
    return bmp;
  };

  // ---------------------------------------------------------------------------
  // Native windows
  // ---------------------------------------------------------------------------
  // Screen rect of the portrait sprite (Picture #2) once its bitmap is loaded, else null.
  function portraitRect() {
    var sc = SceneManager._scene, set = sc && sc._spriteset;
    var pic = $gameScreen.picture(PIC_PORTRAIT);
    if (!set || !pic || !pic.name()) return null;
    var sp = set._pictureContainer.children.filter(function (c) { return c._pictureId === PIC_PORTRAIT; })[0];
    if (!sp || !sp.bitmap || !sp.bitmap.isReady() || !sp.bitmap.width) return null;
    return { x: pic.x(), y: pic.y(), width: sp.bitmap.width * pic.scaleX() / 100, height: sp.bitmap.height * pic.scaleY() / 100 };
  }
  window.ForkquillLayout = { portraitRect: portraitRect, LAYOUT: LAYOUT };

  function fqWindows() { var s = SceneManager._scene; return (s && s._fq) || {}; }

  // "Writing the scene…" during time-to-first-token.
  function Window_FQWriting() { this.initialize.apply(this, arguments); }
  Window_FQWriting.prototype = Object.create(Window_Base.prototype);
  Window_FQWriting.prototype.constructor = Window_FQWriting;
  Window_FQWriting.prototype.standardFontSize = function () { return LEAN.choiceFont; };
  Window_FQWriting.prototype.lineHeight = function () { return LEAN.choiceLine; };
  Window_FQWriting.prototype.standardPadding = function () { return LEAN.choicePad; };
  Window_FQWriting.prototype.initialize = function () {
    var w = 320, h = this.fittingHeight(1);
    Window_Base.prototype.initialize.call(this, (Graphics.boxWidth - w) / 2, LAYOUT.msgTop() - h - LAYOUT.margin, w, h);
    this.openness = 0; this._sec = -2;
  };
  Window_FQWriting.prototype.setWaiting = function (sec) {
    if (sec < 0) { if (this.isOpen() || this.isOpening()) this.close(); this._sec = -2; return; }
    if (!this.isOpen() && !this.isOpening()) this.open();
    var dots = '...'.slice(0, 1 + Math.floor(Graphics.frameCount / 20) % 3);
    var key = Math.floor(sec * 10) + dots;
    if (key === this._sec) return;
    this._sec = key;
    this.contents.clear();
    this.drawText('Writing the scene' + dots + '  ' + sec.toFixed(1) + 's', 0, 0, this.contentsWidth(), 'center');
  };

  // Choice list: a native command window, live-updated while the model writes. Compact: as wide as the
  // longest choice (max 45% of the screen), as high as the number of choices, on the left directly above
  // the message window (clear of the portrait on the right).
  function Window_FQChoices() { this.initialize.apply(this, arguments); }
  Window_FQChoices.prototype = Object.create(Window_Command.prototype);
  Window_FQChoices.prototype.constructor = Window_FQChoices;
  Window_FQChoices.prototype.initialize = function () {
    this._fqItems = []; this._live = true; this._width = 200;
    Window_Command.prototype.initialize.call(this, 0, 0);
    this.openness = 0; this.deactivate();
    this.setHandler('ok', this.onFqOk.bind(this));
  };
  Window_FQChoices.prototype.standardFontSize = function () { return LEAN.choiceFont; };
  Window_FQChoices.prototype.lineHeight = function () { return LEAN.choiceLine; };
  Window_FQChoices.prototype.standardPadding = function () { return LEAN.choicePad; };
  Window_FQChoices.prototype.windowWidth = function () { return this._width || 200; };
  Window_FQChoices.prototype.numVisibleRows = function () { return Math.max(1, Math.min(5, (this._fqItems || []).length)); };
  Window_FQChoices.prototype.makeCommandList = function () {
    (this._fqItems || []).forEach(function (it) { this.addCommand(it.label, 'fq', it.enabled, it); }, this);
  };
  // A choice whose branch is not in the recorded demo is locked: dimmed, with a small lock icon, and a
  // one-line help window says what OK does when the cursor is on it (switch to live mode, generate it).
  Window_FQChoices.prototype.items = function (d) {
    var items = d.labels.map(function (l) {
      var rec = d.choiceRecorded(l);
      return { label: l, locked: !rec, enabled: d.done, raw: l };
    });
    if (!d.done) items.push({ label: 'still writing...', locked: false, enabled: false, raw: null });
    return items;
  };
  var LOCK_W = 12, LOCK_GAP = 6;
  Window_FQChoices.prototype.isLocked = function (index) { var it = this._fqItems[index]; return !!(it && it.locked); };
  // padlock drawn on the canvas (no icon sheet needed): shackle arc + body, 12x16 px
  Window_FQChoices.prototype.drawLock = function (x, y) {
    var ctx = this.contents.context;
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = this.textColor(0);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x + 2.5, y + 8); ctx.lineTo(x + 2.5, y + 5.5);
    ctx.arc(x + 6, y + 5.5, 3.5, Math.PI, 0);
    ctx.lineTo(x + 9.5, y + 8);
    ctx.stroke();
    ctx.fillRect(x + 0.5, y + 7.5, 11, 8.5);
    ctx.restore();
    this.contents._setDirty();
  };
  Window_FQChoices.prototype.layout = function () {
    this.resetFontSettings();
    var cap = LEAN.choiceMaxWidth(), pr = portraitRect();
    if (pr) cap = Math.min(cap, pr.x - LAYOUT.margin * 2);
    var inner = this.padding * 2 + this.textPadding() * 2, maxW = 0;
    this._fqItems.forEach(function (it) {
      maxW = Math.max(maxW, this.textWidth(it.label) + (it.locked ? LOCK_W + LOCK_GAP : 0));
    }, this);
    this._width = Math.min(cap, Math.ceil(maxW + inner));
    this.width = this._width;
    this.height = this.windowHeight();
    this.x = LAYOUT.margin;
    this._fqTop = LEAN.stackTop(SceneManager._scene._messageWindow);
    this.y = this._fqTop - this.height;
    this.createContents();
  };
  Window_FQChoices.prototype.drawItem = function (index) {
    var rect = this.itemRectForText(index), it = this._fqItems[index];
    this.resetTextColor();
    this.changePaintOpacity(this.isCommandEnabled(index) && !(it && it.locked));
    var lw = it && it.locked ? LOCK_W + LOCK_GAP : 0;
    this.drawText(this.commandName(index), rect.x, rect.y, rect.width - lw, 'left');
    if (lw) this.drawLock(rect.x + rect.width - LOCK_W, rect.y + Math.floor((this.lineHeight() - 16) / 2));
    this.changePaintOpacity(true);
  };
  Window_FQChoices.prototype.refreshFrom = function (d) {
    var idx = this.index();
    this._fqItems = this.items(d);
    this.layout();
    this.refresh();
    // the cursor starts on a recorded choice (a locked one would cost a live scene on a careless OK)
    var first = this._fqItems.findIndex(function (it) { return it.enabled && !it.locked; });
    if (first < 0) first = this._fqItems.findIndex(function (it) { return it.enabled; });
    this.select(idx >= 0 && this._fqItems[idx] && this._fqItems[idx].enabled ? idx : Math.max(0, first));
  };
  Window_FQChoices.prototype.openFor = function (d) {
    this.refreshFrom(d);
    this.open();
  };
  Window_FQChoices.prototype.updateState = function (d) {
    var wasLive = this._live;
    this._live = !d.done;
    if (wasLive && !this._live) this.refreshFrom(d);
    var canPick = d.done && d.narrationDone() && !d.switching;
    if (canPick && !this.active) { this.activate(); d.mark('menu-active', {}); }
    if (!canPick && this.active) this.deactivate();
    this.contentsOpacity = canPick ? 255 : 160;
  };
  // A pick needs a fresh OK after a short grace: a press meant for a page that was waiting for OK when
  // the stream ended (that page is then held instead of closed) must not pick the first choice.
  var ARM_MS = 250;
  Window_FQChoices.prototype.activate = function () { Window_Command.prototype.activate.call(this); this._fqArmed = false; this._fqArmAt = performance.now() + ARM_MS; };
  Window_FQChoices.prototype.update = function () {
    // directly above the message window, or above the name tab while a speaker's page is shown
    var top = LEAN.stackTop(SceneManager._scene._messageWindow);
    if (this.openness > 0 && top !== this._fqTop) { this._fqTop = top; this.y = top - this.height; }
    if (this.active && !this._fqArmed && performance.now() >= this._fqArmAt && !Input.isPressed('ok') && !TouchInput.isPressed()) this._fqArmed = true;
    if (this.active && !this._fqArmed && (Input.isTriggered('ok') || TouchInput.isTriggered())) window.$fq && window.$fq.mark('ok-ignored', {});
    Window_Command.prototype.update.call(this);
  };
  Window_FQChoices.prototype.processOk = function () { if (this._fqArmed) Window_Command.prototype.processOk.call(this); };
  Window_FQChoices.prototype.closeMenu = function () { this.deactivate(); this.close(); this._fqItems = []; };
  var HELP_LOCKED = 'Not recorded in this demo. Press OK to generate it live.';

  // One-line help above the choice list, shown while the cursor is on a locked choice. Same left edge,
  // at most 45% of the screen wide: the text shrinks from 14 px down to 11 px until it fits.
  function Window_FQHelp() { this.initialize.apply(this, arguments); }
  Window_FQHelp.prototype = Object.create(Window_Base.prototype);
  Window_FQHelp.prototype.constructor = Window_FQHelp;
  Window_FQHelp.prototype.standardPadding = function () { return 6; };
  Window_FQHelp.prototype.lineHeight = function () { return 20; };
  Window_FQHelp.prototype.standardFontSize = function () { return this._font || 14; };
  Window_FQHelp.prototype.initialize = function () {
    Window_Base.prototype.initialize.call(this, LAYOUT.margin, 0, 200, this.fittingHeight(1));
    this.openness = 0; this._shown = ''; this.opacity = 230;
  };
  Window_FQHelp.prototype.setText = function (text) {
    if (text === this._shown) return;
    this._shown = text;
    if (!text) { this.openness = 0; return; }
    var cap = LEAN.choiceMaxWidth(), inner = (this.padding + this.textPadding()) * 2;
    for (this._font = 14; this._font > 11; this._font--) { this.resetFontSettings(); if (this.textWidth(text) + inner <= cap) break; }
    this.resetFontSettings();
    this.width = Math.min(cap, Math.ceil(this.textWidth(text)) + inner);
    this.createContents();
    this.resetFontSettings();
    this.changeTextColor(this.textColor(0));
    this.drawText(text, this.textPadding(), 0, this.contentsWidth() - this.textPadding() * 2, 'left');
    this.openness = 255;
  };
  Window_FQHelp.prototype.text = function () { return this._shown; };
  Window_FQHelp.prototype.follow = function (choices) {
    var on = choices.active && choices.isOpen() && choices.isLocked(choices.index());
    this.setText(on ? HELP_LOCKED : '');
    if (on) { this.x = choices.x; this.y = choices.y - this.height; }
  };
  Window_FQChoices.prototype.onFqOk = function () {
    var it = this._fqItems[this.index()];
    if (!it || !it.enabled) { this.activate(); return; }
    if (it.locked) { this.deactivate(); $fq.pickLocked(it.raw); return; }
    var n = $fq.labels.indexOf(it.raw);
    if (n >= 0) $fq.onPick(n);
  };

  // Status bar: one 14 px line, semi-transparent: mode + model + live counters on the left, the Monid
  // credit on the right. Long labels are shortened step by step until both fit.
  function Window_FQStatus() { this.initialize.apply(this, arguments); }
  Window_FQStatus.prototype = Object.create(Window_Base.prototype);
  Window_FQStatus.prototype.constructor = Window_FQStatus;
  Window_FQStatus.prototype.initialize = function () {
    Window_Base.prototype.initialize.call(this, 0, 0, Graphics.boxWidth, LAYOUT.statusH);
    this.opacity = 150; this._text = '';
  };
  Window_FQStatus.prototype.standardPadding = function () { return 6; };
  Window_FQStatus.prototype.standardFontSize = function () { return LAYOUT.statusFont; };
  Window_FQStatus.prototype.lineHeight = function () { return LAYOUT.statusH - 12; };
  // (left, credit) pairs from fullest to shortest; the mode label ("RECORDED real stream", "LIVE",
  // "SIMULATED fixture") is kept longest, then the credit is shortened, then the label.
  // The badge (LIVE / RECORDED / SIMULATED) and, on the static site, the live tag ("187/200 live scenes
  // left today" or "live off: daily limit reached") are never dropped; everything else shortens first.
  Window_FQStatus.prototype.texts = function (d) {
    var state = d.streaming ? (d.chunks ? 'streaming' : 'waiting for first token') : (d.done ? 'done' : '');
    var counts = '  |  ' + state + ' · ' + d.text.length + ' chars / ' + d.chunks + ' chunks';
    var label = d.sourceLabel || d.mode.toUpperCase();
    var l1 = label.replace(' · original timing', '').replace(/google\//, '');
    var l2 = l1.replace(/ · \d{4}-\d{2}-\d{2}/, '');
    var l3 = l2.replace('RECORDED real stream', 'RECORDED');
    var l4 = l3.split(' · ')[0].replace(/ \(fallback after .*\)$/, '');
    var tag = d.liveTag ? d.liveTag() : '';
    var t = function (l) { return tag ? l + ' · ' + tag : l; };
    var credit = d.credit || 'Art generated with Monid: ' + TOOL_CREDIT + ' (pending)';
    var c1 = credit.replace('Art generated with Monid: ', 'Art: Monid ').replace(' /v1/image_generation', ' image_generation');
    var c2 = credit.replace('Art generated with Monid: ', 'Art: Monid · ').replace(' /v1/image_generation', '');
    return [[label, credit], [l1, credit], [l1, c1], [l2, c1], [l2, c2], [l3, c2], [l4, c2]].map(function (p) { return [t(p[0]) + counts, p[1]]; })
      .concat([[t(l4), c2], [t(l4), 'Art: Monid']]);
  };
  // Buttons at the right end: "⛶ Fullscreen" (only where the Fullscreen API exists: not on iPhone Safari),
  // then the mode button: "▶ Try LIVE" in the recorded demo, "◀ Recorded demo" in live mode (only where a
  // live endpoint exists). Click/tap them, or press F / L; nothing reloads the page.
  var BTN_PAD = 7, BTN_ICON = 7, BTN_GAP = 5, FS_ICON = 10, BTN_SPACE = 8;
  var FS = function () { return window.ForkquillScreen && window.ForkquillScreen.fullscreen; };
  Window_FQStatus.prototype.buttonText = function (d) {
    if (!d.canGoLive || !d.canGoLive()) return '';
    if (d.switching) return 'Checking live...';
    return d.mode === 'live' ? 'Recorded demo' : 'Try LIVE';
  };
  Window_FQStatus.prototype.fullscreenText = function () {
    var fs = FS();
    if (!fs || !fs.available()) return '';
    return fs.active() ? 'Exit fullscreen' : 'Fullscreen';
  };
  Window_FQStatus.prototype.buttonWidth = function (label, icon) { return label ? Math.ceil(this.textWidth(label)) + BTN_PAD * 2 + icon + BTN_GAP : 0; };
  // a rounded pill with an icon drawn on the canvas (no icon sheet or glyph font needed); returns its screen rect
  Window_FQStatus.prototype.drawPill = function (label, x, w, color, icon, iconW) {
    var h = this.lineHeight(), ctx = this.contents.context;
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)'; ctx.strokeStyle = color; ctx.lineWidth = 1.5;
    var r = 6, x0 = x + 0.75, y0 = 0.75, x1 = x + w - 0.75, y1 = h - 0.75;
    ctx.beginPath();
    ctx.moveTo(x0 + r, y0); ctx.lineTo(x1 - r, y0); ctx.arcTo(x1, y0, x1, y0 + r, r); ctx.lineTo(x1, y1 - r); ctx.arcTo(x1, y1, x1 - r, y1, r);
    ctx.lineTo(x0 + r, y1); ctx.arcTo(x0, y1, x0, y1 - r, r); ctx.lineTo(x0, y0 + r); ctx.arcTo(x0, y0, x0 + r, y0, r); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = ctx.strokeStyle = color;
    icon(ctx, x + BTN_PAD, h / 2);
    ctx.restore();
    this.contents._setDirty();
    this.changeTextColor(color);
    var tx = x + BTN_PAD + iconW + BTN_GAP;
    this.drawText(label, tx, 0, w - (tx - x), 'left');
    return { x: this.x + this.padding + x, y: this.y, w: w, h: this.height };
  };
  function arrowIcon(toLive) {
    return function (ctx, ax, cy) {
      ctx.beginPath();
      if (toLive) { ctx.moveTo(ax, cy - 5); ctx.lineTo(ax + BTN_ICON, cy); ctx.lineTo(ax, cy + 5); }
      else { ctx.moveTo(ax + BTN_ICON, cy - 5); ctx.lineTo(ax, cy); ctx.lineTo(ax + BTN_ICON, cy + 5); }
      ctx.closePath(); ctx.fill();
    };
  }
  // ⛶: four corner brackets
  function fullscreenIcon(ctx, x, cy) {
    var s = FS_ICON, y = cy - s / 2, k = 3.5;
    ctx.lineWidth = 1.6; ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y + k); ctx.lineTo(x, y); ctx.lineTo(x + k, y);
    ctx.moveTo(x + s - k, y); ctx.lineTo(x + s, y); ctx.lineTo(x + s, y + k);
    ctx.moveTo(x, y + s - k); ctx.lineTo(x, y + s); ctx.lineTo(x + k, y + s);
    ctx.moveTo(x + s - k, y + s); ctx.lineTo(x + s, y + s); ctx.lineTo(x + s, y + s - k);
    ctx.stroke();
  }
  var inRect = function (r, x, y) { return !!(r && x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h); };
  Window_FQStatus.prototype.hitButton = function (x, y) { return !!this._button && inRect(this._btnRect, x, y); };
  Window_FQStatus.prototype.hitFullscreen = function (x, y) { return !!this._fsButton && inRect(this._fsRect, x, y); };
  Window_FQStatus.prototype.update = function () {
    Window_Base.prototype.update.call(this);
    var d = window.$fq;
    if (!d) return;
    if (TouchInput.isTriggered() && this.hitButton(TouchInput.x, TouchInput.y)) { d.mark('live-button', { mode: d.mode }); d.toggleLive(); }
    var btn = this.buttonText(d), toLive = d.mode !== 'live', fs = this.fullscreenText();
    var t = this.texts(d), key = t[0][0] + t[0][1] + '|' + btn + '|' + fs;
    if (key === this._text) return;
    this._text = key;
    this.contents.clear();
    this.resetFontSettings();
    var gap = 16, bw = this.buttonWidth(btn, BTN_ICON), fw = this.buttonWidth(fs, FS_ICON);
    var bx = this.contentsWidth() - bw, fx = bx - (bw ? BTN_SPACE : 0) - fw;
    var W = fx - (bw || fw ? 10 : 0), pick = t[t.length - 1];
    for (var i = 0; i < t.length; i++) if (this.textWidth(t[i][0]) + gap + this.textWidth(t[i][1]) <= W) { pick = t[i]; break; }
    var left = pick[0], credit = pick[1];
    this._button = btn ? (toLive ? '▶ ' : '◀ ') + btn : '';
    this._fsButton = fs ? '⛶ ' + fs : '';
    // what is on screen (tests read it)
    this._shown = left + '  ||  ' + credit + (fs ? '  ||  ' + this._fsButton : '') + (btn ? '  ||  ' + this._button : '');
    this._fsRect = fs ? this.drawPill(fs, fx, fw, this.textColor(0), fullscreenIcon, FS_ICON) : null;
    this._btnRect = btn ? this.drawPill(btn, bx, bw, this.textColor(toLive ? 3 : 14), arrowIcon(toLive), BTN_ICON) : null;
    this.resetFontSettings();
    var cw = Math.min(this.textWidth(credit), W / 2);
    var badge = /^LIVE/.test(left) ? 3 : /^RECORDED/.test(left) ? 14 : 2;
    this.changeTextColor(this.textColor(badge));
    this.drawText(left, 0, 0, W - cw - gap, 'left');
    this.changeTextColor(this.textColor(d.credit.indexOf('Monid') >= 0 ? 24 : 8));
    this.drawText(credit, W - cw, 0, cw, 'right');
  };

  // Fullscreen needs a user gesture, so it is toggled inside the DOM event (click, touchend, F keydown),
  // not in the game loop. A tap on the status bar never advances the message window (barTouch below).
  var fsLast = 0;
  function fullscreenFrom(source) {
    var fs = FS(), now = performance.now();
    if (!fs || !fs.available() || now - fsLast < 400) return false;
    fsLast = now;
    if (window.$fq) window.$fq.mark('fullscreen-' + source, { active: fs.active() });
    fs.toggle();
    return true;
  }
  function fullscreenHit(pageX, pageY) {
    var b = fqWindows().status;
    return !!(b && Graphics._canvas && b.hitFullscreen(Graphics.pageToCanvasX(pageX), Graphics.pageToCanvasY(pageY)));
  }
  document.addEventListener('click', function (e) { if (fullscreenHit(e.pageX, e.pageY)) fullscreenFrom('button'); });
  document.addEventListener('touchend', function (e) {
    var t = e.changedTouches && e.changedTouches[0];
    if (t && fullscreenHit(t.pageX, t.pageY)) fullscreenFrom('button');
  });
  var typing = function () { return /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement && document.activeElement.tagName) || ''); };
  document.addEventListener('keydown', function (e) {
    if (e.keyCode !== 70 || e.ctrlKey || e.altKey || e.metaKey || e.repeat || typing()) return; // F
    if (fullscreenFrom('key')) e.preventDefault();
  });

  // Auto-advance narration while the model is still writing; the player can always press OK.
  var _WM_update = Window_Message.prototype.update;
  Window_Message.prototype.update = function () {
    // the scene's last page (normally the prompt) stays on screen while the menu takes the pick,
    // like Show Text + Show Choices: no pause arrow, no OK needed, closed by the pick
    if (this.pause && !this._textState && this.fqHoldNow()) { this.pause = false; this._fqHold = true; }
    this._fqPauseFrames = this.pause ? (this._fqPauseFrames || 0) + 1 : 0;
    _WM_update.call(this);
  };
  // Hold = keep the page on screen with no pause arrow and no OK. The prompt page is held as soon as it
  // is drawn (it never asks for OK, even while the model is still writing the choices); any other last
  // page is held once the stream has ended.
  Window_Message.prototype.fqHoldNow = function () {
    var d = window.$fq;
    return !!(d && d.menuShown && d.queue.length === 0 && $gameMessage.hasText() && (d.promptOnScreen || d.done));
  };
  var _WM_startInput = Window_Message.prototype.startInput;
  Window_Message.prototype.startInput = function () {
    if (this.fqHoldNow()) { this._fqHold = true; return true; }
    return _WM_startInput.call(this);
  };
  var _WM_isAnySubWindowActive = Window_Message.prototype.isAnySubWindowActive;
  Window_Message.prototype.isAnySubWindowActive = function () { return !!this._fqHold || _WM_isAnySubWindowActive.call(this); };
  var _WM_terminate = Window_Message.prototype.terminateMessage;
  Window_Message.prototype.terminateMessage = function () { this._fqHold = false; _WM_terminate.call(this); };
  var _WM_isTriggered = Window_Message.prototype.isTriggered;
  // a click on the status bar (the mode button) is not an OK for the message window
  function barTouch() { var b = fqWindows().status; return !!(b && TouchInput.y < b.y + b.height); }
  Window_Message.prototype.isTriggered = function () {
    if (barTouch() ? Input.isRepeated('ok') || Input.isRepeated('cancel') : _WM_isTriggered.call(this)) return true;
    var d = window.$fq;
    if (this.pause && d && d.streaming && this._fqPauseFrames >= AUTO_FRAMES) { d.mark('auto-advance', {}); return true; }
    return false;
  };

  // ---------------------------------------------------------------------------
  // Boot + scene hooks
  // ---------------------------------------------------------------------------
  window.$fq = null;

  Scene_Boot.prototype.start = function () {
    Scene_Base.prototype.start.call(this);
    DataManager.setupNewGame();
    SceneManager.goto(Scene_Map);
    this.updateDocumentTitle();
  };

  var _createAllWindows = Scene_Map.prototype.createAllWindows;
  Scene_Map.prototype.createAllWindows = function () {
    _createAllWindows.call(this);
    this._fq = { status: new Window_FQStatus(), writing: new Window_FQWriting(), choices: new Window_FQChoices(), help: new Window_FQHelp() };
    this.addWindow(this._fq.status);
    this.addWindow(this._fq.writing);
    this.addWindow(this._fq.choices);
    this.addWindow(this._fq.help);
  };

  var _Scene_Map_start = Scene_Map.prototype.start;
  Scene_Map.prototype.start = function () {
    _Scene_Map_start.call(this);
    $gameSystem.disableMenu();
    if (!window.$fq) Forkquill.boot();
  };

  var _Scene_Map_update = Scene_Map.prototype.update;
  Input.keyMapper[76] = 'fqLive'; // L: recorded demo <-> live mode
  Scene_Map.prototype.update = function () {
    _Scene_Map_update.call(this);
    if (window.$fq && !typing() && Input.isTriggered('fqLive')) { window.$fq.mark('live-key', { mode: window.$fq.mode }); window.$fq.toggleLive(); }
    if (window.$fq) window.$fq.update();
    Portrait.update();
  };

  // Public API used by the writer panel and tests.
  window.Forkquill = Object.assign(window.Forkquill || {}, {
    Director: Director,
    // A static build ships forkquill/static.json and has no server: skip the API probe there. With
    // ?mode=live, a static build that lists a live endpoint (serverless function) is asked whether live
    // generation is available; the answer stands in for the local server's /api/health.
    probe: function () {
      return fetch('forkquill/static.json', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; }).then(function (j) {
        if (j.mode !== 'recorded') return fetch('api/health', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
        Forkquill.staticInfo = j;
        if (query.get('mode') !== 'live') return null;
        if (!j.live) { j.liveStatus = { live: false, message: 'this build has no live endpoint.' }; return null; }
        return getJSON(j.live.status).then(function (st) {
          j.liveStatus = st;
          return st.live ? { mode: 'live', static: true, chain: st.models.map(function (m) { return 'openui:' + m; }), monid: false, tool: TOOL_CREDIT } : null;
        }).catch(function (e) { j.liveStatus = { live: false, message: 'the live endpoint did not answer (' + e.message + ').' }; return null; });
      });
    },
    boot: function () {
      return Promise.all([Forkquill.probe(), getJSON('forkquill/demo.json').catch(function () { return { premise: '', cast: [] }; })]).then(function (r) {
        var health = r[0], story = r[1], notice = null;
        var mode = query.get('mode') || (health ? 'live' : 'recorded');
        var st = Forkquill.staticInfo;
        var liveOff = null;
        if (st && mode === 'live' && !health) {
          mode = 'recorded';
          notice = 'Live mode is not available: ' + ((st.liveStatus && st.liveStatus.message) || 'no live endpoint.') + ' Playing the recorded demo.';
          liveOff = liveOffText(st.liveStatus && st.liveStatus.reason);
        }
        var staticLive = !!(health && health.static);
        var live = staticLive ? { left: st.liveStatus.remainingToday, cap: st.liveStatus.limits.dailyGenerations } : null;
        // The writer panel (and its edge toggle) is a tool for local live mode. Elsewhere it is hidden
        // unless ?debug=1 or ?writer=1, so the public demo shows only the game.
        var writer = !query.get('nowriter') && ((mode === 'live' && !staticLive) || query.get('debug') === '1' || query.get('writer') === '1');
        if (window.ForkquillWriter && writer) window.ForkquillWriter.init(health, mode, story);
        if (query.get('autostart') === '0') return null;
        return Forkquill.start({ mode: mode, serverUp: !!health, staticLive: staticLive, live: live, liveOff: liveOff, notice: notice, premise: story.premise, cast: story.cast });
      });
    },
    start: function (opts) {
      opts.premise = opts.premise || ''; opts.cast = opts.cast || [];
      return Promise.resolve().then(function () {
        if (opts.mode === 'fixture') return {};
        var sk = core().storyKey(opts);
        return Promise.all([
          opts.mode === 'recorded' || opts.staticLive ? getJSON('forkquill/assets.json').catch(function () { return {}; }) : null,
          getJSON('forkquill/stories/' + sk + '.json').catch(function () { return { branches: {} }; }),
        ]).then(function (res) { return { assetIndex: res[0], recordedKeys: new Set(Object.keys(res[1].branches || {})) }; });
      }).then(function (extra) {
        if (window.$fq && window.$fq.controller) window.$fq.controller.abort();
        if (window.$fq && window.$fq.timers) window.$fq.timers.forEach(clearTimeout);
        var mw = SceneManager._scene._messageWindow;
        if (mw) { mw._fqHold = false; if (mw.isOpen()) mw.terminateMessage(); }
        $gameMessage.clear();
        var w = fqWindows(); if (w.choices) w.choices.closeMenu();
        $gameScreen.erasePicture(PIC_BG); Portrait.clear();
        window.$fq = new Director({ mode: opts.mode, serverUp: opts.serverUp, staticLive: opts.staticLive, live: opts.live, liveOff: opts.liveOff, premise: opts.premise, cast: opts.cast, assetIndex: extra.assetIndex, recordedKeys: extra.recordedKeys });
        window.$fq.request(null);
        if (opts.notice) window.$fq.notice(opts.notice);
        if (window.ForkquillWriter) window.ForkquillWriter.onStart(window.$fq);
        return window.$fq;
      });
    },
  });
})();
