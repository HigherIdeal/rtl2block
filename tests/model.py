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

d = model(exe, "../example/mini_soc")
soc = d["detail"][d["tops"][0]["m"]]
resets = {n: (p, b) for n, p, b, _ in soc["rdoms"]}
print(resets)
assert {n: b for n, (p, b) in resets.items()} == {"rst_sys_n": 623, "rst_mem_n": 279, "rst_async_n": 4, "": 2}, resets
assert sum(b for _, _, b, _ in soc["rdoms"]) == sum(b for _, _, b, _ in soc["doms"])
assert resets["rst_async_n"][0] >= 0 and resets["rst_sys_n"][0] < 0

d = model(exe, "rtl")
ids = {m["n"]: i for i, m in enumerate(d["modules"])}
top = d["detail"][ids["top"]]
leaf = next(i for i in top["insts"] if i["n"] == "g[0].u_leaf")
assert leaf["o"] == ["W"]
assert d["problems"][0][0] == "z_broken.v" and [x[0] for x in d["dups"]] == ["leaf"]
assert d["modules"][ids["mystery_ip"]]["k"] == "b" and not d["cdc"]

d = model(exe, "kinds")
kind = {m["n"]: m.get("ty") for m in d["modules"]}
print(kind)
assert kind == {"kinds_top": None, "two_proc": "fsm", "one_proc": "fsm", "split": "fsm", "holder": None, "plain": None,
                "pipe8": "fifo", "store": "mem", "SRAM_64x32": "mem"}, kind
assert d["modules"][d["tops"][0]["m"]]["has"] == [3, 1, 2]


def moves(name):
    f, = d["detail"][next(i for i, m in enumerate(d["modules"]) if m["n"] == name)]["fsm"]
    at = lambda i: "*" if i < 0 else f["s"][i]
    return at(f["r"]), {(at(a), at(b)): c for a, b, c, _ in f["t"]}


assert moves("two_proc") == ("IDLE", {("IDLE", "LOAD"): "start", ("LOAD", "DONE"): "len == 0", ("LOAD", "RUN"): "!(len == 0)",
                                      ("RUN", "DONE"): "cnt == len", ("DONE", "IDLE"): ""}), moves("two_proc")
assert moves("one_proc") == ("S0", {("*", "S0"): "stop", ("S0", "S1"): "!stop && a", ("S1", "S2"): "!stop && b",
                                    ("S1", "S0"): "!stop && !b && a", ("S2", "S0"): "!stop"}), moves("one_proc")
assert moves("split") == ("B", {("A", "B"): "go", ("B", "C"): "", ("C", "A"): ""}), moves("split")
print("통과")
