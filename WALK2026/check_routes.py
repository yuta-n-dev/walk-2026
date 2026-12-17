"""WALK 2026: extend_features_v2.py と同じフォルダで実行。"""
import csv
import json
import math
from pathlib import Path

import folium
import shapely
from pyproj import Transformer
from shapely.geometry import LineString
from shapely.ops import unary_union, substring

import extend_features_v2 as features

LABELS = {"river_ratio": "川・水路", "green_ratio": "緑地", "main_road_ratio": "大通り"}
COLORS = ["#dc2626", "#1559ce", "#138047"]


def highlight(layer, line, zone, inverse, caption):
    # v2と同じ約5m間隔で判定し、隣り合う該当区間をまとめる。
    size = math.ceil(line.length / 5)
    shapely.prepare(zone)
    start = None
    for i in range(size + 1):
        inside = i < size and zone.intersects(line.interpolate((i + 0.5) / size, normalized=True))
        if inside and start is None:
            start = i
        if not inside and start is not None:
            part = substring(line, start / size, i / size, normalized=True)
            points = [inverse.transform(x, y)[::-1] for x, y in part.coords]
            folium.PolyLine(points, color="#ffae00", weight=7, opacity=1,
                            tooltip=caption).add_to(layer)
            start = None


def main():
    data = features.DATA
    routes = json.loads((data / "routes.json").read_text(encoding="utf-8-sig"))
    routes = sorted(routes, key=lambda r: r["error"])[:features.TOP_N]
    with (data / "features_extended.csv").open(encoding="utf-8-sig", newline="") as file:
        saved = {row["seed"]: row for row in csv.DictReader(file)}
    lon, lat = routes[0]["geometry"]["coordinates"][0][:2]
    crs = f"+proj=aeqd +lat_0={lat} +lon_0={lon} +datum=WGS84 +units=m"
    project = Transformer.from_crs("EPSG:4326", crs, always_xy=True).transform
    inverse = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
    lines = [LineString([project(p[0], p[1]) for p in r["geometry"]["coordinates"]])
             for r in routes]
    region = unary_union(lines).envelope.buffer(100).envelope
    elements = features.fetch_map(inverse.transform_bounds(*region.bounds))
    zones, places = features.prepare_map(elements, project, region)
    view = folium.Map(location=[lat, lon], zoom_start=15, tiles=None)
    folium.TileLayer("OpenStreetMap", control=False).add_to(view)
    for route, line, color in zip(routes, lines, COLORS):
        seed = str(route["seed"])
        row = saved[seed]
        computed = features.extract(line, zones, places)
        if abs(float(row["distance"]) - route["distance"]) > 0.11 or any(
            float(row[key]) != value for key, value in computed.items()
        ):
            raise ValueError(f"seed={seed}: CSVと再計算結果が違います。経路とCSVの組を確認してください。")
        coords = [(p[1], p[0]) for p in route["geometry"]["coordinates"]]
        for key, title in LABELS.items():
            caption = f"seed={seed} {title} {computed[key]:.1%}"
            layer = folium.FeatureGroup(name=caption, overlay=False, show=(color == COLORS[0] and key == "river_ratio"))
            folium.PolyLine(coords, color=color, weight=10, opacity=0.85,
                            tooltip=f"seed={seed}").add_to(layer)
            highlight(layer, line, zones[key], inverse, caption)
            layer.add_to(view)
        print(f"seed={seed} CSVと再計算結果が一致")
    folium.LayerControl(collapsed=False).add_to(view)
    view.fit_bounds(view.get_bounds())
    output = Path(__file__).resolve().parent / "public" / "check_routes.html"
    output.parent.mkdir(exist_ok=True)
    view.save(str(output))
    print("保存完了:", output)


if __name__ == "__main__":
    main()
