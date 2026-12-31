import { Data3DTexture, LinearFilter, RedFormat, RepeatWrapping } from 'three';
import { NECK, TORSO_HALF } from '../../../shared/cuts.js';
import { MAX_WOUNDS } from '../../../shared/weapons.js';

// Bodies are solid. Damage lives in the resting (T-pose) body, so a wound stays put however the body moves. Where skin
// is open, the pixel's line of sight is followed to the first solid point behind the opening, and that point is
// painted as whatever is there: fat, muscle, bone, organ. Nothing inside exists as geometry, so it costs nothing until
// it shows, and there is no empty space to look into.
export const MAX_CUTS = 4;

const PARS = `
  uniform vec4 uWound[${MAX_WOUNDS}]; // center, radius (negative: a dent and a bruise)
  uniform vec4 uAxis[${MAX_WOUNDS}]; // direction and how much longer the wound is that way
  uniform int uWounds;
  varying vec3 vRest;`;

const FRAGMENT = `
  uniform vec4 uCut[${MAX_CUTS}]; // plane; beyond it is off
  uniform vec4 uCutInfo[${MAX_CUTS}]; // part, roughness, 1 if this model is the piece that came off, 1 if bandaged
  uniform vec3 uTakes[${MAX_CUTS}]; // whether a torso cut also takes the head, left arm, right arm
  uniform int uCuts;
  uniform int uPatched; // bit per wound
  uniform float uHide;
  uniform sampler3D uNoise;
  uniform sampler3D uSolid; // above 0.5 inside the body
  uniform vec3 uSolidMin;
  uniform vec3 uSolidSize;
  varying vec3 vCamera; // camera, in this point's resting space
  varying vec2 vDepth;
  uniform float uMelt; // 0 to 1: how far the body has run down
  uniform float uAcid; // 0 to 1: how much of the skin is eaten away
  float seen; // where on the line from the camera (0) to this fragment (1) the solid begins
  float gleam;

  float noise(vec3 p) { return textureLod(uNoise, p / 32.0, 0.0).r; }
  float partOf(vec3 p) { return abs(p.x) > ${TORSO_HALF} ? (p.x < 0.0 ? 2.0 : 3.0) : p.y > ${NECK} ? 0.0 : 1.0; }
  float beyond(int i, vec3 p, float ragged) {
    float torn = ragged * uCutInfo[i].y * (0.012 * sin(p.y * 260.0 + p.z * 190.0) + 0.009 * sin(p.z * 410.0 - p.x * 230.0));
    return dot(uCut[i].xyz, p) - uCut[i].w + torn;
  }
  bool comesOff(int i, vec3 p, float ragged) {
    // One expression: Direct3D compilers get early returns inside loops wrong.
    float part = partOf(p), own = uCutInfo[i].x;
    float taken = abs(own - 1.0) > 0.5 ? 0.0 : part < 0.5 ? uTakes[i].x : part < 2.5 ? uTakes[i].y : uTakes[i].z;
    return (abs(part - own) < 0.5 ? beyond(i, p, ragged) : taken - 0.5) > 0.0;
  }
  bool gone(vec3 p, float ragged) {
    bool off = false;
    for (int i = 0; i < ${MAX_CUTS}; i++) if (i < uCuts && comesOff(i, p, ragged) != (uCutInfo[i].z > 0.5)) off = true;
    return off;
  }
  float segmentOf(vec3 p) { return abs(p.x) < ${TORSO_HALF} ? 0.0 : abs(p.x) < 0.408 ? 1.0 : abs(p.x) < 0.72 ? 2.0 : 3.0; }
  // Where the line of sight enters the solid through a cut (1 if it does not).
  float entrance(vec3 look) {
    float first = 1.0;
    vec3 ahead = normalize(look) * 0.003;
    // A cut through the chest also opens the body where a part it leaves behind begins: the last three planes.
    for (int i = 0; i < ${MAX_CUTS + 3}; i++) {
      vec4 plane = i < ${MAX_CUTS} ? uCut[min(i, ${MAX_CUTS - 1})] : i == ${MAX_CUTS} ? vec4(1.0, 0.0, 0.0, ${TORSO_HALF}) : i == ${MAX_CUTS + 1} ? vec4(-1.0, 0.0, 0.0, ${TORSO_HALF}) : vec4(0.0, 1.0, 0.0, ${NECK});
      float eye = dot(plane.xyz, vCamera) - plane.w, here = dot(plane.xyz, vRest) - plane.w, t = eye / (eye - here);
      vec3 p = vCamera + look * t;
      // Another bone may point elsewhere, so only trust this one's space near its own part of the body.
      bool valid = (i >= uCuts && i < ${MAX_CUTS} ? 0.0 : 1.0) > 0.5 && eye * here < 0.0 && t < first && (segmentOf(p) == segmentOf(vRest) || distance(p, vRest) < 0.13);
      if (valid && textureLod(uSolid, (p - uSolidMin) / uSolidSize, 0.0).r > 0.5 && gone(p - ahead, 0.0) && !gone(p + ahead, 0.0)) first = t;
    }
    return first;
  }
  vec3 toWound(int i, vec3 p) {
    vec3 d = p - uWound[i].xyz;
    return d - uAxis[i].xyz * dot(d, uAxis[i].xyz) * (1.0 - 1.0 / uAxis[i].w);
  }
  float tube(vec2 p, vec2 at, float r) { return distance(p, at) - r; }

  // What the body is made of at a resting point.
  vec3 flesh(vec3 p) {
    float grain = noise(p * 95.0), part = partOf(p);
    vec3 fat = mix(vec3(0.62, 0.36, 0.15), vec3(0.7, 0.45, 0.24), grain);
    gleam = 0.8;
  #ifdef MONSTER
    float vein = smoothstep(0.62, 0.7, noise(p * 26.0));
    return mix(mix(vec3(0.2, 0.012, 0.03), vec3(0.42, 0.04, 0.07), grain), vec3(0.06, 0.0, 0.035), vein);
  #else
    float a = abs(p.x), strand = part > 1.5 ? sin(p.y * 520.0) * sin(p.z * 480.0 + a * 25.0) : sin(p.x * 330.0 + p.y * 60.0) * sin(p.z * 360.0);
    vec3 c = mix(vec3(0.23, 0.009, 0.01), vec3(0.47, 0.045, 0.035), 0.35 * grain + 0.35 + 0.3 * strand);
    c = mix(c, fat, 0.55 * smoothstep(0.7, 0.78, noise(p * 48.0 + 9.0)));
    vec3 bone = mix(vec3(0.72, 0.6, 0.4), vec3(0.62, 0.32, 0.2), 0.6 * grain), marrow = vec3(0.3, 0.02, 0.02);
    if (part > 1.5) {
      vec2 q = p.yz, middle = vec2(0.22, a < 0.408 ? mix(0.01, 0.052, clamp((a - 0.12) / 0.288, 0.0, 1.0)) : 0.049);
      c = mix(c, fat, smoothstep(0.036, 0.046, distance(q, middle)) * 0.75);
      float d = a < 0.4 ? tube(q, middle, 0.0155) : a < 0.72 ? min(tube(q, middle + vec2(0.0115, 0.0), 0.0095), tube(q, middle - vec2(0.0115, 0.0), 0.0095)) : abs(sin(p.z * 190.0)) * 0.016 - 0.007;
      if (d < 0.0) c = d < -0.0065 ? mix(marrow, bone, 0.2) : bone;
      else c *= 0.6 + 0.4 * smoothstep(0.0, 0.004, d);
      if (d < 0.0) gleam = 0.35;
    } else if (part > 0.5) {
      float shell = length(vec2(p.x / 0.1, p.z / 0.094)), rib = fract((p.y - 0.05 + p.z * 0.3) / 0.034);
      c = mix(c, fat, 0.6 * smoothstep(1.2, 1.32, shell));
      if (p.y > 0.04 && abs(shell - 1.0) < 0.1 && rib < 0.42) { c = bone; gleam = 0.35; }
      if (shell < 0.88) {
        if (p.y > 0.055) {
          c = mix(vec3(0.42, 0.1, 0.1), vec3(0.55, 0.2, 0.19), noise(p * 70.0)); // lungs
          if (abs(p.x) < 0.016) c = vec3(0.2, 0.01, 0.012);
          float heart = length((p - vec3(-0.02, 0.13, -0.035)) / vec3(0.036, 0.046, 0.036));
          if (heart < 1.0) c = heart > 0.62 ? vec3(0.33, 0.014, 0.018) : vec3(0.09, 0.0, 0.004);
        } else {
          float loops = sin(p.x * 150.0 + 2.5 * sin(p.y * 105.0)) * sin(p.z * 140.0 + 2.5 * sin(p.x * 95.0) + p.y * 60.0);
          c = mix(vec3(0.16, 0.01, 0.012), mix(vec3(0.55, 0.2, 0.15), vec3(0.62, 0.3, 0.2), grain), smoothstep(-0.12, 0.35, loops)); // bowels
          if (length((p - vec3(0.045, 0.03, -0.02)) / vec3(0.055, 0.032, 0.05)) < 1.0) c = mix(vec3(0.15, 0.012, 0.012), vec3(0.24, 0.025, 0.018), grain); // liver
        }
      }
      float spine = tube(p.xz, vec2(0.0, 0.058), 0.019);
      if (spine < 0.0) { c = spine < -0.013 ? vec3(0.62, 0.5, 0.34) : bone; gleam = 0.35; }
    } else {
      float skull = length((p - vec3(0.0, 0.418, 0.012)) / vec3(0.094, 0.098, 0.106));
      if (skull < 0.86) {
        float folds = sin(p.x * 210.0 + 3.0 * sin(p.y * 120.0)) * sin(p.z * 190.0 + 3.0 * sin(p.x * 130.0) + p.y * 80.0);
        c = mix(vec3(0.33, 0.06, 0.06), vec3(0.62, 0.33, 0.29), smoothstep(-0.45, 0.25, folds));
        if (abs(p.x) < 0.0025) c = vec3(0.2, 0.01, 0.01);
      } else if (skull < 1.0) { c = bone; gleam = 0.35; }
      if (p.y < 0.33) {
        float neck = tube(p.xz, vec2(0.0, 0.045), 0.019), pipe = abs(tube(p.xz, vec2(0.0, -0.005), 0.015));
        if (neck < 0.0) { c = neck < -0.013 ? vec3(0.62, 0.5, 0.34) : bone; gleam = 0.35; }
        else if (tube(p.xz, vec2(0.0, -0.005), 0.012) < 0.0) c = vec3(0.05, 0.0, 0.002);
        else if (pipe < 0.004) c = vec3(0.6, 0.3, 0.25);
      }
    }
    return c;
  #endif
  }

  vec3 bandage(float along, float across, vec3 p) {
    gleam = 0.05;
    vec3 c = vec3(0.6, 0.27, 0.13) * (0.9 + 0.2 * noise(p * 260.0));
    if (across < 0.3) c = vec3(0.78, 0.7, 0.6);
    else if (sin(p.x * 900.0) * sin(p.y * 900.0 + p.z * 700.0) > 0.72) c *= 0.6;
    return c * (1.0 - 0.35 * smoothstep(0.75, 1.0, along));
  }`;

