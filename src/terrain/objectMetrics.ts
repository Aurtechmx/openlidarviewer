/**
 * objectMetrics.ts
 *
 * Measurements that make sense for a scanned OBJECT (a phone scan of a chair,
 * a sculpture, a room) rather than a terrain height field:
 *
 *   - oriented bounding box (L × W × H) from PCA — the object's true extent
 *     regardless of how it sits in the scan frame, plus the axis-aligned box
 *     for reference;
 *   - envelope volume (the OBB volume) — an honest bound, NOT a solid volume
 *     (a point cloud has no watertight interior; that needs a mesh);
 *   - a nearest-neighbour spacing estimate (see `medianSpacingM` for its
 *     limits; reports show the areal spacing from density instead);
 *   - angular coverage: the fraction of direction bins around the point set's
 *     centroid that have returns. It describes the SHAPE of the point set, not
 *     how much of the object was captured: a sheet (a terrain tile, a wall, a
 *     floor) fills only the near-equatorial band, so it cannot approach 100%
 *     however completely it was scanned. Reading it as capture completeness
 *     turned a complete tile's 56% into a fabricated occlusion report;
 *   - longest dimension — max(L, W, H) of the OBB, the "how big is it"
 *     headline figure capture apps lead with;
 *   - bounding-box surface area — 2(LW + LH + WH) of the OBB, an APPROXIMATE
 *     bound (the envelope's skin), NOT the object's true mesh surface, which is
 *     not well defined on a raw point cloud and is not fabricated here.
 *
 * Pure data, deterministic, O(sampled). The volume and surface area reported
 * are envelope (bounding-box) figures, never solid / watertight measurements.
 */

export interface BoxDims {
  readonly lengthM: number;
  readonly widthM: number;
  readonly heightM: number;
}

export interface ObjectMetrics {
  readonly pointCount: number;
  /** Oriented (PCA) bounding box, sides sorted long→short. */
  readonly obb: BoxDims;
  /** Axis-aligned bounding box, sides sorted long→short. */
  readonly aabb: BoxDims;
  /** max(L, W, H) of the OBB — the headline "how big is it" dimension. */
  readonly longestDimensionM: number;
  /** OBB volume — an envelope bound, not a solid volume. */
  readonly envelopeVolumeM3: number;
  /** OBB surface area 2(LW+LH+WH) — a bounding-box approximation, not the mesh skin. */
  readonly surfaceAreaM2: number;
  /**
   * Nearest-neighbour spacing estimate: the median nearest-neighbour distance
   * of a strided probe, scaled by √(P/N). The scaling assumes the points lie
   * like a random sample on one surface, so on a regularly scanned or layered
   * cloud it reads well below the true median nearest-neighbour distance
   * (12.0 cm against 20.6 cm on a multi-return airborne tile). The panel and
   * the report show the areal spacing from density instead.
   */
  readonly medianSpacingM: number;
  /**
   * 0..100. Share of the 24x12 direction bins around the centroid with
   * returns. ANGULAR COVERAGE, not capture completeness: the ceiling is set by
   * the point set's shape, so a sheet-like scan reads low with nothing missing.
   * The name is kept for compatibility; every label reads "angular coverage".
   */
  readonly completenessPct: number;
}

/**
 * The row labels and per-row qualifiers the on-screen panel and the report PDF
 * BOTH print, so the two surfaces state the same thing about the same number.
 * They lived only in ObjectPanel, so the export shipped a bare envelope volume
 * and a bare bounding surface area with nothing saying what either one is.
 */
export const ANGULAR_COVERAGE_LABEL = 'Angular coverage';

/** What the coverage ratio measures, and why a low value is not a defect. */
export const ANGULAR_COVERAGE_HINT =
  'Share of the direction bins around the point set’s centroid that have ' +
  'returns. It follows the shape of the scan: a flat or sheet-like surface fills ' +
  'only part of the sphere however completely it was captured.';

/**
 * Angular coverage counts bins hit, so a strided subset loses directions with
 * few returns and reads lower than every loaded point would. Printed whenever
 * the object report measures a subset of the loaded points.
 */
