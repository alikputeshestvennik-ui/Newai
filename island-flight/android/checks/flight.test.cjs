'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
const script = html.split('<script>')[1].split('</script>')[0];
new vm.Script(script);
const game = vm.runInNewContext(`${script.slice(0, script.indexOf('const defaults ='))}
${script.slice(script.indexOf('function flightStick'), script.indexOf('function placeStick'))}
({createMap, trainingCourse, createFlight, currentGate, stepFlight, crossedTrainingGate, trainingGuidance,
  approachTrainingGate, gateRadius, gateTolerance, lessonNames, fleet, flightStick, stepThrottle,
  createMission, advanceMission, missionGoals, setupDefenseFields, updateDefenseFields, aimedContact, scanContact, canMarkScoutContact, markScoutContact, markedFlightContacts,
  siteContact, objectPosition, resolveSortie, strikeRestriction, addSolid, makeGeometry, makeMissionGeometry, cockpitFrame,
  scoutZoomLevels, flightCeiling, createRecovery, recoveryJob, recoveryFlight, recoveryPoint, updateRecoveryFlight,
  makeRecoveryGeometry, storyChapters, createStory, storyProgress, advanceStory, saveStoryState, restoreStoryState,
  acceptPeace, reinforcementRoutes, civilianStatus, decideCivilianResponse})`, {
  reducedMotion: {matches: false},
  document: {querySelector() { return null; }}
});

const manualGears = Object.keys(game.fleet).filter(gear => gear !== 'scout');
const neutral = {turn: 0, look: 0, powerStep: 0};

test('island story reaches liberation through combat, negotiations or a civilian uprising', () => {
  for (const route of ['clear', 'corridor', 'uprising']) {
    const map = game.createMap(48721);
    const mission = game.createStory(map);
    const get = kind => map.objects.find(object => object.kind === kind);
    const all = kind => map.objects.filter(object => object.kind === kind && object.zone !== 'mainland');
    const hit = (object, gear) => {
      mission.gear = gear;
      assert.equal(game.strikeRestriction(map, mission, object, gear).error, undefined);
      game.resolveSortie(map, mission, object);
    };
    const disable = (object, gear) => {
      while ((object.bridge?.defense ?? object.health) > 0) hit(object, gear);
    };
    const scout = game.createFlight(map, 'scout');
    const mark = object => {
      assert.equal(game.markScoutContact(scout, {object, position: game.objectPosition(object, 4)}), true);
    };
    const next = chapter => {
      assert.equal(mission.chapter, chapter - 1);
      assert.ok(game.storyProgress(map, mission).complete, game.storyChapters[chapter - 1].title);
      assert.equal(game.advanceStory(map, mission), chapter < game.storyChapters.length);
    };

    assert.equal(game.storyChapters.length, 18);
    assert.equal(mission.gear, 'scout');
    assert.equal(game.advanceStory(map, mission), false);
    assert.ok(game.strikeRestriction(map, mission, get('command'), 'jet').error);
    mark(get('jammer'));
    mark(get('ship'));
    next(1);
    disable(get('jammer'), 'fpv');
    next(2);
    disable(get('ship'), 'boat');
    next(3);
    disable(get('bridge'), 'slow');
    next(4);
    disable(get('airfield'), 'jet');
    next(5);
    disable(get('defense'), 'fpv');
    next(6);
    disable(get('arch'), 'jet');
    next(7);
    disable(get('reserve'), 'jet');
    next(8);
    all('ship').forEach(object => disable(object, 'boat'));
    next(9);
    all('gun').forEach(object => disable(object, 'fpv'));
    next(10);
    mark(get('harbor'));
    next(11);
    disable(get('harbor'), 'jet');
    next(12);
    all('bridge').forEach(object => disable(object, 'slow'));
    assert.equal(game.reinforcementRoutes(map).cut, true);
    next(13);
    all('reserve').forEach(object => disable(object, 'fpv'));
    next(14);
    assert.equal(game.acceptPeace(map, mission, get('command')), false);
    if (route === 'uprising') {
      assert.equal(game.decideCivilianResponse(map, mission, 'uprising'), false);
      game.advanceMission(map, mission, 5);
      assert.equal(game.civilianStatus(map, mission).canRise, true);
    }
    assert.ok(game.decideCivilianResponse(map, mission, route === 'uprising' ? 'uprising' : 'corridor'));
    assert.equal(game.decideCivilianResponse(map, mission, 'uprising'), false);
    next(15);
    mark(get('command'));
    next(16);
    if (route !== 'uprising') {
      assert.equal(game.advanceStory(map, mission), false);
      all('camp').forEach(object => disable(object, 'jet'));
    }
    if (route === 'clear') {
      all('defense').forEach(object => disable(object, 'fpv'));
      all('jammer').forEach(object => disable(object, 'fpv'));
    }
    next(17);
    if (route === 'clear') hit(get('command'), 'jet');
    else assert.equal(game.acceptPeace(map, mission, get('command')), true);
    assert.equal(mission.victory, route === 'clear' ? 'clear' : 'isolate');
    next(18);
    assert.equal(game.decideCivilianResponse(map, mission, 'corridor'), false);
  }
});

