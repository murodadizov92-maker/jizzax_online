"""Agent bo'limlari (2026-12): marshrut, vizit (GPS + foto + Perfect Store), mijoz kartasi, plan/KPI,
tavsiya zakas, aksiya yorlig'i, tovar band qilish, qarz limiti va muddati, srok nazorati, raqobatchi narxi,
to'lov va'dasi, pul topshirish (kassir tasdig'i), reyting/bonus va rahbarga signal boti.

server.py ichidan: agentplus.init(server_module, app). Hamma narsa shu faylda — server.py ga faqat kichik ulanishlar.
Qoidalar (Murat tasdiqlagan):
  * yig'ilgan pul mijoz qarzidan AVTOMATIK ayirilmaydi (faqat yoziladi, kassir tasdiqlaydi);
  * bonus va aksiya avtomatik hisoblanmaydi (bonusni rahbar qo'lda yozadi, aksiya faqat yorliq);
  * akt sverka telefondan yo'q.
"""
import asyncio
import json
import logging
import math
import os
import re
import sqlite3
import time
from datetime import datetime, timedelta

from aiohttp import web

log = logging.getLogger("agentplus")
S = None                      # server moduli (db, now, kv_get, tg, add_note ... shu orqali)

PS_ITEMS = ["Mahsulotlarimiz polkada bor", "Narx yorlig'i qo'yilgan", "Polka/muzlatkich toza", "Aksiya plakati ilingan", "Yangi mahsulot qo'yilgan"]
RES_MIN = 30                  # tovar band qilish muddati (daqiqa)


# ---------------------------------------------------------------- yordamchilar
def db():
    return S.db


def now():
    return S.now()


def tz():                                     # Toshkent vaqti
    return datetime.utcnow() + timedelta(hours=5)


def day_start(d=None) -> int:
    d = d or tz()
    return int((datetime(d.year, d.month, d.day) - timedelta(hours=5)).timestamp())


def month_key(d=None) -> str:
    return (d or tz()).strftime("%Y-%m")


def month_start(mk: str) -> int:
    y, m = map(int, mk.split("-"))
    return int((datetime(y, m, 1) - timedelta(hours=5)).timestamp())


def month_end(mk: str) -> int:
    y, m = map(int, mk.split("-"))
    y2, m2 = (y + 1, 1) if m == 12 else (y, m + 1)
    return month_start(f"{y2:04d}-{m2:02d}")


def cfg(k, default):
    v = S.kv_get("ap:" + k)
    if v is None or v == "":
        return default
    try:
        return type(default)(v)
    except Exception:
        return default


def jerr(msg, status=400, **extra):
    return web.json_response({"error": msg, **extra}, status=status)


def num(v, d=0.0):
    try:
        x = float(str(v).replace(" ", "").replace(",", "."))
        return x if math.isfinite(x) else d
    except Exception:
        return d


def dist_m(lat1, lon1, lat2, lon2) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def who(request, allow_admin_query=True):
    """Kimning ma'lumoti: agent — o'zi; admin — ?agent= (bo'lmasa '')."""
    if request["role"] == "agent":
        return request["agent"]
    if request["role"] == "admin" and allow_admin_query:
        return request.query.get("agent", "").strip()
    return ""


def need_agent(request):
    ag = who(request)
    if not ag:
        raise web.HTTPForbidden(text=json.dumps({"error": "Faqat agent uchun"}), content_type="application/json")
    return ag


def client_of(request, cid):
    c = db().execute("SELECT * FROM clients WHERE id=?", (cid,)).fetchone()
    if not c:
        raise web.HTTPNotFound(text=json.dumps({"error": "Mijoz topilmadi"}), content_type="application/json")
    if not request["admin"] and c["agent"] != request["agent"]:
        raise web.HTTPForbidden(text=json.dumps({"error": "Bu mijoz sizning bazangizda emas"}), content_type="application/json")
    return c


def agent_uids(agent):
    return [r["tg_id"] for r in db().execute("SELECT tg_id FROM access WHERE agent=?", (agent,))]


def admin_uids():
    ids = set(S.ADMIN_IDS)
    ids |= {r["tg_id"] for r in db().execute("SELECT tg_id FROM access WHERE agent=?", (S.ADMIN_ROLE,))}
    return sorted(ids)


def is_admin_uid(uid) -> bool:
    return uid in admin_uids()


def agents_all():
    return S.ret_agents()


# ---------------------------------------------------------------- jadval
def schema():
    db().executescript("""
    CREATE TABLE IF NOT EXISTS ap_plan(agent TEXT, month TEXT, amount REAL, PRIMARY KEY(agent, month));
    CREATE TABLE IF NOT EXISTS ap_bonus(agent TEXT, month TEXT, amount REAL, note TEXT DEFAULT '', PRIMARY KEY(agent, month));
    CREATE TABLE IF NOT EXISTS ap_route(agent TEXT, date TEXT, ids TEXT, PRIMARY KEY(agent, date));
    CREATE TABLE IF NOT EXISTS ap_visits(id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER, agent TEXT, client_id INTEGER,
      client_name TEXT, lat REAL, lon REAL, acc REAL, dist REAL, first_loc INTEGER DEFAULT 0, opened INTEGER, closed INTEGER DEFAULT 0,
      result TEXT DEFAULT '', reason TEXT DEFAULT '', photos TEXT DEFAULT '[]', ps TEXT DEFAULT '{}', score INTEGER DEFAULT -1,
      note TEXT DEFAULT '', order_id INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS idx_apv ON ap_visits(agent, opened);
    CREATE TABLE IF NOT EXISTS ap_fake(id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER, agent TEXT, client_id INTEGER, client_name TEXT,
      lat REAL, lon REAL, dist REAL, created INTEGER);
    CREATE TABLE IF NOT EXISTS ap_promises(id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER, agent TEXT, client_id INTEGER, client_name TEXT,
      amount REAL, due TEXT, note TEXT DEFAULT '', created INTEGER, status TEXT DEFAULT 'open', closed INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS ap_cash(id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER, agent TEXT, client_id INTEGER, client_name TEXT,
      amount REAL, note TEXT DEFAULT '', created INTEGER, handover_id INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS ap_handover(id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER, agent TEXT, amount REAL, n INTEGER,
      created INTEGER, status TEXT DEFAULT 'pending', cashier TEXT DEFAULT '', decided INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS ap_expiry(id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER, agent TEXT, client_id INTEGER, client_name TEXT,
      product TEXT, qty REAL, unit TEXT DEFAULT '', exp_date TEXT, created INTEGER, done INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS ap_comp(id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER, agent TEXT, client_id INTEGER, client_name TEXT,
      product TEXT, our_price REAL, comp_name TEXT, comp_price REAL, photos TEXT DEFAULT '[]', created INTEGER);
    CREATE TABLE IF NOT EXISTS ap_promo(pid TEXT PRIMARY KEY, label TEXT, until TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS ap_reserve(uid INTEGER, pid TEXT, qty REAL, until INTEGER, PRIMARY KEY(uid, pid));
    CREATE TABLE IF NOT EXISTS ap_override(id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER, agent TEXT, client_id INTEGER, client_name TEXT,
      amount REAL, debt REAL, lim REAL, age INTEGER DEFAULT 0, why TEXT DEFAULT '', created INTEGER, status TEXT DEFAULT 'pending',
      decided_by TEXT DEFAULT '', decided INTEGER DEFAULT 0, used INTEGER DEFAULT 0);
    """)
    for sql in ("ALTER TABLE clients ADD COLUMN lat REAL", "ALTER TABLE clients ADD COLUMN lon REAL",
                "ALTER TABLE clients ADD COLUMN credit_limit REAL"):
        try:
            db().execute(sql)
        except Exception:
            pass
    db().commit()


