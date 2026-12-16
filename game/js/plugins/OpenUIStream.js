//=============================================================================
// OpenUIStream.js — stream OpenUI Lang into native RPG Maker MV windows (spike)
// License: MIT
//=============================================================================
/*:
 * @plugindesc Streams an OpenUI Lang scene from a model and draws it with native
 * RPG Maker windows: Window_Message, Window_ChoiceList and Sprite_Picture.
 * @author btc-rpgmaker
 *
 * @param endpoint
 * @desc URL that streams OpenUI Lang text for a scene request (POST JSON).
 * @default /api/scene
 *
 * @param assetEndpoint
 * @desc URL that returns a generated (Monid) or cached image for a prompt.
 * @default /api/asset
 *
 * @param choiceVariable
 * @desc Game variable that receives the picked choice (1-based).
 * @default 1
 *
 * @param depthVariable
 * @desc Game variable that counts branches played.
 * @default 2
 *
 * @help
 * Requires js/libs/openui-vn.js (official @openuidev/lang-core parser + the VN
 * component library) loaded before this plugin.
 *
 * Component -> native window mapping:
 *   Scene(title, beats, background)  -> Picture #1 (background, scaled to cover)
 *   Narration(text)                  -> Window_Message page(s)
 *   Speaker(name, line, portrait)    -> Window_Message page, name in color 6,
 *                                       portrait as Picture #2 (Sprite_Picture)
 *   ChoiceMenu(prompt, choices)      -> Window_Message prompt + Window_ChoiceList,
 *                                       refreshed live while choices stream in
 *   Choice(label, action)            -> one row; @ToAssistant(msg, {flag}) sets
 *                                       the switch named <flag> and requests the
 *                                       next branch
 */