test('story reinforcements use either route until the last bridge and the naval base are closed', () => {
  for (const survivingRoute of ['land', 'sea']) {
    const map = game.createMap(48721);
    const mission = game.createStory(map);
    const harbor = map.objects.find(object => object.kind === 'harbor');
    const reserves = () => map.objects.filter(object => object.kind === 'reserve' && object.health > 0);
    for (const bridge of map.bridges.slice(survivingRoute === 'land' ? 1 : 0)) bridge.defense = 0;
    if (survivingRoute === 'land') harbor.health = 0;
    mission.gear = 'slow';
    game.resolveSortie(map, mission, map.refinery);
    for (let wave = 0; wave < 7; wave++) {
      const events = game.advanceMission(map, mission, mission.nextWave - mission.turn);
      assert.ok(events.some(event => event.includes(survivingRoute === 'land' ? 'через мост' : 'с моря')));
      assert.equal(reserves().length, 1);
      assert.equal(reserves()[0].zone, 'island');
      reserves()[0].health = 0;
    }
    assert.equal(mission.wave, 7);
    harbor.health = 0;
    map.bridges[0].defense = 0;
    game.advanceMission(map, mission, 30);
    assert.equal(mission.wave, 7);
    assert.equal(game.missionGoals(map, mission).outstandingWaves, 0);
  }
});

test('civilian shortages progress by turn, and a protected corridor changes their outcome', () => {
  const map = game.createMap(48721);
  const mission = game.createStory(map);
  const civilianChapter = game.storyChapters.findIndex(chapter => chapter.civilianChoice);
  mission.chapter = civilianChapter;
  assert.equal(game.decideCivilianResponse(map, mission, 'corridor'), false);
  game.advanceMission(map, mission, 2);
  assert.ok(game.civilianStatus(map, mission).supplies.every(supply => supply.state === 'доступно'));
  for (const bridge of map.bridges) bridge.defense = 0;
  map.objects.find(object => object.kind === 'harbor').health = 0;
  game.advanceMission(map, mission, 5);
  const crisis = game.civilianStatus(map, mission);
  assert.equal(crisis.supplies.length, 5);
  assert.ok(crisis.supplies.every(supply => supply.state === 'дефицит'));
  assert.equal(crisis.canRise, true);

  const copy = game.createMap(48721);
  const restored = game.createStory(copy);
  game.restoreStoryState(copy, restored, JSON.parse(JSON.stringify(game.saveStoryState(map, mission))));
  assert.deepEqual(game.civilianStatus(copy, restored), crisis);
  assert.ok(game.decideCivilianResponse(copy, restored, 'corridor'));
  game.advanceMission(copy, restored, 20);
  assert.equal(game.civilianStatus(copy, restored).canRise, false);
  assert.ok(game.civilianStatus(copy, restored).supplies.every(supply => supply.state === 'поступает помощь'));
  assert.equal(game.decideCivilianResponse(copy, restored, 'uprising'), false);
});

test('story save restores markers, damage, reinforcements and the current briefing', () => {
  const map = game.createMap(48721);
  const mission = game.createStory(map);
  const ship = map.objects.find(object => object.kind === 'ship');
  const bridge = map.objects.find(object => object.kind === 'bridge');
  const scout = game.createFlight(map, 'scout');
  assert.equal(game.markScoutContact(scout, {object: ship, position: game.objectPosition(ship, 3)}), true);
  assert.equal(game.markScoutContact(scout, {object: bridge, position: game.objectPosition(bridge, 3)}), true);
  game.advanceStory(map, mission);
  game.advanceMission(map, mission, 12);
  mission.gear = 'slow';
  game.resolveSortie(map, mission, bridge);
  const reserve = map.objects.find(object => object.kind === 'reserve');
  mission.gear = 'jet';
  game.resolveSortie(map, mission, reserve);

  const copy = game.createMap(48721);
  const restored = game.createStory(copy);
  game.restoreStoryState(copy, restored, JSON.parse(JSON.stringify(game.saveStoryState(map, mission))));
  assert.deepEqual(game.saveStoryState(copy, restored), game.saveStoryState(map, mission));
  assert.equal(copy.objects[bridge.id].bridge, copy.bridges.find(item => item === copy.objects[bridge.id].bridge));
  assert.equal(game.storyProgress(copy, restored).complete, false);
  assert.equal(game.storyChapters[restored.chapter].title, 'Чужой голос');
});

