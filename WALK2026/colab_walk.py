"""モデル適用と predict 定義後、Colabで %run -i /content/colab_walk.py"""
import re
import time
from getpass import getpass
import requests


def run_demo(infer):
    url = input("Cloudflare URL: ").strip().rstrip("/")
    if not re.fullmatch(r"https://[a-z0-9-]+\.trycloudflare\.com", url):
        raise ValueError("https:// から .trycloudflare.com までを入力してください")
    with requests.Session() as client:
        client.headers["Authorization"] = "Bearer " + getpass("Colab接続キー: ").strip()

        def post(path, body):
            response = client.post(url + path, json=body, timeout=(8, 15), allow_redirects=False)
            if response.status_code == 401:
                raise ValueError("接続キーを確認して再実行してください")
            if response.status_code == 409:
                return {}
            response.raise_for_status()
            return response.json()

        print("接続確認中。停止はセル左側の■")
        connected = False
        failures = 0
        while True:
            try:
                job = post("/next", {})
                if not connected:
                    print("接続成功。Windowsの /docs から推薦を実行できます。")
                    connected = True
                failures = 0
                if not job:
                    continue
                try:
                    answer, seconds = infer(job["prompt"])
                    choice = answer.strip()
                    if choice not in ("A", "B", "C"):
                        raise ValueError(f"形式外の回答 {answer!r}")
                except Exception:
                    post("/reply", {"id": job["id"], "choice": "error"})
                    raise
                result = post("/reply", {"id": job["id"], "choice": choice})
                print(choice, round(seconds, 3), "秒", "送信済み" if result else "期限切れ")
            except requests.RequestException as exc:
                failures += 1
                if failures >= 4:
                    raise
                print("通信を再試行します", type(exc).__name__)
                time.sleep(3)


if __name__ == "__main__":
    try:
        run_demo(predict)
    except KeyboardInterrupt:
        print("接続を終了しました")
