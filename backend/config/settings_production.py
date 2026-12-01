from pathlib import Path

import dj_database_url
from django.core.exceptions import ImproperlyConfigured

from .settings import *


DEBUG = False
CORS_ALLOW_ALL_ORIGINS = False
PUBLIC_SIGNUP = config('PUBLIC_SIGNUP', default=False, cast=bool)
MOBILE_API_ENABLED = config('MOBILE_API_ENABLED', default=False, cast=bool)
MOBILE_DEVICE_REQUIRED = True
WHATSAPP_WEBHOOK_ENABLED = False

ALLOWED_HOSTS = config('ALLOWED_HOSTS', default='', cast=Csv())
if render_host := config('RENDER_EXTERNAL_HOSTNAME', default=''):
    ALLOWED_HOSTS.append(render_host)
if not ALLOWED_HOSTS or any(host.startswith(('*', '.')) for host in ALLOWED_HOSTS):
    raise ImproperlyConfigured('Configure os hosts públicos exatos do SIGA.')
CSRF_TRUSTED_ORIGINS = [f'https://{host}' for host in ALLOWED_HOSTS]
SECURE_PROXY_SSL_HEADER = ('HTTP_X_FORWARDED_PROTO', 'https')
SECURE_SSL_REDIRECT = True
SESSION_COOKIE_SECURE = True
CSRF_COOKIE_SECURE = True
SECURE_HSTS_SECONDS = 3600

DATABASES = {'default': dj_database_url.parse(config('DATABASE_URL'), ssl_require=True)}
if DATABASES['default']['ENGINE'] != 'django.db.backends.postgresql':
    raise ImproperlyConfigured('O site exige PostgreSQL.')

MIDDLEWARE = MIDDLEWARE.copy()
MIDDLEWARE.insert(
    MIDDLEWARE.index('django.middleware.security.SecurityMiddleware') + 1,
    'whitenoise.middleware.WhiteNoiseMiddleware',
)
STORAGES = {
    'default': {'BACKEND': 'django.core.files.storage.FileSystemStorage'},
    'staticfiles': {'BACKEND': 'whitenoise.storage.CompressedManifestStaticFilesStorage'},
}
MEDIA_ROOT = Path(config('SIGA_MEDIA_ROOT', default=str(MEDIA_ROOT)))
if media_bucket := config('SIGA_MEDIA_BUCKET', default=''):
    STORAGES['default'] = {
        'BACKEND': 'storages.backends.s3.S3Storage',
        'OPTIONS': {
            'bucket_name': media_bucket,
            'region_name': config('SIGA_MEDIA_REGION', default='') or None,
            'endpoint_url': config('SIGA_MEDIA_ENDPOINT', default='') or None,
            'default_acl': None,
            'file_overwrite': False,
            'querystring_auth': True,
        },
    }
