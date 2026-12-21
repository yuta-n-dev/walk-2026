import { VectorTile } from "@mapbox/vector-tile";
import Pbf from "pbf";
import type { Course, PositionStart } from "./walk";

type XY = { x: number; y: number };
type Tile = XY & { data: VectorTile };
type Road = { length: number; path: boolean; stairs: boolean; busy: boolean; elevated: boolean };
type Vertex = XY & { links: Map<Vertex, Road> };
type Zone = "water" | "green" | "cafe";
type Scene = Record<Zone, Set<string>>;
type Network = { roads: Map<string, Vertex>; scene: Scene };
const target = 2026;
const zoom = 14;
const size = 2 ** zoom;
const rad = Math.PI / 180;
const distance = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y);

function projection({ latitude, longitude }: PositionStart) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 85 || Math.abs(longitude) > 180) {
    throw new Error("地図の表示範囲内で出発地点を指定してください。");
  }
  const x = (longitude / 360 + .5) * size;
  const y = (1 - Math.asinh(Math.tan(latitude * rad)) / Math.PI) * size / 2;
  const scale = 40075017 * Math.cos(latitude * rad) / size;
  return {
    x, y, scale,
    toLatLng(p: XY): [number, number] {
      return [Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + p.y / scale) / size))) / rad,
        ((x + p.x / scale) / size - .5) * 360];
    },
  };
}

async function tilesNear(origin: ReturnType<typeof projection>, signal: AbortSignal) {
  const resp = await fetch("https://tiles.openfreemap.org/planet", { signal });
  if (!resp.ok) throw new Error("tiles");
  const pattern: string = (await resp.json()).tiles[0];
  const radius = 1050 / origin.scale;
  const requests: Promise<Tile>[] = [];
  const width = Math.floor(origin.x + radius) - Math.floor(origin.x - radius) + 1;
  const height = Math.floor(origin.y + radius) - Math.floor(origin.y - radius) + 1;
  if (width * height > 16) throw new Error("range");
  for (let x = Math.floor(origin.x - radius); x <= Math.floor(origin.x + radius); x++) {
    for (let y = Math.floor(origin.y - radius); y <= Math.floor(origin.y + radius); y++) {
      const url = pattern.replace("{z}", String(zoom)).replace("{x}", String(x)).replace("{y}", String(y));
      if (!url.startsWith("https://tiles.openfreemap.org/")) throw new Error("tiles");
      requests.push(fetch(url, { signal }).then(async res => {
        if (!res.ok) throw new Error("tile");
        return { x, y, data: new VectorTile(new Pbf(new Uint8Array(await res.arrayBuffer()))) };
      }));
    }
  }
  return Promise.all(requests);
}

function connect(a: Vertex, b: Vertex, kind: Omit<Road, "length">) {
  const road = { ...kind, length: distance(a, b) };
  if (!road.length) return;
  a.links.set(b, road);
  b.links.set(a, road);
}

// 同じ地図上の頂点だけをつなぐ。立体交差などの線の交点には道を追加しない。
function buildNetwork(tiles: Tile[], origin: ReturnType<typeof projection>): Network {
  const roads = new Map<string, Vertex>();
  const scene: Scene = { water: new Set(), green: new Set(), cafe: new Set() };
  for (const tile of tiles) {
    for (const name of ["transportation", "water", "waterway", "landcover", "poi"]) {
      const layer = tile.data.layers[name];
      if (!layer) continue;
      for (let i = 0; i < layer.length; i++) {
        const feature = layer.feature(i);
        const p = feature.properties;
        const kind = String(p.class);
        if (name === "transportation") {
          if (feature.type !== 2 || !["minor", "tertiary", "path", "service", "secondary", "primary"].includes(kind) ||
              ["no", "private"].includes(String(p.access)) || ["no", "private"].includes(String(p.foot)) ||
              p.ramp || p.toll || p.brunnel === "tunnel" || p.service === "driveway" ||
              ["platform", "corridor", "cycleway"].includes(String(p.subclass))) continue;
        } else if (name === "poi" ? kind !== "cafe" : name === "landcover" ? !["grass", "wood"].includes(kind) : kind === "swimming_pool") {
          continue;
        }
        for (const line of feature.loadGeometry()) {
          let prev: Vertex | undefined;
          for (const point of line) {
            const x = (tile.x - origin.x + point.x / feature.extent) * origin.scale;
            const y = (tile.y - origin.y + point.y / feature.extent) * origin.scale;
            if (Math.abs(x) > 1250 || Math.abs(y) > 1250) { prev = undefined; continue; }
            if (name !== "transportation") {
              const zone = name === "poi" ? "cafe" : name === "landcover" ? "green" : "water";
              // 約40m四方のマスと、その周りのマスを「付近」の目安にする。
              for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
                scene[zone].add(cell(x + dx * 40, y + dy * 40));
              }
              continue;
            }
            const level = p.brunnel && point !== line[0] && point !== line.at(-1) ? p.brunnel : "";
            const key = [tile.x + point.x / feature.extent, tile.y + point.y / feature.extent, level].join("/");
            let vertex = roads.get(key);
            if (!vertex) {
              vertex = { x, y, links: new Map() };
              roads.set(key, vertex);
            }
            if (prev) connect(prev, vertex, { path: kind === "path", stairs: p.subclass === "steps", elevated: !!p.brunnel || !!p.layer,
              busy: ["primary", "secondary", "tertiary"].includes(kind) });
            prev = vertex;
          }
        }
      }
    }
  }
  joinEnds(roads);
  return { roads, scene };
}

