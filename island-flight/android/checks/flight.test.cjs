'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
const script = html.split('<script>')[1].split('</script>')[0];
new vm.Script(script);
const game = vm.runInNewContext(`${script.slice(0, script.indexOf('function addSolid'))}
${script.slice(script.indexOf('function flightStick'), script.indexOf('function placeStick'))}
${script.slice(script.indexOf('function addSolid'), script.indexOf('function meshBuilder'))}
({createMap, trainingCourse, createFlight, currentGate, stepFlight, crossedTrainingGate, trainingGuidance,
  approachTrainingGate, gateRadius, gateTolerance, lessonNames, fleet, flightStick, stepThrottle,
  createMission, missionSortie, aimedContact, scanContact, contactActionError, siteContact, objectPosition,
  resolveSortie, addSolid})`, {
  document: {querySelector() { return null; }}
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
    for (const gear of Object.keys(game.fleet)) {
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

test('all five training courses can be flown using the normal physics and gate checks', () => {
  const map = game.createMap(48721);
  const clamp = (value, max) => Math.min(max, Math.max(-max, value));
  for (const gear of Object.keys(game.fleet)) {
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

test('the boat can sight either ship without reconnaissance and act only up close', () => {
  const map = {ground: () => -12, objects: [
    {kind: 'ship', title: 'Первый корабль', x: .5, z: -48, bearing: 0},
    {kind: 'ship', title: 'Второй корабль', x: 30, z: -48, bearing: 0},
    {kind: 'gun', x: 0, z: -22, bearing: 0}
  ]};
  const mission = game.createMission(map);
  const boat = {gear: 'boat', isBoat: true, started: true, x: 0, y: 1.4, z: 0, heading: 0, pitch: 0, sightings: new Set()};
  const distant = game.aimedContact(boat, map, 0);
  assert.equal(distant.object, map.objects[0]);
  assert.ok(game.contactActionError(boat, map, mission, distant));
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
  assert.equal(game.contactActionError(boat, map, mission, near), undefined);
  mission.gear = 'boat';
  game.resolveSortie(map, mission, near.object, game.missionSortie(map, mission));
  assert.equal(near.object.health, 1);
  assert.equal(distant.object.health, 2);
});

test('the scout marks ships, and the boat still has to see the ship to act', () => {
  const ship = {kind: 'ship', title: 'Патрульный корабль', x: 0, z: -20, bearing: 0,
    motion: {radius: 3, phase: 0, period: 40}};
  const map = {ground: () => -12, objects: [ship], fixedSolids: new Map()};
  const mission = game.createMission(map);
  const scout = {gear: 'scout', started: true, x: 0, y: 28, z: 50, heading: 0,
    pitch: -.37, sightings: new Set()};
  const sighting = game.aimedContact(scout, map, 0);
  assert.equal(sighting.object, ship);
  game.scanContact(scout, sighting, .7);
  assert.equal(ship.marked, true);
  assert.equal(ship.lastKnown, sighting.position);

  const boat = {gear: 'boat', isBoat: true, started: true, x: 0, y: 1.4, z: 0, heading: 0, pitch: 0};
  game.addSolid(map.fixedSolids, 0, 0, -10, 10, 5, 4, 0);
  assert.equal(game.aimedContact(boat, map, 10), undefined);
  map.fixedSolids.clear();
  const contact = game.aimedContact(boat, map, 10);
  assert.equal(contact.object, ship);
  assert.notEqual(contact.position.z, ship.lastKnown.z);
  mission.gear = 'boat';
  game.resolveSortie(map, mission, contact.object, game.missionSortie(map, mission));
  assert.equal(ship.health, 0);
});