test('old campaign saves resume at the new chapters with their existing damage', () => {
  const map = game.createMap(48721);
  const mission = game.createStory(map);
  const bridge = map.objects.find(object => object.kind === 'bridge');
  bridge.bridge.defense = 0;
  const saved = JSON.parse(JSON.stringify(game.saveStoryState(map, mission)));
  delete saved.mission.civilians;
  saved.mission.chapter = 10;
  const copy = game.createMap(48721);
  const restored = game.createStory(copy);
  game.restoreStoryState(copy, restored, saved);
  assert.equal(game.storyProgress(copy, restored).chapter.title, 'Последний караул');
  assert.equal(copy.objects[bridge.id].bridge.defense, 0);
  assert.equal(game.civilianStatus(copy, restored).days, 0);
});

function recoveryMap(saved) {
  const map = game.createMap(48721);
  game.createMission(map);
  map.recovery = game.createRecovery(map, saved);
  map.objects = map.objects.filter(object => object.bridge || object.kind === 'energy');
  map.fixedSolids = new Map();
  return map;
}

test('recovery marks use the scout optics and unlock independent sorties', () => {
  const map = recoveryMap();
  const {recovery} = map;
  game.makeMissionGeometry(map, map.objects, 0, map.fixedSolids);
  assert.equal(game.recoveryFlight(map, 'fpv'), undefined);
  assert.equal(game.recoveryFlight(map, 'boat'), undefined);
  let scout = game.recoveryFlight(map, 'scout');
  const first = game.aimedContact(scout, map, 0);
  assert.ok(first);
  scout.zoomIndex = 0;
  assert.equal(game.canMarkScoutContact(scout, first), false);
  scout.zoomIndex = 1;
  assert.equal(game.markScoutContact(scout, first, recovery), true);
  assert.equal(game.markScoutContact(scout, first, recovery), false);
  const firstGear = first.object.kind === 'relay' ? 'fpv' : 'boat';
  const otherGear = firstGear === 'fpv' ? 'boat' : 'fpv';
  assert.equal(game.recoveryJob(recovery, firstGear).state, 'ready');
  assert.equal(game.recoveryJob(recovery, otherGear).state, 'locked');
  assert.equal(game.recoveryJob(recovery, 'scout').state, 'ready');
  scout = game.recoveryFlight(map, 'scout');
  const second = game.aimedContact(scout, map, 0);
  assert.ok(second);
  assert.notEqual(second.object, first.object);
  assert.equal(game.markScoutContact(scout, second, recovery), true);
  assert.equal(game.updateRecoveryFlight(scout, recovery, 0), true);
  assert.equal(game.recoveryJob(recovery, otherGear).state, 'ready');
  assert.equal(game.recoveryJob(recovery, 'slow').state, 'locked');
  assert.equal(game.recoveryJob(recovery, 'jet').state, 'locked');
});

test('recovery routes work with normal movement and persist through reconstruction', () => {
  const map = recoveryMap({relayMarked: true, buoyMarked: true});
  const {recovery} = map;
  game.makeGeometry(map);
  game.makeMissionGeometry(map, map.objects, 0, map.fixedSolids);
  const dt = 1 / 30;
  for (const gear of ['boat', 'fpv', 'slow', 'jet']) {
    const flight = game.recoveryFlight(map, gear);
    assert.ok(flight, gear);
    for (let frame = 0; frame < 65 / dt && !flight.recovery.complete; frame++) {
      const point = game.recoveryPoint(flight);
      const dx = point.x - flight.x;
      const dz = point.z - flight.z;
      const range = Math.hypot(dx, dz);
      const heading = Math.atan2(dx, -dz) - flight.heading;
      const turn = Math.max(-1, Math.min(1, Math.atan2(Math.sin(heading), Math.cos(heading)) * 1.4));
      const powerStep = ['boat', 'fpv'].includes(gear) && range < point.radius - 1 ? -1 : 0;
      const previous = {x: flight.x, y: flight.y, z: flight.z};
      assert.equal(game.stepFlight(flight, map, undefined, {turn, look: 0, powerStep}, dt), undefined, gear);
      game.updateRecoveryFlight(flight, recovery, dt, previous);
      flight.clock += dt;
    }
    assert.equal(game.recoveryJob(recovery, gear).state, 'done', gear);
    assert.equal(game.recoveryFlight(map, gear), undefined);
    assert.ok(flight.clock < 46, `${gear} should resolve promptly: ${flight.clock}s`);
  }
  const resumed = game.createRecovery(game.createMap(48721), recovery.progress);
  for (const gear of ['scout', 'boat', 'fpv', 'slow', 'jet']) {
    assert.equal(game.recoveryJob(resumed, gear).state, 'done');
  }
  assert.ok(game.makeRecoveryGeometry(map, undefined, 0).every(Number.isFinite));
  assert.notDeepEqual(game.makeRecoveryGeometry(map, undefined, 0), game.makeRecoveryGeometry(map, undefined, 6));
});

