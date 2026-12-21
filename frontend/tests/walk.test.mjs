import test from "node:test";
import assert from "node:assert/strict";
import { parseCourse, recommend } from "../src/lib/walk.ts";
import { streetCourse } from "../src/lib/streets.ts";
import { searchPlaces, locatePosition } from "../src/lib/location.ts";
import Pbf from "pbf";
import { buildRoute, matchFix } from "../src/lib/navigation.ts";

const point = (x, y) => [y / 111320, x / 111320];
const loop = buildRoute([[0,0], [0,0], [0,100], [100,100], [100,0], [0,0]].map(([x,y]) => point(x,y)));
const fix = (x, y, s, accuracy = 5) => ({ point: point(x,y), time: (s + 1) * 1000, accuracy });

test("プレビューは距離に応じて進み、重複点を除いて出発地点に戻る", () => {
  const track = buildRoute([[0,0], [0,1], [0,1], [0,4], [0,0]]);
  assert.deepEqual(track.traveled(0), [[0,0]]);
  assert.deepEqual(track.traveled(track.total / 4), [[0,0], [0,1], [0,2]]);
  assert.deepEqual(track.traveled(track.total), track.points);
});

test("徒歩ナビは北向きからの右折、逆向きの左折、折り返しを区別する", () => {
  assert.equal(loop.direction(0), "北");
  assert.equal(loop.direction(110), "東");
  assert.deepEqual(loop.turns.map(t => t.kind), ["right","right","right","finish"]);
  assert.equal(buildRoute(loop.points.toReversed()).turns[0].kind, "left");
  assert.equal(buildRoute([[0,0],[0,1],[0,0]]).turns[0].kind, "back");
});

test("出発点から離れている場合は待機し、周回後にだけ到着する", () => {
  let match = matchFix(loop, fix(99,0,0));
  assert.equal(match.state, "start");
  for (const [i, [x,y]] of [[0,0],[5,0],[0,50],[0,100],[50,100],[100,100],[100,50],[100,0],[50,0]].entries()) {
    match = matchFix(loop, fix(x,y,i*35+10), match);
    assert.equal(match.state, "walking");
    assert.ok(Math.abs(match.at - Math.max(0, (i-1)*50)) < .1);
  }
  assert.equal(matchFix(loop, fix(2,0,350), match).state, "arrived");
});

test("精度低下・コース逸脱時は進捗を保留し、元の区間に戻れば再開する", () => {
  let m = matchFix(loop, fix(0,0,0));
  m = matchFix(loop, fix(0,30,20), m);
  const at = m.at;
  m = matchFix(loop, fix(0,60,40,100), m);
  assert.equal(m.state, "weak");
  assert.equal(m.at, at);
  m = matchFix(loop, fix(45,40,55), m);
  assert.equal(m.state, "off");
  assert.equal(m.at, at);
  m = matchFix(loop, fix(0,55,80), m);
  assert.equal(m.state, "walking");
  assert.ok(m.at > at);
});

test("地名を明示的に検索し、重複と範囲外の候補を除いてピンを作成", async t => {
  const signal = new AbortController().signal;
  const feature = ([lon, lat]) => ({
    title: "博多駅", description: "福岡市の駅", coordinates: [{lat, lon, globe: "earth"}],
  });
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.signal, signal);
    assert.equal(new URL(url).searchParams.get("gsrsearch"), "intitle:博多駅");
    assert.equal(new URL(url).searchParams.has("lat"), false);
    return Response.json({query: {pages: [
      feature([130.42, 33.59]), feature([130.42001, 33.59]),
      {...feature([181, 35]), title: "範囲外"},
      {...feature([130.42, 33.59]), title: "博多駅前道路陥没事故"},
    ]}});
  });
  assert.deepEqual(await searchPlaces(" ", signal), []);
  assert.equal(fetch.mock.callCount(), 0);
  const [place, duplicate] = await searchPlaces(" 博多駅 ", signal);
  assert.equal(duplicate, undefined);
  assert.match(place.detail, /福岡市/);
  assert.deepEqual(place.point, {type: "pin", latitude: 33.59, longitude: 130.42, name: "博多駅", fromSearch: true});
});

test("時間切れなら通常精度で一度だけ再試行し、精度を渡す", async () => {
  const attempts = [];
  const geo = { getCurrentPosition(ok, fail, options) {
    attempts.push(options.enableHighAccuracy);
    if (attempts.length === 1) fail({code: 3});
    else ok({coords: {latitude: 33, longitude: 130, accuracy: 120}});
  }};
  const point = await locatePosition(geo, new AbortController().signal);
  assert.deepEqual(attempts, [true, false]);
  assert.equal(point.accuracy, 120);
});

