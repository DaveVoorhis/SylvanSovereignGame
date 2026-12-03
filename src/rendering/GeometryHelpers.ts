import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SeededRandom } from '@core/SeededRandom';

/**
 * Applies uniform or position/normal-driven vertex colors to a BufferGeometry.
 */
export function paintVertexColors(
  geo: THREE.BufferGeometry,
  colorOrFn:
    | number
    | THREE.Color
    | ((x: number, y: number, z: number, nx: number, ny: number, nz: number, out: THREE.Color) => void),
): THREE.BufferGeometry {
  if (!geo.attributes.normal) {
    geo.computeVertexNormals();
  }
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const norm = geo.attributes.normal as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();

  if (typeof colorOrFn === 'number') {
    c.setHex(colorOrFn);
    for (let i = 0; i < pos.count; i++) {
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
  } else if (colorOrFn instanceof THREE.Color) {
    for (let i = 0; i < pos.count; i++) {
      colors[i * 3] = colorOrFn.r;
      colors[i * 3 + 1] = colorOrFn.g;
      colors[i * 3 + 2] = colorOrFn.b;
    }
  } else {
    for (let i = 0; i < pos.count; i++) {
      colorOrFn(
        pos.getX(i),
        pos.getY(i),
        pos.getZ(i),
        norm.getX(i),
        norm.getY(i),
        norm.getZ(i),
        c,
      );
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

/**
 * Normalizes attributes (indexed, position, normal, uv, optional color) and
 * merges an array of geometries into one indexed BufferGeometry, disposing sources.
 * Preserving indices cuts vertex-buffer size and vertex-shader invocations ~2.5-4x
 * with bit-identical triangle geometry.
 */
export function mergePartGeometries(
  parts: THREE.BufferGeometry[],
  withColors = false,
  extraAttributes: readonly string[] = [],
): THREE.BufferGeometry {
  const normalized: THREE.BufferGeometry[] = [];
  const extraSet = extraAttributes.length > 0 ? new Set(extraAttributes) : null;

  for (const src of parts) {
    const g = src;
    if (!g.attributes.normal) {
      g.computeVertexNormals();
    }
    const count = g.attributes.position.count;
    if (!g.index) {
      const idxArr = count <= 65535 ? new Uint16Array(count) : new Uint32Array(count);
      for (let i = 0; i < count; i++) {
        idxArr[i] = i;
      }
      g.setIndex(new THREE.BufferAttribute(idxArr, 1));
    }
    if (!g.attributes.uv) {
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    if (withColors && !g.attributes.color) {
      const ones = new Float32Array(count * 3);
      ones.fill(1);
      g.setAttribute('color', new THREE.BufferAttribute(ones, 3));
    }
    // Strip any stray attributes so mergeGeometries never fails
    for (const key of Object.keys(g.attributes)) {
      if (
        key !== 'position' &&
        key !== 'normal' &&
        key !== 'uv' &&
        (!withColors || key !== 'color') &&
        !(extraSet && extraSet.has(key))
      ) {
        g.deleteAttribute(key);
      }
    }
    normalized.push(g);
  }

  const merged = mergeGeometries(normalized, false);
  for (const g of normalized) {
    g.dispose();
  }
  if (!merged) {
    throw new Error('Failed to merge procedural geometries');
  }
  return merged;
}

/**
 * Generates a smooth variable-radius organic tube along any 3D curve.
 * Ideal for fluffy curled tails, gnarled branches, fern stems, and whimsical hats.
 */
export function createTaperedTubeGeo(
  curve: THREE.Curve<THREE.Vector3>,
  tubularSegments: number,
  radialSegments: number,
  radiusAtT: (t: number, angle: number) => number,
  capEnds = true,
): THREE.BufferGeometry {
  const frames = curve.computeFrenetFrames(tubularSegments, false);
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const pt = new THREE.Vector3();
  const vertex = new THREE.Vector3();

  for (let i = 0; i <= tubularSegments; i++) {
    const t = i / tubularSegments;
    curve.getPointAt(t, pt);
    const N = frames.normals[i];
    const B = frames.binormals[i];

    for (let j = 0; j <= radialSegments; j++) {
      const u = j / radialSegments;
      const angle = u * Math.PI * 2;
      const r = Math.max(0.001, radiusAtT(t, angle));
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);

      vertex.x = pt.x + r * (cos * N.x + sin * B.x);
      vertex.y = pt.y + r * (cos * N.y + sin * B.y);
      vertex.z = pt.z + r * (cos * N.z + sin * B.z);

      positions.push(vertex.x, vertex.y, vertex.z);
      uvs.push(u, t);
    }
  }

  const stride = radialSegments + 1;
  for (let i = 0; i < tubularSegments; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * stride + j;
      const b = (i + 1) * stride + j;
      const c = (i + 1) * stride + (j + 1);
      const d = i * stride + (j + 1);
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  if (capEnds) {
    // Start cap
    const startPt = curve.getPointAt(0);
    const startCenter = positions.length / 3;
    positions.push(startPt.x, startPt.y, startPt.z);
    uvs.push(0.5, 0);
    for (let j = 0; j < radialSegments; j++) {
      indices.push(startCenter, j + 1, j);
    }

    // End cap
    const endPt = curve.getPointAt(1);
    const endCenter = positions.length / 3;
    positions.push(endPt.x, endPt.y, endPt.z);
    uvs.push(0.5, 1);
    const ringOffset = tubularSegments * stride;
    for (let j = 0; j < radialSegments; j++) {
      indices.push(endCenter, ringOffset + j, ringOffset + j + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Creates a smooth, organically sculpted puff / canopy / rock volume with soft
 * multi-frequency bumps and optional sunlit-to-shaded vertical vertex colors.
 */
export function createOrganicPuffGeo(
  radius: number,
  detail = 3,
  wobbleAmp = 0.14,
  seed = 1.0,
  bottomColorHex?: number,
  topColorHex?: number,
): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(radius, detail);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();

  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const dir = v.clone().normalize();
    const n1 = Math.sin(dir.x * 3.1 + seed) * Math.cos(dir.y * 2.7 - seed * 0.7) * Math.sin(dir.z * 3.3 + seed * 1.3);
    const n2 = Math.sin(dir.x * 6.4 - dir.z * 5.2 + seed * 2.1) * Math.cos(dir.y * 5.8 + seed);
    const disp = 1 + n1 * wobbleAmp + n2 * (wobbleAmp * 0.38);
    v.multiplyScalar(disp);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();

  if (bottomColorHex !== undefined && topColorHex !== undefined) {
    const bot = new THREE.Color(bottomColorHex);
    const top = new THREE.Color(topColorHex);
    paintVertexColors(geo, (_x, y, _z, _nx, ny, _nz, out) => {
      const h = THREE.MathUtils.clamp((y / radius) * 0.5 + 0.5, 0, 1);
      const lift = THREE.MathUtils.clamp(h * 0.65 + (ny * 0.5 + 0.5) * 0.35, 0, 1);
      out.copy(bot).lerp(top, lift);
    });
  }

  return geo;
}

/**
 * Deterministic pseudo-random helper for organic botanical branch & leaf placement.
 */
function detRand(i: number, salt: number): number {
  const x = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

/**
 * Creates a gently cupped 2x2 subdivided leaf-spray quad so foliage cards never
 * read as flat cardboard planes from oblique or ground-level POV angles.
 */
function createCuppedLeafCard(width: number, height: number, cupDepth = 0.24): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(width, height, 2, 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const r2 = (x / (width * 0.5)) ** 2 + (y / (height * 0.5)) ** 2;
    pos.setZ(i, -r2 * cupDepth);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Stamps each vertex of a deciduous leaf-spray card with its local card pivot (`aCardCenter`)
 * and deterministic seasonal phenology metadata (`aLeafOrder = vec2(shedOrder, colorSeed)`),
 * enabling per-cluster GPU leaf browning, shedding, shadow thinning, and spring bud sprouting.
 */
function attachLeafCardAttributes(
  card: THREE.BufferGeometry,
  cx: number,
  cy: number,
  cz: number,
  order: number,
  seed: number,
): void {
  const count = card.attributes.position.count;
  const centers = new Float32Array(count * 3);
  const orders = new Float32Array(count * 2);
  const clampedOrder = THREE.MathUtils.clamp(order, 0, 1);
  const clampedSeed = THREE.MathUtils.clamp(seed, 0, 1);
  for (let i = 0; i < count; i++) {
    centers[i * 3] = cx;
    centers[i * 3 + 1] = cy;
    centers[i * 3 + 2] = cz;
    orders[i * 2] = clampedOrder;
    orders[i * 2 + 1] = clampedSeed;
  }
  card.setAttribute('aCardCenter', new THREE.BufferAttribute(centers, 3));
  card.setAttribute('aLeafOrder', new THREE.BufferAttribute(orders, 2));
}

/**
 * Blends vertex normals on a multi-card foliage canopy toward the outward radial
 * crown direction + upward sky lift, and applies deep inner-to-sunlit outer AO colors.
 */
function shadeBotanicalCanopy(
  geo: THREE.BufferGeometry,
  centerY: number,
  crownRadius: number,
  crownHeight: number,
  radialBlend = 0.78,
): THREE.BufferGeometry {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const norm = geo.attributes.normal as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);

  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const radial = new THREE.Vector3();
  const innerCol = new THREE.Color(0x414e3a);
  const midCol = new THREE.Color(0xb8c4aa);
  const tipCol = new THREE.Color(0xf6f8f2);
  const c = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(norm, i);

    radial.set(
      v.x / Math.max(0.2, crownRadius),
      (v.y - centerY) / Math.max(0.2, crownHeight) + 0.24,
      v.z / Math.max(0.2, crownRadius),
    );
    const distNorm = THREE.MathUtils.clamp(radial.length(), 0, 1.35);
    radial.normalize();

    n.lerp(radial, radialBlend).normalize();
    norm.setXYZ(i, n.x, n.y, n.z);

    const heightFactor = THREE.MathUtils.clamp((v.y - (centerY - crownHeight)) / (crownHeight * 2), 0, 1);
    const ao = THREE.MathUtils.clamp(distNorm * 0.58 + heightFactor * 0.48, 0, 1);
    if (ao < 0.5) {
      c.copy(innerCol).lerp(midCol, ao * 2);
    } else {
      c.copy(midCol).lerp(tipCol, (ao - 0.5) * 2);
    }
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }

  norm.needsUpdate = true;
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

/**
 * Realistic sculpted ancient oak trunk with flared buttress roots, organic furrowed
 * stem, 5 primary limbs, and 10 forked secondary boughs extending into the leaf canopy.
 */
export function createGnarledOakTrunkGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Gently curving main trunk with strong natural buttress root flare
  const trunkCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.3, 0),
    new THREE.Vector3(0.08, 1.25, -0.06),
    new THREE.Vector3(-0.09, 2.8, 0.09),
    new THREE.Vector3(0.04, 4.35, -0.04),
    new THREE.Vector3(0.0, 5.4, 0.02),
  ]);
  const mainTrunk = createTaperedTubeGeo(
    trunkCurve,
    16,
    12,
    (t, angle) => {
      const baseRadius = THREE.MathUtils.lerp(0.6, 0.18, Math.pow(t, 0.75));
      const rootFlare = Math.pow(Math.max(0, 1 - t * 3.3), 2.2) * (0.38 + 0.18 * Math.sin(angle * 5));
      const barkRib = Math.sin(angle * 7 + t * 5) * 0.024;
      return baseRadius + rootFlare + barkRib;
    },
    true,
  );
  parts.push(mainTrunk);

  // Deep flared rootstock taproot so oaks remain firmly rooted on steep hills and cliffs
  const rootstockCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.48, 0),
    new THREE.Vector3(0, -0.35, 0),
    new THREE.Vector3(0, -1.4, 0),
    new THREE.Vector3(0, -2.45, 0),
  ]);
  parts.push(
    createTaperedTubeGeo(
      rootstockCurve,
      8,
      10,
      (t, angle) => {
        const baseR = t < 0.35 ? THREE.MathUtils.lerp(0.72, 0.88, t / 0.35) : THREE.MathUtils.lerp(0.88, 0.58, (t - 0.35) / 0.65);
        const lobe = (1 - t * 0.45) * 0.16 * Math.sin(angle * 5);
        return baseR + lobe;
      },
      true,
    ),
  );

  // 5 organic buttress roots arching across the forest floor and plunging deep into hillsides
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.28;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const rootCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(ca * 0.3, 0.82, sa * 0.3),
      new THREE.Vector3(ca * 0.84, 0.18, sa * 0.84),
      new THREE.Vector3(ca * 1.32, -0.42, sa * 1.32),
      new THREE.Vector3(ca * 1.54, -1.35, sa * 1.54),
      new THREE.Vector3(ca * 1.64, -2.25, sa * 1.64),
    ]);
    parts.push(
      createTaperedTubeGeo(rootCurve, 10, 7, (t) => THREE.MathUtils.lerp(0.26, 0.06, Math.pow(t, 0.85)), true),
    );

    // Alternating steep anchor root between primary buttresses for gap-free downhill support
    const sa2 = Math.sin(a + Math.PI / 5);
    const ca2 = Math.cos(a + Math.PI / 5);
    const anchorCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(ca2 * 0.42, 0.36, sa2 * 0.42),
      new THREE.Vector3(ca2 * 0.86, -0.58, sa2 * 0.86),
      new THREE.Vector3(ca2 * 1.06, -2.15, sa2 * 1.06),
    ]);
    parts.push(
      createTaperedTubeGeo(anchorCurve, 6, 6, (t) => THREE.MathUtils.lerp(0.18, 0.05, t), true),
    );
  }

  // 5 spreading primary limbs + forked secondary boughs visible inside the airy crown
  const limbs: { startY: number; angle: number; reach: number; endY: number; r0: number }[] = [
    { startY: 3.1, angle: 0.4, reach: 2.35, endY: 5.05, r0: 0.22 },
    { startY: 3.35, angle: 1.72, reach: 2.15, endY: 5.35, r0: 0.21 },
    { startY: 3.5, angle: 2.95, reach: 2.45, endY: 5.15, r0: 0.22 },
    { startY: 3.75, angle: 4.2, reach: 2.05, endY: 5.65, r0: 0.19 },
    { startY: 4.1, angle: 5.45, reach: 1.85, endY: 6.05, r0: 0.18 },
  ];

  for (let i = 0; i < limbs.length; i++) {
    const l = limbs[i];
    const ca = Math.cos(l.angle);
    const sa = Math.sin(l.angle);
    const midX = ca * l.reach * 0.54;
    const midY = THREE.MathUtils.lerp(l.startY, l.endY, 0.56) + 0.15;
    const midZ = sa * l.reach * 0.54;
    const endX = ca * l.reach;
    const endZ = sa * l.reach;

    const bCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, l.startY, 0),
      new THREE.Vector3(midX, midY, midZ),
      new THREE.Vector3(endX, l.endY, endZ),
    ]);
    parts.push(createTaperedTubeGeo(bCurve, 8, 7, (t) => THREE.MathUtils.lerp(l.r0, 0.055, t), true));

    // Forked secondary boughs splitting upward & outward + delicate winter twig tips
    for (const side of [-1, 1]) {
      const subA = l.angle + side * 0.58;
      const subLen = l.reach * 0.55;
      const subEndX = midX + Math.cos(subA) * subLen;
      const subEndY = l.endY + 0.58 + (side > 0 ? 0.25 : -0.15);
      const subEndZ = midZ + Math.sin(subA) * subLen;
      const subCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(midX, midY, midZ),
        new THREE.Vector3(
          midX + Math.cos(subA) * subLen * 0.55,
          midY + 0.55,
          midZ + Math.sin(subA) * subLen * 0.55,
        ),
        new THREE.Vector3(subEndX, subEndY, subEndZ),
      ]);
      parts.push(
        createTaperedTubeGeo(subCurve, 5, 5, (t) => THREE.MathUtils.lerp(l.r0 * 0.52, 0.03, t), true),
      );

      // Fine tertiary twig reaching into the outer leaf lobe (gives bare winter oaks organic tracery)
      const twigA = subA + side * 0.42;
      const twigLen = 0.72 + (i % 3) * 0.14;
      const twigCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(subEndX, subEndY, subEndZ),
        new THREE.Vector3(
          subEndX + Math.cos(twigA) * twigLen * 0.55,
          subEndY + 0.24,
          subEndZ + Math.sin(twigA) * twigLen * 0.55,
        ),
        new THREE.Vector3(
          subEndX + Math.cos(twigA) * twigLen,
          subEndY + 0.42,
          subEndZ + Math.sin(twigA) * twigLen,
        ),
      ]);
      parts.push(createTaperedTubeGeo(twigCurve, 4, 4, (t) => THREE.MathUtils.lerp(0.032, 0.011, t), true));
    }

    // Forked terminal twig pair extending from each primary limb tip
    for (const tipSide of [-1, 1]) {
      const tipA = l.angle + tipSide * 0.46;
      const tipLen = 0.68 + (i % 2) * 0.16;
      const tipCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(endX, l.endY, endZ),
        new THREE.Vector3(
          endX + Math.cos(tipA) * tipLen,
          l.endY + 0.36 + (tipSide > 0 ? 0.16 : -0.06),
          endZ + Math.sin(tipA) * tipLen,
        ),
      ]);
      parts.push(createTaperedTubeGeo(tipCurve, 3, 4, (t) => THREE.MathUtils.lerp(0.044, 0.013, t), true));
    }
  }

  // 3 ascending central crown leader boughs reaching into the oak's upper dome for winter silhouettes
  for (let c = 0; c < 3; c++) {
    const ca = c * ((Math.PI * 2) / 3) + 0.65;
    const startY = 4.65 + c * 0.22;
    const reach = 1.05 + (c % 2) * 0.28;
    const endY = 6.75 + (c === 1 ? 0.35 : 0.0);
    const cCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, startY, 0),
      new THREE.Vector3(Math.cos(ca) * reach * 0.55, THREE.MathUtils.lerp(startY, endY, 0.58), Math.sin(ca) * reach * 0.55),
      new THREE.Vector3(Math.cos(ca) * reach, endY, Math.sin(ca) * reach),
    ]);
    parts.push(createTaperedTubeGeo(cCurve, 6, 5, (t) => THREE.MathUtils.lerp(0.11, 0.022, t), true));

    for (const side of [-1, 1]) {
      const sa = ca + side * 0.62;
      const sCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(Math.cos(ca) * reach * 0.62, THREE.MathUtils.lerp(startY, endY, 0.65), Math.sin(ca) * reach * 0.62),
        new THREE.Vector3(
          Math.cos(ca) * reach * 0.62 + Math.cos(sa) * 0.72,
          endY + 0.22,
          Math.sin(ca) * reach * 0.62 + Math.sin(sa) * 0.72,
        ),
      ]);
      parts.push(createTaperedTubeGeo(sCurve, 3, 4, (t) => THREE.MathUtils.lerp(0.042, 0.012, t), true));
    }
  }

  return mergePartGeometries(parts, false);
}

