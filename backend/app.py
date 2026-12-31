"""Powerplay dashboard API.

Run:  python -m uvicorn app:app --host 0.0.0.0 --port 8000

Endpoints:
  GET  /api/health      -> status
  GET  /api/options     -> values for the filter dropdowns (dates, RSMs, ASMs, states, regions)
  GET  /api/dashboard   -> every dataset, filtered. Query params (all optional, lists comma-separated):
                             start=2026-12-02  end=2026-12-13
                             rsm=Amit,Prabhakar  asm=Srinivasa N  state=Karnataka,Kerala  region=TN  distributor=Heera Exports Inc
  GET  /api/customers   -> customer directory (contains personal data!). Same filters, plus
                             q=search words  store=<store_key from /api/dashboard stores>  status=Approved,Pending,Rejected,No bill  sort=date|name|...
                             desc=true  page=1  size=50
  GET  /api/retailers   -> kit retailers + activation (registrations found for their store), same filters
  GET  /api/customers.csv -> same rows as a CSV download (all pages)
  GET  /api/rewards     -> prize slots, winners and the Jio Hotstar list (approved customers without a prize), same filters
  GET  /api/rewards.xlsx -> the same as an Excel workbook (Summary, Winners, Jio Hotstar)
  POST /api/reload      -> re-read the Excel files (after you drop in new ones)
  GET  /                -> the frontend (served from ../frontend)
"""
import os
import pathlib
import threading
import time
from typing import Optional

import io

from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from data_builder import DATA_DIR, PowerplayData

app = FastAPI(title="Powerplay promo API")
app.add_middleware(CORSMiddleware, allow_origins=os.environ.get("CORS_ORIGINS", "*").split(","),
                   allow_methods=["GET", "POST"], allow_headers=["*"])

_state = {"data": None, "loaded_at": None}
_lock = threading.Lock()


def _load():
    with _lock:
        _state["data"] = PowerplayData(DATA_DIR)
        _state["loaded_at"] = time.strftime("%Y-%m-%d %H:%M")
    return _state["data"]


def data() -> PowerplayData:
    return _state["data"] or _load()


def _list(v: Optional[str]):
    return [x.strip() for x in v.split(",") if x.strip()] if v else []


@app.get("/api/health")
def health():
    return {"status": "ok", "data_dir": str(DATA_DIR), "loaded_at": _state["loaded_at"]}


@app.get("/api/options")
def options():
    opts = data().options()
    return {"loaded_at": _state["loaded_at"], **opts}


@app.get("/api/dashboard")
def dashboard(start: Optional[str] = None, end: Optional[str] = None, rsm: Optional[str] = None,
              asm: Optional[str] = None, state: Optional[str] = None, region: Optional[str] = None, distributor: Optional[str] = None):
    result = data().dashboard(_filters(start, end, rsm, asm, state, region, distributor))
    return {"loaded_at": _state["loaded_at"], **result}


def _filters(start, end, rsm, asm, state, region, distributor=None):
    return {"start": start, "end": end, "rsm": _list(rsm), "asm": _list(asm),
            "state": _list(state), "region": _list(region), "distributor": _list(distributor)}


@app.get("/api/customers")
def customers(start: Optional[str] = None, end: Optional[str] = None, rsm: Optional[str] = None,
              asm: Optional[str] = None, state: Optional[str] = None, region: Optional[str] = None, distributor: Optional[str] = None,
              q: str = "", status: Optional[str] = None, sort: str = "date", desc: bool = True,
              page: int = 1, size: int = 50, store: Optional[str] = None):
    return data().customers(_filters(start, end, rsm, asm, state, region, distributor), q, _list(status), sort, desc, page, size, store)


@app.get("/api/customers.csv")
def customers_csv(start: Optional[str] = None, end: Optional[str] = None, rsm: Optional[str] = None,
                  asm: Optional[str] = None, state: Optional[str] = None, region: Optional[str] = None, distributor: Optional[str] = None,
                  q: str = "", status: Optional[str] = None, sort: str = "date", desc: bool = True,
                  store: Optional[str] = None):
    d = data()
    out, _ = d.customer_frame(_filters(start, end, rsm, asm, state, region, distributor), q, _list(status), sort, desc, store)
    out = out.drop(columns="store_key").rename(columns={k: h for k, (_, h) in d.CUSTOMER_COLS.items()})
    buf = io.StringIO()
    out.to_csv(buf, index=False)
    return StreamingResponse(iter(["\ufeff" + buf.getvalue()]), media_type="text/csv; charset=utf-8",
                             headers={"Content-Disposition": 'attachment; filename="powerplay_customers.csv"'})