# ---------------------------------------------------------------- signal (rahbarga)
def sig_target():
    """Signal guruhi: SIGNAL_CHAT (env) yoki guruhda admin yozgan /signal. Yo'q bo'lsa — adminlarga shaxsiy."""
    chat = os.getenv("SIGNAL_CHAT", "").strip() or (S.kv_get("ap:sig_chat") or "")
    topic = os.getenv("SIGNAL_TOPIC", "").strip() or (S.kv_get("ap:sig_topic") or "")
    return chat, topic


async def signal(text, buttons=None):
    chat, topic = sig_target()
    kb = {"inline_keyboard": buttons} if buttons else None
    targets = []
    if chat:
        p = {"chat_id": chat, "text": text}
        if topic:
            p["message_thread_id"] = int(topic)
        targets.append(p)
    else:
        targets = [{"chat_id": u, "text": text} for u in S.ADMIN_IDS]
    for p in targets:
        if kb:
            p["reply_markup"] = kb
        try:
            await S.tg("sendMessage", **p)
        except Exception as e:
            log.warning("signal: %s", e)


def signal_bg(text, buttons=None):
    try:
        asyncio.get_running_loop().create_task(signal(text, buttons))
    except RuntimeError:
        pass


# ---------------------------------------------------------------- qarz: muddati (taxminiy) va limit
def debt_age(client) -> dict:
    """Qarz qancha kundan beri: qarzni yopadigan eng eski zakaslar (oxiridan boshlab yig'iladi). Taxminiy."""
    bal = client["balance"]
    if bal is None or bal >= 0:
        return {"debt": 0, "age": 0, "known": bal is not None}
    debt, acc, oldest = -bal, 0.0, 0
    for o in db().execute("SELECT total, created FROM orders WHERE client_id=? ORDER BY created DESC LIMIT 200", (client["id"],)):
        acc += o["total"] or 0
        oldest = o["created"]
        if acc >= debt - 1:
            break
    age = int((now() - oldest) / 86400) if oldest else -1           # -1: ilovada zakas tarixi yo'q (noma'lum)
    return {"debt": debt, "age": age, "known": True}


def age_level(age) -> str:
    if age is None or age < 0:
        return "unk"
    return "g" if age < 7 else "y" if age < 15 else "o" if age <= 30 else "r"


def client_limit(client) -> float:
    try:
        lim = client["credit_limit"]
    except (IndexError, KeyError):
        lim = None
    return float(lim) if lim not in (None, "") else cfg("limit_default", 0.0)


def order_check(request, client, total, body):
    """h_order_create ichidan: qarz limiti yoki muddati oshgan bo'lsa zakasni to'xtatadi (rahbar ruxsati bilan o'tadi)."""
    if request["admin"]:
        return None
    lim, maxd = client_limit(client), cfg("max_days", 0)
    a = debt_age(client)
    over_lim = lim > 0 and a["debt"] + total > lim
    over_age = maxd > 0 and a["age"] > maxd and a["debt"] > 0
    if not (over_lim or over_age):
        return None
    oid = int(num(body.get("override_id"), 0))
    if oid:
        r = db().execute("SELECT * FROM ap_override WHERE id=? AND uid=? AND client_id=? AND status='ok' AND used=0", (oid, request["uid"], client["id"])).fetchone()
        if r and total <= (r["amount"] or 0) * 1.05 + 1:
            db().execute("UPDATE ap_override SET used=? WHERE id=?", (now(), oid))
            db().commit()
            return None
    why = "limit" if over_lim else "age"
    return web.json_response({"error": "Qarz limiti oshgan" if over_lim else f"Qarz {a['age']} kundan beri to'lanmagan",
                              "code": "limit", "why": why, "debt": a["debt"], "limit": lim, "age": a["age"], "max_days": maxd,
                              "total": total, "client_id": client["id"], "client_name": client["name"]}, status=409)


def order_done(request, order):
    """Zakas yozilgach: ochiq vizitga bog'lash, band qilingan tovarlarni bo'shatish."""
    try:
        v = db().execute("SELECT id FROM ap_visits WHERE uid=? AND client_id=? AND opened>? ORDER BY id DESC LIMIT 1",
                         (request["uid"], order["client_id"], day_start())).fetchone()
        if v:
            db().execute("UPDATE ap_visits SET order_id=?, result=CASE WHEN closed=0 THEN 'order' ELSE result END WHERE id=?", (order["id"], v["id"]))
        db().execute("DELETE FROM ap_reserve WHERE uid=?", (request["uid"],))
        db().commit()
    except Exception as e:
        log.warning("order_done: %s", e)


# ---------------------------------------------------------------- tovar band qilish
def reserved_map(except_uid=None) -> dict:
    out = {}
    for r in db().execute("SELECT pid, SUM(qty) q FROM ap_reserve WHERE until>? AND uid!=? GROUP BY pid", (now(), except_uid or 0)):
        out[r["pid"]] = r["q"] or 0
    return out


def apply_reserved(items, uid):
    rm = reserved_map(uid)
    if not rm:
        return items
    out = []
    for p in items:
        q = rm.get(str(p.get("id")))
        if q and p.get("stock") is not None:
            p = {**p, "stock": round(max(0.0, p["stock"] - q), 3), "reserved": q}
        out.append(p)
    return out


async def h_reserve(request):
    b = await request.json()
    pid, qty = str(b.get("pid", ""))[:64], num(b.get("qty"))
    if not pid:
        return jerr("pid")
    if qty <= 0:
        db().execute("DELETE FROM ap_reserve WHERE uid=? AND pid=?", (request["uid"], pid))
    else:
        db().execute("INSERT OR REPLACE INTO ap_reserve(uid,pid,qty,until) VALUES(?,?,?,?)", (request["uid"], pid, min(qty, 100000), now() + RES_MIN * 60))
    db().execute("DELETE FROM ap_reserve WHERE until<?", (now(),))
    db().commit()
    return web.json_response({"ok": True, "until": now() + RES_MIN * 60})


async def h_reserve_clear(request):
    db().execute("DELETE FROM ap_reserve WHERE uid=?", (request["uid"],))
    db().commit()
    return web.json_response({"ok": True})


# ---------------------------------------------------------------- plan / KPI / reyting
def plan_fact(agent, mk) -> float:
    m0, m1 = month_start(mk), month_end(mk)
    base, t0 = 0.0, m0
    if mk == month_key():
        try:
            st = json.loads(S.kv_get("astats:" + agent) or "{}")
        except Exception:
            st = {}
        if st.get("t") and int(st["t"]) >= m0:                  # Jarvis (Sales Doctor) shu oy savdosi + undan keyingi ilova zakaslari
            base = sum(num(c.get("sum")) for c in st.get("month") or [] if isinstance(c, dict))
            t0 = int(st["t"])
    r = db().execute("SELECT COALESCE(SUM(total),0) s FROM orders WHERE created>? AND created<? AND status!='cancelled' "
                     "AND client_id IN (SELECT id FROM clients WHERE agent=?)", (t0, m1, agent)).fetchone()
    return base + (r["s"] or 0)