/**
 * Volumetric botanical ancient oak canopy built from layered, cupped 3D leaf-spray cards
 * clustered around the branching limb lobes with radial canopy normals & AO shading.
 */
export function createOakCanopyGeo(): THREE.BufferGeometry {
  const cards: THREE.BufferGeometry[] = [];

  // Organic crown lobe centers aligned with oak limbs + summit dome
  const lobes: [number, number, number, number][] = [
    [0, 6.25, 0, 1.55],
    [1.85, 5.15, 0.78, 1.38],
    [-0.35, 5.45, 1.75, 1.32],
    [-1.95, 5.25, 0.35, 1.4],
    [-0.95, 5.65, -1.65, 1.32],
    [1.15, 5.9, -1.35, 1.28],
    [0.15, 4.95, 0.1, 1.15],
  ];

  let idx = 0;
  for (let l = 0; l < lobes.length; l++) {
    const [lx, ly, lz, lr] = lobes[l];
    const cardsInLobe = l === 0 ? 12 : 9;

    for (let j = 0; j < cardsInLobe; j++) {
      idx++;
      const phi = Math.acos(1 - 2 * ((j + 0.5) / cardsInLobe));
      const theta = Math.PI * (1 + Math.sqrt(5)) * j + l * 1.7;
      const rad = lr * (0.42 + detRand(idx, 1) * 0.62);

      const cx = lx + Math.sin(phi) * Math.cos(theta) * rad;
      const cy = ly + Math.cos(phi) * rad * 0.76;
      const cz = lz + Math.sin(phi) * Math.sin(theta) * rad;

      const cardSize = 1.65 + detRand(idx, 2) * 0.72;
      const card = createCuppedLeafCard(cardSize, cardSize * (0.88 + detRand(idx, 3) * 0.22), 0.28);

      // Orient card outward with organic tumble so branches have rich 3D volume from every angle
      const outDir = new THREE.Vector3(cx, (cy - 5.2) * 1.2 + 0.4, cz).normalize();
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), outDir);
      const spin = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(
          (detRand(idx, 4) - 0.5) * 0.9,
          (detRand(idx, 5) - 0.5) * 0.9,
          detRand(idx, 6) * Math.PI * 2,
        ),
      );
      quat.multiply(spin);
      card.applyQuaternion(quat);
      card.translate(cx, cy, cz);
      // Outer & upper crown cards shed slightly earlier in autumn; organic jitter breaks uniformity
      const heightBias = THREE.MathUtils.clamp((cy - 3.6) / 4.2, 0, 1);
      const radialBias = THREE.MathUtils.clamp(Math.hypot(cx, cz) / 3.4, 0, 1);
      const shedOrder = heightBias * 0.32 + radialBias * 0.24 + detRand(idx, 7) * 0.44;
      attachLeafCardAttributes(card, cx, cy, cz, shedOrder, detRand(idx, 8));
      cards.push(card);
    }
  }

  const merged = mergePartGeometries(cards, false, ['aCardCenter', 'aLeafOrder']);
  return shadeBotanicalCanopy(merged, 5.55, 3.25, 2.25, 0.8);
}

export const PINE_VARIANT_COUNT = 5;
export const HORIZON_PINE_VARIANT_COUNT = 3;

interface PineArchetype {
  readonly seed: number;
  readonly height: number;
  readonly crownStart: number;
  readonly crownEnd: number;
  readonly baseRadius: number;
  readonly leanX: number;
  readonly leanZ: number;
  readonly trunkWhorls: number;
  readonly canopyWhorls: number;
  readonly baseBoughLen: number;
  readonly topBoughLen: number;
  readonly baseBoughWidth: number;
  readonly topBoughWidth: number;
  readonly boughCurvePow: number;
  readonly pitchBase: number;
  readonly pitchTop: number;
  readonly skipRate: number;
  readonly windBias: number; // >0 stretches boughs toward +X (flagged ridge pine)
  readonly spireHeight: number; // 0 = broad flat/rounded Scots pine crown
  readonly bareStubs: boolean; // dead lower stubs on tall bare-trunk mature pines
}

const PINE_ARCHETYPES: readonly PineArchetype[] = [
  // 0: Irregular Woodland Norway Spruce (asymmetric gaps, organic drooping boughs)
  {
    seed: 11,
    height: 9.0,
    crownStart: 2.35,
    crownEnd: 8.55,
    baseRadius: 0.42,
    leanX: 0.08,
    leanZ: -0.05,
    trunkWhorls: 6,
    canopyWhorls: 8,
    baseBoughLen: 2.65,
    topBoughLen: 0.65,
    baseBoughWidth: 1.72,
    topBoughWidth: 0.68,
    boughCurvePow: 0.88,
    pitchBase: 0.34,
    pitchTop: -0.34,
    skipRate: 0.16,
    windBias: 0.06,
    spireHeight: 1.35,
    bareStubs: false,
  },
  // 1: Tall Mature Scots / Ponderosa Pine (high bare reddish trunk + broad irregular umbrella crown)
  {
    seed: 29,
    height: 10.4,
    crownStart: 5.05,
    crownEnd: 9.95,
    baseRadius: 0.46,
    leanX: -0.24,
    leanZ: 0.15,
    trunkWhorls: 5,
    canopyWhorls: 6,
    baseBoughLen: 3.15,
    topBoughLen: 1.65,
    baseBoughWidth: 1.95,
    topBoughWidth: 1.35,
    boughCurvePow: 0.55,
    pitchBase: 0.04,
    pitchTop: -0.26,
    skipRate: 0.14,
    windBias: 0.12,
    spireHeight: 0.0,
    bareStubs: true,
  },
  // 2: Slender Alpine Subalpine Fir / Young Spire (tall, narrow, low feathered skirts)
  {
    seed: 47,
    height: 9.8,
    crownStart: 1.55,
    crownEnd: 9.35,
    baseRadius: 0.31,
    leanX: 0.05,
    leanZ: 0.06,
    trunkWhorls: 7,
    canopyWhorls: 10,
    baseBoughLen: 1.62,
    topBoughLen: 0.44,
    baseBoughWidth: 1.24,
    topBoughWidth: 0.52,
    boughCurvePow: 0.92,
    pitchBase: 0.48,
    pitchTop: -0.28,
    skipRate: 0.12,
    windBias: 0.04,
    spireHeight: 1.65,
    bareStubs: false,
  },
  // 3: Broad Old-Growth Douglas Fir / Cedar (massive wide irregular bough pads, blunted summit)
  {
    seed: 73,
    height: 10.1,
    crownStart: 1.95,
    crownEnd: 9.45,
    baseRadius: 0.54,
    leanX: 0.14,
    leanZ: 0.10,
    trunkWhorls: 7,
    canopyWhorls: 9,
    baseBoughLen: 3.35,
    topBoughLen: 1.12,
    baseBoughWidth: 2.05,
    topBoughWidth: 0.98,
    boughCurvePow: 0.78,
    pitchBase: 0.28,
    pitchTop: -0.22,
    skipRate: 0.18,
    windBias: 0.09,
    spireHeight: 0.75,
    bareStubs: false,
  },
  // 4: Wind-Sculpted / Leaning Ridge Pine (sweeping bent trunk & asymmetric flagged boughs)
  {
    seed: 97,
    height: 8.3,
    crownStart: 2.95,
    crownEnd: 7.85,
    baseRadius: 0.40,
    leanX: 0.68,
    leanZ: -0.24,
    trunkWhorls: 6,
    canopyWhorls: 7,
    baseBoughLen: 2.55,
    topBoughLen: 1.05,
    baseBoughWidth: 1.68,
    topBoughWidth: 0.92,
    boughCurvePow: 0.68,
    pitchBase: 0.16,
    pitchTop: -0.20,
    skipRate: 0.24,
    windBias: 0.46,
    spireHeight: 0.55,
    bareStubs: true,
  },
];

