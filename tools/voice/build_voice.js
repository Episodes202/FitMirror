'use strict';
// Renders the training voice clips listed in MiniProgram/utils/live-coach.js
// (CLIPS) to MiniProgram/assets/voice/<key>.m4a with macOS `say` (Tingting,
// zh_CN) and `afconvert` (AAC, mono, 24 kbps). Run on macOS:
//   node tools/voice/build_voice.js
const { execFileSync } = require('child_process');
const fs = require('fs'),
  os = require('os'),
  path = require('path');
const { CLIPS } = require('../../MiniProgram/utils/live-coach');

const out = path.join(__dirname, '../../MiniProgram/assets/voice');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fitmirror-voice-'));
fs.mkdirSync(out, { recursive: true });
let bytes = 0;
for (const [key, text] of Object.entries(CLIPS)) {
  const aiff = path.join(tmp, key + '.aiff'),
    m4a = path.join(out, key + '.m4a');
  execFileSync('say', ['-v', 'Tingting', '-r', '210', '-o', aiff, text]);
  execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '24000', '-c', '1', aiff, m4a]);
  bytes += fs.statSync(m4a).size;
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(Object.keys(CLIPS).length + ' clips, ' + Math.round(bytes / 1024) + ' KB');
