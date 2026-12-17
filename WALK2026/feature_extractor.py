import json
import csv
import time
from pathlib import Path

import requests


# ファイルの保存場所
BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"

INPUT_FILE = DATA_DIR / "routes.json"
OUTPUT_FILE = DATA_DIR / "features.csv"

# Overpass API
OVERPASS_URL = "https://overpass-api.de/api/interpreter"

# 経路から何m以内を検索するか
SEARCH_RADIUS = 50

# 今回は上位3経路を対象にする
TOP_N = 3


# 経路周辺の施設を取得する関数
def get_nearby_facilities(coordinates):

    # 経度・緯度から緯度・経度に変換
    coordinate_text = ",".join(
        f"{point[1]},{point[0]}"
        for point in coordinates
    )

    around = f"(around:{SEARCH_RADIUS},{coordinate_text})"

    query = f"""
    [out:json][timeout:60];
    (
        nwr["leisure"="park"]{around};
        nwr["amenity"="cafe"]{around};
        nwr["amenity"="restaurant"]{around};
        nwr["shop"="convenience"]{around};
        nwr["amenity"="bench"]{around};
        nwr["tourism"="attraction"]{around};
        nwr["amenity"="place_of_worship"]{around};
    );
    out tags;
    """

    response = requests.post(
        OVERPASS_URL,
        data={"data": query},
        headers={"User-Agent": "WALK2026-Hackathon/1.0"},
        timeout=90
    )

    response.raise_for_status()

    data = response.json()

    if "remark" in data:
        raise ValueError(data["remark"])

    return data["elements"]


# 施設の種類ごとに集計する関数
def count_facilities(elements):

    counts = {
        "parks": 0,
        "cafes": 0,
        "restaurants": 0,
        "convenience_stores": 0,
        "benches": 0,
        "attractions": 0,
        "places_of_worship": 0
    }

    for element in elements:

        tags = element.get("tags", {})

        if tags.get("leisure") == "park":
            counts["parks"] += 1

        if tags.get("amenity") == "cafe":
            counts["cafes"] += 1

        if tags.get("amenity") == "restaurant":
            counts["restaurants"] += 1

        if tags.get("shop") == "convenience":
            counts["convenience_stores"] += 1

        if tags.get("amenity") == "bench":
            counts["benches"] += 1

        if tags.get("tourism") == "attraction":
            counts["attractions"] += 1

        if tags.get("amenity") == "place_of_worship":
            counts["places_of_worship"] += 1

    return counts


def main():

    # 保存済み経路を読み込む
    with open(INPUT_FILE, "r", encoding="utf-8") as f:
        routes = json.load(f)

    # 距離の誤差が小さい順に3経路を選択
    routes.sort(key=lambda route: route["error"])
    selected_routes = routes[:TOP_N]

    results = []

    for index, route in enumerate(selected_routes):

        if index > 0:
            time.sleep(5)

        print(f"\n===== seed={route['seed']} =====")
        print("施設情報を取得中...")

        coordinates = route["geometry"]["coordinates"]

        try:
            elements = get_nearby_facilities(coordinates)
            counts = count_facilities(elements)

        except (requests.RequestException, ValueError, KeyError) as e:
            print(f"取得失敗: {e}")
            print("既存のCSVは変更しません。")
            return

        result = {
            "seed": route["seed"],
            "distance": round(route["distance"], 1),
            "duration": round(route["duration"], 1),
            "ascent": route["ascent"],
            "error": round(route["error"], 1),
            **counts
        }

        results.append(result)

        print(f"距離：{result['distance']}m")
        print(f"累積上昇量：{result['ascent']}m")
        print(f"公園：{counts['parks']}か所")
        print(f"カフェ：{counts['cafes']}か所")
        print(f"飲食店：{counts['restaurants']}か所")
        print(f"コンビニ：{counts['convenience_stores']}か所")
        print(f"ベンチ：{counts['benches']}か所")
        print(f"観光スポット：{counts['attractions']}か所")
        print(f"宗教施設：{counts['places_of_worship']}か所")

    if not results:
        print("経路データがありません。")
        return

    # CSVに保存
    with open(
        OUTPUT_FILE,
        "w",
        newline="",
        encoding="utf-8-sig"
    ) as f:

        writer = csv.DictWriter(
            f,
            fieldnames=results[0].keys()
        )

        writer.writeheader()
        writer.writerows(results)

    print("\n===== 保存完了 =====")
    print(OUTPUT_FILE)


if __name__ == "__main__":
    main()