function buildPineTrunkCurve(arch: PineArchetype): THREE.CatmullRomCurve3 {
  const s = arch.seed;
  const midBendX = arch.leanX * 0.38 + (detRand(s, 11) - 0.5) * 0.26;
  const midBendZ = arch.leanZ * 0.38 + (detRand(s, 12) - 0.5) * 0.26;
  const upperBendX = arch.leanX * 0.78 + (detRand(s, 13) - 0.5) * 0.22;
  const upperBendZ = arch.leanZ * 0.78 + (detRand(s, 14) - 0.5) * 0.22;
  return new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.25, 0),
    new THREE.Vector3(midBendX, arch.height * 0.30, midBendZ),
    new THREE.Vector3(upperBendX, arch.height * 0.65, upperBendZ),
    new THREE.Vector3(arch.leanX, arch.height, arch.leanZ),
  ]);
}

/**
 * Realistic conifer trunk with flared buttress roots and visible woody branch whorls
 * tailored to each of the 5 distinct woodland/alpine pine archetypes.
 */
export function createPineTrunkGeo(variant = 0): THREE.BufferGeometry {
  const arch = PINE_ARCHETYPES[((variant % PINE_ARCHETYPES.length) + PINE_ARCHETYPES.length) % PINE_ARCHETYPES.length];
  const parts: THREE.BufferGeometry[] = [];

  const trunkCurve = buildPineTrunkCurve(arch);
  parts.push(
    createTaperedTubeGeo(
      trunkCurve,
      14,
      10,
      (t, angle) => {
        const base = THREE.MathUtils.lerp(arch.baseRadius, 0.065, Math.pow(t, 0.84));
        const flare =
          Math.pow(Math.max(0, 1 - t * 4.0), 2.1) *
          (arch.baseRadius * 0.48 + 0.07 * Math.sin(angle * 4 + arch.seed));
        return base + flare;
      },
      true,
    ),
  );

  // Deep conifer rootstock + 5 plunging buttress roots so mountain pines anchor on steep terrain
  const rootstockCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.45, 0),
    new THREE.Vector3(0, -0.3, 0),
    new THREE.Vector3(0, -1.3, 0),
    new THREE.Vector3(0, -2.25, 0),
  ]);
  parts.push(
    createTaperedTubeGeo(
      rootstockCurve,
      7,
      8,
      (t, angle) => {
        const r =
          t < 0.35
            ? THREE.MathUtils.lerp(arch.baseRadius * 1.15, arch.baseRadius * 1.44, t / 0.35)
            : THREE.MathUtils.lerp(arch.baseRadius * 1.44, arch.baseRadius * 0.85, (t - 0.35) / 0.65);
        return r + (1 - t * 0.4) * 0.07 * Math.sin(angle * 4 + arch.seed);
      },
      true,
    ),
  );
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + arch.seed * 0.37;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const rKnee = arch.baseRadius * 1.85 + 0.28;
    const rMid = arch.baseRadius * 2.65 + 0.42;
    const rTip = arch.baseRadius * 3.05 + 0.48;
    const rootCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(ca * arch.baseRadius * 0.55, 0.58, sa * arch.baseRadius * 0.55),
      new THREE.Vector3(ca * rKnee, 0.02, sa * rKnee),
      new THREE.Vector3(ca * rMid, -0.78, sa * rMid),
      new THREE.Vector3(ca * rTip, -2.08, sa * rTip),
    ]);
    parts.push(
      createTaperedTubeGeo(rootCurve, 7, 6, (t) => THREE.MathUtils.lerp(arch.baseRadius * 0.44, 0.045, t), true),
    );
  }

  // Optional weathered bare lower branch stubs on mature Scots/ridge pines
  if (arch.bareStubs) {
    for (let sIdx = 0; sIdx < 3; sIdx++) {
      const st = THREE.MathUtils.lerp(0.24, 0.46, sIdx / 2);
      const origin = trunkCurve.getPointAt(st);
      const a = detRand(arch.seed + sIdx * 7, 21) * Math.PI * 2;
      const stubLen = 0.45 + detRand(arch.seed + sIdx * 7, 22) * 0.42;
      const sCurve = new THREE.CatmullRomCurve3([
        origin.clone(),
        new THREE.Vector3(
          origin.x + Math.cos(a) * stubLen * 0.55,
          origin.y - 0.12,
          origin.z + Math.sin(a) * stubLen * 0.55,
        ),
        new THREE.Vector3(
          origin.x + Math.cos(a) * stubLen,
          origin.y - 0.22,
          origin.z + Math.sin(a) * stubLen,
        ),
      ]);
      parts.push(createTaperedTubeGeo(sCurve, 4, 5, (t) => THREE.MathUtils.lerp(0.065, 0.018, t), true));
    }
  }

  // Visible woody bough whorls extending out into the pine needle sprays
  const whorlCount = arch.trunkWhorls;
  for (let w = 0; w < whorlCount; w++) {
    const wt = whorlCount > 1 ? w / (whorlCount - 1) : 0;
    const y = THREE.MathUtils.lerp(arch.crownStart, arch.crownEnd * 0.88, wt);
    const curveT = THREE.MathUtils.clamp((y + 0.25) / (arch.height + 0.25), 0.05, 0.95);
    const origin = trunkCurve.getPointAt(curveT);
    const len = THREE.MathUtils.lerp(arch.baseBoughLen * 0.78, arch.topBoughLen * 0.82, Math.pow(wt, arch.boughCurvePow));
    const branches = w < 3 ? 5 : 4;
    for (let b = 0; b < branches; b++) {
      const bId = arch.seed * 31 + w * 13 + b;
      if (detRand(bId, 3) < arch.skipRate * 0.75) continue;
      const a = (b / branches) * Math.PI * 2 + w * 0.83 + (detRand(bId, 1) - 0.5) * 0.35;
      const windMult = 1 + Math.cos(a) * arch.windBias;
      const localLen = len * (0.78 + detRand(bId, 2) * 0.42) * windMult;
      const droop = THREE.MathUtils.lerp(-arch.pitchBase * 1.15, -arch.pitchTop * 0.35, wt);
      const bCurve = new THREE.CatmullRomCurve3([
        origin.clone(),
        new THREE.Vector3(
          origin.x + Math.cos(a) * localLen * 0.55,
          origin.y + droop * 0.62,
          origin.z + Math.sin(a) * localLen * 0.55,
        ),
        new THREE.Vector3(
          origin.x + Math.cos(a) * localLen,
          origin.y + droop * 0.78 + 0.16,
          origin.z + Math.sin(a) * localLen,
        ),
      ]);
      parts.push(
        createTaperedTubeGeo(
          bCurve,
          5,
          5,
          (t) => THREE.MathUtils.lerp(0.08 * (1 - wt * 0.45), 0.02, t),
          true,
        ),
      );
    }
  }

  return mergePartGeometries(parts, false);
}

/**
 * Realistic evergreen conifer canopy across 5 distinct botanical archetypes
 * (woodland spruce, bare-trunk Scots pine, narrow alpine fir, old-growth Douglas fir,
 * and wind-sculpted ridge pine) with irregular gaps, organic asymmetry, and radial AO.
 */
export function createPineCanopyGeo(variant = 0): THREE.BufferGeometry {
  const arch = PINE_ARCHETYPES[((variant % PINE_ARCHETYPES.length) + PINE_ARCHETYPES.length) % PINE_ARCHETYPES.length];
  const trunkCurve = buildPineTrunkCurve(arch);
  const fronds: THREE.BufferGeometry[] = [];

  const whorls = arch.canopyWhorls;
  let idx = arch.seed * 100;
  for (let w = 0; w < whorls; w++) {
    const wt = whorls > 1 ? w / (whorls - 1) : 0; // 0 = lowest boughs, 1 = upper crown
    const jitterW = (detRand(arch.seed + w * 5, 7) - 0.5) * 0.06;
    const y = THREE.MathUtils.lerp(arch.crownStart, arch.crownEnd, Math.pow(THREE.MathUtils.clamp(wt + jitterW, 0, 1), 0.94));
    const curveT = THREE.MathUtils.clamp((y + 0.25) / (arch.height + 0.25), 0.05, 0.98);
    const center = trunkCurve.getPointAt(curveT);

    // Scots/umbrella pine flares mid-upper crown wider before gently rounding off at the top
    const profile =
      arch.spireHeight <= 0.01
        ? Math.sin(wt * Math.PI * 0.72 + 0.35)
        : 1 - Math.pow(wt, arch.boughCurvePow);
    const boughLen = THREE.MathUtils.lerp(arch.topBoughLen, arch.baseBoughLen, profile);
    const boughWidth = THREE.MathUtils.lerp(arch.baseBoughWidth, arch.topBoughWidth, wt);
    const count = Math.round(THREE.MathUtils.lerp(7, arch.spireHeight <= 0.01 ? 5 : 4, wt));

    for (let b = 0; b < count; b++) {
      idx++;
      // Occasional organic missing bough creates real natural gaps instead of machine-uniform cones
      if (w < whorls - 1 && detRand(idx, 9) < arch.skipRate) continue;

      const a = (b / count) * Math.PI * 2 + w * 0.91 + (detRand(idx, 1) - 0.5) * 0.42;
      const windMult = Math.max(0.45, 1 + Math.cos(a) * arch.windBias);
      const pitchDown = THREE.MathUtils.lerp(arch.pitchBase, arch.pitchTop, wt) + (detRand(idx, 2) - 0.5) * 0.22;
      const localLen = boughLen * (0.74 + detRand(idx, 3) * 0.48) * windMult;
      const localWidth = boughWidth * (0.82 + detRand(idx, 8) * 0.34);

      // Main horizontal-draping curved pine needle frond + angled cross-vane for full 3D depth
      for (const roll of [0, 0.62, -0.62]) {
        if (roll !== 0 && wt > 0.76 && arch.spireHeight > 0.1) continue;
        const card = createCuppedLeafCard(
          localWidth * (roll === 0 ? 1.0 : 0.74),
          localLen,
          roll === 0 ? 0.22 : 0.12,
        );
        // Pivot so UV bottom (base of pine spray) attaches near the trunk and tip points outward (+Z)
        card.translate(0, localLen * 0.44, 0);
        card.rotateX(-Math.PI / 2 + pitchDown);
        if (roll !== 0) {
          card.rotateZ(roll);
        }
        card.rotateY(-a + Math.PI / 2);
        card.translate(
          center.x + Math.cos(a) * 0.18,
          center.y + (detRand(idx, 4) - 0.5) * 0.32,
          center.z + Math.sin(a) * 0.18,
        );
        fronds.push(card);
      }
    }
  }

  const topPt = trunkCurve.getPointAt(1);
  if (arch.spireHeight > 0.1) {
    // Feathered vertical evergreen leader spire
    for (let i = 0; i < 3; i++) {
      const spire = createCuppedLeafCard(0.68 + detRand(arch.seed + i, 5) * 0.22, arch.spireHeight, 0.08);
      spire.rotateY((i / 3) * Math.PI + arch.seed * 0.3);
      spire.translate(topPt.x, topPt.y + arch.spireHeight * 0.24, topPt.z);
      fronds.push(spire);
    }
  } else {
    // Broad, sunlit, flat-topped Scots/Ponderosa pine crown dome pads
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + arch.seed * 0.4;
      const r = 0.55 + detRand(arch.seed + i, 6) * 0.85;
      const pad = createCuppedLeafCard(1.75, 1.65, 0.26);
      pad.rotateX(-Math.PI / 2 + 0.14);
      pad.rotateY(a);
      pad.translate(
        topPt.x + Math.cos(a) * r,
        topPt.y - 0.1 + (detRand(arch.seed + i, 7) - 0.5) * 0.35,
        topPt.z + Math.sin(a) * r,
      );
      fronds.push(pad);
    }
  }

  const merged = mergePartGeometries(fronds, false);
  const centerY = (arch.crownStart + arch.crownEnd) * 0.5;
  const crownH = Math.max(1.8, (arch.crownEnd - arch.crownStart) * 0.55);
  return shadeBotanicalCanopy(merged, centerY, arch.baseBoughLen, crownH, 0.74);
}

