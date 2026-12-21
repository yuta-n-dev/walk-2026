import { useEffect, useRef, useState } from "react";
import { LoaderCircle, MapPin, Search, X } from "lucide-react";
import { searchPlaces, type Place } from "../lib/location";
import type { PositionStart } from "../lib/walk";

export default function PlaceSearch({ onSelect }: { onSelect: (place: PositionStart) => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Place[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const current = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => () => current.current?.abort(), []);

  function reset(value: string) {
    current.current?.abort();
    current.current = null;
    setQuery(value);
    setMessage("");
    setResults([]);
    setBusy(false);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!query.trim() || busy) return;
    input.current?.blur();
    setResults([]);
    setMessage("");
    setBusy(true);
    const ctrl = new AbortController();
    current.current = ctrl;
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      const places = await searchPlaces(query, ctrl.signal);
      if (current.current !== ctrl) return;
      setResults(places);
      if (!places.length) setMessage("候補がありません。別の地名や駅名をお試しください。");
    } catch {
      if (current.current === ctrl) setMessage("検索できませんでした。再度試すか地図をタップしてください。");
    } finally {
      clearTimeout(timer);
      if (current.current === ctrl) {
        current.current = null;
        setBusy(false);
      }
    }
  }

  return <div className="place-search">
    <form role="search" onSubmit={submit}>
      <div className="place-input">
        <Search size={18}/>
        <input ref={input} type="search" maxLength={100} autoComplete="off" enterKeyHint="search"
          aria-label="地名・駅名・施設名" placeholder="地名・駅名・施設名を入力"
          value={query} onChange={e => reset(e.target.value)}/>
        {query && <button type="button" aria-label="検索をクリア" onClick={() => { reset(""); input.current?.focus(); }}><X size={16}/></button>}
      </div>
      <button type="submit" disabled={!query.trim() || busy}>{busy ? <LoaderCircle aria-label="検索中" className="spin" size={19}/> : "検索"}</button>
    </form>
    <div role="status">{message}</div>
    {results.length > 0 && <div className="place-results" aria-label="検索結果">
      <div><span>検索候補（Wikipedia）</span><button type="button" onClick={() => setResults([])}>閉じる</button></div>
      {results.map(({point, detail}, i) =>
        <button type="button" key={i} onClick={() => { reset(""); onSelect(point); }}>
          <MapPin size={18}/><span>{point.name}<small>{detail || [point.latitude, point.longitude].join(", ")}</small></span>
        </button>)}
    </div>}
  </div>;
}
