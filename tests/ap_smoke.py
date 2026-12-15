"""Agent bo'limlari (agentplus.py) uchun tez sinov: python tests/ap_smoke.py"""
import json, os, sqlite3, subprocess, sys, tempfile, time, urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8198
DB = os.path.join(tempfile.mkdtemp(), "ap.db")
ok = bad = 0


def req(path, data=None, user=None, method=None):
    h = {"Content-Type": "application/json"}
    if user:
        h["X-Dev-User"] = str(user)
    r = urllib.request.Request(f"http://127.0.0.1:{PORT}{path}", data=json.dumps(data).encode() if data is not None else None, headers=h, method=method)
    try:
        with urllib.request.urlopen(r, timeout=20) as resp:
            body = resp.read()
            return resp.status, (json.loads(body) if body[:1] in b"{[" else body)
    except urllib.error.HTTPError as e:
        body = e.read()
        try:
            return e.code, json.loads(body)
        except Exception:
            return e.code, body


def check(name, cond, extra=""):
    global ok, bad
    if cond:
        ok += 1
        print("  ✅", name)
    else:
        bad += 1
        print("  ❌", name, str(extra)[:300])


env = {**os.environ, "DB_PATH": DB, "DEV": "1", "ADMIN_IDS": "1", "PORT": str(PORT), "JARVIS_KEY": "testkey",
       "DATABASE_URL": "", "BOT_TOKEN": "", "SD_LOGIN": "", "PUSH_PRIVATE": "0"}