test('recovery cannot be advanced by a fast flyby or a miss outside the ring', () => {
  const map = recoveryMap({relayMarked: true, buoyMarked: true, fpv: true, boat: true, jet: true});
  const {recovery} = map;
  assert.equal(game.recoveryJob(recovery, 'jet').state, 'locked');
  const boatMap = recoveryMap({buoyMarked: true});
  const boat = game.recoveryFlight(boatMap, 'boat');
  Object.assign(boat, game.recoveryPoint(boat));
  game.updateRecoveryFlight(boat, boatMap.recovery, 5);
  assert.equal(boat.recovery.hold, 0);
  boat.speed = 0;
  game.updateRecoveryFlight(boat, boatMap.recovery, 1);
  assert.ok(boat.recovery.hold > 0);
  boat.x += 20;
  game.updateRecoveryFlight(boat, boatMap.recovery, 1);
  assert.equal(boat.recovery.hold, 0);
  const slow = game.recoveryFlight(map, 'slow');
  const point = game.recoveryPoint(slow);
  const {entry} = slow.recovery;
  Object.assign(slow, {x: 2 * point.x - entry.x, z: 2 * point.z - entry.z, y: point.y + point.radius + 5});
  game.updateRecoveryFlight(slow, recovery, 1, {...entry, y: slow.y});
  assert.equal(slow.recovery.index, 0);
  assert.equal(recovery.progress.slow, false);
});

function courseFlight(isBoat = false) {
  const start = {x: 0, y: 20, z: 100};
  const gate = {x: 0, y: 20, z: 0};
  return {isBoat, course: {start, gates: [gate]}, gateIndex: 0, gateNeedsApproach: false};
}

test('a gate only scores forward, once, inside its visible rim', () => {
  const flight = courseFlight();
  const gate = game.currentGate(flight);
  const sample = (x, y, z) => ({x, y, z});
  const crosses = (x, y, from, to) => game.crossedTrainingGate(
    {...flight, ...sample(x, y, to)}, gate, sample(x, y, from)
  );
  assert.equal(crosses(0, 20, 1, 0), true);
  assert.equal(crosses(0, 20, 0, -1), false);
  assert.equal(crosses(0, 20, -1, 1), false);
  assert.equal(crosses(game.gateRadius - .5, 20, 1, -1), false);
  assert.equal(crosses(0, 20 + game.gateTolerance - .2, 1, -1), false);
  assert.equal(crosses(0, 20, 1, -1), true);
});

test('a missed gate points back to its entry before directing the pilot through it', () => {
  for (const isBoat of [false, true]) {
    const flight = courseFlight(isBoat);
    const gate = game.currentGate(flight);
    Object.assign(flight, {x: 18, y: isBoat ? 1.4 : 20, z: -2});
    assert.equal(game.crossedTrainingGate(flight, gate, {...flight, z: 2}), false);
    assert.equal(flight.gateNeedsApproach, true);
    const guide = game.trainingGuidance(flight, gate);
    assert.notEqual(guide, gate);
    assert.ok(guide.z > 30);
    assert.equal(guide.y, isBoat ? flight.y : gate.y);
    Object.assign(flight, guide);
    game.approachTrainingGate(flight, gate);
    assert.equal(game.trainingGuidance(flight, gate), gate);
  }
});

test('throttle stays absolute on re-grab and steering has a circular range', () => {
  assert.equal(game.stepThrottle(.7, 0), .7);
  assert.equal(game.stepThrottle(.7, -75), 0);
  assert.equal(game.stepThrottle(.7, 75), 1);
  const neutral = game.flightStick(3, -2);
  assert.equal(Math.hypot(neutral.turn, neutral.look), 0);
  const diagonal = game.flightStick(48, 48);
  assert.ok(Math.abs(Math.hypot(diagonal.turn, diagonal.look) - 1) < 1e-9);
  assert.ok(diagonal.turn > 0 && diagonal.look > 0);
});

