/**
 * Inspect selection after the coordinate context changes.
 *
 * A picked point is rounded and framed for the CRS and origin in force when
 * it was picked. A CRS override or a switch to another layer must not relabel
 * that stored point under the new frame, so a real change clears the card and
 * asks for a new pick. Re-sending the same context keeps the card.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { InspectTool } from '../src/render/InspectTool';
import { makePointInfo } from '../src/render/pointInfo';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';

import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ ns: true });
});

const projected: ResolvedCrs = {
  kind: 'projected', name: 'WGS 84 / UTM zone 13N', epsg: 32613,
  linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false,
};
const geographic: ResolvedCrs = {
  kind: 'geographic', name: 'WGS 84', epsg: 4326,
  linearUnit: 'metre', linearUnitToMetres: 1, source: 'user-override', confidence: 'high', userConfirmed: true,
};

function picked(): InspectTool {
  const camera = new THREE.PerspectiveCamera();
  camera.updateMatrixWorld(true);
  const tool = new InspectTool(camera, new FakeEl('canvas') as unknown as HTMLCanvasElement, { onExit: vi.fn() });
  tool.setCoordinateContext({ origin: [500000, 4400000, 0], crs: projected });
  tool.setActive(true);
  tool.showPoint(
    makePointInfo({
      layer: 'a.laz', index: 1, local: [10, 20, 30], origin: [500000, 4400000, 0],
      distance: 5, intensity: null, classification: null, rgb: null,
    }),
    new THREE.Vector3(0, 0, -5),
  );
  return tool;
}

function cardHidden(tool: InspectTool): boolean {
  return (tool.card as unknown as FakeEl).classList.contains('olv-hidden');
}

describe('InspectTool coordinate context change', () => {
  it('keeps the card when the same context is sent again', () => {
    const tool = picked();
    expect(cardHidden(tool)).toBe(false);
    tool.setCoordinateContext({ origin: [500000, 4400000, 0], crs: { ...projected } });
    expect(cardHidden(tool)).toBe(false);
    expect(tool.selectionForExport()).not.toBeNull();
  });

  it('leaves every part of the card in place when the same context is sent again', () => {
    // A rebuilt card takes away a heading that is being pressed, and its click.
    const tool = picked();
    const parts = (): unknown[] => [...((tool as unknown as { _cardBody: FakeEl })._cardBody.children)];
    const before = parts();
    expect(before.length).toBeGreaterThan(3);
    tool.setCoordinateContext({ origin: [500000, 4400000, 0], crs: { ...projected } });
    const after = parts();
    expect(after.length).toBe(before.length);
    expect(after.every((part, i) => part === before[i])).toBe(true);
  });

  it('keeps an open section open for the next pick, before its toggle event has come', () => {
    const tool = picked();
    const section = (): FakeEl & { open: boolean } =>
      (tool as unknown as { _cardBody: FakeEl })._cardBody.children.find((c) => (c as FakeEl).className.includes('olv-inspect-local')) as FakeEl & { open: boolean };
    const pickAgain = (): void => tool.showPoint(
      makePointInfo({
        layer: 'a.laz', index: 2, local: [11, 21, 31], origin: [500000, 4400000, 0],
        distance: 5, intensity: null, classification: null, rgb: null,
      }),
      new THREE.Vector3(0, 0, -5),
    );
    const first = section();
    expect(first.open).toBe(false);
    first.open = true; // the browser opens it at the click and sends the event later
    pickAgain();
    expect(section()).not.toBe(first);
    expect(section().open).toBe(true);
    section().open = false;
    pickAgain();
    expect(section().open).toBe(false);
  });

  it('clears the card after a CRS override', () => {
    const tool = picked();
    tool.setCoordinateContext({ origin: [500000, 4400000, 0], crs: geographic });
    expect(cardHidden(tool)).toBe(true);
    expect(tool.selectionForExport()).toBeNull();
  });

  it('clears the card when another layer with another origin becomes active', () => {
    const tool = picked();
    tool.setCoordinateContext({ origin: [600000, 4500000, 0], crs: projected });
    expect(cardHidden(tool)).toBe(true);
    expect(tool.selectionForExport()).toBeNull();
  });
});
