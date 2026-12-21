// FastAPIを指定しない静的ビルドでは道路データからブラウザで経路を作る。
export const apiBase = (process.env.NEXT_PUBLIC_WALK_API_URL ??
  (process.env.NODE_ENV === "development" ? "http://127.0.0.1:8001" : "")).replace(/\/+$/, "");

export type Method = "rule" | "lora";
export type PositionStart = {
  type: "gps" | "pin"; latitude: number; longitude: number; name: string; accuracy?: number; fromSearch?: boolean;
};
export type Start =
  | { type: "saved"; site: string; name: string }
  | PositionStart;

export type Course = {
  title: string;
  distance: number;
  minutes: number;
  green: number;
  summary: string;
} & (
  | { type: "api"; method: Method; points: [number, number][]; cafes: number; signals: number; benches: number }
  | { type: "streets"; points: [number, number][]; offset: number; water: number; cafe: number; paths: number }
);

type Site = { site: string; name: string };
export async function savedStarts(signal: AbortSignal): Promise<Start[]> {
  const response = await fetch(apiBase + "/sites", { signal });
  if (!response.ok) throw new Error("保存地点を取得できませんでした。");
  const sites: Site[] = await response.json();
  return sites.map(({ site, name }) => ({ type: "saved", site, name }));
}

export async function aiConnected(signal: AbortSignal): Promise<boolean> {
  const response = await fetch(apiBase + "/ai/status", { signal });
  return response.ok && (await response.json()).recent_poll === true;
}

type Recommendation = {
  method: Method;
  duration_minutes: number;
  summary: string;
  geometry: { type: string; coordinates: number[][] };
  features: {
    distance: number; green_ratio: number; cafes: number;
    traffic_signals: number; benches: number;
  };
};

export function parseCourse(data: Recommendation): Course {
  const { geometry, features, duration_minutes, summary, method } = data;
  if (geometry?.type !== "LineString" || !Array.isArray(geometry.coordinates) ||
      geometry.coordinates.length < 2 || !features ||
      ![features.distance, features.green_ratio, features.cafes, features.traffic_signals,
        features.benches, duration_minutes].every(Number.isFinite) ||
      typeof summary !== "string" || !["rule", "lora"].includes(method)) {
    throw new Error("コース情報を読み取れませんでした。");
  }
  const points = geometry.coordinates.map(([lng, lat]): [number, number] => {
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      throw new Error("コースの座標を確認してください。");
    }
    return [lat, lng]; // GeoJSON → Leaflet。標高は表示に使用しない。
  });
  return {
    type: "api", method, points, title: "今日のおすすめコース", summary,
    distance: Math.round(features.distance), minutes: Math.round(duration_minutes),
    green: Math.round(features.green_ratio * 100), cafes: features.cafes,
    signals: features.traffic_signals, benches: features.benches,
  };
}

const errors: Record<number, string> = {
  404: "地点が見つかりません。出発地点を選び直してください。",
  422: "出発地点と散歩の希望を確認してください。",
  429: "別のコースを取得中です。少し待ってからお試しください。",
  500: "保存された経路を読み込めませんでした。",
  502: "経路や周辺情報の取得に失敗しました。もう一度お試しください。",
  503: "現在この方法ではコースを作れません。",
  504: "AIの応答に時間がかかっています。条件検索も試せます。",
};

export async function recommend(start: Start, preference: string,
  method: Method, signal: AbortSignal): Promise<Course> {
  const source = start.type === "saved"
    ? { site: start.site }
    : { latitude: start.latitude, longitude: start.longitude };
  const response = await fetch(apiBase + (start.type === "saved" ? "/recommend" : "/recommend/live"), {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...source, preference, method }),
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => null))?.detail;
    if (response.status === 503 && typeof detail === "string") {
      if (detail.includes("ORS_API_KEY")) throw new Error("経路生成のAPIキーが未設定です。「周辺地図で試作」を選んでください。");
      if (detail.includes("Colab")) throw new Error("AIが未接続です。条件検索に切り替えてお試しください。");
    }
    throw new Error(errors[response.status] ?? "コースを取得できませんでした。");
  }
  return parseCourse(await response.json());
}