test('the centers of all eight waypoints are above terrain or in water', () => {
  for (const seed of [48721, 17, 311, 209509]) {
    const map = game.createMap(seed);
    for (const gear of manualGears) {
      const route = game.trainingCourse(map, gear);
      assert.equal(route.gates.length, game.lessonNames.length);
      let origin = route.start;
      for (const gate of route.gates) {
        assert.ok(Math.hypot(gate.x - origin.x, gate.z - origin.z) > 14);
        if (gear === 'boat') assert.ok(map.ground(gate.x, gate.z) < 0);
        else assert.ok(gate.y > Math.max(0, map.ground(gate.x, gate.z)) + 7);
        origin = gate;
      }
    }
  }
});

test('all four manual training courses use the normal physics and gate checks', () => {
  const map = game.createMap(48721);
  const clamp = (value, max) => Math.min(max, Math.max(-max, value));
  for (const gear of manualGears) {
    const route = game.trainingCourse(map, gear);
    const flight = game.createFlight(map, gear, route);
    const dt = 1 / 30;
    for (let frame = 0; frame < flight.profile.endurance / dt && flight.gateIndex < route.gates.length; frame++) {
      const gate = game.currentGate(flight);
      const guide = game.trainingGuidance(flight, gate);
      const dx = guide.x - flight.x;
      const dz = guide.z - flight.z;
      const delta = Math.atan2(dx, -dz) - flight.heading;
      const turn = clamp(Math.atan2(Math.sin(delta), Math.cos(delta)) * 1.45, 1);
      const altitude = (guide.y - flight.y) / Math.max(12, Math.hypot(dx, dz));
      const look = clamp(altitude * 2.4, 1);
      const powerStep = flight.power < .84 ? 1 : 0;
      const result = game.stepFlight(flight, map, gate, {turn, look, powerStep}, dt);
      if (result === 'arrived') flight.gateIndex++;
      else assert.equal(result, undefined, `${gear}, waypoint ${flight.gateIndex + 1}`);
    }
    assert.equal(flight.gateIndex, route.gates.length, gear);
  }
});

test('the boat starts in open water without a waypoint or a selected ship', () => {
  for (const seed of [48721, 17, 311, 209509]) {
    const map = game.createMap(seed);
    game.createMission(map);
    const boat = game.createFlight(map, 'boat');
    assert.equal(game.currentGate(boat), undefined);
    assert.ok(map.ground(boat.x, boat.z) < 0);
    for (const ship of map.objects.filter(object => object.kind === 'ship')) {
      assert.equal(ship.discovered, undefined);
      assert.ok(Math.hypot(boat.x - ship.x, boat.z - ship.z) > 64);
      for (let time = 0; time < 90; time += .5) {
        const position = game.objectPosition(ship, time);
        const contact = game.siteContact(map, ship, position);
        assert.ok(map.ground(contact.x, contact.z) < 0);
        assert.equal(contact.y, 1.2);
      }
    }
  }
});

test('the boat can sight either ship without leaving a reconnaissance marker', () => {
  const map = {ground: () => -12, objects: [
    {kind: 'ship', title: 'Первый корабль', x: .5, z: -48, bearing: 0},
    {kind: 'ship', title: 'Второй корабль', x: 30, z: -48, bearing: 0},
    {kind: 'gun', x: 0, z: -22, bearing: 0}
  ]};
  game.createMission(map);
  const boat = {gear: 'boat', isBoat: true, started: true, x: 0, y: 1.4, z: 0, heading: 0, pitch: 0, sightings: new Set()};
  const distant = game.aimedContact(boat, map, 0);
  assert.equal(distant.object, map.objects[0]);
  game.scanContact(boat, distant, .35);
  assert.equal(distant.object.discovered, undefined);
  game.scanContact(boat, undefined, .35);
  game.scanContact(boat, distant, .35);
  assert.equal(distant.object.discovered, undefined);
  game.scanContact(boat, distant, .35);
  assert.equal(distant.object.discovered, true);
  assert.equal(distant.object.marked, undefined);
  assert.equal(boat.sightings.size, 1);

  boat.heading = Math.atan2(30, 48);
  assert.equal(game.aimedContact(boat, map, 0).object, map.objects[1]);
  Object.assign(boat, {x: 30, z: -27, heading: 0});
  const near = game.aimedContact(boat, map, 0);
  assert.equal(near.object, map.objects[1]);
});