def kpi(agent, mk) -> dict:
    try:
        return _kpi(agent, mk)
    except sqlite3.OperationalError:
        raise
    except Exception as e:                       # bitta agentning g'alati ma'lumoti butun sahifani buzmasin
        log.exception("kpi %s: %s", agent, e)
        return {"agent": agent, "plan": 0, "fact": 0, "plan_pct": None, "clients": 0, "akb": 0, "akb_pct": 0, "visits": 0,
                "with_order": 0, "strike": 0, "ps": None, "points": 0, "bonus": None, "bonus_note": "", "error": True}


def _kpi(agent, mk) -> dict:
    m0, m1 = month_start(mk), month_end(mk)
    n_cl = db().execute("SELECT COUNT(*) c FROM clients WHERE agent=?", (agent,)).fetchone()["c"]
    akb = db().execute("SELECT COUNT(DISTINCT client_id) c FROM orders WHERE created>=? AND created<? AND status!='cancelled' "
                       "AND client_id IN (SELECT id FROM clients WHERE agent=?)", (m0, m1, agent)).fetchone()["c"]
    v = db().execute("SELECT COUNT(*) n, SUM(CASE WHEN order_id>0 OR result='order' THEN 1 ELSE 0 END) o, "
                     "AVG(CASE WHEN score>=0 THEN score END) ps FROM ap_visits WHERE agent=? AND opened>=? AND opened<?", (agent, m0, m1)).fetchone()
    plan = db().execute("SELECT amount FROM ap_plan WHERE agent=? AND month=?", (agent, mk)).fetchone()
    plan = plan["amount"] if plan else 0
    fact = plan_fact(agent, mk)
    visits, with_order = v["n"] or 0, v["o"] or 0
    d = {"agent": agent, "plan": plan, "fact": fact, "plan_pct": round(100 * fact / plan) if plan else None,
         "clients": n_cl, "akb": akb, "akb_pct": round(100 * akb / n_cl) if n_cl else 0,
         "visits": visits, "with_order": with_order, "strike": round(100 * with_order / visits) if visits else 0,
         "ps": round(v["ps"]) if v["ps"] is not None else None}
    # reyting ballari: plan 40, AKB 25, strike rate 20, Perfect Store 15
    pts = 40 * min(1.0, (fact / plan) if plan else 0) + 25 * min(1.0, d["akb_pct"] / 100) + 20 * min(1.0, d["strike"] / 100) + 15 * min(1.0, (d["ps"] or 0) / 100)
    d["points"] = round(pts)
    b = db().execute("SELECT amount, note FROM ap_bonus WHERE agent=? AND month=?", (agent, mk)).fetchone()
    d["bonus"], d["bonus_note"] = (b["amount"], b["note"]) if b else (None, "")
    return d


def month_elapsed(mk) -> float:
    if mk != month_key():
        return 1.0
    m0, m1 = month_start(mk), month_end(mk)
    return max(0.0, min(1.0, (now() - m0) / (m1 - m0)))


async def h_home(request):
    ag = need_agent(request)
    mk = month_key()
    k = kpi(ag, mk)
    today = tz().strftime("%Y-%m-%d")
    r = db().execute("SELECT ids FROM ap_route WHERE agent=? AND date=?", (ag, today)).fetchone()
    ids = json.loads(r["ids"]) if r else []
    done = {x["client_id"] for x in db().execute("SELECT client_id FROM ap_visits WHERE agent=? AND opened>=?", (ag, day_start()))}
    cash = db().execute("SELECT COALESCE(SUM(amount),0) s, COUNT(*) n FROM ap_cash WHERE agent=? AND handover_id=0", (ag,)).fetchone()
    prom_today = db().execute("SELECT COUNT(*) c FROM ap_promises WHERE agent=? AND status='open' AND due<=?", (ag, today)).fetchone()["c"]
    soon = (tz() + timedelta(days=7)).strftime("%Y-%m-%d")
    exp_n = db().execute("SELECT COUNT(*) c FROM ap_expiry WHERE agent=? AND done=0 AND exp_date<=?", (ag, soon)).fetchone()["c"]
    red = 0
    for c in db().execute("SELECT id, balance FROM clients WHERE agent=? AND balance<0", (ag,)).fetchall():
        if age_level(debt_age(c)["age"]) == "r":
            red += 1
    pend = db().execute("SELECT COUNT(*) c FROM ap_handover WHERE agent=? AND status='pending'", (ag,)).fetchone()["c"]
    return web.json_response({**k, "month": mk, "elapsed": round(100 * month_elapsed(mk)),
                              "route_total": len(ids), "route_done": len([i for i in ids if i in done]), "visits_today": len(done),
                              "cash": cash["s"], "cash_n": cash["n"], "handover_pending": pend,
                              "promises_due": prom_today, "expiry_soon": exp_n, "debt_red": red})


async def h_rating(request):
    if request["role"] not in ("agent", "admin"):
        return jerr("Faqat agent va rahbar uchun", 403)
    mk = request.query.get("month") or month_key()
    if not re.fullmatch(r"\d{4}-\d{2}", mk):
        mk = month_key()
    rows = []
    for ag in agents_all():
        if not db().execute("SELECT 1 FROM clients WHERE agent=? LIMIT 1", (ag,)).fetchone():
            continue
        rows.append(kpi(ag, mk))
    rows.sort(key=lambda x: -x["points"])
    for i, r in enumerate(rows):
        r["place"] = i + 1
    return web.json_response({"month": mk, "items": rows, "me": request["agent"] if request["role"] == "agent" else ""})


# ---------------------------------------------------------------- marshrut
async def h_route(request):
    ag = need_agent(request)
    date = request.query.get("date") or tz().strftime("%Y-%m-%d")
    if request.method == "POST":
        b = await request.json()
        date = str(b.get("date") or date)[:10]
        ids = [int(x) for x in (b.get("ids") or []) if str(x).isdigit()][:80]
        ok = {r["id"] for r in db().execute(f"SELECT id FROM clients WHERE agent=? AND id IN ({','.join('?' * len(ids)) or 'NULL'})", (ag, *ids))}
        ids = [i for i in ids if i in ok]
        db().execute("INSERT OR REPLACE INTO ap_route(agent,date,ids) VALUES(?,?,?)", (ag, date, json.dumps(ids)))
        db().commit()
    r = db().execute("SELECT ids FROM ap_route WHERE agent=? AND date=?", (ag, date)).fetchone()
    ids = json.loads(r["ids"]) if r else []
    d0 = int((datetime.strptime(date, "%Y-%m-%d") - timedelta(hours=5)).timestamp()) if re.fullmatch(r"\d{4}-\d{2}-\d{2}", date) else day_start()
    vis = {}
    for v in db().execute("SELECT * FROM ap_visits WHERE agent=? AND opened>=? AND opened<?", (ag, d0, d0 + 86400)):
        vis[v["client_id"]] = {"id": v["id"], "result": v["result"], "closed": v["closed"], "order_id": v["order_id"], "score": v["score"]}
    items = []
    for cid in ids:
        c = db().execute("SELECT id,name,phone,region,address,lat,lon,balance FROM clients WHERE id=?", (cid,)).fetchone()
        if c:
            items.append({**dict(c), "visit": vis.get(cid)})
    return web.json_response({"date": date, "items": items})