/**
 * Gracefully curved slender silver birch trunk with forked upper branches & fine twigs.
 */
export function createCurvedBirchTrunkGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.2, 0),
    new THREE.Vector3(0.14, 1.9, 0.06),
    new THREE.Vector3(0.02, 4.0, -0.08),
    new THREE.Vector3(-0.16, 6.25, 0.08),
  ]);
  parts.push(
    createTaperedTubeGeo(
      curve,
      14,
      10,
      (t, angle) => {
        const base = THREE.MathUtils.lerp(0.28, 0.075, t);
        const flare = Math.pow(Math.max(0, 1 - t * 4), 2) * (0.12 + 0.04 * Math.sin(angle * 4));
        return base + flare;
      },
      true,
    ),
  );

  // Deep birch rootstock + 5 graceful anchor roots plunging into sloped woodland banks
  const rootstockCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.42, 0),
    new THREE.Vector3(0, -0.25, 0),
    new THREE.Vector3(0, -1.25, 0),
    new THREE.Vector3(0, -2.25, 0),
  ]);
  parts.push(
    createTaperedTubeGeo(
      rootstockCurve,
      7,
      8,
      (t, angle) => {
        const r = t < 0.35 ? THREE.MathUtils.lerp(0.3, 0.4, t / 0.35) : THREE.MathUtils.lerp(0.4, 0.26, (t - 0.35) / 0.65);
        return r + (1 - t * 0.4) * 0.045 * Math.sin(angle * 4);
      },
      true,
    ),
  );
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.42;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const rootCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(ca * 0.16, 0.5, sa * 0.16),
      new THREE.Vector3(ca * 0.48, 0.05, sa * 0.48),
      new THREE.Vector3(ca * 0.8, -0.62, sa * 0.8),
      new THREE.Vector3(ca * 0.98, -1.98, sa * 0.98),
    ]);
    parts.push(createTaperedTubeGeo(rootCurve, 7, 6, (t) => THREE.MathUtils.lerp(0.135, 0.038, t), true));
  }

  // 7 delicate ascending birch branches + forked secondary twigs & summit leader for graceful winter silhouettes
  const branches: [number, number, number, number][] = [
    [3.3, 0.3, 1.35, 4.85],
    [3.75, 1.8, 1.25, 5.3],
    [4.1, 3.25, 1.35, 5.65],
    [4.55, 4.75, 1.15, 6.15],
    [5.05, 5.8, 0.95, 6.6],
    [5.4, 1.15, 0.88, 6.9],
    [5.75, 3.9, 0.78, 7.15],
  ];
  for (let bi = 0; bi < branches.length; bi++) {
    const [sy, a, reach, ey] = branches[bi];
    const midX = Math.cos(a) * reach * 0.52;
    const midY = THREE.MathUtils.lerp(sy, ey, 0.6);
    const midZ = Math.sin(a) * reach * 0.52;
    const endX = Math.cos(a) * reach;
    const endZ = Math.sin(a) * reach;
    const bCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, sy, 0),
      new THREE.Vector3(midX, midY, midZ),
      new THREE.Vector3(endX, ey, endZ),
    ]);
    parts.push(createTaperedTubeGeo(bCurve, 6, 6, (t) => THREE.MathUtils.lerp(0.085, 0.022, t), true));

    // Slender forked birch twigs extending upward and arching gently outward
    for (const side of [-1, 1]) {
      const ta = a + side * 0.56;
      const tLen = reach * 0.52;
      const tCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(midX, midY, midZ),
        new THREE.Vector3(
          midX + Math.cos(ta) * tLen * 0.55,
          midY + 0.34,
          midZ + Math.sin(ta) * tLen * 0.55,
        ),
        new THREE.Vector3(
          midX + Math.cos(ta) * tLen,
          ey + 0.28 + (side > 0 ? 0.14 : -0.10),
          midZ + Math.sin(ta) * tLen,
        ),
      ]);
      parts.push(createTaperedTubeGeo(tCurve, 4, 4, (t) => THREE.MathUtils.lerp(0.036, 0.011, t), true));
    }
  }

  // Delicate forked upper summit shoots reaching into the birch's airy crown peak
  for (let s = 0; s < 2; s++) {
    const sa = s * Math.PI + 0.9;
    const sCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.14, 6.05, 0.07),
      new THREE.Vector3(-0.14 + Math.cos(sa) * 0.34, 6.72, 0.07 + Math.sin(sa) * 0.34),
      new THREE.Vector3(-0.14 + Math.cos(sa) * 0.58, 7.28, 0.07 + Math.sin(sa) * 0.58),
    ]);
    parts.push(createTaperedTubeGeo(sCurve, 4, 4, (t) => THREE.MathUtils.lerp(0.048, 0.012, t), true));
  }

  return mergePartGeometries(parts, false);
}

/**
 * Airy, delicate cascading silver birch canopy made of curved feathery leaf-spray cards.
 */
export function createBirchCanopyGeo(): THREE.BufferGeometry {
  const cards: THREE.BufferGeometry[] = [];

  const lobes: [number, number, number, number][] = [
    [0.0, 6.55, 0.0, 1.25],
    [1.05, 5.05, 0.35, 1.1],
    [-0.3, 5.45, 1.05, 1.08],
    [-1.08, 5.75, -0.2, 1.12],
    [0.2, 6.05, -0.95, 1.02],
  ];

  let idx = 0;
  for (let l = 0; l < lobes.length; l++) {
    const [lx, ly, lz, lr] = lobes[l];
    const count = l === 0 ? 12 : 9;
    for (let j = 0; j < count; j++) {
      idx++;
      const phi = Math.acos(1 - 2 * ((j + 0.5) / count));
      const theta = Math.PI * (1 + Math.sqrt(5)) * j + l * 2.1;
      const rad = lr * (0.35 + detRand(idx, 1) * 0.72);

      const cx = lx + Math.sin(phi) * Math.cos(theta) * rad;
      const cy = ly + Math.cos(phi) * rad * 0.92;
      const cz = lz + Math.sin(phi) * Math.sin(theta) * rad;

      const cardW = 1.28 + detRand(idx, 2) * 0.52;
      const cardH = cardW * 1.15;
      const card = createCuppedLeafCard(cardW, cardH, 0.22);

      const outDir = new THREE.Vector3(cx, (cy - 5.5) * 0.9, cz).normalize();
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), outDir);
      const spin = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(
          0.18 + (detRand(idx, 3) - 0.5) * 0.7,
          (detRand(idx, 4) - 0.5) * 0.85,
          detRand(idx, 5) * Math.PI * 2,
        ),
      );
      quat.multiply(spin);
      card.applyQuaternion(quat);
      card.translate(cx, cy, cz);
      const heightBias = THREE.MathUtils.clamp((cy - 4.0) / 3.8, 0, 1);
      const radialBias = THREE.MathUtils.clamp(Math.hypot(cx, cz) / 2.4, 0, 1);
      const shedOrder = heightBias * 0.34 + radialBias * 0.22 + detRand(idx, 6) * 0.44;
      attachLeafCardAttributes(card, cx, cy, cz, shedOrder, detRand(idx, 7));
      cards.push(card);
    }
  }

  const merged = mergePartGeometries(cards, false, ['aCardCenter', 'aLeafOrder']);
  return shadeBotanicalCanopy(merged, 5.75, 2.25, 2.1, 0.8);
}

/**
 * Lightweight alpha-cutout cross-card botanical broadleaf tree for distant horizon ridges
 * (replaces low-poly dodecahedron blobs with airy feathery silhouettes).
 */
export function createHorizonBroadleafGeo(): THREE.BufferGeometry {
  const cards: THREE.BufferGeometry[] = [];
  const specs: [number, number, number, number, number, number][] = [
    [0, 5.2, 0, 4.8, 4.4, 0],
    [0, 5.2, 0, 4.8, 4.4, Math.PI / 3],
    [0, 5.2, 0, 4.8, 4.4, (2 * Math.PI) / 3],
    [1.3, 4.4, 0.6, 3.6, 3.2, 0.5],
    [-1.2, 4.6, -0.7, 3.5, 3.2, 2.1],
    [0, 6.2, 0, 4.2, 3.8, 0.3],
  ];
  for (let i = 0; i < specs.length; i++) {
    const [cx, cy, cz, w, h, rotY] = specs[i];
    const card = new THREE.PlaneGeometry(w, h, 1, 1);
    if (i === 5) {
      card.rotateX(-Math.PI / 2 + 0.15);
    }
    card.rotateY(rotY);
    card.translate(cx, cy, cz);
    const shedOrder = THREE.MathUtils.clamp(
      0.06 + (i / Math.max(1, specs.length - 1)) * 0.78 + detRand(i + 1, 9) * 0.14,
      0,
      1,
    );
    attachLeafCardAttributes(card, cx, cy, cz, shedOrder, detRand(i + 1, 11));
    cards.push(card);
  }
  const merged = mergePartGeometries(cards, false, ['aCardCenter', 'aLeafOrder']);
  return shadeBotanicalCanopy(merged, 5.1, 3.2, 2.4, 0.85);
}

/**
 * Lightweight branching winter trunk for distant horizon deciduous broadleaf trees so
 * winter ridges show bare branching woodland silhouettes alongside evergreen conifers.
 */
export function createHorizonBroadleafTrunkGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Extended flared root base (bottom at y = -2.4, top preserved at y = +4.1) for steep distant ridges
  const stem = new THREE.CylinderGeometry(0.22, 0.68, 6.5, 5);
  stem.translate(0, 0.85, 0);
  parts.push(stem);

  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.45;
    const limbLen = 2.45 + (i % 2) * 0.45;
    const limb = new THREE.CylinderGeometry(0.07, 0.17, limbLen, 4);
    limb.translate(0, limbLen * 0.5, 0);
    limb.rotateZ(0.62);
    limb.rotateY(a);
    limb.translate(Math.cos(a) * 0.12, 3.2 + (i % 2) * 0.45, Math.sin(a) * 0.12);
    parts.push(limb);
  }
  return mergePartGeometries(parts, false);
}

/**
 * Lightweight alpha-cutout tiered bough-card conifer for distant horizon mountain ridges
 * across 3 distinct silhouettes (spruce, high-crowned Scots pine, slender alpine fir).
 */
export function createHorizonPineGeo(variant = 0): THREE.BufferGeometry {
  const v = ((variant % HORIZON_PINE_VARIANT_COUNT) + HORIZON_PINE_VARIANT_COUNT) % HORIZON_PINE_VARIANT_COUNT;
  const cards: THREE.BufferGeometry[] = [];

  const tiers: [number, number, number, number][] =
    v === 1
      ? [
          // High-crowned Scots/Ponderosa pine
          [5.4, 3.4, 3.3, 4],
          [7.4, 3.2, 3.0, 4],
          [9.0, 2.5, 2.3, 3],
        ]
      : v === 2
        ? [
            // Narrow tall alpine fir spire
            [2.4, 2.0, 2.1, 4],
            [4.9, 1.7, 1.8, 4],
            [7.3, 1.4, 1.5, 3],
            [9.1, 1.0, 1.2, 3],
          ]
        : [
            // Classic irregular woodland spruce
            [3.0, 3.4, 3.1, 4],
            [5.3, 2.7, 2.6, 4],
            [7.4, 1.9, 2.0, 3],
          ];

  for (let t = 0; t < tiers.length; t++) {
    const [y, w, len, count] = tiers[t];
    for (let i = 0; i < count; i++) {
      const seedIdx = v * 40 + t * 10 + i;
      const a = (i / count) * Math.PI * 2 + t * 0.72 + (detRand(seedIdx, 1) - 0.5) * 0.4;
      const localLen = len * (0.82 + detRand(seedIdx, 2) * 0.36);
      const card = new THREE.PlaneGeometry(w, localLen, 1, 1);
      card.translate(0, localLen * 0.4, 0);
      card.rotateX(-Math.PI / 2 + (v === 1 ? 0.08 : 0.34) - t * 0.12);
      card.rotateY(-a + Math.PI / 2);
      card.translate(Math.cos(a) * 0.15, y + (detRand(seedIdx, 3) - 0.5) * 0.35, Math.sin(a) * 0.15);
      cards.push(card);
    }
  }
  if (v !== 1) {
    const spireW = v === 2 ? 1.4 : 2.0;
    const spireH = v === 2 ? 3.6 : 3.1;
    const spireY = v === 2 ? 10.1 : 8.6;
    for (let i = 0; i < 2; i++) {
      const spire = new THREE.PlaneGeometry(spireW, spireH, 1, 1);
      spire.rotateY(i * (Math.PI / 2) + v * 0.5);
      spire.translate(0, spireY, 0);
      cards.push(spire);
    }
  }
  const merged = mergePartGeometries(cards, false);
  return shadeBotanicalCanopy(merged, v === 1 ? 7.2 : 5.6, v === 2 ? 1.8 : 2.9, 3.9, 0.78);
}

/**
 * Fluted, scalloped storybook pine bough tier with drooping branches and sunlit tip shading.
 */
