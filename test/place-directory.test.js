import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlaceDirectory, stationModeOf } from '../dist/node/viewer/place-directory.js';
import { computeCircleUnionLoops } from '../dist/node/viewer/circle-union.js';
import { decodeMap, encodeMap, PayloadError } from '../dist/node/shared/mapdata.js';
import { payloadErrorText } from '../dist/node/i18n/payload.js';

function rectRing(x0, y0, x1, y1, kind = 0) {
  return [kind, x0, y0, x1, y0, x1, y1, x0, y1];
}

test('stationModeOf maps station resource paths to rail, road, water, or air', () => {
  assert.equal(stationModeOf('stations/rail/modular_station/modular_station.con'), 'rail');
  assert.equal(stationModeOf('base::/stations/water/harbor_modular.con'), 'water');
  assert.equal(stationModeOf('stations/air/airport.con'), 'air');
  assert.equal(stationModeOf('stations/street/small_stops/small_new.con'), 'road');
});

test('buildPlaceDirectory attributes stations to served city, served industry, or standalone hub', () => {
  const points = [
    { x: 0, y: 0, name: '白山', city: true, buildings: 340 },
    { x: 5000, y: 0, name: '海城', city: true, buildings: 180 },
    { x: 9000, y: 0, name: '延吉', city: true, buildings: 420 }, // larger, but no stations
    { x: 2000, y: 0, name: '朔州煤矿', industry: 'coal_mine', typeName: '煤矿' },
    { x: 2000, y: 3000, name: '松原农场', industry: 'farm', typeName: '农场' },
    // City stations near 白山
    { x: 250, y: 100, name: '白山中央站', station: true, path: 'stations/rail/modular_station/modular_station.con' },
    { x: 300, y: -50, name: '白山公交站', station: true, path: 'stations/street/modular_street_station/modular_terminal.con' },
    { x: 600, y: 200, name: '白山机场', station: true, path: 'stations/air/airport.con' },
    // Industry station near 朔州煤矿 (far from cities)
    { x: 2220, y: 80, name: '煤矿装车点', station: true, path: 'stations/street/modular_street_station/modular_terminal.con' },
    // Standalone station far from both cities and industries
    { x: 3500, y: 4000, name: '青岭编组站', station: true, path: 'stations/rail/modular_station/modular_station.con' },
    // Others
    { x: 5200, y: 120, name: '海城灯塔', landmark: { id: 'lighthouse' } },
    { x: 100, y: 300, name: '白山机务段', path: 'depots/rail/depot.con' },
  ];

  const lineCounts = { '白山中央站': 5, '白山公交站': 3, '煤矿装车点': 2, '青岭编组站': 4 };
  const dir = buildPlaceDirectory(points, { lineCount: p => lineCounts[p.name] || 0 });

  // Connected cities sort first, then unconnected cities by buildings desc.
  assert.deepEqual(dir.cities.map(c => c.point.name), ['白山', '延吉', '海城']);
  assert.deepEqual(dir.cities[0].stations.map(s => [s.point.name, s.mode, s.lines]), [
    ['白山中央站', 'rail', 5],
    ['白山机场', 'air', 0],
    ['白山公交站', 'road', 3],
  ]);
  assert.equal(dir.cities[1].stations.length, 0);

  // Served industries sort before unserved industries.
  assert.deepEqual(dir.industries.map(i => i.point.name), ['朔州煤矿', '松原农场']);
  assert.deepEqual(dir.industries[0].directStations.map(l => l.station.point.name), ['煤矿装车点']);
  assert.deepEqual(dir.industries[0].transferStations, []);
  assert.deepEqual(dir.industries[0].stations.map(s => s.point.name), ['煤矿装车点']);
  assert.equal(dir.industries[1].stations.length, 0);

  // Standalone hub and others.
  assert.deepEqual(dir.standaloneStations.map(s => s.point.name), ['青岭编组站']);
  assert.deepEqual(dir.others.map(o => [o.point.name, o.kind]), [
    ['海城灯塔', 'landmark'],
    ['白山机务段', 'depot'],
  ]);
});

