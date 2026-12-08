# SIGA — Sistema Inteligente de Gestão de Ativos

Plataforma para empresas de locação de estruturas para eventos que integra aplicativo móvel com Visão Computacional (YOLO / EfficientDet) offline-first e painel administrativo Web em Django + PostgreSQL.

## Arquitetura do Monorepo

* `/frontend`: Aplicativo React Native (TypeScript).
  * `src/presentation/`: Telas, componentes visuais e navegação.
  * `src/domain/`: Regras de negócio e definição de Use Cases.
  * `src/data/`: Integração com SQLite, persistência offline e sincronização com a API Django.
  * `src/core/`: Motores de IA (TFLite), captura de mídia, GPS e configurações globais.
* `/backend`: Painel Web Admin e API REST em **Python (Django 5.2 + Django REST Framework + PostgreSQL)**.
  * `config/`: Configurações (`settings.py`, `settings_production.py`, `urls.py`, `wsgi.py`).
  * `siga_core/`: Modelos, estoque (`stock.py`), regras operacionais, auditoria, API mobile (`/api/*`) e vitrine pública (`/portal/<subdominio>/`).
  * `templates/`: Interface MVT Bootstrap do Web Admin.
  * `start-render.sh` e `../render.yaml`: Deploy de produção em **Render + Neon PostgreSQL** (`DJANGO_SETTINGS_MODULE=config.settings_production`).

## Como Executar o Backend (Django + PostgreSQL)

### Pré-requisitos
* Python 3.12+ (ou Docker Compose para subir Django + PostgreSQL 16 localmente)
* Node.js 20+ e Android Studio (apenas para o `/frontend` mobile)

### Execução local rápida (SQLite para desenvolvimento/testes)
```bash
cd backend
python -m venv venv
# Windows: venv\Scripts\activate | Linux/Mac: source venv/bin/activate
pip install -r requirements.txt
export DB_ENGINE=sqlite
export SECRET_KEY=dev-local-secret-key
python manage.py migrate
python manage.py runserver
```

### Execução com PostgreSQL via Docker Compose
```bash
docker compose up --build
```

### Testes e Verificações do Backend
```bash
cd backend
python manage.py check
python manage.py makemigrations --check --dry-run
python manage.py test -v 2
```

Para homologação com PostgreSQL (incluindo os testes de concorrência com `select_for_update`), configure `DB_ENGINE=postgresql` com `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` e `DB_PASSWORD`, ou acompanhe os workflows do GitHub Actions (`.github/workflows/backend-test.yml` e `.github/workflows/backend-postgres-tests.yml`).
