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
| GET | `/api/options` | values for the filter dropdowns |
| GET | `/api/dashboard` | every dataset in one JSON (what the frontend uses); filters `start end rsm asm state region` |
| GET | `/api/customers` | **customer directory with names, mobiles and emails**: same filters plus `q`, `status`, `sort`, `desc`, `page`, `size` |
| GET | `/api/customers.csv` | the same customers as a CSV download |
| GET | `/api/retailers` | retailers sent a promo kit (courier tracking file) and whether each is activated, i.e. has customer registrations; same filters |
| GET | `/api/rewards` | reward winners (Noise earbuds, Noise smart watches, MMT vouchers from `Technosport_Reward Details (3).xlsx`) and the Jio Hotstar list: approved customers, one per mobile, who won none of those; same filters. Contains personal data |
| GET | `/api/rewards.xlsx` | the same as an Excel file with Summary, Winners and Jio Hotstar sheets |
| POST | `/api/reload` | re-reads the Excel files |

The API has no login. If the server is reachable from the internet, put it behind your VPN or add
auth in Nginx (basic auth), because it exposes store-level sales figures and, through the Customers module,
customer names, mobile numbers and email addresses.

## Pincode directory

Kits are placed in a state and district with `backend/reference/pincode_directory.csv`, built from the
India Post All India Pincode Directory (data.gov.in, Government Open Data License - India).
To refresh it: `cd backend/reference && python build_pincodes.py`, then `POST /api/reload` or restart the server.