test('buildPlaceDirectory uses townBlocks for large-city edge stations and outlying ports/airports', () => {
  const points = [
    { x: 0, y: 0, name: '海拉尔', city: true, buildings: 680 },
    { x: 5000, y: 0, name: '朔州', city: true, buildings: 410 },
    // 1150m from 海拉尔 center (> 900m fallback), but only 150m from urban block edge
    { x: 1150, y: 0, name: '海拉尔 车站上部', station: true, path: 'stations/street/modular_street_station/modular_terminal.con' },
    // Outlying port 800m from urban block edge with city name prefix
    { x: 1800, y: 0, name: '海拉尔 港口南', station: true, path: 'stations/water/harbor_modular.con' },
    // Outlying airport 950m from 朔州 urban block edge
    { x: 6450, y: 0, name: '朔州 机场', station: true, path: 'stations/air/airport.con' },
    // Far-away standalone rail station (2000m from any urban block, no city prefix)
    { x: 3000, y: 2500, name: '远郊编组站', station: true, path: 'stations/rail/modular_station/modular_station.con' },
  ];
  const townBlocks = [
    [1000, 0, 20, 0, 0, 20],
    [5500, 0, 20, 0, 0, 20],
  ];

  const dir = buildPlaceDirectory(points, { townBlocks });
  const hailar = dir.cities.find(c => c.point.name === '海拉尔');
  const shuozhou = dir.cities.find(c => c.point.name === '朔州');
  assert.deepEqual(hailar.stations.map(s => s.point.name), ['海拉尔 港口南', '海拉尔 车站上部']);
  assert.deepEqual(shuozhou.stations.map(s => s.point.name), ['朔州 机场']);
  assert.deepEqual(dir.standaloneStations.map(s => s.point.name), ['远郊编组站']);
});

test('buildPlaceDirectory links industry direct, shuttle, and shared-warehouse transfer stations without long-haul leakage', () => {
  // Mirrors the real 河源 水泥厂 topology:
  // Cement plant <-> road station (direct) --shuttle--> branch road station <-> warehouse <-> rail station --long-haul--> distant terminal
  const points = [
    { x: 0, y: 0, name: '河源 水泥厂', industry: 'cement_plant', typeName: '水泥厂', plots: [rectRing(-80, -80, 80, 80)] },
    { x: 0, y: 230, name: '河源 车站西', station: true, path: 'stations/street/modular_street_station/modular_terminal.con', catchment: [[0, 230, 175]] },
    { x: 0, y: 400, name: '河源 车站分支', station: true, path: 'stations/street/modular_street_station/modular_terminal.con', catchment: [[0, 400, 175]] },
    { x: 20, y: 580, name: '河源仓库', path: 'warehouses/warehouse_modular.con', plots: [rectRing(-40, 540, 80, 620)] },
    { x: 20, y: 760, name: '河源 水泥厂', station: true, path: 'stations/rail/modular_station/modular_station.con', catchment: [[20, 760, 175]] },
    { x: 3500, y: 760, name: '远端卸载站', station: true, path: 'stations/rail/modular_station/modular_station.con', catchment: [[3500, 760, 175]] },
  ];
  const routes = {
    lines: [
      {
        id: 1,
        name: '水泥厂短驳线',
        mode: 'truck',
        stops: [
          { id: 101, name: '河源 车站西', x: 0, y: 235 },
          { id: 102, name: '河源 车站分支', x: 0, y: 405 },
        ],
      },
      {
        id: 2,
        name: '干线货运铁路',
        mode: 'rail',
        stops: [
          { id: 201, name: '河源 水泥厂', x: 20, y: 760 },
          { id: 202, name: '远端卸载站', x: 3500, y: 760 },
        ],
      },
    ],
  };

  const dir = buildPlaceDirectory(points, { routes });
  assert.equal(dir.industries.length, 1);
  const cement = dir.industries[0];
  assert.deepEqual(cement.directStations.map(l => l.station.point.name), ['河源 车站西']);
  assert.deepEqual(
    cement.transferStations.map(l => [l.station.point.name, l.station.mode, l.viaWarehouseName, !!l.viaShuttle]),
    [
      ['河源 水泥厂', 'rail', '河源仓库', true],
      ['河源 车站分支', 'road', '河源仓库', true],
    ],
  );
  // Long-haul rail destination must NOT leak into cement plant transfer stations.
  assert.deepEqual(dir.standaloneStations.map(s => s.point.name), ['远端卸载站']);
  // Warehouse records its two adjacent stations.
  assert.equal(dir.warehouses.length, 1);
  assert.deepEqual(dir.warehouses[0].stations.map(s => s.point.name), ['河源 水泥厂', '河源 车站分支']);
});

