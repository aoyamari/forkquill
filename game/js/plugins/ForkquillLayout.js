//=============================================================================
// ForkquillLayout.js — lean visual-novel window layout for RPG Maker MV
// License: MIT
//=============================================================================
/*:
 * @plugindesc v0.2.0 Lean VN layout: 3-line message window (22 px), compact choice list on the left
 * directly above it. Layout only, no game logic.
 * @author Forkquill
 *
 * @help
 * Message window: bottom, full width, 3 lines, 22 px text, 12 px padding (114 px high on 816x624).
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

  Window_ChoiceList.prototype.standardFontSize = function () { return L.choiceFont; };
  Window_ChoiceList.prototype.lineHeight = function () { return L.choiceLine; };
  Window_ChoiceList.prototype.standardPadding = function () { return L.choicePad; };
  var _windowWidth = Window_ChoiceList.prototype.windowWidth;
  Window_ChoiceList.prototype.windowWidth = function () { return Math.min(Math.ceil(_windowWidth.call(this)), L.choiceMaxWidth()); };
  var _updatePlacement = Window_ChoiceList.prototype.updatePlacement;
  Window_ChoiceList.prototype.updatePlacement = function () {
    _updatePlacement.call(this);
    if ($gameMessage.choicePositionType() === 0) this.x = L.margin;
  };
})();
