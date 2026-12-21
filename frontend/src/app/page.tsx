"use client";

import { useEffect, useRef, useState } from "react";
import {
  Armchair, ArrowLeft, ArrowRight, Check, ChevronDown, CircleHelp, Clock3, Coffee,
  Footprints, Leaf, LoaderCircle, LocateFixed, MapPin, Mountain, Route, Sparkles,
  CirclePlay, Navigation, Trees, Waves, X, type LucideIcon,
} from "lucide-react";
import LiveMap from "../components/LiveMap";
import PositionPicker from "../components/PositionPicker";
import RoutePreview from "../components/RoutePreview";
import WalkNavigation from "../components/WalkNavigation";
import { locatePosition } from "../lib/location";
import {
  aiConnected, apiBase, recommend, savedStarts,
  type Course, type Method, type PositionStart, type Start,
} from "../lib/walk";

const moods: [string, LucideIcon, string, string][] = [
  ["自然", Trees, "#369a63", "緑の多い道"],
  ["水辺", Waves, "#328ccc", "川沿いの水辺"],
  ["カフェ", Coffee, "#ae7043", "カフェが多い道"],
  ["のんびり", Armchair, "#a079c5", "ベンチでのんびり"],
  ["運動", Mountain, "#348f91", "運動になる上り坂"],
  ["静かな道", Leaf, "#8aa039", "大通りを避けて静かな道"],
];

function Stats({ distance, minutes }: {distance: number; minutes: number}) {
  return <div className="stats">
    <span><Route/>{distance.toLocaleString("ja-JP")}<small>m</small></span>
    <span><Clock3/><small>約</small>{minutes}<small>分</small></span>
  </div>;
}

function Result({ course, start, back }: {course: Course; start: Start; back: () => void}) {
  const facts = course.type === "streets" ? [
    ["緑地付近", course.green, "%", Trees],
    ["水辺付近", course.water, "%", Waves],
    ["カフェ付近", course.cafe, "%", Coffee],
    ["歩道・小道", course.paths, "%", Footprints],
  ] as const : [
    ["緑地の割合", course.green, "%", Trees],
    ["カフェ", course.cafes, "軒", Coffee],
    ["ベンチ", course.benches, "台", Armchair],
    ["信号", course.signals, "か所", Footprints],
  ] as const;
  return <section className="result" aria-live="polite">
    <button className="back" onClick={back}><ArrowLeft size={18}/>条件を変更</button>
    <div className="result-tag"><Sparkles size={16}/>
      {course.type === "streets" ? "周辺地図からの試作コース" : course.method === "lora" ? "AIで推薦" : "条件に合わせて推薦"}
    </div>
    <h1>{course.title}</h1>
    <p className="start-label"><MapPin size={17}/>
      {start.type === "saved" ? start.name : start.fromSearch ? start.name + "付近" :
        start.type === "gps" ? "現在地付近" : "指定地点付近"} 発着
    </p>
    <Stats {...course}/>
    <p className="summary">{course.summary}</p>
    <dl className="facts">
      {facts.map(([label, number, unit, Icon]) => <div key={label}>
        <dt><Icon size={17}/>{label}</dt>
        <dd>{number}<small>{unit}</small></dd>
      </div>)}
    </dl>
    {course.type === "streets" && <p className="disclaimer">距離・時間・割合は地図データからの概算です。通行可否は未確認です。ナビは目安としてお使いください。</p>}
    <button className="primary" onClick={back}><Route size={21}/>別のコースを探す<ArrowRight size={21}/></button>
  </section>;
}