test("位置情報の拒否時には再試行せず、測位失敗・時間切れを区別する", async () => {
  for (const [code, message, count] of [[1, /許可/, 1], [2, /特定できません/, 2], [3, /時間切れ/, 2]]) {
    let attempts = 0;
    const geo = {getCurrentPosition(ok, fail) { attempts++; fail({code}); }};
    await assert.rejects(locatePosition(geo, new AbortController().signal), message);
    assert.equal(attempts, count);
  }
});

test("位置情報取得中に手動選択へ切り替えたら、遅れた失敗通知で再試行しない", async () => {
  const ctrl = new AbortController();
  let late, calls = 0;
  const pending = locatePosition({getCurrentPosition(ok, fail) { late = fail; calls++; }}, ctrl.signal);
  ctrl.abort();
  late({code: 2});
  await assert.rejects(pending);
  assert.equal(calls, 1);
});

const result = {
  method: "rule",
  duration_minutes: 28.6,
  summary: "サンプル",
  geometry: { type: "LineString", coordinates: [[130.42, 33.59, 8], [130.43, 33.58, 5]] },
  features: { distance: 2025.8, green_ratio: 0.42, traffic_signals: 4, cafes: 3, benches: 8 },
};

test("APIの経度・緯度・標高を地図用に変換し、時間と割合を表示単位に直す", () => {
  const course = parseCourse(result);
  assert.deepEqual(course.points[0], [33.59, 130.42]);
  assert.equal(course.minutes, 29);
  assert.equal(course.green, 42);
  assert.equal(course.distance, 2026);
  assert.throws(() => parseCourse({ ...result, geometry: { type: "LineString", coordinates: [] } }));
});

test("保存地点と現在地の送信先・送信内容を区別する", async t => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push([url, JSON.parse(options.body)]);
    return Response.json(result);
  });
  const signal = new AbortController().signal;
  await recommend({ type: "saved", name: "博多駅", site: "hakata" }, "川", "rule", signal);
  await recommend({ type: "gps", name: "現在地", latitude: 33, longitude: 130 }, "緑", "lora", signal);
  await recommend({ type: "pin", name: "地図で指定", latitude: 34, longitude: 131 }, "水辺", "rule", signal);
  assert.ok(requests[0][0].endsWith("/recommend"));
  assert.deepEqual(requests[0][1], { site: "hakata", preference: "川", method: "rule" });
  assert.ok(requests[1][0].endsWith("/recommend/live"));
  assert.deepEqual(requests[1][1], { latitude: 33, longitude: 130, preference: "緑", method: "lora" });
  assert.ok(requests[2][0].endsWith("/recommend/live"));
  assert.deepEqual(requests[2][1], { latitude: 34, longitude: 131, preference: "水辺", method: "rule" });
});

// 赤道付近の1枚のタイルに、1辺約508mの四角い道を描く。
function squareTile(kind) {
  const tile = new Pbf();
  tile.writeMessage(3, (_, layer) => {
    layer.writeVarintField(15, 2);
    layer.writeStringField(1, "transportation");
    layer.writeStringField(3, "class");
    layer.writeMessage(4, (_, value) => value.writeStringField(1, kind));
    layer.writeMessage(2, (_, feature) => {
      feature.writePackedVarint(2, [0, 0]);
      feature.writeVarintField(3, 2);
      feature.writePackedVarint(4, [9, 4096, 4096, 34, 1700, 0, 0, 1700, 1699, 0, 0, 1699]);
    });
  });
  return tile.finish();
}

test("出発地点を道に合わせ、同じ場所に戻る。位置と希望の文字列は配信元に送らない", async t => {
  const start = {type: "pin", name: "地図で指定", latitude: -.01098, longitude: .01115};
  const requests = [];
  let kind = "minor";
  t.mock.method(globalThis, "fetch", async url => {
    requests.push(url);
    return url.endsWith("/planet") ? Response.json({tiles:["https://tiles.openfreemap.org/{z}/{x}/{y}.pbf"]})
      : new Response(squareTile(kind));
  });
  const signal = new AbortController().signal;
  const result = await streetCourse(start, "自然", signal);
  assert.deepEqual(requests, ["https://tiles.openfreemap.org/planet", "https://tiles.openfreemap.org/14/8192/8192.pbf"]);
  assert.deepEqual(result.points[0], result.points.at(-1));
  assert.ok(Math.abs(result.points[0][1] - start.longitude) < .00001);
  assert.ok(Math.abs(result.distance - 2026) < 10);
  kind = "motorway";
  await assert.rejects(streetCourse(start, "自然", signal), /道が見つかりません/);
  await assert.rejects(streetCourse({...start, latitude: 95}, "", signal), /範囲外|表示範囲/);
});

test("AIが未接続でも勝手にサンプルに切り替えない", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "Colab未接続" }, { status: 503 }));
  await assert.rejects(recommend({ type: "saved", site: "hakata", name: "博多駅" }, "川", "lora",
    new AbortController().signal), /AIが未接続/);
});
