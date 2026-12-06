"""End-to-end test of the @aristocut.ro automation: Postgres migrations + mail-sync function + fake Cloudflare."""
import json
import os
import re
import subprocess
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import psycopg2

DB = "dbname=mailt user=root host=/var/run/postgresql"
REPO = "/home/claude/aristocut-site"
FN = f"{REPO}/supabase/functions/mail-sync/index.ts"
PORT = 9911
ACC, ZONE, TOKEN = "acc1", "zone1", "tok-test"
problems = []


def check(cond, what):
    print(("  ok   " if cond else "  FAIL ") + what)
    if not cond:
        problems.append(what)


def sql(q, params=(), role=None, sub=None):
    conn = psycopg2.connect(DB)
    try:
        with conn, conn.cursor() as cur:
            if role:
                cur.execute(f"set local role {role}")
            if sub:
                cur.execute("select set_config('request.jwt.claim.sub', %s, true)", (sub,))
            cur.execute(q, params)
            return cur.fetchall() if cur.description else None
    finally:
        conn.close()


# ───────────── fake Cloudflare + Supabase REST ─────────────
CF = {"addresses": {}, "rules": {}, "calls": []}


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    def handle_any(self, method):
        path = self.path.split("?")[0]
        m = re.match(r"^/rest/v1/rpc/(\w+)$", path)
        if m:
            args = self.body()
            names = list(args)
            call = ", ".join(f"{k} => %s" for k in names)
            try:
                res = sql(f"select to_jsonb(public.{m.group(1)}({call}))", tuple(args[k] for k in names), role="service_role")
                return self.send(200, res[0][0])
            except psycopg2.Error as e:
                return self.send(400, {"message": e.diag.message_primary})
        if not path.startswith("/client/v4/"):
            return self.send(404, {})
        if self.headers.get("Authorization") != f"Bearer {TOKEN}":
            return self.send(403, {"success": False, "errors": [{"message": "auth"}]})
        p = path[len("/client/v4"):]
        CF["calls"].append(f"{method} {p}")
        if method == "GET" and p == f"/accounts/{ACC}/email/routing/addresses":
            return self.send(200, {"success": True, "result": list(CF["addresses"].values())})
        if method == "POST" and p == f"/accounts/{ACC}/email/routing/addresses":
            email = self.body()["email"]
            a = {"id": uuid.uuid4().hex[:12], "email": email, "verified": None}
            CF["addresses"][a["id"]] = a
            return self.send(200, {"success": True, "result": a})
        m = re.match(rf"^/accounts/{ACC}/email/routing/addresses/(\w+)$", p)
        if m and method == "DELETE":
            CF["addresses"].pop(m.group(1), None)
            return self.send(200, {"success": True, "result": {}})
        if p == f"/zones/{ZONE}/email/routing/rules" and method == "POST":
            rule = self.body()
            dest = rule["actions"][0]["value"][0]
            if not any(a["email"] == dest and a["verified"] for a in CF["addresses"].values()):
                return self.send(400, {"success": False, "errors": [{"message": "destination not verified"}]})
            rule["id"] = uuid.uuid4().hex[:12]
            CF["rules"][rule["id"]] = rule
            return self.send(200, {"success": True, "result": rule})
        m = re.match(rf"^/zones/{ZONE}/email/routing/rules/(\w+)$", p)
        if m:
            rid = m.group(1)
            if rid not in CF["rules"]:
                return self.send(404, {"success": False, "errors": [{"message": "not found"}]})
            if method == "PUT":
                rule = self.body()
                rule["id"] = rid
                CF["rules"][rid] = rule
                return self.send(200, {"success": True, "result": rule})
            if method == "DELETE":
                CF["rules"].pop(rid)
                return self.send(200, {"success": True, "result": {}})
        return self.send(404, {"success": False, "errors": [{"message": f"unmocked {method} {p}"}]})

    def do_GET(self):
        self.handle_any("GET")

    def do_POST(self):
        self.handle_any("POST")

    def do_PUT(self):
        self.handle_any("PUT")

    def do_DELETE(self):
        self.handle_any("DELETE")


def run_fn(secrets=True):
    env = dict(os.environ, SUPABASE_URL=f"http://127.0.0.1:{PORT}", SUPABASE_SERVICE_ROLE_KEY="svc",
               CLOUDFLARE_API_BASE=f"http://127.0.0.1:{PORT}/client/v4")
    if secrets:
        env.update(CLOUDFLARE_API_TOKEN=TOKEN, CLOUDFLARE_ACCOUNT_ID=ACC, CLOUDFLARE_ZONE_ID=ZONE)
    out = subprocess.run(["node", "--experimental-strip-types", "--no-warnings", "/home/claude/mailtest/run_fn.mjs", FN],
                         env=env, capture_output=True, text=True, timeout=60)
    line = (out.stdout.strip().splitlines() or [""])[-1]
    if out.returncode:
        print(out.stderr[-800:])
    status, _, body = line.partition(" ")
    return int(status or 0), json.loads(body or "{}")