const cell = (x: number, y: number) => Math.floor(x / 40) + "/" + Math.floor(y / 40);

// ベクター地図の簡略化で、T字路の端点が相手の線分からわずかに離れる場合がある。
// 橋や高架を除き、端点が1.5m以内にある場合のみ同じ交差点として扱う。
function joinEnds(roads: Network["roads"]) {
  const buckets = new Map<string, Vertex[]>();
  for (const v of roads.values()) {
    if (v.links.size !== 1 || [...v.links.values()][0].elevated) continue;
    const key = cell(v.x, v.y);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(v);
  }
  const seen = new Set<Road>();
  for (const a of roads.values()) for (const [b, road] of [...a.links]) {
    if (seen.has(road) || road.elevated) continue;
    seen.add(road);
    const points = new Map<Vertex, number>();
    const dx = b.x - a.x, dy = b.y - a.y;
    for (let x = Math.min(a.x,b.x)-2; x <= Math.max(a.x,b.x)+42; x += 40) {
      for (let y = Math.min(a.y,b.y)-2; y <= Math.max(a.y,b.y)+42; y += 40) {
        for (const v of buckets.get(cell(x,y)) ?? []) {
          if (v === a || v === b || v.links.size !== 1 || a.links.has(v) || b.links.has(v)) continue;
          const t = ((v.x-a.x)*dx + (v.y-a.y)*dy) / road.length ** 2;
          if (t > 0 && t < 1 && Math.hypot(a.x+t*dx-v.x, a.y+t*dy-v.y) <= 1.5) points.set(v,t);
        }
      }
    }
    if (!points.size) continue;
    a.links.delete(b);
    b.links.delete(a);
    let prev = a;
    for (const [v] of [...points].sort((a,b) => a[1]-b[1])) {
      connect(prev, v, road);
      prev = v;
    }
    connect(prev, b, road);
  }
}

// 出発地点を近くの道路上に補正し、線分の途中ならそこを新しい分岐点にする。
function snap(roads: Network["roads"]) {
  const near = [];
  for (const a of roads.values()) for (const [b, road] of a.links) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / road.length ** 2));
    const x = a.x + t * dx, y = a.y + t * dy;
    const offset = Math.hypot(x, y);
    if (offset <= 120) near.push({ a, b, t, x, y, road, offset });
  }
  const checked = new Set<Vertex>();
  for (const {a, b, t, x, y, road} of near.sort((a,b) => a.offset - b.offset)) {
    if (checked.has(a)) continue;
    const stack = [a];
    let length = 0;
    while (stack.length && length < 1600) {
      const v = stack.pop()!;
      if (checked.has(v)) continue;
      checked.add(v);
      for (const [w, edge] of v.links) {
        if (!checked.has(w)) { stack.push(w); length += edge.length; }
      }
    }
    if (length < 1600) continue;
    if (t === 0) return a;
    if (t === 1) return b;
    a.links.delete(b);
    b.links.delete(a);
    const start: Vertex = { x, y, links: new Map() };
    connect(start, a, road);
    connect(start, b, road);
    return start;
  }
  throw new Error("近くに散歩できる道が見つかりません。道路や公園の入口にピンを移してください。");
}

// 半径約1kmの範囲で各頂点までの最短距離と直前の頂点を求める。
function pathsFrom(start: Vertex) {
  const routes = new Map<Vertex, { length: number; previous?: Vertex }>([[start, { length: 0 }]]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    const a = queue[i];
    for (const [b, edge] of a.links) {
      const length = routes.get(a)!.length + edge.length;
      if (length > 1150 || length >= (routes.get(b)?.length ?? Infinity)) continue;
      routes.set(b, { length, previous: a });
      queue.push(b);
    }
  }
  return routes;
}

