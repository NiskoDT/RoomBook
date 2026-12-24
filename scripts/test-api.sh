#!/usr/bin/env bash
# Pemakaian: USER_PASS=... ADMIN_PASS=... scripts/test-api.sh [BASE_URL]
set -euo pipefail

BASE="${1:-http://127.0.0.1:18081}"
: "${USER_PASS:?isi USER_PASS}"
: "${ADMIN_PASS:?isi ADMIN_PASS}"
DAY="${DAY:-$(date -d '+9 day' +%F)}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

USER_JAR="$TMP/user.cookies"
ADMIN_JAR="$TMP/admin.cookies"
ANON_JAR="$TMP/anon.cookies"
: > "$USER_JAR"
: > "$ADMIN_JAR"
: > "$ANON_JAR"
RESPONSE_BODY="$TMP/response.json"
USER_ID=""
ADMIN_ID=""

request() {
  local role="$1" method="$2" path="$3" expected="$4" data="${5:-}" jar status
  case "$role" in
    user) jar="$USER_JAR" ;;
    admin) jar="$ADMIN_JAR" ;;
    anon) jar="$ANON_JAR" ;;
    *) echo "Role tidak dikenal: $role" >&2; return 2 ;;
  esac
  local args=(-sS -b "$jar" -c "$jar" -X "$method" "$BASE$path"
              -H 'Content-Type: application/json' -o "$RESPONSE_BODY"
              -w '%{http_code}')
  [[ -z "$data" ]] || args+=(--data "$data")
  status="$(curl "${args[@]}")"
  echo
  cat "$RESPONSE_BODY"
  echo
  echo "HTTP $status"
  if [[ "$expected" == "2xx" ]]; then
    [[ "$status" =~ ^2[0-9][0-9]$ ]] || {
      echo "GAGAL: $method $path diharapkan 2xx, diterima $status" >&2
      return 1
    }
  else
    [[ "$status" == "$expected" ]] || {
      echo "GAGAL: $method $path diharapkan HTTP $expected, diterima $status" >&2
      return 1
    }
  fi
}

booking_json() {
  python3 - "$1" "$2" "$3" "$4" "$DAY" <<'PY'
import json, sys
equipment, start, end, purpose, day = sys.argv[1:]
print(json.dumps({"equipment_id": int(equipment), "start": f"{day}T{start}",
                  "end": f"{day}T{end}", "purpose": purpose}))
PY
}
extract_booking_id() {
  python3 - "$RESPONSE_BODY" <<'PY'
import json, sys
with open(sys.argv[1], encoding="utf-8") as f:
    print(json.load(f)["booking"]["id"])
PY
}
step() { printf '\n===== %s =====\n' "$1"; }

cleanup() {
  if [[ -n "$ADMIN_ID" ]]; then
    curl -sS -b "$ADMIN_JAR" -c "$ADMIN_JAR" -X DELETE \
      "$BASE/api/bookings/$ADMIN_ID" >/dev/null 2>&1 || true
  fi
  if [[ -n "$USER_ID" ]]; then
    curl -sS -b "$ADMIN_JAR" -c "$ADMIN_JAR" -X DELETE \
      "$BASE/api/bookings/$USER_ID" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

step "health dan readiness"
request anon GET /api/health 200
request anon GET /api/readyz 200

step "akses booking tanpa login (harus 401)"
request anon GET /api/bookings 401

step "login user dan admin"
request user POST /api/login 2xx "{\"username\":\"mhs_budi\",\"password\":\"$USER_PASS\"}"
request admin POST /api/login 2xx "{\"username\":\"admin_lab\",\"password\":\"$ADMIN_PASS\"}"

step "user membuat booking (201)"
request user POST /api/bookings 201 "$(booking_json 1 10:00 12:00 UJI-API)"
USER_ID="$(extract_booking_id)"
echo "ID booking user: $USER_ID"

step "jadwal bentrok (409)"
request user POST /api/bookings 409 "$(booking_json 1 11:00 13:00 UJI-BENTROK)"

step "admin membuat booking (201)"
request admin POST /api/bookings 201 "$(booking_json 2 08:00 09:00 UJI-ADMIN)"
ADMIN_ID="$(extract_booking_id)"
echo "ID booking admin: $ADMIN_ID"

step "user mengubah booking admin (403)"
request user PUT "/api/bookings/$ADMIN_ID" 403 "$(booking_json 2 09:00 10:00 UJI)"

step "user menghapus booking admin (403)"
request user DELETE "/api/bookings/$ADMIN_ID" 403

step "user mengubah booking ke jadwal bentrok (409)"
request user PUT "/api/bookings/$USER_ID" 409 "$(booking_json 2 08:30 09:30 UJI)"

step "user reschedule dan mengganti alat (200)"
request user PUT "/api/bookings/$USER_ID" 200 "$(booking_json 2 13:00 15:00 UJI-API)"

step "daftar alat dan statistik"
request user GET /api/equipments 200
request user GET /api/stats 200

step "admin melihat semua booking"
request admin GET /api/bookings 200

step "admin membatalkan booking user (200)"
request admin DELETE "/api/bookings/$USER_ID" 200
USER_ID=""

step "logout lalu akses lagi (401)"
request user POST /api/logout 2xx
request user GET /api/bookings 401

echo
echo "PASS: seluruh pemeriksaan API memperoleh status HTTP yang diharapkan."
