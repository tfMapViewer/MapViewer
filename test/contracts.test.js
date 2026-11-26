import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSvg } from '../dist/node/viewer/assets.js';
import { MapView, buildPoints } from '../dist/node/viewer/map-view.js';

function fakeCanvas(width = 800, height = 600) {
  return {
    width,
    height,
    style: {},
    getContext() {
      return {
        setTransform() {},
        clearRect() {},
        save() {},
        restore() {},
      };
    },
    getBoundingClientRect: () => ({ width, height, left: 0, top: 0 }),
    addEventListener() {},
    setPointerCapture() {},
    releasePointerCapture() {},
  };
}

test('buildPoints sets warehouse to the source facility record or null', () => {
  const warehouse = {
    path: 'warehouses/warehouse.con',
    x: 120,
    y: -40,
    axes: [1, 0, 0, 1],
    slots: [[1, 'warehouses/wh_goods.module']],
    name: '测试仓库',
  };
  const station = {
    path: 'stations/rail/modular_station.con',
    x: 20,
    y: 30,
    axes: [1, 0, 0, 1],
    slots: [],
  };
  const map = {
    version: 605,
    date: null,
    terrain: { w: 16, h: 16, left: 0, top: 128, pixels: new Uint8Array(256).fill(20) },
    edges: [],
    cities: [{ name: '甲城', x: 0, y: 0, buildings: 10 }],
    fac: [warehouse, station],
  };
  const points = buildPoints(map);
  const warehousePoint = points.find(p => p.name === '测试仓库');
  const stationPoint = points.find(p => p.station);
  const cityPoint = points.find(p => p.city);
  assert.equal(warehousePoint?.warehouse, warehouse);
  assert.equal(stationPoint?.warehouse, null);
  assert.equal(cityPoint?.warehouse, undefined);
});

test('MapView public framing and zoom anchor contracts match declarations', () => {
  const originalRO = globalThis.ResizeObserver;
  const originalRAF = globalThis.requestAnimationFrame;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.requestAnimationFrame = () => 0;
  try {
    const view = new MapView(fakeCanvas(800, 600));
    view.map = {
      version: 605,
      date: null,
      terrain: { w: 100, h: 200, left: 0, top: 1600, pixels: new Uint8Array(20000).fill(20) },
      edges: [],
      cities: [],
      fac: [],
    };
    view.fit('initial');
    assert.equal(view.framing, 'initial');
    view.fit('cover');
    assert.equal(view.framing, 'cover');
    view.fit('contain');
    assert.equal(view.framing, 'contain');

    view.setCamera(100, 200, 0.5);
    assert.equal(view.framing, null);
    // Zooming around an off-centre CSS anchor (600, 150) keeps the world coordinate under that anchor fixed.
    const anchorX = 600, anchorY = 150;
    const worldBeforeX = view.cx + (anchorX - 400) / view.z;
    const worldBeforeY = view.cy - (anchorY - 300) / view.z;
    view.zoom(2, anchorX, anchorY);
    const worldAfterX = view.cx + (anchorX - 400) / view.z;
    const worldAfterY = view.cy - (anchorY - 300) / view.z;
    assert.ok(Math.abs(worldAfterX - worldBeforeX) < 1e-6);
    assert.ok(Math.abs(worldAfterY - worldBeforeY) < 1e-6);
    assert.equal(view.z, 1);
  } finally {
    globalThis.ResizeObserver = originalRO;
    globalThis.requestAnimationFrame = originalRAF;
  }
});

test('parseSvg requires four finite viewBox numbers with positive width and height', () => {
  const originalDOMParser = globalThis.DOMParser;
  const originalDOMMatrix = globalThis.DOMMatrix;
  const originalPath2D = globalThis.Path2D;
  class FakeDOMMatrix {
    constructor() { this.a = 1; this.b = 0; }
    multiply() { return this; }
    translate() { return this; }
    scale() { return this; }
    rotate() { return this; }
  }
  class FakePath2D {
    addPath() {}
  }
  class FakeDOMParser {
    parseFromString(text) {
      const vbMatch = text.match(/viewBox="([^"]*)"/);
      const viewBox = vbMatch ? vbMatch[1] : null;
      const paths = [...text.matchAll(/<path\b([^>]*)\/?>/g)].map(([, attrs]) => ({
        tagName: 'path',
        id: '',
        children: [],
        getAttribute(name) {
          const m = attrs.match(new RegExp(`${name}="([^"]*)"`));
          return m ? m[1] : null;
        },
      }));
      return {
        documentElement: {
          tagName: 'svg',
          id: '',
          children: paths,
          getAttribute(name) { return name === 'viewBox' ? viewBox : null; },
        },
        getElementById() { return null; },
      };
    }
  }
  globalThis.DOMParser = FakeDOMParser;
  globalThis.DOMMatrix = FakeDOMMatrix;
  globalThis.Path2D = FakePath2D;
  try {
    const tri = '<path d="M0 0 L10 0 L5 10 Z" fill="#123"/>';
    for (const bad of [
      `<svg>${tri}</svg>`,
      `<svg viewBox="">${tri}</svg>`,
      `<svg viewBox="   ">${tri}</svg>`,
      `<svg viewBox="0 0 10">${tri}</svg>`,
      `<svg viewBox="0 0 10 10 5">${tri}</svg>`,
      `<svg viewBox="0 0 NaN 10">${tri}</svg>`,
      `<svg viewBox="0 0 Infinity 10">${tri}</svg>`,
      `<svg viewBox="0 0 0 0">${tri}</svg>`,
      `<svg viewBox="0 0 0 10">${tri}</svg>`,
      `<svg viewBox="0 0 10 0">${tri}</svg>`,
      `<svg viewBox="0 0 -10 10">${tri}</svg>`,
      `<svg viewBox="0 0 10 -5">${tri}</svg>`,
    ]) {
      assert.equal(parseSvg(bad), null, `expected null for ${bad}`);
    }
    const ok = parseSvg(`<svg viewBox=" -10, -5, 20, 10 ">${tri}</svg>`);
    assert.ok(ok);
    assert.equal(ok.layers.length, 1);
    assert.deepEqual(ok.bounds, [-10, -5, 10, 5]);
    assert.ok(Math.abs(ok.radius - Math.hypot(10, 5)) < 1e-9);
  } finally {
    globalThis.DOMParser = originalDOMParser;
    globalThis.DOMMatrix = originalDOMMatrix;
    globalThis.Path2D = originalPath2D;
  }
});
