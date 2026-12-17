//=============================================================================
// ForkquillScreen.js — fill the screen on any device, without blur
// License: MIT
//=============================================================================
/*:
 * @plugindesc v0.1.0 Scale to fit on every device (keeps 816x624 aspect, no distortion), rendered at
 * the device's real pixel density so text and art stay sharp. Fullscreen helpers.
 * @author Forkquill
 *
 * @help
 * Stretch is on by default on every device (MV only does it on mobile / NW.js); F3 still toggles it.
 * The game keeps its 816x624 layout. The canvas is scaled to the largest size that fits the window
 * (or the area right of the writer panel) and centred on whole device pixels.
 *
 * Sharpness: plain CSS stretch upscales an 816x624 bitmap, which blurs text. Here the renderer draws
 * at scale x devicePixelRatio (the canvas backing store matches the device pixels it covers), and
 * bitmaps drawn at run time (window contents, frames, cursor: text and vector shapes) get a backing
 * store D times larger (D = 1-3, from the largest size this screen can show, fullscreen included),
 * with a D x D canvas transform so every MV drawing call keeps its 816x624 coordinates.
 * Loaded images (pictures, windowskin) keep their own pixels and are sampled with smoothing.
 *
 * ?sharp=0 keeps the stretch but turns the high-density rendering off (for A/B comparisons).
 */

