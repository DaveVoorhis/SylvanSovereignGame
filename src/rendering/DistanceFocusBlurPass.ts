import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';

export interface DistanceFocusOptions {
  enableDof?: boolean;
  enableAo?: boolean;
  aoHalfRes?: boolean;
  dofHalfRes?: boolean;
}

export interface DistanceFocusParams {
  focusDistance: number;
  focusRange: number;
  maxBlur: number;
  horizonFadeStart: number;
  horizonFadeEnd: number;
  worldHorizonStart?: number;
  worldHorizonEnd?: number;
  horizonColor: THREE.Color;
  isPov: boolean;
  sunDirection?: THREE.Vector3;
  sunColor?: THREE.Color;
  daylight?: number;
  waterLevel?: number;
  fogDensity?: number;
  aoStrength?: number;
  mistStrength?: number;
  time?: number;
}

const VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const AO_COMMON_GLSL = /* glsl */ `
  #include <packing>

  uniform sampler2D tDepth;
  uniform float uNear;
  uniform float uFar;
  uniform float uInvAspect;
  uniform vec2 uProjScale;
  uniform vec2 uTexelSize;
  uniform float uAoStrength;

  float getViewDist(float rawDepth) {
    float viewZ = perspectiveDepthToViewZ(rawDepth, uNear, uFar);
    return -viewZ;
  }

  // Sky dome has depthWrite = false, so true sky pixels sit at the cleared depth (1.0 / uFar).
  // Tight threshold avoids falsely classifying mid-distance ocean & mountain geometry as sky.
  bool isSkyPixel(float rawDepth, float viewDist) {
    return rawDepth >= 0.999998 || viewDist >= uFar * 0.985;
  }

  vec3 getViewPos(vec2 uv, float rawDepth) {
    float viewZ = perspectiveDepthToViewZ(rawDepth, uNear, uFar);
    return vec3((uv * 2.0 - 1.0) * uProjScale * (-viewZ), viewZ);
  }

  // Edge-preserving view-space normal reconstruction from hardware depth buffer
  vec3 reconstructViewNormal(vec2 uv, vec3 centerPos) {
    vec2 dx = vec2(uTexelSize.x, 0.0);
    vec2 dy = vec2(0.0, uTexelSize.y);

    vec2 uvR = clamp(uv + dx, 0.001, 0.999);
    vec2 uvL = clamp(uv - dx, 0.001, 0.999);
    vec2 uvU = clamp(uv + dy, 0.001, 0.999);
    vec2 uvD = clamp(uv - dy, 0.001, 0.999);
    vec3 posR = getViewPos(uvR, texture2D(tDepth, uvR).x);
    vec3 posL = getViewPos(uvL, texture2D(tDepth, uvL).x);
    vec3 posU = getViewPos(uvU, texture2D(tDepth, uvU).x);
    vec3 posD = getViewPos(uvD, texture2D(tDepth, uvD).x);

    // Normalize finite-difference scale into ~O(1) units before crossing so high-DPI close-ups
    // never underflow dot(n, n) < 1e-10 and snap to a bogus camera-facing (0, 0, 1) normal.
    float invScale = 1.0 / max(-centerPos.z * uTexelSize.y, 1e-5);
    vec3 dPx = (abs(posR.z - centerPos.z) < abs(centerPos.z - posL.z) ? (posR - centerPos) : (centerPos - posL)) * invScale;
    vec3 dPy = (abs(posU.z - centerPos.z) < abs(centerPos.z - posD.z) ? (posU - centerPos) : (centerPos - posD)) * invScale;

    vec3 n = cross(dPx, dPy);
    float lenSq = dot(n, n);
    if (lenSq < 1e-10) return vec3(0.0, 0.0, 1.0);
    return n * inversesqrt(lenSq);
  }

  // Interleaved gradient noise for smooth, artifact-free per-pixel spiral rotation & dithering
  float interleavedGradientNoise(vec2 pixelCoord) {
    vec3 magic = vec3(0.06711056, 0.00583715, 52.9829189);
    return fract(magic.z * fract(dot(pixelCoord, magic.xy)));
  }

  // Depth-reconstructed Screen-Space Contact Ambient Occlusion (zero extra draw calls)
  float computeContactAO(vec2 uv, vec3 centerPos, float centerDist, float ign) {
    float distFade = 1.0 - smoothstep(85.0, 185.0, centerDist);
    if (distFade <= 0.001 || uAoStrength <= 0.001) return 1.0;

    vec3 viewN = reconstructViewNormal(uv, centerPos);
    float worldRadius = clamp(centerDist * 0.028, 0.28, 1.85);
    // Approximate screen-space UV radius from projected world radius
    float screenRadius = clamp((worldRadius / max(centerDist, 0.5)) * 0.62, 0.0035, 0.028);
    vec2 aspectScale = vec2(uInvAspect, 1.0);

    float occ = 0.0;
    // Incremental 2D rotation matrix for GOLDEN_ANGLE = 2.39996323 rad (avoids per-tap cos/sin)
    const mat2 GOLDEN_ROT = mat2(-0.73736888, 0.67549029, -0.67549029, -0.73736888);
    const float AO_SQRT_RADII[8] = float[8](
      0.2500000, 0.4330127, 0.5590170, 0.6614378,
      0.7500000, 0.8291562, 0.9013878, 0.9682458
    );
    float baseAngle = ign * 6.2831853;
    vec2 rotDir = vec2(cos(baseAngle), sin(baseAngle));

    for (int i = 0; i < 8; i++) {
      vec2 curDir = rotDir;
      rotDir = GOLDEN_ROT * rotDir;
      vec2 offset = curDir * (AO_SQRT_RADII[i] * screenRadius) * aspectScale;
      vec2 sUv = uv + offset;
      if (sUv.x <= 0.002 || sUv.x >= 0.998 || sUv.y <= 0.002 || sUv.y >= 0.998) continue;

      float sDepth = texture2D(tDepth, sUv).x;
      float sViewZ = perspectiveDepthToViewZ(sDepth, uNear, uFar);
      if (isSkyPixel(sDepth, -sViewZ)) continue;

      vec3 sPos = vec3((sUv * 2.0 - 1.0) * uProjScale * (-sViewZ), sViewZ);
      vec3 diff = sPos - centerPos;
      float dLenSq = dot(diff, diff);
      if (dLenSq < 1e-6) continue;
      float invLen = inversesqrt(dLenSq);
      float dLen = dLenSq * invLen;
      vec3 dir = diff * invLen;

      float ndotd = max(0.0, dot(viewN, dir) - 0.06);
      float rangeAtten = smoothstep(worldRadius * 2.2, worldRadius * 0.25, dLen);
      occ += ndotd * rangeAtten;
    }

    float ao = 1.0 - clamp((occ / 8.0) * 1.95 * uAoStrength * distFade, 0.0, 0.58);
    return ao;
  }
`;

