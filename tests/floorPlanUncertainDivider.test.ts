import { describe, expect, it } from 'vitest';
import { extractFloorPlan } from '../src/terrain/space/floorplan/extractFloorPlan';
import { floorPlanSvg } from '../src/terrain/space/floorplan/floorPlanSvg';
import { spaceMetrics } from '../src/terrain/spaceMetrics';
import { buildSpaceReportPdf } from '../src/render/measure/spaceReportPdf';
import { extractTextOps } from './pdfTextOps';

/** 4 × 3 m and 3 × 3 m, divided by 30 cm of wall. Only one face may be visible. The second space can lack its end wall, or its floor. */
function rooms(backFace: boolean, second: 'closed' | 'open' | 'open, floor not scanned' = 'closed') {
  const p: number[] = [];
  for (let x = 0; x < 7.3; x += 0.05) {
    if (x >= 4 && x <= 4.3) continue;
    if (x > 4.3 && second === 'open, floor not scanned') continue;
    for (let y = 0; y <= 3; y += 0.05) p.push(x, y, 0, x, y, 2.5);
  }
  for (let z = 0; z <= 2.5; z += 0.05) {
    for (let x = 0; x < 7.3; x += 0.03) p.push(x, 0, z, x, 3, z);
    for (let y = 0; y <= 3; y += 0.03) {
      p.push(0, y, z, 4, y, z);
      if (second === 'closed') p.push(7.3, y, z);
      if (backFace) p.push(4.3, y, z);
    }
  }
  return Float32Array.from(p);
}

/** A room of 8 x 6 m with a wall across it at 30 degrees. */
function angledRooms(backFace: boolean) {
  const p: number[] = [];
  const [ux, uy] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
  const across = (x: number, y: number): number => (y - 0.7) * ux - x * uy;
  for (let x = 0; x <= 8; x += 0.05) for (let y = 0; y <= 6; y += 0.05) if (across(x, y) <= 0 || across(x, y) >= 0.3) p.push(x, y, 0, x, y, 2.5);
  for (let z = 0; z <= 2.5; z += 0.05) {
    for (let x = 0; x <= 8; x += 0.03) p.push(x, 0, z, x, 6, z);
    for (let y = 0; y <= 6; y += 0.03) p.push(0, y, z, 8, y, z);
    for (let t = 0; t <= 8 / ux; t += 0.03) {
      p.push(t * ux, 0.7 + t * uy, z);
      if (backFace) p.push(t * ux - 0.3 * uy, 0.7 + t * uy + 0.3 * ux, z);
    }
  }
  return Float32Array.from(p);
}

/** What lies behind the right wall of a 4 x 3 m room, 30 cm of wall away. Only the far face of that wall is scanned. */
type Behind = 'hall open at one end' | 'hall seen through a doorway' | 'room without a scanned floor' | 'closet';

function roomBeside(behind: Behind): Float32Array {
  const p: number[] = [];
  const floor = (x0: number, x1: number, y0: number, y1: number): void => { for (let x = x0; x <= x1; x += 0.05) for (let y = y0; y <= y1; y += 0.05) p.push(x, y, 0, x, y, 2.5); };
  const alongX = (y: number, x0: number, x1: number): void => { for (let x = x0; x <= x1; x += 0.03) for (let z = 0; z <= 2.5; z += 0.05) p.push(x, y, z); };
  const alongY = (x: number, y0: number, y1: number, door?: readonly [number, number]): void => {
    for (let y = y0; y <= y1; y += 0.03) for (let z = 0; z <= 2.5; z += 0.05) if (!door || y < door[0] || y > door[1] || z > 2.05) p.push(x, y, z);
  };
  floor(0, 4, 0, 3); alongX(3, 0, 4); alongY(0, 0, 3);
  if (behind === 'closet') {
    floor(4.3, 5.3, 0, 1.2); alongX(0, 0, 5.3); alongX(1.2, 4.3, 5.3); alongY(5.3, 0, 1.2); alongY(4.3, 0, 3);
  } else if (behind === 'room without a scanned floor') {
    alongX(0, 0, 7.3); alongX(3, 4.3, 7.3); alongY(7.3, 0, 3); alongY(4.3, 0, 3);
  } else {
    floor(4.3, 6, 0, 6); alongX(0, 0, 6); alongY(6, 0, 6);
    if (behind === 'hall seen through a doorway') { floor(4, 4.3, 1, 1.9); alongY(4.3, 0, 6, [1, 1.9]); } else alongY(4.3, 0, 6);
  }
  return Float32Array.from(p);
}