const HIDE = `
  if (uHide > 0.5 && abs(vRest.x) < ${TORSO_HALF + 0.022}) discard;`;

const BODY = `
  if (gone(vRest, 1.0)) discard;
  seen = 1.0;
  gleam = 0.12;
  vec3 look = vRest - vCamera, p = vRest;
  float depth = 0.0;
  bool open = !gl_FrontFacing;
  if (open) {
    // The far side of the skin, seen through a cut: the flat face of the cut is in front of it.
    seen = entrance(look);
    p = vCamera + look * seen;
  } else {
    float far = length(look);
    vec3 way = look / far;
    for (int i = 0; i < ${MAX_WOUNDS * 2}; i++) {
      int k = i % ${MAX_WOUNDS}; // twice, because leaving one wound can lead into another
      float r = uWound[k].w;
      if (k >= uWounds || r < 0.0 || ((uPatched >> k) & 1) == 1) continue;
      vec3 d = toWound(k, p), v = toWound(k, uWound[k].xyz + way);
      float c = dot(d, d) - r * r, a = dot(v, v), b = dot(d, v);
      if (c >= 0.0) continue;
      float t = (-b + sqrt(b * b - a * c)) / a;
      p += way * t;
      depth += t;
      open = true;
    }
    if (open) seen = 1.0 + depth / far;
  }
  if (open) {
    vec3 c = flesh(p);
    if (gl_FrontFacing) {
      // The torn edge: a rim of fat under the skin, then wet darkness further in.
      c = mix(mix(vec3(0.6, 0.3, 0.16), vec3(0.4, 0.03, 0.03), noise(vRest * 160.0)), c, smoothstep(0.001, 0.005, depth));
      c = mix(c, vec3(0.3, 0.012, 0.012), 0.55 + 0.25 * noise(p * 60.0)); // everything in a fresh wound is wet with blood
      c *= mix(1.0, 0.4, smoothstep(0.01, 0.05, depth));
    }
    diffuseColor.rgb = c;
  }
  bool covered = false;
  vec2 strip = vec2(0.0, 0.2);
  float blood = 0.0, bruise = 0.0;
  for (int i = 0; i < ${MAX_CUTS}; i++) {
    if (i >= uCuts || partOf(p) != uCutInfo[i].x) continue;
    float near = abs(beyond(i, p, gl_FrontFacing ? 1.0 : 0.0)) + (gl_FrontFacing ? 0.03 * noise(p * vec3(40.0, 160.0, 160.0)) : 0.0);
    if (uCutInfo[i].w > 0.5) covered = covered || near < (gl_FrontFacing ? 0.05 : 0.02);
    else if (gl_FrontFacing) blood = max(blood, 1.0 - smoothstep(0.012, 0.07, near));
  }
  if (gl_FrontFacing) {
    float jag = 0.006 * (noise(vRest * 120.0) - 0.5);
    for (int i = 0; i < ${MAX_WOUNDS}; i++) {
      if (i >= uWounds) break;
      vec3 d = toWound(i, vRest);
      float r = abs(uWound[i].w), away = length(d) + jag;
      if (uWound[i].w < 0.0) { bruise = max(bruise, 1.0 - smoothstep(r * 0.4, r * 1.8, away)); continue; }
      if (((uPatched >> i) & 1) == 1) {
        // A strip across the wound: around an arm, or level across the body.
        vec3 e = abs(vRest - uWound[i].xyz);
        bool arm = abs(uWound[i].x) > ${TORSO_HALF};
        float across = (arm ? e.x : e.y) / 0.026, along = (arm ? 0.0 : length(e.xz)) / 0.075;
        if (across < 1.0 && along < 1.0) { covered = true; strip = vec2(along, across > 0.45 || along > 0.45 ? 1.0 : 0.0); }
        continue;
      }
      if (d.y < 0.0) d.y *= 0.16; // blood runs down
      float run = length(d) + jag * 1.5 + 0.012 * noise(vec3(vRest.x * 190.0, vRest.y * 9.0, vRest.z * 190.0));
      blood = max(blood, max(1.0 - smoothstep(r, r * 2.1, away), 0.95 * (1.0 - smoothstep(r * 0.55, r * 1.5, run))));
    }
    if (!open && !covered) {
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.07, 0.012, 0.06), bruise * 0.75);
      float wet = clamp(blood, 0.0, 1.0);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.17, 0.003, 0.005), wet * 0.94);
      gleam = max(gleam, wet);
    }
  }
  if (covered) diffuseColor.rgb = bandage(strip.x, strip.y, vRest);
  if (uAcid > 0.0) {
    // Acid eats holes that grow together; what lies under them shows, and the edges glow.
    float eaten = uAcid * 1.2 - 0.6 * noise(vRest * 38.0) - 0.4 * noise(vRest * 85.0 + 5.0), rim = 1.0 - smoothstep(0.0, 0.09, abs(eaten));
    if (eaten > 0.0 && !open) diffuseColor.rgb = mix(flesh(vRest + normalize(look) * 0.03 * min(1.0, eaten * 4.0)), vec3(0.16, 0.5, 0.02), 0.35);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.2, 0.62, 0.02), max(0.25 * uAcid, 0.85 * uMelt));
    totalEmissiveRadiance += vec3(0.16, 0.6, 0.02) * max(rim * 0.7, 0.25 * uMelt);
    gleam = 1.0;
  }`;

