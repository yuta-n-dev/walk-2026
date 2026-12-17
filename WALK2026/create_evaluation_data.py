"""WALK2026 追加評価用。compare_routes.py と同じフォルダで実行。"""
import hashlib
import json
import os
import random
import tempfile
from pathlib import Path

from compare_routes import FIELDS, SYSTEM

ROOT = Path(__file__).resolve().parent / "data" / "experiment"
OUT = ROOT / "final_eval"
SITES = ("hiroshima", "nishijin", "shiniizuka")
QUESTIONS = [
    ("単純条件", "幹線道路のそばを歩く区間が最も短いコースを選んで。"),
    ("単純条件", "途中で座れる場所の候補が一番多い道はどれ？"),
    ("複数条件", "川の近くを歩きつつ、なるべく信号にも引っかかりたくない。"),
    ("複数条件", "緑のそばを歩けて、途中で腰を下ろせる場所も多いとうれしい。"),
    ("複数条件", "上りが少なくてトイレにも立ち寄りやすいコースがいい。"),
    ("優先順位", "最優先は信号の少なさ。同じなら緑の多さで決めたい。"),
    ("優先順位", "川の近くも魅力だけど、何より上りを少なくしてほしい。"),
    ("優先順位", "2026mからのずれを50m以内に収めて、その中で一番緑が多い道にして。"),
    ("否定表現", "今日はカフェの多さは気にしない。大通り沿いをなるべく減らして。"),
    ("否定表現", "緑が少なくても構わないから、水辺をできるだけ長く歩きたい。"),
    ("否定表現", "運動量を増やしたいわけじゃない。登りが少ないほうを選んで。"),
    ("感情理解", "人の多い場所で気疲れした。車の走る大きな道から離れて一息つきたい。"),
    ("感情理解", "気持ちが沈みがちなので、木々や草地を眺めながら気分を切り替えたい。"),
    ("文脈理解", "昨日の脚のトレーニングがまだ響いてる。今日は脚への負担を軽くしたい。"),
    ("文脈理解", "次の予定まで時間がない。歩く速さは同じとして、一番早く戻れる道は？"),
    ("文脈理解", "座り仕事が続いて体を動かし足りない。坂を使って負荷を上げたい。"),
    ("妥協条件", "ベンチが1つでもある道なら信号の少なさで選びたい。どこにもなければ上りが一番少ない道で。"),
    ("妥協条件", "川の近くが全体の2割以上あるならその中で最短の道を。なければ緑地の割合を優先して。"),
    ("妥協条件", "カフェがある候補のうち一番上りが少ない道にして。全候補でゼロなら2026mに一番近い道で。"),
    ("口語", "赤信号でちょこちょこ止まるの、今日は勘弁してほしいな。"),
    ("口語", "歩いたあとにコーヒー飲みたくなるかも。寄れそうな店が多いとこがいいな。"),
    ("口語", "ちょっと歩いちゃ座って、また歩く、みたいに過ごせる道ある？"),
]


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def save(path, obj):
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=OUT, delete=False) as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
    os.replace(f.name, path)


def fixed(name, obj):
    path = OUT / name
    if path.exists():
        if read(path) != obj:
            raise ValueError(f"{name} と内容が異なります。元の問題・回答ファイルを確認してください。")
    else:
        save(path, obj)


def build():
    original = read(ROOT / "cases.json")
    labels = read(ROOT / "labels.json")
    if len(original) != 80 or set(labels) != {row[0] for row in original}:
        raise ValueError("既存80問の問題と回答を確認してください。")
    pools = {site: {} for site in SITES}
    for _, site, _, candidates, _ in original:
        if site in pools:
            for route in candidates.values():
                pool = pools[site]
                if route["site"] != site or pool.setdefault(route["route_id"], route) != route:
                    raise ValueError("地域または候補データが一致しません。")
    rng = random.Random(20261216)
    cases = []
    for site, pool in pools.items():
        if len(pool) != 3:
            raise ValueError(f"{site} の3経路を確認してください。")
        for number, (category, query) in enumerate(QUESTIONS, 1):
            ids = sorted(pool)
            rng.shuffle(ids)
            options = dict(zip("ABC", [pool[i] for i in ids]))
            lines = [query, "項目            A        B        C"]
            for field, title in FIELDS.items():
                values = [str(row[field]) for row in options.values()]
                if field.endswith("_ratio"):
                    values = [f"{float(v)*100:.2f}" for v in values]
                width = sum(1 if c.isascii() else 2 for c in title)
                lines.append(title + " "*(12-width) + "".join(f"{v:>9}" for v in values))
            cases.append(dict(id=f"final_{site}_{number:02}", category=category,
                              location=options["A"]["location"], route_ids=ids,
                              system=SYSTEM, user="\n".join(lines)))
    rng.shuffle(cases)
    return cases


def run():
    OUT.mkdir(parents=True, exist_ok=True)
    cases = build()
    fixed("cases.json", cases)
    path = OUT / "answers.json"
    answers = read(path) if path.exists() else {}
    keys = {item["id"] for item in cases}
    if not set(answers) <= keys or any(v not in ("A","B","C","X") for v in answers.values()):
        raise ValueError("answers.json の回答を確認してください。")
    lock = OUT / "locked_labels.json"
    if lock.exists() and read(lock) != answers:
        raise ValueError("回答が確定済みデータと異なります。")
    print("既存80問は回答済み。追加評価", len(answers), "/", len(cases))
    print("各列の%は経路に占める割合。誤差は2026mとの差。施設数は地図上の登録件数です。")
    print("同程度なら誤差の小さい方を選択。判断材料が足りない場合はX。")
    while not lock.exists():
        for i, item in enumerate(cases, 1):
            key = item["id"]
            if key in answers:
                continue
            print(f"\n{i}/{len(cases)} {item['location']}  {key}")
            print(item["user"])
            while True:
                answer = input("第一候補 A/B/C、判断不能 X、中断 Q > ").strip().upper()
                if answer == "Q":
                    return
                if answer in ("A", "B", "C", "X"):
                    break
            answers[key] = answer
            save(path, answers)
        for i, item in enumerate(cases, 1):
            print(i, item["id"], answers[item["id"]])
        choice = input("修正は問題番号、確定は FIX、中断は Q > ").strip().upper()
        if choice == "Q":
            return
        if choice == "FIX":
            fixed(lock.name, answers)
        elif choice.isdecimal() and 1 <= int(choice) <= len(cases):
            del answers[cases[int(choice)-1]["id"]]
    fixed("test_inputs.json", {item["id"]: {"system":item["system"], "user":item["user"]}
                               for item in cases})
    digest = hashlib.sha256((OUT / "cases.json").read_bytes() + lock.read_bytes()).hexdigest()
    fixed("manifest.json", {"sha256":digest, "total":len(cases), "excluded":list(answers.values()).count("X")})
    print("確定済み。評価対象", sum(v != "X" for v in answers.values()), "/", len(cases))
    print(OUT)


if __name__ == "__main__":
    try:
        run()
    except (KeyboardInterrupt, EOFError):
        print("保存済みの続きから再開できます。")
    except (OSError, ValueError, KeyError) as exc:
        raise SystemExit(f"確認してください: {exc}")
