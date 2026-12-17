"""WALK2026 学習用追加問題。既存ファイルは読み取り専用。"""
import csv
import json
import random
from pathlib import Path
from compare_routes import SYSTEM

ROOT = Path(__file__).resolve().parent / "data" / "experiment"
OUT = ROOT / "training_v2"
SITES = ("hakata", "tenjin", "ohori", "momochi", "kokura", "mojiko", "yamaguchi")
# 優先順に比較。マイナスは小さいほど優先。最後は距離の誤差で決める。
QUESTIONS = [
    ("できるだけたくさんの喫茶店の近くを通りたい。", "cafes"),
    ("公衆トイレの候補が一番多いコースを探して。", "toilets"),
    ("緑地に近い区間の割合で選ぶならどれ？", "green_ratio"),
    ("今日はなるべく長い距離を歩いてみたい。", "distance"),
    ("緑の割合を第一に、同程度なら上りが楽なほうへ。", "green_ratio -ascent"),
    ("休憩できるベンチの数を重視。並んだらカフェが多い方で。", "benches cafes"),
    ("まずトイレの多さで選んで。迷ったら車の大きな通りを避けたい。", "toilets -main_road_ratio"),
    ("上りを減らすのが最優先。次に気にするのは信号の数。", "-ascent -traffic_signals"),
    ("信号が多くてもいいから、川のそばの割合を大きくして。", "river_ratio"),
    ("坂のきつさは問わないから、ベンチの多い方へ。", "benches"),
    ("大通りの割合は気にしない。途中の信号を減らしたい。", "-traffic_signals"),
    ("水辺にはこだわらない。今日は2026メートルに近いことが大切。", "-error"),
    ("少し緊張しているので、いつでもトイレに寄れそうな道が安心。", "toilets"),
    ("いらいらしてるから、待ち時間の原因になる信号を避けたい。", "-traffic_signals"),
    ("考え事をしながら歩きたい。大きな道路の近くは落ち着かないな。", "-main_road_ratio"),
    ("煮詰まったので、川の近くで気持ちを切り替えたい。", "river_ratio"),
    ("ランニング大会に向けて登りの練習をしたい。", "ascent"),
    ("この後もたくさん歩く予定なので、ここでは歩く距離を節約したい。", "-distance"),
    ("友人とお茶する場所を歩きながら探すから選択肢が豊富だとうれしい。", "cafes"),
    ("写生の途中で何度も座って絵を描きたい。", "benches"),
    ("トイレがある中で一番緑が多い道。全部なければ最短で。", "has_toilets green_ratio"),
    ("ベンチがあればその中で川の割合が最大の道。なければ最短で。", "has_benches river_ratio"),
    ("信号が3個以下なら一番カフェが多い道。該当なしなら信号最少で。", "few_signals cafes"),
    ("上りが40m以内なら緑の割合で選ぶ。どれも超えたら上り最少で。", "low_ascent green_ratio"),
    ("ちょいちょい座ってぼんやりしたいんだよね。", "benches"),
    ("今日は坂をガンガン登りたい気分！", "ascent"),
    ("コーヒー屋さん巡りするならどの道がよさそう？", "cafes"),
    ("遠回りはパス。さくっと一周できるやつで。", "-distance"),
    ("信号の少なさと大通りの少なさを半々で考えて。", "balance -traffic_signals -main_road_ratio"),
    ("川の近さも緑の多さも同じくらい大事。", "balance river_ratio green_ratio"),
    ("ベンチの多さと大通りの少なさを同じ重みで選びたい。", "balance benches -main_road_ratio"),
    ("上りの少なさと緑の多さのバランスを取って。", "balance -ascent green_ratio"),
]


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def save(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def suggest(options, spec):
    fields = spec.split()
    conditions = {"has_toilets": ("toilets", 1, "-distance"),
                  "has_benches": ("benches", 1, "-distance"),
                  "few_signals": ("-traffic_signals", -3, "-traffic_signals"),
                  "low_ascent": ("-ascent", -40, "-ascent")}

    def value(key, field):
        number = float(options[key][field.lstrip("-")])
        return -number if field.startswith("-") else number

    keys = list(options)
    if fields[0] in conditions:
        field, limit, fallback = conditions[fields[0]]
        eligible = [k for k in keys if value(k, field) >= limit]
        fields = fields[1:] if eligible else [fallback]
        keys = eligible or keys
    scores = {k: [] for k in keys}
    if fields[0] == "balance":
        for field in fields[1:]:
            values = {k: value(k, field) for k in keys}
            low, high = min(values.values()), max(values.values())
            if high > low:
                for k in keys:
                    scores[k].append((values[k] - low) / (high - low))
        scores = {k: [round(sum(scores[k]), 9)] for k in keys}
    else:
        scores = {k: [value(k, field) for field in fields] for k in keys}
    return max(keys, key=lambda k: scores[k] + [value(k, "-error")])


def build():
    rows = [row for row in read(ROOT / "cases.json") if row[1] in SITES]
    labels = read(ROOT / "labels.json")
    original = []
    extra = []
    rng = random.Random(2026)
    for site in SITES:
        group = [row for row in rows if row[1] == site]
        if len(group) != 8:
            raise ValueError(site + " の既存8問を確認してください")
        for key, _, _, options, prompt in group:
            if labels[key] not in ("A","B","C") or any(r["site"] != site for r in options.values()):
                raise ValueError(key + " の候補か回答を確認してください")
            original.append([prompt, labels[key]])
        for i, (question, spec) in enumerate(QUESTIONS, 1):
            _, _, _, options, prompt = rng.choice(group)
            text = question + "\n" + prompt.split("\n", 1)[1]
            extra.append([f"{site}_{i:02}", text, suggest(options, spec)])
    rng.shuffle(extra)
    return original, extra


def export(rows):
    target = OUT / "walk2026_train_v2.csv"
    tmp = target.with_suffix(".tmp")
    with tmp.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(["prompt", "completion"])
        for prompt, answer in rows:
            writer.writerow([SYSTEM + "\n\n" + prompt, answer])
    tmp.replace(target)
    print(f"学習用 {len(rows)}件 保存完了", target)


def main():
    folder = ROOT / "final_eval"
    if not all((folder / f).exists() for f in ("locked_labels.json", "manifest.json", "test_inputs.json")):
        raise SystemExit("python create_evaluation_data.py を実行し、66問の確定画面で FIX を入力してください。")
    original, extra = build()
    OUT.mkdir(exist_ok=True)
    snapshot = OUT / "questions.json"
    if snapshot.exists() and read(snapshot) != [original, extra]:
        raise ValueError("前回と問題が異なります。元の入力ファイルを確認してください。")
    if not snapshot.exists():
        save(snapshot, [original, extra])
    path = OUT / "review.json"
    answers = read(path) if path.exists() else {}
    if set(answers) - {item[0] for item in extra} or any(v not in ("A","B","C","X") for v in answers.values()):
        raise ValueError("review.json を確認してください")
    print(f"追加分 {len(answers)}/{len(extra)} 確認済み。仮回答はルールによる提案です。")
    for n, (key, prompt, draft) in enumerate(extra, 1):
        if key in answers:
            continue
        print(f"\n{n}/{len(extra)} {key}\n{prompt}")
        while True:
            answer = input(f"仮回答 {draft}  Enter 承認 / A B C 指定 / X 除外 / Q 中断 > ").strip().upper()
            if answer == "Q":
                return
            if answer in ("", "A", "B", "C", "X"):
                break
        answers[key] = answer or draft
        save(path, answers)
    while True:
        excluded = list(answers.values()).count("X")
        print(f"除外 {excluded}問、学習候補 {len(original)+len(extra)-excluded}件")
        choice = input("CSV保存 FIX / 修正は問題番号 / 中断 Q > ").strip().upper()
        if choice == "Q":
            return
        if choice == "FIX":
            export(original + [[p, answers[k]] for k,p,_ in extra if answers[k] != "X"])
            return
        if choice.isdecimal() and 1 <= int(choice) <= len(extra):
            key, prompt, _ = extra[int(choice)-1]
            print(prompt)
            new = input(f"現在 {answers[key]}、修正 A/B/C/X、Enterで戻る > ").strip().upper()
            if new in ("A","B","C","X"):
                answers[key] = new
                save(path, answers)


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, EOFError):
        print("同じコマンドで再開できます。")
    except (OSError, ValueError, KeyError) as exc:
        raise SystemExit(f"ファイルを確認してください: {exc}")