async def h_route_suggest(request):
    """Marshrutga taklif: uzoq vaqt zakas bermagan mijozlar (avval eng eskisi)."""
    ag = need_agent(request)
    rows = db().execute("SELECT c.id, c.name, c.region, c.lat, c.lon, c.balance, MAX(o.created) last FROM clients c "
                        "LEFT JOIN orders o ON o.client_id=c.id WHERE c.agent=? GROUP BY c.id ORDER BY COALESCE(last,0) ASC, c.name LIMIT 40", (ag,)).fetchall()
    return web.json_response({"items": [dict(r) for r in rows]})


# ---------------------------------------------------------------- vizit (GPS + geofence + foto + Perfect Store)
async def h_visit_open(request):
    if request["role"] != "agent":
        return jerr("Vizit faqat agent uchun", 403)
    b = await request.json()
    c = client_of(request, int(num(b.get("client_id"))))
    lat, lon, acc = num(b.get("lat"), None), num(b.get("lon"), None), num(b.get("acc"), 0)
    if lat is None or lon is None or not (-90 <= lat <= 90 and -180 <= lon <= 180) or (lat == 0 and lon == 0):
        return jerr("Joylashuv (GPS) aniqlanmadi. Telefonda GPS'ni yoqing", code="nogps")
    radius = cfg("radius", 150.0)
    first, dist = 0, None
    if c["lat"] is not None and c["lon"] is not None:
        dist = dist_m(lat, lon, c["lat"], c["lon"])
        if dist > radius + min(acc or 0, 100):
            db().execute("INSERT INTO ap_fake(uid,agent,client_id,client_name,lat,lon,dist,created) VALUES(?,?,?,?,?,?,?,?)",
                         (request["uid"], c["agent"], c["id"], c["name"], lat, lon, dist, now()))
            db().commit()
            signal_bg(f"⚠️ Soxta vizit urinishi\n🧑‍💼 {c['agent']}\n🏪 {c['name']}\n📍 Do'kondan {round(dist)} m uzoqda (ruxsat {round(radius)} m)")
            return jerr(f"Siz do'kondan {round(dist)} m uzoqdasiz. Vizit faqat do'kon yonida ochiladi", code="far", dist=round(dist), radius=radius)
    else:                                       # birinchi vizit: do'kon joylashuvi shu yerda saqlanadi
        db().execute("UPDATE clients SET lat=?, lon=? WHERE id=?", (lat, lon, c["id"]))
        first = 1
    old = db().execute("SELECT * FROM ap_visits WHERE uid=? AND client_id=? AND opened>=? AND closed=0 ORDER BY id DESC LIMIT 1",
                       (request["uid"], c["id"], day_start())).fetchone()
    if old:
        db().commit()
        return web.json_response({"ok": True, "visit": dict(old), "first_loc": first})
    cur = db().execute("INSERT INTO ap_visits(uid,agent,client_id,client_name,lat,lon,acc,dist,first_loc,opened) VALUES(?,?,?,?,?,?,?,?,?,?)",
                       (request["uid"], c["agent"], c["id"], c["name"], lat, lon, acc, dist, first, now()))
    db().commit()
    v = db().execute("SELECT * FROM ap_visits WHERE id=?", (cur.lastrowid,)).fetchone()
    return web.json_response({"ok": True, "visit": dict(v), "first_loc": first, "ps_items": PS_ITEMS})


async def h_visit_close(request):
    vid = int(request.match_info["id"])
    v = db().execute("SELECT * FROM ap_visits WHERE id=?", (vid,)).fetchone()
    if not v or (v["uid"] != request["uid"] and not request["admin"]):
        return jerr("Vizit topilmadi", 404)
    b = await request.json()
    result = b.get("result") if b.get("result") in ("order", "noorder", "closed") else ("order" if v["order_id"] else "noorder")
    try:
        photos = await S.save_photos(b.get("photos"), limit=4)
    except ValueError as e:
        return jerr(str(e))
    ps = b.get("ps") if isinstance(b.get("ps"), dict) else {}
    ps = {k: bool(ps.get(k)) for k in PS_ITEMS}
    score = round(100 * sum(ps.values()) / len(PS_ITEMS)) if any(k in (b.get("ps") or {}) for k in PS_ITEMS) else -1
    old_ph = json.loads(v["photos"] or "[]")
    db().execute("UPDATE ap_visits SET closed=?, result=?, reason=?, photos=?, ps=?, score=?, note=? WHERE id=?",
                 (now(), result, str(b.get("reason", ""))[:200], json.dumps(old_ph + photos), json.dumps(ps, ensure_ascii=False), score,
                  str(b.get("note", ""))[:300], vid))
    db().commit()
    return web.json_response({"ok": True, "score": score})


async def h_visits(request):
    ag = need_agent(request)
    d0 = day_start() if request.query.get("day") != "month" else month_start(month_key())
    rows = db().execute("SELECT * FROM ap_visits WHERE agent=? AND opened>=? ORDER BY id DESC LIMIT 200", (ag, d0)).fetchall()
    return web.json_response({"items": [dict(r) for r in rows], "ps_items": PS_ITEMS})


# ---------------------------------------------------------------- mijoz kartasi
async def h_client_card(request):
    c = client_of(request, int(request.match_info["id"]))
    orders = [S.row_order(o) for o in db().execute("SELECT * FROM orders WHERE client_id=? ORDER BY id DESC LIMIT 5", (c["id"],))]
    visits = [dict(v) for v in db().execute("SELECT id,opened,result,score,order_id FROM ap_visits WHERE client_id=? ORDER BY id DESC LIMIT 5", (c["id"],))]
    prom = [dict(p) for p in db().execute("SELECT * FROM ap_promises WHERE client_id=? AND status='open' ORDER BY due", (c["id"],))]
    a = debt_age(c)
    d = {k: c[k] for k in c.keys() if k not in ("search",)}
    return web.json_response({"client": d, "orders": orders, "visits": visits, "promises": prom,
                              "debt": a["debt"], "age": a["age"], "level": age_level(a["age"]) if a["debt"] else "",
                              "limit": client_limit(c), "max_days": cfg("max_days", 0)})


async def h_client_loc(request):
    c = client_of(request, int(request.match_info["id"]))
    b = await request.json()
    if b.get("reset"):
        if not request["admin"]:
            return jerr("Faqat rahbar joylashuvni o'chira oladi", 403)
        db().execute("UPDATE clients SET lat=NULL, lon=NULL WHERE id=?", (c["id"],))
    else:
        if c["lat"] is not None and not request["admin"]:
            return jerr("Do'kon joylashuvi allaqachon saqlangan. O'zgartirish uchun rahbarga ayting", 403)
        lat, lon = num(b.get("lat"), None), num(b.get("lon"), None)
        if lat is None or lon is None:
            return jerr("Joylashuv aniqlanmadi")
        db().execute("UPDATE clients SET lat=?, lon=? WHERE id=?", (lat, lon, c["id"]))
    db().commit()
    return web.json_response({"ok": True})


