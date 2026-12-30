"use client";

import { Canvas, useThree } from "@react-three/fiber";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { useEffect, useRef, useState } from "react";
import type { Group } from "three";
import { RotateCcw, RotateCw, Scan } from "lucide-react";
import { Button } from "@/components/ui/button";
import { translate as uiText, useLanguage } from "./language";

// Keep the one immutable asset across opens. A failed transfer must be
// retryable and must not throw inside the separate WebGL renderer.
let model: Promise<Group> | undefined;
function loadModel() {
  model ??= new GLTFLoader().loadAsync("/pv-stack.glb")
    .then(asset => asset.scene)
    .catch(error => {
      model = undefined;
      throw error;
    });
  return model;
}

function Rack({ scene, yaw, tilt }: { scene: Group; yaw: number; tilt: number }) {
  const { width, height } = useThree(state => state.size);
  const scale = Math.min(width, height) / 5.65;
  return (
    <group rotation={[tilt, yaw, 0, "XYZ"]} scale={scale}>
      <primitive object={scene} dispose={null} />
    </group>
  );
}

export default function StackScene({ onUnavailable }: { onUnavailable?: () => void }) {
  useLanguage();
  const [scene, setScene] = useState<Group | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let closed = false;
    loadModel().then(asset => {
      if (!closed) setScene(asset);
    }, () => {
      if (closed) return;
      setFailed(true);
      onUnavailable?.();
    });
    return () => { closed = true; };
  }, [onUnavailable]);
  const [pose, setPose] = useState({ yaw: -.64, tilt: .6 });
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const turn = (x: number, y = 0) => setPose(p => ({
    yaw: p.yaw + x, tilt: Math.max(-1.3, Math.min(1.3, p.tilt + y)),
  }));
  if (!scene) {
    return <div className="pv-stack-still" role="status">{failed ? uiText("نمای ثابت روی این دستگاه") : uiText("در حال دریافت")}</div>;
  }
  return (
    <div>
      <div className="pv-stage-3d" tabIndex={0} role="group" aria-label={uiText("نمای سه‌بعدی سرور")}
        onKeyDown={e => {
          switch (e.key) {
            case "ArrowLeft": turn(-.25); break;
            case "ArrowRight": turn(.25); break;
            case "ArrowUp": turn(0, .15); break;
            case "ArrowDown": turn(0, -.15); break;
            default: return;
          }
          e.preventDefault();
        }}
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
        }}
        onPointerMove={e => {
          const last = drag.current;
          if (!last || last.id !== e.pointerId) return;
          turn((e.clientX - last.x) / 100, (e.clientY - last.y) / 100);
          last.x = e.clientX;
          last.y = e.clientY;
        }}
        onLostPointerCapture={() => { drag.current = null; }}>
        <Canvas orthographic camera={{ position: [0, 0, 600], zoom: 1, near: .1, far: 1200 }}
          dpr={[1, 1.5]} frameloop="demand" gl={{ antialias: true, powerPreference: "low-power" }}
          fallback={<div className="pv-stack-still">{uiText("نمای ثابت روی این دستگاه")}</div>}>
          <hemisphereLight args={["#fff6df", "#e2dacf", 1.9]} />
          <directionalLight position={[-3, 5, 4]} intensity={3.8} color="#fff4e2" />
          <directionalLight position={[4, 1, -3]} intensity={5.5} color="#ffca7d" />
          <directionalLight position={[2, -2, 4]} intensity={1.4} />
          <Rack scene={scene} {...pose} />
        </Canvas>
      </div>
      <div className="mt-3 flex justify-center gap-3" dir="ltr">
        <Button type="button" size="icon" variant="outline" title={uiText("چرخش به چپ")} onClick={() => turn(-.4)}><RotateCcw /></Button>
        <Button type="button" variant="outline" onClick={() => setPose({ yaw: -.64, tilt: .6 })}><Scan />{uiText("زاویهٔ اولیه")}</Button>
        <Button type="button" size="icon" variant="outline" title={uiText("چرخش به راست")} onClick={() => turn(.4)}><RotateCw /></Button>
      </div>
    </div>
  );
}