export function createScallopedPineTierGeo(
  radius: number,
  height: number,
  lobes = 7,
): THREE.BufferGeometry {
  const radialSegs = lobes * 4;
  const heightSegs = 6;
  const geo = new THREE.ConeGeometry(radius, height, radialSegs, heightSegs, false);
  const pos = geo.attributes.position as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x, z);
    if (r > 0.001) {
      const angle = Math.atan2(z, x);
      const t = THREE.MathUtils.clamp((height * 0.5 - y) / height, 0, 1); // 0 at tip, 1 at skirt
      const scallop = 1 + Math.sin(angle * lobes) * 0.2 * Math.pow(t, 0.9);
      const droop = -Math.pow(t, 2.2) * (0.28 + Math.sin(angle * lobes) * 0.16);
      const flare = 1 + Math.pow(t, 1.8) * 0.14;
      pos.setXYZ(i, x * scallop * flare, y + droop, z * scallop * flare);
    }
  }
  geo.computeVertexNormals();

  const inner = new THREE.Color(0x7c8f83);
  const outer = new THREE.Color(0xf2f5f0);
  paintVertexColors(geo, (x, y, z, _nx, ny, _nz, out) => {
    const dist = THREE.MathUtils.clamp(Math.hypot(x, z) / radius, 0, 1);
    const h = THREE.MathUtils.clamp((y + height * 0.5) / height, 0, 1);
    const bright = THREE.MathUtils.clamp(0.45 + h * 0.35 + dist * 0.25 + ny * 0.15, 0.45, 1.1);
    out.copy(inner).lerp(outer, THREE.MathUtils.clamp(bright, 0, 1));
  });

  return geo;
}

/**
 * Sculpted naturalistic mossy woodland boulder with organic stone faces and muted moss cap.
 */
export function createMossyBoulderGeo(): THREE.BufferGeometry {
  const geo = createOrganicPuffGeo(0.9, 3, 0.18, 4.2);
  const rockCol = new THREE.Color(0xb2b5ad);
  const mossCol = new THREE.Color(0x5b7646);

  paintVertexColors(geo, (_x, y, _z, _nx, ny, _nz, out) => {
    const mossMask = THREE.MathUtils.smoothstep(ny * 0.75 + (y / 0.9) * 0.25, 0.38, 0.80);
    out.copy(rockCol).lerp(mossCol, mossMask);
  });
  return geo;
}

/**
 * Sharp, faceted bare-rock crag spire / sandstone outcrop for towering alpine peaks
 * and arid desert formations (zero green moss tinting).
 */
export function createCragSpireGeo(): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(0.95, 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();

  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const dir = v.clone().normalize();
    // Angular ridged rock fractures & chiseled cliff facets
    const ridge1 = 1 - Math.abs(Math.sin(dir.x * 4.2 + dir.z * 3.1 + 1.3));
    const ridge2 = 1 - Math.abs(Math.cos(dir.y * 5.0 - dir.x * 3.7 + 2.6));
    const taper = dir.y > 0 ? 1 - dir.y * 0.34 : 1 + Math.abs(dir.y) * 0.16;
    const yStretch = dir.y > 0 ? 1.55 : 0.72;
    const disp = 0.78 + ridge1 * 0.3 + ridge2 * 0.18;
    v.x *= disp * taper;
    v.z *= disp * taper;
    v.y *= disp * yStretch;
    pos.setXYZ(i, v.x, v.y, v.z);
  }

  const nonIndexed = geo.index ? geo.toNonIndexed() : geo;
  if (nonIndexed !== geo) geo.dispose();
  nonIndexed.computeVertexNormals();

  const creviceCol = new THREE.Color(0x585e64);
  const faceCol = new THREE.Color(0xb8bdc1);
  const crestCol = new THREE.Color(0xe5e8eb);
  paintVertexColors(nonIndexed, (_x, y, _z, _nx, ny, _nz, out) => {
    const lift = THREE.MathUtils.clamp((y + 0.6) * 0.42 + (ny * 0.5 + 0.5) * 0.45, 0, 1);
    if (lift < 0.55) {
      out.copy(creviceCol).lerp(faceCol, lift / 0.55);
    } else {
      out.copy(faceCol).lerp(crestCol, (lift - 0.55) / 0.45);
    }
  });
  return nonIndexed;
}

/**
 * Lush multi-frond arching woodland fern rosette with naturalistic deep-to-olive gradient.
 * Passing different `seed` values procedurally varies frond count, inner/outer tiers,
 * arch height, lateral curl, and serrated pinnate leaflet undulation.
 */
export function createFernRosetteGeo(seed = 0): THREE.BufferGeometry {
  const rng = new SeededRandom((((seed + 1) * 7919) ^ 0x4a2c1b3d) >>> 0);
  const fronds: THREE.BufferGeometry[] = [];
  const outerCount = seed === 0 ? 8 : rng.int(6, 10);
  const innerCount = seed === 0 ? 2 : rng.int(2, 5);
  const totalCount = outerCount + innerCount;
  const baseAngleOffset = seed === 0 ? 0 : rng.range(0, Math.PI * 2);
  const spreadScale = seed === 0 ? 1.0 : rng.range(0.84, 1.20);
  const archScale = seed === 0 ? 1.0 : rng.range(0.82, 1.24);
  const pinnaFreq = seed === 0 ? 18 : rng.range(15, 25);
  const baseCol = new THREE.Color(seed === 0 ? 0x243b1f : rng.pick([0x21381c, 0x284122, 0x2c4724]));
  const tipCol = new THREE.Color(seed === 0 ? 0x668443 : rng.pick([0x668443, 0x74934a, 0x5c7e3e]));

  for (let i = 0; i < totalCount; i++) {
    const isOuter = i < outerCount;
    const tierIdx = isOuter ? i : i - outerCount;
    const tierTotal = isOuter ? outerCount : innerCount;
    const angle =
      baseAngleOffset +
      (tierIdx / tierTotal) * Math.PI * 2 +
      (isOuter ? 0 : Math.PI / tierTotal) +
      rng.range(-0.24, 0.24);
    const len = (isOuter ? rng.range(0.72, 1.08) : rng.range(0.42, 0.66)) * spreadScale;
    const archH = (isOuter ? rng.range(0.28, 0.48) : rng.range(0.36, 0.56)) * archScale;
    const maxWidth = (isOuter ? rng.range(0.16, 0.23) : rng.range(0.11, 0.16)) * rng.range(0.9, 1.12);
    const lateralCurl = rng.range(-0.14, 0.14);
    const segs = 8;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const dist = t * len;
      const archPhase = isOuter ? 0.80 : 0.64;
      const y = Math.sin(t * Math.PI * archPhase) * archH + (1 - t) * 0.02 - 0.02;
      const serration = 0.85 + 0.15 * Math.sin(t * pinnaFreq);
      const halfW = Math.sin(Math.pow(t, 0.72) * Math.PI) * maxWidth * (1 - t * 0.24) * serration;
      const curAngle = angle + lateralCurl * t * t;

      const cx = Math.cos(curAngle) * dist;
      const cz = Math.sin(curAngle) * dist;
      const px = -Math.sin(curAngle) * halfW;
      const pz = Math.cos(curAngle) * halfW;

      // Left edge, midrib (slightly raised V-fold), right edge
      positions.push(cx - px, y - 0.055 * halfW, cz - pz);
      positions.push(cx, y + 0.024, cz);
      positions.push(cx + px, y - 0.055 * halfW, cz + pz);

      uvs.push(0, t, 0.5, t, 1, t);

      if (s < segs) {
        const row = s * 3;
        const next = (s + 1) * 3;
        indices.push(row, next, row + 1, row + 1, next, next + 1);
        indices.push(row + 1, next + 1, row + 2, row + 2, next + 1, next + 2);
      }
    }

    const frond = new THREE.BufferGeometry();
    frond.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    frond.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    frond.setIndex(indices);
    frond.computeVertexNormals();

    paintVertexColors(frond, (x, y, z, _nx, _ny, _nz, out) => {
      const dist = THREE.MathUtils.clamp(Math.hypot(x, z) / len, 0, 1);
      out.copy(baseCol).lerp(tipCol, THREE.MathUtils.clamp(dist * 0.72 + Math.max(0, y) * 0.55, 0, 1));
    });

    fronds.push(frond);
  }

  return mergePartGeometries(fronds, true);
}

/**
 * Naturalistic leafy woodland berry shrub built from cupped alpha-cutout leaf-spray cards
 * (eliminating sphere-puff blobs) + realistic clustered wild berries.
 * Passing different `seed` values procedurally generates distinct shrub silhouettes
 * (domed, sprawling bramble, upright thicket, twin-crown) and surface-mounted berry clusters.
 */
export function createBerryBushGeo(seed = 0): {
  foliage: THREE.BufferGeometry;
  berries: THREE.BufferGeometry;
} {
  const rng = new SeededRandom((((seed + 1) * 6311) ^ 0x3c6ef372) >>> 0);
  const cards: THREE.BufferGeometry[] = [];
  const habit = Math.abs(seed) % 4;
  const lobes: [number, number, number, number][] = [];

  if (habit === 0) {
    // Classic rounded multi-lobe woodland bush
    const sideCount = rng.int(4, 5);
    const startA = rng.range(0, Math.PI * 2);
    lobes.push([0, rng.range(0.38, 0.48), 0, rng.range(0.38, 0.45)]);
    for (let i = 0; i < sideCount; i++) {
      const a = startA + (i / sideCount) * Math.PI * 2 + rng.range(-0.3, 0.3);
      const dist = rng.range(0.24, 0.38);
      lobes.push([Math.cos(a) * dist, rng.range(0.26, 0.46), Math.sin(a) * dist, rng.range(0.26, 0.35)]);
    }
  } else if (habit === 1) {
    // Low wide sprawling bramble shrub
    const sideCount = rng.int(5, 6);
    const startA = rng.range(0, Math.PI * 2);
    lobes.push([rng.range(-0.08, 0.08), rng.range(0.30, 0.38), rng.range(-0.08, 0.08), rng.range(0.34, 0.40)]);
    for (let i = 0; i < sideCount; i++) {
      const a = startA + (i / sideCount) * Math.PI * 2 + rng.range(-0.28, 0.28);
      const dist = rng.range(0.32, 0.48);
      lobes.push([Math.cos(a) * dist, rng.range(0.20, 0.34), Math.sin(a) * dist, rng.range(0.24, 0.32)]);
    }
  } else if (habit === 2) {
    // Taller upright woodland thicket shrub
    const sideCount = rng.int(4, 5);
    const startA = rng.range(0, Math.PI * 2);
    lobes.push([rng.range(-0.06, 0.06), rng.range(0.54, 0.66), rng.range(-0.06, 0.06), rng.range(0.34, 0.42)]);
    for (let i = 0; i < sideCount; i++) {
      const a = startA + (i / sideCount) * Math.PI * 2 + rng.range(-0.3, 0.3);
      const dist = rng.range(0.20, 0.32);
      lobes.push([Math.cos(a) * dist, rng.range(0.26, 0.50), Math.sin(a) * dist, rng.range(0.24, 0.33)]);
    }
  } else {
    // Asymmetric twin-crown woodland shrub
    const axis = rng.range(0, Math.PI * 2);
    const ca = Math.cos(axis);
    const sa = Math.sin(axis);
    lobes.push([ca * 0.24, rng.range(0.44, 0.54), sa * 0.24, rng.range(0.34, 0.40)]);
    lobes.push([-ca * 0.28, rng.range(0.32, 0.42), -sa * 0.28, rng.range(0.30, 0.37)]);
    const extra = rng.int(2, 3);
    for (let i = 0; i < extra; i++) {
      const a = axis + (i + 0.5) * ((Math.PI * 2) / extra) + rng.range(-0.4, 0.4);
      const dist = rng.range(0.28, 0.40);
      lobes.push([Math.cos(a) * dist, rng.range(0.24, 0.40), Math.sin(a) * dist, rng.range(0.24, 0.31)]);
    }
  }

  for (let l = 0; l < lobes.length; l++) {
    const [lx, ly, lz, lr] = lobes[l];
    const count = l === 0 ? rng.int(6, 8) : rng.int(4, 6);
    for (let j = 0; j < count; j++) {
      const phi = Math.acos(1 - 1.5 * ((j + 0.5) / count));
      const theta = Math.PI * (1 + Math.sqrt(5)) * j + l * 1.9 + rng.range(-0.2, 0.2);
      const rad = lr * rng.range(0.36, 1.0);

      const cx = lx + Math.sin(phi) * Math.cos(theta) * rad;
      const cy = Math.max(0.14, ly + Math.cos(phi) * rad * 0.72);
      const cz = lz + Math.sin(phi) * Math.sin(theta) * rad;

      const cardSize = rng.range(0.44, 0.70);
      const card = createCuppedLeafCard(cardSize, cardSize * rng.range(0.84, 1.02), rng.range(0.07, 0.11));

      const outDir = new THREE.Vector3(cx, (cy - 0.18) * 1.15 + 0.2, cz).normalize();
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), outDir);
      const spin = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(
          rng.range(-0.42, 0.42),
          rng.range(-0.42, 0.42),
          rng.range(0, Math.PI * 2),
        ),
      );
      quat.multiply(spin);
      card.applyQuaternion(quat);
      card.translate(cx, cy, cz);
      cards.push(card);
    }
  }

  const foliage = shadeBotanicalCanopy(mergePartGeometries(cards, false), 0.38, 0.68, 0.45, 0.78);

  const berryParts: THREE.BufferGeometry[] = [];
  const clusterCount = rng.int(8, 14);
  for (let c = 0; c < clusterCount; c++) {
    const [lx, ly, lz, lr] = lobes[c % lobes.length];
    const theta = rng.range(0, Math.PI * 2);
    const elev = rng.range(0.05, 0.95);
    const shellR = lr * rng.range(0.88, 1.08);
    const bx = lx + Math.cos(theta) * Math.sqrt(1 - elev * elev * 0.45) * shellR;
    const by = Math.max(0.22, ly + elev * shellR * 0.62);
    const bz = lz + Math.sin(theta) * Math.sqrt(1 - elev * elev * 0.45) * shellR;

    const berriesInCluster = rng.int(2, 3);
    for (let k = 0; k < berriesInCluster; k++) {
      const b = new THREE.SphereGeometry(rng.range(0.030, 0.040), 7, 5);
      const offA = theta + k * 2.1;
      const offR = k === 0 ? 0 : rng.range(0.036, 0.052);
      b.translate(
        bx + Math.cos(offA) * offR,
        by + (k === 0 ? 0 : rng.range(-0.032, 0.014)),
        bz + Math.sin(offA) * offR,
      );
      berryParts.push(b);
    }
  }

  return {
    foliage,
    berries: mergePartGeometries(berryParts, false),
  };
}

