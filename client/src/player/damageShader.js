// Damage lives in the resting (T-pose) body, so a wound stays put however the body moves. Wounds push the mesh in and
// tear a hole through skin and muscle; cuts hide everything past a plane, and the inside of what is left reads as flesh.
export const MAX_WOUNDS = 8;
export const NO_CUT = 9;
export const NECK = 0.262; // height the head comes off at
export const TORSO_HALF = 0.16; // everything closer to the middle than this is torso or head

const PARS = `
  uniform vec4 uWound[${MAX_WOUNDS}];
  uniform int uWounds;
  varying vec3 vRest;
  varying float vLayer;`;

/** layer 'skin' or 'insides'; the insides carry a `layer` attribute: 0 muscle, 1 bone and organs. */
export function damageable(material, uniforms, layer) {
  const insides = layer === 'insides';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${PARS}\n${insides ? 'attribute float layer;' : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vRest = position;
        vLayer = ${insides ? 'layer' : '0.0'};
        if (vLayer < 0.5) for (int i = 0; i < ${MAX_WOUNDS}; i++) {
          if (i >= uWounds) break;
          float r = abs(uWound[i].w), near = 1.0 - min(1.0, distance(position, uWound[i].xyz) / (r * 2.4));
          transformed -= normal * r * 0.5 * near * near;
        }`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARS}\nuniform vec3 uCut;\nuniform float uPart;\nuniform float uHide;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        float across = abs(vRest.x);
        if (uHide > 0.5 && across < ${TORSO_HALF + 0.005}) discard;
        float jag = 0.004 * sin(vRest.x * 310.0 + vRest.z * 240.0) * sin(vRest.y * 270.0) + 0.003 * sin(vRest.z * 420.0 + vRest.y * 130.0);
        float bone = vLayer * 0.03; // bone sticks out of both halves
        float armCut = vRest.x < 0.0 ? uCut.x : uCut.y;
        bool middle = across < ${TORSO_HALF};
        if (uPart < -0.5) {
          if (across > armCut + jag + bone) discard;
          if (uCut.z > 0.5 && middle && vRest.y > ${NECK} + jag + bone) discard;
        } else if (uPart < 0.5) {
          if (!middle || vRest.y < ${NECK} + jag - bone) discard;
        } else if (vRest.x * (uPart < 2.5 ? -1.0 : 1.0) < armCut + jag - bone) discard;

        float blood = 1.0 - smoothstep(0.0, 0.05, abs(across - armCut) + jag * 2.0);
        if (uCut.z > 0.5 && middle) blood = max(blood, 1.0 - smoothstep(0.0, 0.06, abs(vRest.y - ${NECK}) + jag * 2.0));
        float bruise = 0.0;
        for (int i = 0; i < ${MAX_WOUNDS}; i++) {
          if (i >= uWounds) break;
          vec3 d = vRest - uWound[i].xyz;
          float r = abs(uWound[i].w), away = length(d) + jag;
          if (uWound[i].w < 0.0) { bruise = max(bruise, 1.0 - smoothstep(r * 0.4, r * 1.7, away)); continue; }
          if (vLayer < 0.5 && away < r * ${insides ? '0.7' : '1.0'}) discard;
          if (d.y < 0.0) d.y *= 0.25; // blood runs down
          blood = max(blood, max(1.0 - smoothstep(r * 0.9, r * 2.3, away), 0.85 * (1.0 - smoothstep(r * 0.5, r * 1.3, length(d) + jag))));
        }
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.09, 0.02, 0.07), bruise * 0.75);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.2, 0.004, 0.006), blood * ${insides ? '0.35' : '0.95'});
        ${insides ? '' : 'if (!gl_FrontFacing) diffuseColor.rgb = vec3(0.26, 0.012, 0.014);'}`);
  };
  material.customProgramCacheKey = () => layer;
  return material;
}
