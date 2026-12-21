import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp, Check, CornerUpLeft, CornerUpRight, Flag, LocateFixed, MapPin, Navigation,
  Pause, RotateCcw, TriangleAlert, Volume2, VolumeX, X,
} from "lucide-react";
import { buildRoute, matchFix, type Fix, type Match } from "../lib/navigation";
import type { Course } from "../lib/walk";
import { gpsError } from "../lib/location";
import LiveMap from "./LiveMap";

const actions = {
  left: ["左へ", CornerUpLeft], right: ["右へ", CornerUpRight],
  back: ["折り返し", RotateCcw], finish: ["ゴール", Flag],
} as const;
const meters = (n: number) => Math.round(n).toLocaleString("ja-JP") + " m";
type Status = "ready" | "active" | "paused" | "error" | "arrived";

export default function WalkNavigation({ course, close }: { course: Course; close: () => void }) {
  const route = useMemo(() => buildRoute(course.points), [course]);
  const [status, setStatus] = useState<Status>("ready");
  const [error, setError] = useState("");
  const [fix, setFix] = useState<Fix>();
  const [match, setMatch] = useState<Match>();
  const [voice, setVoice] = useState(false);
  const previous = useRef<Match | undefined>(undefined);
  const active = status === "active";
  const arrived = status === "arrived";
  const ready = status === "ready";

  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let id: number | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let transient: ReturnType<typeof setTimeout> | undefined;
    const geo = navigator.geolocation;
    function fail(message: string) {
      if (disposed) return;
      setError(message);
      setFix(undefined);
      setStatus("error");
    }
    function waitForSignal() {
      if (disposed) return;
      setFix(undefined);
      setError("測位を待っています。位置情報が更新されると自動で再開します。");
    }
    function timeout() {
      clearTimeout(timer);
      clearTimeout(transient);
      transient = undefined;
      timer = setTimeout(waitForSignal, 30000);
    }
    function hide() {
      if (document.hidden) {
        setError("");
        setStatus("paused");
      }
    }
    if (!window.isSecureContext || !geo?.watchPosition) {
      fail("位置情報を利用できません。HTTPSの公開ページをブラウザで開いてください。");
      return;
    }
    timeout();
    document.addEventListener("visibilitychange", hide);
    try {
      id = geo.watchPosition(({ coords, timestamp }) => {
        if (disposed || document.hidden || Date.now() - timestamp > 20000 ||
            !Number.isFinite(coords.latitude + coords.longitude + coords.accuracy)) return;
        const current: Fix = { point: [coords.latitude, coords.longitude], accuracy: coords.accuracy, time: timestamp };
        const next = matchFix(route, current, previous.current);
        previous.current = next;
        setError("");
        setFix(current);
        setMatch(next);
        timeout();
        if (next.state === "arrived") setStatus("arrived");
      }, ({ code }) => {
        if (disposed) return;
        if (code === 1) fail(gpsError(1));
        // 一時的な測位失敗後も同じ監視から次の位置情報が届く。
        else if (!transient) transient = setTimeout(waitForSignal, 2500);
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
    } catch {
      fail("位置情報を利用できません。ブラウザの設定を確認してください。");
    }
    return () => {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(transient);
      document.removeEventListener("visibilitychange", hide);
      if (id !== undefined) geo.clearWatch(id);
    };
  }, [active, route]);

  const at = match?.at ?? 0;
  const fraction = route.total ? at / route.total : 0;
  const remaining = Math.round(course.distance * (1 - fraction));
  const minutes = Math.ceil(course.minutes * (1 - fraction));
  // 曲がり角に着く前に次の案内へ切り替わらないよう、通過後に更新する。
  const turn = route.turns.find(t => t.at >= at - 3) ?? route.turns[route.turns.length - 1];
  const [action, TurnIcon] = actions[turn.kind];
  const until = Math.max(0, Math.round(turn.at - at));
  const walking = active && !!fix && match?.state === "walking";
  const distanceText = until <= 3 ? "この付近で" : until <= 8 ? "まもなく" : meters(until) + " 先";
  const heading = route.direction(at);
  const warning = active && !!fix && (match?.state === "weak" || match?.state === "off");
  const [title, detail, Icon] = ready ? ["徒歩ナビ", "位置情報でコースをたどります", Navigation] as const
    : arrived ? ["ゴールに到着しました", "おつかれさまでした！", Check] as const
    : status === "error" ? ["位置情報を確認", "案内を停止しています", TriangleAlert] as const
    : !active ? ["一時停止中", "位置情報の取得を停止しました", Pause] as const
    : !fix ? ["現在地を取得中…", error ? "案内を保留しています" : "位置情報の利用を許可してください", LocateFixed] as const
    : match?.state === "weak" ? ["位置情報が不正確です", "精度が上がるまで案内を保留します", TriangleAlert] as const
    : match?.state === "start" ? ["出発点まで " + meters(match.gap), "直線距離 ・ ピンの近くで案内開始", MapPin] as const
    : match?.state === "off" ? ["コースを外れています", "元の区間に戻ると案内を再開します", TriangleAlert] as const
    : [distanceText + " " + action, "コースの進行方向は" + heading + " ・ 地図の上が北", TurnIcon] as const;

  // 区間が変わったときと曲がる直前だけ読み上げる。座標は読み上げに含めない。
  const cue = walking ? turn.at + (until <= 20 ? "-near" : "-far") : match?.state;
  const lastCue = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!voice || (!active && !arrived) || !fix) {
      lastCue.current = undefined;
      return;
    }
    if (lastCue.current === cue) return;
    lastCue.current = cue;
    speechSynthesis.cancel();
    const text = new SpeechSynthesisUtterance(title.replace(" m", "メートル").replace(" 先 ", "先、"));
    text.lang = "ja-JP";
    speechSynthesis.speak(text);
  }, [active, arrived, voice, cue, title, fix]);
  useEffect(() => {
    if (voice) return () => window.speechSynthesis.cancel();
  }, [voice, active]);

  function start() {
    setFix(undefined);
    setError("");
    setStatus("active");
  }

  function toggleVoice() {
    // ユーザー操作の中で読み上げを開始し、音声が使えることを確認できるようにする。
    if (!voice && (!active || !fix)) {
      const sample = new SpeechSynthesisUtterance("音声案内をオンにしました");
      sample.lang = "ja-JP";
      speechSynthesis.speak(sample);
    }
    setVoice(!voice);
  }

  return <div className="preview-body navigation">
    <header className={warning || error ? "caution" : ""}>
      <Icon size={32} aria-hidden/>
      <div aria-live="polite">
        <h2 id="dialog-title">{title}</h2>
        <p>{detail}</p>
      </div>
      <button className="close" onClick={close} aria-label="徒歩ナビを閉じる"><X size={22}/></button>
    </header>
    <div className="preview-map">
      <LiveMap start={null} course={course} route={route} navigation
        frame={{ at, fix: active || arrived ? fix : undefined, target: walking ? turn.point : undefined }}/>
    </div>
    <footer>
      <div className="nav-stats">
        <div>
          <span>{ready ? "コース全体" : arrived ? "完歩" : "コース残り"}</span>
          <strong>{meters(arrived ? course.distance : remaining)}</strong>
          {!arrived && <span>約{minutes}分</span>}
        </div>
        {active && fix && <small>精度 ±{meters(fix.accuracy)}</small>}
      </div>
      <progress value={fraction} max={1} aria-label="コースの進み具合"/>
      {ready && <p>開始すると、この画面で位置情報を継続して取得します。移動履歴は保存しません。</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {!arrived && <p>試作ナビです。通行可否は未確認です。現地の標識や周囲の安全を優先してください。</p>}
      <div className="nav-actions">
        {!arrived && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window &&
          <button className="voice" aria-pressed={voice} onClick={toggleVoice}>
            {voice ? <Volume2 size={18}/> : <VolumeX size={18}/>}音声{voice ? "オン" : "オフ"}
          </button>}
        {active ? <button onClick={() => { setError(""); setStatus("paused"); }}><Pause size={16}/>一時停止</button>
          : !arrived && <button className="nav-start" disabled={!route.total} onClick={start}>
            <Navigation size={18}/>{ready ? "ナビを開始" : error ? "再取得" : "再開"}
          </button>}
        {!ready && <button className="nav-end" onClick={close}>{arrived ? "結果に戻る" : "終了"}</button>}
      </div>
    </footer>
  </div>;
}