test('buildPlaceDirectory supports dual-role stations (city + industry/warehouse) and keeps duplicate station names separate', () => {
  const points = [
    { x: 0, y: 0, name: '郑州', city: true, buildings: 520 },
    { x: 800, y: 0, name: '郑州 牲畜养殖场', industry: 'livestock_farm', typeName: '牲畜养殖场', plots: [rectRing(740, -60, 860, 60)] },
    { x: 560, y: 0, name: '郑州仓库', path: 'warehouses/warehouse_modular.con', plots: [rectRing(520, -40, 600, 40)] },
    // Port sits inside 郑州 urban edge AND touches 郑州仓库 -> belongs to both 郑州 city AND 牲畜养殖场 (via warehouse)
    { x: 400, y: 0, name: '郑州 港口', station: true, path: 'stations/water/harbor_modular.con', catchment: [[400, 0, 200]] },
    // Road station touches both industry plot and warehouse
    { x: 680, y: 0, name: '郑州 车站东', station: true, path: 'stations/street/modular_street_station/modular_terminal.con', catchment: [[680, 0, 175]] },
    // Two distinct stations that happen to share the same name far apart must NOT be merged
    { x: 4000, y: 4000, name: '郑州 港口', station: true, path: 'stations/water/harbor_modular.con', catchment: [[4000, 4000, 200]] },
  ];
  const townBlocks = [
    [350, 0, 20, 0, 0, 20],
  ];

  const dir = buildPlaceDirectory(points, { townBlocks });
  const zhengzhou = dir.cities[0];
  const farm = dir.industries[0];

  // 郑州 港口 appears under 郑州 city (only the near one, NOT the duplicate at 4000,4000).
  assert.deepEqual(zhengzhou.stations.map(s => [s.point.name, s.point.x]), [['郑州 港口', 400]]);
  // Farm has direct station 郑州 车站东 and transfer station 郑州 港口 via 郑州仓库.
  assert.deepEqual(farm.directStations.map(l => l.station.point.name), ['郑州 车站东']);
  assert.deepEqual(farm.transferStations.map(l => [l.station.point.name, l.viaWarehouseName]), [['郑州 港口', '郑州仓库']]);
  // The distant duplicate stays standalone.
  assert.deepEqual(dir.standaloneStations.map(s => [s.point.name, s.point.x]), [['郑州 港口', 4000]]);
});