export const ANGULAR_SUBSET_CAVEAT =
  'Angular coverage is counted on the same subset and can read much lower than on every loaded point: ' +
  'directions with few returns drop out of a thinned sample.';

/** Kept verbatim from the panel: the envelope volume is not a solid volume. */
/**
 * The oriented box is fitted by PCA, which on a broadly flat or symmetric point
 * set drifts toward the footprint diagonal: on a square survey tile its longest
 * side reads about a quarter over the tile's true extent while its shortest
 * reads under. spaceMetrics abandoned this estimator for its own dimensions for
 * that reason; the object path still uses it, so the figure is labelled
 * unvalidated rather than presented as a measurement.
 */
export const OBJECT_ORIENTED_UNVALIDATED_HINT =
  'Longest side of the oriented box, the headline size figure. The box is fitted '
  + 'by principal axes, which drift toward the diagonal on flat or symmetric point '
  + 'sets, so treat this as an unvalidated estimate rather than a measured extent.';

export const OBJECT_ENVELOPE_VOLUME_HINT =
  'Bounding envelope: not a solid volume. A point cloud has no watertight interior.';

/** Kept verbatim from the panel: the surface area is the envelope's skin. */
export const OBJECT_SURFACE_AREA_HINT =
  'Bounding-box surface area (approximate): the envelope’s skin, not the ' +
  'object’s true (mesh) surface.';

export interface ObjectMetricsParams {
  /** Max points sampled for bounds / PCA. Default 60000. */
  readonly maxSamples?: number;
  /** Points sampled for the O(n²) spacing / angular-coverage passes. Default 2000. */
  readonly probeSamples?: number;
  /**
   * Honest source/resident point count when `positions` is itself already a
   * strided gather of a larger scan. Feeds the spacing correction below so the
   * reported resolution describes the SCAN, not the gather. Defaults to the
   * point count of `positions`.
   */
  readonly sourcePointCount?: number;
}

/** Jacobi eigen-decomposition of a symmetric 3×3 — returns column eigenvectors. */
function jacobiEigen3(a: number[][]): number[][] {
  const m = a.map((r) => r.slice());
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let iter = 0; iter < 64; iter++) {
    let p = 0, q = 1, max = Math.abs(m[0][1]);
    if (Math.abs(m[0][2]) > max) { max = Math.abs(m[0][2]); p = 0; q = 2; }
    if (Math.abs(m[1][2]) > max) { max = Math.abs(m[1][2]); p = 1; q = 2; }
    // Relative to the matrix's own scale, as in symEig3: an absolute floor
    // skipped the rotation entirely for a small object's covariance.
    const scale = Math.abs(m[0][0]) + Math.abs(m[1][1]) + Math.abs(m[2][2]);
    if (max === 0 || max <= 1e-15 * scale) break;
    const phi = 0.5 * Math.atan2(2 * m[p][q], m[q][q] - m[p][p]);
    const c = Math.cos(phi), s = Math.sin(phi);
    for (let k = 0; k < 3; k++) {
      const mkp = m[k][p], mkq = m[k][q];
      m[k][p] = c * mkp - s * mkq;
      m[k][q] = s * mkp + c * mkq;
    }
    for (let k = 0; k < 3; k++) {
      const mpk = m[p][k], mqk = m[q][k];
      m[p][k] = c * mpk - s * mqk;
      m[q][k] = s * mpk + c * mqk;
    }
    for (let k = 0; k < 3; k++) {
      const vkp = v[k][p], vkq = v[k][q];
      v[k][p] = c * vkp - s * vkq;
      v[k][q] = s * vkp + c * vkq;
    }
  }
  // Columns of v are the eigenvectors.
  return [
    [v[0][0], v[1][0], v[2][0]],
    [v[0][1], v[1][1], v[2][1]],
    [v[0][2], v[1][2], v[2][2]],
  ];
}

const sortedBox = (a: number, b: number, c: number): BoxDims => {
  const s = [a, b, c].sort((x, y) => y - x);
  return { lengthM: s[0], widthM: s[1], heightM: s[2] };
};