const MELT = `
  #include <skinning_vertex>
  if (uMelt > 0.0) {
    // Runs down to the floor and spreads there, some places sooner than others. Bones hold world matrices, so this is world space.
    float late = 0.5 + 0.5 * sin(position.x * 34.0 + position.z * 27.0) * sin(position.y * 31.0 + position.z * 13.0);
    float sag = smoothstep(0.0, 1.0, clamp(uMelt * 1.6 - 0.6 * late, 0.0, 1.0));
    transformed.y = uPuddle.y + mix(max(0.0, transformed.y - uPuddle.y), 0.012 + 0.02 * late, sag);
    transformed.xz += (transformed.xz - uPuddle.xz) * sag * 0.6;
    #ifndef FLAT_SHADED
      vNormal = normalize(mix(vNormal, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz), sag * 0.85));
    #endif
  }`;

// Smooth random values that repeat every 32 units.
const noise = new Data3DTexture(Uint8Array.from({ length: 32 ** 3 }, () => Math.random() * 256), 32, 32, 32);
Object.assign(noise, { format: RedFormat, minFilter: LinearFilter, magFilter: LinearFilter, wrapS: RepeatWrapping, wrapT: RepeatWrapping, wrapR: RepeatWrapping, unpackAlignment: 1, needsUpdate: true });