test('the scout uses a fixed high course and independent optics up to 20×', () => {
  const map = game.createMap(48721);
  const scout = game.createFlight(map, 'scout');
  const start = {...scout};
  const wide = game.cockpitFrame(scout, 16 / 9);
  scout.zoomIndex = game.scoutZoomLevels.length - 1;
  scout.cameraYaw -= .5;
  scout.cameraPitch -= .2;
  const narrow = game.cockpitFrame(scout, 16 / 9);
  assert.equal(wide.vertical / narrow.vertical, 20);
  assert.notDeepEqual(narrow.toward, wide.toward);
  assert.ok(scout.y > game.flightCeiling * 2);
  assert.equal(game.stepFlight(scout, map, undefined, {turn: 1, look: -1, powerStep: 1}, 1), undefined);
  assert.equal(scout.started, true);
  assert.equal(scout.heading, start.heading);
  assert.equal(scout.y, start.y);
  assert.equal(scout.z, start.z);
  assert.equal(scout.x, start.x + scout.profile.speed);
  assert.equal(scout.power, start.power);
});

test('scout training teaches zoom and manual marking without changing campaign contacts', () => {
  const map = game.createMap(48721);
  game.createMission(map);
  const route = game.trainingCourse(map, 'scout');
  const scout = game.createFlight(map, 'scout', route);
  assert.equal(game.currentGate(scout), undefined);
  const sighting = game.aimedContact(scout, map, 0);
  assert.equal(sighting.object, route.target);
  assert.equal(game.markScoutContact(scout, sighting), false);
  game.stepFlight(scout, map, undefined, neutral, 2);
  scout.zoomIndex = 1;
  assert.equal(game.markScoutContact(scout, game.aimedContact(scout, map, 0)), true);
  assert.equal(route.target.marked, undefined);
});

test('scout marks persist into other sorties and a ship marker stays at its observed position', () => {
  const ship = {kind: 'ship', title: 'Патрульный корабль', x: 0, z: -20, bearing: 0,
    motion: {radius: 3, phase: 0, period: 40}, variant: 1};
  const map = {ground: () => -12, objects: [ship], fixedSolids: new Map(), bridges: [{bearing: 0}]};
  game.createMission(map);
  const scout = game.createFlight(map, 'scout');
  const position = game.objectPosition(ship, 0);
  Object.assign(scout, {x: position.x, z: 50, cameraYaw: 0, zoomIndex: 3,
    cameraPitch: Math.atan2(1.2 - scout.y - .25, 50 - position.z)});
  const sighting = game.aimedContact(scout, map, 0);
  assert.equal(sighting.object, ship);
  assert.equal(ship.marked, undefined);
  assert.equal(game.markedFlightContacts(map, {gear: 'boat'}).length, 0);
  assert.equal(game.markScoutContact(scout, sighting), true);
  assert.equal(game.markScoutContact(scout, sighting), false);
  assert.equal(ship.marked, true);
  assert.equal(ship.markedPosition, sighting.position);
  assert.equal(game.markedFlightContacts(map, {gear: 'jet'})[0], ship);
  assert.equal(game.markedFlightContacts(map, scout).length, 0);

  const boat = {gear: 'boat', isBoat: true, started: true, x: 0, y: 1.4, z: 0, heading: 0, pitch: 0};
  game.addSolid(map.fixedSolids, 0, 0, -10, 10, 5, 4, 0);
  assert.equal(game.aimedContact(boat, map, 10), undefined);
  map.fixedSolids.clear();
  const contact = game.aimedContact(boat, map, 10);
  assert.equal(contact.object, ship);
  boat.sightings = new Set();
  game.scanContact(boat, contact, 1);
  assert.equal(ship.lastKnown, contact.position);
  assert.equal(ship.markedPosition, sighting.position);
  ship.health = 0;
  assert.equal(game.markedFlightContacts(map, boat).length, 0);
});

test('each attack craft registers a hit only on physical contact with the world geometry', () => {
  const cases = [['fpv', 'defense'], ['slow', 'station'], ['jet', 'command'], ['boat', 'ship']];
  const {landType} = game.createMap(48721);
  for (const [gear, kind] of cases) {
    const object = {kind, x: 0, z: -50, bearing: 0, variant: 1, state: 'active'};
    if (kind === 'ship') object.motion = {radius: 4, phase: 0, period: 32};
    const map = {landType, ground: () => kind === 'ship' ? -12 : 0, objects: [object], bridges: [{bearing: 0}]};
    const mission = game.createMission(map);
    mission.wave = 3;
    mission.gear = gear;
    const solids = new Map();
    if (kind === 'ship') map.movingSolids = solids;
    else map.fixedSolids = solids;
    map.lights = [];
    game.makeMissionGeometry(map, [object], 8, solids);
    const position = game.objectPosition(object, 8);
    const flight = game.createFlight(map, gear);
    Object.assign(flight, {x: position.x - (kind === 'defense' ? .65 : 0), z: position.z + 17,
      y: gear === 'boat' ? 1.4 : kind === 'defense' ? 1.95 : 2.5,
      heading: 0, started: true, launchY: null, power: 1});
    assert.equal(game.stepFlight(flight, map, undefined, neutral, 1 / 60), undefined, gear);
    const unmarked = object.marked;
    let result;
    for (let frame = 0; frame < 200 && !result; frame++) result = game.stepFlight(flight, map, undefined, neutral, 1 / 60);
    assert.equal(result, 'impact', gear);
    assert.equal(flight.impact, object);
    assert.equal(unmarked, undefined);
    assert.equal(game.strikeRestriction(map, mission, object, gear).error, undefined);
    game.resolveSortie(map, mission, flight.impact);
    if (kind === 'command') assert.equal(mission.victory, 'clear');
    else assert.ok(object.health <= 1);
  }
});

