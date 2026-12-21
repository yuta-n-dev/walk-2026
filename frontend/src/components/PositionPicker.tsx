import { useState } from "react";
import { ArrowLeft, ArrowRight, MapPin } from "lucide-react";
import LiveMap from "./LiveMap";
import PlaceSearch from "./PlaceSearch";
import type { PositionStart } from "../lib/walk";

export default function PositionPicker({ initial, back, confirm }: {
  initial: PositionStart | null; back: () => void; confirm: (point: PositionStart) => void;
}) {
  const [center, setCenter] = useState(initial);
  const [point, setPoint] = useState(initial);

  function jump(value: PositionStart) {
    setCenter({...value});
    setPoint(value);
  }

  return <>
    <button className="back" type="button" onClick={back}><ArrowLeft size={18}/>選び直す</button>
    <h2 id="dialog-title">{point?.type === "gps" ? "現在地を確認" : "地図で出発地点を指定"}</h2>
    {initial?.type !== "gps" && <PlaceSearch onSelect={jump}/>}
    <div className="picker-map">
      <LiveMap start={center} onPick={setPoint}/>
    </div>
    <p>{point?.accuracy && point.accuracy > 100 ? "位置に誤差があります。ピンをドラッグして調整してください。" :
      point ? "地図をタップするか、ピンをドラッグして調整できます。" : "検索結果を選ぶか、地図を拡大して出発地点をタップしてください。"}</p>
    {point && <div className="pin-readout" aria-live="polite">
      <MapPin size={18}/><strong>{point.name}</strong>
      <span>{point.accuracy ? `精度の目安 約${Math.round(point.accuracy)}m` : `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`}</span>
    </div>}
    <div className="jump">
      <details>
        <summary>緯度・経度で入力</summary>
        <form key={point?.latitude + "/" + point?.longitude} onSubmit={e => {
          e.preventDefault();
          const form = e.currentTarget;
          const data = new FormData(form);
          jump({type: "pin", name: "座標で指定", latitude: Number(data.get("lat")), longitude: Number(data.get("lng"))});
          form.closest("details")?.removeAttribute("open");
        }}>
          <label>緯度<input name="lat" type="number" step="any" required min="-85" max="85" defaultValue={point?.latitude.toFixed(6) ?? ""}/></label>
          <label>経度<input name="lng" type="number" step="any" required min="-180" max="180" defaultValue={point?.longitude.toFixed(6) ?? ""}/></label>
          <button type="submit">反映</button>
        </form>
      </details>
    </div>
    <button type="button" className="primary" disabled={!point} onClick={() => point && confirm(point)}>
      ここから出発する<ArrowRight size={21}/>
    </button>
  </>;
}
