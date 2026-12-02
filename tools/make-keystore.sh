#!/usr/bin/env bash
# Cairn: creates the PERMANENT key the Android app is signed with, and (optionally) loads it into the GitHub Secrets of your repository.
#
#   bash tools/make-keystore.sh                       create the key in ~/cairn-signing/ (never inside the project)
#   bash tools/make-keystore.sh --upload ВЛАДЕЛЕЦ/РЕПО    ... and send it to GitHub Secrets with the `gh` tool
#
# Why it matters: Android installs an update only if it is signed with the same key as the installed version. Lose this key and every
# user has to uninstall the app and install it again. So: make it once, keep a backup of the folder, never put it into the repository.
#
# Nothing secret is printed. The passwords are generated here, written to a file only you can read, and never shown on the screen.
set -euo pipefail

DIR="${CAIRN_SIGNING_DIR:-$HOME/cairn-signing}"
ALIAS="cairn"
REPO=""
while [ $# -gt 0 ]; do
  case "$1" in
    --upload) REPO="${2:-}"; [ -n "$REPO" ] || { echo "После --upload нужно указать ВЛАДЕЛЕЦ/РЕПО, например: --upload ivan/cairn"; exit 2; }; shift 2 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "Неизвестный параметр: $1 (справка: --help)"; exit 2 ;;
  esac
done

# The key must never end up inside a project folder that is going to be published.
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
mkdir -p "$DIR"
target="$(cd "$DIR" && pwd -P)"
case "$target/" in "$here"/*) echo "Папка ключа ($target) лежит внутри проекта — так нельзя, её могут опубликовать. Укажите другую: CAIRN_SIGNING_DIR=~/cairn-signing"; exit 1 ;; esac
chmod 700 "$target"

KS="$target/cairn-release.keystore"
PW="$target/password.txt"
B64="$target/keystore.b64"

if [ -e "$KS" ]; then
  echo "Ключ уже существует: $KS"
  echo "Новый не создаю: заменив ключ, вы не сможете обновлять уже установленные приложения."
  [ -n "$REPO" ] || exit 0
else
  umask 077
  if command -v keytool > /dev/null 2>&1; then HOW=keytool
  elif command -v openssl > /dev/null 2>&1; then HOW=openssl
  else
    echo "Нужен keytool или openssl. В Termux проще всего: pkg install openssl-tool"
    exit 1
  fi

  # A random password of letters and digits (no quoting problems anywhere). Written without a trailing newline.
  head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32 > "$PW"
  [ "$(wc -c < "$PW")" -ge 24 ] || { rm -f "$PW"; echo "Не удалось сгенерировать пароль."; exit 1; }

  if [ "$HOW" = keytool ]; then
    keytool -genkeypair -keystore "$KS" -storetype PKCS12 -alias "$ALIAS" -keyalg RSA -keysize 4096 -validity 10000 \
      -storepass:file "$PW" -keypass:file "$PW" -dname "CN=Cairn, O=Fieldstone Labs" 2> /dev/null
  else
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    openssl req -x509 -newkey rsa:4096 -sha256 -days 10000 -nodes -keyout "$tmp/key.pem" -out "$tmp/cert.pem" -subj "/CN=Cairn/O=Fieldstone Labs" 2> /dev/null
    openssl pkcs12 -export -inkey "$tmp/key.pem" -in "$tmp/cert.pem" -name "$ALIAS" -out "$KS" -passout "file:$PW"
    rm -rf "$tmp"
  fi
  [ -s "$KS" ] || { echo "Ключ не создался."; exit 1; }
  base64 -w 0 < "$KS" > "$B64"
  chmod 600 "$KS" "$PW" "$B64"

  echo "Готово. Создано в $target:"
  echo "  cairn-release.keystore   сам ключ подписи"
  echo "  password.txt             его пароль (не показывается; скопируйте файл вместе с ключом)"
  echo "  keystore.b64             то же самое ключ в виде одной строки, для секретов GitHub"
  if [ "$HOW" = keytool ]; then
    keytool -list -v -keystore "$KS" -storepass:file "$PW" 2> /dev/null | sed -n 's/^[[:space:]]*SHA256:[[:space:]]*/Отпечаток сертификата (SHA-256, он публичный): /p' | head -n 1
  else
    openssl pkcs12 -in "$KS" -passin "file:$PW" -nokeys 2> /dev/null | openssl x509 -noout -fingerprint -sha256 2> /dev/null | sed 's/^.*Fingerprint=/Отпечаток сертификата (SHA-256, он публичный): /' | head -n 1
  fi
  echo
  echo "ВАЖНО: сохраните копию папки $target в надёжном месте (облако, флешка, менеджер паролей)."
  echo "Без неё приложение нельзя будет обновлять, а восстановить ключ невозможно."
fi

if [ -n "$REPO" ]; then
  command -v gh > /dev/null 2>&1 || { echo "Нет инструмента gh (в Termux: pkg install gh) — загрузите секреты вручную, см. docs/ANDROID.md."; exit 1; }
  gh auth status > /dev/null 2>&1 || { echo "gh не вошёл в GitHub. Выполните: gh auth login --web"; exit 1; }
  gh secret set KEYSTORE_BASE64   --repo "$REPO" < "$B64" > /dev/null
  gh secret set KEYSTORE_PASSWORD --repo "$REPO" < "$PW" > /dev/null
  gh secret set KEY_PASSWORD      --repo "$REPO" < "$PW" > /dev/null
  printf '%s' "$ALIAS" | gh secret set KEY_ALIAS --repo "$REPO" > /dev/null
  echo "Секреты записаны в $REPO: KEYSTORE_BASE64, KEYSTORE_PASSWORD, KEY_ALIAS, KEY_PASSWORD (значения не показываются)."
fi