async def h_client_limit(request):
    S.need_admin(request)
    cid = int(request.match_info["id"])
    b = await request.json()
    v = b.get("limit")
    db().execute("UPDATE clients SET credit_limit=? WHERE id=?", (None if v in (None, "") else max(0.0, num(v)), cid))
    db().commit()
    return web.json_response({"ok": True})


async def h_debt_ages(request):
    """Balanslar ro'yxati uchun: qarz muddati rangi (taxminiy)."""
    ag = need_agent(request)
    out = {}
    for c in db().execute("SELECT id, balance FROM clients WHERE agent=? AND balance<0", (ag,)).fetchall():
        a = debt_age(c)
        out[c["id"]] = {"age": a["age"], "level": age_level(a["age"])}
    return web.json_response({"items": out})


# ---------------------------------------------------------------- tavsiya zakas va aksiya
async def h_suggest(request):
    c = client_of(request, int(num(request.query.get("client_id"))))
    cnt, last = {}, {}
    for o in db().execute("SELECT items, created FROM orders WHERE client_id=? AND created>? ORDER BY id DESC LIMIT 30", (c["id"], now() - 90 * 86400)):
        for it in json.loads(o["items"] or "[]"):
            k = str(it.get("id"))
            cnt[k] = cnt.get(k, 0) + 1
            last.setdefault(k, {"qty": it.get("qty"), "t": o["created"]})
    items = sorted(cnt.items(), key=lambda x: -x[1])[:12]
    return web.json_response({"items": [{"id": k, "times": n, "qty": last[k]["qty"], "t": last[k]["t"]} for k, n in items]})


async def h_promos(request):
    today = tz().strftime("%Y-%m-%d")
    if request.method == "POST":
        S.need_admin(request)
        b = await request.json()
        pid = str(b.get("pid", ""))[:64]
        if not pid:
            return jerr("Mahsulotni tanlang")
        lab = str(b.get("label", "")).strip()[:40]
        if not lab:
            db().execute("DELETE FROM ap_promo WHERE pid=?", (pid,))
        else:
            db().execute("INSERT OR REPLACE INTO ap_promo(pid,label,until) VALUES(?,?,?)", (pid, lab, str(b.get("until", ""))[:10]))
        db().commit()
    rows = db().execute("SELECT * FROM ap_promo WHERE until='' OR until>=?", (today,)).fetchall()
    return web.json_response({"items": {r["pid"]: {"label": r["label"], "until": r["until"]} for r in rows}})


# ---------------------------------------------------------------- limit oshganda rahbar ruxsati
async def h_override(request):
    if request.method == "GET":
        if request["admin"]:
            rows = db().execute("SELECT * FROM ap_override ORDER BY id DESC LIMIT 60").fetchall()
        else:
            rows = db().execute("SELECT * FROM ap_override WHERE uid=? ORDER BY id DESC LIMIT 20", (request["uid"],)).fetchall()
        return web.json_response({"items": [dict(r) for r in rows]})
    b = await request.json()
    c = client_of(request, int(num(b.get("client_id"))))
    amount = max(0.0, num(b.get("amount")))
    a = debt_age(c)
    old = db().execute("SELECT id FROM ap_override WHERE uid=? AND client_id=? AND status='pending' AND created>?", (request["uid"], c["id"], now() - 3600)).fetchone()
    if old:
        return web.json_response({"ok": True, "id": old["id"], "again": True})
    cur = db().execute("INSERT INTO ap_override(uid,agent,client_id,client_name,amount,debt,lim,age,why,created) VALUES(?,?,?,?,?,?,?,?,?,?)",
                       (request["uid"], c["agent"], c["id"], c["name"], amount, a["debt"], client_limit(c), a["age"], str(b.get("why", ""))[:200], now()))
    db().commit()
    oid = cur.lastrowid
    lim = client_limit(c)
    txt = (f"🛑 Limitdan oshgan zakas — ruxsat so'ralmoqda\n🧑‍💼 {c['agent']}\n🏪 {c['name']}\n"
           f"💳 Qarz: {S.money(a['debt'])} so'm" + (f" (limit {S.money(lim)})" if lim else "") +
           (f"\n⏳ Eng eski qarz: ~{a['age']} kun" if a["age"] > 0 else "") + f"\n🛒 Yangi zakas: {S.money(amount)} so'm" +
           (f"\n💬 {b.get('why')}" if b.get("why") else ""))
    signal_bg(txt, [[{"text": "✅ Ruxsat", "callback_data": f"ap:ov:ok:{oid}"}, {"text": "❌ Rad", "callback_data": f"ap:ov:no:{oid}"}]])
    S.add_note([u for u in admin_uids() if u != request["uid"]], "info", f"Limit: ruxsat so'ralmoqda · {c['name']}", f"{c['agent']} · {S.money(amount)} so'm", push=False)
    return web.json_response({"ok": True, "id": oid})


async def h_override_get(request):
    r = db().execute("SELECT * FROM ap_override WHERE id=?", (int(request.match_info["id"]),)).fetchone()
    if not r or (r["uid"] != request["uid"] and not request["admin"]):
        return jerr("Topilmadi", 404)
    return web.json_response({"item": dict(r)})


def decide_override(oid, ok, by):
    r = db().execute("SELECT * FROM ap_override WHERE id=?", (oid,)).fetchone()
    if not r or r["status"] != "pending":
        return r, False
    db().execute("UPDATE ap_override SET status=?, decided_by=?, decided=? WHERE id=?", ("ok" if ok else "no", by, now(), oid))
    db().commit()
    S.add_note([r["uid"]], "info", ("✅ Rahbar ruxsat berdi" if ok else "❌ Rahbar rad etdi") + f" · {r['client_name']}",
               f"{S.money(r['amount'])} so'mlik zakas" + (" — endi yuborishingiz mumkin" if ok else ""))
    return db().execute("SELECT * FROM ap_override WHERE id=?", (oid,)).fetchone(), True


async def h_override_decide(request):
    S.need_admin(request)
    b = await request.json()
    r, changed = decide_override(int(request.match_info["id"]), bool(b.get("ok")), request["uname"])
    if not r:
        return jerr("Topilmadi", 404)
    return web.json_response({"ok": True, "item": dict(r), "changed": changed})


# ---------------------------------------------------------------- srok nazorati va raqobatchi narxi
async def h_expiry(request):
    if request.method == "POST":
        if request["role"] != "agent":
            return jerr("Faqat agent uchun", 403)
        b = await request.json()
        c = client_of(request, int(num(b.get("client_id"))))
        prod, exp = str(b.get("product", "")).strip()[:120], str(b.get("exp_date", ""))[:10]
        if not prod or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", exp):
            return jerr("Mahsulot va muddat sanasini kiriting")
        db().execute("INSERT INTO ap_expiry(uid,agent,client_id,client_name,product,qty,unit,exp_date,created) VALUES(?,?,?,?,?,?,?,?,?)",
                     (request["uid"], c["agent"], c["id"], c["name"], prod, num(b.get("qty")), str(b.get("unit", ""))[:8], exp, now()))
        db().commit()
        days = (datetime.strptime(exp, "%Y-%m-%d") - tz().replace(hour=0, minute=0, second=0, microsecond=0)).days
        if days <= 3:
            signal_bg(f"⏰ Muddati yaqin mahsulot\n🧑‍💼 {c['agent']}\n🏪 {c['name']}\n📦 {prod} · {num(b.get('qty')):g} {b.get('unit') or ''}\n📅 {exp} ({'o`tgan' if days < 0 else str(days) + ' kun qoldi'})")
        return web.json_response({"ok": True})
    ag = who(request)
    sql, args = "SELECT * FROM ap_expiry WHERE done=0", []
    if ag:
        sql += " AND agent=?"
        args.append(ag)
    elif not request["admin"]:
        return jerr("Faqat agent uchun", 403)
    rows = db().execute(sql + " ORDER BY exp_date LIMIT 200", args).fetchall()
    return web.json_response({"items": [dict(r) for r in rows]})