test('buildPlaceDirectory honors saved station catchment circles and mapdata round-trips stationCatchments', async () => {
  const points = [
    { x: 0, y: 0, name: '南山铁矿', industry: 'iron_mine', typeName: '铁矿', plots: [rectRing(-40, -40, 40, 40)] },
    // Center is 290m away (> 220m plot fallback), but one of its saved catchment circles sits at (140, 0) with radius 150m -> reaches plot!
    {
      x: 290,
      y: 0,
      name: '南山长站台',
      station: true,
      path: 'stations/rail/modular_station/modular_station.con',
      catchment: [[290, 0, 150], [140, 0, 150]],
    },
    // Center is 210m away (<= 220m plot fallback), but its saved catchment radius is tiny (60m) -> does NOT reach plot!
    {
      x: -210,
      y: 0,
      name: '南山小站',
      station: true,
      path: 'stations/street/modular_street_station/modular_terminal.con',
      catchment: [[-210, 0, 60]],
    },
  ];
  const dir = buildPlaceDirectory(points);
  assert.deepEqual(dir.industries[0].directStations.map(l => l.station.point.name), ['南山长站台']);
  assert.deepEqual(dir.standaloneStations.map(s => s.point.name), ['南山小站']);

  // Verify encodeMap/decodeMap round-trip of stationCatchments.
  const map = {
    version: 604,
    date: '1970-01-01',
    terrain: { w: 4, h: 4, left: 0, top: 32, pixels: new Uint8Array(16).fill(10) },
    edges: [],
    cities: [],
    fac: [
      {
        path: 'stations/rail/modular_station/modular_station.con',
        x: 290,
        y: 0,
        axes: [1, 0, 0, 1],
        slots: [],
        name: '南山长站台',
        catchment: [[290.14, -0.06, 150], [140, 0, 175.25]],
      },
    ],
    models: [],
    instances: [],
    warnings: [],
  };
  const encoded = await encodeMap(map);
  const decoded = await decodeMap(encoded);
  assert.deepEqual(decoded.fac[0].catchment, [[290.1, -0.1, 150], [140, 0, 175.3]]);
  await assert.rejects(
    () => decodeMap(encoded.slice(0, 10)),
    PayloadError,
  );
});

test('Huizhou 4-way warehouse regression: exchange stays disconnected, transfer reaches only warehouse 298986, and legacy maps mark nearby separately', () => {
  // Exact geometry from the Huizhou engine check (huizhou-both.engine.txt):
  // - Two identically named warehouses: 惠州仓库 (298986, near 车站转移) and 惠州仓库 (326024, further east)
  // - 惠州 车站转移 (278836): ~52m from 298986 plot edge -> reaches 298986, NOT 326024
  // - 惠州 车站交换 (384266): catchment center (692, 7481) r=175m, ~193m from 298986 plot edge (anchor ~178m) -> reaches NEITHER
  // - Both stations sit on the same truck line 「惠州 - 水泥」; connection must NOT propagate across the line or duplicate name.
  const wh298986Plot = rectRing(875, 7312, 935, 7360);
  const wh326024Plot = rectRing(1165, 7460, 1225, 7516);
  const routes = {
    lines: [
      {
        id: 77,
        name: '惠州 - 水泥',
        mode: 'truck',
        stops: [
          { id: 397440, name: '惠州 车站交换', x: 706, y: 7476 },
          { id: 283516, name: '惠州 车站转移', x: 870, y: 7260 },
        ],
      },
    ],
  };

  // Case 1: Save with real Station catchment circles (must NOT inflate plot edge by +35m).
  const withCatchment = buildPlaceDirectory([
    { x: 904, y: 7333, name: '惠州仓库', entityId: 298985, path: 'warehouses/warehouse.con', plots: [wh298986Plot] },
    { x: 1194, y: 7488, name: '惠州仓库', entityId: 326169, path: 'warehouses/warehouse.con', plots: [wh326024Plot] },
    {
      x: 706,
      y: 7476,
      name: '惠州 车站交换',
      entityId: 384266,
      station: true,
      path: 'stations/street/modular_street_station/modular_terminal.con',
      catchment: [[692, 7481, 175]],
    },
    {
      x: 870,
      y: 7260,
      name: '惠州 车站转移',
      entityId: 278836,
      station: true,
      path: 'stations/street/modular_street_station/modular_terminal.con',
      catchment: [[870, 7260, 175]],
    },
  ], { routes });

  const wh1 = withCatchment.warehouses.find(w => w.point.entityId === 298985);
  const wh2 = withCatchment.warehouses.find(w => w.point.entityId === 326169);
  const exchange = withCatchment.standaloneStations.find(s => s.point.entityId === 384266);
  const transfer = withCatchment.standaloneStations.find(s => s.point.entityId === 278836);

  assert.deepEqual(exchange.warehouseIndices, []);
  assert.deepEqual(exchange.nearbyWarehouseIndices, []);
  assert.deepEqual(transfer.warehouseIndices, [wh1.index]);
  assert.deepEqual(transfer.nearbyWarehouseIndices, []);
  assert.deepEqual(wh1.directStations.map(s => s.point.entityId), [278836]);
  assert.deepEqual(wh1.nearbyStations, []);
  assert.deepEqual(wh2.directStations, []);
  assert.deepEqual(wh2.nearbyStations, []);

  // Case 2: Legacy published map without saved catchment circles.
  const legacy = buildPlaceDirectory([
    { x: 904, y: 7333, name: '惠州仓库', entityId: 298985, path: 'warehouses/warehouse.con', plots: [wh298986Plot] },
    { x: 1194, y: 7488, name: '惠州仓库', entityId: 326169, path: 'warehouses/warehouse.con', plots: [wh326024Plot] },
    {
      x: 706,
      y: 7476,
      name: '惠州 车站交换',
      entityId: 384266,
      station: true,
      path: 'stations/street/modular_street_station/modular_terminal.con',
    },
    {
      x: 870,
      y: 7260,
      name: '惠州 车站转移',
      entityId: 278836,
      station: true,
      path: 'stations/street/modular_street_station/modular_terminal.con',
    },
  ], { routes });

  const lWh1 = legacy.warehouses.find(w => w.point.entityId === 298985);
  const lWh2 = legacy.warehouses.find(w => w.point.entityId === 326169);
  const lExchange = legacy.standaloneStations.find(s => s.point.entityId === 384266);
  const lTransfer = legacy.standaloneStations.find(s => s.point.entityId === 278836);

  // Neither station gets an authoritative catchment link on a legacy map.
  assert.deepEqual(lExchange.warehouseIndices, []);
  assert.deepEqual(lExchange.nearbyWarehouseIndices, []);
  assert.deepEqual(lTransfer.warehouseIndices, []);
  assert.deepEqual(lTransfer.nearbyWarehouseIndices, [lWh1.index]);
  assert.deepEqual(lWh1.directStations, []);
  assert.deepEqual(lWh1.nearbyStations.map(s => s.point.entityId), [278836]);
  assert.deepEqual(lWh2.stations, []);
});

