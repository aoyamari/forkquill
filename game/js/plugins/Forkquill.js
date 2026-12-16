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
 * Forkquill component library), loaded before this plugin.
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
 *   ChoiceMenu(prompt, choices)      prompt window + command window, opened as soon
 *                                    as the first Choice label parses, dimmed until
 *                                    the stream ends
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

  // Standard VN layout (816x624): status bar on top, message window at the bottom (4 lines, full width),
  // portrait bottom-aligned on the right so only its lower body sits behind the message window, and the
  // choice list above the message window on the side opposite the portrait (centered when no portrait).
  var LAYOUT = {
    statusH: 72,                       // Window_FQStatus height
    msgH: function () { return 4 * 36 + 18 * 2; }, // Window_Message: 4 lines x lineHeight 36 + padding 18 (MV defaults)
    msgTop: function () { return Graphics.boxHeight - LAYOUT.msgH(); },
    portraitH: 520, faceShare: 0.45, margin: 8,
  };
  // Framed bust (256x316 picture inside a 264x324 window frame), right side, sitting on the message window.
  var FRAME = { w: 264, h: 324, pad: 4 };
  function frameRect() { return { x: Graphics.boxWidth - FRAME.w - LAYOUT.margin, y: LAYOUT.msgTop() - FRAME.h, width: FRAME.w, height: FRAME.h }; }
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
    if (!measurer) { measurer = new Bitmap(1, 1); measurer.fontSize = 28; measurer.fontFace = 'GameFont'; }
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
  function pages(header, text, color) {
    var max = Graphics.boxWidth - 18 * 2 - 6 * 2 - 8;
    var lines = wrap(text, max), out = [], per = header ? 3 : 4;
    for (var i = 0; i < lines.length || i === 0; i += per) {
      var chunk = lines.slice(i, i + per).map(function (l) { return (color ? '\\C[' + color + ']' : '') + escapeMV(l); });
      out.push(header ? ['\\C[6]' + escapeMV(header) + '\\C[0]'].concat(chunk) : chunk);
    }
    return out;
  }
  function isEl(n) { return n && n.type === 'element'; }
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
        self.sourceLabel = (self.mode === 'live' ? 'RECORDED (saved branch) · ' : 'RECORDED real stream · ') + rec.model + ' · ' + String(rec.recordedAt).slice(0, 10) + ' · original timing';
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
      .catch(function (e) { if (e.name !== 'AbortError') self.fail('Stream error: ' + e.message); });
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
      if (this.mode === 'live' && this.recordedKeys && /^live:/.test(this.source)) this.recordedKeys.add(this.branchKey);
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
      if (el.typeName === 'ChoiceMenu') { this.menu = el; this.updateMenu(); break; }
      if (!this.lineComplete(id)) break;
      this.commitBeat(el);
      this.refPos++;
    }
    if (this.done && this.menu) this.updateMenu();
  };

  Director.prototype.showUnknown = function (name) {
    if (this.unknownShown[name]) return;
    this.unknownShown[name] = true;
    this.queue.push({ lines: ['\\C[2][Not supported here: ' + escapeMV(name) + ']\\C[0]'] });
    this.mark('unknown-component', { component: name });
  };

  Director.prototype.commitBeat = function (b) {
    var p = b.props || {};
    if (b.typeName === 'Narration') {
      pages('', p.text || '').forEach(function (pg) { this.queue.push({ lines: pg }); }, this);
      if (this.sceneFacts.length < 3) this.sceneFacts.push(firstSentence(p.text));
    } else if (b.typeName === 'Speaker') {
      var asset = p.portrait ? this.loadAsset('portrait', p.name || '', p.portrait) : null;
      pages(p.name || '???', p.line || '').forEach(function (pg) { this.queue.push({ lines: pg, portrait: asset }); }, this);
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
      fqWindows().prompt.setPrompt(this.menu.props.prompt || '');
      w.openFor(this);
      this.mark('menu-open', { count: labels.length, live: this.streaming });
    } else if (changed || this.done) {
      fqWindows().prompt.setPrompt(this.menu.props.prompt || '');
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
      if (page.portrait) this.showPortrait(page.portrait);
      this.mark('page', { left: this.queue.length });
    }
    if (w.choices && this.menuShown) w.choices.updateState(this);
  };

  Director.prototype.firstVisible = function () { return this.menuShown || this.log.some(function (e) { return e.type === 'page' && e.depth === this.depth; }, this); };
  Director.prototype.narrationDone = function () { return !$gameMessage.isBusy() && this.queue.length === 0; };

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
    fqWindows().prompt.close();
    $gameScreen.erasePicture(PIC_PORTRAIT);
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
      p = Promise.resolve(hit ? { name: hit.name, kind: kind, tool: hit.tool, mask: hit.mask || null, source: 'cache' } : { name: kind === 'portrait' ? 'placeholder_portrait' : 'placeholder_bg', kind: kind, source: 'placeholder', reason: 'not in recorded asset set' });
    } else {
      p = fetch('api/asset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: kind, prompt: prompt, character: character }) }).then(function (r) { return r.json(); });
    }
    p.then(function (data) {
      if (data.error) throw new Error(data.error);
      holder.data = data; holder.ready = true;
      if (data.source !== 'placeholder') self.credit = 'Art generated with Monid: ' + (data.tool || TOOL_CREDIT) + (data.source === 'cache' ? ' (cached)' : '');
      else if (!self.credit) self.credit = 'Art: placeholder (' + data.reason + ')';
      self.mark('asset', { kind: kind, source: data.source, name: data.name, ref: data.subjectReference || null, ms: Math.round(performance.now() - self.requestedAt) });
      if (holder.depth !== self.depth) { self.mark('asset-stale', { kind: kind, name: data.name }); return; }
      if (kind === 'background') self.showBackground(holder);
      else if (holder.wantShow) self.showPortrait(holder);
    }).catch(function (e) { self.mark('asset-error', { kind: kind, message: e.message }); });
    return holder;
  };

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

  Director.prototype.showPlaceholderBackground = function () { fitPicture(PIC_BG, 'placeholder_bg', coverFit, 0); };
  Director.prototype.showBackground = function (holder) { fitPicture(PIC_BG, holder.data.name, coverFit, 40); this.mark('background-shown', { name: holder.data.name, source: holder.data.source }); };
  Director.prototype.showPortrait = function (holder) {
    holder.wantShow = true;
    if (!holder.ready || holder.depth !== this.depth) return;
    if (holder.data.mask === 'framed') {
      // Fallback for characters whose cut-out failed: rectangular bust inside a native window frame.
      this.framedName = holder.data.name;
      var fr = frameRect();
      fitPicture(PIC_PORTRAIT, holder.data.name, function () { return { scale: 1, x: fr.x + FRAME.pad, y: fr.y + FRAME.pad }; }, 24);
    } else {
      this.framedName = null;
      fitPicture(PIC_PORTRAIT, holder.data.name, portraitFit, 24);
    }
    this.mark('portrait-shown', { name: holder.data.name, source: holder.data.source });
  };

  // Flag name -> switch id. Named switches win; new flags take the first unnamed slot.
  function switchFor(flag) {
    var names = $dataSystem.switches, id = names.indexOf(flag);
    if (id > 0) return id;
    for (var i = 1; i < names.length; i++) if (!names[i]) { names[i] = flag; return i; }
    return 0;
  }

  // Load generated pictures with their real extension (.png with alpha, .jpg backgrounds).
  var _loadPicture = ImageManager.loadPicture;
  ImageManager.loadPicture = function (filename, hue) {
    if (/\.(png|jpg)$/.test(filename)) return this.loadNormalBitmap('img/pictures/' + encodeURIComponent(filename), hue || 0);
    return _loadPicture.call(this, filename, hue);
  };

  // ---------------------------------------------------------------------------
  // Native windows
  // ---------------------------------------------------------------------------
  // Screen rect of the portrait sprite (Picture #2) once its bitmap is loaded, else null.
  function portraitRect() {
    var sc = SceneManager._scene, set = sc && sc._spriteset;
    var pic = $gameScreen.picture(PIC_PORTRAIT);
    if (!set || !pic || !pic.name()) return null;
    if (window.$fq && window.$fq.framedName === pic.name()) return frameRect();
    var sp = set._pictureContainer.children.filter(function (c) { return c._pictureId === PIC_PORTRAIT; })[0];
    if (!sp || !sp.bitmap || !sp.bitmap.isReady() || !sp.bitmap.width) return null;
    return { x: pic.x(), y: pic.y(), width: sp.bitmap.width * pic.scaleX() / 100, height: sp.bitmap.height * pic.scaleY() / 100 };
  }
  window.ForkquillLayout = { portraitRect: portraitRect, LAYOUT: LAYOUT };

  function fqWindows() { var s = SceneManager._scene; return (s && s._fq) || {}; }

  // Native window frame around a framed bust portrait (the picture shows through: back opacity 0).
  function Window_FQFrame() { this.initialize.apply(this, arguments); }
  Window_FQFrame.prototype = Object.create(Window_Base.prototype);
  Window_FQFrame.prototype.constructor = Window_FQFrame;
  Window_FQFrame.prototype.initialize = function () {
    var r = frameRect();
    Window_Base.prototype.initialize.call(this, r.x, r.y, r.width, r.height);
    this.openness = 0;
  };
  Window_FQFrame.prototype.standardBackOpacity = function () { return 0; };
  Window_FQFrame.prototype.update = function () {
    Window_Base.prototype.update.call(this);
    var pic = $gameScreen.picture(PIC_PORTRAIT);
    var want = !!(pic && pic.name() && window.$fq && window.$fq.framedName === pic.name());
    if (want && !this.isOpen() && !this.isOpening()) this.open();
    if (!want && (this.isOpen() || this.isOpening())) this.close();
  };

  // "Writing the scene…" during time-to-first-token.
  function Window_FQWriting() { this.initialize.apply(this, arguments); }
  Window_FQWriting.prototype = Object.create(Window_Base.prototype);
  Window_FQWriting.prototype.constructor = Window_FQWriting;
  Window_FQWriting.prototype.initialize = function () {
    var w = 360, h = this.fittingHeight(1);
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

  // Prompt line above the choices.
  function Window_FQPrompt() { this.initialize.apply(this, arguments); }
  Window_FQPrompt.prototype = Object.create(Window_Base.prototype);
  Window_FQPrompt.prototype.constructor = Window_FQPrompt;
  Window_FQPrompt.prototype.initialize = function () {
    Window_Base.prototype.initialize.call(this, 0, 0, 420, this.fittingHeight(1));
    this.openness = 0; this._prompt = '';
  };
  Window_FQPrompt.prototype.setPrompt = function (text) {
    if (text === this._prompt) return;
    this._prompt = text;
    this.redraw();
  };
  // Width wanted for the prompt on one line (capped by the caller).
  Window_FQPrompt.prototype.wantWidth = function () { return textWidth(this._prompt || '') + this.padding * 2 + this.textPadding() * 2 + 8; };
  Window_FQPrompt.prototype.fitTo = function (x, width, bottom) {
    var lines = wrap(this._prompt || '', width - this.padding * 2 - this.textPadding() * 2).slice(0, 4);
    this.move(x, bottom - this.fittingHeight(Math.max(1, lines.length)), width, this.fittingHeight(Math.max(1, lines.length)));
    this.createContents();
    this.redraw();
  };
  Window_FQPrompt.prototype.redraw = function () {
    if (!this.contents) return;
    this.contents.clear();
    var lines = wrap(this._prompt || '', this.contentsWidth() - this.textPadding() * 2).slice(0, 4);
    lines.forEach(function (l, i) { this.drawTextEx('\\C[16]' + escapeMV(l), this.textPadding(), i * this.lineHeight()); }, this);
  };

  // Choice list: a native command window, live-updated while the model writes.
  function Window_FQChoices() { this.initialize.apply(this, arguments); }
  Window_FQChoices.prototype = Object.create(Window_Command.prototype);
  Window_FQChoices.prototype.constructor = Window_FQChoices;
  Window_FQChoices.prototype.initialize = function () {
    this._fqItems = []; this._live = true; this._width = 420;
    Window_Command.prototype.initialize.call(this, 0, 0);
    this.openness = 0; this.deactivate();
    this.setHandler('ok', this.onFqOk.bind(this));
  };
  Window_FQChoices.prototype.windowWidth = function () { return this._width || 420; };
  Window_FQChoices.prototype.numVisibleRows = function () { return Math.max(1, Math.min(5, (this._fqItems || []).length)); };
  Window_FQChoices.prototype.makeCommandList = function () {
    (this._fqItems || []).forEach(function (it) { this.addCommand(it.label, 'fq', it.enabled, it); }, this);
  };
  Window_FQChoices.prototype.items = function (d) {
    var items = d.labels.map(function (l) {
      var rec = d.choiceRecorded(l);
      return { label: rec ? l : l + '  (not recorded)', enabled: d.done && rec, raw: l };
    });
    if (!d.done) items.push({ label: 'still writing...', enabled: false, raw: null });
    return items;
  };
  Window_FQChoices.prototype.layout = function () {
    var maxW = 0, pw = fqWindows().prompt;
    this._fqItems.forEach(function (it) { maxW = Math.max(maxW, this.textWidth(it.label)); }, this);
    var want = Math.max(300, maxW + this.padding * 2 + this.textPadding() * 2 + 8, pw ? Math.min(pw.wantWidth(), 560) : 0);
    var pr = portraitRect();
    this._side = pr ? 'left' : 'center';
    var maxWidth = pr ? pr.x - LAYOUT.margin * 2 : Graphics.boxWidth - 40;
    this._width = Math.min(maxWidth, want);
    this.width = this._width;
    this.height = this.windowHeight();
    this.x = pr ? LAYOUT.margin : Math.round((Graphics.boxWidth - this.width) / 2);
    this.y = LAYOUT.msgTop() - this.height;
    if (pw) pw.fitTo(this.x, this.width, this.y);
    this.createContents();
  };
  Window_FQChoices.prototype.refreshFrom = function (d) {
    var idx = this.index();
    this._fqItems = this.items(d);
    this.layout();
    this.refresh();
    var first = this._fqItems.findIndex(function (it) { return it.enabled; });
    this.select(idx >= 0 && this._fqItems[idx] && this._fqItems[idx].enabled ? idx : Math.max(0, first));
  };
  Window_FQChoices.prototype.openFor = function (d) {
    this.refreshFrom(d);
    this.open(); fqWindows().prompt.open();
  };
  // Re-place the menu when a portrait appears or disappears (art can arrive after the menu opened).
  Window_FQChoices.prototype.update = function () {
    Window_Command.prototype.update.call(this);
    if (this._fqItems && this._fqItems.length && (portraitRect() ? 'left' : 'center') !== this._side) { this.layout(); this.refresh(); }
  };
  Window_FQChoices.prototype.updateState = function (d) {
    var wasLive = this._live;
    this._live = !d.done;
    if (wasLive && !this._live) this.refreshFrom(d);
    var canPick = d.done && d.narrationDone();
    if (canPick && !this.active) { this.activate(); d.mark('menu-active', {}); }
    if (!canPick && this.active) this.deactivate();
    this.contentsOpacity = canPick ? 255 : 160;
  };
  Window_FQChoices.prototype.closeMenu = function () { this.deactivate(); this.close(); this._fqItems = []; };
  Window_FQChoices.prototype.onFqOk = function () {
    var it = this._fqItems[this.index()];
    if (!it || !it.enabled) { this.activate(); return; }
    var n = $fq.labels.indexOf(it.raw);
    $fq.onPick(n);
  };

  // Status bar: mode + model + live counters + Monid credit.
  function Window_FQStatus() { this.initialize.apply(this, arguments); }
  Window_FQStatus.prototype = Object.create(Window_Base.prototype);
  Window_FQStatus.prototype.constructor = Window_FQStatus;
  Window_FQStatus.prototype.initialize = function () {
    Window_Base.prototype.initialize.call(this, 0, 0, Graphics.boxWidth, 24 * 2 + 12 * 2);
    this.opacity = 170; this._text = '';
  };
  Window_FQStatus.prototype.standardPadding = function () { return 12; };
  Window_FQStatus.prototype.standardFontSize = function () { return 17; };
  Window_FQStatus.prototype.lineHeight = function () { return 24; };
  Window_FQStatus.prototype.update = function () {
    Window_Base.prototype.update.call(this);
    var d = window.$fq;
    if (!d) return;
    var state = d.streaming ? (d.chunks ? 'streaming' : 'waiting for first token') : (d.done ? 'done' : '');
    var l1 = (d.sourceLabel || d.mode.toUpperCase()) + '  |  ' + state + '  ' + d.text.length + ' chars / ' + d.chunks + ' chunks';
    var l2 = d.credit || 'Art generated with Monid: ' + TOOL_CREDIT + ' (pending)';
    var t = l1 + '\n' + l2;
    if (t === this._text) return;
    this._text = t;
    this.contents.clear();
    this.resetFontSettings();
    var badge = /^LIVE/.test(l1) ? 3 : /^RECORDED/.test(l1) ? 14 : 2;
    this.changeTextColor(this.textColor(badge));
    this.drawText(l1, 0, 0, this.contentsWidth(), 'left');
    this.changeTextColor(this.textColor(d.credit.indexOf('Monid') >= 0 ? 24 : 8));
    this.drawText(l2, 0, 24, this.contentsWidth(), 'left');
  };

  // Auto-advance narration while the model is still writing; the player can always press OK.
  var _WM_update = Window_Message.prototype.update;
  Window_Message.prototype.update = function () {
    this._fqPauseFrames = this.pause ? (this._fqPauseFrames || 0) + 1 : 0;
    _WM_update.call(this);
  };
  var _WM_isTriggered = Window_Message.prototype.isTriggered;
  Window_Message.prototype.isTriggered = function () {
    if (_WM_isTriggered.call(this)) return true;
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
    this._fq = { status: new Window_FQStatus(), frame: new Window_FQFrame(), writing: new Window_FQWriting(), prompt: new Window_FQPrompt(), choices: new Window_FQChoices() };
    this.addWindow(this._fq.frame);
    this.addWindow(this._fq.status);
    this.addWindow(this._fq.writing);
    this.addWindow(this._fq.prompt);
    this.addWindow(this._fq.choices);
  };

  var _Scene_Map_start = Scene_Map.prototype.start;
  Scene_Map.prototype.start = function () {
    _Scene_Map_start.call(this);
    $gameSystem.disableMenu();
    if (!window.$fq) Forkquill.boot();
  };

  var _Scene_Map_update = Scene_Map.prototype.update;
  Scene_Map.prototype.update = function () {
    _Scene_Map_update.call(this);
    if (window.$fq) window.$fq.update();
  };

  // Public API used by the writer panel and tests.
  window.Forkquill = Object.assign(window.Forkquill || {}, {
    Director: Director,
    // A static build ships forkquill/static.json and has no server: skip the API probe there.
    probe: function () {
      return fetch('forkquill/static.json', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : {}; }).then(function (j) { return j.mode === 'recorded'; }).catch(function () { return false; }).then(function (isStatic) {
        if (isStatic) return null;
        return fetch('api/health', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
      });
    },
    boot: function () {
      return Promise.all([Forkquill.probe(), getJSON('forkquill/demo.json').catch(function () { return { premise: '', cast: [] }; })]).then(function (r) {
        var health = r[0], story = r[1];
        var mode = query.get('mode') || (health ? 'live' : 'recorded');
        if (window.ForkquillWriter && !query.get('nowriter')) window.ForkquillWriter.init(health, mode, story);
        if (query.get('autostart') === '0') return null;
        return Forkquill.start({ mode: mode, serverUp: !!health, premise: story.premise, cast: story.cast });
      });
    },
    start: function (opts) {
      opts.premise = opts.premise || ''; opts.cast = opts.cast || [];
      return Promise.resolve().then(function () {
        if (opts.mode === 'fixture') return {};
        var sk = core().storyKey(opts);
        return Promise.all([
          opts.mode === 'recorded' ? getJSON('forkquill/assets.json').catch(function () { return {}; }) : null,
          getJSON('forkquill/stories/' + sk + '.json').catch(function () { return { branches: {} }; }),
        ]).then(function (res) { return { assetIndex: res[0], recordedKeys: new Set(Object.keys(res[1].branches || {})) }; });
      }).then(function (extra) {
        if (window.$fq && window.$fq.controller) window.$fq.controller.abort();
        if (window.$fq && window.$fq.timers) window.$fq.timers.forEach(clearTimeout);
        $gameMessage.clear();
        var w = fqWindows(); if (w.choices) { w.choices.closeMenu(); w.prompt.close(); }
        $gameScreen.erasePicture(PIC_BG); $gameScreen.erasePicture(PIC_PORTRAIT);
        window.$fq = new Director({ mode: opts.mode, serverUp: opts.serverUp, premise: opts.premise, cast: opts.cast, assetIndex: extra.assetIndex, recordedKeys: extra.recordedKeys });
        window.$fq.request(null);
        if (window.ForkquillWriter) window.ForkquillWriter.onStart(window.$fq);
        return window.$fq;
      });
    },
  });
})();
