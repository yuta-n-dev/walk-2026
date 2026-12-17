"""WALK 2026: 保存済みの周回経路から、地図上の特徴を抽出する。"""
import hashlib
import time
import csv
import json
import sys
from pathlib import Path

import requests
from pyproj import Transformer
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

DATA = Path(__file__).resolve().parent / "data"
OUTPUT = DATA / "features_extended.csv"
URL = "https://overpass-api.de/api/interpreter"
TOP_N = 3
# 単位はメートル。地物の近くを歩く距離の割合を求める。
RADII = {"river_ratio": 50, "green_ratio": 30, "main_road_ratio": 20}


def fetch_map(bounds):
    west, south, east, north = bounds
    box = f"{south},{west},{north},{east}"
    query = f"""
    [out:json][timeout:60][bbox:{box}];
    (
      way["waterway"~"^(river|stream|canal|riverbank)$"];
      way["water"~"^(river|canal)$"];
      way["leisure"~"^(park|garden)$"];
      way["landuse"~"^(forest|grass|meadow)$"];
      way["natural"~"^(wood|grassland)$"];
      way["highway"~"^(trunk|primary|secondary)(_link)?$"];
      node["highway"="traffic_signals"];
      nwr["amenity"="toilets"];
    );
    out geom;
    """
    cache_dir = DATA / "overpass_cache"
    cache_dir.mkdir(exist_ok=True)
    name = hashlib.sha256(query.encode()).hexdigest()[:20]
    cache = cache_dir / f"{name}.json"
    if cache.exists():
        print("保存済み地図を使用:", cache.name)
        return json.loads(cache.read_text(encoding="utf-8"))

    for attempt in range(1, 4):
        print(f"Overpass API 接続 {attempt}/3", flush=True)
        try:
            response = requests.post(
                URL, data={"data": query}, timeout=(10, 95),
                headers={"User-Agent": "WALK2026-Hackathon/1.1"}
            )
            response.raise_for_status()
        except requests.HTTPError as exc:
            if exc.response.status_code not in (502, 503, 504) or attempt == 3:
                raise
            delay = 15 * attempt
            hint = exc.response.headers.get("Retry-After")
            if hint:
                if not hint.isdigit() or int(hint) > 120:
                    raise
                delay = max(delay, int(hint))
            print(f"HTTP {exc.response.status_code}。{delay}秒後に再試行します。", flush=True)
            time.sleep(delay)
            continue
        except (requests.Timeout, requests.ConnectionError):
            if attempt == 3:
                raise
            print("通信エラー。30秒後に再試行します。", flush=True)
            time.sleep(30)
            continue
        result = response.json()
        if result.get("remark"):
            raise ValueError(result["remark"])
        elements = result["elements"]
        if not isinstance(elements, list):
            raise ValueError("地図データの形式が不正です。")
        temp = cache.with_suffix(".tmp")
        temp.write_text(json.dumps(elements, ensure_ascii=False), encoding="utf-8")
        temp.replace(cache)
        return elements


def shape_of(element, project, area=False):
    if element["type"] == "node":
        return Point(project(element["lon"], element["lat"]))
    if element["type"] == "relation":
        parts = [shape_of(m, project) for m in element.get("members", [])
                 if m.get("geometry") or "lon" in m]
        return unary_union(parts)
    points = [project(p["lon"], p["lat"]) for p in element.get("geometry", [])]
    if len(points) < 2:
        return Point()
    if area and len(points) >= 4 and points[0] == points[-1]:
        polygon = Polygon(points)
        return polygon if polygon.is_valid else polygon.buffer(0)
    return LineString(points)