test('an FPV can hit the moving jammer on the default map without colliding with a tree in its patrol area', () => {
  const map = game.createMap(48721);
  const mission = game.createMission(map);
  const jammer = map.objects.find(object => object.kind === 'jammer');
  const position = game.objectPosition(jammer, 0);
  const target = game.siteContact(map, jammer, position);
  game.makeGeometry(map);
  map.movingSolids = new Map();
  const flight = game.createFlight(map, 'fpv');
  Object.assign(flight, {x: target.x + 3, y: target.y + 1.25, z: target.z, heading: -Math.PI / 2,
    power: 1, started: true, launchY: null});

  let result;
  for (let i = 0; i < 75 && !result; i++) {
    if (i % 5 === 0) game.makeMissionGeometry(map, [jammer], i / 60, map.movingSolids);
    result = game.stepFlight(flight, map, undefined, neutral, 1 / 60);
  }
  assert.equal(result, 'impact');
  assert.equal(flight.impact, jammer);
  assert.equal(game.resolveSortie(map, mission, jammer).result, 'Цель выведена из строя.');
});

test('a low pass hits the visible hull of a ground vehicle before it hits the surface', () => {
  for (const [kind, gear] of [['defense', 'fpv'], ['reserve', 'jet']]) {
    const object = {kind, x: 0, z: -50, bearing: 0};
    const map = {ground: () => 4, objects: [object], bridges: [{bearing: 0}], movingSolids: new Map()};
    game.createMission(map);
    game.makeMissionGeometry(map, map.objects, 0, map.movingSolids);
    const fly = (x, y) => {
      const flight = game.createFlight(map, gear);
      Object.assign(flight, {x, y, z: -47, heading: 0, started: true, launchY: null,
        power: 1, speed: flight.profile.speed, vz: -flight.profile.speed});
      let result;
      for (let i = 0; i < 24 && !result; i++) result = game.stepFlight(flight, map, undefined, neutral, 1 / 60);
      return {result, flight};
    };
    const {result, flight} = fly(0, 4.72);
    assert.equal(result, 'impact', `${kind}: hull`);
    assert.equal(flight.impact, object);
    assert.equal(fly(4, 4.72).result, undefined, `${kind}: miss`);
    assert.equal(fly(0, 4.12).result, 'Столкновение с поверхностью.', `${kind}: ground`);
  }
});

test('a direct hit destroys moving air defense and campaign reinforcements in one sortie', () => {
  const terrain = game.createMap(48721);
  game.makeGeometry(terrain);
  for (const kind of ['defense', 'reserve']) {
    for (const gear of ['fpv', 'slow', 'jet']) {
      const map = game.createMap(48721);
      map.scenery = terrain.scenery;
      const mission = game.createMission(map);
      mission.gear = gear;
      game.advanceMission(map, mission, 6);
      const object = map.objects.find(object => object.kind === kind);
      const fixed = map.objects.filter(object => !object.motion);
      const moving = map.objects.filter(object => object.motion);
      map.fixedSolids = new Map();
      map.movingSolids = new Map();
      game.makeMissionGeometry(map, fixed, 0, map.fixedSolids);
      const goalsBefore = game.missionGoals(map, mission).fullLeft;
      const {x, y, z} = game.siteContact(map, object, game.objectPosition(object, 0));
      const flight = game.createFlight(map, gear);
      Object.assign(flight, {x: x + 3, y, z, heading: -Math.PI / 2, started: true, launchY: null,
        power: 1, speed: flight.profile.speed, vx: -flight.profile.speed});
      let result;
      for (let i = 0; i < 45 && !result; i++) {
        if (i % 5 === 0) game.makeMissionGeometry(map, moving, i / 60, map.movingSolids);
        result = game.stepFlight(flight, map, undefined, neutral, 1 / 60);
      }
      const scenario = `${kind}/${gear}`;
      assert.equal(result, 'impact', scenario);
      assert.equal(flight.impact, object, scenario);
      assert.equal(game.strikeRestriction(map, mission, flight.impact, gear).error, undefined, scenario);
      assert.equal(game.resolveSortie(map, mission, flight.impact).result, 'Цель выведена из строя.', scenario);
      assert.equal(object.health, 0, scenario);
      assert.equal(object.marked, undefined, scenario);
      assert.equal(game.missionGoals(map, mission).fullLeft, goalsBefore - 1, scenario);
      game.setupDefenseFields(flight, map, mission);
      assert.ok(!flight.defenses.some(field => field.object === object), scenario);
    }
  }
});