/**
 * Naturalistic procedural woodland toadstool specimen/cluster with curved stems,
 * veil skirt rings, ruffled gill undersides, and organic domed caps.
 */
export function createToadstoolClusterGeo(seed = 0): {
  stems: THREE.BufferGeometry;
  caps: THREE.BufferGeometry;
} {
  const rng = new SeededRandom((((seed + 1) * 4999) ^ 0x1b873593) >>> 0);
  const stems: THREE.BufferGeometry[] = [];
  const caps: THREE.BufferGeometry[] = [];

  const count = seed === 0 ? 3 : rng.int(1, 5);
  const specs: { x: number; z: number; h: number; capR: number; tiltX: number; tiltZ: number; capH: number }[] = [];
  const startAng = rng.range(0, Math.PI * 2);
  for (let i = 0; i < count; i++) {
    const isHero = i === 0;
    const ang = startAng + (i / Math.max(1, count - 1)) * Math.PI * 2 + rng.range(-0.35, 0.35);
    const dist = isHero ? 0 : rng.range(0.18, 0.32);
    const h = isHero ? rng.range(0.36, 0.50) : rng.range(0.16, 0.32);
    const capR = isHero ? rng.range(0.28, 0.38) : rng.range(0.13, 0.23);
    const tiltMag = isHero ? rng.range(0.04, 0.11) : rng.range(0.14, 0.28);
    specs.push({
      x: Math.cos(ang) * dist,
      z: Math.sin(ang) * dist,
      h,
      capR,
      tiltX: Math.sin(ang) * tiltMag,
      tiltZ: -Math.cos(ang) * tiltMag,
      capH: rng.range(0.84, 1.14),
    });
  }

  // Lathe profile for a natural mushroom stem with ring skirt
  const stemPts = [
    new THREE.Vector2(0.0, 0.0),
    new THREE.Vector2(0.11, 0.02),
    new THREE.Vector2(0.13, 0.14),
    new THREE.Vector2(0.085, 0.55),
    new THREE.Vector2(0.095, 0.78),
    new THREE.Vector2(0.14, 0.84),
    new THREE.Vector2(0.08, 0.92),
    new THREE.Vector2(0.06, 1.0),
  ];

  // Lathe profile for a rounded dome cap (wound bottom-to-top for outward normals)
  const capPts = [
    new THREE.Vector2(0.0, 0.04),
    new THREE.Vector2(0.28, 0.02),
    new THREE.Vector2(0.86, -0.03),
    new THREE.Vector2(1.02, 0.03),
    new THREE.Vector2(0.95, 0.16),
    new THREE.Vector2(0.68, 0.36),
    new THREE.Vector2(0.32, 0.48),
    new THREE.Vector2(0.0, 0.52),
  ];

  for (const s of specs) {
    const stem = new THREE.LatheGeometry(stemPts, 14);
    stem.scale(s.capR * 2.1, s.h, s.capR * 2.1);
    stem.rotateX(s.tiltX);
    stem.rotateZ(s.tiltZ);
    stem.translate(s.x, 0, s.z);
    stems.push(stem);

    const cap = new THREE.LatheGeometry(capPts, 18);
    cap.scale(s.capR, s.capR * 0.95 * s.capH, s.capR);
    cap.rotateX(s.tiltX);
    cap.rotateZ(s.tiltZ);
    const topX = s.x - Math.sin(s.tiltZ) * s.h * 0.9;
    const topY = Math.cos(s.tiltX) * Math.cos(s.tiltZ) * s.h * 0.92;
    const topZ = s.z + Math.sin(s.tiltX) * s.h * 0.9;
    cap.translate(topX, topY, topZ);
    caps.push(cap);
  }

  return {
    stems: mergePartGeometries(stems, false),
    caps: mergePartGeometries(caps, false),
  };
}

/**
 * Meadow wildflower cluster (curved stems, basal foliage, multi-petal heads & pollen centers).
 * Procedurally varies across daisy rays, cupped buttercups, multi-head yarrow umbels,
 * and airy nodding woodland star-bells depending on `seed`.
 */
export function createWildflowerClusterGeo(seed = 0): {
  stems: THREE.BufferGeometry;
  petals: THREE.BufferGeometry;
  centers: THREE.BufferGeometry;
} {
  const rng = new SeededRandom((((seed + 1) * 8831) ^ 0x517cc1b7) >>> 0);
  const stems: THREE.BufferGeometry[] = [];
  const petals: THREE.BufferGeometry[] = [];
  const centers: THREE.BufferGeometry[] = [];

  const morph = Math.abs(seed) % 4;
  const flowerCount = seed === 0 ? 4 : rng.int(3, 6);
  const startAng = rng.range(0, Math.PI * 2);

  // Small grounded basal leaf tuft around the wildflower stems
  const leafCount = rng.int(3, 5);
  for (let l = 0; l < leafCount; l++) {
    const la = startAng + (l / leafCount) * Math.PI * 2 + rng.range(-0.3, 0.3);
    const lLen = rng.range(0.15, 0.24);
    const leaf = new THREE.SphereGeometry(lLen * 0.45, 5, 4);
    leaf.scale(1.65, 0.22, 0.65);
    leaf.translate(lLen * 0.48, 0.04, 0);
    leaf.rotateZ(rng.range(0.18, 0.42));
    leaf.rotateY(la);
    stems.push(leaf);
  }

  for (let i = 0; i < flowerCount; i++) {
    const isCenter = i === 0;
    const ang = startAng + (i / Math.max(1, flowerCount - 1)) * Math.PI * 2 + rng.range(-0.32, 0.32);
    const spread = isCenter ? rng.range(0.0, 0.05) : rng.range(0.12, 0.24);
    const fx = Math.cos(ang) * spread;
    const fz = Math.sin(ang) * spread;
    const h = (isCenter ? rng.range(0.38, 0.52) : rng.range(0.24, 0.44)) * (morph === 3 ? 1.12 : 1.0);
    const headR = isCenter ? rng.range(0.11, 0.145) : rng.range(0.085, 0.125);

    const leanScale = morph === 3 ? rng.range(0.55, 0.85) : rng.range(0.35, 0.60);
    const leanX = fx * leanScale + rng.range(-0.04, 0.04);
    const leanZ = fz * leanScale + rng.range(-0.04, 0.04);
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(fx * 0.38, -0.02, fz * 0.38),
      new THREE.Vector3(fx * 0.72 + leanX * 0.32, h * 0.56, fz * 0.72 + leanZ * 0.32),
      new THREE.Vector3(fx + leanX, h, fz + leanZ),
    ]);
    stems.push(createTaperedTubeGeo(curve, 5, 5, (t) => 0.016 * (1 - t * 0.28), false));

    const hx = fx + leanX;
    const hy = h;
    const hz = fz + leanZ;
    const headSpin = rng.range(0, Math.PI * 2);

    if (morph === 0) {
      // Open meadow daisy (6-8 ray petals)
      const petalCount = rng.int(6, 8);
      const tilt = rng.range(0.14, 0.28);
      for (let p = 0; p < petalCount; p++) {
        const a = headSpin + (p / petalCount) * Math.PI * 2;
        const pet = new THREE.SphereGeometry(headR * 0.46, 6, 4);
        pet.scale(1.25, 0.26, 0.62);
        pet.translate(headR * 0.58, 0.012, 0);
        pet.rotateZ(tilt);
        pet.rotateY(a);
        pet.translate(hx, hy, hz);
        petals.push(pet);
      }
      const center = new THREE.SphereGeometry(headR * 0.40, 7, 5);
      center.scale(1, 0.58, 1);
      center.translate(hx, hy + 0.018, hz);
      centers.push(center);
    } else if (morph === 1) {
      // Cupped 5-petal buttercup / woodland anemone
      const petalCount = 5;
      for (let p = 0; p < petalCount; p++) {
        const a = headSpin + (p / petalCount) * Math.PI * 2;
        const pet = new THREE.SphereGeometry(headR * 0.50, 6, 5);
        pet.scale(1.06, 0.30, 0.92);
        pet.translate(headR * 0.46, 0.015, 0);
        pet.rotateZ(0.54);
        pet.rotateY(a);
        pet.translate(hx, hy, hz);
        petals.push(pet);
      }
      const center = new THREE.SphereGeometry(headR * 0.32, 7, 5);
      center.scale(1, 0.72, 1);
      center.translate(hx, hy + 0.022, hz);
      centers.push(center);
    } else if (morph === 2) {
      // Multi-headed yarrow / meadowsweet cluster (3 tight companion mini-florets per stem)
      const subCount = 3;
      for (let s = 0; s < subCount; s++) {
        const sa = headSpin + (s / subCount) * Math.PI * 2;
        const sOff = headR * 0.42;
        const sx = hx + Math.cos(sa) * sOff;
        const sy = hy + (s === 0 ? 0.018 : -0.008);
        const sz = hz + Math.sin(sa) * sOff;
        const subR = headR * 0.62;
        for (let p = 0; p < 5; p++) {
          const a = sa + (p / 5) * Math.PI * 2;
          const pet = new THREE.SphereGeometry(subR * 0.46, 5, 4);
          pet.scale(1.08, 0.30, 0.80);
          pet.translate(subR * 0.48, 0.008, 0);
          pet.rotateZ(0.28);
          pet.rotateY(a);
          pet.translate(sx, sy, sz);
          petals.push(pet);
        }
        const center = new THREE.SphereGeometry(subR * 0.34, 6, 4);
        center.scale(1, 0.6, 1);
        center.translate(sx, sy + 0.012, sz);
        centers.push(center);
      }
    } else {
      // Airy nodding 5-petal star / bellflower blossoms
      const nodTiltX = rng.range(-0.35, 0.35);
      const nodTiltZ = rng.range(-0.35, 0.35);
      const nodQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(nodTiltX, headSpin, nodTiltZ));
      for (let p = 0; p < 5; p++) {
        const a = (p / 5) * Math.PI * 2;
        const pet = new THREE.SphereGeometry(headR * 0.46, 6, 4);
        pet.scale(1.36, 0.24, 0.56);
        pet.translate(headR * 0.56, 0.01, 0);
        pet.rotateZ(-0.24);
        pet.rotateY(a);
        pet.applyQuaternion(nodQuat);
        pet.translate(hx, hy, hz);
        petals.push(pet);
      }
      const center = new THREE.SphereGeometry(headR * 0.30, 6, 5);
      center.scale(0.9, 0.9, 0.9);
      center.translate(hx, hy - 0.008, hz);
      centers.push(center);
    }
  }

  return {
    stems: mergePartGeometries(stems, false),
    petals: mergePartGeometries(petals, false),
    centers: mergePartGeometries(centers, false),
  };
}

/**
 * Floating notched natural water-lily pad with procedural rim waviness, oval asymmetry,
 * cupped lip, radial vein shading, and occasional companion baby pad.
 */
