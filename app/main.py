import hashlib
import hmac
import os
import socket
from datetime import datetime, timedelta

import pymysql
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.middleware.sessions import SessionMiddleware

from . import slots
from .db import transaction

POD = socket.gethostname()
MAX_DURATION = timedelta(hours=12)

# Kunci harus sama di semua replika, kalau tidak login putus saat pindah pod.
SESSION_KEY = os.environ.get("SESSION_SECRET") or hmac.new(
    os.environ["DB_PASS"].encode(), b"roombook-session", hashlib.sha256
).hexdigest()

app = FastAPI(title="RoomBook API")
app.add_middleware(SessionMiddleware, secret_key=SESSION_KEY, max_age=8 * 3600)


def reply(data, status=200):
    return JSONResponse({"pod": POD, **data}, status_code=status)


@app.middleware("http")
async def pod_header(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Pod-Name"] = POD
    return response


@app.exception_handler(HTTPException)
def http_error(request, exc):
    return reply({"error": exc.detail}, exc.status_code)


@app.exception_handler(RequestValidationError)
def invalid_input(request, exc):
    fields = ", ".join(str(e["loc"][-1]) for e in exc.errors())
    return reply({"error": f"Input tidak valid: {fields}"}, 422)


@app.exception_handler(pymysql.MySQLError)
def database_error(request, exc):
    print(f"database error: {exc!r}", flush=True)
    return reply({"error": "Database tidak tersedia"}, 503)


class Login(BaseModel):
    username: str = Field(max_length=50)
    password: str = Field(max_length=128)


class Booking(BaseModel):
    equipment_id: int
    start: datetime
    end: datetime
    purpose: str = Field(max_length=255)


def current_user(request: Request):
    user_id = request.session.get("user_id")
    if user_id:
        with transaction() as cur:
            cur.execute(
                "SELECT id, username, full_name, role FROM users "
                "WHERE id=%s AND is_verified", (user_id,))
            user = cur.fetchone()
        if user:
            return user
    raise HTTPException(401, "Silakan login")


STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.get("/")
def index():
    return FileResponse(os.path.join(STATIC_DIR, "index.html"))


@app.get("/api/health")
def health():
    return reply({"status": "ok"})


@app.get("/api/readyz")
def readyz():
    with transaction() as cur:
        cur.execute("SELECT 1")
    return reply({"status": "ready"})


@app.post("/api/login")
def login(body: Login, request: Request):
    with transaction() as cur:
        cur.execute("SELECT * FROM users WHERE username=%s", (body.username,))
        user = cur.fetchone()
    digest = hashlib.sha256(body.password.encode()).hexdigest()
    if not (user and user["is_verified"]
            and hmac.compare_digest(digest, user["password_hash"])):
        raise HTTPException(401, "Username atau password salah")
    request.session.clear()
    request.session["user_id"] = user["id"]
    return reply({"user": {k: user[k] for k in ("username", "full_name", "role")}})


@app.post("/api/logout")
def logout(request: Request):
    request.session.clear()
    return reply({"status": "logged out"})


def active_slots(cur):
    cur.execute("SELECT equipment_id, time_slot FROM bookings WHERE status='active'")
    result = {}
    for row in cur.fetchall():
        if slots.is_current(row["time_slot"]):
            result.setdefault(row["equipment_id"], []).append(row["time_slot"])
    return result


def equipment_list(cur):
    booked = active_slots(cur)
    cur.execute("SELECT id, code, name, category, status FROM equipments ORDER BY id")
    items = cur.fetchall()
    for item in items:
        mine = booked.get(item["id"], [])
        if item["status"] != "maintenance":
            item["status"] = "reserved" if mine else "available"
        item["slots"] = [
            dict(zip(("start_time", "end_time"), map(slots.as_text, slots.decode(s))))
            for s in mine
        ]
    return items


@app.get("/api/equipments")
def equipments(user=Depends(current_user)):
    with transaction() as cur:
        return reply({"items": equipment_list(cur)})


BOOKING_QUERY = """
    SELECT b.id, b.equipment_id, e.code AS equipment, b.time_slot, b.purpose,
           b.status, u.username
    FROM bookings b
    JOIN users u ON u.id = b.user_id
    JOIN equipments e ON e.id = b.equipment_id
"""


def serialize(row):
    start, end = slots.decode(row.pop("time_slot"))
    return {**row, "start_time": slots.as_text(start), "end_time": slots.as_text(end)}


def find_booking(cur, booking_id):
    cur.execute(BOOKING_QUERY + " WHERE b.id=%s", (booking_id,))
    return serialize(cur.fetchone())


@app.get("/api/bookings")
def list_bookings(user=Depends(current_user)):
    sql, args = BOOKING_QUERY, ()
    if user["role"] != "admin":
        sql, args = sql + " WHERE b.user_id=%s", (user["id"],)
    with transaction() as cur:
        cur.execute(sql + " ORDER BY b.id DESC", args)
        return reply({"items": [serialize(r) for r in cur.fetchall()]})


def check_slot(cur, body, ignore_id=0):
    """Validasi permintaan dan kunci baris alat sampai transaksi selesai."""
    start, end = slots.to_local(body.start), slots.to_local(body.end)
    if end <= start or end - start > MAX_DURATION:
        raise HTTPException(422, "Jadwal harus berdurasi lebih dari 0 sampai 12 jam")
    if end <= slots.now():
        raise HTTPException(422, "Jadwal sudah lewat")
    if not body.purpose.strip():
        raise HTTPException(422, "Tujuan wajib diisi")

    # FOR UPDATE membuat request lain untuk alat yang sama menunggu (berlaku antar pod).
    cur.execute("SELECT status FROM equipments WHERE id=%s FOR UPDATE", (body.equipment_id,))
    equipment = cur.fetchone()
    if not equipment:
        raise HTTPException(404, "Alat tidak ditemukan")
    if equipment["status"] == "maintenance":
        raise HTTPException(409, "Alat sedang maintenance")

    cur.execute(
        "SELECT time_slot FROM bookings "
        "WHERE equipment_id=%s AND status='active' AND id<>%s",
        (body.equipment_id, ignore_id))
    if any(slots.overlaps(start, end, r["time_slot"]) for r in cur.fetchall()):
        raise HTTPException(409, "Jadwal bentrok dengan booking lain")
    return slots.encode(start, end)


def locked_booking(cur, booking_id):
    cur.execute("SELECT * FROM bookings WHERE id=%s FOR UPDATE", (booking_id,))
    booking = cur.fetchone()
    if not booking:
        raise HTTPException(404, "Booking tidak ditemukan")
    return booking


@app.post("/api/bookings")
def create_booking(body: Booking, user=Depends(current_user)):
    with transaction() as cur:
        slot = check_slot(cur, body)
        cur.execute(
            "INSERT INTO bookings (user_id, equipment_id, time_slot, purpose) "
            "VALUES (%s, %s, %s, %s)",
            (user["id"], body.equipment_id, slot, body.purpose.strip()))
        booking = find_booking(cur, cur.lastrowid)
    return reply({"booking": booking}, 201)


@app.put("/api/bookings/{booking_id}")
def update_booking(booking_id: int, body: Booking, user=Depends(current_user)):
    with transaction() as cur:
        old = locked_booking(cur, booking_id)
        if old["user_id"] != user["id"]:
            raise HTTPException(403, "Bukan booking Anda")
        if old["status"] != "active":
            raise HTTPException(409, "Booking sudah dibatalkan")
        slot = check_slot(cur, body, ignore_id=booking_id)
        cur.execute(
            "UPDATE bookings SET equipment_id=%s, time_slot=%s, purpose=%s WHERE id=%s",
            (body.equipment_id, slot, body.purpose.strip(), booking_id))
        booking = find_booking(cur, booking_id)
    return reply({"booking": booking})


@app.delete("/api/bookings/{booking_id}")
def cancel_booking(booking_id: int, user=Depends(current_user)):
    with transaction() as cur:
        old = locked_booking(cur, booking_id)
        if user["role"] != "admin" and old["user_id"] != user["id"]:
            raise HTTPException(403, "Bukan booking Anda")
        # Soft delete supaya riwayat tetap ada.
        cur.execute("UPDATE bookings SET status='cancelled' WHERE id=%s", (booking_id,))
        booking = find_booking(cur, booking_id)
    return reply({"booking": booking})


@app.get("/api/stats")
def stats(user=Depends(current_user)):
    with transaction() as cur:
        items = equipment_list(cur)
    total = len(items)
    used = sum(1 for i in items if i["slots"])
    return reply({
        "total_equipment": total,
        "active_bookings": sum(len(i["slots"]) for i in items),
        "utilization_rate": round(used * 100 / total, 1) if total else 0,
        "per_equipment": [
            {"equipment_id": i["id"], "code": i["code"], "active_bookings": len(i["slots"])}
            for i in items
        ],
        "database": "connected",
    })
