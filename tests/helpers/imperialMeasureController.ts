/**
 * A MeasureController set to imperial units over a known CRS, for tests that
 * read which foot a figure is printed in. `vertical` sets the height unit when
 * given; `verticalKnown` marks it as declared.
 */
import type { MeasureController as Controller } from '../../src/render/measure/MeasureController';

export interface ImperialControllerOptions {
  readonly vertical?: number;
  readonly verticalKnown?: boolean;
}

export async function imperialMeasureController<T>(
  unitToMetres: number,
  opts: ImperialControllerOptions = {},
): Promise<T> {
  const { MeasureController } = await import('../../src/render/measure/MeasureController');
  const c: Controller = new MeasureController({
    onExit: () => {}, getPickRay: () => null, getPointAt: () => null,
  } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  c.setContext({ worldUp: [0, 0, 1], origin: null });
  c.setCrsKnown(true);
  c.setUnitToMetres(unitToMetres);
  if (opts.vertical !== undefined) c.setVerticalUnitToMetres(opts.vertical);
  if (opts.verticalKnown) c.setVerticalUnitKnown(true);
  c.setUnitSystem('imperial');
  return c as unknown as T;
}