(function () {
  'use strict';
  var params = PluginManager.parameters('OpenUIStream');
  var ENDPOINT = String(params.endpoint || '/api/scene');
  var ASSET_ENDPOINT = String(params.assetEndpoint || '/api/asset');
  var VAR_CHOICE = Number(params.choiceVariable || 1);
  var VAR_DEPTH = Number(params.depthVariable || 2);
  var PIC_BG = 1, PIC_PORTRAIT = 2;
  var query = new URLSearchParams(location.search);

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
  function pages(header, text) {
    var max = Graphics.boxWidth - 18 * 2 - 6 * 2 - 8;
    var lines = wrap(text, max), out = [], per = header ? 3 : 4;
    for (var i = 0; i < lines.length || i === 0; i += per) {
      var chunk = lines.slice(i, i + per).map(escapeMV);
      out.push(header ? ['\\C[6]' + escapeMV(header) + '\\C[0]'].concat(chunk) : chunk);
    }
    return out;
  }
  function isEl(n) { return n && n.type === 'element'; }

  // ---------------------------------------------------------------------------
  // Director: owns the stream, the parser, and the native-window queue.
  // ---------------------------------------------------------------------------
  function Director() {
    this.log = [];            // test-visible timeline
    this.history = [];
    this.premise = query.get('premise') || '';
    this.provider = query.get('provider') || '';
    this.assets = {};         // prompt -> asset response
    this.credit = '';
    this.depth = 0;
    this.reset();
  }

  Director.prototype.reset = function () {
    this.parser = OpenUIVN.createStreamingParser();
    this.result = null;
    this.streaming = false;
    this.done = false;
    this.chars = 0;
    this.beatIndex = 0;       // next beat in root.beats to commit
    this.queue = [];          // pending Window_Message pages
    this.menu = null;         // ChoiceMenu element (live)
    this.menuStarted = false;
    this.labels = [];
    this.source = '';
    this.bgRequested = false;
    this.errorsShown = {};
  };

  Director.prototype.mark = function (type, data) {
    var e = { t: Math.round(performance.now()), type: type, depth: this.depth, streaming: this.streaming, chars: this.chars };
    for (var k in data) e[k] = data[k];
    this.log.push(e);
  };

  Director.prototype.request = function (pick) {
    var self = this;
    this.reset();
    this.streaming = true;
    this.controller = new AbortController();
    var url = ENDPOINT + (this.provider ? '?provider=' + encodeURIComponent(this.provider) : '');
    var body = { premise: this.premise, history: this.history, pick: pick || null, replayCharsPerSec: Number(query.get('cps') || 0) || undefined };
    this.mark('request', { pick: pick ? pick.label : null });
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: this.controller.signal })
      .then(function (res) {
        self.source = res.headers.get('X-Source') || '';
        if (!res.ok) throw new Error('scene HTTP ' + res.status);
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
        self.queue.push(pages('', 'Stream error: ' + e.message)[0]);
        self.streaming = false; self.done = true;
        self.mark('error', { message: e.message });
      });
  };

  Director.prototype.feed = function (chunk, complete) {
    this.chars += chunk.length;
    this.result = this.parser.push(chunk, complete);
    if (complete) { this.streaming = false; this.done = true; this.mark('stream-end', {}); }
    this.sync();
  };

  // Turn the latest parse result into native-window work, in beat order.
  Director.prototype.sync = function () {
    var r = this.result;
    if (!r || !isEl(r.root)) return;
    var root = r.root, props = root.props || {};
    var beats = (props.beats || []);

    if (!this.bgRequested && typeof props.background === 'string' && (beats.length || this.done)) {
      this.bgRequested = true;
      this.loadAsset('background', props.background);
    }

    while (this.beatIndex < beats.length) {
      var b = beats[this.beatIndex];
      if (!isEl(b)) break;                        // forward reference not streamed yet
      if (b.typeName === 'ChoiceMenu') { this.menu = b; this.updateMenu(); break; }
      var later = beats.slice(this.beatIndex + 1).some(isEl);
      if (!later && !this.done) break;            // still streaming this beat's text
      this.commitBeat(b);
      this.beatIndex++;
    }
    if (this.done) this.reportErrors(r.meta.errors || []);
  };

  Director.prototype.commitBeat = function (b) {
    var p = b.props || {};
    if (b.typeName === 'Narration') {
      pages('', p.text || '').forEach(function (pg) { this.queue.push({ lines: pg }); }, this);
    } else if (b.typeName === 'Speaker') {
      var asset = p.portrait ? this.loadAsset('portrait', p.portrait) : null;
      pages(p.name || '???', p.line || '').forEach(function (pg) { this.queue.push({ lines: pg, portrait: asset }); }, this);
    }
    this.mark('beat', { component: b.typeName });
  };

  // Unknown components fail gracefully with a visible note.
  Director.prototype.reportErrors = function (errors) {
    errors.forEach(function (e) {
      var key = e.code + ':' + (e.component || '') + ':' + (e.path || '');
      if (this.errorsShown[key] || e.code !== 'unknown-component') return;
      this.errorsShown[key] = true;
      this.queue.unshift({ lines: ['\\C[2][Not supported here: ' + escapeMV(e.component || 'component') + ']\\C[0]'] });
      this.mark('unknown-component', { component: e.component });
    }, this);
  };

  Director.prototype.choiceElements = function () {
    return ((this.menu && this.menu.props.choices) || []).filter(isEl);
  };

  Director.prototype.updateMenu = function () {
    var labels = this.choiceElements().map(function (c) { return String(c.props.label || ''); }).filter(Boolean);
    var changed = labels.join('\n') !== this.labels.join('\n');
    this.labels = labels;
    if (!changed) return;
    if (!this.menuStarted) { this.mark('choices', { count: labels.length, visible: false, labels: labels.slice() }); return; }
    var arr = $gameMessage._choices;                 // live-update the native choice list
    arr.length = 0;
    labels.forEach(function (l) { arr.push(l); });
    var w = currentChoiceWindow();
    if (w && w.isOpen()) {
      var idx = w.index();
      w.updatePlacement(); w.refresh(); w.select(Math.max(0, Math.min(idx, labels.length - 1)));
    }
    this.mark('choices', { count: labels.length, visible: !!(w && w.isOpen()), labels: labels.slice() });
  };

  // Called every frame from Scene_Map.update.
  Director.prototype.update = function () {
    if ($gameMessage.isBusy()) return;
    if (this.queue.length) {
      var page = this.queue.shift();
      page.lines.forEach(function (l) { $gameMessage.add(l); });
      if (page.portrait) this.showPortrait(page.portrait);
      return;
    }
    if (this.menu && !this.menuStarted && this.labels.length) this.startMenu();
  };

  Director.prototype.startMenu = function () {
    var self = this;
    this.menuStarted = true;
    $gameMessage.add(escapeMV(this.menu.props.prompt || ''));
    $gameMessage.setChoices(this.labels.slice(), 0, -1);
    $gameMessage.setChoiceCallback(function (n) { self.onPick(n); });
    this.mark('menu-start', { count: this.labels.length });
  };

  Director.prototype.onPick = function (n) {
    var el = this.choiceElements()[n];
    var label = this.labels[n];
    var stepMsg = label, context = null;
    try {
      var plan = el && OpenUIVN.evaluate(el).props.action;
      var step = plan && plan.steps && plan.steps.filter(function (s) { return s.type === 'continue_conversation'; })[0];
      if (step) { stepMsg = step.message || label; context = step.context || null; }
    } catch (e) { /* action is optional */ }
    $gameVariables.setValue(VAR_CHOICE, n + 1);
    this.depth++;
    $gameVariables.setValue(VAR_DEPTH, this.depth);
    var sid = context && context.flag ? switchFor(String(context.flag)) : 0;
    if (sid > 0) $gameSwitches.setValue(sid, true);
    if (this.streaming && this.controller) this.controller.abort();
    var pick = { label: label, message: stepMsg, context: context, index: n };
    this.history.push(pick);
    this.mark('pick', { index: n, label: label, flag: context && context.flag, switchId: sid, variable: $gameVariables.value(VAR_CHOICE) });
    $gameScreen.erasePicture(PIC_PORTRAIT);
    this.request(pick);
  };

  // --- assets (Monid via server, cached by hash) ---
  Director.prototype.loadAsset = function (kind, prompt) {
    var self = this, k = kind + ':' + prompt;
    var existing = this.assets[k];
    if (existing) {                               // same prompt reused in a later branch: re-tag + show
      existing.depth = this.depth; existing.wantShow = false;
      if (existing.ready && kind === 'background') this.showBackground(existing);
      return existing;
    }
    var holder = { kind: kind, prompt: prompt, ready: false, data: null, wantShow: false, depth: this.depth };
    this.assets[k] = holder;
    fetch(ASSET_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: kind, prompt: prompt }) })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        holder.data = data; holder.ready = true;
        self.credit = data.source === 'placeholder' ? 'Art: placeholder (' + data.reason + ')' : 'Art generated with Monid: ' + data.tool + (data.source === 'cache' ? ' (cached)' : '');
        self.mark('asset', { kind: kind, source: data.source, name: data.name });
        if (holder.depth !== self.depth) { self.mark('asset-stale', { kind: kind, name: data.name }); return; }
        if (kind === 'background') self.showBackground(holder);
        else if (holder.wantShow) self.showPortrait(holder);
      })
      .catch(function (e) { self.mark('asset-error', { kind: kind, message: e.message }); });
    return holder;
  };

  function fitPicture(id, name, fit) {
    var bmp = ImageManager.loadPicture(name);
    bmp.addLoadListener(function () {
      var f = fit(bmp.width, bmp.height);
      $gameScreen.showPicture(id, name, 0, f.x, f.y, f.scale * 100, f.scale * 100, 255, 0);
    });
  }

  Director.prototype.showBackground = function (holder) {
    fitPicture(PIC_BG, holder.data.name, function (w, h) {
      var s = Math.max(Graphics.width / w, Graphics.height / h);
      return { scale: s, x: (Graphics.width - w * s) / 2, y: (Graphics.height - h * s) / 2 };
    });
  };

  Director.prototype.showPortrait = function (holder) {
    holder.wantShow = true;
    if (!holder.ready || holder.depth !== this.depth) return;
    fitPicture(PIC_PORTRAIT, holder.data.name, function (w, h) {
      var s = Math.min(440 / h, 1.5);
      return { scale: s, x: Graphics.width - w * s - 24, y: Graphics.height - 180 - h * s + 40 };
    });
    this.mark('portrait-shown', { name: holder.data.name, source: holder.data.source });
  };

  // Flag name -> switch id. Named switches from the database win; new flags take the first unnamed slot.
  function switchFor(flag) {
    var names = $dataSystem.switches, id = names.indexOf(flag);
    if (id > 0) return id;
    for (var i = 1; i < names.length; i++) if (!names[i]) { names[i] = flag; return i; }
    return 0;
  }

  function currentChoiceWindow() {
    var s = SceneManager._scene;
    return s && s._messageWindow && s._messageWindow._choiceWindow;
  }

  // ---------------------------------------------------------------------------
  // Status window (native Window_Base): stream state + Monid credit.
  // ---------------------------------------------------------------------------
  function Window_OUIStatus() { this.initialize.apply(this, arguments); }
  Window_OUIStatus.prototype = Object.create(Window_Base.prototype);
  Window_OUIStatus.prototype.constructor = Window_OUIStatus;
  Window_OUIStatus.prototype.initialize = function () {
    Window_Base.prototype.initialize.call(this, 0, 0, Graphics.boxWidth, 24 * 2 + 12 * 2);
    this.opacity = 160;
    this._text = '';
  };
  Window_OUIStatus.prototype.standardPadding = function () { return 12; };
  Window_OUIStatus.prototype.standardFontSize = function () { return 18; };
  Window_OUIStatus.prototype.lineHeight = function () { return 24; };
  Window_OUIStatus.prototype.update = function () {
    Window_Base.prototype.update.call(this);
    var d = $oui;
    if (!d) return;
    var state = d.streaming ? 'streaming' : (d.done ? 'done' : 'waiting');
    var l1 = 'OpenUI Lang ' + state + ' | ' + d.chars + ' chars | ' + (d.source || '...') + ' | choices: ' + d.labels.length;
    var l2 = d.credit || 'Art: none yet';
    var t = l1 + '\n' + l2;
    if (t === this._text) return;
    this._text = t;
    this.contents.clear();
    this.resetFontSettings();
    this.drawText(l1, 0, 0, this.contentsWidth(), 'left');
    this.changeTextColor(this.textColor(d.credit.indexOf('Monid') >= 0 ? 24 : 8));
    this.drawText(l2, 0, 24, this.contentsWidth(), 'left');
  };

  // ---------------------------------------------------------------------------
  // Hooks
  // ---------------------------------------------------------------------------
  window.$oui = null;

  // Skip the title screen: boot straight into the stage map.
  Scene_Boot.prototype.start = function () {
    Scene_Base.prototype.start.call(this);
    DataManager.setupNewGame();
    SceneManager.goto(Scene_Map);
    this.updateDocumentTitle();
  };

  var _Scene_Map_createAllWindows = Scene_Map.prototype.createAllWindows;
  Scene_Map.prototype.createAllWindows = function () {
    _Scene_Map_createAllWindows.call(this);
    this._ouiStatus = new Window_OUIStatus();
    this.addWindow(this._ouiStatus);
  };

  var _Scene_Map_start = Scene_Map.prototype.start;
  Scene_Map.prototype.start = function () {
    _Scene_Map_start.call(this);
    if (!$oui) { $oui = new Director(); window.$oui = $oui; $oui.request(null); }
  };

  var _Scene_Map_update = Scene_Map.prototype.update;
  Scene_Map.prototype.update = function () {
    _Scene_Map_update.call(this);
    if ($oui) $oui.update();
  };
})();