test('the moving ship registers a strike on the tapered bow and a pass beyond it misses', () => {
  const ship = {kind: 'ship', x: 0, z: -50, variant: 1, motion: {radius: 4, phase: 0, period: 32}};
  const {landType} = game.createMap(48721);
  const map = {landType, ground: () => -12, objects: [ship], bridges: [{bearing: 0}], movingSolids: new Map()};
  const mission = game.createMission(map);
  mission.gear = 'boat';
  const time = 8;
  const position = game.objectPosition(ship, time);
  game.makeMissionGeometry(map, map.objects, time, map.movingSolids);

  const crossBow = offset => {
    const flight = game.createFlight(map, 'boat');
    Object.assign(flight, {x: position.x - offset, z: position.z + .6, heading: 0,
      speed: flight.profile.speed, vz: -flight.profile.speed, power: 1, started: true});
    let result;
    for (let i = 0; i < 9 && !result; i++) {
      result = game.stepFlight(flight, map, undefined, neutral, 1 / 60);
    }
    return {flight, result};
  };

  assert.equal(crossBow(4).result, undefined);
  const {flight, result} = crossBow(3.5);
  assert.equal(result, 'impact');
  assert.equal(flight.impact, ship);
  assert.equal(game.resolveSortie(map, mission, ship).result, 'Цель повреждена.');
  assert.equal(ship.health, 1);
});

test('craft respond differently at equal throttle and the jet carries momentum after cutting power', () => {
  const map = game.createMap(48721);
  const create = gear => Object.assign(game.createFlight(map, gear), {
    x: 0, z: 20, y: 60, started: true, launchY: null, heading: 0, power: 1
  });
  const craft = ['fpv', 'slow', 'jet'].map(create);
  for (let i = 0; i < 60; i++) {
    for (const flight of craft) game.stepFlight(flight, map, undefined, {...neutral, turn: .25}, 1 / 60);
  }
  const [fpv, slow, jet] = craft;
  assert.ok(fpv.heading > slow.heading && slow.heading > jet.heading);
  for (const flight of craft) flight.power = 0;
  const fps = fpv.speed, jets = jet.speed;
  for (let i = 0; i < 60; i++) {
    for (const flight of craft) game.stepFlight(flight, map, undefined, neutral, 1 / 60);
  }
  assert.ok(fpv.speed < fps * .1);
  assert.ok(jet.speed > jets * .3);
});

test('jammer buildup and detection are local and each emplacement keeps its own state', () => {
  const objects = [
    {kind: 'jammer', x: 0, z: 0, variant: 0},
    {kind: 'defense', x: 45, z: 0, variant: 0},
    {kind: 'defense', x: 140, z: 0, variant: 0},
    {kind: 'defense', x: 0, z: 0, variant: 2, suppressedUntil: 5},
    {kind: 'gun', x: 0, z: 0}
  ];
  const map = {ground: () => 0, objects, bridges: [{bearing: 0}]};
  const mission = game.createMission(map);
  const flight = game.createFlight(map, 'fpv');
  game.setupDefenseFields(flight, map, mission);
  assert.deepEqual(Array.from(flight.defenses, field => field.object), objects.slice(0, 3));
  Object.assign(flight, {x: 0, y: 12, z: 0, started: true});
  const update = frames => {
    for (let i = 0; i < frames; i++) game.updateDefenseFields(flight, map, 1 / 60, 0);
  };
  update(48);
  assert.ok(flight.interference > .25);
  assert.ok(flight.detection > 0);
  assert.equal(flight.pulse, null);
  assert.equal(flight.defenses[2].lock, 0);
  update(120);
  assert.equal(flight.pulse.emitter.x, 45);
  assert.ok(flight.defenses[1].cooldown > 0);
  flight.x = 380;
  update(180);
  assert.equal(flight.detection, 0);
  assert.ok(flight.interference < .001);
  objects[0].health = 0;
  flight.x = 0;
  update(60);
  assert.ok(flight.interference < .001);
  const scout = game.createFlight(map, 'scout');
  game.setupDefenseFields(scout, map, mission);
  assert.equal(scout.defenses.length, 0);
});
