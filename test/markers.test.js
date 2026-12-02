import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ANNOTATION_MODES,
  markerStyles,
  migrateAnnotationControls,
} from '../dist/node/viewer/map-view.js';

function camera(openingZoom) {
  return {
    z: openingZoom,
    openingZoom,
    markerModes: {
      city: { ...DEFAULT_ANNOTATION_MODES.city },
      industry: { ...DEFAULT_ANNOTATION_MODES.industry },
      station: { ...DEFAULT_ANNOTATION_MODES.station },
      other: { ...DEFAULT_ANNOTATION_MODES.other },
    },
    isEnabled: () => true,
    industryFilter: () => '',
  };
}

test('defaults show city icons and names at all zooms, while facilities reveal on zoom', () => {
  for (const opening of [.025, .08, .24]) {
    const view = camera(opening);
    const overview = markerStyles(view);
    assert.deepEqual(overview.city, { icon: 1, name: 1 });
    for (const key of ['industry', 'station', 'infra', 'other', 'landmark']) {
      assert.deepEqual(overview[key], { icon: 0, name: 0 });
    }
    view.z = Math.max(.12, opening * 1.5);
    assert.ok(markerStyles(view).station.icon > 0 && markerStyles(view).station.icon < 1);
    assert.equal(markerStyles(view).station.name, 0);
    view.z = 1;
    assert.deepEqual(markerStyles(view).city, { icon: 1, name: 1 });
    assert.deepEqual(markerStyles(view).industry, { icon: 1, name: 1 });
    assert.deepEqual(markerStyles(view).station, { icon: 1, name: 1 });
    assert.deepEqual(markerStyles(view).infra, { icon: 1, name: 1 });
    assert.deepEqual(markerStyles(view).landmark, { icon: 1, name: 1 });
    assert.deepEqual(markerStyles(view).other, { icon: 1, name: 1 });
    view.z = .001;
    assert.deepEqual(markerStyles(view).city, { icon: 1, name: 1 });
    assert.deepEqual(markerStyles(view).industry, { icon: 0, name: 0 });
  }
});

test('each group controls icon and name independently across always, auto, and hidden', () => {
  const view = camera(.08);
  view.markerModes = {
    city: { icon: 'auto', name: 'hidden' },
    industry: { icon: 'hidden', name: 'always' },
    station: { icon: 'always', name: 'hidden' },
    other: { icon: 'hidden', name: 'auto' },
  };
  let styles = markerStyles(view);
  assert.deepEqual(styles.city, { icon: 0, name: 0 });
  assert.deepEqual(styles.industry, { icon: 0, name: 1 });
  assert.deepEqual(styles.station, { icon: 1, name: 0 });
  assert.deepEqual(styles.infra, { icon: 0, name: 0 });
  assert.deepEqual(styles.landmark, { icon: 0, name: 0 });
  assert.deepEqual(styles.other, { icon: 0, name: 0 });

  view.z = 1;
  styles = markerStyles(view);
  assert.deepEqual(styles.city, { icon: 1, name: 0 });
  assert.deepEqual(styles.industry, { icon: 0, name: 1 });
  assert.deepEqual(styles.station, { icon: 1, name: 0 });
  assert.deepEqual(styles.infra, { icon: 0, name: 1 });
  assert.deepEqual(styles.landmark, { icon: 0, name: 1 });
  assert.deepEqual(styles.other, { icon: 0, name: 1 });

  view.z = .001;
  styles = markerStyles(view);
  assert.deepEqual(styles.city, { icon: 0, name: 0 });
  assert.deepEqual(styles.industry, { icon: 0, name: 1 });
  assert.deepEqual(styles.station, { icon: 1, name: 0 });
});

test('master annotations toggle hides all groups and physical layers still gate their annotations', () => {
  const view = camera(.08);
  view.markerModes = {
    city: { icon: 'always', name: 'always' },
    industry: { icon: 'always', name: 'always' },
    station: { icon: 'always', name: 'always' },
    other: { icon: 'always', name: 'always' },
  };
  view.isEnabled = layer => layer !== 'annotations';
  let styles = markerStyles(view);
  for (const key of ['city', 'industry', 'station', 'infra', 'landmark', 'other']) {
    assert.deepEqual(styles[key], { icon: 0, name: 0 });
  }

  view.isEnabled = layer => !['industry', 'landmarks'].includes(layer);
  styles = markerStyles(view);
  assert.deepEqual(styles.city, { icon: 1, name: 1 });
  assert.deepEqual(styles.industry, { icon: 0, name: 0 });
  assert.deepEqual(styles.station, { icon: 1, name: 1 });
  assert.deepEqual(styles.infra, { icon: 1, name: 1 });
  assert.deepEqual(styles.landmark, { icon: 0, name: 0 });
  assert.deepEqual(styles.other, { icon: 1, name: 1 });
});

test('legacy markerModes strings, city layer flags, and saved controls remain compatible', () => {
  const view = {
    z: .08,
    openingZoom: .08,
    markerModes: { industry: 'overview', station: 'hidden', other: 'auto' },
    isEnabled: layer => layer !== 'city',
    industryFilter: () => '',
  };
  let styles = markerStyles(view);
  assert.deepEqual(styles.city, { icon: 0, name: 1 });
  assert.deepEqual(styles.industry, { icon: 1, name: 0 });
  assert.deepEqual(styles.station, { icon: 0, name: 0 });
  assert.deepEqual(styles.other, { icon: 0, name: 0 });

  view.z = 1;
  styles = markerStyles(view);
  assert.deepEqual(styles.industry, { icon: 1, name: 1 });
  assert.deepEqual(styles.station, { icon: 0, name: 0 });
  assert.deepEqual(styles.other, { icon: 1, name: 1 });

  const migrated = migrateAnnotationControls({
    annotations: true,
    city: false,
    cityNames: true,
    'industry-markers': 'overview',
    'station-markers': 'hidden',
    'other-markers': 'auto',
  });
  assert.equal(migrated['city-icon'], 'hidden');
  assert.equal(migrated['city-name'], 'always');
  assert.equal(migrated['industry-icon'], 'always');
  assert.equal(migrated['industry-name'], 'auto');
  assert.equal(migrated['station-icon'], 'hidden');
  assert.equal(migrated['station-name'], 'hidden');
  assert.equal(migrated['other-icon'], 'auto');
  assert.equal(migrated['other-name'], 'auto');

  const prefersNew = migrateAnnotationControls({
    city: false,
    'city-icon': 'auto',
    'industry-markers': 'hidden',
    'industry-name': 'always',
  });
  assert.equal(prefersNew['city-icon'], 'auto');
  assert.equal(prefersNew['industry-icon'], 'hidden');
  assert.equal(prefersNew['industry-name'], 'always');
});
