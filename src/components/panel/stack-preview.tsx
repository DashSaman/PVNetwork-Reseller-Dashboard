"use client";

import { Component, lazy, Suspense, useCallback, useState, type ReactNode } from "react";
import { Box } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { translate as uiText, useLanguage } from "./language";

// Only load the 3D runtime when requested, even on a WebGL-capable device.
const Scene = lazy(() => import("./stack-scene"));

function supportsWebGL() {
  // Probe only on demand. A canvas fallback is hidden when WebGL is blocked
  // but the browser still implements HTMLCanvasElement.
  try {
    const gl = document.createElement("canvas").getContext("webgl2", { powerPreference: "low-power" });
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch { return false; }
}

function Still() {
  return <div className="pv-stack-still" role="status">{uiText("نمای ثابت روی این دستگاه")}</div>;
}

class StaticFallback extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <Still /> : this.props.children;
  }
}

export function StackPreview({ placement }: { placement: "login" | "dashboard" }) {
  useLanguage();
  const [open, setOpen] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const showStill = useCallback(() => setInteractive(false), []);
  return (
    <Dialog open={open} onOpenChange={next => {
      if (next) setInteractive(supportsWebGL());
      setOpen(next);
    }}>
      <DialogTrigger className={"pv-stack-button pv-stack-" + placement} aria-label={uiText("نمای سه‌بعدی سرور")}>
        <span><Box aria-hidden size={16} />3D</span>
      </DialogTrigger>
      <DialogContent className="pv-viewer sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{uiText("نمای سه‌بعدی سرور")}</DialogTitle>
          <DialogDescription>{interactive ? uiText("مدل را بکشید یا با کلیدهای جهت‌نما بچرخانید.") : uiText("نمای ثابت روی این دستگاه")}</DialogDescription>
        </DialogHeader>
        {open && !interactive && <div className="pv-stack-still" aria-hidden="true" />}
        {open && interactive && <StaticFallback>
          <Suspense fallback={<div className="pv-stack-still" role="status">{uiText("در حال دریافت")}</div>}>
            <Scene onUnavailable={showStill} />
          </Suspense>
        </StaticFallback>}
      </DialogContent>
    </Dialog>
  );
}
