// node fingerprint.js  - position checksum of seed 1 after N steps, to compare JS engines (the page prints the same via SOFT.fingerprint)
global.window = global; window.LAB_BOARDS = {};
const SOFT = require('./solver.js'); require('../../kit/boards/qwiic.js');
console.log(JSON.stringify(SOFT.fingerprint(window.LAB_BOARDS.qwiic, 1, [1, 30, 300, 1500, 3000])));