/**
 * Give a Phong material wounds and cuts, or with `whole` only what an undamaged body needs, which is far cheaper.
 * Skeleton and model must sit at the origin (bones hold world matrices).
 * shine: how much an unhurt body reflects.
 */
export function damageable(material, uniforms, { monster, whole, shine = 0.12 }) {
  if (monster) material.defines = { MONSTER: 1 };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms, { uNoise: { value: noise } });
    if (whole) {
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRest;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = position;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uHide;\nvarying vec3 vRest;')
        .replace('#include <map_fragment>', `#include <map_fragment>\n${HIDE}`)
        .replace('#include <specularmap_fragment>', `float specularStrength = ${shine.toFixed(2)};`);
      return;
    }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${PARS}\nuniform float uMelt;\nuniform vec3 uPuddle;\nvarying vec3 vCamera;\nvarying vec2 vDepth;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vRest = position;
        for (int i = 0; i < ${MAX_WOUNDS}; i++) {
          if (i >= uWounds) break;
          float r = abs(uWound[i].w), near = 1.0 - min(1.0, distance(position, uWound[i].xyz) / (r * 2.4));
          transformed -= normal * r * (uWound[i].w < 0.0 ? 0.6 : 0.3) * near * near;
        }`)
      .replace('#include <skinning_vertex>', MELT)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vCamera = (inverse(skinMatrix) * vec4(cameraPosition, 1.0)).xyz;
        vDepth = vec2(projectionMatrix[2][2], projectionMatrix[3][2]);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARS}\n${FRAGMENT}`)
      .replace('#include <map_fragment>', `#include <map_fragment>\n${HIDE}\n${BODY.replace('gleam = 0.12;', `gleam = ${shine.toFixed(2)};`)}`)
      .replace('#include <specularmap_fragment>', 'float specularStrength = gleam;')
      .replace('#include <normal_fragment_maps>', `
        vec3 surface = -vViewPosition * seen, slope = cross(dFdx(surface), dFdy(surface));
        if (open && dot(slope, slope) > 0.0) normal = normalize(normalize(slope) + 0.35 * (vec3(noise(vRest * 210.0), noise(vRest.yzx * 210.0), noise(vRest.zxy * 210.0)) - 0.5));
        gl_FragDepth = gl_FragCoord.z;
        if (seen < 1.0) { float z = surface.z; gl_FragDepth = clamp(0.5 - 0.5 * (vDepth.x * z + vDepth.y) / z, 0.0, 1.0); }`);
  };
  material.customProgramCacheKey = () => `body${Boolean(monster)}${Boolean(whole)}${shine}`;
  return material;
}
