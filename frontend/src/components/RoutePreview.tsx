import { useEffect, useMemo, useState } from "react";
import { Footprints, Pause, Play, RotateCcw, X } from "lucide-react";
import type { Course } from "../lib/walk";
import { buildRoute } from "../lib/navigation";
import LiveMap from "./LiveMap";

export default function RoutePreview({ course, close }: { course: Course; close: () => void }) {
  const route = useMemo(() => buildRoute(course.points), [course]);
  const [progress, setProgress] = useState(0);
  const [playing, setPlaying] = useState(false);
  const distance = Math.round(progress * course.distance).toLocaleString("ja-JP");
  const total = course.distance.toLocaleString("ja-JP");
  const Icon = playing ? Pause : progress === 1 ? RotateCcw : Play;

  useEffect(() => {
    if (!playing) return;
    let previous = performance.now();
    let frame: number;
    function tick(now: number) {
      const delta = Math.max(0, now - previous);
      previous = now;
      setProgress(value => Math.min(1, value + delta / 18000));
      frame = requestAnimationFrame(tick);
    }
    function pauseIfHidden() {
      if (document.hidden) setPlaying(false);
    }
    frame = requestAnimationFrame(tick);
    document.addEventListener("visibilitychange", pauseIfHidden);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", pauseIfHidden);
    };
  }, [playing]);
  useEffect(() => {
    if (progress === 1) setPlaying(false);
  }, [progress]);

  return <div className="preview-body">
    <header>
      <Footprints size={24} aria-hidden/>
      <div>
        <h2 id="dialog-title">コースプレビュー</h2>
        <p>{total} m ・ 徒歩 約{course.minutes}分</p>
      </div>
      <button className="close" onClick={close} aria-label="プレビューを閉じる"><X size={22}/></button>
    </header>
    <div className="preview-map">
      <LiveMap start={null} course={course} route={route} frame={{ at: progress * route.total }}/>
    </div>
    <div className="playback">
      <button className="play-toggle" onClick={() => {
        if (progress === 1) setProgress(0);
        setPlaying(!playing);
      }}>
        <Icon size={17} aria-hidden/>{playing ? "一時停止" : progress === 1 ? "もう一度" : "再生"}
      </button>
      <div className="timeline">
        <div><span>歩行イメージ</span><strong>{distance} / {total} m</strong></div>
        <input type="range" aria-label="コースの再生位置" aria-valuetext={distance + "メートル"}
          min={0} max={1} step={0.001} value={progress}
          onPointerDown={() => setPlaying(false)}
          onChange={event => {
            setPlaying(false);
            setProgress(event.currentTarget.valueAsNumber);
          }}/>
      </div>
    </div>
  </div>;
}
