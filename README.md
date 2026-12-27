# CardioX-Ray — Bedside ECG Electrode Placement Guide

A 100% client-side, privacy-first browser AR ECG placement assistant built with **Three.js**, **MediaPipe Tasks Vision (PoseLandmarker + HandLandmarker)**, and custom physiological GLSL shaders.

## Bedside Features
- **Bedside-First Scanning Defaults:** Launches ready for **Rear (Patient)** camera and **Supine (Lying)** posture with **Standard Resting 12-Lead** (`V1–V6` chest + distal limb reminder), **10-Torso (Mason-Likar)**, and **8-Torso** protocol switching, plus **AHA & IEC** color standards and **Male / Female** patient placement notes (including inframammary crease guidance for `V4–V6`).
- **Live Capture Readiness Gate & Auto-Capture:** Real-time viewfinder indicators for **Torso Framing**, **Square Camera Angle** (`|yaw| ≤ 16°`, `|pitch| ≤ 16°`), and **Anti-Shake Steadiness** (1€ landmark filter + handheld damper), with optional 1.5-second hands-free auto-capture and one-handed mobile bottom dock.
- **2-Point Post-Capture Sternum Anchoring:** Drag the **Suprasternal Notch (SN)** and **Xiphoid** pins directly onto the patient's visible sternum on the captured chest photo to re-anchor all precordial leads, the **Angle of Louis (2nd rib)** landmark, and the **Left Midclavicular Line (L-MCL)**.
- **Clinical Bedside Sequence & Checklist:** Guides electrode placement in real clinical order (**`V1 → V2 → V4 → V3 → V6 → V5`**) with palpation cues, common-error warnings, check-off tracking, optional Web Speech API voice readout, and a **Verify Placed Pads** crosshair overlay mode.
- **Measurable Blueprint & Ink-Saver Print Sheet:** Calibrate real-world `cm` by Patient Height + Sex, Measured Shoulder Width, or a 2-Point Reference Object (credit/ID card or ruler), measure arbitrary distances with the interactive cm/mm caliper, and export a high-resolution PNG or ink-saving light-theme printable clinical sheet.
- **3D Practice Demo & Anatomy Reference:** Switch to **3D Practice Demo** (`#demo`) or open the collapsible **Anatomy Reference & Demo Vitals** drawer for beating heart, breathing lungs, rib cage, reveal cuts, and optional simulated demo ECG trace.

## Running Locally & Testing
Serve the project directory with any static HTTP server (required for ES modules and binary mesh fetching):

```bash
python3 -m http.server 8181
```

Then open `http://localhost:8181` (or `http://localhost:8181/#demo`).

Run the clinical calculation & stabilizer unit tests:

```bash
node --test tests/clinical.test.mjs
```

## Medical Disclaimer
**Placement aid & educational visualization only.** Measurements are proportional estimates calibrated from camera tracking, sternum anchoring, and the selected reference—not a medical scan or diagnostic device. Always confirm the 4th and 5th intercostal spaces by manual rib palpation (Angle of Louis = 2nd rib) before clinical ECG recording.

## 3D Anatomy Attribution (CC BY-SA 4.0)
Thoracic anatomical meshes in `assets/thorax_meshes.bin` are simplified adaptations of the male atlas from **Z-Anatomy** (https://www.z-anatomy.com/, derived from **BodyParts3D**, © The Database Center for Life Science (DBCLS), Japan), licensed under **Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)**. See [THIRD-PARTY-NOTICES.txt](./THIRD-PARTY-NOTICES.txt) for complete credits.
