import PixelBlast from "./PixelBlast";
import Particles from "./Particles";
import Threads from "./Threads";
import "./ResearchBackground.css";

export function ResearchBackground({ mode }: { mode: string }) {
  if (!['pixel','particles','threads'].includes(mode)) return null;
  return (
    <div className="research-background" aria-hidden="true">
      {mode === "pixel" ? <PixelBlast
        variant="circle"
        pixelSize={6}
        color="#f7a23a"
        patternScale={3}
        patternDensity={1.05}
        pixelSizeJitter={0.45}
        enableRipples={false}
        liquid
        liquidStrength={0.08}
        liquidRadius={1.1}
        liquidWobbleSpeed={4}
        speed={0.32}
        edgeFade={0.2}
        transparent
      /> : null}
      {mode === "particles" ? <Particles particleColors={["#f7a23a", "#ffffff"]} particleCount={150} particleSpread={12} speed={0.045} particleBaseSize={72} alphaParticles sizeRandomness={0.8} disableRotation={false} /> : null}
      {mode === "threads" ? <Threads color={[0.97, 0.64, 0.23]} amplitude={0.55} distance={0.82} enableMouseInteraction={false} /> : null}
    </div>
  );
}
