const fs=require('fs'),assert=require('assert');
const s=fs.readFileSync('src/renderer/app.js','utf8');
assert(!s.includes('wc-video" muted'),'wall video not muted');
assert(s.includes('data-wall-mute aria-label="静音" title="静音">🔊'),'sound icon default');
assert(s.includes("addEventListener('mouseenter'")&&s.includes('v.play()'),'hover play');
assert(s.includes("addEventListener('mouseleave'")&&s.includes('v.pause()'),'leave pause');
console.log('v71510-wall-sound: 4 assertions passed');