function trace(routes: ReturnType<typeof pathsFrom>, end: Vertex) {
  const path = [end];
  let prev = routes.get(end)?.previous;
  while (prev) { path.push(prev); prev = routes.get(prev)?.previous; }
  return path;
}

function measure(path: Vertex[], scene: Scene) {
  const seen = new Set<Road>();
  const stats = { length: 0, area: 0, repeat: 0, path: 0, stairs: 0, busy: 0, green: 0, water: 0, cafe: 0 };
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const road = a.links.get(b)!;
    stats.length += road.length;
    stats.area += (a.x * b.y - a.y * b.x) / 2;
    if (seen.has(road)) stats.repeat += road.length;
    seen.add(road);
    for (const key of ["path", "stairs", "busy"] as const) if (road[key]) stats[key] += road.length;
    const key = cell((a.x + b.x) / 2, (a.y + b.y) / 2);
    for (const zone of ["green", "water", "cafe"] as const) if (scene[zone].has(key)) stats[zone] += road.length;
  }
  return stats;
}

function score(s: ReturnType<typeof measure>, text: string) {
  let cost = Math.abs(s.length - target) + s.repeat * 1.65 + s.busy * .08;
  // 道路の両側を往復するだけの細いループよりも、街区を囲むコースを優先。
  cost += Math.max(0, 150000 - Math.abs(s.area)) / 650;
  if (/自然|緑|公園|木陰/.test(text)) cost -= s.green * .19;
  if (/川|水辺|海|池/.test(text)) cost -= s.water * .22;
  if (/カフェ|コーヒー|珈琲/.test(text)) cost -= s.cafe * .24;
  if (/のんびり|静か|大通り|ベンチ/.test(text)) cost += s.busy * .15 + s.stairs - s.path * .12;
  if (/運動|上り/.test(text)) cost -= s.stairs * .6 + s.length * .22;
  return cost;
}

function findLoop(start: Vertex, scene: Scene, text: string) {
  const fromStart = pathsFrom(start);
  // 方向の異なる経由地を選び、出発点 → A → B → 出発点の周回を比較。
  const anchors = new Map<number, Vertex>();
  for (const [node, {length}] of fromStart) {
    if (length < 380 || length > 940) continue;
    const sector = Math.floor(Math.atan2(node.y - start.y, node.x - start.x) * 6 / Math.PI);
    const old = anchors.get(sector);
    if (!old || Math.abs(length - 675) < Math.abs(fromStart.get(old)!.length - 675)) anchors.set(sector, node);
  }
  let best: { route: Vertex[]; stats: ReturnType<typeof measure>; cost: number } | undefined;
  for (const a of anchors.values()) {
    const first = trace(fromStart, a).reverse();
    const via = pathsFrom(a);
    for (const [b, leg] of via) {
      const home = fromStart.get(b);
      if (!home || leg.length < 250 || home.length < 250) continue;
      const total = fromStart.get(a)!.length + leg.length + home.length;
      if (Math.abs(total - target) > 290) continue;
      const route = first.concat(trace(via, b).reverse().slice(1), trace(fromStart, b).slice(1));
      const stats = measure(route, scene);
      if (stats.repeat > total * .28) continue;
      const cost = score(stats, text);
      if (!best || cost < best.cost) best = { route, stats, cost };
    }
  }
  if (!best) throw new Error("この場所から約2kmの周回コースを作れませんでした。出発地点を少し移動してください。");
  return best;
}

export async function streetCourse(start: PositionStart, text: string, signal: AbortSignal): Promise<Course> {
  const origin = projection(start);
  let tiles: Tile[];
  try {
    tiles = await tilesNear(origin, AbortSignal.any([signal, AbortSignal.timeout(20000)]));
  } catch {
    signal.throwIfAborted();
    throw new Error("周辺の道路を読み込めませんでした。通信環境を確認してもう一度お試しください。");
  }
  const { roads, scene } = buildNetwork(tiles, origin);
  const first = snap(roads);
  const { route, stats } = findLoop(first, scene, text);
  const percent = (m: number) => Math.round(m / stats.length * 100);
  const offset = Math.round(Math.hypot(first.x, first.y));
  return {
    type: "streets", points: route.map(origin.toLatLng), offset,
    title: "周辺をぐるっと一周コース", distance: Math.round(stats.length), minutes: Math.round(stats.length / 67),
    green: percent(stats.green), water: percent(stats.water), cafe: percent(stats.cafe), paths: percent(stats.path),
    summary: (offset >= 10 ? `選んだ地点から約${offset}m離れた道路を起点に、` : "ピン付近の道路から出発して、") +
      "周辺を歩き、同じ場所に戻るコースです。",
  };
}