export default function Home() {
  const [start, setStart] = useState<Start | null>(null);
  const [sites, setSites] = useState<Start[]>([]);
  const [apiError, setApiError] = useState(false);
  const [ai, setAi] = useState(false);
  const [method, setMethod] = useState<Method | "streets">("rule");
  const [pick, setPick] = useState<PositionStart | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [course, setCourse] = useState<Course | null>(null);
  const [loading, setLoading] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState("");
  const [locationError, setLocationError] = useState("");
  const [modal, setModal] = useState<"help" | "location" | "picker" | "preview" | "navigation" | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const gps = useRef<AbortController | null>(null);
  const preference = [...moods.filter(([name]) => selected.includes(name)).map(m => m[3]), text.trim()]
    .filter(Boolean).join("、") || "2,026mに近い道を歩きたい";

  useEffect(() => {
    if (!modal) return;
    if (!dialog.current?.open) dialog.current?.showModal();
    if (!apiBase || modal !== "location") return;
    const ctrl = new AbortController();
    savedStarts(ctrl.signal).then(list => {
      setSites(list);
      setApiError(false);
    }).catch(() => { if (!ctrl.signal.aborted) setApiError(true); });
    aiConnected(ctrl.signal).then(setAi).catch(() => setAi(false));
    return () => ctrl.abort();
  }, [modal]);

  function close() {
    gps.current?.abort();
    setLocating(false);
    setLocationError("");
    setPick(null);
    dialog.current?.close();
    setModal(null);
  }

  function choose(value: Start) {
    setStart(value);
    setError("");
    setMethod("latitude" in value ? "streets" : "rule");
    close();
  }

  function openPicker(value: PositionStart | null) {
    gps.current?.abort();
    setLocationError("");
    setLocating(false);
    setPick(value);
    setModal("picker");
    dialog.current?.scrollTo(0,0);
  }

  async function locate() {
    if (!window.isSecureContext) {
      setLocationError("現在地を使うには、HTTPSの公開URLをブラウザで開いてください。");
      return;
    }
    if (!navigator.geolocation) {
      setLocationError("この環境では位置情報が使えません。地図から指定してください。");
      return;
    }
    gps.current?.abort();
    const ctrl = new AbortController();
    gps.current = ctrl;
    setLocating(true);
    setLocationError("");
    try {
      const position = await locatePosition(navigator.geolocation, ctrl.signal);
      if (!ctrl.signal.aborted) openPicker(position);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setLocating(false);
      setLocationError(err instanceof Error ? err.message : "現在地を取得できませんでした。");
    }
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return;
    if (!start) {
      setModal("location");
      return;
    }
    setError("");
    if (preference.length > 500) {
      setError("散歩の希望はテーマを含めて500文字以内にしてください。");
      return;
    }
    const ctrl = new AbortController();
    request.current = ctrl;
    setLoading(true);
    try {
      let result: Course;
      if ("latitude" in start && method === "streets") {
        const { streetCourse } = await import("../lib/streets");
        result = await streetCourse(start, preference, ctrl.signal);
      } else {
        result = await recommend(start, preference, method === "lora" ? "lora" : "rule", ctrl.signal);
      }
      if (ctrl.signal.aborted) return;
      setCourse(result);
      window.scrollTo({ top: 0, behavior: "instant" });
    } catch (err) {
      if (!ctrl.signal.aborted) setError(err instanceof TypeError
        ? method === "streets" ? "周辺地図を読み込めませんでした。もう一度お試しください。" : "FastAPIに接続できませんでした。サーバーの起動と通信環境を確認してください。"
        : err instanceof Error ? err.message : "もう一度お試しください。");
    } finally {
      if (request.current === ctrl) {
        setLoading(false);
        request.current = null;
      }
    }
  }

  function back() {
    setCourse(null);
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  return <>
    <header className="topbar">
      <div className="brand"><span className="mark" aria-hidden/>WALK<span>2026</span></div>
      <div className="tools">
        <button type="button" className="help" onClick={() => setModal("help")}><CircleHelp size={20}/>使い方</button>
      </div>
    </header>
    <main>
      <div className="map-area">
        {start ? <LiveMap start={start} course={course}/> :
          <div className="map-intro">
            <button type="button" onClick={() => setModal("location")} aria-haspopup="dialog">
              <MapPin size={21}/>出発地点を選ぶ
            </button>
          </div>}
        {course && <div className="course-actions">
          <button className="open-preview" aria-haspopup="dialog" onClick={() => setModal("preview")}>
            <CirclePlay size={19}/>地図でプレビュー
          </button>
          <button className="open-nav" aria-haspopup="dialog" onClick={() => setModal("navigation")}>
            <Navigation size={18}/>徒歩ナビ
          </button>
        </div>}
      </div>

      <div className="sidebar">
        <div className="card">
          {course && start ? <Result course={course} start={start} back={back}/> :
          loading ? <section className="waiting" role="status">
            <Footprints size={52}/>
            <h1>コースを探しています</h1>
            <p>{method === "streets" ? "出発地点の周りで、約2,026mの道を探しています。" : start && "latitude" in start ? "周辺の経路を調べています。数分かかる場合があります。" : "希望に合う散歩道を選んでいます。"}</p>
            <button type="button" className="back" onClick={() => {
              request.current?.abort();
              setLoading(false);
            }}>画面に戻る</button>
          </section> :
          <form onSubmit={submit}>
            <div className="hero">
              <h1>今日はどんな<br/>気分で歩く？</h1>
              <p>約<span>2,026m</span>の散歩道へ</p>
            </div>
            <div className="fields">
              <div>
                <label htmlFor="origin">出発地点 <small>現在地・地図から選択</small></label>
                <button type="button" className="origin-button" id="origin" aria-haspopup="dialog" onClick={() => setModal("location")}>
                  <MapPin size={21}/><span>{start?.name ?? "出発地点を選択"}</span>
                  {start?.type === "pin" && <small>{start.latitude.toFixed(4)}, {start.longitude.toFixed(4)}</small>}
                  {start?.type === "gps" && <small>位置情報を取得済み</small>}
                  <ChevronDown size={19}/>
                </button>
              </div>
              <fieldset>
                <legend>散歩のテーマ <small>複数選択可</small></legend>
                <div className="moods">
                  {moods.map(([name, Icon, color]) => {
                    const on = selected.includes(name);
                    return <button type="button" key={name} aria-pressed={on}
                      onClick={() => setSelected(on ? selected.filter(s => s !== name) : [...selected, name])}>
                      <Icon color={on ? undefined : color} size={19} strokeWidth={2.2}/>{name}
                    </button>;
                  })}
                </div>
              </fieldset>
              <div>
                <label htmlFor="wish">ほかに希望はある？ <small>任意</small></label>
                <textarea id="wish" rows={2} value={text} maxLength={500} onChange={e => setText(e.target.value)}
                  placeholder="例：水辺でのんびり気分転換したい"/>
              </div>
              {start && apiBase && <div className="method">
                <label htmlFor="method">推薦方法</label>
                <select id="method" value={method} onChange={e => setMethod(e.target.value as typeof method)}>
                  {"latitude" in start && <option value="streets">周辺地図で試作</option>}
                  <option value="rule">条件検索（API）</option>
                  <option value="lora">AI推薦{ai ? "" : "（未接続）"}</option>
                </select>
              </div>}
              {error && <p className="error" role="alert">{error}</p>}
              <button className="primary"><Footprints size={23}/>コースをつくる<ArrowRight size={21}/></button>
            </div>
          </form>}
        </div>
      </div>
    </main>
    <dialog ref={dialog} className={modal === "picker" ? "picker" : modal === "preview" || modal === "navigation" ? "preview" : ""} aria-labelledby="dialog-title" onCancel={close}
      onClick={e => { if (e.target === dialog.current) close(); }}>
      {modal === "navigation" && course ? <WalkNavigation course={course} close={close}/>
        : modal === "preview" && course ? <RoutePreview course={course} close={close}/> : <div className="dialog-body">
        <button className="close" onClick={close} aria-label="閉じる"><X size={22}/></button>
        {modal === "help" ? <>
          <h2 id="dialog-title">WALK 2026 の使い方</h2>
          <ol>
            <li>「出発地点」から現在地か地図を選びます。「地図で指定」では地名や駅名も検索できます。ピンを確認して「ここから出発する」を押します。</li>
            <li>テーマを選ぶか、散歩の希望を入力します。おまかせでも大丈夫です。</li>
            <li>「コースをつくる」で約2,026mの周回コースと所要時間を確認します。</li>
            <li>「地図でプレビュー」で一周を再生できます。「徒歩ナビ」から「ナビを開始」を押すと現在地に合わせて案内します。画面を離れたら、戻って「再開」を押します。</li>
          </ol>
          <p>自分で選んだ地点では、地図上の道路を使って周回コースを試作します。水上や道の少ない場所では、出発地点を近くの道路に移してください。</p>
          {apiBase && <p>条件検索・AI推薦と保存地点ではFastAPIに接続します。AI推薦にはColabの接続が必要です。</p>}
        </> : modal === "picker" ? <PositionPicker initial={pick} back={() => setModal("location")} confirm={choose}/> : <>
          <h2 id="dialog-title">出発地点を選択</h2>
          <div className="location-options">
            <button type="button" className="location-row gps" disabled={locating} onClick={locate}>
              {locating ? <LoaderCircle className="spin"/> : <LocateFixed/>}{locating ? "取得中…" : "現在地を使う"}
            </button>
            <button type="button" className="location-row manual" onClick={() => openPicker(
              start?.type === "gps" ? {type: "pin", name: "地図で指定", latitude: start.latitude, longitude: start.longitude}
              : start?.type === "pin" ? start : null)}>
              <MapPin/>地図で指定
            </button>
          </div>
          {locationError && <>
            <p className="error" role="alert">{locationError}</p>
            <details className="gps-help"><summary>iPhoneのSafariで許可を確認する</summary>
              <p>「設定」→「プライバシーとセキュリティ」→「位置情報サービス」で、位置情報とSafariの利用を許可してください。</p>
              <p>Safariのページメニュー →「Webサイトの設定」→「位置情報」を「確認」か「許可」にして、再度「現在地を使う」を押してください。</p>
            </details>
          </>}
          <p>周辺地図をOpenStreetMap・OpenFreeMapから取得します。位置情報は「現在地を使う」を押したときと徒歩ナビの案内中に取得し、移動履歴は保存しません。</p>
          <p>地名検索時は入力した検索語を日本語版Wikipediaに送信します。</p>
          {apiBase && <p>API利用時は経路サービスに座標を送信します。AI推薦では希望と候補の特徴をColabへ送信します。</p>}
          {apiError && <p>FastAPIに接続できません。周辺地図での試作は使えます。</p>}
          {sites.length > 0 && <h3>保存地点</h3>}
          {sites.map(s => <button className="location-row" key={s.name} onClick={() => choose(s)}>
            <MapPin/>{s.name}{start?.type === "saved" && s.name === start.name && <Check/>}
          </button>)}
        </>}
      </div>}
    </dialog>
  </>;
}