test('computeCircleUnionLoops merges Huizhou 10 overlapping circles into one closed outer contour and keeps disjoint islands separate', () => {
  // Exact 10 catchment circles from Huizhou rail station (112637) in 1111_industry_4.sav:
  const huizhouCircles = [
    [960, 7278.6, 50],
    [959.3, 7288.6, 50],
    [958.3, 7303.5, 150],
    [957.3, 7318.5, 50],
    [956.6, 7328.5, 50],
    [1047.5, 7390, 175],
    [962.5, 7243.7, 150],
    [1053.1, 7310.2, 175],
    [1051.7, 7330.1, 60],
    [1054.5, 7290.2, 60],
  ];
  const loops = computeCircleUnionLoops(huizhouCircles);
  assert.equal(loops.length, 1, 'Huizhou 10 overlapping circles should merge into 1 outer contour');
  const outer = loops[0];
  assert.ok(outer.length >= 4, `expected >= 4 outer arcs, got ${outer.length}`);
  // None of the 50m/60m inner circles should survive into the outer boundary.
  assert.ok(outer.every(arc => arc.r >= 150), 'inner 50m/60m circles must be pruned');
  // Verify the loop is geometrically closed head-to-tail.
  for (let i = 0; i < outer.length; i++) {
    const a = outer[i];
    const b = outer[(i + 1) % outer.length];
    const ax = a.cx + a.r * Math.cos(a.end);
    const ay = a.cy + a.r * Math.sin(a.end);
    const bx = b.cx + b.r * Math.cos(b.start);
    const by = b.cy + b.r * Math.sin(b.start);
    assert.ok(Math.hypot(ax - bx, ay - by) < 0.05, `arc ${i} does not join cleanly to arc ${(i + 1) % outer.length}`);
  }

  // Disjoint islands remain separate full circles; contained circles are pruned.
  const islands = computeCircleUnionLoops([
    [0, 0, 100],
    [10, 5, 40], // fully inside first
    [500, 0, 80], // disjoint island
    [500, 0, 80], // exact duplicate
  ]);
  assert.equal(islands.length, 2);
  assert.equal(islands[0].length, 1);
  assert.equal(islands[0][0].full, true);
  assert.equal(islands[1].length, 1);
  assert.equal(islands[1][0].full, true);
});

