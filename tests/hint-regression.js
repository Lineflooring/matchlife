/* Headless regression check for the MATCHLIFE idle hint system.
 *
 * Bug (2026-12-01, reported by Tiago with a screenshot): on a Vase Smash board
 * the idle hint pulsed the apple at row 1 col 3 and the orange (carrying a
 * rocket) at row 2 col 3, but swapping them forms NO match of 3. Root cause:
 * findHint() returned any pair touching a special tile immediately, without
 * simulating the swap through the real match detector.
 *
 * This harness loads the game's own script out of index.html (everything up
 * to the PWA/boot section), generates boards with the game's own generator
 * for levels 1-30, and asserts that EVERY hint findHint() returns produces
 * at least one match under the game's real findMatches() detector.
 *
 * Run: node tests/hint-regression.js   (exit 0 = pass, 1 = failures)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

/* ---------------- Load the game script with browser stubs ---------------- */
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scriptStart = html.indexOf('<script>') + '<script>'.length;
const scriptEnd = html.indexOf('/* ============================== PWA');
if (scriptStart < 8 || scriptEnd < 0) { console.error('Could not slice the game script out of index.html'); process.exit(2); }
const src = html.slice(scriptStart, scriptEnd);

function makeEl() {
  return {
    dataset: {}, style: { setProperty() {} }, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    innerHTML: '', textContent: '', className: '', id: '', value: '',
    appendChild(c) { this.children.push(c); return c; },
    remove() {}, setAttribute() {}, getAttribute() { return null; }, removeAttribute() {},
    addEventListener() {}, removeEventListener() {},
    querySelector() { return makeEl(); }, querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0 }; },
    animate() { return { cancel() {}, finished: Promise.resolve() }; },
    setPointerCapture() {}, focus() {}, click() {}, scrollIntoView() {},
  };
}
const store = new Map();
const sandbox = {
  console,
  setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
  requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
  localStorage: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  },
  document: {
    querySelector: () => makeEl(), querySelectorAll: () => [],
    createElement: () => makeEl(), addEventListener() {},
    body: makeEl(), documentElement: makeEl(),
  },
  navigator: { userAgent: 'node-hint-harness' },
  location: { search: '', href: 'http://localhost/' },
  fetch: () => new Promise(() => {}),
  crypto: require('crypto').webcrypto,
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: 'matchlife-game.js' });

// Top-level const/let in the game script live in the context's lexical scope,
// not on the global object - pull the bindings out by evaluating them.
const Game = vm.runInContext('Game', sandbox);
const levelConfig = vm.runInContext('levelConfig', sandbox);
const SIZE = vm.runInContext('SIZE', sandbox);
if (!Game || typeof Game.findHint !== 'function' || typeof Game.findMatches !== 'function') {
  console.error('Game/findHint/findMatches not found in the extracted script');
  process.exit(2);
}

/* ---------------- Assertion helpers ---------------- */
let checked = 0, noHint = 0;
const failures = [];

function swapMakesMatch(hint) {
  Game.swapCells(hint[0], hint[1]);
  const n = Game.findMatches().groups.length;
  Game.swapCells(hint[0], hint[1]);
  return n > 0;
}

function checkBoard(tag) {
  const hint = Game.findHint();
  if (!hint) { noHint++; return; }
  checked++;
  if (!swapMakesMatch(hint)) failures.push({ tag, hint });
}

/* ---------------- Case 1: fresh generated boards, levels 1-30 ---------------- */
const GENS = 25;
for (let level = 1; level <= 30; level++) {
  for (let i = 0; i < GENS; i++) {
    Game.start(level, levelConfig(level));
    checkBoard(`fresh L${level} #${i}`);
  }
}

/* ---------------- Case 2: boards with specials injected (mid-game state) ----------------
 * Specials are created during play, never on a fresh board - and the reported
 * bug needs a special on the board, so inject them the way resolveBoard does
 * (special flag on a normal fruit cell) and re-check the hint. */
