#!/usr/bin/env bash
# Pemakaian: USER_PASS=... ADMIN_PASS=... PORT=18082 scripts/evidence-member3.sh
set -euo pipefail

NS="${NS:-roombook}"
OUT="${OUT:-evidence/member3}"
PORT="${PORT:-18081}"
BASE="http://127.0.0.1:${PORT}"
: "${USER_PASS:?isi USER_PASS}"
: "${ADMIN_PASS:?isi ADMIN_PASS}"

mkdir -p "$OUT"
DAY="${DAY:-$(date -d '+9 day' +%F)}"
export DAY
LOG="$(mktemp)"
PF=""

cleanup() {
  if [[ -n "${PF:-}" ]]; then
    kill "$PF" 2>/dev/null || true
    wait "$PF" 2>/dev/null || true
  fi
  rm -f "$LOG"
}
trap cleanup EXIT INT TERM

echo "Memulai port-forward pada port ${PORT}..."
kubectl -n "$NS" port-forward --address 127.0.0.1 \
  svc/roombook-web-svc "${PORT}:80" >"$LOG" 2>&1 &
PF=$!

READY=0
for _ in $(seq 1 20); do
  if ! kill -0 "$PF" 2>/dev/null; then
    echo "GAGAL: proses port-forward berhenti."
    cat "$LOG"
    exit 1
  fi
  if curl -fsS --max-time 2 "$BASE/api/health" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 1
done
if [[ "$READY" -ne 1 ]]; then
  echo "GAGAL: aplikasi belum merespons pada $BASE/api/health"
  cat "$LOG"
  exit 1
fi

PODS="$(kubectl -n "$NS" get pods -l app=roombook-web -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}')"
ANSWER="$(curl -fsS --max-time 5 "$BASE/api/health" |
  python3 -c 'import json,sys; print(json.load(sys.stdin).get("pod",""))')"
if ! printf '%s\n' "$PODS" | grep -Fxq "$ANSWER"; then
  echo "GAGAL: respons berasal dari Pod '${ANSWER:-tidak diketahui}', bukan Pod web kluster."
  printf '%s\n' "$PODS"
  cat "$LOG"
  exit 1
fi

echo "Port-forward siap. Pod yang merespons: $ANSWER"
echo "Tanggal pengujian: $DAY"

{
  echo "# Perintah: scripts/test-api.sh $BASE"
  scripts/test-api.sh "$BASE"
} 2>&1 | tee "$OUT/uji-api-kluster.txt"

{
  echo "# 10 request dari dalam Pod web ke Service roombook-web-svc"
  kubectl -n "$NS" get pods -l app=roombook-web -o wide
  kubectl -n "$NS" exec deploy/roombook-web -- python3 -c \
    "import urllib.request as u, json; [print(json.load(u.urlopen('http://roombook-web-svc/api/health'))['pod']) for _ in range(10)]"
} 2>&1 | tee "$OUT/uji-load-balancing.txt"

{
  echo "# 20 booking bersamaan dari dalam Pod web ke Service roombook-web-svc"
  kubectl -n "$NS" exec -i deploy/roombook-web -- \
    env U=mhs_budi P="$USER_PASS" DAY="$DAY" python3 - < scripts/race-test.py
} 2>&1 | tee "$OUT/uji-bentrok-bersamaan.txt"

echo "BERHASIL: seluruh pengujian selesai. Periksa $OUT/ sebelum commit."