test('roadside stops are peer stations in place-directory calculation and round-trip in mapdata without altering facility count', async () => {
  const points = [
    { x: 0, y: 0, name: '白山', city: true, buildings: 300 },
    { x: 2000, y: 0, name: '海拉尔 渔场', industry: 'fishery', typeName: '渔场', plots: [rectRing(1960, -40, 2040, 40)] },
    // Roadside bus stop in city (mode = 'stop', peer of rail/road stations)
    {
      x: 120,
      y: 40,
      name: '红旗路',
      entityId: 50001,
      station: true,
      roadsideStop: true,
      path: 'stations/street/roadside_stop.con',
      catchment: [[120, 40, 160]],
    },
    // Roadside stop directly serving an industry via its 160 m catchment circle
    {
      x: 1860,
      y: 0,
      name: '渔场路边站',
      entityId: 50002,
      station: true,
      roadsideStop: true,
      path: 'stations/street/roadside_stop.con',
      catchment: [[1860, 0, 160]],
    },
  ];
  const dir = buildPlaceDirectory(points);
  assert.deepEqual(dir.cities[0].stations.map(s => [s.point.name, s.mode]), [['红旗路', 'stop']]);
  assert.deepEqual(dir.industries[0].directStations.map(l => [l.station.point.name, l.station.mode, l.evidence]), [
    ['渔场路边站', 'stop', 'catchment'],
  ]);

  // Verify encodeMap/decodeMap round-trip of roadsideStops.
  const map = {
    version: 604,
    date: '1970-01-01',
    terrain: { w: 4, h: 4, left: 0, top: 32, pixels: new Uint8Array(16).fill(10) },
    edges: [],
    cities: [],
    fac: [],
    roadsideStops: [
      { id: 50001, name: '红旗路', x: 120.24, y: 40.06, catchment: [[120.24, 40.06, 160], [120, 40, 0.04], [120, 40, 6000]] },
    ],
    models: [],
    instances: [],
    warnings: [],
  };
  const encoded = await encodeMap(map);
  const decoded = await decodeMap(encoded);
  assert.equal(decoded.fac.length, 0);
  assert.deepEqual(decoded.roadsideStops, [
    { id: 50001, name: '红旗路', x: 120.2, y: 40.1, catchment: [[120.2, 40.1, 160]] },
  ]);

  // Legacy maps without catchment circles do NOT propagate guessed warehouse transfers,
  // while real shuttle routes still propagate.
  const legacyNoGuess = buildPlaceDirectory([
    { x: 0, y: 0, name: '旧图水泥厂', industry: 'cement_plant', typeName: '水泥厂', plots: [rectRing(-40, -40, 40, 40)] },
    { x: 0, y: 150, name: '旧图装车站', station: true, path: 'stations/street/modular_street_station/modular_terminal.con' },
    { x: 0, y: 310, name: '旧图短驳站', station: true, path: 'stations/street/modular_street_station/modular_terminal.con' },
    { x: 0, y: 450, name: '旧图仓库', path: 'warehouses/warehouse.con', plots: [rectRing(-40, 420, 40, 480)] },
    { x: 0, y: 600, name: '旧图铁路站', station: true, path: 'stations/rail/modular_station/modular_station.con' },
  ], {
    routes: {
      lines: [{
        id: 88,
        name: '真实短驳线',
        stops: [
          { id: 801, name: '旧图装车站', x: 0, y: 150 },
          { id: 802, name: '旧图短驳站', x: 0, y: 310 },
        ],
      }],
    },
  });
  // Only the real shuttle neighbor propagates; the rail station beyond the guessed warehouse does NOT.
  assert.deepEqual(legacyNoGuess.industries[0].transferStations.map(l => [l.station.point.name, !!l.viaShuttle]), [
    ['旧图短驳站', true],
  ]);

  // Unnamed warehouse transfer falls back to localized typeName rather than empty string.
  const unnamedWhDir = buildPlaceDirectory([
    { x: 0, y: 0, name: 'Iron Mine', industry: 'iron_mine', typeName: 'Iron Mine', plots: [rectRing(-40, -40, 40, 40)] },
    { x: 0, y: 120, name: 'Mine Truck Stop', station: true, path: 'stations/street/modular_street_station/modular_terminal.con', catchment: [[0, 120, 150]] },
    { x: 0, y: 240, name: '', typeName: 'Warehouse', path: 'warehouses/warehouse.con', plots: [rectRing(-40, 210, 40, 270)] },
    { x: 0, y: 360, name: 'Mine Rail Yard', station: true, path: 'stations/rail/modular_station/modular_station.con', catchment: [[0, 360, 150]] },
  ], { locale: 'en' });
  assert.equal(unnamedWhDir.industries[0].transferStations[0]?.viaWarehouseName, 'Warehouse');

  // New payload validation errors have English translations.
  for (const zh of ['车站覆盖范围数据损坏', '路边站牌数据损坏', '路边站牌覆盖范围数据损坏', '地图模型数据损坏']) {
    const en = payloadErrorText(zh, true);
    assert.notEqual(en, zh, `missing English translation for ${zh}`);
    assert.doesNotMatch(en, /[\u4e00-\u9fff]/);
  }
});

