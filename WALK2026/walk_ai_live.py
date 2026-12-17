"""WALK2026 ローカル開発用。python walk_ai_live.py"""
import secrets
import threading
import time
from typing import Literal

import uvicorn
from fastapi import Header
from compare_routes import SYSTEM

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


bridge = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
token = secrets.token_urlsafe(32)
condition = threading.Condition()
pending = {}
last_poll = 0.0


def authenticate(authorization):
    if not secrets.compare_digest(authorization.encode(), f"Bearer {token}".encode()):
        raise HTTPException(401, "Unauthorized")


@bridge.post("/next")
def next_job(authorization: str = Header("")):
    global last_poll
    authenticate(authorization)
    with condition:
        last_poll = time.monotonic()
        condition.wait_for(lambda: any(not job["taken"] for job in pending.values()), timeout=5)
        for key, job in pending.items():
            if not job["taken"]:
                job["taken"] = True
                return {"id": key, "prompt": job["prompt"]}
    return {}


class Reply(BaseModel):
    id: str
    choice: Literal["A", "B", "C", "error"]


@bridge.post("/reply")
def receive(body: Reply, authorization: str = Header("")):
    authenticate(authorization)
    with condition:
        job = pending.get(body.id)
        if not job or not job["taken"] or job["answer"]:
            raise HTTPException(409, "Expired")
        job["answer"] = body.choice
        condition.notify_all()
    return {"ok": True}


@app.get("/ai/status")
def status():
    with condition:
        return {"recent_poll": last_poll > 0 and time.monotonic() - last_poll < 20,
                "pending": len(pending)}


def make_prompt(query, options):
    lines = [SYSTEM, "", query, "項目            A        B        C"]
    for field, title in FIELDS.items():
        values = [row[field] for row in options.values()]
        if field.endswith("_ratio"):
            values = [f"{float(v)*100:.2f}" for v in values]
        width = sum(1 if c.isascii() else 2 for c in title)
        lines.append(title + " " * (12-width) + "".join(f"{v:>9}" for v in values))
    return "\n".join(lines)


def ask_colab(query, options):
    key = secrets.token_hex(16)
    job = {"prompt": make_prompt(query, options), "taken": False, "answer": None}
    with condition:
        if not status()["recent_poll"]:
            raise HTTPException(503, "Colabの接続セルを実行してください")
        if len(pending) >= 4:
            raise HTTPException(429, "推論が混み合っています")
        pending[key] = job
        try:
            condition.notify_all()
            if not condition.wait_for(lambda: job["answer"], timeout=45):
                raise HTTPException(504, "Colabから45秒以内に応答がありません")
            if job["answer"] == "error":
                raise HTTPException(502, "Colabの推論結果を確認してください")
            return job["answer"]
        finally:
            del pending[key]


class SavedRequest(BaseModel):
    site: str = "hakata"
    method: Literal["lora", "rule"] = "lora"
    preference: Preference = "川沿いを歩きたい"


class LiveRequest(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    method: Literal["lora", "rule"] = "lora"
    preference: Preference


def directory(site):
    group = "collection" if site in collector.SITES else "collection_v2"
    return collector.DATA / group / site


@app.get("/sites")
def list_sites():
    return [{"site": key, "name": info[0]} for key, info in sites.items()
            if all((directory(key) / file).is_file()
                   for file in ("features_extended.csv", "routes.json"))]


def recommend(folder, preference, method):
    rows = collector.read_csv(folder / "features_extended.csv")
    routes = {str(route["seed"]): route for route in collector.read_json(folder / "routes.json")}
    if len(rows) != 3 or len({row["seed"] for row in rows}) != 3:
        raise ValueError("候補数")
    options = dict(zip("ABC", rows))
    choice = rule(preference, options) if method == "rule" else ask_colab(preference, options)
    selected = options[choice]
    route = routes[selected["seed"]]
    if abs(float(selected["distance"]) - route["distance"]) > 0.11:
        raise ValueError("経路と特徴量の不一致")
    features = {key: float(selected[key]) for key in FIELDS}
    return {
        "method": method,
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
    """保存済み地点から選択。loraでは希望と候補表をColabに送信。"""
    if body.site not in sites:
        raise HTTPException(404, "地点IDを /sites で確認してください")
    try:
        return recommend(directory(body.site), body.preference, body.method)
    except (OSError, ValueError, KeyError, IndexError, TypeError):
        raise HTTPException(500, "保存経路と特徴量ファイルを確認してください") from None


class LiveCache:
    """live_lock 内でのみ使用。最後の1地点の途中結果も再利用する。"""
    def __init__(self):
        self.temp = None
        self.point = None
        self.updated = 0

    def directory(self, point):
        if self.point != point or time.monotonic() - self.updated >= 900:
            self.clear()
            self.temp = tempfile.TemporaryDirectory(prefix="walk_live_")
            self.point = point
        self.updated = time.monotonic()
        return Path(self.temp.name)

    def clear(self):
        if self.temp is not None:
            self.temp.cleanup()
        self.temp = None
        self.point = None


cache = LiveCache()


def stage_name(folder):
    if not (folder / "routes.json").exists():
        return f"OpenRouteService 経路生成（{len(list(folder.glob('route_*.json')))}/10件取得済み）"
    if not (folder / "features.csv").exists():
        return f"Overpass 施設取得（{len(list(folder.glob('facilities_*.json')))}/3件取得済み）"
    return "Overpass 周辺地図取得"


@app.post("/recommend/live")
def live(body: LiveRequest):
    """外部APIに座標と経路を送信。10経路を生成するため数分かかる場合があります。"""
    if not os.getenv("ORS_API_KEY"):
        raise HTTPException(503, "ORS_API_KEY が未設定です")
    # collect() は特徴量抽出先を一時変更するため、同時実行を避ける。
    if not live_lock.acquire(blocking=False):
        raise HTTPException(429, "他の経路を取得中です")
    try:
        folder = cache.directory((body.longitude, body.latitude))
        if not (folder / "features_extended.csv").exists():
            print("ライブ取得", stage_name(folder), flush=True)
            try:
                collector.collect(folder, body.longitude, body.latitude)
            except requests.RequestException as exc:
                code = exc.response.status_code if exc.response is not None else None
                reason = f"HTTP {code}" if code else type(exc).__name__
                message = f"{stage_name(folder)}で失敗 ({reason})。同じ座標で再実行できます"
                print(message, flush=True)
                raise HTTPException(503 if code == 429 else 502, message) from None
        else:
            print("同じ座標の取得済み3候補を使用", flush=True)
        cache.updated = time.monotonic()
        return recommend(folder, body.preference, body.method)
    except (ValueError, KeyError, IndexError, TypeError, OSError) as exc:
        cache.clear()
        raise HTTPException(502, f"経路・周辺情報の処理失敗 ({type(exc).__name__})。再取得してください") from None
    finally:
        live_lock.release()


if __name__ == "__main__":
    config = uvicorn.Config(bridge, host="127.0.0.1", port=8012, access_log=False)
    server = uvicorn.Server(config)
    worker = threading.Thread(target=server.run, daemon=True)
    worker.start()
    while not server.started:
        if not worker.is_alive():
            raise SystemExit("8012番ポートを確認してください")
        time.sleep(0.05)
    print("Colab接続キー（共有禁止）:", token, flush=True)
    try:
        uvicorn.run(app, host="127.0.0.1", port=8001)
    finally:
        server.should_exit = True
        worker.join(timeout=6)
