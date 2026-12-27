// Custom GLSL shaders for physiological cardiac contraction, respiratory expansion,
// Fresnel X-ray glow, clinical solid shading, anterior torso veil, and 3D cut planes.

export const THORAX_VERT = /* glsl */ `
  uniform float uOrganType; // 0=static/skin/spine, 1=ribcage, 2=lung, 3=atria, 4=ventricles, 5=vessels
  uniform vec3 uPivot;
  uniform float uAtrial;    // 0..1 atrial contraction
  uniform float uVent;      // 0..1 ventricular contraction
  uniform float uPulse;     // 0..1 systolic arterial expansion
  uniform float uBreath;    // 0..1 inhalation phase

  varying vec3 vN;
  varying vec3 vV;
  varying vec3 vL;
  varying float vGlow;

  void main() {
    vec3 p = position;
    vec3 n = normal;
    float glow = 0.0;

    if (uOrganType > 0.5 && uOrganType < 1.5) {
      // Ribcage: subtle bucket-handle & pump-handle expansion anchored at posterior spine
      vec3 rel = p - uPivot;
      float antFactor = clamp((p.z - uPivot.z) / 18.0, 0.0, 1.0);
      p.x += rel.x * (0.022 * uBreath * antFactor);
      p.z += (p.z - uPivot.z) * (0.038 * uBreath * antFactor);
      p.y += 0.35 * uBreath * antFactor;
    } else if (uOrganType > 1.5 && uOrganType < 2.5) {
      // Lungs: lateral, anterior, and diaphragmatic downward expansion away from apex/hilum
      vec3 rel = p - uPivot;
      float lower = clamp((10.0 - p.y) / 22.0, 0.0, 1.0);
      p.x += rel.x * (0.068 * uBreath);
      p.z += rel.z * (0.072 * uBreath);
      p.y -= (1.15 * lower + 0.15) * uBreath;
      glow = uBreath * 0.18;
    } else if (uOrganType > 2.5 && uOrganType < 3.5) {
      // Heart atria: brief contraction just prior to ventricular systole (P-wave)
      vec3 rel = p - uPivot;
      p = uPivot + rel * (1.0 - 0.095 * uAtrial);
      glow = uAtrial * 0.42;
    } else if (uOrganType > 3.5 && uOrganType < 4.5) {
      // Heart ventricles: radial contraction + subtle physiological apical wringing twist
      vec3 rel = p - uPivot;
      float apexFactor = clamp((-rel.y + 4.0) / 9.0, 0.0, 1.0);
      float twist = 0.11 * uVent * apexFactor;
      float ct = cos(twist);
      float st = sin(twist);
      vec3 spun = vec3(
        rel.x * ct - rel.z * st,
        rel.y * (1.0 - 0.08 * uVent),
        rel.x * st + rel.z * ct
      );
      float radialScale = 1.0 - (0.135 + 0.03 * apexFactor) * uVent;
      p = uPivot + vec3(spun.x * radialScale, spun.y, spun.z * radialScale);
      n = normalize(vec3(n.x * ct - n.z * st, n.y, n.x * st + n.z * ct));
      glow = uVent * 0.55;
    } else if (uOrganType > 4.5) {
      // Great vessels & coronaries: mild systolic ejection pulse
      vec3 rel = p - uPivot;
      p = uPivot + rel * (1.0 + 0.032 * uPulse);
      glow = uPulse * 0.28;
    }

    vL = p;
    vGlow = glow;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vN = normalize(normalMatrix * n);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;

export const THORAX_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uSolidColor;
  uniform float uOpacity;
  uniform float uGain;
  uniform float uMode;      // 0=X-ray Fresnel, 1=Solid lit, 2=Dark anterior veil
  uniform float uClipOn;
  uniform vec4 uClip;       // plane normal xyz + offset w (cm)
  uniform float uFade;      // 1 = fade superior neck & inferior waist on skin
  uniform float uFeather;
  uniform float uCutSoft;

  varying vec3 vN;
  varying vec3 vV;
  varying vec3 vL;
  varying float vGlow;

  void main() {
    float soft = 1.0;
    if (uClipOn > 0.5) {
      float dcut = dot(uClip.xyz, vL) - uClip.w;
      if (dcut < 0.0) discard;
      if (uCutSoft > 0.001) soft *= smoothstep(0.0, uCutSoft, dcut);
    }

    vec3 n = normalize(vN);
    float ndv = abs(dot(n, normalize(vV)));
    if (uFeather > 0.001) {
      soft *= smoothstep(0.0, uFeather, ndv);
    }

    float fade = 1.0;
    if (uFade > 0.5) {
      float topFade = 1.0 - smoothstep(13.0, 19.5, vL.y);
      float botFade = smoothstep(-31.5, -21.0, vL.y);
      fade = topFade * botFade;
    }

    if (uMode > 1.5) {
      // Flat veil darkening the real torso behind internal organs
      gl_FragColor = vec4(uColor, uOpacity * fade * soft);
    } else if (uMode > 0.5) {
      // Solid clinical studio shading with wrap diffuse + subtle rim
      vec3 fn = gl_FrontFacing ? n : -n;
      float key = max(dot(fn, normalize(vec3(0.38, 0.52, 0.76))), 0.0);
      float fill = max(dot(fn, normalize(vec3(-0.6, -0.25, 0.5))), 0.0);
      float rim = pow(1.0 - ndv, 2.4);
      vec3 lit = uSolidColor * (0.28 + 0.68 * key + 0.22 * fill) * uGain
               + mix(vec3(0.24, 0.30, 0.38), uColor, 0.35) * rim * 0.55
               + uColor * (vGlow * 0.16);
      gl_FragColor = vec4(lit, uOpacity * fade * soft);
    } else {
      // Translucent X-ray rim glow
      float rim = pow(1.0 - ndv, 2.05);
      float baseGlow = 0.032 + 0.96 * rim;
      float pulseBoost = 1.0 + vGlow * 0.55;
      float alpha = clamp(baseGlow * uGain * uOpacity * fade * pulseBoost, 0.0, 1.0);
      vec3 col = mix(uColor, vec3(1.0, 0.94, 0.96), clamp(vGlow * 0.35, 0.0, 0.35));
      gl_FragColor = vec4(col, alpha * soft);
    }
  }
`;