export function createLilyPadGeo(seed = 0): THREE.BufferGeometry {
  const rng = new SeededRandom((((seed + 1) * 5381) ^ 0x2f6e2b1d) >>> 0);
  const buildPad = (radius: number, notchHalf: number, ovalX: number, ovalZ: number): THREE.BufferGeometry => {
    const shape = new THREE.Shape();
    const startA = notchHalf;
    const endA = Math.PI * 2 - notchHalf;
    const freqA = rng.int(4, 7);
    const phaseA = rng.range(0, Math.PI * 2);
    const ampA = rng.range(0.025, 0.055);
    shape.moveTo(0, 0);
    const segs = 22;
    for (let i = 0; i <= segs; i++) {
      const a = THREE.MathUtils.lerp(startA, endA, i / segs);
      const wave = 1 + Math.sin(a * freqA + phaseA) * ampA;
      shape.lineTo(Math.cos(a) * radius * ovalX * wave, Math.sin(a) * radius * ovalZ * wave);
    }
    shape.closePath();

    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.028,
      bevelEnabled: true,
      bevelThickness: 0.011,
      bevelSize: 0.011,
      bevelSegments: 2,
    });
    geo.rotateX(-Math.PI / 2);

    // Subtle upturned cupped rim
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const rNorm = THREE.MathUtils.clamp(Math.hypot(x, z) / Math.max(0.05, radius), 0, 1);
      const cup = rNorm * rNorm * 0.032;
      pos.setY(i, y + cup);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();

    const centerCol = new THREE.Color(0x6e8d58);
    const outerCol = new THREE.Color(0x9fb87e);
    const rimCol = new THREE.Color(0x7c6e4b);
    paintVertexColors(geo, (x, _y, z, _nx, _ny, _nz, out) => {
      const rNorm = THREE.MathUtils.clamp(Math.hypot(x, z) / Math.max(0.05, radius), 0, 1);
      out.copy(centerCol).lerp(outerCol, THREE.MathUtils.clamp(rNorm * 0.85, 0, 1));
      if (rNorm > 0.84) {
        out.lerp(rimCol, ((rNorm - 0.84) / 0.16) * 0.35);
      }
    });
    return geo;
  };

  const parts: THREE.BufferGeometry[] = [];
  const mainR = seed === 0 ? 0.52 : rng.range(0.44, 0.58);
  parts.push(buildPad(mainR, rng.range(0.16, 0.36), rng.range(0.92, 1.08), rng.range(0.92, 1.08)));

  // ~48% of procedural lily pad variants include a tucked smaller companion pad
  if (seed !== 0 && rng.chance(0.48)) {
    const babyR = mainR * rng.range(0.38, 0.52);
    const baby = buildPad(babyR, rng.range(0.20, 0.42), rng.range(0.90, 1.10), rng.range(0.90, 1.10));
    const a = rng.range(0.7, Math.PI * 2 - 0.7);
    const dist = mainR * 0.86 + babyR * 0.65;
    baby.rotateY(rng.range(0, Math.PI * 2));
    baby.translate(Math.cos(a) * dist, -0.004, Math.sin(a) * dist);
    parts.push(baby);
  }

  return mergePartGeometries(parts, true);
}

/**
 * Multi-layered natural water-lily / lotus bloom resting atop a lily pad.
 * Procedurally varies across cupped bloom, emerging bud, open starry water-lily,
 * and twin-blossom forms depending on `seed`.
 */
export function createLotusBloomGeo(seed = 0): THREE.BufferGeometry {
  const rng = new SeededRandom((((seed + 1) * 4127) ^ 0x62a9d9ed) >>> 0);
  const parts: THREE.BufferGeometry[] = [];
  const form = Math.abs(seed) % 4;
  const palettes: readonly [number, number, number][] = [
    [0xf2e7e9, 0xe8c8d2, 0xe2bf69], // Soft blush rose
    [0xf7f4eb, 0xf2e7d2, 0xe8c254], // Pure ivory water-lily
    [0xefd8e4, 0xdca5bc, 0xe6be5c], // Deep lotus pink
    [0xf6efe0, 0xecd9bc, 0xdfb44c], // Warm cream-apricot
  ];
  const [outerHex, midHex, innerHex] = palettes[form];

  const addBloom = (ox: number, oz: number, scale: number, openAmt: number): void => {
    const layers: [number, number, number, number][] = [
      [rng.int(6, 8), 0.16 * scale, 0.30 + (1 - openAmt) * 0.48, outerHex],
      [rng.int(5, 7), 0.12 * scale, 0.66 + (1 - openAmt) * 0.34, midHex],
      [rng.int(4, 6), 0.08 * scale, 1.04 + (1 - openAmt) * 0.18, innerHex],
    ];
    const spin = rng.range(0, Math.PI * 2);
    for (const [count, len, tilt, hex] of layers) {
      for (let i = 0; i < count; i++) {
        const a = spin + (i / count) * Math.PI * 2 + tilt;
        const pet = new THREE.SphereGeometry(len * 0.55, 7, 5);
        pet.scale(1.35, 0.32, 0.68);
        pet.translate(len * 0.52, 0, 0);
        pet.rotateZ(tilt);
        pet.rotateY(a);
        pet.translate(ox, 0.05 * scale, oz);
        paintVertexColors(pet, hex);
        parts.push(pet);
      }
    }
  };

  if (form === 0) {
    addBloom(0, 0, 1.0, 0.72);
  } else if (form === 1) {
    // Tighter opening bud
    addBloom(0, 0, 0.92, 0.25);
  } else if (form === 2) {
    // Wide open starry lotus
    addBloom(0, 0, 1.14, 1.0);
  } else {
    // Twin water-lily + side bud
    addBloom(-0.07, -0.04, 0.98, 0.78);
    addBloom(0.14, 0.10, 0.66, 0.28);
  }
  return mergePartGeometries(parts, true);
}

/**
 * Procedural riverside cattail reed cluster with arching flat sword-leaves
 * and slightly curved fruiting stalks crowned by velvety seed spikes.
 */
export function createCattailClusterGeo(seed = 0): {
  reeds: THREE.BufferGeometry;
  heads: THREE.BufferGeometry;
} {
  const rng = new SeededRandom((((seed + 1) * 6829) ^ 0x73c41a2b) >>> 0);
  const reedParts: THREE.BufferGeometry[] = [];
  const headParts: THREE.BufferGeometry[] = [];

  const leafBaseCol = new THREE.Color(0x2e4a22);
  const leafTipCol = new THREE.Color(0x74914a);
  const stalkCol = new THREE.Color(0x526e37);
  const headDarkCol = new THREE.Color(0x462815);
  const headLightCol = new THREE.Color(0x6e4326);

  // 1. Gracefully arching flat ribbon reed leaves
  const leafCount = rng.int(5, 8);
  const startAng = rng.range(0, Math.PI * 2);
  for (let i = 0; i < leafCount; i++) {
    const a = startAng + (i / leafCount) * Math.PI * 2 + rng.range(-0.3, 0.3);
    const ox = Math.cos(a) * rng.range(0.04, 0.18);
    const oz = Math.sin(a) * rng.range(0.04, 0.18);
    const h = rng.range(0.85, 1.48);
    const arch = rng.range(0.18, 0.44);
    const baseHalfW = rng.range(0.028, 0.044);
    const segs = 5;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const ca = Math.cos(a);
    const sa = Math.sin(a);

    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const bend = t * t * arch;
      const y = -0.04 + t * h * (1 - t * 0.10);
      const hw = baseHalfW * (1 - t * 0.88);
      const cx = ox + ca * bend;
      const cz = oz + sa * bend;
      const px = -sa * hw;
      const pz = ca * hw;
      positions.push(cx - px, y, cz - pz, cx + px, y, cz + pz);
      uvs.push(0, t, 1, t);
      if (s < segs) {
        const r = s * 2;
        indices.push(r, r + 2, r + 1, r + 1, r + 2, r + 3);
      }
    }
    const leaf = new THREE.BufferGeometry();
    leaf.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    leaf.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    leaf.setIndex(indices);
    leaf.computeVertexNormals();
    paintVertexColors(leaf, (_x, y, _z, _nx, _ny, _nz, out) => {
      out.copy(leafBaseCol).lerp(leafTipCol, THREE.MathUtils.clamp(y / h, 0, 1));
    });
    reedParts.push(leaf);
  }

  // 2. Slightly curved fruiting cattail stalks + velvety catkins + needle tips
  const headCount = rng.int(2, 4);
  for (let i = 0; i < headCount; i++) {
    const a = startAng + (i / headCount) * Math.PI * 2 + rng.range(-0.35, 0.35);
    const ox = Math.cos(a) * rng.range(0.03, 0.14);
    const oz = Math.sin(a) * rng.range(0.03, 0.14);
    const h = rng.range(1.02, 1.56);
    const lean = rng.range(0.06, 0.18);
    const ca = Math.cos(a);
    const sa = Math.sin(a);

    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(ox, -0.05, oz),
      new THREE.Vector3(ox + ca * lean * 0.35, h * 0.54, oz + sa * lean * 0.35),
      new THREE.Vector3(ox + ca * lean, h + 0.10, oz + sa * lean),
    ]);
    const stalk = createTaperedTubeGeo(curve, 6, 6, (t) => 0.022 * (1 - t * 0.65), true);
    paintVertexColors(stalk, stalkCol);
    reedParts.push(stalk);

    const headPt = curve.getPoint(0.84);
    const headTan = curve.getTangent(0.84).normalize();
    const headLen = rng.range(0.16, 0.24);
    const headRad = rng.range(0.038, 0.050);
    const head = new THREE.CapsuleGeometry(headRad, headLen, 5, 8);
    const align = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), headTan);
    head.applyQuaternion(align);
    head.translate(headPt.x, headPt.y, headPt.z);
    paintVertexColors(head, (_x, y, _z, _nx, ny, _nz, out) => {
      const t = THREE.MathUtils.clamp((y - (headPt.y - headLen * 0.5)) / Math.max(0.05, headLen), 0, 1);
      out.copy(headDarkCol).lerp(headLightCol, THREE.MathUtils.clamp(t * 0.65 + ny * 0.25 + 0.15, 0, 1));
    });
    headParts.push(head);
  }

  return {
    reeds: mergePartGeometries(reedParts, true),
    heads: mergePartGeometries(headParts, true),
  };
}

/**
 * Multi-blade gracefully arched woodland grass tuft with naturalistic root-to-tip shading.
 * Passing different `seed` values procedurally generates distinct grass silhouettes
 * (fountain arch, upright reed-tuft, windswept lean, dense tussock, airy meadow splay).
 */
export function createCurvedGrassTuftGeo(seed = 0): THREE.BufferGeometry {
  const rng = new SeededRandom((((seed + 1) * 3571) ^ 0x9e3779b9) >>> 0);
  const blades: THREE.BufferGeometry[] = [];
  const form = Math.abs(seed) % 5;
  const bladeCount = seed === 0 ? 5 : form === 3 ? rng.int(7, 9) : rng.int(5, 8);
  const windDir = rng.range(0, Math.PI * 2);
  const startAng = rng.range(0, Math.PI * 2);
  const baseCol = new THREE.Color(0x9ea892);
  const tipCol = new THREE.Color(0xf4f7e4);

  for (let i = 0; i < bladeCount; i++) {
    const a = startAng + (i / bladeCount) * Math.PI * 2 + rng.range(-0.35, 0.35);
    const spread = i === 0 ? 0.0 : rng.range(0.04, 0.11);
    const ox = Math.cos(a) * spread;
    const oz = Math.sin(a) * spread;

    let h = rng.range(0.46, 0.68);
    let curveAmt = rng.range(0.16, 0.28);
    let width = rng.range(0.042, 0.058);
    let rotY = a;

    if (form === 1) {
      // Tall upright prairie reed tuft
      h = rng.range(0.58, 0.80);
      curveAmt = rng.range(0.10, 0.18);
      width = rng.range(0.036, 0.050);
    } else if (form === 2) {
      // Windswept leaning grass clump
      h = rng.range(0.50, 0.72);
      curveAmt = rng.range(0.24, 0.36);
      rotY = windDir + rng.range(-0.55, 0.55);
    } else if (form === 3) {
      // Dense low tussock cushion
      h = rng.range(0.36, 0.54);
      curveAmt = rng.range(0.20, 0.34);
      width = rng.range(0.040, 0.054);
    } else if (form === 4) {
      // Wide graceful fountain splay
      h = rng.range(0.50, 0.70);
      curveAmt = rng.range(0.26, 0.40);
      width = rng.range(0.046, 0.062);
    }

    const segs = 4;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const ca = Math.cos(rotY);
    const sa = Math.sin(rotY);

    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const bend = t * t * curveAmt;
      const y = t * h * (1 - t * 0.12);
      const halfW = (1 - t * 0.92) * width;

      const cx = ox + ca * bend;
      const cz = oz + sa * bend;
      const px = -sa * halfW;
      const pz = ca * halfW;

      positions.push(cx - px, y, cz - pz);
      positions.push(cx + px, y, cz + pz);
      uvs.push(0, t, 1, t);

      if (s < segs) {
        const r = s * 2;
        indices.push(r, r + 2, r + 1, r + 1, r + 2, r + 3);
      }
    }

    const blade = new THREE.BufferGeometry();
    blade.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    blade.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    blade.setIndex(indices);
    blade.computeVertexNormals();

    // Neutral root-to-tip shading (biome instance colors & seasonal material tint supply chlorophyll hue)
    paintVertexColors(blade, (_x, y, _z, _nx, _ny, _nz, out) => {
      out.copy(baseCol).lerp(tipCol, THREE.MathUtils.clamp(y / h, 0, 1));
    });
    blades.push(blade);
  }

  return mergePartGeometries(blades, true);
}

