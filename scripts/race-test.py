#!/usr/bin/env python3
"""Uji N booking bersamaan untuk slot yang sama dari dalam Pod web.

Login dilakukan sekali. Cookie hasil login disalin ke session terpisah per thread,
lalu request booking dilepas bersama-sama melalui Barrier.
Env: B, U, P, DAY, N (default 20).
"""
import collections
import copy
import http.cookiejar
import json
import os
import sys
import threading
import urllib.error
import urllib.request

BASE = os.environ.get("B", "http://roombook-web-svc").rstrip("/")
USERNAME = os.environ["U"]
PASSWORD = os.environ["P"]
DAY = os.environ["DAY"]
COUNT = int(os.environ.get("N", "20"))

def make_opener(jar):
    return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

def send(opener, method, path, payload=None):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        BASE + path, data=data,
        headers={"Content-Type": "application/json"}, method=method)
    try:
        with opener.open(req, timeout=20) as response:
            raw = response.read().decode("utf-8", "replace")
            try:
                body = json.loads(raw) if raw else {}
            except json.JSONDecodeError:
                body = {"raw": raw}
            return response.status, body
    except urllib.error.HTTPError as error:
        raw = error.read().decode("utf-8", "replace")
        try:
            body = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            body = {"raw": raw}
        return error.code, body

# Login must succeed before any concurrent booking request begins.
login_jar = http.cookiejar.CookieJar()
login_opener = make_opener(login_jar)
login_code, login_body = send(
    login_opener, "POST", "/api/login",
    {"username": USERNAME, "password": PASSWORD})
if not 200 <= login_code < 300:
    print(f"GAGAL LOGIN: HTTP {login_code}; respons={login_body}")
    sys.exit(1)

# Isolate cookie handling per worker while reusing the authenticated session.
openers = []
for _ in range(COUNT):
    jar = http.cookiejar.CookieJar()
    for cookie in login_jar:
        jar.set_cookie(copy.copy(cookie))
    openers.append(make_opener(jar))

payload = {
    "equipment_id": 1,
    "start": f"{DAY}T10:00",
    "end": f"{DAY}T12:00",
    "purpose": "UJI-BERSAMAAN",
}
barrier = threading.Barrier(COUNT)
results = []
lock = threading.Lock()

def attempt(index):
    opener = openers[index]
    try:
        barrier.wait(timeout=30)
        code, body = send(opener, "POST", "/api/bookings", payload)
        item = (index, code, body, opener)
    except Exception as exc:
        item = (index, 0, {"error": repr(exc)}, opener)
    with lock:
        results.append(item)

threads = [threading.Thread(target=attempt, args=(i,)) for i in range(COUNT)]
for thread in threads:
    thread.start()
for thread in threads:
    thread.join()

counts = collections.Counter(code for _, code, _, _ in results)
pods = collections.Counter()
created = []
for index, code, body, opener in results:
    if isinstance(body, dict) and body.get("pod"):
        pods[body["pod"]] += 1
    if code == 201:
        booking_id = body.get("booking", {}).get("id") if isinstance(body, dict) else None
        if booking_id is not None:
            created.append((booking_id, opener))
    elif code != 409:
        print(f"Request {index + 1}: HTTP {code}; respons={body}")

print(f"Jumlah request: {COUNT}")
print("Kode HTTP:", dict(sorted(counts.items())))
print("Pod yang melayani:", dict(pods))

# Remove every booking created, including unexpected duplicate successes.
cleanup_errors = []
for booking_id, opener in created:
    code, body = send(opener, "DELETE", f"/api/bookings/{booking_id}")
    if code not in (200, 204):
        cleanup_errors.append((booking_id, code, body))
    else:
        print(f"Booking uji dibatalkan, ID {booking_id}")

expected_409 = COUNT - 1
if counts.get(201, 0) == 1 and counts.get(409, 0) == expected_409 and not cleanup_errors:
    print(f"PASS: tepat 1 booking berhasil dan {expected_409} request ditolak karena bentrok.")
else:
    print(f"GAGAL: diharapkan 1x HTTP 201 dan {expected_409}x HTTP 409.")
    if cleanup_errors:
        print("Peringatan: booking gagal dibersihkan:", cleanup_errors)
    sys.exit(1)