def prepare_map(elements, project, region):
    areas = {name: [] for name in RADII}
    places = {"traffic_signals": [], "toilets": []}
    for item in elements:
        tags = item.get("tags", {})
        if tags.get("amenity") == "toilets":
            places["toilets"].append(shape_of(item, project, area=True))
        if tags.get("highway") == "traffic_signals":
            places["traffic_signals"].append(shape_of(item, project))
        if item["type"] != "way":
            continue
        if tags.get("waterway") in ("river", "stream", "canal", "riverbank") or tags.get("water") in ("river", "canal"):
            name = "river_ratio"
        elif (tags.get("leisure") in ("park", "garden")
              or tags.get("landuse") in ("forest", "grass", "meadow")
              or tags.get("natural") in ("wood", "grassland")):
            name = "green_ratio"
        elif tags.get("highway", "").split("_")[0] in ("trunk", "primary", "secondary"):
            name = "main_road_ratio"
        else:
            continue
        geometry = shape_of(item, project, area=name != "main_road_ratio")
        if geometry.intersects(region):
            areas[name].append(geometry.intersection(region).buffer(RADII[name]))
    return {name: unary_union(parts) for name, parts in areas.items()}, places


def extract(line, zones, places):
    # 5m以下の間隔で区間の中点を検査。往復した区間も通過ごとに数える。
    import math
    import numpy as np
    import shapely

    size = math.ceil(line.length / 5)
    if not size:
        raise ValueError("長さ0の経路です。")
    samples = shapely.line_interpolate_point(line, (np.arange(size) + 0.5) / size,
                                             normalized=True)
    result = {}
    for name, zone in zones.items():
        shapely.prepare(zone)
        result[name] = round(float(shapely.intersects(zone, samples).mean()), 4)
    for name, geometries in places.items():
        radius = 15 if name == "traffic_signals" else 50
        result[name] = sum(line.distance(g) <= radius for g in geometries)
    return result


def main():
    routes = json.loads((DATA / "routes.json").read_text(encoding="utf-8-sig"))
    routes = sorted(routes, key=lambda r: r["error"])[:TOP_N]
    with (DATA / "features.csv").open(encoding="utf-8-sig", newline="") as source:
        rows = {row["seed"]: row for row in csv.DictReader(source)}
    if not routes:
        raise ValueError("経路がありません。")
    for route in routes:
        row = rows.get(str(route["seed"]))
        if not row or abs(float(row["distance"]) - route["distance"]) > 0.11:
            raise ValueError("routes.json と features.csv の経路が一致しません。")
    lon, lat = routes[0]["geometry"]["coordinates"][0][:2]
    crs = f"+proj=aeqd +lat_0={lat} +lon_0={lon} +datum=WGS84 +units=m"
    project = Transformer.from_crs("EPSG:4326", crs, always_xy=True).transform
    inverse = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
    lines = [LineString([project(p[0], p[1]) for p in r["geometry"]["coordinates"]])
             for r in routes]
    region = unary_union(lines).envelope.buffer(100).envelope
    if region.area > 25_000_000:
        raise ValueError("検索範囲が広すぎます。同じ出発地点の経路を使ってください。")
    print("周辺の地図情報をまとめて取得中...")
    elements = fetch_map(inverse.transform_bounds(*region.bounds))
    zones, places = prepare_map(elements, project, region)
    output = []
    for route, line in zip(routes, lines):
        row = rows[str(route["seed"])].copy()
        row.update(extract(line, zones, places))
        output.append(row)
        print(f"seed={route['seed']}  川沿い {row['river_ratio']:.1%}  "
              f"緑地 {row['green_ratio']:.1%}  大通り {row['main_road_ratio']:.1%}  "
              f"信号 {row['traffic_signals']}  トイレ {row['toilets']}")
    temp = OUTPUT.with_suffix(".tmp")
    with temp.open("w", newline="", encoding="utf-8-sig") as file:
        writer = csv.DictWriter(file, fieldnames=list(output[0]))
        writer.writeheader()
        writer.writerows(output)
    temp.replace(OUTPUT)
    print("保存完了:", OUTPUT)


if __name__ == "__main__":
    try:
        main()
    except (requests.RequestException, OSError, ValueError, KeyError, IndexError) as exc:
        sys.exit(f"処理を中止しました。CSVは更新していません。詳細: {exc}")