srv = subprocess.Popen([sys.executable, "server.py"], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
try:
    for _ in range(60):
        try:
            if req("/health")[0] == 200:
                break
        except Exception:
            time.sleep(0.5)
    c = sqlite3.connect(DB)
    c.execute("INSERT INTO clients(ext_id,name,region,address,agent,search) VALUES('d0_1','25-ДУКОН','Пахтакор','','Агент А','25-дукон')")
    c.execute("INSERT INTO clients(ext_id,name,region,address,agent,search) VALUES('d0_2','Бошқа дўкон','Жиззах','','Агент Б','бошқа')")
    c.commit()
    c1 = c.execute("SELECT id FROM clients WHERE agent='Агент А'").fetchone()[0]
    c2 = c.execute("SELECT id FROM clients WHERE agent='Агент Б'").fetchone()[0]
    req("/api/users/50/access", {"agent": "Агент А"}, user=1, method="PUT")
    st, d = req("/api/products", user=50)
    pid = [p for p in d.get("items", []) if p.get("price", 0) > 0][0]["id"]
    print("Agent bo'limlari:")
    for p in ["/api/ap/home", "/api/ap/rating", "/api/ap/route", "/api/ap/route/suggest", "/api/ap/visits", f"/api/ap/client/{c1}",
              "/api/ap/debt_ages", f"/api/ap/suggest?client_id={c1}", "/api/ap/promos", "/api/ap/override", "/api/ap/expiry",
              "/api/ap/comp", "/api/ap/promises", "/api/ap/cash", "/api/ap/handover"]:
        st, d = req(p, user=50)
        check("agent GET " + p, st == 200, (st, d))
    st, d = req(f"/api/ap/client/{c2}", user=50)
    check("agent boshqa agent mijozini ko'rmaydi", st in (403, 404), (st, d))
    st, d = req("/api/ap/admin", user=50)
    check("agent rahbar sozlamasiga kira olmaydi", st == 403, (st, d))
    for p in ["/api/ap/admin", "/api/ap/admin/clients", "/api/ap/rating"]:
        st, d = req(p, user=1)
        check("admin GET " + p, st == 200, (st, d))

    print("Joylashuv va vizit:")
    st, d = req(f"/api/ap/client/{c1}/loc", {"lat": 40.1158, "lon": 67.8422}, user=50, method="POST")
    check("mijoz joylashuvi saqlandi", st == 200, (st, d))
    st, d = req("/api/ap/visit", {"client_id": c1, "lat": 40.1300, "lon": 67.8422, "acc": 10}, user=50, method="POST")
    check("uzoqdan vizit rad etiladi", st >= 400, (st, d))
    st, d = req("/api/ap/visit", {"client_id": c1, "lat": 40.1159, "lon": 67.8423, "acc": 10}, user=50, method="POST")
    check("do'konda vizit ochildi", st == 200, (st, d))
    vid = (d.get("visit") or d.get("item") or d).get("id") if isinstance(d, dict) else None
    st, d = req(f"/api/ap/visit/{vid}/close", {"result": "noorder", "reason": "Pul yo'q", "ps": {"price": True}}, user=50, method="POST")
    check("vizit yopildi", st == 200, (st, d))

    print("Pul, va'da, srok, raqobatchi:")
    st, d = req("/api/ap/promises", {"client_id": c1, "amount": 100000, "due": "2030-01-01"}, user=50, method="POST")
    check("to'lov va'dasi", st == 200, (st, d))
    st, d = req("/api/ap/cash", {"client_id": c1, "amount": 50000}, user=50, method="POST")
    check("pul yig'ildi", st == 200, (st, d))
    st, d = req("/api/ap/handover", {}, user=50, method="POST")
    check("kassaga topshirish so'rovi", st in (200, 400), (st, d))
    hid = (d.get("id") or (d.get("item") or {}).get("id")) if isinstance(d, dict) else None
    if hid:
        st, d = req(f"/api/ap/handover/{hid}/decide", {"ok": True}, user=1, method="POST")
        check("kassir tasdiqladi", st == 200, (st, d))
    st, d = req("/api/ap/expiry", {"client_id": c1, "product": "Sosiska", "qty": 3, "unit": "kg", "exp_date": "2030-01-05"}, user=50, method="POST")
    check("srok yozildi", st == 200, (st, d))
    st, d = req("/api/ap/comp", {"client_id": c1, "product": "Sosiska", "our_price": 30000, "comp_name": "X", "comp_price": 28000}, user=50, method="POST")
    check("raqobatchi narxi", st == 200, (st, d))

    print("Limit va zakas:")
    st, d = req("/api/ap/admin", {"limit_default": 1, "plans": [{"agent": "Агент А", "amount": 1000000}]}, user=1, method="POST")
    check("rahbar limit va plan qo'ydi", st == 200, (st, d))
    c.execute("UPDATE clients SET balance=-500000 WHERE id=?", (c1,))
    c.commit()
    st, d = req("/api/ap/reserve", {"pid": pid, "qty": 2}, user=50, method="POST")
    check("tovar band qilindi", st == 200, (st, d))
    st, d = req("/api/orders", {"client_id": c1, "items": [{"id": pid, "qty": 1}]}, user=50)
    check("qarzi oshgan mijozga zakas to'xtadi", st == 409 and isinstance(d, dict) and d.get("code") == "limit", (st, d))
    st, d = req("/api/ap/override", {"client_id": c1, "amount": 999999, "why": "test"}, user=50, method="POST")
    check("rahbardan ruxsat so'raldi", st == 200, (st, d))
    oid = (d.get("id") or (d.get("item") or {}).get("id")) if isinstance(d, dict) else None
    st, d = req(f"/api/ap/override/{oid}/decide", {"ok": True}, user=1, method="POST")
    check("rahbar ruxsat berdi", st == 200, (st, d))
    st, d = req("/api/orders", {"client_id": c1, "items": [{"id": pid, "qty": 1}], "override_id": oid}, user=50)
    check("ruxsat bilan zakas o'tdi", st == 200, (st, d))
    st, d = req("/api/ap/home", user=50)
    check("bosh sahifa zakasdan keyin", st == 200, (st, d))
    print("Baza nusxadan tiklangan holat (ap_* jadvallar yo'q):")
    c.execute("INSERT OR REPLACE INTO kv(k,v) VALUES('astats:Агент А', ?)", (json.dumps({"t": int(time.time()), "month": [{"cat": "x", "sum": "1 200 000"}, "buzuq"]}),))
    for t in [r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'ap_%'")]:
        c.execute("DROP TABLE " + t)
    c.commit()
    st, d = req("/api/products", user=50)
    check("agentga mahsulotlar baribir chiqadi", st == 200, (st, str(d)[:200]))
    st, d = req("/api/ap/admin", user=1)
    check("Agentlar sahifasi tiklanadi", st == 200 and len(d.get("agents", [])) > 0, (st, d))
    st, d = req("/api/orders", {"client_id": c1, "items": [{"id": pid, "qty": 1}], "override_id": 999}, user=50)
    check("zakas tekshiruvi ishlaydi", st in (200, 409), (st, d))
    st, d = req("/health")
    check("server ishlayapti", st == 200)
finally:
    srv.terminate()
    try:
        err = srv.communicate(timeout=10)[1].decode(errors="replace")
    except Exception:
        err = ""
    if "Traceback" in err:
        print("--- server xatolari ---")
        print(err[-4000:])
print(f"\nNatija: {ok} ✅ / {bad} ❌")
sys.exit(1 if bad else 0)
