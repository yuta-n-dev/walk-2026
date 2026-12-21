export type Point = [number, number];
export type Fix = { point: Point; accuracy: number; time: number };
type XY = { x: number; y: number };
type Turn = { at: number; point: Point; kind: "left" | "right" | "back" | "finish" };
export type Route = ReturnType<typeof buildRoute>;
export type Match = {
  state: "start" | "walking" | "off" | "weak" | "arrived";
  at: number;
  time: number;
  gap: number;
};

const distance = (a: XY, b: XY) => Math.hypot(b.x - a.x, b.y - a.y);
const bearing = (a: XY, b: XY) => Math.atan2(b.x - a.x, b.y - a.y) * 180 / Math.PI;

function project(p: XY, a: XY, b: XY) {
  const x = b.x - a.x, y = b.y - a.y;
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * x + (p.y - a.y) * y) / (x*x + y*y)));
  return { t, gap: distance(p, { x: a.x + t*x, y: a.y + t*y }) };
}

// 道路の細かい凹凸を除き、曲がり角の目安を求める。交差点の通行可否は判定できない。
function corners(path: XY[]) {
  const keep = new Set([0, path.length - 1]);
  const stack = [[0, path.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let far = 5, pivot = -1;
    for (let i = a + 1; i < b; i++) {
      const gap = distance(path[a], path[b]) === 0 ? distance(path[i], path[a])
        : project(path[i], path[a], path[b]).gap;
      if (gap > far) { far = gap; pivot = i; }
    }
    if (pivot !== -1) {
      keep.add(pivot);
      stack.push([a, pivot], [pivot, b]);
    }
  }
  return [...keep].sort((a, b) => a - b);
}

export function buildRoute(input: Point[]) {
  const [lat, lng] = input[0];
  const east = 111320 * Math.cos(lat * Math.PI / 180);
  const local = ([y, x]: Point): XY => ({ x: (x - lng) * east, y: (y - lat) * 111320 });
  const points = input.filter(([y, x], i) => !i || y !== input[i-1][0] || x !== input[i-1][1]);
  const path = points.map(local);
  const lengths = [0];
  for (let i = 1; i < path.length; i++) lengths.push(lengths[i-1] + distance(path[i-1], path[i]));
  const total = lengths[lengths.length - 1];
  function traveled(at: number): Point[] {
    if (at <= 0) return [points[0]];
    if (at >= total) return points;
    const i = lengths.findIndex(d => d >= at);
    const t = (at - lengths[i-1]) / (lengths[i] - lengths[i-1]);
    const [y, x] = points[i-1];
    return [...points.slice(0, i), [y + t*(points[i][0]-y), x + t*(points[i][1]-x)]];
  }
  const turns: Turn[] = [];
  const keep = corners(path);
  for (let j = 1; j < keep.length-1; j++) {
    const i = keep[j];
    const angle = bearing(path[i], path[keep[j+1]]) - bearing(path[keep[j-1]], path[i]);
    const diff = (angle + 540) % 360 - 180;
    if (Math.abs(diff) < 38 || lengths[i] < 6 || total - lengths[i] < 6) continue;
    turns.push({ at: lengths[i], point: points[i], kind: Math.abs(diff) > 150 ? "back" : diff > 0 ? "right" : "left" });
  }
  turns.push({ at: total, point: points[points.length - 1], kind: "finish" });
  function direction(at: number) {
    const a = traveled(at), b = traveled(at + 15);
    const deg = bearing(local(a[a.length - 1]), local(b[b.length - 1]));
    return ["北","北東","東","南東","南","南西","西","北西"][Math.round((deg+360)/45) % 8];
  }
  return { path, points, local, total, lengths, traveled, turns, direction };
}

export function matchFix(route: Route, fix: Fix, previous?: Match): Match {
  const { path, lengths, total } = route;
  const p = route.local(fix.point);
  const at = previous?.at ?? 0;
  const time = previous?.time ?? 0;
  const startGap = distance(p, path[0]);
  if (fix.accuracy > 35 || !Number.isFinite(fix.accuracy) || !Number.isFinite(p.x + p.y)) {
    return { state: "weak", at, time, gap: 0 };
  }
  if (!previous?.time && startGap > 25) return { state: "start", at: 0, time: 0, gap: startGap };

  // 周回の始終点や往復路で別の区間に飛ばないよう、直前の進捗から歩ける範囲を優先。
  const ahead = time ? Math.min(180, 45 + Math.max(0, fix.time - time) * .003) : 35;
  let best = Infinity, next = at, gap = Infinity;
  for (let i = 1; i < path.length; i++) {
    if (lengths[i] < at - 35 || lengths[i-1] > at + ahead) continue;
    const hit = project(p, path[i-1], path[i]);
    const along = lengths[i-1] + hit.t * (lengths[i] - lengths[i-1]);
    const delta = along - at;
    if (delta < -35 || delta > ahead) continue;
    const score = hit.gap + Math.abs(delta) * .09 + (delta < -6 ? 4 : 0);
    if (score < best) { best = score; gap = hit.gap; next = along; }
  }
  if (gap > Math.max(22, fix.accuracy * 1.3) || next < at - 24) {
    return { state: "off", at, time, gap };
  }
  const arrived = !!time && at >= total * .8 && next >= total - 15 &&
    distance(p, path[path.length - 1]) <= 15 && fix.accuracy <= 20;
  return { state: arrived ? "arrived" : "walking", at: arrived ? total : Math.max(at, next), time: fix.time, gap };
}
