# Powerplay promo dashboard

```
PowerPlay/
├── backend/              Python API (FastAPI) – reads the Excel files
│   ├── app.py            API routes, also serves the frontend
│   ├── data_builder.py   all cleaning + aggregation logic
│   └── requirements.txt
└── frontend/             static site (HTML + CSS + D3)
    ├── index.html
    ├── styles.css
    ├── app.js            fetches /api/dashboard and draws the charts
    └── config.js         API_BASE – where the backend lives
```

## Run locally

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate          # Linux/Mac: source .venv/bin/activate
pip install -r requirements.txt
set POWERPLAY_DATA_DIR=C:\Users\IT\Desktop\PowerPlay Data     # Linux: export POWERPLAY_DATA_DIR=/srv/powerplay-data
uvicorn app:app --host 0.0.0.0 --port 8000
```

Open http://localhost:8000. The backend serves the frontend too.

## Deploy on your server

**Option A: one server (simplest).** Copy the whole `PowerPlay/` folder plus the 4 Excel files to the server,
set `POWERPLAY_DATA_DIR`, and run uvicorn behind Nginx (or as a systemd service):

```bash
uvicorn app:app --host 127.0.0.1 --port 8000 --workers 2
```

Nginx:
```nginx
server {
    listen 80;
    server_name dashboard.yourdomain.com;
    location / { proxy_pass http://127.0.0.1:8000; }
}
```

**Option B: separate frontend host.** Upload `frontend/` to any static host (Nginx, S3, Netlify).
In `frontend/config.js` set `window.API_BASE = "https://api.yourdomain.com"`, and on the backend
set `CORS_ORIGINS=https://dashboard.yourdomain.com`.

## Updating the data

Replace the Excel files in `POWERPLAY_DATA_DIR` (keep the same file names, or edit them at the
top of `data_builder.py`), then:

```bash
curl -X POST http://localhost:8000/api/reload
```

## API

| Method | Path | Returns |
|---|---|---|
| GET | `/api/health` | status, data folder, last load time |
| GET | `/api/dashboard` | every dataset in one JSON (what the frontend uses) |
| GET | `/api/dataset/{name}` | one dataset: `kpis`, `rates`, `daily`, `states`, `stores`, `store_depth`, `basket`, `asm`, `distributors`, `rsm`, `dispatch` |
| POST | `/api/reload` | re-reads the Excel files |

The API has no login. If the server is reachable from the internet, put it behind your VPN or add
auth in Nginx (basic auth), because it exposes store-level sales figures.
