#!/usr/bin/env bash
set -euo pipefail

OSV_SCANNER_IMAGE='ghcr.io/google/osv-scanner:v2.7.1@sha256:a70ffffc2bfd33482953e5d6b64c6fcdb30239717a07b0f0d3ab2859ce3e4cde'
IMAGE_LOCKFILE=/var/lib/activepieces/bun.lock
WEB_LOCKFILE=/var/lib/activepieces/sbom/web/bun.lock
USAGE='usage: scan-image.oro.sh <image> <output-dir> [config]'

image=${1:?$USAGE}
out=${2:?$USAGE}
config=${3:-osv-scanner.toml}

fail() {
    echo "scan-image: $1" >&2
    exit 2
}

[ -f "$config" ] || fail "config file not found: $config"

image_cid=''
scanner_cid=''
trap 'docker rm -f $image_cid $scanner_cid >/dev/null 2>&1 || true' EXIT

rm -rf "$out"
mkdir -p "$out/image" "$out/web"
cp "$config" "$out/osv-scanner.toml"

image_cid=$(docker create --platform linux/amd64 "$image") || fail "cannot create a container from $image"
docker cp "$image_cid:$IMAGE_LOCKFILE" "$out/image/bun.lock" || fail "no $IMAGE_LOCKFILE in $image"
docker cp "$image_cid:$WEB_LOCKFILE" "$out/web/bun.lock" || fail "no $WEB_LOCKFILE in $image"

scan() {
    local output=$1
    shift
    scanner_cid=$(docker create "$OSV_SCANNER_IMAGE" scan source \
        --config /scan/osv-scanner.toml \
        -L /scan/image/bun.lock \
        -L /scan/web/bun.lock \
        "$@") || fail "cannot create the OSV-Scanner container"
    docker cp "$out/." "$scanner_cid:/scan" || fail "cannot copy the scan input to the OSV-Scanner container"
    local status=0
    docker start --attach "$scanner_cid" || status=$?
    if [ "$status" -le 1 ] && [ -n "$output" ]; then
        docker cp "$scanner_cid:/scan/$output" "$out/$output" || fail "no $output from OSV-Scanner"
    fi
    docker rm -f "$scanner_cid" >/dev/null
    scanner_cid=''
    return "$status"
}

status=0
scan osv.json --format json --output-file /scan/osv.json || status=$?
if [ "$status" -le 1 ]; then
    scan "" --format table || true
fi

echo "scan-image: OSV-Scanner exit code $status, report in $out/osv.json"
exit "$status"