/** A 4 x 3 m room scanned from inside, with an open door and the ground seen through it. The door can stand in a wall 0.85 m long, at the end of an arm of the room. */
function roomWithOpenDoor(inArm: boolean): Float32Array {
  const p: number[] = [];
  const face = (x0: number, y0: number, x1: number, y1: number, door?: readonly [number, number]): void => {
    const length = Math.hypot(x1 - x0, y1 - y0);
    for (let t = 0; t <= length; t += 0.03) for (let z = 0; z <= 2.5; z += 0.05) {
      if (!door || t < door[0] || t > door[1] || z > 2.05) p.push(x0 + ((x1 - x0) * t) / length, y0 + ((y1 - y0) * t) / length, z);
    }
  };
  const end = inArm ? 5 : 4;
  const [y0, y1] = inArm ? [2.15, 3] : [1, 1.9];
  for (let x = 0; x <= end; x += 0.05) for (let y = 0; y <= 3; y += 0.05) if (x <= 4 || (y >= y0 && y <= y1)) p.push(x, y, 0, x, y, 2.5);
  // Rays through the door spread over the ground outside.
  for (let x = end; x <= end + 1.5; x += 0.02) for (let y = y0 - 0.5 * (x - end); y <= y1 + 0.5 * (x - end); y += 0.02) p.push(x, y, 0);
  face(0, 0, 4, 0); face(0, 3, 4, 3); face(0, 0, 0, 3);
  if (inArm) {
    face(4, 0, 4, 2.15); face(4, 2.15, end, 2.15); face(4, 3, end, 3); face(end, 2.15, end, 3, [0.08, 0.77]);
  } else face(4, 0, 4, 3, [1, 1.9]);
  return Float32Array.from(p);
}

/** 4 x 3 m and 3 x 3 m, both faces of the wall between them scanned. The second room's face can have a gap of 1 m. */
function thickDivider(wallM: number, gap = false): Float32Array {
  const p: number[] = [];
  const x1 = 4 + wallM;
  for (let x = 0; x <= x1 + 3; x += 0.05) if (x <= 4 || x >= x1) for (let y = 0; y <= 3; y += 0.05) p.push(x, y, 0, x, y, 2.5);
  for (let z = 0; z <= 2.5; z += 0.05) {
    for (let x = 0; x <= x1 + 3; x += 0.03) if (x <= 4 || x >= x1) p.push(x, 0, z, x, 3, z);
    for (let y = 0; y <= 3; y += 0.03) { p.push(0, y, z, 4, y, z, x1 + 3, y, z); if (!gap || y < 1 || y > 2) p.push(x1, y, z); }
  }
  return Float32Array.from(p);
}

const size = (r: { readonly sizeM?: readonly [number, number] }): string => r.sizeM?.map((v) => v.toFixed(1)).join(' x ') ?? 'none';

describe('a wall scanned only from the space behind it', () => {
  it.each(['hall open at one end', 'hall seen through a doorway', 'room without a scanned floor', 'closet'] as const)('marks the room in front of a %s', (behind) => {
    const room = extractFloorPlan(roomBeside(behind), { upAxis: 'z' }).rooms[0];
    expect(size(room)).toBe('none');
    expect(room.uncertainDivider).toBe(true);
  });

  it.each([[false, '4.0 x 3.0'], [true, 'none']])('keeps a room with an open door to the ground outside as measured (door in an arm: %s)', (inArm, sides) => {
    const [room, ...others] = extractFloorPlan(roomWithOpenDoor(inArm), { upAxis: 'z' }).rooms;
    expect(others).toEqual([]);
    expect(room.uncertainDivider).toBeUndefined();
    expect(size(room)).toBe(sides);
  });

  it('keeps both rooms beside a 60 cm wall as measured', () => {
    const plan = extractFloorPlan(thickDivider(0.6), { upAxis: 'z' });
    expect(plan.rooms.map(size)).toEqual(['4.0 x 3.0', '3.0 x 3.0']);
    // Each face is its own run, so the sheet counts faces and not the sides that were scanned.
    expect(plan.reasons.join(' ')).toMatch(/\d+ of \d+ wall runs show one face only\./);
  });

  it('marks only the room whose own face has a gap', () => {
    const plan = extractFloorPlan(thickDivider(0.15, true), { upAxis: 'z' });
    expect(plan.rooms.map((r) => [size(r), r.uncertainDivider === true])).toEqual([['4.0 x 3.0', false], ['none', true]]);
  });
});

