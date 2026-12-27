# CardioX-Ray — Live Thoracic Anatomy & ECG Lead Scanner

A 100% client-side browser AR anatomy app inspired by X-Ray Mirror, built with **Three.js**, **MediaPipe Tasks Vision (PoseLandmarker + HandLandmarker)**, and custom physiological GLSL shaders.

## Features
- **Live Camera & Interactive 3D Demo Mode:** Switch between **Front (Mirror)** and **Rear (Scan Patient)** cameras, or click **Launch 3D Demo** (also via `#demo`) for full 360° orbit and zoom without a webcam.
- **Physiological 3D Thoracic Anatomy:** Real CT-reconstructed meshes (**Beating Heart** with separate atria, ventricles, and great vessels/coronaries; **Breathing Lungs** & trachea; **Rib Cage** with 24 ribs, costal cartilages, sternum, and clavicles; **Thoracic Spine**; and **Torso Outline**).
- **8-Electrode & 10-Electrode (12-Lead) ECG Markers:** Surface-snapped 3D electrode pads and unmirrored 2D callout badges for **V1–V6 + RA, LA** (8-electrode torso default) plus optional **RL, LL** (10-electrode / 12-lead toggle), with **AHA & IEC** clinical color-code switching and step-by-step intercostal landmark guidance.
- **Standing/Sitting & Supine (Lying Flat) Support:** Continuous in-plane torso roll alignment, supine pitch stabilization, and 7-axis chest calibration sliders (`Size`, `Width`, `Height`, `Depth`, `X/Y/Z`, `Roll`).
- **X-Ray & Solid Rendering + Reveal Cuts:** Fresnel additive X-ray mode with systolic heart-pulse glow, clinical Solid mode, split chest reveal cuts, fingertip/cursor X-ray lens, and a synchronized simulated Lead II ECG waveform strip.

## Running Locally
Serve the project directory with any static HTTP server (required for ES modules and binary mesh fetching):

```bash
python3 -m http.server 8181
```

Then open `http://localhost:8181` (or `http://localhost:8181/#demo`).

## Medical Disclaimer
**Educational visualization only.** The 3D anatomy is an adult reference dataset scaled to tracked body proportions—not a patient scan or diagnostic device. Always confirm real clinical ECG electrode placement by manual rib and intercostal space palpation.

## 3D Anatomy Attribution (CC BY-SA 4.0)
Thoracic anatomical meshes in `assets/thorax_meshes.bin` are simplified adaptations of the male atlas from **Z-Anatomy** (https://www.z-anatomy.com/, derived from **BodyParts3D**, © The Database Center for Life Science (DBCLS), Japan), licensed under **Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)**. See [THIRD-PARTY-NOTICES.txt](./THIRD-PARTY-NOTICES.txt) for complete credits.