async def h_expiry_done(request):
    r = db().execute("SELECT * FROM ap_expiry WHERE id=?", (int(request.match_info["id"]),)).fetchone()
    if not r or (r["uid"] != request["uid"] and not request["admin"]):
        return jerr("Topilmadi", 404)
    db().execute("UPDATE ap_expiry SET done=? WHERE id=?", (now(), r["id"]))
    db().commit()
    return web.json_response({"ok": True})


async def h_comp(request):
    if request.method == "POST":
        if request["role"] != "agent":
            return jerr("Faqat agent uchun", 403)
        b = await request.json()
        c = client_of(request, int(num(b.get("client_id"))))
        prod, cn = str(b.get("product", "")).strip()[:120], str(b.get("comp_name", "")).strip()[:80]
        if not prod or not cn or num(b.get("comp_price")) <= 0:
            return jerr("Mahsulot, raqobatchi va uning narxini kiriting")
        try:
            photos = await S.save_photos(b.get("photos"), limit=2)
        except ValueError as e:
            return jerr(str(e))
        db().execute("INSERT INTO ap_comp(uid,agent,client_id,client_name,product,our_price,comp_name,comp_price,photos,created) VALUES(?,?,?,?,?,?,?,?,?,?)",
                     (request["uid"], c["agent"], c["id"], c["name"], prod, num(b.get("our_price")), cn, num(b.get("comp_price")), json.dumps(photos), now()))
        db().commit()
        return web.json_response({"ok": True})
    ag = who(request)
    sql, args = "SELECT * FROM ap_comp WHERE created>?", [now() - 60 * 86400]
    if ag:
        sql += " AND agent=?"
        args.append(ag)
    elif not request["admin"]:
        return jerr("Faqat agent uchun", 403)
    rows = db().execute(sql + " ORDER BY id DESC LIMIT 200", args).fetchall()
    return web.json_response({"items": [dict(r) for r in rows]})


# ---------------------------------------------------------------- to'lov va'dasi, yig'ilgan pul, kassaga topshirish
def promise_refresh():
    today = tz().strftime("%Y-%m-%d")
    db().execute("UPDATE ap_promises SET status='broken' WHERE status='open' AND due<?", (today,))
    db().commit()


async def h_promises(request):
    if request.method == "POST":
        if request["role"] != "agent":
            return jerr("Faqat agent uchun", 403)
        b = await request.json()
        c = client_of(request, int(num(b.get("client_id"))))
        amount, due = num(b.get("amount")), str(b.get("due", ""))[:10]
        if amount <= 0 or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", due):
            return jerr("Summa va sanani kiriting")
        db().execute("INSERT INTO ap_promises(uid,agent,client_id,client_name,amount,due,note,created) VALUES(?,?,?,?,?,?,?,?)",
                     (request["uid"], c["agent"], c["id"], c["name"], amount, due, str(b.get("note", ""))[:200], now()))
        db().commit()
        return web.json_response({"ok": True})
    promise_refresh()
    ag = who(request)
    sql, args = "SELECT * FROM ap_promises WHERE (status IN ('open','broken') OR closed>?)", [now() - 7 * 86400]
    if ag:
        sql += " AND agent=?"
        args.append(ag)
    elif not request["admin"]:
        return jerr("Faqat agent uchun", 403)
    rows = db().execute(sql + " ORDER BY CASE status WHEN 'broken' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, due LIMIT 200", args).fetchall()
    return web.json_response({"items": [dict(r) for r in rows], "today": tz().strftime("%Y-%m-%d")})


async def h_promise_set(request):
    r = db().execute("SELECT * FROM ap_promises WHERE id=?", (int(request.match_info["id"]),)).fetchone()
    if not r or (r["uid"] != request["uid"] and not request["admin"]):
        return jerr("Topilmadi", 404)
    st = (await request.json()).get("status")
    if st not in ("kept", "broken", "cancel"):
        return jerr("status")
    db().execute("UPDATE ap_promises SET status=?, closed=? WHERE id=?", (st, now(), r["id"]))
    db().commit()
    return web.json_response({"ok": True})


async def h_cash(request):
    """Agent mijozdan olgan pul. DIQQAT: mijoz balansiga tegmaydi (Murat: avtomatik ayirilmasin)."""
    if request.method == "POST":
        if request["role"] != "agent":
            return jerr("Faqat agent uchun", 403)
        b = await request.json()
        c = client_of(request, int(num(b.get("client_id"))))
        amount = num(b.get("amount"))
        if not (0 < amount < 10 ** 10):
            return jerr("Summani kiriting")
        db().execute("INSERT INTO ap_cash(uid,agent,client_id,client_name,amount,note,created) VALUES(?,?,?,?,?,?,?)",
                     (request["uid"], c["agent"], c["id"], c["name"], amount, str(b.get("note", ""))[:200], now()))
        if b.get("promise_id"):                     # va'dani bajarilgan deb belgilash (agent tanlasa)
            db().execute("UPDATE ap_promises SET status='kept', closed=? WHERE id=? AND client_id=? AND status IN ('open','broken')",
                         (now(), int(num(b.get("promise_id"))), c["id"]))
        db().commit()
        return web.json_response({"ok": True})
    ag = need_agent(request)
    rows = db().execute("SELECT * FROM ap_cash WHERE agent=? AND (handover_id=0 OR created>?) ORDER BY id DESC LIMIT 200", (ag, now() - 14 * 86400)).fetchall()
    hos = db().execute("SELECT * FROM ap_handover WHERE agent=? ORDER BY id DESC LIMIT 20", (ag,)).fetchall()
    return web.json_response({"items": [dict(r) for r in rows], "handovers": [dict(h) for h in hos],
                              "on_hand": sum(r["amount"] for r in rows if not r["handover_id"])})