(function () {
  'use strict';
  var query = new URLSearchParams(location.search);
  var MAX_RES = 3;           // renderer resolution and bitmap density cap (memory / fill rate)
  var STEP = 48;             // 816 and 624 are 17 and 13 times 48: device scale in 1/48 steps gives whole-pixel sizes
  var PANEL_W = 300;         // writer panel (forkquill-writer.js) when it is open
  var sharp = query.get('sharp') !== '0';
  var dpr = function () { return window.devicePixelRatio || 1; };
  var GW = function () { return SceneManager._screenWidth || 816; };
  var GH = function () { return SceneManager._screenHeight || 624; };
  var fit = function (w, h) { return Math.min(w / GW(), h / GH()); };

  // Bitmap density: the largest device scale this screen can reach (either orientation, fullscreen),
  // rounded up to a whole number, so window text is drawn at least as finely as it is ever shown.
  var scr = window.screen || {};
  var sw = scr.width || window.innerWidth, sh = scr.height || window.innerHeight;
  var reach = Math.max(fit(sw, sh), fit(sh, sw), fit(window.innerWidth, window.innerHeight)) * dpr();
  var S = window.ForkquillScreen = {
    sharp: sharp,
    density: sharp ? Math.max(1, Math.min(MAX_RES, Math.ceil(reach - 0.01))) : 1,
    resolution: 1,
  };

  var style = document.createElement('style');
  style.textContent = 'html,body{margin:0;padding:0;overflow:hidden;background:#000}';
  document.head.appendChild(style);

  // ---------------------------------------------------------------------------
  // Scale to fit (every device), centred on whole device pixels
  // ---------------------------------------------------------------------------
  function area() {
    var left = document.body && document.body.classList.contains('fq-with-writer') ? PANEL_W : 0;
    return { left: left, w: Math.max(1, window.innerWidth - left), h: Math.max(1, window.innerHeight) };
  }
  S.area = area;

  Graphics._defaultStretchMode = function () { return true; };

  Graphics._updateRealScale = function () {
    var s = this._stretchEnabled ? fit(area().w, area().h) : this._scale;
    if (this._stretchEnabled && s >= 1 && s - 0.01 <= 1) s = 1;
    var t = s * dpr(); // device pixels per game pixel
    if (sharp && t >= 1 && t <= MAX_RES) {
      // whole-pixel backing store, never larger than the area (+1e-7: 816 * 55/48 must not truncate to 934)
      t = Math.floor(t * STEP + 1e-6) / STEP;
      t = t > 1 ? t + 1e-7 : 1;
      s = t / dpr();
    }
    this._realScale = s;
    S.resolution = sharp ? Math.max(1, Math.min(MAX_RES, t)) : 1;
  };

  var gameSized = function (el) { return el === Graphics._canvas || el === Graphics._upperCanvas || el === Graphics._video; };
  Graphics._centerElement = function (el) {
    var a = area(), k = dpr();
    var w = (gameSized(el) ? this._width : el.width) * this._realScale;
    var h = (gameSized(el) ? this._height : el.height) * this._realScale;
    el.style.position = 'absolute';
    el.style.margin = '0';
    el.style.right = el.style.bottom = 'auto';
    el.style.left = Math.round((a.left + (a.w - w) / 2) * k) / k + 'px';
    el.style.top = Math.round(((a.h - h) / 2) * k) / k + 'px';
    el.style.width = w + 'px';
    el.style.height = h + 'px';
  };

  // Renderer resolution = device pixels per game pixel: the canvas backing store matches the screen.
  Graphics._updateRenderer = function () {
    var r = this._renderer;
    if (!r) return;
    r.resolution = S.resolution;
    if (r.rootRenderTarget) r.rootRenderTarget.resolution = S.resolution;
    r.resize(this._width, this._height);
  };
  // Filters (the window layer's void filter, tone filters) render at the renderer's resolution, not 1.
  var _createRenderer = Graphics._createRenderer;
  Graphics._createRenderer = function () {
    _createRenderer.call(this);
    var fm = this._renderer && this._renderer.filterManager, proto = fm && Object.getPrototypeOf(fm);
    if (proto && !proto._fqRes) {
      var push = proto.pushFilter;
      proto._fqRes = true;
      proto.pushFilter = function (target, filters) {
        for (var i = 0; i < filters.length; i++) filters[i].resolution = this.renderer.resolution;
        return push.call(this, target, filters);
      };
      // PixiJS 4 keys its render-target pool by size x resolution, truncated: with a resolution like
      // 83/48 the product lands on 2047.9999, the key misses and the game loop stops. Round it.
      proto.freePotRenderTarget = function (rt) {
        var w = Math.round(rt.size.width * rt.resolution), h = Math.round(rt.size.height * rt.resolution);
        var key = (w & 0xFFFF) << 16 | h & 0xFFFF;
        (this.pool[key] || (this.pool[key] = [])).push(rt);
      };
    }
    this._updateRenderer(); // MV creates the renderer at resolution 1 and only resizes it on window resize
  };

  // Canvas renderer: the window layer draws through a temporary canvas; size it to the backing store.
  var _wlRenderCanvas = WindowLayer.prototype.renderCanvas;
  WindowLayer.prototype.renderCanvas = function (renderer) {
    var R = renderer.resolution;
    if (R === 1 || !this.visible || !this.renderable) return _wlRenderCanvas.call(this, renderer);
    if (!this._tempCanvas) this._tempCanvas = document.createElement('canvas');
    this._tempCanvas.width = renderer.view.width;
    this._tempCanvas.height = renderer.view.height;
    var real = renderer.context, ctx = this._tempCanvas.getContext('2d');
    ctx.save();
    ctx.clearRect(0, 0, this._tempCanvas.width, this._tempCanvas.height);
    ctx.beginPath();
    ctx.rect(this.x * R, this.y * R, this.width * R, this.height * R);
    ctx.closePath();
    ctx.clip();
    renderer.context = ctx;
    var i, child;
    for (i = 0; i < this.children.length; i++) {
      child = this.children[i];
      if (child._isWindow && child.visible && child.openness > 0) {
        var ry = this.y + child.y + child.height / 2 * (1 - child._openness / 255);
        ctx.clearRect((this.x + child.x) * R, ry * R, child.width * R, child.height * child._openness / 255 * R);
        ctx.save();
        child.renderCanvas(renderer);
        ctx.restore();
      }
    }
    ctx.restore();
    renderer.context = real;
    real.setTransform(1, 0, 0, 1, 0, 0);
    real.globalCompositeOperation = 'source-over';
    real.globalAlpha = 1;
    real.drawImage(this._tempCanvas, 0, 0);
    for (i = 0; i < this.children.length; i++) if (!this.children[i]._isWindow) this.children[i].renderCanvas(renderer);
  };

  // ---------------------------------------------------------------------------
  // High-density bitmaps: canvases made at run time (new Bitmap(w, h)) get a D x D backing store and a
  // D x D transform. Width, height and every drawing call stay in game pixels; the base texture carries
  // resolution D so PixiJS maps it back to game pixels. Loaded images are untouched.
  // ---------------------------------------------------------------------------
  var _initialize = Bitmap.prototype.initialize;
  Bitmap.prototype.initialize = function (width, height) {
    if (!this._defer && S.density > 1) this._fqD = S.density;
    _initialize.call(this, width, height);
    if (this._fqD > 1) this._smooth = true; // sampled down to the screen: linear, never nearest
  };
  var hiRes = function (b) { return b._fqD > 1 && !b._image; };

  var _createCanvas = Bitmap.prototype._createCanvas;
  Bitmap.prototype._createCanvas = function (width, height) {
    if (!hiRes(this)) return _createCanvas.call(this, width, height);
    var D = this._fqD;
    this.__canvas = this.__canvas || document.createElement('canvas');
    this.__context = this.__canvas.getContext('2d');
    this.__canvas.width = Math.max(width || 0, 1) * D;
    this.__canvas.height = Math.max(height || 0, 1) * D;
    this.__context.setTransform(D, 0, 0, D, 0, 0);
    this._setDirty();
  };

  var _createBaseTexture = Bitmap.prototype._createBaseTexture;
  Bitmap.prototype._createBaseTexture = function (source) {
    _createBaseTexture.call(this, source);
    if (hiRes(this) && source === this.__canvas) {
      var bt = this.__baseTexture, D = this._fqD;
      bt.resolution = D;
      bt.realWidth = source.width; bt.realHeight = source.height;
      bt.width = source.width / D; bt.height = source.height / D;
      bt.scaleMode = PIXI.SCALE_MODES.LINEAR;
    }
  };

  ['width', 'height'].forEach(function (prop) {
    Object.defineProperty(Bitmap.prototype, prop, {
      get: function () {
        if (!this.isReady()) return 0;
        if (this._image) return this._image[prop];
        return hiRes(this) ? this._canvas[prop] / this._fqD : this._canvas[prop];
      },
      configurable: true,
    });
  });

  var _resize = Bitmap.prototype.resize;
  Bitmap.prototype.resize = function (width, height) {
    if (!hiRes(this)) return _resize.call(this, width, height);
    var D = this._fqD;
    width = Math.max(width || 0, 1); height = Math.max(height || 0, 1);
    this._canvas.width = width * D; this._canvas.height = height * D;
    this._context.setTransform(D, 0, 0, D, 0, 0);
    var bt = this._baseTexture;
    bt.realWidth = width * D; bt.realHeight = height * D;
    bt.width = width; bt.height = height;
    this._setDirty();
  };

  // Source rectangles are in game pixels: scale them to the source's backing store.
  var _blt = Bitmap.prototype.blt;
  Bitmap.prototype.blt = function (source, sx, sy, sw, sh, dx, dy, dw, dh) {
    var k = hiRes(source) ? source._fqD : 1;
    if (k === 1) return _blt.apply(this, arguments);
    dw = dw || sw; dh = dh || sh;
    if (sx >= 0 && sy >= 0 && sw > 0 && sh > 0 && dw > 0 && dh > 0 && sx + sw <= source.width && sy + sh <= source.height) {
      this._context.globalCompositeOperation = 'source-over';
      this._context.drawImage(source._canvas, sx * k, sy * k, sw * k, sh * k, dx, dy, dw, dh);
      this._setDirty();
    }
  };

  // Pixel reads/writes ignore the transform: use backing-store coordinates.
  var _getPixel = Bitmap.prototype.getPixel, _getAlphaPixel = Bitmap.prototype.getAlphaPixel;
  var pixelAt = function (b, x, y) { var D = b._fqD; return b._context.getImageData(Math.floor(x * D), Math.floor(y * D), 1, 1).data; };
  Bitmap.prototype.getPixel = function (x, y) {
    if (!hiRes(this)) return _getPixel.call(this, x, y);
    var d = pixelAt(this, x, y), r = '#';
    for (var i = 0; i < 3; i++) r += d[i].toString(16).padZero(2);
    return r;
  };
  Bitmap.prototype.getAlphaPixel = function (x, y) { return hiRes(this) ? pixelAt(this, x, y)[3] : _getAlphaPixel.call(this, x, y); };
  var _adjustTone = Bitmap.prototype.adjustTone;
  Bitmap.prototype.adjustTone = function (r, g, b) {
    if (!hiRes(this)) return _adjustTone.call(this, r, g, b);
    if ((r || g || b) && this.width > 0 && this.height > 0) {
      var c = this._canvas, img = this._context.getImageData(0, 0, c.width, c.height), px = img.data;
      for (var i = 0; i < px.length; i += 4) { px[i] += r; px[i + 1] += g; px[i + 2] += b; }
      this._context.putImageData(img, 0, 0);
      this._setDirty();
    }
  };

  // MV draws text under 21 px big and shrinks it (blurry); at density D it is already drawn D times larger.
  var _drawText = Bitmap.prototype.drawText;
  Bitmap.prototype.drawText = function () {
    if (!hiRes(this) || this.fontSize >= Bitmap.minFontSize || this.fontSize * this._fqD < Bitmap.minFontSize) return _drawText.apply(this, arguments);
    var min = Bitmap.minFontSize;
    Bitmap.minFontSize = 0;
    try { return _drawText.apply(this, arguments); } finally { Bitmap.minFontSize = min; }
  };

  // Snapshots (scene backgrounds) stay at 1x: blur() and friends work on them unchanged.
  var _snap = Bitmap.snap;
  Bitmap.snap = function (stage) {
    var d = S.density;
    S.density = 1;
    try { return _snap.call(this, stage); } finally { S.density = d; }
  };

  // Window back: MV tiles the windowskin pattern in 96 px pieces. Drawn piece by piece at density D the
  // seams show as faint lines, so the back (a soft texture) is built at 1x exactly as MV does and
  // sampled with smoothing when scaled.
  var _refreshBack = Window.prototype._refreshBack;
  Window.prototype._refreshBack = function () {
    var d = S.density;
    S.density = 1;
    try { _refreshBack.call(this); } finally { S.density = d; }
    var b = this._windowBackSprite.bitmap;
    if (b && d > 1) b.smooth = true;
  };

  // The windowskin's arrows and pause sign are drawn straight from the image: smooth them when scaled.
  var _loadWindowskin = Window_Base.prototype.loadWindowskin;
  Window_Base.prototype.loadWindowskin = function () { _loadWindowskin.call(this); if (this.windowskin) this.windowskin.smooth = true; };

  // ---------------------------------------------------------------------------
  // Fullscreen (Fullscreen API with the webkit prefix; none on iPhone Safari)
  // ---------------------------------------------------------------------------
  var root = function () { return document.documentElement; };
  S.fullscreen = {
    available: function () {
      var e = root();
      return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) && (e.requestFullscreen || e.webkitRequestFullscreen));
    },
    active: function () { return !!(document.fullscreenElement || document.webkitFullscreenElement); },
    // must run inside a user gesture (click, touchend, keydown handler)
    toggle: function () {
      var p;
      try {
        if (this.active()) p = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen && document.webkitExitFullscreen();
        else { var e = root(); p = e.requestFullscreen ? e.requestFullscreen() : e.webkitRequestFullscreen && e.webkitRequestFullscreen(); }
      } catch (err) { S.fullscreen.error = String(err && err.message || err); }
      if (p && p.catch) p.catch(function (err) { S.fullscreen.error = String(err && err.message || err); });
    },
  };
  // fullscreen and the writer panel change the area: lay the canvas out again
  var relayout = function () { if (Graphics._canvas) Graphics._updateAllElements(); };
  document.addEventListener('fullscreenchange', relayout);
  document.addEventListener('webkitfullscreenchange', relayout);
  S.relayout = relayout;
})();
