"""WALK2026 ローカル開発用。python -m uvicorn walk_api:app --port 8001"""
import os
import tempfile
from pathlib import Path
from threading import Lock
from typing import Annotated

import requests
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, StringConstraints

import collect_data as collector
from collect_data_v2 import SITES as extra_sites
from compare_routes import FIELDS, rule

load_dotenv(collector.ROOT / ".env")
app = FastAPI(title="WALK2026", version="0.1")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[f"http://{host}:{port}" for host in ("localhost", "127.0.0.1")
                   for port in (3000, 5173, 8000)],
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)
sites = {**collector.SITES, **extra_sites}
live_lock = Lock()
Preference = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class SavedRequest(BaseModel):
    site: str = "hakata"
    preference: Preference = "川沿いを歩きたい"


class LiveRequest(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    preference: Preference


def directory(site):
    group = "collection" if site in collector.SITES else "collection_v2"
    return collector.DATA / group / site


@app.get("/sites")
def list_sites():
    return [{"site": key, "name": info[0]} for key, info in sites.items()
            if all((directory(key) / file).is_file()
                   for file in ("features_extended.csv", "routes.json"))]


def recommend(folder, preference):
    rows = collector.read_csv(folder / "features_extended.csv")
    routes = {str(route["seed"]): route for route in collector.read_json(folder / "routes.json")}
    if len(rows) != 3 or len({row["seed"] for row in rows}) != 3:
        raise ValueError("候補数")
    options = dict(zip("ABC", rows))
    choice = rule(preference, options)
    selected = options[choice]
    route = routes[selected["seed"]]
    if abs(float(selected["distance"]) - route["distance"]) > 0.11:
        raise ValueError("経路と特徴量の不一致")
    features = {key: float(selected[key]) for key in FIELDS}
    return {
        "method": "rule",
        "choice": choice,
        "seed": route["seed"],
        "features": features,
        "duration_minutes": float(selected["duration"]),
        "geometry": route["geometry"],
        "summary": (f"約{features['distance']:.0f}m、川周辺{features['river_ratio']:.1%}、"
                    f"緑地周辺{features['green_ratio']:.1%}、信号{features['traffic_signals']:.0f}か所"),
    }


@app.post("/recommend")
def saved(body: SavedRequest):
    """保存済み地点から選択。外部通信なし。"""
    if body.site not in sites:
        raise HTTPException(404, "地点IDを /sites で確認してください")
    try:
        return recommend(directory(body.site), body.preference)
    except (OSError, ValueError, KeyError, IndexError, TypeError):
        raise HTTPException(500, "保存経路と特徴量ファイルを確認してください") from None


@app.post("/recommend/live")
def live(body: LiveRequest):
    """外部APIに座標と経路を送信。10経路を生成するため数分かかる場合があります。"""
    if not os.getenv("ORS_API_KEY"):
        raise HTTPException(503, "ORS_API_KEY が未設定です")
    # collect() は特徴量抽出先を一時変更するため、同時実行を避ける。
    if not live_lock.acquire(blocking=False):
        raise HTTPException(429, "他の経路を取得中です")
    try:
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            collector.collect(folder, body.longitude, body.latitude)
            return recommend(folder, body.preference)
    except requests.HTTPError as exc:
        code = exc.response.status_code
        raise HTTPException(503 if code == 429 else 502, f"外部APIの応答エラー HTTP {code}") from None
    except (requests.RequestException, ValueError, KeyError, IndexError, TypeError, OSError):
        raise HTTPException(502, "経路または周辺情報の取得に失敗しました") from None
    finally:
        live_lock.release()
