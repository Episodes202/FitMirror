'use strict';
// Plays short pre-rendered voice clips (/assets/voice/<key>.m4a) in order.
// Mini programs have no built-in text-to-speech, so clips are generated at
// build time (tools/voice/build_voice.sh). A long backlog is dropped rather
// than spoken late.
function create() {
  let audio = null,
    queue = [],
    playing = false,
    enabled = true;
  function next() {
    if (!enabled || !queue.length) {
      playing = false;
      return;
    }
    playing = true;
    const key = queue.shift();
    try {
      if (!audio) {
        audio = wx.createInnerAudioContext({ useWebAudioImplement: false });
        if (wx.setInnerAudioOption)
          wx.setInnerAudioOption({ obeyMuteSwitch: false, mixWithOther: true });
        audio.onEnded(next);
        audio.onError(next);
      }
      audio.src = '/assets/voice/' + key + '.m4a';
      audio.play();
    } catch (_) {
      playing = false;
    }
  }
  return {
    say(keys) {
      if (!enabled || !keys || !keys.length) return;
      queue = queue.concat(keys).slice(-3);
      if (!playing) next();
    },
    setEnabled(on) {
      enabled = !!on;
      if (!enabled) {
        queue = [];
        if (audio) audio.stop();
        playing = false;
      }
    },
    destroy() {
      queue = [];
      playing = false;
      if (audio) {
        audio.destroy();
        audio = null;
      }
    },
  };
}
module.exports = { create };
