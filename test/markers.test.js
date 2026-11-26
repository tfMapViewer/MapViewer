import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markerStyles } from '../dist/node/viewer/map-view.js';

function camera(openingZoom) {
  return { z: openingZoom, openingZoom, markerModes: {}, isEnabled: () => true, industryFilter: () => '' };
}

test('initial framing shows city icons and names, then zoom reveals facilities', () => {
  for (const opening of [.025, .08, .24]) {
    const view = camera(opening);
    const overview = markerStyles(view);
    assert.deepEqual(overview.city, { icon: 1, name: 1 });
    for (const key of ['industry', 'station', 'infra', 'other', 'landmark']) {
      assert.deepEqual(overview[key], { icon: 0, name: 0 });
    }
    view.z = Math.max(.12, opening * 1.5);
    assert.ok(markerStyles(view).station.icon > 0 && markerStyles(view).station.icon < 1);
    view.z = 1;
    assert.equal(markerStyles(view).industry.name, 1);
    assert.equal(markerStyles(view).station.icon, 1);
    view.z = .001;
    assert.deepEqual(markerStyles(view).city, { icon: 0, name: 0 });
  }
});

test('annotation choices work independently and respect the physical layers', () => {
  const view = camera(.08);
  view.markerModes = { industry: 'overview', station: 'hidden', other: 'auto' };
  view.isEnabled = layer => layer !== 'city';
  let styles = markerStyles(view);
  assert.deepEqual(styles.city, { icon: 0, name: 1 });
  assert.equal(styles.industry.icon, 1);
  assert.equal(styles.other.icon, 0);
  view.z = 1;
  styles = markerStyles(view);
  assert.deepEqual(styles.station, { icon: 0, name: 0 });
  assert.equal(styles.other.icon, 1);
  view.isEnabled = layer => !['cityNames', 'industry'].includes(layer);
  assert.deepEqual(markerStyles(view).city, { icon: 1, name: 0 });
  assert.equal(markerStyles(view).industry.icon, 0);
});
