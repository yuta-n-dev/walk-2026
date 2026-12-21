import type { PositionStart } from "./walk";

export type Place = { point: PositionStart; detail: string };
type Page = {
  title: string;
  index?: number;
  description?: string;
  coordinates?: { lat: number; lon: number; globe?: string }[];
};

// 送信は検索を実行したときのみ。検索語以外の位置情報・希望は含めない。
export async function searchPlaces(query: string, signal: AbortSignal): Promise<Place[]> {
  const name = query.trim();
  if (!name) return [];
  const params = new URLSearchParams({
    action: "query", format: "json", formatversion: "2", origin: "*",
    generator: "search", gsrsearch: "intitle:" + name, gsrlimit: "15",
    redirects: "1", prop: "coordinates|description", colimit: "max",
  });
  const response = await fetch("https://ja.wikipedia.org/w/api.php?" + params, {
    signal, credentials: "omit", referrerPolicy: "strict-origin",
    headers: { "Api-User-Agent": "Walk2026Demo/1.0 (https://walk-2026-demo-1b2d9c.vercel.app/)" },
  });
  if (!response.ok) throw new Error("search");
  const data = await response.json();
  if (data.error) throw new Error("search");
  const pages: Page[] = data.query?.pages ?? [];
  const rank = (p: Page) => p.title === name ? 0 : p.index ?? 100;
  const results: Place[] = [];
  for (const page of pages.sort((a, b) => rank(a) - rank(b))) {
    const coord = page.coordinates?.[0];
    if (!page.title || !coord || (coord.globe && coord.globe !== "earth")) continue;
    // 事件や災害の記事にも発生場所の座標が付くため、地名の候補から除外する。
    if (/(事故|事件|災害|地震|火災|空襲|の戦い|の乱)(?:\s*\(.*\))?$/.test(page.title) ||
        /廃駅|かつて存在した|かつてあった|すでに閉鎖/.test(page.description ?? "")) continue;
    const { lat: latitude, lon: longitude } = coord;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 85 || Math.abs(longitude) > 180) continue;
    if (results.some(({point}) => point.name === page.title)) continue;
    results.push({
      point: {type: "pin", name: page.title, latitude, longitude, fromSearch: true},
      detail: page.description ?? "",
    });
    if (results.length === 5) break;
  }
  return results;
}

export function gpsError(code: number): string {
  switch (code) {
    case 1: return "位置情報の許可がありません。端末の位置情報サービスと、このサイトの位置情報の許可を確認してください。";
    case 2: return "端末が現在地を特定できませんでした。電波の届く場所でもう一度お試しください。";
    case 3: return "現在地の取得が時間切れになりました。再度試すか「地図で指定」で地名を検索してください。";
    default: return "現在地を取得できませんでした。「地図で指定」から地名を検索できます。";
  }
}

export function locatePosition(geo: Geolocation, signal: AbortSignal): Promise<PositionStart> {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => fail(3), 30000);
    const cancel = () => fail(0);
    function finish() {
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
    function fail(code: number) {
      finish();
      reject(new Error(gpsError(code)));
    }
    function attempt(precise: boolean) {
      if (signal.aborted) return cancel();
      try {
        geo.getCurrentPosition(({coords}) => {
          if (done) return;
          finish();
          resolve({type: "gps", name: "現在地", latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy});
        }, ({code}) => {
          if (done) return;
          // 拒否時には再要求せず、測位失敗と時間切れのときだけ通常精度で再試行する。
          if (precise && (code === 2 || code === 3)) attempt(false);
          else fail(code);
        }, { enableHighAccuracy: precise, maximumAge: precise ? 30000 : 60000, timeout: precise ? 12000 : 8000 });
      } catch (err) {
        fail(err instanceof DOMException && err.name === "SecurityError" ? 1 : 0);
      }
    }
    signal.addEventListener("abort", cancel, { once: true });
    attempt(true);
  });
}
