"""WALK2026 推薦実験。標準ライブラリのみ。"""
import csv
import json
import random
import sys
from pathlib import Path

DATA = Path(__file__).resolve().parent / "data"
OUT = DATA / "experiment"
TEST = {"hiroshima", "shiniizuka", "nishijin"}
TRAIN_Q = [
    "川沿いをなるべく長く歩きたい。",
    "緑が多く、大通りから離れた道を選びたい。",
    "疲れたので上りが少なく、ベンチで休憩できる道がいい。",
    "信号が少なく、一定のペースで歩ける道がいい。",
    "2026mに一番近い道を歩きたい。",
    "カフェに寄りたい。できれば緑も多いとうれしい。",
    "運動したいので上りが多い道を選びたい。",
    "トイレが多く、信号が少ない経路がいい。",
]
TEST_Q = [
    "なるべく長い区間で川の近くを歩きたい。",
    "大通りを避けたい。緑も楽しめればうれしい。",
    "ベンチで何度か休みたい。上りも少ないほうがいい。",
    "信号待ちをなるべく減らしたい。",
    "今日は距離を2026mぴったりに近づけたい。",
    "緑よりカフェの多さを優先したい。",
    "上りの多い道でしっかり運動したい。",
    "信号の少なさよりもトイレの多さが大事。",
]
FIELDS = {"distance":"距離m", "error":"誤差m", "ascent":"累積上昇m",
          "river_ratio":"川周辺%", "green_ratio":"緑地周辺%", "main_road_ratio":"大通り周辺%",
          "benches":"ベンチ", "traffic_signals":"信号", "cafes":"カフェ", "toilets":"トイレ"}
SYSTEM = "散歩の希望に最も合う候補を1つ選び、A/B/Cの1文字だけを返してください。誤差は2026mとの差の絶対値です。"


def cases():
    groups = {}
    with (DATA / "collection/all_features.csv").open(encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            groups.setdefault(row["site"], []).append(row)
    if len(groups) != 10 or not TEST.issubset(groups):
        raise ValueError("対象の10地点を確認してください")
    for site, rows in sorted(groups.items()):
        if len(rows) != 3 or len({r["route_id"] for r in rows}) != 3:
            raise ValueError(site + " の候補を確認してください")
        questions = TEST_Q if site in TEST else TRAIN_Q
        for i, query in enumerate(questions, 1):
            key = f"{site}_{i:02}"
            ordered = sorted(rows, key=lambda r: r["route_id"])
            random.Random(key).shuffle(ordered)
            options = dict(zip("ABC", ordered))
            lines = [query, "項目            A        B        C"]
            for field, title in FIELDS.items():
                values = [row[field] for row in options.values()]
                if field.endswith("_ratio"):
                    values = [f"{float(v)*100:.2f}" for v in values]
                width = sum(1 if c.isascii() else 2 for c in title)
                lines.append(title + " "*(12-width) + "".join(f"{v:>9}" for v in values))
            yield key, site, query, options, "\n".join(lines)


def rule(query, options):
    # キーワードに対応する項目を候補内で0〜1に正規化し、等しい重みで加算
    weights = {"川":("river_ratio",1), "緑":("green_ratio",1), "大通り":("main_road_ratio",-1),
               "ベンチ":("benches",1), "信号":("traffic_signals",-1), "カフェ":("cafes",1),
               "トイレ":("toilets",1), "上り":("ascent",1 if "運動" in query else -1)}
    scores = dict.fromkeys(options, 0.0)
    for word, (field, sign) in weights.items():
        if word not in query:
            continue
        values = {k:float(v[field]) for k,v in options.items()}
        low, high = min(values.values()), max(values.values())
        if high > low:
            for k in options:
                scores[k] += sign * (values[k]-low)/(high-low)
    return max(options, key=lambda k: (scores[k], -float(options[k]["error"])))


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig")) if path.exists() else {}


def save(path, obj):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(path)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    items = list(cases())
    snapshot = OUT / "cases.json"
    if snapshot.exists() and read(snapshot) != json.loads(json.dumps(items)):
        sys.exit("入力データが変化しました。以前のexperimentフォルダを別名で保管してください。")
    save(snapshot, items)
    path = OUT / "labels.json"
    answers = read(path)
    mode = sys.argv[1] if len(sys.argv)>1 else "test"
    if mode in ("test","train"):
        subset = [item for item in items if (item[1] in TEST) == (mode=="test")]
        for n,(key,site,query,options,prompt) in enumerate(subset,1):
            if key in answers:
                continue
            print(f"\n{n}/{len(subset)} {options['A']['location']}\n{prompt}")
            while True:
                value = input("第一候補 A/B/C、判断不能 X、中断 Q > ").strip().upper()
                if value == "Q":
                    return
                if value in ("A","B","C","X"):
                    break
            answers[key] = value
            save(path, answers)
        print("回答完了", path)
    elif mode != "score":
        sys.exit("test / train / score を指定してください")

    test = [item for item in items if item[1] in TEST]
    if all(item[0] in answers for item in test):
        save(OUT/"test_inputs.json", {k:{"system":SYSTEM,"user":p} for k,_,_,_,p in test})
        active = [item for item in test if answers[item[0]] != "X"]
        print(f"評価対象 {len(active)}/{len(test)}問")
        if active:
            for model in ("rule","base","tuned"):
                pred = {k:rule(q,o) for k,_,q,o,_ in test} if model=="rule" else read(OUT/(model+".json"))
                if not all(item[0] in pred for item in active):
                    print(model, "未集計")
                    continue
                hits = sum(pred[k]==answers[k] for k,*_ in active)
                print(f"{model} {hits}/{len(active)} 一致率 {hits/len(active):.1%}")
    train = [item for item in items if item[1] not in TEST]
    if all(item[0] in answers for item in train):
        records = []
        for key,_,_,_,prompt in train:
            if answers[key] != "X":
                records.append({"messages":[{"role":"system","content":SYSTEM},
                                            {"role":"user","content":prompt},
                                            {"role":"assistant","content":answers[key]}]})
        with (OUT/"train.jsonl").open("w",encoding="utf-8") as f:
            for record in records:
                print(json.dumps(record,ensure_ascii=False),file=f)
        print("学習候補",len(records),"件")


if __name__ == "__main__":
    main()