async def h_handover(request):
    if request.method == "GET":
        ag = who(request)
        sql, args = "SELECT * FROM ap_handover WHERE 1=1", []
        if ag:
            sql += " AND agent=?"
            args.append(ag)
        elif not request["admin"]:
            return jerr("Faqat agent uchun", 403)
        rows = db().execute(sql + " ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, id DESC LIMIT 60", args).fetchall()
        out = []
        for h in rows:
            d = dict(h)
            d["cash"] = [dict(c) for c in db().execute("SELECT client_name, amount, created FROM ap_cash WHERE handover_id=?", (h["id"],))]
            out.append(d)
        return web.json_response({"items": out})
    if request["role"] != "agent":
        return jerr("Faqat agent uchun", 403)
    ag = request["agent"]
    rows = db().execute("SELECT id, amount, client_name FROM ap_cash WHERE agent=? AND uid=? AND handover_id=0", (ag, request["uid"])).fetchall()
    if not rows:
        return jerr("Topshiriladigan pul yo'q")
    total = sum(r["amount"] for r in rows)
    cur = db().execute("INSERT INTO ap_handover(uid,agent,amount,n,created) VALUES(?,?,?,?,?)", (request["uid"], ag, total, len(rows), now()))
    hid = cur.lastrowid
    db().execute(f"UPDATE ap_cash SET handover_id=? WHERE id IN ({','.join('?' * len(rows))})", (hid, *[r["id"] for r in rows]))
    db().commit()
    lines = "\n".join(f"• {r['client_name']}: {S.money(r['amount'])}" for r in rows[:15]) + (f"\n… yana {len(rows) - 15} ta" if len(rows) > 15 else "")
    signal_bg(f"💵 Pul topshirildi — kassir tasdig'i kerak\n🧑‍💼 {ag}\n💰 {S.money(total)} so'm ({len(rows)} ta mijoz)\n{lines}",
              [[{"text": "✅ Qabul qildim", "callback_data": f"ap:ho:ok:{hid}"}, {"text": "❌ Mos emas", "callback_data": f"ap:ho:no:{hid}"}]])
    S.add_note([u for u in admin_uids() if u != request["uid"]], "info", f"Pul topshirildi · {ag}", f"{S.money(total)} so'm — tasdiqlang", push=False)
    return web.json_response({"ok": True, "id": hid, "amount": total})


def decide_handover(hid, ok, by):
    h = db().execute("SELECT * FROM ap_handover WHERE id=?", (hid,)).fetchone()
    if not h or h["status"] != "pending":
        return h, False
    db().execute("UPDATE ap_handover SET status=?, cashier=?, decided=? WHERE id=?", ("ok" if ok else "no", by, now(), hid))
    if not ok:                                   # rad etilsa pul yana agent qo'lida hisoblanadi
        db().execute("UPDATE ap_cash SET handover_id=0 WHERE handover_id=?", (hid,))
    db().commit()
    S.add_note([h["uid"]], "info", ("✅ Kassir pulni qabul qildi" if ok else "❌ Kassir: summa mos emas") + f" · {S.money(h['amount'])} so'm",
               "" if ok else "Pul yana sizda hisoblanadi. Kassir bilan gaplashing")
    return db().execute("SELECT * FROM ap_handover WHERE id=?", (hid,)).fetchone(), True


async def h_handover_decide(request):
    S.need_admin(request)
    b = await request.json()
    h, changed = decide_handover(int(request.match_info["id"]), bool(b.get("ok")), request["uname"])
    if not h:
        return jerr("Topilmadi", 404)
    return web.json_response({"ok": True, "item": dict(h), "changed": changed})


# ---------------------------------------------------------------- rahbar: sozlamalar, plan, bonus
async def h_admin(request):
    S.need_admin(request)
    mk = request.query.get("month") or month_key()
    if request.method == "POST":
        b = await request.json()
        for k in ("radius", "limit_default", "max_days"):
            if k in b:
                S.kv_set("ap:" + k, str(max(0.0, num(b[k]))))
        for p in b.get("plans") or []:
            if p.get("agent"):
                db().execute("INSERT OR REPLACE INTO ap_plan(agent,month,amount) VALUES(?,?,?)", (str(p["agent"]), str(p.get("month") or mk), max(0.0, num(p.get("amount")))))
        for p in b.get("bonus") or []:
            if p.get("agent"):
                if p.get("amount") in (None, ""):
                    db().execute("DELETE FROM ap_bonus WHERE agent=? AND month=?", (str(p["agent"]), str(p.get("month") or mk)))
                else:
                    db().execute("INSERT OR REPLACE INTO ap_bonus(agent,month,amount,note) VALUES(?,?,?,?)",
                                 (str(p["agent"]), str(p.get("month") or mk), max(0.0, num(p.get("amount"))), str(p.get("note", ""))[:120]))
        db().commit()
    chat, topic = sig_target()
    agents = [a for a in agents_all() if db().execute("SELECT 1 FROM clients WHERE agent=? LIMIT 1", (a,)).fetchone()]
    fake = [dict(r) for r in db().execute("SELECT * FROM ap_fake ORDER BY id DESC LIMIT 30")]
    return web.json_response({"month": mk, "radius": cfg("radius", 150.0), "limit_default": cfg("limit_default", 0.0), "max_days": cfg("max_days", 0.0),
                              "signal": "group" if chat else "private", "agents": [kpi(a, mk) for a in agents], "fake": fake})


async def h_admin_clients(request):
    """Rahbar: mijozlar limiti va joylashuvi (qidiruv bilan)."""
    S.need_admin(request)
    q = request.query.get("q", "").strip()
    sql, args = "SELECT id,name,agent,region,balance,credit_limit,lat,lon FROM clients WHERE 1=1", []
    for w in q.split():
        sql += " AND (search LIKE ? OR search LIKE ?)"
        args += [f"%{w.lower()}%", f"%{S.translit(w)}%"]
    ag = request.query.get("agent", "").strip()
    if ag:
        sql += " AND agent=?"
        args.append(ag)
    rows = db().execute(sql + " ORDER BY COALESCE(balance,0), name LIMIT 60", args).fetchall()
    return web.json_response({"items": [dict(r) for r in rows]})


async def h_photo(request):
    """Vizit / raqobatchi rasmlari: rahbar yoki rasmni yuklagan agent ko'radi."""
    pid = re.sub(r"[^\w-]", "", request.match_info["pid"])
    if not request["admin"]:
        like = f'%"{pid}"%'
        own = db().execute("SELECT 1 FROM ap_visits WHERE uid=? AND photos LIKE ? UNION SELECT 1 FROM ap_comp WHERE uid=? AND photos LIKE ?",
                           (request["uid"], like, request["uid"], like)).fetchone()
        if not own:
            raise web.HTTPForbidden()
    data = await S.photo_get(pid)
    if not data:
        raise web.HTTPNotFound()
    return web.Response(body=data, content_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})


# ---------------------------------------------------------------- bot: tugmalar va /signal
async def on_callback(cq: dict):
    data, uid = cq.get("data") or "", (cq.get("from") or {}).get("id")
    if not data.startswith("ap:"):
        return
    if not is_admin_uid(uid):
        await S.tg("answerCallbackQuery", callback_query_id=cq["id"], text="Faqat rahbar tasdiqlaydi", show_alert=True)
        return
    by = " ".join(x for x in [(cq.get("from") or {}).get("first_name"), (cq.get("from") or {}).get("last_name")] if x) or "Rahbar"
    try:
        _, kind, act, sid = data.split(":")
        ok = act == "ok"
        if kind == "ov":
            r, changed = decide_override(int(sid), ok, by)
        elif kind == "ho":
            r, changed = decide_handover(int(sid), ok, by)
        else:
            return
    except Exception as e:
        log.warning("callback %s: %s", data, e)
        return
    note = ("✅ " if ok else "❌ ") + ("Ruxsat berildi" if kind == "ov" and ok else "Rad etildi" if not ok else "Qabul qilindi")
    if not changed and r is not None:
        note = "Bu allaqachon hal qilingan"
    await S.tg("answerCallbackQuery", callback_query_id=cq["id"], text=note)
    m = cq.get("message") or {}
    if changed and m.get("message_id"):
        await S.tg("editMessageText", chat_id=m["chat"]["id"], message_id=m["message_id"],
                   text=(m.get("text") or "") + f"\n\n{note} — {by}")


