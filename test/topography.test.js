import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contourInterval, displayedInterval, gridSpacing, drawGrid, drawContours } from '../dist/node/viewer/topography.js';
import { elevationScale, terrainColors } from '../dist/node/viewer/terrain.js';
import { climates } from '../dist/node/viewer/climates.js';

test('land samples interpolate through the legend colours at each relief interval', () => {
  for (const { mapColors } of Object.values(climates)) for (const interval of [5, 10, 20]) {
    const { stops, palette } = elevationScale(terrainColors(mapColors), interval);
    const bytes = new Uint8Array(palette.buffer);
    for (const [metres, hex] of stops) {
      const index = Math.max(0, Math.round(metres / 1.5 - .5));
      assert.equal(Buffer.from(bytes.subarray(index*4, index*4+3)).toString('hex'), hex.slice(1).toLowerCase());
    }
    const firstContour = Math.round(interval / 1.5 - .5);
    for (let i = 1; i <= firstContour; i++) for (let c = 0; c < 3; c++) {
      assert.ok(Math.abs(bytes[4*i+c] - bytes[c]) <= 6, 'plains stay close to the climate base colour');
    }
    assert.ok(new Set(palette.slice(firstContour, Math.round(7 * interval / 1.5))).size > 15, 'hills retain distinct height colours');
    assert.equal(palette[254], palette[Math.round(stops.at(-1)[0] / 1.5 - .5)]);
  }
});

test('contour spacing uses land relief and is stable against a single high summit', () => {
  const map = new Uint8Array(1000);
  map.fill(15, 900); map[999] = 255;
  assert.equal(contourInterval(map), 5);
  map.fill(70, 900);
  assert.equal(contourInterval(map), 10);
  map.fill(190, 900);
  assert.equal(contourInterval(map), 20);
  assert.equal(displayedInterval(10, .02), 40);
  for (const base of [5, 10, 20]) {
    assert.equal(displayedInterval(base, 90 / 2000), base * 4);
    for (const span of [1999, 1500, 1000, 500]) assert.equal(displayedInterval(base, 90 / span), base * 2);
    assert.equal(displayedInterval(base, 90 / 499), base);
  }
  assert.equal(displayedInterval(10, .2), 10);
  assert.equal(gridSpacing(.12), 1000);
});

test('contours interpolate heights, emphasize the fifth level, and exclude water', t => {
  class Path {
    segments = [];
    moveTo(x,y) { this.start = [x,y]; }
    lineTo(x,y) { this.segments.push([this.start,[x,y]]); }
  }
  globalThis.Path2D = Path;
  t.after(() => { delete globalThis.Path2D; });
  const drawn = [], widths = [];
  const ctx = { save() {}, restore() {}, stroke(path) { drawn.push(path.segments); widths.push(this.lineWidth); } };
  const terrain = { pixels: Uint8Array.of(1,36,1,36), w: 2, h: 2 };
  drawContours(ctx, terrain, new Map(), 10, 1, 0, 0, 2, 2);
  assert.deepEqual(drawn.map(paths => paths.length), [4,1]);
  const [[a,b]] = drawn[1];
  assert.equal(a[0], b[0]);
  assert.ok(Math.abs(a[0] - (.5 + (50 - .75) / 52.5)) < 1e-8);
  assert.equal(Math.abs(a[1] - b[1]), 1);
  const closeWidths = widths.map(width => width * 8);
  terrain.pixels[0] = 0;
  drawContours(ctx, terrain, new Map(), 10, 1, 0, 0, 2, 2);
  assert.deepEqual(drawn.slice(2), [[],[]]);
  let previous = closeWidths;
  for (const z of [.5, .12, .03, .01]) {
    drawContours(ctx, terrain, new Map(), 10, z, 0, 0, 2, 2);
    const screen = widths.slice(-2).map(width => width * 8 * z);
    assert.ok(screen[0] > 0 && screen[0] < screen[1]);
    assert.ok(screen.every((width, i) => width < previous[i]), 'both contour strokes thin when zooming out');
    previous = screen;
  }
});

test('the coordinate grid can keep its lines with all annotations hidden', () => {
  let strokes = 0, labels = 0;
  const ctx = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, setLineDash() {},
    moveTo() {}, lineTo() {}, stroke() { strokes++; }, strokeText() {}, fillText() { labels++; } };
  const terrain = { left: -512, top: 512, w: 128, h: 128 };
  drawGrid(ctx, terrain, 1, 320, 240, 640, 480, false);
  assert.equal(strokes, 1);
  assert.equal(labels, 0);
  drawGrid(ctx, terrain, 1, 320, 240, 640, 480, true);
  assert.ok(labels > 0);
});