@app.get("/api/retailers")
def retailers(start: Optional[str] = None, end: Optional[str] = None, rsm: Optional[str] = None,
              asm: Optional[str] = None, state: Optional[str] = None, region: Optional[str] = None, distributor: Optional[str] = None):
    """Retailers that were sent a promo kit, and whether they are activated (have customer registrations)."""
    return data().retailers(_filters(start, end, rsm, asm, state, region, distributor))


@app.get("/api/rewards")
def rewards(start: Optional[str] = None, end: Optional[str] = None, rsm: Optional[str] = None,
            asm: Optional[str] = None, state: Optional[str] = None, region: Optional[str] = None, distributor: Optional[str] = None):
    """Reward winners (Noise earbuds, Noise watches, MMT vouchers) and the Jio Hotstar list (contains personal data!)."""
    return data().rewards(_filters(start, end, rsm, asm, state, region, distributor))


@app.get("/api/rewards.xlsx")
def rewards_xlsx(start: Optional[str] = None, end: Optional[str] = None, rsm: Optional[str] = None,
                 asm: Optional[str] = None, state: Optional[str] = None, region: Optional[str] = None, distributor: Optional[str] = None):
    """Excel workbook: Summary, Winners (one row per winner) and Jio Hotstar (approved customers without a prize)."""
    import pandas as pd
    d = data()
    r = d.rewards(_filters(start, end, rsm, asm, state, region, distributor))
    win = pd.DataFrame(r["winners"]).rename(columns={
        "prize": "Prize", "pool": "Pool", "draw": "Draw", "draw_label": "Draw date (sheet)", "draw_start": "Draw date",
        "week_label": "Week", "name": "Name", "mobile": "Mobile", "email": "Email", "store": "Store", "store_city": "Store city",
        "state": "Store state", "region": "Region", "rsm": "RSM", "distributor": "Distributor", "bill_check": "Bill check", "statuses": "Statuses in customer file",
        "sms_sent": "SMS sent", "address": "Address", "verified": "Verified", "delivery_status": "Delivery status",
        "voucher_status": "Voucher email", "fulfilment": "Stage", "skill_answer": "Skill answer (TN)", "store_winners": "Winners from this store"})
    hs = pd.DataFrame(r["hotstar"]).rename(columns=d.HOTSTAR_HEADERS)
    hs.insert(0, "Reward", "Jio Hotstar subscription")
    plan = pd.DataFrame(r["prizes"]).rename(columns={"prize": "Prize", "pool": "Pool", "draw": "Draw", "planned": "Planned",
                                                     "awarded": "Awarded", "sms": "SMS sent"})
    buf = io.BytesIO()
    with pd.ExcelWriter(buf, engine="openpyxl") as xw:
        plan.to_excel(xw, sheet_name="Summary", index=False)
        win.to_excel(xw, sheet_name="Winners", index=False)
        hs.to_excel(xw, sheet_name="Jio Hotstar", index=False)
        for ws in xw.book.worksheets:
            ws.freeze_panes = "A2"
            for col in ws.columns:
                ws.column_dimensions[col[0].column_letter].width = min(40, max(10, *(len(str(c.value or "")) for c in col[:200])) + 2)
            for row in ws.iter_rows(min_row=2):   # keep mobiles as text
                for c in row:
                    if ws.cell(1, c.column).value == "Mobile":
                        c.number_format = "@"
    return StreamingResponse(iter([buf.getvalue()]),
                             media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                             headers={"Content-Disposition": 'attachment; filename="powerplay_rewards_jio_hotstar.xlsx"'})


@app.post("/api/reload")
def reload_data():
    try:
        _load()
    except Exception as e:
        raise HTTPException(500, f"Reload failed: {e}")
    return {"status": "reloaded", "loaded_at": _state["loaded_at"]}


FRONTEND = pathlib.Path(__file__).resolve().parent.parent / "frontend"
if FRONTEND.exists():
    app.mount("/", StaticFiles(directory=FRONTEND, html=True), name="frontend")