async def on_command(m: dict, text: str) -> bool:
    """/signal (guruhda, admin): rahbar signallari shu topikka tushadi. True — ishlov berildi."""
    chat = m.get("chat", {})
    if text != "/signal" or chat.get("type") == "private" or (m.get("from") or {}).get("id") not in S.ADMIN_IDS:
        return False
    S.kv_set("ap:sig_chat", str(chat["id"]))
    S.kv_set("ap:sig_topic", str(m.get("message_thread_id") or ""))
    p = {"chat_id": chat["id"], "text": "✅ Agentlar bo'yicha signallar (soxta vizit, limit, pul topshirish, va'da, plan) endi shu yerga tushadi"}
    if m.get("message_thread_id"):
        p["message_thread_id"] = m["message_thread_id"]
    await S.tg("sendMessage", **p)
    await S.tg("deleteMessage", chat_id=chat["id"], message_id=m["message_id"])
    return True


# ---------------------------------------------------------------- kunlik signallar
async def loop():
    while True:
        try:
            await asyncio.sleep(300)
            t, today = tz(), tz().strftime("%Y-%m-%d")
            db().execute("DELETE FROM ap_reserve WHERE until<?", (now(),))
            db().commit()
            if t.hour >= 12 and S.kv_get("ap:sent_prom") != today:          # buzilgan va'dalar — kuniga bir marta
                S.kv_set("ap:sent_prom", today)
                promise_refresh()
                y = (t - timedelta(days=1)).strftime("%Y-%m-%d")
                rows = db().execute("SELECT * FROM ap_promises WHERE status='broken' AND due=?", (y,)).fetchall()
                if rows:
                    await signal("🔴 Kecha bajarilmagan to'lov va'dalari\n" + "\n".join(
                        f"• {r['client_name']} — {S.money(r['amount'])} so'm ({r['agent']})" for r in rows[:30]))
            if t.hour >= 15 and t.weekday() < 6 and S.kv_get("ap:sent_plan") != today:   # plandan orqada qolganlar
                S.kv_set("ap:sent_plan", today)
                mk, el = month_key(), month_elapsed(month_key())
                behind = []
                for ag in agents_all():
                    p = db().execute("SELECT amount FROM ap_plan WHERE agent=? AND month=?", (ag, mk)).fetchone()
                    if not p or not p["amount"]:
                        continue
                    f = plan_fact(ag, mk)
                    if f < p["amount"] * el * 0.85:
                        behind.append(f"• {ag}: {round(100 * f / p['amount'])}% (kutilgan ~{round(100 * el)}%)")
                if behind:
                    await signal("📉 Plandan orqada qolgan agentlar\n" + "\n".join(behind))
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.warning("agentplus loop: %s", e)


# ---------------------------------------------------------------- himoya: baza nusxadan tiklansa ap_* jadvallar yo'qolishi mumkin
def _missing(e) -> bool:
    return isinstance(e, sqlite3.OperationalError) and ("no such table" in str(e) or "no such column" in str(e))


def guard(h):
    """Handler: jadval/ustun yo'q bo'lsa — schema() qayta yaratadi va bir marta qayta urinadi."""
    async def w(request):
        try:
            return await h(request)
        except sqlite3.OperationalError as e:
            if not _missing(e):
                raise
            log.warning("agentplus: %s — jadvallar qayta yaratildi", e)
            schema()
            return await h(request)
    w.__name__ = h.__name__
    return w


def safe_hook(fallback):
    """server.py ichidagi ulanishlar: agent bo'limidagi xato asosiy ishni (zakas, mahsulotlar) hech qachon to'xtatmasin."""
    def deco(f):
        def w(*a, **k):
            try:
                return f(*a, **k)
            except Exception as e:
                if _missing(e):
                    try:
                        schema()
                        return f(*a, **k)
                    except Exception as e2:
                        e = e2
                log.exception("agentplus %s: %s", f.__name__, e)
                return fallback(*a, **k)
        w.__name__ = f.__name__
        return w
    return deco


# ---------------------------------------------------------------- ulash
def init(mod, app):
    global S, order_check, order_done, apply_reserved
    S = mod
    schema()
    order_check = safe_hook(lambda *a, **k: None)(order_check)
    order_done = safe_hook(lambda *a, **k: None)(order_done)
    apply_reserved = safe_hook(lambda items, uid: items)(apply_reserved)
    app.add_routes([
        web.get("/api/ap/home", guard(h_home)),
        web.get("/api/ap/rating", guard(h_rating)),
        web.get("/api/ap/route", guard(h_route)),
        web.post("/api/ap/route", guard(h_route)),
        web.get("/api/ap/route/suggest", guard(h_route_suggest)),
        web.post("/api/ap/visit", guard(h_visit_open)),
        web.post("/api/ap/visit/{id:\d+}/close", guard(h_visit_close)),
        web.get("/api/ap/visits", guard(h_visits)),
        web.get("/api/ap/client/{id:\d+}", guard(h_client_card)),
        web.post("/api/ap/client/{id:\d+}/loc", guard(h_client_loc)),
        web.post("/api/ap/client/{id:\d+}/limit", guard(h_client_limit)),
        web.get("/api/ap/debt_ages", guard(h_debt_ages)),
        web.get("/api/ap/suggest", guard(h_suggest)),
        web.get("/api/ap/promos", guard(h_promos)),
        web.post("/api/ap/promos", guard(h_promos)),
        web.post("/api/ap/reserve", guard(h_reserve)),
        web.post("/api/ap/reserve/clear", guard(h_reserve_clear)),
        web.get("/api/ap/override", guard(h_override)),
        web.post("/api/ap/override", guard(h_override)),
        web.get("/api/ap/override/{id:\d+}", guard(h_override_get)),
        web.post("/api/ap/override/{id:\d+}/decide", guard(h_override_decide)),
        web.get("/api/ap/expiry", guard(h_expiry)),
        web.post("/api/ap/expiry", guard(h_expiry)),
        web.post("/api/ap/expiry/{id:\d+}/done", guard(h_expiry_done)),
        web.get("/api/ap/comp", guard(h_comp)),
        web.post("/api/ap/comp", guard(h_comp)),
        web.get("/api/ap/promises", guard(h_promises)),
        web.post("/api/ap/promises", guard(h_promises)),
        web.post("/api/ap/promises/{id:\d+}", guard(h_promise_set)),
        web.get("/api/ap/cash", guard(h_cash)),
        web.post("/api/ap/cash", guard(h_cash)),
        web.get("/api/ap/handover", guard(h_handover)),
        web.post("/api/ap/handover", guard(h_handover)),
        web.post("/api/ap/handover/{id:\d+}/decide", guard(h_handover_decide)),
        web.get("/api/ap/admin", guard(h_admin)),
        web.post("/api/ap/admin", guard(h_admin)),
        web.get("/api/ap/admin/clients", guard(h_admin_clients)),
        web.get("/api/ap/photo/{pid}.jpg", guard(h_photo)),
    ])