const SPECIAL_KINDS = ['rocket-h', 'rocket-v', 'bomb', 'colorbomb'];
for (let level = 1; level <= 30; level++) {
  for (let i = 0; i < GENS; i++) {
    Game.start(level, levelConfig(level));
    const playableCells = [];
    for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) {
      const cell = Game.board[r][c];
      if (cell && !cell.hole && !cell.obstacle && !cell.iced && cell.fruit >= 0) playableCells.push([r, c]);
    }
    const nSpecials = 1 + Math.floor(Math.random() * 6);
    for (let s = 0; s < nSpecials && playableCells.length; s++) {
      const [r, c] = playableCells.splice(Math.floor(Math.random() * playableCells.length), 1)[0];
      Game.board[r][c].special = SPECIAL_KINDS[Math.floor(Math.random() * SPECIAL_KINDS.length)];
    }
    checkBoard(`specials L${level} #${i}`);
  }
}

/* ---------------- Case 3: the exact screenshot board ----------------
 * Fruits: strawberry 0, apple 1, orange 2, lemon 3. Vases at (2,5) cracked,
 * (6,3) and (6,5) full. The orange at (1,2) carries a rocket.
 * The reported bad hint was [[0,2],[1,2]] (row 1 col 3 <-> row 2 col 3). */
(function screenshotCase() {
  const S = 0, A = 1, O = 2, L = 3;
  const fruits = [
    [S, A, A, L, O, L, L, A],
    [O, A, O, O, A, O, A, O],
    [L, L, O, L, A, 0, A, L],
    [S, O, A, S, L, S, S, L],
    [A, L, A, A, S, L, L, S],
    [S, A, L, S, S, L, A, O],
    [O, A, O, 0, O, 0, L, A],
    [O, O, A, S, O, L, S, O],
  ];
  Game.mask = Array.from({ length: SIZE }, () => Array(SIZE).fill(true));
  Game.grass = Array.from({ length: SIZE }, () => Array(SIZE).fill(false));
  Game.grassLeft = 0;
  Game.board = fruits.map((row) => row.map((f) => Game.newCell(f)));
  Game.board[2][5].obstacle = 'vase'; Game.board[2][5].hp = 1;
  Game.board[6][3].obstacle = 'vase'; Game.board[6][3].hp = 2;
  Game.board[6][5].obstacle = 'vase'; Game.board[6][5].hp = 2;
  Game.board[1][2].special = 'rocket-v';

  if (Game.findMatches().groups.length !== 0) {
    failures.push({ tag: 'screenshot fixture', hint: 'fixture board already contains a match - fixture is wrong' });
    return;
  }
  if (swapMakesMatch([[0, 2], [1, 2]])) {
    failures.push({ tag: 'screenshot fixture', hint: 'the reported swap DOES make a match - fixture is wrong' });
    return;
  }
  checked++;
  const hint = Game.findHint();
  if (!hint) { failures.push({ tag: 'screenshot', hint: 'findHint returned null but a matching swap exists (e.g. (3,1)<->(3,2))' }); return; }
  if (hint[0][0] === 0 && hint[0][1] === 2 && hint[1][0] === 1 && hint[1][1] === 2) {
    failures.push({ tag: 'screenshot', hint: 'findHint returned the reported useless pair [[0,2],[1,2]]' });
    return;
  }
  if (!swapMakesMatch(hint)) failures.push({ tag: 'screenshot', hint });
})();

/* ---------------- Report ---------------- */
console.log(`Hints verified against findMatches(): ${checked} (boards with no hint offered: ${noHint})`);
if (failures.length) {
  console.log(`FAIL: ${failures.length} hint(s) produce no match:`);
  failures.slice(0, 20).forEach((f) => console.log('  -', f.tag, JSON.stringify(f.hint)));
  process.exit(1);
}
console.log('PASS: every returned hint produces a real match.');
