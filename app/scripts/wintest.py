"""Throwaway: launch the shell with each step list and print geometry + saved file."""
import json, os, pathlib, subprocess, sys
exe, ident = sys.argv[1], sys.argv[2]
base = pathlib.Path(os.environ["APPDATA"]) if os.name == "nt" else pathlib.Path.home() / "Library/Application Support"
f = base / ident / "window-state.json"
f.unlink(missing_ok=True)
bad = 0
def run(steps):
    p = subprocess.run([exe], env={**os.environ, "SP_WINTEST": steps}, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90)
    saved = json.loads(f.read_text("utf-8"))
    print(f"## {steps or '(just open)'} exit={p.returncode}")
    print("\n".join(l for l in p.stdout.splitlines() if "WINTEST" in l)); print("  saved", saved, flush=True)
    return saved, p.stdout
def check(name, ok):
    global bad
    print("  ", "PASS" if ok else "FAIL", name, flush=True); bad += not ok
near = lambda s, w, h: abs(s["width"] - w) <= 1 and abs(s["height"] - h) <= 1
s, o = run(""); check("first launch maximized", s["maximized"] and "start Saved" in o and "maximized: true" in o)
s, o = run("unmax,move"); check("resized is saved", not s["maximized"] and near(s, 950, 640))
a = s
s, o = run(""); check("reopens same", s == a and "maximized: false" in o)
s, o = run(""); check("no drift", s == a)
s, o = run("max"); check("maximized keeps normal size", s["maximized"] and near(s, 950, 640) and (s["x"], s["y"]) == (a["x"], a["y"]))
s, o = run("unmax"); check("unmaximize returns to it", not s["maximized"] and near(s, 950, 640))
s, o = run("full"); check("quit in full screen", not s["maximized"] and near(s, 950, 640) and (s["x"], s["y"]) == (a["x"], a["y"]))
s, o = run("full,unfull"); check("after full screen", not s["maximized"] and near(s, 950, 640))
s, o = run("min"); check("quit minimized", near(s, 950, 640) and not s["maximized"])
s, o = run("max,full"); check("full screen from maximized", s["maximized"] and near(s, 950, 640))
s, o = run("unmax,move,close"); check("closed with the button", s == a)
sys.exit(1 if bad else 0)