const HALF_RES_AO_FRAGMENT_SHADER = /* glsl */ `
  varying vec2 vUv;
  ${AO_COMMON_GLSL}

  void main() {
    float centerDepth = texture2D(tDepth, vUv).x;
    float centerDist = getViewDist(centerDepth);
    if (isSkyPixel(centerDepth, centerDist) || centerDist >= 185.0 || uAoStrength <= 0.001) {
      gl_FragColor = vec4(1.0);
      return;
    }
    vec3 viewPos = vec3((vUv * 2.0 - 1.0) * uProjScale * centerDist, -centerDist);
    float radialDist = length(viewPos);
    float ign = interleavedGradientNoise(gl_FragCoord.xy);
    float ao = computeContactAO(vUv, viewPos, radialDist, ign);
    gl_FragColor = vec4(ao, ao, ao, 1.0);
  }
`;

const HALF_RES_DOF_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform float uFocusDistance;
  uniform float uFocusRange;
  uniform float uMaxBlur;
  uniform float uIsPov;
  uniform int uTaps;
  varying vec2 vUv;
  ${AO_COMMON_GLSL}

  float computeCoC(float viewDist, float rawDepth) {
    if (isSkyPixel(rawDepth, viewDist)) {
      return mix(0.28, 0.72, uIsPov);
    }
    float farStart = uFocusDistance + uFocusRange * 0.55;
    float farEnd = uFocusDistance + uFocusRange * 3.1;
    float farCoc = smoothstep(farStart, farEnd, viewDist);
    float nearCoc = uIsPov * smoothstep(2.2, 0.35, viewDist) * 0.45;
    return clamp(max(farCoc, nearCoc), 0.0, 1.0);
  }

  void main() {
    vec4 centerColor = texture2D(tDiffuse, vUv);
    float centerDepth = texture2D(tDepth, vUv).x;
    float centerDist = getViewDist(centerDepth);
    if (isSkyPixel(centerDepth, centerDist)) {
      gl_FragColor = vec4(centerColor.rgb, 0.0);
      return;
    }
    float centerCoc = computeCoC(centerDist, centerDepth);
    if (centerCoc <= 0.02 || uMaxBlur <= 0.00015) {
      gl_FragColor = vec4(centerColor.rgb, 0.0);
      return;
    }

    float ign = interleavedGradientNoise(gl_FragCoord.xy);
    float blurRadius = centerCoc * uMaxBlur;
    vec2 aspectScale = vec2(uInvAspect, 1.0);
    const float GOLDEN_ANGLE = 2.39996323;
    const mat2 GOLDEN_ROT = mat2(-0.73736888, 0.67549029, -0.67549029, -0.73736888);
    int effectiveTaps = min(max(uTaps, 6), 14);
    float tapCountF = float(effectiveTaps);
    float startTheta = 0.5 * GOLDEN_ANGLE + ign * 6.2831853;
    vec2 rotDir = vec2(cos(startTheta), sin(startTheta));

    vec3 accum = centerColor.rgb;
    float totalWeight = 1.0;
    for (int i = 0; i < 14; i++) {
      if (i >= effectiveTaps) break;
      float fi = float(i) + 0.5;
      float r = sqrt(fi / tapCountF);
      vec2 offset = rotDir * (r * blurRadius) * aspectScale;
      rotDir = GOLDEN_ROT * rotDir;
      vec2 sampleUv = clamp(vUv + offset, vec2(0.001), vec2(0.999));

      float sampleDepth = texture2D(tDepth, sampleUv).x;
      float sampleDist = getViewDist(sampleDepth);
      float sampleCoc = computeCoC(sampleDist, sampleDepth);

      // Prevent crisp foreground silhouettes from bleeding onto soft distant landscapes
      float behindOrSame = smoothstep(-2.0, 4.0, sampleDist - centerDist);
      float weight = mix(sampleCoc, 1.0, behindOrSame) * (0.35 + 0.65 * (1.0 - r * 0.45));

      vec3 sampleRgb = texture2D(tDiffuse, sampleUv).rgb;
      accum += sampleRgb * weight;
      totalWeight += weight;
    }

    gl_FragColor = vec4(accum / totalWeight, smoothstep(0.02, 0.22, centerCoc));
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform sampler2D tAo;
  uniform sampler2D tDof;
  uniform float uAspect;
  uniform mat4 uInvProjectionMatrix;
  uniform mat4 uCameraWorldMatrix;
  uniform float uFocusDistance;
  uniform float uFocusRange;
  uniform float uMaxBlur;
  uniform float uHorizonFadeStart;
  uniform float uHorizonFadeEnd;
  uniform float uWorldHorizonStart;
  uniform float uWorldHorizonEnd;
  uniform vec3 uHorizonColor;
  uniform vec3 uSunDirection;
  uniform vec3 uSunColor;
  uniform float uDaylight;
  uniform float uWaterLevel;
  uniform float uFogDensity;
  uniform float uMistStrength;
  uniform float uIsPov;
  uniform float uEnableDof;
  uniform float uEnableAo;
  uniform float uUseExternalAo;
  uniform float uUseExternalDof;
  uniform int uTaps;

  varying vec2 vUv;

  ${AO_COMMON_GLSL}

  // Natural optical Depth-of-Field (no miniature tilt-shift blur in orbit mode)
  float computeCoC(float viewDist, float rawDepth) {
    if (isSkyPixel(rawDepth, viewDist)) {
      return mix(0.28, 0.72, uIsPov);
    }
    float farStart = uFocusDistance + uFocusRange * 0.55;
    float farEnd = uFocusDistance + uFocusRange * 3.1;
    float farCoc = smoothstep(farStart, farEnd, viewDist);

    // Subtle foreground lens blur in creature POV only
    float nearCoc = uIsPov * smoothstep(2.2, 0.35, viewDist) * 0.45;
    return clamp(max(farCoc, nearCoc), 0.0, 1.0);
  }

  void main() {
    vec4 centerColor = texture2D(tDiffuse, vUv);
    float centerDepth = texture2D(tDepth, vUv).x;
    float centerDist = getViewDist(centerDepth);
    bool centerIsSky = isSkyPixel(centerDepth, centerDist);
    float ign = interleavedGradientNoise(gl_FragCoord.xy);

    vec3 accum = centerColor.rgb;
    float totalWeight = 1.0;

    if (!centerIsSky && uEnableDof > 0.5 && uMaxBlur > 0.00015) {
      float centerCoc = computeCoC(centerDist, centerDepth);
      if (centerCoc > 0.02) {
        if (uUseExternalDof > 0.5) {
          vec4 dofSample = texture2D(tDof, vUv);
          float dofMix = smoothstep(0.02, 0.24, centerCoc) * dofSample.a;
          accum = mix(centerColor.rgb, dofSample.rgb, dofMix);
        } else {
          float blurRadius = centerCoc * uMaxBlur;
          vec2 aspectScale = vec2(uInvAspect, 1.0);
          const float GOLDEN_ANGLE = 2.39996323;
          const mat2 GOLDEN_ROT = mat2(-0.73736888, 0.67549029, -0.67549029, -0.73736888);
          float tapCountF = float(max(uTaps, 6));
          float startTheta = 0.5 * GOLDEN_ANGLE + ign * 6.2831853;
          vec2 rotDir = vec2(cos(startTheta), sin(startTheta));

          for (int i = 0; i < 20; i++) {
            if (i >= uTaps) break;
            float fi = float(i) + 0.5;
            float r = sqrt(fi / tapCountF);
            vec2 offset = rotDir * (r * blurRadius) * aspectScale;
            rotDir = GOLDEN_ROT * rotDir;
            vec2 sampleUv = clamp(vUv + offset, vec2(0.001), vec2(0.999));

            float sampleDepth = texture2D(tDepth, sampleUv).x;
            float sampleDist = getViewDist(sampleDepth);
            float sampleCoc = computeCoC(sampleDist, sampleDepth);

            // Prevent crisp foreground silhouettes from bleeding onto soft distant landscapes
            float behindOrSame = smoothstep(-2.0, 4.0, sampleDist - centerDist);
            float weight = mix(sampleCoc, 1.0, behindOrSame) * (0.35 + 0.65 * (1.0 - r * 0.45));

            vec3 sampleRgb = texture2D(tDiffuse, sampleUv).rgb;
            accum += sampleRgb * weight;
            totalWeight += weight;
          }
        }
      }
    }

    vec3 color = accum / totalWeight;

    // Contact Ambient Occlusion + Height Valley Mist + Mie Atmospheric In-Scattering
    if (!centerIsSky) {
      vec3 viewPos = vec3((vUv * 2.0 - 1.0) * uProjScale * centerDist, -centerDist);
      float radialDist = length(viewPos);

      // 1. Grounded crevice/contact AO around roots, paws, boulders, foundations, and eaves
      if (uEnableAo > 0.5 && uAoStrength > 0.001) {
        float ao = uUseExternalAo > 0.5
          ? texture2D(tAo, vUv).r
          : computeContactAO(vUv, viewPos, radialDist, ign);
        // Tint occluded crevices subtly toward cool ambient sky rather than muddy black
        vec3 aoTint = mix(vec3(0.76, 0.80, 0.86), vec3(1.0), ao);
        color *= mix(vec3(ao), aoTint, 0.25);
      }

      // 2. World-space height-based river valley mist & warm Mie sun forward-scattering
      vec3 worldPos = (uCameraWorldMatrix * vec4(viewPos, 1.0)).xyz;
      vec3 camPos = uCameraWorldMatrix[3].xyz;
      vec3 rayDir = normalize(worldPos - camPos);
      float underwaterCam = smoothstep(0.0, 0.05, uWaterLevel - camPos.y);

      float heightAboveWater = max(0.0, worldPos.y - (uWaterLevel + 0.5));
      float valleyHeightFactor = exp(-heightAboveWater * 0.085);
      float valleyDistFactor = 1.0 - exp(-max(0.0, centerDist - 18.0) * (0.0022 + uMistStrength * 0.0055));
      float valleyMist = clamp(valleyHeightFactor * valleyDistFactor * uMistStrength, 0.0, 0.68) * (1.0 - underwaterCam);

      vec3 sunDir = uSunDirection;
      float sunDot = max(dot(rayDir, sunDir), 0.0);
      float mieScatter = pow(sunDot, 7.0) * uDaylight * 0.48;
      vec3 mistColor = mix(uHorizonColor, uSunColor * 1.15, clamp(mieScatter, 0.0, 0.65));

      color = mix(color, mistColor, valleyMist);

      // Subtle aerial sun haze across mid-to-far woodland ridges looking toward the sun
      float aerialFactor = smoothstep(55.0, 420.0, radialDist) * (1.0 - underwaterCam);
      color += uSunColor * pow(sunDot, 10.0) * aerialFactor * uDaylight * (0.045 + uFogDensity * 8.0);

      // Flat planar oceanic horizon dissolve (view-Z matches FogExp2 and stays level across the FOV)
      // plus a far inscribed perimeter safety fade; converges to exact uHorizonColor at full mist.
      float camHorizonMist = smoothstep(uHorizonFadeStart, uHorizonFadeEnd, centerDist);
      float worldEdgeMist = smoothstep(uWorldHorizonStart, uWorldHorizonEnd, length(worldPos.xz));
      float horizonMist = clamp(max(camHorizonMist, worldEdgeMist), 0.0, 1.0) * (1.0 - underwaterCam);
      vec3 horizonTint = mix(mistColor, uHorizonColor, smoothstep(0.20, 0.90, horizonMist));
      color = mix(color, horizonTint, horizonMist);

      // 3. Underwater optical absorption & sunlit teal river haze when Eye View is submerged (e.g. River Koi)
      if (underwaterCam > 0.001) {
        vec3 uwFogCol = mix(vec3(0.024, 0.095, 0.115), vec3(0.068, 0.285, 0.275), uDaylight);
        vec3 uwSunGlow = uSunColor * pow(sunDot, 5.0) * uDaylight * 0.14;
        float uwDistFog = 1.0 - exp(-centerDist * 0.088);
        color *= mix(vec3(1.0), vec3(0.76, 0.96, 0.98), underwaterCam * 0.52);
        color = mix(color, uwFogCol + uwSunGlow, clamp(uwDistFog * underwaterCam * 0.92, 0.0, 0.94));
      }
    } else {
      vec3 camPosSky = uCameraWorldMatrix[3].xyz;
      float underwaterSky = smoothstep(0.0, 0.05, uWaterLevel - camPosSky.y);
      if (underwaterSky > 0.001) {
        vec3 uwSkyTint = mix(vec3(0.04, 0.14, 0.16), vec3(0.10, 0.34, 0.34), uDaylight);
        color = mix(color, mix(color * vec3(0.76, 0.96, 0.98), uwSkyTint, 0.28), underwaterSky);
      }
    }

    // Gentle natural optical lens vignette (very restrained, never heavy cartoon border)
    vec2 vigUv = vUv * 2.0 - 1.0;
    float vig = 1.0 - dot(vigUv, vigUv) * 0.055;
    color *= clamp(vig, 0.88, 1.0);

    // Subtle filmic micro-dither to prevent 8-bit sky & valley-fog color banding
    color += (ign - 0.5) * 0.0028;

    gl_FragColor = vec4(max(color, vec3(0.0)), centerColor.a);
  }
`;

/**
 * Hardware-depth-driven Natural Realism Post-Processing Pass:
 * - Depth-reconstructed Screen-Space Contact AO (zero extra scene draw calls, optional half-res pass)
 * - Exponential world-height valley mist & Mie sun forward-scattering
 * - Physically motivated optical Depth-of-Field (without miniature tilt-shift, skipping sky pixels)
 * - Seamless infinite horizon dissolve & anti-banding filmic micro-dither
 */
export class DistanceFocusBlurPass extends Pass {
  readonly material: THREE.ShaderMaterial;
  private readonly fsQuad: FullScreenQuad;
  private enableDof: boolean;
  private enableAo: boolean;
  private aoHalfRes: boolean;
  private dofHalfRes: boolean;
  private aoTarget: THREE.WebGLRenderTarget | null = null;
  private aoMaterial: THREE.ShaderMaterial | null = null;
  private aoQuad: FullScreenQuad | null = null;
  private dofTarget: THREE.WebGLRenderTarget | null = null;
  private dofMaterial: THREE.ShaderMaterial | null = null;
  private dofQuad: FullScreenQuad | null = null;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    taps = 16,
    options?: DistanceFocusOptions,
  ) {
    super();
    this.needsSwap = true;
    this.enableDof = options?.enableDof ?? true;
    this.enableAo = options?.enableAo ?? true;
    this.aoHalfRes = options?.aoHalfRes ?? false;
    this.dofHalfRes = options?.dofHalfRes ?? this.aoHalfRes;

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tDepth: { value: null },
        tAo: { value: null },
        tDof: { value: null },
        uNear: { value: camera.near },
        uFar: { value: camera.far },
        uAspect: { value: camera.aspect },
        uInvAspect: { value: 1 / Math.max(0.5, camera.aspect) },
        uProjScale: {
          value: new THREE.Vector2(
            camera.projectionMatrixInverse.elements[0] || Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) * camera.aspect,
            camera.projectionMatrixInverse.elements[5] || Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)),
          ),
        },
        uTexelSize: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
        uInvProjectionMatrix: { value: new THREE.Matrix4() },
        uCameraWorldMatrix: { value: new THREE.Matrix4() },
        uFocusDistance: { value: 55.0 },
        uFocusRange: { value: 44.0 },
        uMaxBlur: { value: 0.0035 },
        uHorizonFadeStart: { value: 2400.0 },
        uHorizonFadeEnd: { value: 5800.0 },
        uWorldHorizonStart: { value: 6260.0 },
        uWorldHorizonEnd: { value: 7060.0 },
        uHorizonColor: { value: new THREE.Color(0xa9cee8) },
        uSunDirection: { value: new THREE.Vector3(0.5, 0.7, 0.4).normalize() },
        uSunColor: { value: new THREE.Color(0xfff1d8) },
        uDaylight: { value: 1.0 },
        uWaterLevel: { value: 1.5 },
        uFogDensity: { value: 0.0006 },
        uAoStrength: { value: 0.85 },
        uMistStrength: { value: 0.45 },
        uIsPov: { value: 0.0 },
        uEnableDof: { value: this.enableDof ? 1.0 : 0.0 },
        uEnableAo: { value: this.enableAo ? 1.0 : 0.0 },
        uUseExternalAo: { value: 0.0 },
        uUseExternalDof: { value: 0.0 },
        uTaps: { value: Math.max(6, Math.min(20, taps)) },
      },
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
    });

    this.fsQuad = new FullScreenQuad(this.material);
  }

  setTaps(taps: number): void {
    this.material.uniforms.uTaps.value = Math.max(6, Math.min(20, taps));
  }

  setOptions(options: DistanceFocusOptions & { taps?: number }): void {
    if (options.taps !== undefined) {
      this.setTaps(options.taps);
    }
    if (options.enableDof !== undefined) {
      this.enableDof = options.enableDof;
      this.material.uniforms.uEnableDof.value = this.enableDof ? 1.0 : 0.0;
    }
    if (options.enableAo !== undefined) {
      this.enableAo = options.enableAo;
      this.material.uniforms.uEnableAo.value = this.enableAo ? 1.0 : 0.0;
    }
    if (options.aoHalfRes !== undefined) {
      this.aoHalfRes = options.aoHalfRes;
      if (!this.aoHalfRes) {
        this.material.uniforms.uUseExternalAo.value = 0.0;
      }
    }
    if (options.dofHalfRes !== undefined) {
      this.dofHalfRes = options.dofHalfRes;
      if (!this.dofHalfRes) {
        this.material.uniforms.uUseExternalDof.value = 0.0;
      }
    }
  }

  /** Returns pass ShaderMaterials (including active half-res AO/DOF shaders) for startup warmup. */
  getWarmupMaterials(width = 1280, height = 720): THREE.Material[] {
    if (this.aoHalfRes && this.enableAo) {
      this.ensureHalfResAoResources(width, height);
    }
    if (this.dofHalfRes && this.enableDof) {
      this.ensureHalfResDofResources(width, height, THREE.HalfFloatType);
    }
    const mats: THREE.Material[] = [this.material];
    if (this.aoMaterial) mats.push(this.aoMaterial);
    if (this.dofMaterial) mats.push(this.dofMaterial);
    return mats;
  }

  updateParams(params: DistanceFocusParams): void {
    const u = this.material.uniforms;
    u.uFocusDistance.value = params.focusDistance;
    u.uFocusRange.value = params.focusRange;
    u.uMaxBlur.value = params.maxBlur;
    u.uHorizonFadeStart.value = params.horizonFadeStart;
    u.uHorizonFadeEnd.value = params.horizonFadeEnd;
    if (params.worldHorizonStart !== undefined) {
      u.uWorldHorizonStart.value = params.worldHorizonStart;
    }
    if (params.worldHorizonEnd !== undefined) {
      u.uWorldHorizonEnd.value = params.worldHorizonEnd;
    }
    (u.uHorizonColor.value as THREE.Color).copy(params.horizonColor);
    u.uIsPov.value = params.isPov ? 1.0 : 0.0;
    u.uNear.value = this.camera.near;
    u.uFar.value = this.camera.far;
    u.uAspect.value = this.camera.aspect;
    u.uInvAspect.value = 1 / Math.max(0.5, this.camera.aspect);

    if (params.sunDirection) {
      (u.uSunDirection.value as THREE.Vector3).copy(params.sunDirection).normalize();
    }
    if (params.sunColor) {
      (u.uSunColor.value as THREE.Color).copy(params.sunColor);
    }
    if (params.daylight !== undefined) {
      u.uDaylight.value = params.daylight;
    }
    if (params.waterLevel !== undefined) {
      u.uWaterLevel.value = params.waterLevel;
    }
    if (params.fogDensity !== undefined) {
      u.uFogDensity.value = params.fogDensity;
    }
    if (params.aoStrength !== undefined) {
      u.uAoStrength.value = params.aoStrength;
    }
    if (params.mistStrength !== undefined) {
      u.uMistStrength.value = params.mistStrength;
    }
  }

  private ensureHalfResAoResources(fullWidth: number, fullHeight: number): void {
    const halfW = Math.max(1, Math.floor(fullWidth * 0.5));
    const halfH = Math.max(1, Math.floor(fullHeight * 0.5));

    if (!this.aoTarget) {
      this.aoTarget = new THREE.WebGLRenderTarget(halfW, halfH, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
        depthBuffer: false,
        stencilBuffer: false,
      });
    } else if (this.aoTarget.width !== halfW || this.aoTarget.height !== halfH) {
      this.aoTarget.setSize(halfW, halfH);
    }

    if (!this.aoMaterial) {
      const u = this.material.uniforms;
      this.aoMaterial = new THREE.ShaderMaterial({
        uniforms: {
          tDepth: { value: null },
          uNear: { value: u.uNear.value },
          uFar: { value: u.uFar.value },
          uInvAspect: { value: u.uInvAspect.value },
          uProjScale: { value: (u.uProjScale.value as THREE.Vector2).clone() },
          uTexelSize: { value: (u.uTexelSize.value as THREE.Vector2).clone() },
          uAoStrength: { value: u.uAoStrength.value },
        },
        vertexShader: VERTEX_SHADER,
        fragmentShader: HALF_RES_AO_FRAGMENT_SHADER,
        depthTest: false,
        depthWrite: false,
      });
      this.aoQuad = new FullScreenQuad(this.aoMaterial);
    }
  }

  private ensureHalfResDofResources(
    fullWidth: number,
    fullHeight: number,
    textureType: THREE.TextureDataType,
  ): void {
    const halfW = Math.max(1, Math.floor(fullWidth * 0.5));
    const halfH = Math.max(1, Math.floor(fullHeight * 0.5));

    if (!this.dofTarget || this.dofTarget.texture.type !== textureType) {
      this.dofTarget?.dispose();
      this.dofTarget = new THREE.WebGLRenderTarget(halfW, halfH, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: textureType,
        depthBuffer: false,
        stencilBuffer: false,
      });
    } else if (this.dofTarget.width !== halfW || this.dofTarget.height !== halfH) {
      this.dofTarget.setSize(halfW, halfH);
    }

    if (!this.dofMaterial) {
      const u = this.material.uniforms;
      this.dofMaterial = new THREE.ShaderMaterial({
        uniforms: {
          tDiffuse: { value: null },
          tDepth: { value: null },
          uNear: { value: u.uNear.value },
          uFar: { value: u.uFar.value },
          uInvAspect: { value: u.uInvAspect.value },
          uProjScale: { value: (u.uProjScale.value as THREE.Vector2).clone() },
          uTexelSize: { value: (u.uTexelSize.value as THREE.Vector2).clone() },
          uAoStrength: { value: 0.0 },
          uFocusDistance: { value: u.uFocusDistance.value },
          uFocusRange: { value: u.uFocusRange.value },
          uMaxBlur: { value: u.uMaxBlur.value },
          uIsPov: { value: u.uIsPov.value },
          uTaps: { value: u.uTaps.value },
        },
        vertexShader: VERTEX_SHADER,
        fragmentShader: HALF_RES_DOF_FRAGMENT_SHADER,
        depthTest: false,
        depthWrite: false,
      });
      this.dofQuad = new FullScreenQuad(this.dofMaterial);
    }
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    const u = this.material.uniforms;
    u.tDiffuse.value = readBuffer.texture;
    u.tDepth.value = readBuffer.depthTexture;
    u.uNear.value = this.camera.near;
    u.uFar.value = this.camera.far;
    u.uAspect.value = this.camera.aspect;
    u.uInvAspect.value = 1 / Math.max(0.5, this.camera.aspect);
    (u.uInvProjectionMatrix.value as THREE.Matrix4).copy(this.camera.projectionMatrixInverse);
    (u.uProjScale.value as THREE.Vector2).set(
      this.camera.projectionMatrixInverse.elements[0],
      this.camera.projectionMatrixInverse.elements[5],
    );
    (u.uCameraWorldMatrix.value as THREE.Matrix4).copy(this.camera.matrixWorld);
    if (readBuffer.width > 0 && readBuffer.height > 0) {
      (u.uTexelSize.value as THREE.Vector2).set(1 / readBuffer.width, 1 / readBuffer.height);
    }

    const useHalfResAo =
      this.aoHalfRes &&
      this.enableAo &&
      (u.uAoStrength.value as number) > 0.001 &&
      Boolean(readBuffer.depthTexture) &&
      readBuffer.width > 1 &&
      readBuffer.height > 1;

    if (useHalfResAo) {
      this.ensureHalfResAoResources(readBuffer.width, readBuffer.height);
      if (this.aoMaterial && this.aoQuad && this.aoTarget) {
        const au = this.aoMaterial.uniforms;
        au.tDepth.value = readBuffer.depthTexture;
        au.uNear.value = this.camera.near;
        au.uFar.value = this.camera.far;
        au.uInvAspect.value = u.uInvAspect.value;
        (au.uProjScale.value as THREE.Vector2).copy(u.uProjScale.value as THREE.Vector2);
        (au.uTexelSize.value as THREE.Vector2).copy(u.uTexelSize.value as THREE.Vector2);
        au.uAoStrength.value = u.uAoStrength.value;

        renderer.setRenderTarget(this.aoTarget);
        this.aoQuad.render(renderer);

        u.tAo.value = this.aoTarget.texture;
        u.uUseExternalAo.value = 1.0;
      } else {
        u.uUseExternalAo.value = 0.0;
      }
    } else {
      u.uUseExternalAo.value = 0.0;
    }

    // Half-resolution DoF bokeh pass cuts Eye View fragment work by ~4x (where wide lens blur
    // covers ~95% of non-sky pixels) while full-res CoC compositing keeps in-focus subjects razor sharp.
    const isPov = (u.uIsPov.value as number) > 0.5;
    const useHalfResDof =
      (this.dofHalfRes || isPov) &&
      this.enableDof &&
      (u.uMaxBlur.value as number) > 0.00015 &&
      Boolean(readBuffer.depthTexture) &&
      readBuffer.width > 1 &&
      readBuffer.height > 1;

    if (useHalfResDof) {
      this.ensureHalfResDofResources(
        readBuffer.width,
        readBuffer.height,
        readBuffer.texture.type,
      );
      if (this.dofMaterial && this.dofQuad && this.dofTarget) {
        const du = this.dofMaterial.uniforms;
        du.tDiffuse.value = readBuffer.texture;
        du.tDepth.value = readBuffer.depthTexture;
        du.uNear.value = this.camera.near;
        du.uFar.value = this.camera.far;
        du.uInvAspect.value = u.uInvAspect.value;
        (du.uProjScale.value as THREE.Vector2).copy(u.uProjScale.value as THREE.Vector2);
        (du.uTexelSize.value as THREE.Vector2).copy(u.uTexelSize.value as THREE.Vector2);
        du.uFocusDistance.value = u.uFocusDistance.value;
        du.uFocusRange.value = u.uFocusRange.value;
        du.uMaxBlur.value = u.uMaxBlur.value;
        du.uIsPov.value = u.uIsPov.value;
        du.uTaps.value = u.uTaps.value;

        renderer.setRenderTarget(this.dofTarget);
        this.dofQuad.render(renderer);

        u.tDof.value = this.dofTarget.texture;
        u.uUseExternalDof.value = 1.0;
      } else {
        u.uUseExternalDof.value = 0.0;
      }
    } else {
      u.uUseExternalDof.value = 0.0;
    }

    if (this.renderToScreen) {
      renderer.setRenderTarget(null);
      this.fsQuad.render(renderer);
    } else {
      renderer.setRenderTarget(writeBuffer);
      if (this.clear) renderer.clear();
      this.fsQuad.render(renderer);
    }
  }

  override setSize(width: number, height: number): void {
    if (height > 0 && width > 0) {
      const aspect = width / height;
      this.material.uniforms.uAspect.value = aspect;
      this.material.uniforms.uInvAspect.value = 1 / Math.max(0.5, aspect);
      (this.material.uniforms.uTexelSize.value as THREE.Vector2).set(1 / width, 1 / height);
      if (this.aoTarget) {
        this.aoTarget.setSize(
          Math.max(1, Math.floor(width * 0.5)),
          Math.max(1, Math.floor(height * 0.5)),
        );
      }
      if (this.dofTarget) {
        this.dofTarget.setSize(
          Math.max(1, Math.floor(width * 0.5)),
          Math.max(1, Math.floor(height * 0.5)),
        );
      }
    }
  }

  override dispose(): void {
    this.aoTarget?.dispose();
    this.aoTarget = null;
    this.aoMaterial?.dispose();
    this.aoMaterial = null;
    this.aoQuad?.dispose();
    this.aoQuad = null;
    this.dofTarget?.dispose();
    this.dofTarget = null;
    this.dofMaterial?.dispose();
    this.dofMaterial = null;
    this.dofQuad?.dispose();
    this.dofQuad = null;
    this.material.dispose();
    this.fsQuad.dispose();
  }
}