def routes():
    return {r[0]: {"status": r[1], "wanted": r[2], "dest": r[3], "rule": r[4], "err": r[5]}
            for r in sql("select local_part, status, wanted, destination, cf_rule_id, last_error from public.mail_routes")}


def rule_for(local):
    return next((r for r in CF["rules"].values() if r["matchers"][0]["value"] == f"{local}@aristocut.ro"), None)


def verify(email):
    for a in CF["addresses"].values():
        if a["email"] == email:
            a["verified"] = "2026-12-06T10:00:00Z"


def add_user(email, name, staff=False):
    uid = str(uuid.uuid4())
    sql("insert into auth.users (id, email, raw_user_meta_data) values (%s, %s, %s)", (uid, email, json.dumps({"full_name": name})))
    if staff:
        sql("update public.profiles set role='staff' where id=%s", (uid,))
    return uid


def kicks():
    return sql("select count(*) from net.calls")[0][0]


def main():
    subprocess.run("sudo -u postgres dropdb --if-exists mailt && sudo -u postgres createdb -O root mailt", shell=True, check=True)
    mail_sql = open(f"{REPO}/supabase/migrations/20261206000002_mail_routes.sql").read().replace("create extension if not exists pg_net;", "")
    for f in ["/home/claude/dbtest/shim.sql", "/home/claude/mailtest/shim_mail.sql",
              f"{REPO}/supabase/migrations/20261205000001_loyalty_schema.sql", "/home/claude/dbtest/seed_old.sql",
              f"{REPO}/supabase/migrations/20261206000001_club_style_reminders.sql"]:
        subprocess.run(["psql", "-q", "-v", "ON_ERROR_STOP=1", "-d", "mailt", "-h", "/var/run/postgresql", "-f", f], check=True)
    subprocess.run(["psql", "-q", "-v", "ON_ERROR_STOP=1", "-d", "mailt", "-h", "/var/run/postgresql", "-c", mail_sql], check=True)

    srv = ThreadingHTTPServer(("127.0.0.1", PORT), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    print("1. Migration on a live-like database")
    r = routes()
    check(set(r) == {"contact", "receptie", "daniel", "bogdan"}, f"fixed + existing staff get addresses: {sorted(r)}")
    check(r["daniel"]["dest"] == "daniel@x.ro", "barber forwards to his sign-in email")
    check(sql("select count(*) from cron.jobs where name='aristocut-mail-sync'")[0][0] == 1, "10-minute job scheduled")

    print("2. Switched off until the domain exists")
    check(run_fn() == (200, {"skipped": "disabled"}), "function does nothing while disabled")
    mihai_staff = add_user("mihai.frizer@x.ro", "Mihai Radu", staff=True)
    check(kicks() == 0, "no calls to the function while disabled")
    tmp = add_user("temp@x.ro", "Temp Frizer", staff=True)
    sql("update public.profiles set role='client' where id=%s", (tmp,))
    check("temp" not in routes(), "removed while disabled: forgotten at once")
    check("mihai" in routes(), "address still reserved for a new barber while disabled")

    print("3. Domain day: enable")
    sql("update public.mail_settings set enabled = true, salon_inbox = 'Salon.Aristocut@gmail.com'")
    check(run_fn(secrets=False) == (200, {"skipped": "cloudflare_secrets_missing"}), "waits for Cloudflare secrets")
    st, out = run_fn()
    check(st == 200 and out.get("verify") == 5, f"first run: 5 addresses waiting for verification {out}")
    check(len({a['email'] for a in CF["addresses"].values()}) == 4, "one Cloudflare destination per inbox (salon shared by contact+receptie)")
    verify("daniel@x.ro"); verify("salon.aristocut@gmail.com")
    st, out = run_fn()
    r = routes()
    check(r["daniel"]["status"] == "active" and r["contact"]["status"] == "active" and r["receptie"]["status"] == "active", "verified inboxes become active")
    check(r["bogdan"]["status"] == "verify", "Bogdan waits until he clicks the link")
    check(rule_for("receptie")["actions"][0]["value"] == ["salon.aristocut@gmail.com"], "receptie@ → salon inbox")
    check(rule_for("daniel")["actions"][0]["value"] == ["daniel@x.ro"], "daniel@ → Daniel's email")
    calls_before = len(CF["calls"])
    st, out = run_fn()
    check(out.get("verify") == 2 and not rule_for("bogdan"), f"next run only touches the waiting ones {out}")

    print("4. New barbers: names, duplicates, reserved words")
    k0 = kicks()
    d2 = add_user("daniel.ionescu@x.ro", "Daniel Ionescu", staff=True)
    add_user("ștefan@x.ro", "Ștefan Țepeș", staff=True)
    add_user("info.guy@x.ro", "Info Man", staff=True)
    add_user("nn@x.ro", "", staff=True)
    r = routes()
    check("daniel.i" in r, "second Daniel → daniel.i@")
    check("stefan" in r, "diacritics removed: Ștefan → stefan@")
    check("info.m" in r, "reserved word avoided: Info → info.m@")
    check("nn" in r, "no name → part before @")
    check(kicks() > k0, "staff change calls the function right away")
    add_user("client@x.ro", "Client Simplu")
    check("client" not in routes(), "clients get no address")

    print("5. A barber leaves")
    bog = sql("select id from public.profiles where email='bogdan@x.ro'")[0][0]
    sql("update public.profiles set role='client' where id=%s", (bog,))
    run_fn()
    check("bogdan" not in routes() and not any(a["email"] == "bogdan@x.ro" for a in CF["addresses"].values()),
          "unconfirmed address removed, his email deleted from Cloudflare")
    dan = sql("select id from public.profiles where email='daniel@x.ro'")[0][0]
    run_fn(); verify("daniel.ionescu@x.ro"); run_fn()
    check(routes()["daniel.i"]["status"] == "active", "second Daniel active after verifying")
    sql("update public.profiles set role='client' where id=%s", (d2,))
    check(routes()["daniel.i"]["wanted"] is False, "active address marked for removal")
    run_fn()
    check("daniel.i" not in routes() and not rule_for("daniel.i"), "rule deleted in Cloudflare and row gone")
    check(not any(a["email"] == "daniel.ionescu@x.ro" for a in CF["addresses"].values()), "his personal address removed from Cloudflare too")

    print("6. A barber changes his sign-in email")
    sql("update public.profiles set email='daniel.nou@x.ro' where id=%s", (dan,))
    run_fn()
    r = routes()
    check(r["daniel"]["status"] == "verify" and rule_for("daniel")["actions"][0]["value"] == ["daniel@x.ro"],
          "keeps forwarding to the old email until the new one is verified")
    verify("daniel.nou@x.ro")
    run_fn()
    check(rule_for("daniel")["actions"][0]["value"] == ["daniel.nou@x.ro"] and routes()["daniel"]["status"] == "active", "switches after verification")
    check(not any(a["email"] == "daniel@x.ro" for a in CF["addresses"].values()), "old email removed from Cloudflare")

    print("7. Loops, account deletion, salon inbox change, rule deleted by hand")
    add_user("someone@aristocut.ro", "Loop Test", staff=True)
    run_fn()
    check(routes()["loop"]["err"] == "forwarding_loop", "an @aristocut.ro sign-in email is refused (no loop)")
    sql("delete from auth.users where id=%s", (dan,))
    run_fn()
    check("daniel" not in routes() and not rule_for("daniel"), "deleted account → address removed")
    sql("update public.mail_settings set salon_inbox='receptie.salon@gmail.com'")
    run_fn(); verify("receptie.salon@gmail.com"); run_fn()
    check(rule_for("contact")["actions"][0]["value"] == ["receptie.salon@gmail.com"], "changing the salon inbox moves contact@ and receptie@")
    rid = routes()["receptie"]["rule"]
    CF["rules"].pop(rid)
    sql("update public.mail_routes set status='pending' where local_part='receptie'")
    run_fn()
    check(rule_for("receptie") is not None, "a rule deleted by hand in Cloudflare is recreated")

    print("8. What barbers see, and who can call what")
    mihai = mihai_staff
    mb = sql("select public.my_mailbox()", role="authenticated", sub=str(mihai))[0][0]
    check(mb and mb["address"] == "mihai@aristocut.ro" and mb["status"] == "verify", f"barber sees his address and status {mb}")
    cl = sql("select id from public.profiles where email='client@x.ro'")[0][0]
    check(sql("select public.my_mailbox()", role="authenticated", sub=str(cl))[0][0] is None, "client sees nothing")
    for fn in ["mail_sync_jobs()", "mail_kick()"]:
        try:
            sql(f"select public.{fn}", role="authenticated", sub=str(mihai))
            check(False, f"authenticated cannot call {fn}")
        except psycopg2.Error:
            check(True, f"authenticated cannot call {fn}")
    try:
        sql("select * from public.mail_routes", role="anon")
        check(False, "anon cannot read mail_routes")
    except psycopg2.Error:
        check(True, "anon cannot read mail_routes")

    srv.shutdown()
    print("\nALL CHECKS PASSED" if not problems else "\nPROBLEMS:\n - " + "\n - ".join(problems))


if __name__ == "__main__":
    main()
