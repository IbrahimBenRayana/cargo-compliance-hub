#!/usr/bin/env bash
# Needs gpg only: `az` is replaced by a copy from a local folder.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d /tmp/offsite.XXXXXX)" # short: gpg's socket path has a limit
export GNUPGHOME="$T/owner" STORE="$T/store"
trap 'gpgconf --kill all 2>/dev/null; rm -rf "$T"' EXIT
ok() { echo "ok   $1"; }
fail() { echo "FAIL $1" >&2; exit 1; }

mkdir -p "$T/bin" "$STORE/prod/log" "$STORE/staging/log" "$T/tmp" && mkdir -m 700 "$GNUPGHOME"
cat > "$T/bin/az" <<'A'
#!/usr/bin/env bash
while [ $# -gt 0 ]; do case "$1" in --destination) to="$2";; --pattern) from="${2%/log/*}";; esac; shift; done
[ -d "$STORE/$from" ] && cp -R "$STORE/$from" "$to/" || true
A
chmod +x "$T/bin/az"
gpg --batch --quiet --passphrase '' --quick-gen-key copy-test default default never 2>/dev/null
put() { printf '%s' "$2" | gpg --batch --quiet --trust-model always --encrypt -r copy-test > "$STORE/$1.gpg"; }
for i in 1 2 10; do put "prod/log/$(printf %010d $i)" "{\"number\":$i,\"text\":\"a\\nb\"}"; done
put staging/log/0000000001 '{"number":99}'
read_copies() { PATH="$T/bin:$PATH" TMPDIR="$T/tmp" ACCOUNT=x bash "$HERE/../read-offsite-copies.sh" "$@" 2>> "$T/log"; }

out="$(read_copies prod)"
[ "$out" = "$(printf '{"number":%s,"text":"a\\nb"}\n' 1 2 10)" ] || fail "one per line, in order: $out"; ok 'one per line, in order, of this server only'
[ "$(read_copies prod 2 | grep -c number)" = 2 ] || fail 'starts at the number asked for'; ok 'starts at the number asked for'
[ -z "$(ls "$T/tmp")" ] || fail 'leaves nothing behind'; ok 'leaves nothing behind'
if read_copies other > /dev/null; then fail 'says when there are none'; fi; ok 'says when there are none'
echo broken > "$STORE/prod/log/0000000003.gpg"
if read_copies prod > /dev/null; then fail 'stops at a copy it cannot read'; fi; ok 'stops at a copy it cannot read'
