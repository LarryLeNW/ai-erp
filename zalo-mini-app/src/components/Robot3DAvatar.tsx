import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import { ThumbsDown, ThumbsUp, Volume2, VolumeX } from "lucide-react";

export type RobotMood = "neutral" | "happy" | "sad";

interface Robot3DAvatarProps {
  isSpeaking: boolean;
  isListening: boolean;
  isThinking: boolean;
  speakingLevel: number; // 0..1
  micLevel: number; // 0..1
  speechText: string;
  userSubtitle?: string;
  compact?: boolean;
  pointingRight?: boolean;
  mood?: RobotMood;
  canReplay?: boolean;
  onReplayToggle?: () => void;
  traceId?: string | null;
  feedback?: "thumbs_up" | "thumbs_down" | null;
  onFeedback?: (fb: "thumbs_up" | "thumbs_down") => void;
}

function createTransparentLogoTexture(url: string, onReady: (tex: THREE.CanvasTexture) => void): void {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    const size = 512;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.drawImage(img, 0, 0, size, size);
    const frame = ctx.getImageData(0, 0, size, size);
    const data = frame.data;
    for (let i = 0; i < data.length; i += 4) {
      const maxC = Math.max(data[i], data[i + 1], data[i + 2]);
      if (maxC < 38) {
        data[i + 3] = 0;
      } else if (maxC < 64) {
        data[i + 3] = Math.round(((maxC - 38) / 26) * 255);
      }
    }
    ctx.putImageData(frame, 0, 0);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    onReady(tex);
  };
  img.src = url;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawOledFace(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  params: {
    mouthOpen: number;
    blinkAmount: number;
    lookX: number;
    lookY: number;
    primaryHex: string;
    accentHex: string;
    isListening: boolean;
    isThinking: boolean;
    isSpeaking: boolean;
    mood: RobotMood;
    timeSec: number;
  },
): void {
  ctx.clearRect(0, 0, w, h);

  const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, 20, w * 0.5, h * 0.5, w * 0.65);
  bg.addColorStop(0, "#0b1529");
  bg.addColorStop(1, "#040812");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const offsetX = params.lookX * 16;
  const offsetY = params.lookY * 10;

  // === EYES ===
  const eyeY = h * 0.38 + offsetY;
  const eyeDist = 96;
  const eyeW = 62;
  const openH = Math.max(6, 66 * (1 - params.blinkAmount * 0.92));

  [w * 0.5 - eyeDist + offsetX, w * 0.5 + eyeDist + offsetX].forEach((cx, idx) => {
    ctx.save();
    ctx.shadowColor = params.primaryHex;
    ctx.shadowBlur = 22;

    if (params.mood === "happy" && params.blinkAmount < 0.35) {
      // Joyful glowing crescent eyes (^ ^) on Like
      ctx.strokeStyle = "#34d399";
      ctx.shadowColor = "#34d399";
      ctx.lineWidth = 11;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(cx, eyeY + 12, 28, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
    } else if (params.mood === "sad") {
      // Droopy sad eyes with inner slanted upper lid + tiny teardrop on Dislike
      const sadColor = "#60a5fa";
      ctx.shadowColor = sadColor;
      const grad = ctx.createLinearGradient(cx, eyeY - openH / 2, cx, eyeY + openH / 2);
      grad.addColorStop(0, "#bae6fd");
      grad.addColorStop(0.5, sadColor);
      grad.addColorStop(1, "#2563eb");
      ctx.fillStyle = grad;
      drawRoundedRect(ctx, cx - eyeW / 2, eyeY - openH * 0.38, eyeW, openH * 0.78, 24);
      ctx.fill();

      // Slanted sad eyelid mask cutting top inner corner
      ctx.shadowBlur = 0;
      ctx.fillStyle = "#081020";
      ctx.beginPath();
      if (idx === 0) {
        ctx.moveTo(cx - eyeW / 2 - 4, eyeY - openH * 0.5);
        ctx.lineTo(cx + eyeW / 2 + 4, eyeY - openH * 0.5);
        ctx.lineTo(cx - eyeW / 2 - 4, eyeY - openH * 0.02);
      } else {
        ctx.moveTo(cx - eyeW / 2 - 4, eyeY - openH * 0.5);
        ctx.lineTo(cx + eyeW / 2 + 4, eyeY - openH * 0.5);
        ctx.lineTo(cx + eyeW / 2 + 4, eyeY - openH * 0.02);
      }
      ctx.closePath();
      ctx.fill();

      // Small gleaming teardrop below outer corner
      const tearX = idx === 0 ? cx - 22 : cx + 22;
      const tearY = eyeY + openH * 0.48 + Math.sin(params.timeSec * 3.5) * 2;
      ctx.fillStyle = "rgba(125, 211, 252, 0.9)";
      ctx.beginPath();
      ctx.arc(tearX, tearY, 5, 0, Math.PI * 2);
      ctx.fill();
    } else if (params.isThinking) {
      const pulseW = eyeW * (0.85 + 0.15 * Math.sin(params.timeSec * 6 + idx * 1.4));
      ctx.fillStyle = params.primaryHex;
      drawRoundedRect(ctx, cx - pulseW / 2, eyeY - openH * 0.35, pulseW, openH * 0.7, 18);
      ctx.fill();
    } else {
      const grad = ctx.createLinearGradient(cx, eyeY - openH / 2, cx, eyeY + openH / 2);
      grad.addColorStop(0, "#e0f2fe");
      grad.addColorStop(0.35, params.primaryHex);
      grad.addColorStop(1, "#0284c7");
      ctx.fillStyle = grad;
      drawRoundedRect(
        ctx,
        cx - eyeW / 2,
        eyeY - openH / 2,
        eyeW,
        params.isSpeaking ? openH * 0.9 : openH,
        28,
      );
      ctx.fill();

      if (openH > 22) {
        ctx.shadowBlur = 0;
        ctx.fillStyle = "rgba(255,255,255,0.85)";
        ctx.beginPath();
        ctx.arc(cx - 11, eyeY - openH * 0.2, 7.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  });

  // Soft warm cheeks (brighter when happy, muted when sad)
  const cheekAlpha =
    params.mood === "happy"
      ? 0.36
      : params.mood === "sad"
        ? 0.04
        : params.isSpeaking
          ? 0.22 + params.mouthOpen * 0.16
          : 0.12;
  [w * 0.5 - 156 + offsetX, w * 0.5 + 156 + offsetX].forEach((cx) => {
    const cg = ctx.createRadialGradient(cx, eyeY + 40, 2, cx, eyeY + 40, 26);
    cg.addColorStop(0, `rgba(255, 140, 0, ${cheekAlpha})`);
    cg.addColorStop(1, "rgba(255, 140, 0, 0)");
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.arc(cx, eyeY + 40, 26, 0, Math.PI * 2);
    ctx.fill();
  });

  // === ARTICULATED LIP-SYNC MOUTH ===
  const mouthX = w * 0.5 + offsetX * 0.6;
  const mouthY = h * 0.72 + offsetY * 0.5;

  ctx.save();
  if (params.mouthOpen < 0.06) {
    ctx.strokeStyle =
      params.mood === "happy"
        ? "#34d399"
        : params.mood === "sad"
          ? "#60a5fa"
          : params.isListening
            ? params.primaryHex
            : "#7dd3fc";
    ctx.lineWidth = 6.5;
    ctx.lineCap = "round";
    ctx.shadowColor = params.primaryHex;
    ctx.shadowBlur = 14;
    ctx.beginPath();
    if (params.mood === "sad") {
      // Gentle frown when sad & not speaking
      ctx.moveTo(mouthX - 28, mouthY + 8);
      ctx.quadraticCurveTo(mouthX, mouthY - 8, mouthX + 28, mouthY + 8);
    } else {
      ctx.moveTo(mouthX - 34, mouthY - 3);
      ctx.quadraticCurveTo(mouthX, mouthY + (params.mood === "happy" ? 18 : 14), mouthX + 34, mouthY - 3);
    }
    ctx.stroke();
  } else {
    const mW = 54 + params.mouthOpen * 30;
    const mH = 14 + params.mouthOpen * 40;

    ctx.shadowColor = params.primaryHex;
    ctx.shadowBlur = 18;
    ctx.fillStyle = "#020617";
    ctx.strokeStyle = params.primaryHex;
    ctx.lineWidth = 5;

    ctx.beginPath();
    ctx.moveTo(mouthX - mW / 2, mouthY - mH * 0.15);
    ctx.quadraticCurveTo(mouthX, mouthY - mH * 0.45, mouthX + mW / 2, mouthY - mH * 0.15);
    ctx.quadraticCurveTo(mouthX + mW / 2, mouthY + mH * 0.75, mouthX, mouthY + mH * 0.75);
    ctx.quadraticCurveTo(mouthX - mW / 2, mouthY + mH * 0.75, mouthX - mW / 2, mouthY - mH * 0.15);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowBlur = 0;
    const innerGrad = ctx.createLinearGradient(mouthX, mouthY, mouthX, mouthY + mH * 0.7);
    innerGrad.addColorStop(0, params.primaryHex);
    innerGrad.addColorStop(1, params.accentHex);
    ctx.fillStyle = innerGrad;
    ctx.beginPath();
    ctx.ellipse(
      mouthX,
      mouthY + mH * 0.32,
      mW * 0.3,
      Math.max(3, mH * 0.22),
      0,
      0,
      Math.PI * 2,
    );
    ctx.fill();
  }
  ctx.restore();
}

export const Robot3DAvatar: React.FC<Robot3DAvatarProps> = ({
  isSpeaking,
  isListening,
  isThinking,
  speakingLevel,
  micLevel,
  speechText,
  userSubtitle,
  compact = false,
  pointingRight = false,
  mood = "neutral",
  canReplay = false,
  onReplayToggle,
  traceId,
  feedback,
  onFeedback,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);

  const stateRef = useRef({
    isSpeaking,
    isListening,
    isThinking,
    speakingLevel,
    micLevel,
    pointingRight,
    mood,
  });
  stateRef.current = {
    isSpeaking,
    isListening,
    isThinking,
    speakingLevel,
    micLevel,
    pointingRight,
    mood,
  };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      34,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.1,
      50,
    );
    camera.position.set(0, -0.32, 6.4);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    // Studio Lighting
    const hemi = new THREE.HemisphereLight(0xf0f9ff, 0x0f172a, 1.4);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.85);
    keyLight.position.set(2.5, 4.5, 4.5);
    scene.add(keyLight);

    const blueRim = new THREE.PointLight(0x0ea5e9, 2.8, 12);
    blueRim.position.set(-2.5, 1.4, 2.4);
    scene.add(blueRim);

    const orangeRim = new THREE.PointLight(0xff8c00, 2.4, 12);
    orangeRim.position.set(2.5, -0.6, 2.4);
    scene.add(orangeRim);

    const robot = new THREE.Group();
    scene.add(robot);

    // Glossy Industrial Materials
    const ceramicShellMat = new THREE.MeshPhysicalMaterial({
      color: 0xf8fafc,
      metalness: 0.08,
      roughness: 0.18,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
    });
    const graphiteMat = new THREE.MeshPhysicalMaterial({
      color: 0x162235,
      metalness: 0.55,
      roughness: 0.28,
      clearcoat: 0.6,
    });
    const blueGlowMat = new THREE.MeshStandardMaterial({
      color: 0x0ea5e9,
      emissive: 0x0284c7,
      emissiveIntensity: 1.1,
      roughness: 0.2,
    });
    const orangeGlowMat = new THREE.MeshStandardMaterial({
      color: 0xff8c00,
      emissive: 0xf97316,
      emissiveIntensity: 1.15,
      roughness: 0.2,
    });

    // === HEAD (Cute Chibi Astro-style Helmet) ===
    const head = new THREE.Group();
    head.position.set(0, 0.56, 0);
    robot.add(head);

    const helmetGeo = new THREE.SphereGeometry(0.88, 48, 36);
    helmetGeo.scale(1.12, 0.86, 0.96);
    const helmet = new THREE.Mesh(helmetGeo, ceramicShellMat);
    head.add(helmet);

    // Curved OLED Face Screen
    const faceCanvas = document.createElement("canvas");
    faceCanvas.width = 512;
    faceCanvas.height = 256;
    const faceCtx = faceCanvas.getContext("2d");
    const faceTex = new THREE.CanvasTexture(faceCanvas);
    faceTex.colorSpace = THREE.SRGBColorSpace;

    const visorMat = new THREE.MeshPhysicalMaterial({
      map: faceTex,
      emissiveMap: faceTex,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.94,
      roughness: 0.08,
      metalness: 0.1,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
    });

    const visorGeo = new THREE.SphereGeometry(
      0.865,
      40,
      30,
      Math.PI * 0.24,
      Math.PI * 0.52,
      Math.PI * 0.31,
      Math.PI * 0.39,
    );
    visorGeo.scale(1.12, 0.86, 1.0);
    const visor = new THREE.Mesh(visorGeo, visorMat);
    visor.position.set(0, -0.01, 0.03);
    head.add(visor);

    const bezelGeo = new THREE.TorusGeometry(0.63, 0.032, 16, 48);
    bezelGeo.scale(1.16, 0.72, 1.0);
    const bezel = new THREE.Mesh(bezelGeo, graphiteMat);
    bezel.position.set(0, -0.02, 0.7);
    head.add(bezel);

    // Ear Pods
    const earGeo = new THREE.CapsuleGeometry(0.145, 0.1, 10, 20);
    const leftEar = new THREE.Mesh(earGeo, graphiteMat);
    leftEar.position.set(-0.99, 0.0, 0);
    const rightEar = new THREE.Mesh(earGeo, graphiteMat);
    rightEar.position.set(0.99, 0.0, 0);
    head.add(leftEar, rightEar);

    const ringGeo = new THREE.TorusGeometry(0.155, 0.025, 12, 32);
    ringGeo.rotateY(Math.PI / 2);
    const leftEarRing = new THREE.Mesh(ringGeo, blueGlowMat);
    leftEarRing.position.set(-1.05, 0.0, 0);
    const rightEarRing = new THREE.Mesh(ringGeo, orangeGlowMat);
    rightEarRing.position.set(1.05, 0.0, 0);
    head.add(leftEarRing, rightEarRing);

    // === NECK & COMPACT TORSO ===
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.19, 0.2, 24), graphiteMat);
    neck.position.set(0, -0.22, 0);
    robot.add(neck);

    const torsoPts: THREE.Vector2[] = [
      new THREE.Vector2(0.0, -0.58),
      new THREE.Vector2(0.32, -0.56),
      new THREE.Vector2(0.48, -0.4),
      new THREE.Vector2(0.56, -0.08),
      new THREE.Vector2(0.54, 0.2),
      new THREE.Vector2(0.38, 0.34),
      new THREE.Vector2(0.18, 0.38),
      new THREE.Vector2(0.0, 0.38),
    ];
    const torsoGeo = new THREE.LatheGeometry(torsoPts, 40);
    torsoGeo.scale(1.04, 1.0, 0.84);
    const torso = new THREE.Mesh(torsoGeo, ceramicShellMat);
    torso.position.set(0, -0.68, 0);
    robot.add(torso);

    // Waist belt / pelvis housing
    const waist = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.34, 0.22, 32), graphiteMat);
    waist.scale.set(1.04, 1, 0.84);
    waist.position.set(0, -1.24, 0);
    robot.add(waist);

    // === ARTICULATED ARMS (Shoulder -> Upper Arm -> Forearm -> Cute Mitten Hand) ===
    const buildArm = (side: -1 | 1, cuffMat: THREE.Material) => {
      const shoulderPivot = new THREE.Group();
      shoulderPivot.position.set(side * 0.62, -0.48, 0);

      const shoulderJoint = new THREE.Mesh(new THREE.SphereGeometry(0.13, 20, 20), graphiteMat);
      shoulderPivot.add(shoulderJoint);

      const upperArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.26, 10, 18), ceramicShellMat);
      upperArm.position.set(side * 0.06, -0.22, 0);
      upperArm.rotation.z = side * 0.18;
      shoulderPivot.add(upperArm);

      const forearmGroup = new THREE.Group();
      forearmGroup.position.set(side * 0.11, -0.4, 0.02);

      const elbow = new THREE.Mesh(new THREE.SphereGeometry(0.095, 16, 16), graphiteMat);
      forearmGroup.add(elbow);

      const forearm = new THREE.Mesh(new THREE.CapsuleGeometry(0.095, 0.22, 10, 18), ceramicShellMat);
      forearm.position.set(0, -0.18, 0.05);
      forearm.rotation.x = -0.22;
      forearmGroup.add(forearm);

      const cuff = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.02, 10, 24), cuffMat);
      cuff.rotation.x = Math.PI / 2;
      cuff.position.set(0, -0.3, 0.08);
      forearmGroup.add(cuff);

      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.115, 20, 20), graphiteMat);
      hand.scale.set(0.92, 1.08, 0.88);
      hand.position.set(0, -0.38, 0.1);
      forearmGroup.add(hand);

      shoulderPivot.add(forearmGroup);
      robot.add(shoulderPivot);
      return { shoulderPivot, forearmGroup };
    };

    const leftArm = buildArm(-1, blueGlowMat);
    const rightArm = buildArm(1, orangeGlowMat);

    // === ARTICULATED LEGS (Hip -> Thigh -> Knee -> Shin -> Cute Boot with Glowing Sole) ===
    const buildLeg = (side: -1 | 1, soleMat: THREE.Material) => {
      const hipPivot = new THREE.Group();
      hipPivot.position.set(side * 0.23, -1.32, 0);

      const hipJoint = new THREE.Mesh(new THREE.SphereGeometry(0.11, 18, 18), graphiteMat);
      hipPivot.add(hipJoint);

      const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.105, 0.22, 10, 18), ceramicShellMat);
      thigh.position.set(0, -0.2, 0);
      hipPivot.add(thigh);

      const knee = new THREE.Mesh(new THREE.SphereGeometry(0.098, 16, 16), graphiteMat);
      knee.position.set(0, -0.37, 0.01);
      hipPivot.add(knee);

      const shin = new THREE.Mesh(new THREE.CapsuleGeometry(0.105, 0.2, 10, 18), ceramicShellMat);
      shin.position.set(0, -0.55, 0);
      hipPivot.add(shin);

      // Cute Rounded Boot
      const bootGroup = new THREE.Group();
      bootGroup.position.set(0, -0.74, 0.06);

      const bootUpper = new THREE.Mesh(new THREE.CapsuleGeometry(0.135, 0.16, 12, 20), ceramicShellMat);
      bootUpper.rotation.x = Math.PI / 2;
      bootUpper.scale.set(1.0, 1.0, 0.78);
      bootGroup.add(bootUpper);

      const bootSole = new THREE.Mesh(new THREE.CapsuleGeometry(0.138, 0.17, 10, 20), graphiteMat);
      bootSole.rotation.x = Math.PI / 2;
      bootSole.scale.set(1.02, 1.02, 0.36);
      bootSole.position.y = -0.07;
      bootGroup.add(bootSole);

      const soleGlow = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.014, 8, 28), soleMat);
      soleGlow.rotation.x = Math.PI / 2;
      soleGlow.scale.set(0.95, 1.55, 1);
      soleGlow.position.y = -0.055;
      bootGroup.add(soleGlow);

      hipPivot.add(bootGroup);
      robot.add(hipPivot);
      return { hipPivot };
    };

    const leftLeg = buildLeg(-1, blueGlowMat);
    const rightLeg = buildLeg(1, orangeGlowMat);

    // Ground Contact Shadow Disc
    const shadowDisc = new THREE.Mesh(
      new THREE.CircleGeometry(0.72, 36),
      new THREE.MeshBasicMaterial({
        color: 0x020617,
        transparent: true,
        opacity: 0.45,
      }),
    );
    shadowDisc.rotation.x = -Math.PI / 2;
    shadowDisc.position.set(0, -2.16, 0);
    scene.add(shadowDisc);

    // === BRAND LOGO MEDALLION ON CHEST ===
    const chestGroup = new THREE.Group();
    chestGroup.position.set(0, -0.74, 0.49);
    robot.add(chestGroup);

    const chestDisc = new THREE.Mesh(
      new THREE.CircleGeometry(0.27, 36),
      new THREE.MeshStandardMaterial({ color: 0x0b1324, roughness: 0.3, metalness: 0.4 }),
    );
    chestGroup.add(chestDisc);

    const blueArc = new THREE.Mesh(
      new THREE.TorusGeometry(0.285, 0.018, 10, 32, Math.PI * 1.1),
      blueGlowMat,
    );
    blueArc.rotation.z = Math.PI * 0.55;
    blueArc.position.z = 0.008;
    chestGroup.add(blueArc);

    const orangeArc = new THREE.Mesh(
      new THREE.TorusGeometry(0.285, 0.018, 10, 32, Math.PI * 1.0),
      orangeGlowMat,
    );
    orangeArc.rotation.z = -Math.PI * 0.45;
    orangeArc.position.z = 0.008;
    chestGroup.add(orangeArc);

    const logoMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0.98,
    });
    const logoPlane = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.44), logoMat);
    logoPlane.position.z = 0.02;
    chestGroup.add(logoPlane);

    let disposed = false;
    let loadedTex: THREE.CanvasTexture | null = null;
    createTransparentLogoTexture("/brand-logo.png", (tex) => {
      if (disposed) {
        tex.dispose();
        return;
      }
      loadedTex = tex;
      logoMat.map = tex;
      logoMat.needsUpdate = true;
    });

    // Pointer tracking
    let targetLookX = 0;
    let targetLookY = 0;
    const onPointerMove = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      targetLookX = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width - 0.5) * 1.8));
      targetLookY = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height - 0.5) * 1.6));
    };
    window.addEventListener("pointermove", onPointerMove);

    const resizeObserver = new ResizeObserver(() => {
      if (!container) return;
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(container);

    let rafId = 0;
    let prevNow = performance.now();
    let smoothMouth = 0;
    let smoothLookX = 0;
    let smoothLookY = 0;
    let nextBlinkAt = performance.now() + 2200;

    const animate = (now: number) => {
      rafId = window.requestAnimationFrame(animate);
      const dt = Math.min(0.05, Math.max(0.001, (now - prevNow) / 1000));
      prevNow = now;
      const t = now * 0.001;
      const st = stateRef.current;

      smoothLookX += (targetLookX - smoothLookX) * 0.1;
      smoothLookY += (targetLookY - smoothLookY) * 0.1;

      // Keep feet planted firmly on the floor; use subtle upper-body breathing & head/arm gestures
      robot.position.y = 0;
      head.position.y = 0.56 + Math.sin(t * 1.6) * 0.008;
      torso.position.y = -0.68 + Math.sin(t * 1.6) * 0.005;

      // Presenter pointing is active while speaking with a right-side data panel open
      const shouldPoint = st.pointingRight && st.isSpeaking;
      const pointAlpha = shouldPoint
        ? 1 - Math.exp(-5.5 * dt) // Raise smoothly (~0.45s), slightly brisker like a presenter
        : 1 - Math.exp(-2.0 * dt); // Lower slowly and relaxed (~1.3s) after finishing speaking

      // Smooth natural head pose
      const nod = st.isSpeaking ? Math.sin(t * 2.6) * 0.03 * (0.4 + smoothMouth * 0.6) : 0;
      const moodPitch = st.mood === "sad" ? 0.1 : st.mood === "happy" ? -0.05 : 0;
      const tilt = st.isListening
        ? -0.05
        : shouldPoint
          ? 0.1
          : st.isThinking
            ? Math.sin(t * 2.0) * 0.06
            : 0;
      const headAlpha = shouldPoint ? 1 - Math.exp(-4.5 * dt) : 1 - Math.exp(-2.4 * dt);
      head.rotation.y += (smoothLookX * 0.22 + tilt - head.rotation.y) * headAlpha;
      head.rotation.x += (smoothLookY * 0.14 + nod + moodPitch - head.rotation.x) * 0.08;

      // Smooth relaxed arm gestures
      const targetLeftShoulderZ = st.isSpeaking ? 0.06 + Math.sin(t * 2.0) * 0.04 : 0.03 + Math.sin(t * 1.4) * 0.015;
      const targetLeftForearmX = st.isSpeaking
        ? -0.22 - smoothMouth * 0.18 + Math.sin(t * 2.3) * 0.06
        : st.isListening
          ? -0.18
          : -0.1;

      const targetRightShoulderZ = shouldPoint
        ? 1.72 + Math.sin(t * 2.2) * 0.035
        : st.isSpeaking
          ? -0.06 - Math.cos(t * 2.0) * 0.04
          : -0.03 - Math.sin(t * 1.4) * 0.015;
      const targetRightShoulderX = shouldPoint ? -0.22 : 0;
      const targetRightForearmX = shouldPoint
        ? -0.12
        : st.isSpeaking
          ? -0.22 - smoothMouth * 0.18 + Math.cos(t * 2.1) * 0.06
          : st.isListening
            ? -0.18
            : -0.1;

      leftArm.shoulderPivot.rotation.z += (targetLeftShoulderZ - leftArm.shoulderPivot.rotation.z) * 0.1;
      rightArm.shoulderPivot.rotation.z += (targetRightShoulderZ - rightArm.shoulderPivot.rotation.z) * pointAlpha;
      rightArm.shoulderPivot.rotation.x += (targetRightShoulderX - rightArm.shoulderPivot.rotation.x) * pointAlpha;
      leftArm.forearmGroup.rotation.x += (targetLeftForearmX - leftArm.forearmGroup.rotation.x) * 0.1;
      rightArm.forearmGroup.rotation.x += (targetRightForearmX - rightArm.forearmGroup.rotation.x) * pointAlpha;

      leftLeg.hipPivot.rotation.x = 0;
      rightLeg.hipPivot.rotation.x = 0;

      // Blink
      let blinkAmount = 0;
      if (now >= nextBlinkAt) {
        const elapsed = now - nextBlinkAt;
        if (elapsed < 150) {
          blinkAmount = Math.sin((elapsed / 150) * Math.PI);
        } else {
          nextBlinkAt = now + 2200 + Math.random() * 2500;
        }
      }

      // Smooth Lip-sync amplitude
      let desiredMouth = 0;
      if (st.isSpeaking) {
        const fallbackWave =
          0.32 + Math.abs(Math.sin(t * 14.0)) * 0.45 + Math.abs(Math.cos(t * 22.0)) * 0.22;
        desiredMouth = st.speakingLevel > 0.02 ? Math.min(1, st.speakingLevel * 1.35) : fallbackWave;
      } else if (st.isListening) {
        desiredMouth = Math.min(0.16, st.micLevel * 0.22);
      }
      smoothMouth += (desiredMouth - smoothMouth) * 0.36;

      const primaryHex = st.isListening
        ? "#fb7185"
        : st.mood === "happy"
          ? "#34d399"
          : st.mood === "sad"
            ? "#60a5fa"
            : st.isThinking
              ? "#fbbf24"
              : "#38bdf8";
      const accentHex = st.isListening ? "#f43f5e" : "#ff8c00";

      if (faceCtx) {
        drawOledFace(faceCtx, faceCanvas.width, faceCanvas.height, {
          mouthOpen: smoothMouth,
          blinkAmount,
          lookX: smoothLookX,
          lookY: smoothLookY,
          primaryHex,
          accentHex,
          isListening: st.isListening,
          isThinking: st.isThinking,
          isSpeaking: st.isSpeaking,
          mood: st.mood,
          timeSec: t,
        });
        faceTex.needsUpdate = true;
      }

      leftEarRing.scale.setScalar(1 + (st.isListening ? st.micLevel * 0.18 : smoothMouth * 0.1));
      rightEarRing.scale.setScalar(1 + (st.isListening ? st.micLevel * 0.18 : smoothMouth * 0.1));

      renderer.render(scene, camera);
    };

    rafId = window.requestAnimationFrame(animate);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onPointerMove);
      resizeObserver.disconnect();
      loadedTex?.dispose();
      faceTex.dispose();
      renderer.dispose();
    };
  }, []);

  const statusLabel = isListening
    ? "Đang lắng nghe bạn..."
    : isThinking
      ? "Đang suy nghĩ câu trả lời..."
      : isSpeaking
        ? "Robot đang nói..."
        : "Sẵn sàng trò chuyện";

  return (
    <div className="relative flex flex-col items-center w-full">
      {/* Speech Bubble floating directly above the 3D Robot's head */}
      <div
        className={`w-full max-w-md mx-auto rounded-2xl px-4 py-3 border shadow-xl transition-all ${
          isListening
            ? "bg-rose-950/75 border-rose-500/45 text-rose-100"
            : isThinking
              ? "bg-amber-950/75 border-amber-500/45 text-amber-100"
              : "bg-slate-900/90 border-sky-500/40 text-slate-100"
        }`}
      >
        <div className="flex items-center justify-between gap-2 mb-1">
          <span className="text-[11px] font-medium uppercase tracking-wider text-sky-300/90">
            {statusLabel}
          </span>
          {canReplay && onReplayToggle && (
            <button
              type="button"
              onClick={onReplayToggle}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-800/90 hover:bg-slate-700 text-[11px] text-sky-300"
            >
              {isSpeaking ? (
                <>
                  <VolumeX className="w-3 h-3" /> Dừng
                </>
              ) : (
                <>
                  <Volume2 className="w-3 h-3" /> Nghe lại
                </>
              )}
            </button>
          )}
        </div>

        {userSubtitle && (
          <div className="text-xs text-sky-300/90 italic mb-1 line-clamp-2">
            Bạn: &ldquo;{userSubtitle}&rdquo;
          </div>
        )}

        <div
          className={`text-sm leading-relaxed whitespace-pre-wrap overflow-y-auto ${
            compact ? "max-h-20" : "max-h-32"
          }`}
        >
          {speechText}
        </div>

        {traceId && onFeedback && (
          <div className="flex items-center justify-end gap-1.5 mt-2 pt-1.5 border-t border-slate-800/80 text-slate-400">
            <span className="text-[10px]">Đánh giá:</span>
            <button
              type="button"
              onClick={() => onFeedback("thumbs_up")}
              className={`p-1 rounded hover:bg-slate-800 ${
                feedback === "thumbs_up" ? "text-emerald-400" : ""
              }`}
            >
              <ThumbsUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onFeedback("thumbs_down")}
              className={`p-1 rounded hover:bg-slate-800 ${
                feedback === "thumbs_down" ? "text-rose-400" : ""
              }`}
            >
              <ThumbsDown className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Speech Bubble Pointer Triangle pointing to Robot Head */}
      <div className="w-3.5 h-3.5 -mt-2 rotate-45 bg-slate-900 border-r border-b border-sky-500/40 z-10" />

      {/* 3D Robot Canvas (full chibi body with arms & legs) */}
      <div
        ref={mountRef}
        className={`w-full transition-all duration-300 ${
          compact ? "h-56 max-w-xs" : "h-80 max-w-sm"
        }`}
      />
    </div>
  );
};
