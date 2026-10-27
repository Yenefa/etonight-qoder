import { useEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";

/** A short, bounded two-sided burst. No persistent animation loop after celebration. */
export default function MatchConfetti({ active }: { active: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const reduced = useReducedMotion();
  useEffect(() => {
    const el = canvas.current;
    if (!active || reduced || !el) return;
    const context = el.getContext("2d");
    if (!context) return;
    const width = el.clientWidth,
      height = el.clientHeight;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    el.width = width * ratio;
    el.height = height * ratio;
    context.scale(ratio, ratio);
    const colors = ["#ff655a", "#ffc72e", "#76c370", "#f58bad", "#f5a144"];
    const particles = Array.from({ length: 84 }, (_, i) => {
      const left = i % 2 === 0;
      return {
        x: left ? -8 : width + 8,
        y: 150 + (i % 8) * 12,
        vx: (left ? 1 : -1) * (100 + ((i * 31) % 180)),
        vy: -(170 + ((i * 23) % 230)),
        angle: i * 0.71,
        spin: (i % 2 ? -1 : 1) * (3 + (i % 5)),
        size: 5 + (i % 6),
        color: colors[i % colors.length],
        shape: i % 8 === 0 ? "heart" : i % 3 === 0 ? "ribbon" : "paper",
      };
    });
    let frame = 0,
      previous = 0,
      start = 0;
    function draw(now: number) {
      if (!context) return;
      if (!start) start = now;
      const elapsed = (now - start) / 1000;
      const dt = previous ? Math.min((now - previous) / 1000, 0.035) : 0.016;
      previous = now;
      context.clearRect(0, 0, width, height);
      for (const p of particles) {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 260 * dt;
        p.vx *= Math.pow(0.985, dt * 60);
        p.angle += p.spin * dt;
        context.save();
        context.translate(p.x, p.y);
        context.rotate(p.angle);
        context.globalAlpha = Math.min(1, Math.max(0, (2.7 - elapsed) / 0.7));
        context.fillStyle = p.color;
        if (p.shape === "heart") {
          const s = p.size;
          context.beginPath();
          context.moveTo(0, s * 0.5);
          context.bezierCurveTo(
            -s * 1.5,
            -s * 0.3,
            -s * 0.8,
            -s * 1.3,
            0,
            -s * 0.6,
          );
          context.bezierCurveTo(
            s * 0.8,
            -s * 1.3,
            s * 1.5,
            -s * 0.3,
            0,
            s * 0.5,
          );
          context.fill();
        } else {
          context.fillRect(
            -p.size / 2,
            -p.size / 3,
            p.size,
            p.shape === "ribbon" ? p.size * 2 : p.size * 0.6,
          );
        }
        context.restore();
      }
      if (elapsed < 2.7) frame = requestAnimationFrame(draw);
      else context.clearRect(0, 0, width, height);
    }
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      context.clearRect(0, 0, width, height);
    };
  }, [active, reduced]);
  if (!active || reduced) return null;
  return (
    <canvas ref={canvas} className="match-confetti-canvas" aria-hidden="true" />
  );
}
