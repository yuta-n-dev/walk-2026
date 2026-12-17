"""WALK 2026: python collect_data.py --pilot で2地点、引数なしで10地点。"""
import argparse
import csv
import json
import os
import sys
import time
from pathlib import Path

import requests
from dotenv import load_dotenv

import extend_features_v2 as extended
from feature_extractor import count_facilities, get_nearby_facilities

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
OUT = DATA / "collection"
# 地域の代表点（経度、緯度）。実際の歩行開始位置は道路に合わせて変わる。
SITES = {
    "hakata": ("博多駅", 130.4207, 33.5902),
    "tenjin": ("天神", 130.3982, 33.5912),
    "ohori": ("大濠公園", 130.3760, 33.5890),
    "momochi": ("百道浜", 130.3515, 33.5940),
    "nishijin": ("西新", 130.3596, 33.5836),
    "kokura": ("小倉駅", 130.8823, 33.8865),
    "mojiko": ("門司港駅", 130.9615, 33.9450),
    "shiniizuka": ("新飯塚駅", 130.6946, 33.6441),
    "yamaguchi": ("山口駅", 131.4809, 34.1727),
    "hiroshima": ("広島駅", 132.4756, 34.3971),
}
URL = "https://api.heigit.org/openrouteservice/v2/directions/foot-walking/geojson"
TARGET_DISTANCE = 2026


def save_json(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
    temp.replace(path)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def read_csv(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream))


def save_csv(path, rows):
    temp = path.with_suffix(".tmp")
    with temp.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    temp.replace(path)


def request_with_retry(func, *args):
    for attempt in range(1, 4):
        try:
            return func(*args)
        except (requests.Timeout, requests.ConnectionError, requests.HTTPError) as exc:
            if attempt == 3:
                raise
            delay = 15 * attempt
            if exc.response is not None:
                if exc.response.status_code not in (502, 503, 504):
                    raise
                hint = exc.response.headers.get("Retry-After", "0")
                if not hint.isdigit() or int(hint) > 120:
                    raise
                delay = max(delay, int(hint))
            print(f"通信エラー。{delay}秒後に再試行します。", flush=True)
            time.sleep(delay)


def generate_route(seed, longitude, latitude):
    headers = {"Authorization": os.environ["ORS_API_KEY"]}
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


def import_hakata(folder):
    routes = sorted(read_json(DATA / "routes.json"), key=lambda r: r["error"])
    rows = read_csv(DATA / "features_extended.csv")
    if len(rows) != 3 or len(routes) < 3:
        raise ValueError("博多駅の候補が3件揃っていません。")
    for route, row in zip(routes, rows):
        lon, lat = route["geometry"]["coordinates"][0][:2]
        if (abs(lon - 130.4207) > 0.005 or abs(lat - 33.5902) > 0.005
                or str(route["seed"]) != row["seed"]
                or abs(route["distance"] - float(row["distance"])) > 0.11):
            raise ValueError("博多駅の経路とCSVの組み合わせを確認してください。")
    save_json(folder / "routes.json", routes)
    save_csv(folder / "features_extended.csv", rows)
    print("博多駅の既存データを再利用しました。")


def collect(folder, lon, lat):
    routes = []
    for seed in range(1, 11):
        path = folder / f"route_{seed}.json"
        if not path.exists():
            print(f"経路取得 {seed}/10", flush=True)
            time.sleep(2)
            route = request_with_retry(generate_route, seed, lon, lat)
            save_json(path, route)
        routes.append(read_json(path))
    routes.sort(key=lambda r: r["error"])
    save_json(folder / "routes.json", routes)

    rows = []
    for route in routes[:3]:
        seed = route["seed"]
        path = folder / f"facilities_{seed}.json"
        if not path.exists():
            print(f"施設取得 seed={seed}", flush=True)
            time.sleep(5)
            elements = request_with_retry(get_nearby_facilities, route["geometry"]["coordinates"])
            if not isinstance(elements, list):
                raise ValueError("施設情報の形式が不正です。")
            save_json(path, count_facilities(elements))
        rows.append({
            "seed": seed,
            "distance": round(route["distance"], 1),
            "duration": round(route["duration"], 1),
            "ascent": route["ascent"],
            "error": round(route["error"], 1),
            **read_json(path),
        })
    save_csv(folder / "features.csv", rows)
    # 既存の計算方法をそのまま使い、入出力だけ地域別に切り替える。
    previous = extended.DATA, extended.OUTPUT
    try:
        extended.DATA = folder
        extended.OUTPUT = folder / "features_extended.csv"
        time.sleep(5)
        extended.main()
    finally:
        extended.DATA, extended.OUTPUT = previous


def merge():
    rows = []
    for site, (name, _, _) in SITES.items():
        path = OUT / site / "features_extended.csv"
        if not path.exists():
            continue
        group = read_csv(path)
        if len(group) != 3 or len({row["seed"] for row in group}) != 3:
            raise ValueError(f"{name}の候補数またはseedを確認してください。")
        for row in group:
            rows.append({"route_id": f"{site}_{row['seed']}", "site": site,
                         "location": name, **row})
    save_csv(OUT / "all_features.csv", rows)
    return len(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pilot", action="store_true", help="博多駅と天神だけを処理")
    args = parser.parse_args()
    load_dotenv(ROOT / ".env")
    sites = list(SITES)[:2] if args.pilot else list(SITES)
    failed = []
    for site in sites:
        name, lon, lat = SITES[site]
        folder = OUT / site
        folder.mkdir(parents=True, exist_ok=True)
        print(f"\n===== {name} =====", flush=True)
        try:
            if (folder / "features_extended.csv").exists():
                print("取得済み")
            elif site == "hakata":
                import_hakata(folder)
            else:
                if not os.getenv("ORS_API_KEY"):
                    raise SystemExit(".env の ORS_API_KEY を確認してください。")
                collect(folder, lon, lat)
        except (requests.RequestException, ValueError, KeyError, IndexError) as exc:
            print(f"{name} 未完了: {exc}")
            failed.append(name)
            if site == "hakata" or (isinstance(exc, requests.HTTPError)
                                    and exc.response.status_code in (401, 403, 429)):
                break
            continue
        print(f"統合済み: {merge()}経路")
    if failed:
        sys.exit("未完了: " + "、".join(failed) + "。原因を確認後、同じコマンドで再開できます。")
    print("保存完了:", OUT / "all_features.csv")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit("中断しました。同じコマンドで再開できます。")
    except OSError as exc:
        sys.exit(f"ファイルを確認してください。Excelで開いている場合は閉じて再実行してください。{exc}")
