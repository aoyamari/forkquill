//=============================================================================
// ForkquillLayout.js — lean visual-novel window layout for RPG Maker MV
// License: MIT
//=============================================================================
/*:
 * @plugindesc v0.3.0 Lean VN layout: 3-line message window (22 px), a name tab above its left
 * edge, compact choice list on the left directly above it. Layout only, no game logic.
 * @author Forkquill
 *
 * @help
 * Message window: bottom, full width, 3 lines, 22 px text, 12 px padding (114 px high on 816x624).
 * Name tab: when the first line of a Show Text is exactly \C[6]Name\C[0] and more lines follow,
 * that line is shown in a small tab window above the message window's left edge (20 px text,
 * 38 px high) and the message body keeps all 3 lines. Narration (no such line) has no tab.
 * Without this plugin the same event shows the name as the first of 4 lines.
 * Show Choices: as wide as the longest choice (at most 45% of the screen), as high as the number of
 * choices, 20 px text; position "Left" puts it at the left edge directly above the message window.
 * Used by the Forkquill renderer and shipped with the MV event export. Turn it off and the exported
 * events still run with the stock windows.
 */

(function () {
  'use strict';
  var L = window.ForkquillLean = {
    msgRows: 3, msgFont: 22, msgLine: 30, msgPad: 12,
    choiceFont: 20, choiceLine: 28, choicePad: 10, choiceMaxShare: 0.45,
    margin: 8,
    nameFont: 20, nameLine: 24, namePad: 7,
    nameH: function () { return L.nameLine + L.namePad * 2; },
    msgH: function () { return L.msgRows * L.msgLine + L.msgPad * 2; },
    msgTop: function () { return Graphics.boxHeight - L.msgH(); },
    choiceMaxWidth: function () { return Math.floor(Graphics.boxWidth * L.choiceMaxShare); },
    // text width available on one message line (contents minus the text padding on both sides)
    msgTextWidth: function () { return Graphics.boxWidth - L.msgPad * 2 - 6 * 2; },
  };

  // Message text height is fontSize + 8 per line in MV, so a 30 px line fits 22 px text exactly.
  Window_Message.prototype.standardFontSize = function () { return L.msgFont; };
  Window_Message.prototype.lineHeight = function () { return L.msgLine; };
  Window_Message.prototype.standardPadding = function () { return L.msgPad; };
  Window_Message.prototype.numVisibleRows = function () { return L.msgRows; };

  // --- name tab -----------------------------------------------------------------------------------
  var NAME_LINE = /^\\C\[6\](.+?)\\C\[0\]$/;
  L.nameOf = function (line) { var m = NAME_LINE.exec(String(line || '')); return m && m[1].indexOf('\\C[') < 0 ? m[1] : ''; };

  function Window_ForkquillName() { this.initialize.apply(this, arguments); }
  Window_ForkquillName.prototype = Object.create(Window_Base.prototype);
  Window_ForkquillName.prototype.constructor = Window_ForkquillName;
  Window_ForkquillName.prototype.initialize = function (messageWindow) {
    this._mw = messageWindow; this._name = '';
    Window_Base.prototype.initialize.call(this, L.margin, 0, 120, L.nameH());
    this.openness = 0;
  };
  Window_ForkquillName.prototype.standardFontSize = function () { return L.nameFont; };
  Window_ForkquillName.prototype.lineHeight = function () { return L.nameLine; };
  Window_ForkquillName.prototype.standardPadding = function () { return L.namePad; };
  Window_ForkquillName.prototype.name = function () { return this._name; };
  Window_ForkquillName.prototype.isShown = function () { return !!this._name && this.openness > 0; };
  Window_ForkquillName.prototype.setName = function (name) {
    this._name = name || '';
    if (!this._name) { this.openness = 0; return; }
    this.resetFontSettings();
    var w = Math.min(L.choiceMaxWidth(), Math.ceil(this.textWidth(this._name)) + (this.padding + this.textPadding()) * 2);
    if (w !== this.width) { this.width = w; }
    this.createContents();
    this.changeTextColor(this.textColor(6));
    this.drawText(this._name, this.textPadding(), 0, this.contentsWidth() - this.textPadding() * 2, 'left');
    this.resetTextColor();
  };
  // Follows the message window: same open/close animation, sits on its top edge at the left.
  Window_ForkquillName.prototype.update = function () {
    Window_Base.prototype.update.call(this);
    var mw = this._mw;
    this.x = mw.x + L.margin;
    this.y = mw.y - this.height;
    this.openness = this._name ? mw.openness : 0;
  };
  window.Window_ForkquillName = Window_ForkquillName;

  var _createSubWindows = Window_Message.prototype.createSubWindows;
  Window_Message.prototype.createSubWindows = function () {
    _createSubWindows.call(this);
    this._fqNameBox = new Window_ForkquillName(this);
  };
  var _subWindows = Window_Message.prototype.subWindows;
  Window_Message.prototype.subWindows = function () { return _subWindows.call(this).concat([this._fqNameBox]); };
  var _startMessage = Window_Message.prototype.startMessage;
  Window_Message.prototype.startMessage = function () {
    var t = $gameMessage._texts, name = t.length > 1 ? L.nameOf(t[0]) : '';
    if (name) t.shift();
    this._fqNameBox.setName(name);
    _startMessage.call(this);
  };
  // Top of the stack above the message window: the name tab when it is shown, else the message window.
  L.stackTop = function (mw) { return mw && mw._fqNameBox && mw._fqNameBox.isShown() ? mw._fqNameBox.y : L.msgTop(); };

  Window_ChoiceList.prototype.standardFontSize = function () { return L.choiceFont; };
  Window_ChoiceList.prototype.lineHeight = function () { return L.choiceLine; };
  Window_ChoiceList.prototype.standardPadding = function () { return L.choicePad; };
  var _windowWidth = Window_ChoiceList.prototype.windowWidth;
  Window_ChoiceList.prototype.windowWidth = function () { return Math.min(Math.ceil(_windowWidth.call(this)), L.choiceMaxWidth()); };
  var _updatePlacement = Window_ChoiceList.prototype.updatePlacement;
  Window_ChoiceList.prototype.updatePlacement = function () {
    _updatePlacement.call(this);
    if ($gameMessage.choicePositionType() === 0) this.x = L.margin;
    if (this._messageWindow && this._messageWindow.isOpen() && this.y + this.height > L.stackTop(this._messageWindow)) this.y = L.stackTop(this._messageWindow) - this.height;
  };
})();
