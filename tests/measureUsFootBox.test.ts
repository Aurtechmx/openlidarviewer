/**
 * A box on a scan in the US survey foot reads its sides and volume in that
 * foot, as a distance on the same scan does. A 7000 x 5000 x 200 US ft box is
 * 7,000,000,000 US ft³. Any other scan reads in the international foot.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeDom } from './support/measurePanelDom';
import { imperialMeasureController } from './helpers/imperialMeasureController';

beforeAll(() => installFakeDom({ ns: true }));

const US_FT = 1200 / 3937;
type C = { _headlineText(m: unknown): string };
const box = (extra: object = {}) => ({
  id: 'b', kind: 'box', points: [[0, 0, 0], [7000, 5000, 200]], ...extra,
});

describe('box readout on a US survey foot scan', () => {
  it('states the sides and the volume in US ft', async () => {
    const text = (await imperialMeasureController<C>(US_FT))._headlineText(box());
    expect(text).toMatch(/^7000\.00 US ft × 5000\.00 US ft × 200\.00 US ft {2}· 7,000,000,000(\.0+)? US ft³$/);
  });
  it('states a clip footprint in US ft', async () => {
    const text = (await imperialMeasureController<C>(US_FT))._headlineText(box({ clipRegion: true }));
    expect(text).toMatch(/^7000\.00 US ft × 5000\.00 US ft {2}· /);
  });
  it('keeps the international foot on an international foot scan', async () => {
    const text = (await imperialMeasureController<C>(0.3048))._headlineText(box());
    expect(text).toMatch(/^7000\.00 ft × 5000\.00 ft × 200\.00 ft /);
    expect(text).not.toContain('US ft');
  });
});
