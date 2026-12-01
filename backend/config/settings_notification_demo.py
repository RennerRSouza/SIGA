from .settings import *


DATABASES = {
    'default': {
        'ENGINE': 'django.db.backends.sqlite3',
        'NAME': BASE_DIR / 'db.notification-demo.sqlite3',
    },
}
MEDIA_ROOT = BASE_DIR / 'media-notification-demo'
ALLOWED_HOSTS = ['127.0.0.1', 'localhost']
DEBUG = True
NOTIFICATION_PREVIEW = True
