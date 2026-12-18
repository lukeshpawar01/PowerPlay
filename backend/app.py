"""Powerplay dashboard API.

Run:  python -m uvicorn app:app --host 0.0.0.0 --port 8000

Endpoints:
  GET  /api/health      -> status
  GET  /api/options     -> values for the filter dropdowns (dates, RSMs, ASMs, states, regions)
  GET  /api/dashboard   -> every dataset, filtered. Query params (all optional, lists comma-separated):
                             start=2026-12-02  end=2026-12-13
                             rsm=Amit,Prabhakar  asm=Srinivasa N  state=Karnataka,Kerala  region=TN
  POST /api/reload      -> re-read the Excel files (after you drop in new ones)
  GET  /                -> the frontend (served from ../frontend)
"""
import os
import pathlib
import threading
import time
from typing import Optional

from fastapi import FastAPI, HTTPException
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
              asm: Optional[str] = None, state: Optional[str] = None, region: Optional[str] = None):
    filters = {"start": start, "end": end, "rsm": _list(rsm), "asm": _list(asm),
               "state": _list(state), "region": _list(region)}
    result = data().dashboard(filters)
    return {"loaded_at": _state["loaded_at"], **result}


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
