import os
import time
import json
import csv

import folium
import requests
from dotenv import load_dotenv

load_dotenv()

API_KEY = os.environ["ORS_API_KEY"]

URL = (
    "https://api.heigit.org/"
    "openrouteservice/v2/directions/foot-walking/geojson"
)

# 出発地点（博多駅付近）
longitude = 130.4207
latitude = 33.5902

# 設定
TARGET_DISTANCE = 2026
NUM_ROUTES = 10
TOP_N = 3

headers = {
    "Authorization": API_KEY,
    "Content-Type": "application/json"
}


# 経路生成関数
def generate_route(seed):

    body = {
        "coordinates": [[longitude, latitude]],
        "elevation": True,
        "instructions": False,
        "options": {
            "round_trip": {
                "length": TARGET_DISTANCE,
                "points": 3,
                "seed": seed
            }
        }
    }

    response = requests.post(
        URL,
        headers=headers,
        json=body,
        timeout=30
    )

    response.raise_for_status()

    data = response.json()

    route = data["features"][0]
    properties = route["properties"]

    distance = properties["summary"]["distance"]
    duration = properties["summary"]["duration"] / 60
    ascent = properties.get("ascent")

    # 目標距離との差
    error = abs(distance - TARGET_DISTANCE)

    return {
        "seed": seed,
        "distance": distance,
        "duration": duration,
        "ascent": ascent,
        "error": error,
        "geometry": route["geometry"]
    }


# 経路を保存するリスト
routes = []

# 複数の経路を生成
for seed in range(1, NUM_ROUTES + 1):

    try:
        route = generate_route(seed)

        routes.append(route)

        print(
            f"seed={seed:2d} "
            f"距離={route['distance']:.1f}m "
            f"時間={route['duration']:.1f}分 "
            f"上昇量={route['ascent']}m "
            f"誤差={route['error']:.1f}m"
        )

    except requests.HTTPError as e:

        print(f"seed={seed} APIエラー: {e}")

        if e.response.status_code in (401, 403, 429):
            break

    except (requests.RequestException, KeyError,
            IndexError, ValueError) as e:

        print(f"seed={seed} エラー: {e}")

    # APIへの連続アクセスを抑える
    time.sleep(2)


if not routes:
    raise SystemExit("経路を取得できませんでした")


# 誤差の小さい順に並べ替える
routes.sort(key=lambda route: route["error"])

# 上位3経路を取得
best_routes = routes[:TOP_N]

print("\n===== 距離が近い経路 =====")

for i, route in enumerate(best_routes):

    print(
        f"第{i + 1}候補 "
        f"seed={route['seed']} "
        f"距離={route['distance']:.1f}m "
        f"誤差={route['error']:.1f}m"
    )


# 地図の作成
map_view = folium.Map(
    location=[latitude, longitude],
    zoom_start=15
)

colors = ["red", "blue", "green"]

# 上位3経路を地図に表示
for i, route in enumerate(best_routes):

    coordinates = route["geometry"]["coordinates"]

    # 経度・緯度を緯度・経度に変換
    points = [
        [point[1], point[0]]
        for point in coordinates
    ]

    folium.PolyLine(
        locations=points,
        color=colors[i],
        weight=5,
        opacity=0.8,
        tooltip=(
            f"経路{i + 1}："
            f"{route['distance']:.1f}m"
        )
    ).add_to(map_view)


# 出発地点の表示
folium.Marker(
    [latitude, longitude],
    popup="START / GOAL",
    icon=folium.Icon(color="black")
).add_to(map_view)

map_view.fit_bounds(map_view.get_bounds())

map_view.save("public/map.html")


# JSONファイルに保存（座標を含む）
with open("data/routes.json", "w", encoding="utf-8") as f:

    json.dump(
        routes,
        f,
        ensure_ascii=False,
        indent=2
    )


# CSVファイルに保存（数値データ）
with open(
    "data/routes.csv",
    "w",
    newline="",
    encoding="utf-8-sig"
) as f:

    writer = csv.writer(f)

    writer.writerow([
        "seed",
        "distance",
        "duration",
        "ascent",
        "error"
    ])

    for route in routes:

        writer.writerow([
            route["seed"],
            route["distance"],
            route["duration"],
            route["ascent"],
            route["error"]
        ])

print("\n保存完了")
print("map.html")
print("routes.json")
print("routes.csv")