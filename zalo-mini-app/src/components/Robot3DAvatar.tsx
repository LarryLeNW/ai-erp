import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import { ThumbsDown, ThumbsUp, Volume2, VolumeX } from "lucide-react";

interface Robot3DAvatarProps {
  isSpeaking: boolean;
  isListening: boolean;
  isThinking: boolean;
  speakingLevel: number; // 0..1
  micLevel: number; // 0..1
  speechText: string;
  userSubtitle?: string;
  compact?: boolean;
  canReplay?: boolean;
  onReplayToggle?: () => void;
  traceId?: string | null;
  feedback?: "thumbs_up" | "thumbs_down" | null;
  onFeedback?: (fb: "thumbs_up" | "thumbs_down") => void;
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
  canReplay = false,
  onReplayToggle,
  traceId,
  feedback,
  onFeedback,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);

  // Live animation state refs so Three.js loop reads latest props without re-mounting WebGL
  const stateRef = useRef({
    isSpeaking,
    isListening,
    isThinking,
    speakingLevel,
    micLevel,
  });
  stateRef.current = {
    isSpeaking,
    isListening,
    isThinking,
    speakingLevel,
    micLevel,
  };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      36,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.1,
      50,
    );
    camera.position.set(0, 0.25, 5.2);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    // Lighting
    const ambient = new THREE.AmbientLight(0xdbeafe, 0.9);
    scene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.5);
    keyLight.position.set(3, 5, 4);
    scene.add(keyLight);

    const rimLight = new THREE.PointLight(0x38bdf8, 2.2, 12);
    rimLight.position.set(-2.5, 1.8, 2.5);
    scene.add(rimLight);

    const accentLight = new THREE.PointLight(0x818cf8, 1.6, 10);
    accentLight.position.set(2.5, -1, 2);
    scene.add(accentLight);

    // Robot Root
    const robot = new THREE.Group();
    scene.add(robot);

    // Materials
    const shellMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      metalness: 0.35,
      roughness: 0.25,
    });
    const darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      metalness: 0.65,
      roughness: 0.3,
    });
    const visorMat = new THREE.MeshStandardMaterial({
      color: 0x090f1d,
      metalness: 0.85,
      roughness: 0.12,
    });
    const glowMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x38bdf8,
      emissiveIntensity: 1.4,
      roughness: 0.2,
    });
    const mouthGlowMat = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: 0x22d3ee,
      emissiveIntensity: 1.3,
      roughness: 0.2,
    });

    // Head Group
    const head = new THREE.Group();
    head.position.set(0, 0.35, 0);
    robot.add(head);

    // Main Head Shell (rounded box look via scaled sphere + cylinder bevels)
    const headGeo = new THREE.BoxGeometry(1.9, 1.45, 1.45);
    const headShell = new THREE.Mesh(headGeo, shellMat);
    head.add(headShell);

    // Rounded Cheek/Top Bezel
    const visorGeo = new THREE.BoxGeometry(1.64, 1.08, 0.12);
    const visor = new THREE.Mesh(visorGeo, visorMat);
    visor.position.set(0, 0.02, 0.72);
    head.add(visor);

    // Ear Pods
    const earGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.22, 24);
    earGeo.rotateZ(Math.PI / 2);
    const leftEar = new THREE.Mesh(earGeo, darkMetalMat);
    leftEar.position.set(-1.02, 0.05, 0);
    const rightEar = new THREE.Mesh(earGeo, darkMetalMat);
    rightEar.position.set(1.02, 0.05, 0);
    head.add(leftEar, rightEar);

    const earRingGeo = new THREE.TorusGeometry(0.24, 0.035, 12, 28);
    earRingGeo.rotateY(Math.PI / 2);
    const leftRing = new THREE.Mesh(earRingGeo, glowMat);
    leftRing.position.set(-1.13, 0.05, 0);
    const rightRing = new THREE.Mesh(earRingGeo, glowMat);
    rightRing.position.set(1.13, 0.05, 0);
    head.add(leftRing, rightRing);

    // Antenna
    const stemGeo = new THREE.CylinderGeometry(0.035, 0.05, 0.42, 12);
    const stem = new THREE.Mesh(stemGeo, darkMetalMat);
    stem.position.set(0, 0.92, 0);
    head.add(stem);

    const orbGeo = new THREE.SphereGeometry(0.13, 20, 20);
    const antennaOrb = new THREE.Mesh(orbGeo, glowMat);
    antennaOrb.position.set(0, 1.16, 0);
    head.add(antennaOrb);

    // Eyes
    const eyeGeo = new THREE.CapsuleGeometry(0.11, 0.14, 8, 16);
    const leftEye = new THREE.Mesh(eyeGeo, glowMat);
    leftEye.position.set(-0.38, 0.2, 0.79);
    const rightEye = new THREE.Mesh(eyeGeo, glowMat);
    rightEye.position.set(0.38, 0.2, 0.79);
    head.add(leftEye, rightEye);

    // Articulated Mouth (Upper lip + Glowing Mouth Cavity + Lower Jaw that opens/closes)
    const upperLipGeo = new THREE.BoxGeometry(0.68, 0.07, 0.08);
    const upperLip = new THREE.Mesh(upperLipGeo, darkMetalMat);
    upperLip.position.set(0, -0.17, 0.79);
    head.add(upperLip);

    const mouthGlowGeo = new THREE.BoxGeometry(0.56, 0.2, 0.06);
    const mouthGlow = new THREE.Mesh(mouthGlowGeo, mouthGlowMat);
    mouthGlow.position.set(0, -0.25, 0.775);
    mouthGlow.scale.y = 0.12;
    head.add(mouthGlow);

    const lowerJaw = new THREE.Group();
    lowerJaw.position.set(0, -0.22, 0.79);
    const jawPlateGeo = new THREE.BoxGeometry(0.68, 0.11, 0.09);
    const jawPlate = new THREE.Mesh(jawPlateGeo, shellMat);
    jawPlate.position.set(0, -0.05, 0);
    lowerJaw.add(jawPlate);
    head.add(lowerJaw);

    // Neck & Upper Shoulders
    const neckGeo = new THREE.CylinderGeometry(0.24, 0.3, 0.34, 16);
    const neck = new THREE.Mesh(neckGeo, darkMetalMat);
    neck.position.set(0, -0.5, 0);
    robot.add(neck);

    const torsoGeo = new THREE.CylinderGeometry(0.75, 0.92, 0.75, 24);
    const torso = new THREE.Mesh(torsoGeo, shellMat);
    torso.position.set(0, -0.96, 0);
    robot.add(torso);

    const chestBadgeGeo = new THREE.BoxGeometry(0.46, 0.22, 0.1);
    const chestBadge = new THREE.Mesh(chestBadgeGeo, glowMat);
    chestBadge.position.set(0, -0.88, 0.78);
    robot.add(chestBadge);

    // Subtle pointer tracking
    let targetLookX = 0;
    let targetLookY = 0;
    const onPointerMove = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      targetLookX = ((e.clientX - rect.left) / rect.width - 0.5) * 0.35;
      targetLookY = ((e.clientY - rect.top) / rect.height - 0.5) * 0.22;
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
    let smoothMouth = 0;
    let nextBlinkAt = performance.now() + 2600;

    const animate = (now: number) => {
      rafId = window.requestAnimationFrame(animate);
      const t = now * 0.001;
      const st = stateRef.current;

      // Color theme by state
      const targetColor = st.isListening
        ? new THREE.Color(0xf43f5e)
        : st.isThinking
          ? new THREE.Color(0xa855f7)
          : st.isSpeaking
            ? new THREE.Color(0x22d3ee)
            : new THREE.Color(0x38bdf8);

      glowMat.color.lerp(targetColor, 0.12);
      glowMat.emissive.lerp(targetColor, 0.12);
      mouthGlowMat.color.lerp(targetColor, 0.15);
      mouthGlowMat.emissive.lerp(targetColor, 0.15);

      // Gentle float
      robot.position.y = Math.sin(t * 2.1) * 0.055;

      // Head pose & speech nod
      const nodOffset = st.isSpeaking ? Math.sin(t * 9.5) * 0.04 : 0;
      const tiltOffset = st.isListening ? -0.06 : st.isThinking ? Math.sin(t * 3.0) * 0.08 : 0;
      head.rotation.y += (targetLookX + tiltOffset - head.rotation.y) * 0.08;
      head.rotation.x += (targetLookY + nodOffset - head.rotation.x) * 0.1;

      // Eye blink
      let eyeScaleY = 1;
      if (now >= nextBlinkAt) {
        const blinkElapsed = now - nextBlinkAt;
        if (blinkElapsed < 140) {
          eyeScaleY = 0.12;
        } else {
          nextBlinkAt = now + 2400 + Math.random() * 2400;
        }
      } else if (st.isSpeaking) {
        eyeScaleY = 0.88 + Math.sin(t * 7) * 0.08;
      }
      leftEye.scale.y = eyeScaleY;
      rightEye.scale.y = eyeScaleY;

      // Lip-sync mouth open/close
      let desiredMouth = 0;
      if (st.isSpeaking) {
        const fallbackWave = 0.35 + Math.abs(Math.sin(t * 14.5)) * 0.45 + Math.abs(Math.cos(t * 23)) * 0.2;
        desiredMouth = st.speakingLevel > 0.02 ? Math.min(1, st.speakingLevel * 1.35) : fallbackWave;
      } else if (st.isListening) {
        desiredMouth = Math.min(0.2, st.micLevel * 0.25);
      }
      smoothMouth += (desiredMouth - smoothMouth) * 0.38;

      // Animate jaw opening & inner mouth glow height
      lowerJaw.position.y = -0.22 - smoothMouth * 0.17;
      lowerJaw.rotation.x = smoothMouth * 0.18;
      mouthGlow.scale.y = Math.max(0.08, smoothMouth * 1.15);
      mouthGlow.position.y = -0.21 - smoothMouth * 0.085;
      mouthGlowMat.emissiveIntensity = st.isSpeaking ? 1.2 + smoothMouth * 1.8 : 0.4;

      // Antenna & ear ring pulse
      const pulse = st.isListening
        ? 1 + st.micLevel * 0.45
        : st.isThinking
          ? 1 + Math.sin(t * 8) * 0.22
          : 1 + smoothMouth * 0.2;
      antennaOrb.scale.setScalar(pulse);
      leftRing.scale.setScalar(1 + (st.isListening ? st.micLevel * 0.2 : smoothMouth * 0.12));
      rightRing.scale.setScalar(1 + (st.isListening ? st.micLevel * 0.2 : smoothMouth * 0.12));

      renderer.render(scene, camera);
    };

    rafId = window.requestAnimationFrame(animate);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onPointerMove);
      resizeObserver.disconnect();
      renderer.dispose();
    };
  }, []);

  const statusLabel = isListening
    ? "Đang lắng nghe bạn..."
    : isThinking
      ? "Đang xử lý câu trả lời..."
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
              ? "bg-indigo-950/75 border-indigo-500/45 text-indigo-100"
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
            compact ? "max-h-20" : "max-h-36"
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

      {/* 3D Robot Canvas */}
      <div
        ref={mountRef}
        className={`w-full transition-all duration-300 ${
          compact ? "h-44 max-w-xs" : "h-64 max-w-sm"
        }`}
      />
    </div>
  );
};
