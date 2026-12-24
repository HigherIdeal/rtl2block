"""사용법: tests/model.py <실행 파일>. 서버를 띄워 분석 결과(JSON)를 확인한다."""
import json, pathlib, re, subprocess, sys, urllib.request, urllib.error

here = pathlib.Path(__file__).parent


def model(exe, folder):
    p = subprocess.Popen([exe, str(here / folder), "--no-browser"], stdout=subprocess.PIPE, text=True, encoding="utf-8")
    try:
        for line in p.stdout:
            if m := re.search(r"(http://\S+/)#(\w+)", line):
                break
        try:
            urllib.request.urlopen(m[1] + "api/state")
            raise SystemExit("토큰 없이 접근됨")
        except urllib.error.HTTPError as e:
            assert e.code == 403
        get = lambda u: json.load(urllib.request.urlopen(urllib.request.Request(m[1] + u, headers={"X-Token": m[2]})))
        d = get("api/state")["design"]
        d["detail"] = [get(f"api/module?id={i}") for i in range(len(d["modules"]))]
        return d
    finally:
        p.kill()


exe = sys.argv[1]
d = model(exe, "cdc")
assert d["tops"][0]["n"] == "cdc_top"
got = sorted((c[2], c[3], c[4].split("\n")[-1], c[5].split("\n")[-1], c[6]) for c in d["cdc"])
print(got)
assert got == [("flag", 1, "clks.clk_a", "clks.clk_b", 1), ("mixed", 4, "clks.clk_a", "clks.clk_b", 0)], got

d = model(exe, "rtl")
ids = {m["n"]: i for i, m in enumerate(d["modules"])}
top = d["detail"][ids["top"]]
leaf = next(i for i in top["insts"] if i["n"] == "g[0].u_leaf")
assert leaf["o"] == ["W"]
assert d["problems"][0][0] == "z_broken.v" and [x[0] for x in d["dups"]] == ["leaf"]
assert d["modules"][ids["mystery_ip"]]["k"] == "b" and not d["cdc"]
print("통과")
