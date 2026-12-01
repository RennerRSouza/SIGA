#!/usr/bin/env bash
set -euo pipefail

python manage.py migrate --noinput
if [[ -n "${SIGA_DEMO_PASSWORD_A:-}${SIGA_DEMO_PASSWORD_B:-}" ]]; then
    python manage.py seed_web_demo
fi
exec gunicorn config.wsgi:application --bind "0.0.0.0:${PORT:-10000}" \
    --workers "${WEB_CONCURRENCY:-1}" --threads 4 --access-logfile - --error-logfile -
