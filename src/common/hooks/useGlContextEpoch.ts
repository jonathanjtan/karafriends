import React, { useEffect, useState } from "react";

// A WebGL context goes away underneath a live canvas when the GPU process
// crashes, the driver resets, or an iPhone reclaims a backgrounded tab's
// memory. The browser only gives it back if somebody cancels the loss event,
// and then everything built on it has to be built again. This returns a number
// that goes up each time that happens; put it in the deps of the effect that
// builds the GL resources.
export default function useGlContextEpoch(
  canvasRef: React.RefObject<HTMLCanvasElement | null>,
): number {
  const [epoch, setEpoch] = useState(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const handleLost = (event: Event) => event.preventDefault();
    const handleRestored = () => setEpoch((n) => n + 1);

    canvas.addEventListener("webglcontextlost", handleLost);
    canvas.addEventListener("webglcontextrestored", handleRestored);
    return () => {
      canvas.removeEventListener("webglcontextlost", handleLost);
      canvas.removeEventListener("webglcontextrestored", handleRestored);
    };
  }, []);

  return epoch;
}