test('saved catchment circles enforce exact radius for inside, boundary, and outside (with and without plots)', () => {
  // Without plots: center distance <= r is catchment, r < dist <= r + 35 is nearby, > r + 35 is excluded.
  const noPlotsDir = buildPlaceDirectory([
    { x: 0, y: 0, name: 'NoPlot Quarry', industry: 'quarry', typeName: 'Quarry' },
    { x: 90, y: 0, name: 'Inside 90m', station: true, path: 'stations/street/modular_street_station/modular_terminal.con', catchment: [[90, 0, 100]] },
    { x: 0, y: 100, name: 'Boundary 100m', station: true, path: 'stations/street/modular_street_station/modular_terminal.con', catchment: [[0, 100, 100]] },
    { x: -130, y: 0, name: 'Outer 130m', station: true, path: 'stations/street/modular_street_station/modular_terminal.con', catchment: [[-130, 0, 100]] },
    { x: 0, y: -136, name: 'Far 136m', station: true, path: 'stations/street/modular_street_station/modular_terminal.con', catchment: [[0, -136, 100]] },
  ], { locale: 'en' });
  const noPlotLinks = noPlotsDir.industries[0].directStations
    .map(l => [l.station.point.name, l.evidence])
    .sort((a, b) => a[0].localeCompare(b[0]));
  assert.deepEqual(noPlotLinks, [
    ['Boundary 100m', 'catchment'],
    ['Inside 90m', 'catchment'],
    ['Outer 130m', 'nearby'],
  ]);

  // With plots ([-40, -40]..[40, 40]): exact plot-edge intersection only (no 35m slack).
  const withPlotsDir = buildPlaceDirectory([
    { x: 0, y: 0, name: 'Plot Quarry', industry: 'quarry', typeName: 'Quarry', plots: [rectRing(-40, -40, 40, 40)] },
    { x: 130, y: 0, name: 'Plot Inside 90m', station: true, path: 'stations/street/modular_street_station/modular_terminal.con', catchment: [[130, 0, 100]] },
    { x: 0, y: 140, name: 'Plot Boundary 100m', station: true, path: 'stations/street/modular_street_station/modular_terminal.con', catchment: [[0, 140, 100]] },
    { x: -141, y: 0, name: 'Plot Outside 101m', station: true, path: 'stations/street/modular_street_station/modular_terminal.con', catchment: [[-141, 0, 100]] },
  ], { locale: 'en' });
  const withPlotLinks = withPlotsDir.industries[0].directStations
    .map(l => [l.station.point.name, l.evidence])
    .sort((a, b) => a[0].localeCompare(b[0]));
  assert.deepEqual(withPlotLinks, [
    ['Plot Boundary 100m', 'catchment'],
    ['Plot Inside 90m', 'catchment'],
  ]);
});