describe('partly scanned divider', () => {
  it.each([[true, false], [false, true]])('marks the rooms beside an angled wall only when one face was scanned (both faces: %s)', (backFace, marked) => {
    const plan = extractFloorPlan(angledRooms(backFace), { upAxis: 'z' });
    expect(plan.rooms).toHaveLength(2);
    expect(plan.rooms.map((r) => r.uncertainDivider === true)).toEqual([marked, marked]);
  });

  it.each([
    ['open', false, true],
    ['open', true, false],
    ['open, floor not scanned', false, false],
  ] as const)('a room beside a space that is %s (both faces: %s) is marked: %s', (second, backFace, marked) => {
    const [room, ...others] = extractFloorPlan(rooms(backFace, second), { upAxis: 'z' }).rooms;
    expect(others).toEqual([]);
    expect(room.uncertainDivider === true).toBe(marked);
    expect(room.sizeM?.map((v) => v.toFixed(1))).toEqual(marked ? undefined : ['4.0', '3.0']);
  });

  it('keeps dimensions when both faces of the divider are measured', () => {
    const plan = extractFloorPlan(rooms(true), { upAxis: 'z' });
    expect(plan.rooms.map(r => r.sizeM?.map(n => n.toFixed(2)))).toEqual([['4.00', '3.00'], ['3.00', '3.00']]);
    expect(plan.rooms.every(r => !r.uncertainDivider)).toBe(true);
    expect(floorPlanSvg(plan)).toContain('measured between the wall faces');
  });

  it('never measures to the drawn back of a wall and flags the two rooms in both downloads', async () => {
    const positions = rooms(false);
    const floorPlan = extractFloorPlan(positions, { upAxis: 'z' });
    expect(floorPlan.rooms).toHaveLength(2);
    for (const room of floorPlan.rooms) {
      expect(room.sizeM).toBeUndefined();
      expect(room.uncertainDivider).toBe(true);
    }
    const svg = floorPlanSvg(floorPlan);
    expect(svg).toContain('shares a wall with another scanned space');
    expect(svg).not.toContain('measured between the wall faces');
    expect(svg).not.toContain('3.96 × 3.00 m');
    expect(svg).toContain('Rooms total ~');
    const space = spaceMetrics(positions, { upAxis: 'z', spaceKind: 'interior', unitKnown: true });
    for (const unitSystem of ['metric', 'imperial'] as const) {
      const pdf = await buildSpaceReportPdf({ space, floorPlan, name: 'Interior', unitSystem });
      const page = (await extractTextOps(pdf)).map(o => o.text).join(' ');
      expect(page).toContain('Room 1 ~');
      expect(page).toContain('Room 2 ~');
      expect(page).toContain('A room marked ~ shares a wall with another scanned space');
    }
  });
});

it('a report of several levels says why it has no plan', async () => {
  const space = spaceMetrics(rooms(true), { upAxis: 'z', spaceKind: 'interior', unitKnown: true });
  const words = async (planNeedsLevel: boolean) => (await extractTextOps(await buildSpaceReportPdf({ space, floorPlan: null, planNeedsLevel, name: 'House' }))).map((o) => o.text).join(' ');
  expect(await words(true)).toContain('Not drawn: the scan has more than one level.');
  expect(await words(false)).not.toContain('Not drawn');
});
