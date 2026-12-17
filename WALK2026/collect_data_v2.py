"""WALK2026 追加収集。既存の collect_data.py と同じ場所で実行。"""
import argparse
import math
import os
import sys
from pathlib import Path

import requests
from dotenv import load_dotenv

import collect_data as base

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "data/collection/all_features.csv"
OUT = ROOT / "data/collection_v2"
# 公共の場所付近の概略座標（経度、緯度）。経路の始点は歩行可能な道路に補正される。
SITES = {
    "tokyo": ("東京駅丸の内側", 139.7646, 35.6814),
    "ueno": ("上野公園", 139.7746, 35.7140),
    "asakusa": ("浅草寺周辺", 139.7966, 35.7135),
    "minatomirai": ("横浜みなとみらい", 139.6324, 35.4575),
    "nagoya": ("名古屋駅桜通口", 136.8836, 35.1709),
    "nagoya_castle": ("名古屋城周辺", 136.8974, 35.1821),
    "kyoto": ("京都駅北側", 135.7586, 34.9877),
    "arashiyama": ("嵐山・渡月橋北側", 135.6777, 35.0139),
    "osaka_castle": ("大阪城公園", 135.5305, 34.6835),
    "umeda": ("梅田駅周辺", 135.4980, 34.7030),
    "sannomiya": ("神戸三宮駅周辺", 135.1943, 34.6938),
    "nara": ("奈良公園", 135.8398, 34.6827),
    "kurashiki": ("倉敷美観地区", 133.7714, 34.5960),
    "matsuyama": ("松山城・堀之内公園", 132.7629, 33.8427),
    "kumamoto": ("熊本城周辺", 130.7040, 32.8033),
    "nagasaki": ("長崎駅東側", 129.8705, 32.7523),
    "odori": ("札幌大通公園", 141.3507, 43.0604),
    "sendai": ("仙台駅西側", 140.8810, 38.2603),
}
TRAIN = ("hakata", "tenjin", "ohori", "momochi", "kokura", "mojiko", "yamaguchi")
TEST = {"hiroshima", "nishijin", "shiniizuka"}
METRICS = ("distance", "duration", "ascent", "error", "parks", "cafes", "restaurants",
           "convenience_stores", "benches", "attractions", "places_of_worship",
           "river_ratio", "green_ratio", "main_road_ratio", "traffic_signals", "toilets")


def validate(rows, site):
    if len(rows) != 3 or len({row["seed"] for row in rows}) != 3:
        raise ValueError(f"{site}: 3候補の件数またはseedを確認してください")
    for row in rows:
        for field in METRICS:
            value = float(row[field])
            if not math.isfinite(value) or value < 0 or (field.endswith("_ratio") and value > 1):
                raise ValueError(f"{site}: {field} の値が不正です")
        if abs(abs(float(row["distance"]) - 2026) - float(row["error"])) > 0.11:
            raise ValueError(f"{site}: 距離と誤差が一致しません")


def originals():
    rows = base.read_csv(SOURCE)
    if len(rows) != 30 or {r["site"] for r in rows} != set(TRAIN) | TEST:
        raise ValueError("data/collection/all_features.csv に既存10地点30件が必要です")
    groups = {}
    for site in TRAIN:
        group = [r for r in rows if r["site"] == site]
        validate(group, site)
        groups[site] = group
    return groups


def export(groups):
    # 学習準備用には場所・座標・seedを含めず、同一地点の3候補を番号でまとめる。
    rows = []
    for number, site in enumerate([*TRAIN, *SITES], 1):
        for index, row in enumerate(groups.get(site, []), 1):
            metrics = {field: row[field] for field in METRICS}
            rows.append(dict(group_id=f"G{number:02}", candidate=index, **metrics))
    base.save_csv(OUT / "training_features.csv", rows)
    print(f"学習候補 {len(groups)}/25地点、{len(rows)}/75経路", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pilot", action="store_true", help="東京駅のみ試行")
    parser.add_argument("--check", action="store_true", help="通信なしで既存データを確認・集計")
    args = parser.parse_args()
    load_dotenv(ROOT / ".env")
    groups = originals()
    OUT.mkdir(parents=True, exist_ok=True)
    for site, (_, lon, lat) in SITES.items():
        folder = OUT / site
        marker = folder / "origin.json"
        if marker.exists() and base.read_json(marker) != [lon, lat]:
            raise ValueError(f"{site}: 前回の出発地点と異なります")
        result = folder / "features_extended.csv"
        if result.exists():
            rows = base.read_csv(result)
            validate(rows, site)
            groups[site] = rows
    export(groups)
    targets = ["tokyo"] if args.pilot else list(SITES)
    for site in targets:
        if args.check or site in groups:
            continue
        if not os.getenv("ORS_API_KEY"):
            raise ValueError(".env の ORS_API_KEY を確認してください")
        name, lon, lat = SITES[site]
        print(f"\n===== {name} =====", flush=True)
        folder = OUT / site
        folder.mkdir(exist_ok=True)
        base.save_json(folder / "origin.json", [lon, lat])
        try:
            base.collect(folder, lon, lat)
            rows = base.read_csv(folder / "features_extended.csv")
            validate(rows, site)
        except (requests.RequestException, ValueError, KeyError, IndexError) as exc:
            print(f"{name} 未完了: {exc}")
            if isinstance(exc, requests.HTTPError) and exc.response.status_code in (401,403,429):
                break
            continue
        groups[site] = rows
        export(groups)
    print("保存先:", OUT / "training_features.csv")
    pending = [SITES[k][0] for k in targets if k not in groups]
    if pending:
        print("未取得:", "、".join(pending))
        if not args.check:
            sys.exit("状況を確認後、同じコマンドで再開できます。")
    elif len(groups) == 25:
        print("全地点完了")
    elif args.pilot:
        print("東京駅の試行完了")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit("中断しました。同じコマンドで再開できます。")
    except (OSError, ValueError, KeyError) as exc:
        sys.exit(f"ファイルまたは設定を確認してください: {exc}")