/**
 * Median nearest-neighbour distance of a probe set, brute force. The shared
 * core of the two spacing estimators below: each supplies its own probe
 * arrays (their sampling and finite-filtering differ, deliberately) and its
 * own √(P/N) correction, so extracting more than this loop would change one
 * caller's numbers. Returns 0 for an empty probe.
 */
function medianNnDistance(px: number[], py: number[], pz: number[]): number {
  const P = px.length;
  const nnDist: number[] = [];
  for (let i = 0; i < P; i++) {
    let best = Infinity;
    for (let j = 0; j < P; j++) {
      if (j === i) continue;
      const dx = px[i] - px[j], dy = py[i] - py[j], dz = pz[i] - pz[j];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < best) best = d2;
    }
    if (Number.isFinite(best)) nnDist.push(Math.sqrt(best));
  }
  nnDist.sort((a, b) => a - b);
  return nnDist.length ? nnDist[Math.floor(nnDist.length / 2)] : 0;
}

/**
 * The median nearest-neighbour spacing probe on its own, for callers that need
 * the scan's effective resolution and nothing else (the QA cloud-quality
 * signal). Same estimator {@link objectMetrics} embeds: a strided probe
 * subsample, brute-force nearest neighbour, the median, then the √(P/N)
 * density correction when `positions` is itself a uniform sample of a larger
 * scan (pass that scan's count as `sourcePointCount`). Returns the spacing in
 * the units of `positions`, or 0 when it cannot be measured. Deterministic and
 * O(probe²), independent of the cloud size.
 */