/**
 * Multi-tiered weathered stratified rock outcrop / hillside tor ledge that embeds cleanly
 * into valley walls, hillcrests, coastal headlands, and desert mesa shoulders.
 * Uses neutral crevice-to-crest vertex shading so per-instance biome colors tint it cleanly.
 */
export function createStratifiedOutcropGeo(): THREE.BufferGeometry {
  const slabs: Array<{
    ox: number;
    oy: number;
    oz: number;
    sx: number;
    sy: number;
    sz: number;
    rx: number;
    ry: number;
    rz: number;
    seed: number;
  }> = [
    // Broad embedded basal bedrock shelf (extends below y=0 to embed into steep slopes)
    { ox: 0.0, oy: 0.12, oz: 0.0, sx: 1.95, sy: 0.72, sz: 1.38, rx: 0.05, ry: 0.15, rz: -0.06, seed: 1.3 },
    // Middle cantilevered bedding stratum
    { ox: -0.28, oy: 0.62, oz: 0.14, sx: 1.48, sy: 0.56, sz: 1.05, rx: 0.08, ry: 0.52, rz: -0.09, seed: 3.7 },
    // Upper weathered tor capstone
    { ox: -0.42, oy: 1.04, oz: 0.06, sx: 0.96, sy: 0.44, sz: 0.74, rx: 0.04, ry: -0.35, rz: -0.05, seed: 6.1 },
    // Flanking side talus shoulder
    { ox: 0.88, oy: 0.08, oz: -0.32, sx: 0.92, sy: 0.48, sz: 0.82, rx: -0.1, ry: 1.15, rz: 0.12, seed: 8.9 },
  ];

  const parts: THREE.BufferGeometry[] = [];
  const v = new THREE.Vector3();
  const creviceCol = new THREE.Color(0x52575c);
  const faceCol = new THREE.Color(0xb8bcbe);
  const shelfCol = new THREE.Color(0xe6e8e4);

  for (const s of slabs) {
    const raw = new THREE.IcosahedronGeometry(1.0, 2);
    const pos = raw.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const dir = v.clone().normalize();
      // Horizontal bedding planes + sharp vertical fracture facets
      const strata = 0.88 + 0.16 * Math.sin(dir.y * 8.5 + s.seed);
      const facet = 0.86 + 0.22 * (1 - Math.abs(Math.sin(dir.x * 3.6 + dir.z * 2.9 + s.seed)));
      const topFlatten = dir.y > 0.35 ? 1 - (dir.y - 0.35) * 0.45 : 1.0;
      v.x *= s.sx * facet;
      v.y *= s.sy * strata * topFlatten;
      v.z *= s.sz * facet;
      pos.setXYZ(i, v.x, v.y, v.z);
    }
    raw.rotateX(s.rx);
    raw.rotateY(s.ry);
    raw.rotateZ(s.rz);
    raw.translate(s.ox, s.oy, s.oz);

    const nonIndexed = raw.index ? raw.toNonIndexed() : raw;
    if (nonIndexed !== raw) raw.dispose();
    nonIndexed.computeVertexNormals();

    paintVertexColors(nonIndexed, (_x, y, _z, _nx, ny, _nz, out) => {
      const topFactor = THREE.MathUtils.clamp(ny * 0.65 + (y + 0.4) * 0.28, 0, 1);
      if (topFactor < 0.5) {
        out.copy(creviceCol).lerp(faceCol, topFactor * 2);
      } else {
        out.copy(faceCol).lerp(shelfCol, (topFactor - 0.5) * 2);
      }
    });
    parts.push(nonIndexed);
  }

  return mergePartGeometries(parts, true);
}

/**
 * Gnarled weathered fallen woodland log / coastal driftwood trunk with broken limb stubs
 * and neutral damp-base-to-sunlit-top vertex shading.
 */
export function createFallenLogGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const mainCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-1.65, 0.16, -0.06),
    new THREE.Vector3(-0.55, 0.21, 0.08),
    new THREE.Vector3(0.65, 0.18, -0.05),
    new THREE.Vector3(1.72, 0.12, 0.06),
  ]);
  parts.push(
    createTaperedTubeGeo(
      mainCurve,
      10,
      8,
      (t, angle) => {
        const base = THREE.MathUtils.lerp(0.28, 0.15, t);
        const rootFlare = Math.pow(Math.max(0, 1 - t * 4.2), 2) * (0.11 + 0.05 * Math.sin(angle * 4));
        const ridge = 0.018 * Math.sin(angle * 5 + t * 6.0);
        return base + rootFlare + ridge;
      },
      true,
    ),
  );

  // Broken snag stub projecting upward from mid-trunk
  const stubA = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.18, 0.24, 0.04),
    new THREE.Vector3(0.08, 0.56, 0.26),
    new THREE.Vector3(0.26, 0.72, 0.42),
  ]);
  parts.push(createTaperedTubeGeo(stubA, 5, 6, (t) => THREE.MathUtils.lerp(0.095, 0.032, t), true));

  // Secondary short weathered fork near the crown end
  const stubB = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.92, 0.19, -0.03),
    new THREE.Vector3(1.22, 0.36, -0.28),
  ]);
  parts.push(createTaperedTubeGeo(stubB, 4, 5, (t) => THREE.MathUtils.lerp(0.075, 0.028, t), true));

  const merged = mergePartGeometries(parts, false);
  const darkUnder = new THREE.Color(0x463d34);
  const barkMid = new THREE.Color(0xa69b8d);
  const topLight = new THREE.Color(0xdbd8cc);
  paintVertexColors(merged, (_x, y, _z, _nx, ny, _nz, out) => {
    const lift = THREE.MathUtils.clamp((ny * 0.5 + 0.5) * 0.7 + THREE.MathUtils.clamp(y, 0, 0.6) * 0.5, 0, 1);
    if (lift < 0.55) {
      out.copy(darkUnder).lerp(barkMid, lift / 0.55);
    } else {
      out.copy(barkMid).lerp(topLight, (lift - 0.55) / 0.45);
    }
  });
  return merged;
}

/**
 * Low arid desert wadi sagebrush / agave rosette scrub with arching leathery blades.
 * Passing different `seed` values procedurally varies between spiky agave rosettes,
 * gnarled woody branching sagebrush, compact silvery saltbush, and dry desert bunchgrass.
 */
export function createDesertScrubGeo(seed = 0): THREE.BufferGeometry {
  const rng = new SeededRandom((((seed + 1) * 9137) ^ 0x243f6a88) >>> 0);
  const parts: THREE.BufferGeometry[] = [];
  const form = Math.abs(seed) % 4;
  const baseCol = new THREE.Color(0x6e624d);
  const tipCol = new THREE.Color(0xd2d8c5);
  const startAng = rng.range(0, Math.PI * 2);

  if (form === 0) {
    // Classic sprawling agave rosette with varied outer & inner blade tiers
    const outerCount = rng.int(6, 9);
    const innerCount = rng.int(4, 6);
    const total = outerCount + innerCount;
    for (let i = 0; i < total; i++) {
      const outer = i < outerCount;
      const ti = outer ? i : i - outerCount;
      const tc = outer ? outerCount : innerCount;
      const angle = startAng + (ti / tc) * Math.PI * 2 + (outer ? 0 : Math.PI / tc) + rng.range(-0.2, 0.2);
      const len = outer ? rng.range(0.62, 0.88) : rng.range(0.38, 0.56);
      const arch = outer ? rng.range(0.20, 0.34) : rng.range(0.36, 0.50);
      const width = outer ? rng.range(0.052, 0.072) : rng.range(0.040, 0.056);
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(ca * 0.04, -0.04, sa * 0.04),
        new THREE.Vector3(ca * len * 0.52, arch, sa * len * 0.52),
        new THREE.Vector3(ca * len, arch * 0.68, sa * len),
      ]);
      const stem = createTaperedTubeGeo(curve, 5, 5, (t) => width * (1 - t * 0.84), true);
      paintVertexColors(stem, (x, y, z, _nx, _ny, _nz, out) => {
        const dist = THREE.MathUtils.clamp((Math.hypot(x, z) + Math.max(0, y) * 0.6) / (len + 0.15), 0, 1);
        out.copy(baseCol).lerp(tipCol, dist);
      });
      parts.push(stem);
    }
  } else if (form === 1) {
    // Gnarled branching desert sagebrush with woody twisted stems & silvery foliage tufts
    const woodCol = new THREE.Color(0x6b5c49);
    const sageCol = new THREE.Color(0xb8c4ad);
    const branchCount = rng.int(5, 8);
    for (let i = 0; i < branchCount; i++) {
      const ang = startAng + (i / branchCount) * Math.PI * 2 + rng.range(-0.3, 0.3);
      const reach = rng.range(0.36, 0.62);
      const h = rng.range(0.42, 0.72);
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const midX = ca * reach * 0.45 - sa * rng.range(-0.10, 0.10);
      const midZ = sa * reach * 0.45 + ca * rng.range(-0.10, 0.10);
      const endX = ca * reach;
      const endZ = sa * reach;
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, -0.05, 0),
        new THREE.Vector3(midX, h * 0.52, midZ),
        new THREE.Vector3(endX, h, endZ),
      ]);
      const branch = createTaperedTubeGeo(curve, 5, 5, (t) => 0.034 * (1 - t * 0.65), true);
      paintVertexColors(branch, (_x, y, _z, _nx, _ny, _nz, out) => {
        out.copy(woodCol).lerp(sageCol, THREE.MathUtils.clamp((y / h) * 0.7, 0, 0.7));
      });
      parts.push(branch);

      // Tufted silvery sage foliage crown at each branch tip
      const tuft = new THREE.IcosahedronGeometry(rng.range(0.14, 0.21), 1);
      tuft.scale(rng.range(1.0, 1.3), rng.range(0.62, 0.85), rng.range(1.0, 1.3));
      tuft.rotateY(rng.range(0, Math.PI * 2));
      tuft.translate(endX, h + 0.02, endZ);
      paintVertexColors(tuft, (_x, y, _z, _nx, ny, _nz, out) => {
        const lit = THREE.MathUtils.clamp(0.68 + ny * 0.24 + (y - h) * 0.6, 0.55, 1.0);
        out.copy(sageCol).multiplyScalar(lit);
      });
      parts.push(tuft);
    }
  } else if (form === 2) {
    // Compact low spreading saltbush cushion
    const shootCount = rng.int(10, 14);
    const saltCol = new THREE.Color(0xc2cbb8);
    for (let i = 0; i < shootCount; i++) {
      const ang = startAng + (i / shootCount) * Math.PI * 2 + rng.range(-0.28, 0.28);
      const len = rng.range(0.28, 0.52);
      const h = rng.range(0.18, 0.38);
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(ca * 0.03, -0.04, sa * 0.03),
        new THREE.Vector3(ca * len * 0.55, h * 0.88, sa * len * 0.55),
        new THREE.Vector3(ca * len, h * 0.72, sa * len),
      ]);
      const shoot = createTaperedTubeGeo(curve, 4, 5, (t) => 0.032 * (1 - t * 0.55), true);
      paintVertexColors(shoot, (x, y, z, _nx, _ny, _nz, out) => {
        const t = THREE.MathUtils.clamp((Math.hypot(x, z) + Math.max(0, y)) / (len + h), 0, 1);
        out.copy(baseCol).lerp(saltCol, t);
      });
      parts.push(shoot);
    }
  } else {
    // Dry windswept desert bunchgrass tussock
    const bladeCount = rng.int(9, 13);
    const dryBase = new THREE.Color(0x7c6a4a);
    const dryTip = new THREE.Color(0xdcc999);
    for (let i = 0; i < bladeCount; i++) {
      const ang = startAng + (i / bladeCount) * Math.PI * 2 + rng.range(-0.25, 0.25);
      const len = rng.range(0.42, 0.72);
      const arch = rng.range(0.28, 0.52);
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(ca * 0.03, -0.04, sa * 0.03),
        new THREE.Vector3(ca * len * 0.45, arch, sa * len * 0.45),
        new THREE.Vector3(ca * len, arch * 0.52, sa * len),
      ]);
      const blade = createTaperedTubeGeo(curve, 5, 4, (t) => 0.026 * (1 - t * 0.82), true);
      paintVertexColors(blade, (x, y, z, _nx, _ny, _nz, out) => {
        const t = THREE.MathUtils.clamp((Math.hypot(x, z) + Math.max(0, y) * 0.8) / (len + 0.1), 0, 1);
        out.copy(dryBase).lerp(dryTip, t);
      });
      parts.push(blade);
    }
  }

  return mergePartGeometries(parts, true);
}