export function medianNeighbourSpacing(
  positions: Float32Array | ReadonlyArray<number>,
  params: Pick<ObjectMetricsParams, 'probeSamples' | 'sourcePointCount'> = {},
): number {
  const n = Math.floor(positions.length / 3);
  if (n < 4) return 0;
  const probeN = Math.min(n, Math.max(50, Math.floor(params.probeSamples ?? 2000)));
  const stride = Math.max(1, Math.floor(n / probeN));
  const px: number[] = [], py: number[] = [], pz: number[] = [];
  for (let i = 0; i < n; i += stride) {
    const b = i * 3;
    const x = positions[b], y = positions[b + 1], z = positions[b + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    px.push(x); py.push(y); pz.push(z);
  }
  const P = px.length;
  if (P < 2) return 0;
  const probeSpacing = medianNnDistance(px, py, pz);
  // The probe measures P points of a scan of N; for a uniform sample of a 2-D
  // manifold spacing scales as 1/√density, so the scan's spacing is the
  // probe's × √(P/N). Same correction as objectMetrics above.
  const fullCount = Math.max(
    n,
    Number.isFinite(params.sourcePointCount) && (params.sourcePointCount as number) > 0
      ? Math.floor(params.sourcePointCount as number)
      : 0,
  );
  return fullCount > P ? probeSpacing * Math.sqrt(P / fullCount) : probeSpacing;
}

export function objectMetrics(
  positions: Float32Array | ReadonlyArray<number>,
  params: ObjectMetricsParams = {},
): ObjectMetrics {
  const n = Math.floor(positions.length / 3);
  const empty: ObjectMetrics = {
    pointCount: n,
    obb: { lengthM: 0, widthM: 0, heightM: 0 },
    aabb: { lengthM: 0, widthM: 0, heightM: 0 },
    longestDimensionM: 0,
    envelopeVolumeM3: 0,
    surfaceAreaM2: 0,
    medianSpacingM: 0,
    completenessPct: 0,
  };
  if (n < 4) return empty;

  const maxSamples = Math.max(100, Math.floor(params.maxSamples ?? 60000));
  const stride = Math.max(1, Math.floor(n / maxSamples));
  const sx: number[] = [], sy: number[] = [], sz: number[] = [];
  let cx = 0, cy = 0, cz = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < n; i += stride) {
    const b = i * 3;
    const x = positions[b], y = positions[b + 1], z = positions[b + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    sx.push(x); sy.push(y); sz.push(z);
    cx += x; cy += y; cz += z;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const m = sx.length;
  if (m < 4) return empty;
  cx /= m; cy /= m; cz /= m;

  // ── PCA covariance → principal axes → OBB extents ──
  let xx = 0, yy = 0, zz = 0, xy = 0, xz = 0, yz = 0;
  for (let i = 0; i < m; i++) {
    const dx = sx[i] - cx, dy = sy[i] - cy, dz = sz[i] - cz;
    xx += dx * dx; yy += dy * dy; zz += dz * dz;
    xy += dx * dy; xz += dx * dz; yz += dy * dz;
  }
  const cov = [
    [xx / m, xy / m, xz / m],
    [xy / m, yy / m, yz / m],
    [xz / m, yz / m, zz / m],
  ];
  const axes = jacobiEigen3(cov);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m; i++) {
    const dx = sx[i] - cx, dy = sy[i] - cy, dz = sz[i] - cz;
    for (let a = 0; a < 3; a++) {
      const proj = dx * axes[a][0] + dy * axes[a][1] + dz * axes[a][2];
      if (proj < lo[a]) lo[a] = proj;
      if (proj > hi[a]) hi[a] = proj;
    }
  }
  const obb = sortedBox(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const aabb = sortedBox(maxX - minX, maxY - minY, maxZ - minZ);

  // ── median nearest-neighbour spacing (probe subsample, brute force) ──
  const probeN = Math.min(m, Math.max(50, Math.floor(params.probeSamples ?? 2000)));
  const pStride = Math.max(1, Math.floor(m / probeN));
  const px: number[] = [], py: number[] = [], pz: number[] = [];
  for (let i = 0; i < m; i += pStride) { px.push(sx[i]); py.push(sy[i]); pz.push(sz[i]); }
  const P = px.length;
  const probeSpacingM = medianNnDistance(px, py, pz);
  // The probe measures the spacing of P points; the SCAN has N (≥ P) points
  // over the same surface. For uniform sampling of a 2-D manifold (what a
  // scanned surface is) spacing scales as 1/√density, so the scan's spacing is
  // the probe's × √(P/N). Without this the figure was inflated ~√(N/P) — e.g.
  // ~5.5× on a 60 k gather probed at 2 000. N is
  // the caller-supplied source count when the gather is itself a stride.
  const fullCount = Math.max(
    n,
    Number.isFinite(params.sourcePointCount) && (params.sourcePointCount as number) > 0
      ? Math.floor(params.sourcePointCount as number)
      : 0,
  );
  const medianSpacingM =
    P > 0 && fullCount > P ? probeSpacingM * Math.sqrt(P / fullCount) : probeSpacingM;

  // ── angular coverage: share of direction bins (from centroid) hit ──
  // A shape statistic. A sheet occupies the near-equatorial band only, so its
  // ceiling is well under 100% with nothing missing from the capture.
  const LON = 24, LAT = 12;
  const bins = new Uint8Array(LON * LAT);
  for (let i = 0; i < m; i++) {
    const dx = sx[i] - cx, dy = sy[i] - cy, dz = sz[i] - cz;
    const r = Math.hypot(dx, dy, dz);
    if (r < 1e-9) continue;
    const lon = (Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI); // 0..1
    const lat = Math.acos(Math.max(-1, Math.min(1, dz / r))) / Math.PI; // 0..1
    let lo2 = Math.floor(lon * LON); if (lo2 >= LON) lo2 = LON - 1;
    let la2 = Math.floor(lat * LAT); if (la2 >= LAT) la2 = LAT - 1;
    bins[la2 * LON + lo2] = 1;
  }
  let hit = 0;
  for (const bin of bins) if (bin) hit++;
  const completenessPct = (100 * hit) / (LON * LAT);

  const { lengthM: L, widthM: W, heightM: H } = obb;
  return {
    pointCount: n,
    obb,
    aabb,
    longestDimensionM: Math.max(L, W, H),
    envelopeVolumeM3: L * W * H,
    surfaceAreaM2: 2 * (L * W + L * H + W * H),
    medianSpacingM,
    completenessPct,
  };
}
