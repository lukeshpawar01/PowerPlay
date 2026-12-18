"""Reads the four Powerplay workbooks once, links them by territory, and builds the
dashboard for any combination of filters (date range, RSM, ASM, state, region).

How the files are linked (they share no common ID):
  * Customer file  -> has date, store, state, region, pincode. No RSM/ASM.
  * Branding form  -> has date, ASM, RSM, distributor, shop name. No state.
  * Courier sheets -> have hub, address/pincode, status. No RSM/ASM.
  Branding shops are matched to customer stores by name to find which state each
  RSM and ASM works in ("territory"). Courier kits get a state from their pincode
  (looked up in the customer file), the state named in the address, or the hub.

The workbook folder is set by POWERPLAY_DATA_DIR (default: ../../PowerPlay Data).
"""
import os
import pathlib
import re

import pandas as pd

DEFAULT_DIR = pathlib.Path(__file__).resolve().parent.parent.parent / "PowerPlay Data"
DATA_DIR = pathlib.Path(os.environ.get("POWERPLAY_DATA_DIR", DEFAULT_DIR))

PROMO_FILE = "Powerplay_Promo_All_Data_2-13Dec2026.xlsx"
FORM_FILE = "Power Play offer .xlsx"
TRACK_FILE = "Retailers Tracking Details Updated.xlsx"

RSM_ORDER = ["Amit", "Akhilesh", "Prabhakar", "Samarpan"]

# States with no branding-form match get an RSM by geography. Edit if wrong.
STATE_RSM_ASSUMED = {
    "Gujarat": "Samarpan", "Goa": "Samarpan",
    "Haryana": "Akhilesh", "Himachal Pradesh": "Akhilesh", "Chandigarh": "Akhilesh",
    "Pondicherry": "Prabhakar", "Kerala": "Prabhakar",
    "Sikkim": "Amit", "Nagaland": "Amit", "Andaman and Nico.In.": "Amit",
    "Arunachal Pradesh": "Amit", "Meghalaya": "Amit", "Manipur": "Amit", "Mizoram": "Amit",
}
# Courier hubs whose sheets have no pincode or address
HUB_DEFAULT_STATE = {"Jammu": "Jammu and Kashmir", "Assam": "Assam", "Punjab": "Punjab"}

_norm = lambda s: re.sub(r"[^a-z0-9]", "", str(s).lower())


# Sales zones. Edit here to move a state to another zone.
REGIONS = ["North", "South", "East", "West"]
STATE_REGION = {
    # North
    "Delhi": "North", "Punjab": "North", "Haryana": "North", "Himachal Pradesh": "North",
    "Jammu and Kashmir": "North", "Uttar Pradesh": "North", "Uttarakhand": "North",
    "Rajasthan": "North", "Chandigarh": "North",
    # South
    "Andhra Pradesh": "South", "Karnataka": "South", "Kerala": "South", "Tamil Nadu": "South",
    "Telangana": "South", "Pondicherry": "South", "Andaman and Nico.In.": "South",
    # East (incl. North-East)
    "West Bengal": "East", "Odisha": "East", "Bihar": "East", "Jharkhand": "East", "Assam": "East",
    "Tripura": "East", "Sikkim": "East", "Nagaland": "East", "Arunachal Pradesh": "East",
    "Meghalaya": "East", "Manipur": "East", "Mizoram": "East",
    # West (incl. Central)
    "Maharashtra": "West", "Gujarat": "West", "Goa": "West", "Madhya Pradesh": "West", "Chattisgarh": "West",
}


def region_of(state):
    return STATE_REGION.get(state, "Other")


def _records(df):
    df = df.astype(object).where(pd.notna(df), None)
    return df.to_dict(orient="records")


def _bucket(value):
    if value is None or pd.isna(value) or not str(value).strip():
        return "no_status"
    t = str(value).strip().lower()
    if t == "delivered":
        return "delivered"
    if t == "out for delivery":
        return "out_for_delivery"
    if t.startswith("rto") or "not delivered" in t or "undelivered" in t or "incomplete" in t:
        return "failed_rto"
    return "in_transit"


class PowerplayData:
    """Raw data loaded once; call .dashboard(filters) for filtered aggregates."""

    def __init__(self, data_dir=DATA_DIR):
        self.data_dir = pathlib.Path(data_dir)
        self._load_customers()
        self._load_form()
        self._build_territories()
        self._load_dispatch()

    # ------------------------------------------------------------ loading
    def _load_customers(self):
        c = pd.read_excel(self.data_dir / PROMO_FILE, sheet_name="All Customer Data")
        c["day"] = c["Date"].dt.strftime("%Y-%m-%d")
        c["state"] = c["Store State"].fillna("Unknown").astype(str).str.strip()
        c["region"] = c["state"].map(region_of)
        c["store_key"] = c["Store Name"].map(_norm) + "|" + c["Store Pincode"].astype(str)
        st = c["Approval Status"]
        c["approved"] = (st == "Approved").astype(int)
        c["pending"] = (st == "Pending").astype(int)
        c["rejected"] = (st == "Rejected").astype(int)
        c["completed"] = (c["Completed"] == "Yes").astype(int)
        c["not_completed"] = 1 - c["completed"]
        self.c = c

    def _load_form(self):
        f = pd.read_excel(self.data_dir / FORM_FILE, sheet_name=0).dropna(how="all", axis=1)
        f.columns = [x.strip() for x in f.columns]
        f = f.dropna(subset=["Shop Name"]).copy()
        f["day"] = f["Timestamp"].dt.strftime("%Y-%m-%d")
        f["asm"] = f["Asm /Executive"].astype(str).str.replace('"', "").str.strip().str.title()
        f["distributor"] = f["Under Which Distributor"].astype(str).str.strip().str.title()
        f["rsm"] = f["RSM"].astype(str).str.strip().str.title()
        self.f = f

    def _build_territories(self):
        c, f = self.c, self.f
        store_state = c.dropna(subset=["Store Name"]).assign(nk=lambda x: x["Store Name"].map(_norm)).groupby("nk")["state"].agg(lambda x: x.mode().iloc[0])
        f["matched_state"] = f["Shop Name"].map(_norm).map(store_state)
        m = f.dropna(subset=["matched_state"])

        # state -> RSM: RSM with most matched branding shops in that state
        state_rsm, state_src = {}, {}
        for state, grp in m.groupby("matched_state"):
            state_rsm[state] = grp["rsm"].value_counts().index[0]
            state_src[state] = "matched"
        for state in c["state"].unique():
            if state not in state_rsm:
                state_rsm[state] = STATE_RSM_ASSUMED.get(state, "Unassigned")
                state_src[state] = "assumed"
        self.state_rsm, self.state_src = state_rsm, state_src

        # ASM -> home state: most-matched state among states that belong to the ASM's own RSM
        asm_rsm = f.groupby("asm")["rsm"].agg(lambda x: x.mode().iloc[0]).to_dict()
        asm_state = {}
        for asm, rsm in asm_rsm.items():
            sub = m[m["asm"] == asm]
            own = sub[sub["matched_state"].map(state_rsm) == rsm]
            pick = own if len(own) else sub
            asm_state[asm] = pick["matched_state"].value_counts().index[0] if len(pick) else "Unknown"
        self.asm_rsm, self.asm_state = asm_rsm, asm_state
        f["state"] = f["asm"].map(asm_state)
        f["region"] = f["state"].map(region_of)

    def _load_dispatch(self):
        c = self.c
        pin_state = c.groupby(c["Store Pincode"].astype(str))["state"].agg(lambda x: x.mode().iloc[0]).to_dict()
        pre_state = c.groupby(c["Store Pincode"].astype(str).str[:3])["state"].agg(lambda x: x.mode().iloc[0]).to_dict()
        state_names = sorted(set(c["state"]) | {"Chandigarh", "Haryana"}, key=len, reverse=True)

        def locate(hub, pincode, address):
            pins = re.findall(r"\b(\d{6})\b", " ".join(str(v) for v in (pincode, address) if isinstance(v, str)))
            for p in pins:
                if p in pin_state:
                    return pin_state[p]
            for p in pins:
                if p[:3] in pre_state:
                    return pre_state[p[:3]]
            text = str(address).upper() if isinstance(address, str) else ""
            for s in state_names:
                if s.upper() in text:
                    return "Punjab" if s == "Chandigarh" else s
            return HUB_DEFAULT_STATE.get(hub, "Unknown")

        rows = []
        for hub, df in pd.read_excel(self.data_dir / TRACK_FILE, sheet_name=None, dtype=str).items():
            status_cols = [col for col in df.columns if col.strip() == "Status"]
            id_cols = [col for col in df.columns if any(k in col.lower() for k in ["awb", "docket", "c/n", "barcode"])]
            if not status_cols or not id_cols:
                continue
            df = df[df[id_cols[0]].notna()]
            pin_col = next((col for col in df.columns if "pin" in col.lower()), None)
            addr_col = next((col for col in df.columns if col.lower().startswith("address")), None)
            for _, r in df.iterrows():
                state = locate(hub, r.get(pin_col) if pin_col else None, r.get(addr_col) if addr_col else None)
                rows.append({"hub": hub, "state": state, "status": _bucket(r[status_cols[0]])})
        d = pd.DataFrame(rows)
        d["rsm"] = d["state"].map(self.state_rsm).fillna("Unassigned")
        d["region"] = d["state"].map(region_of)
        self.d = d

    # ------------------------------------------------------------ filter options
    def options(self):
        days = sorted(set(self.c["day"]) | set(self.f["day"]))
        states = sorted(set(self.c["state"]) | set(self.d["state"]) - {"Unknown"})
        return {
            "date_min": days[0], "date_max": days[-1],
            "reg_date_min": self.c["day"].min(), "reg_date_max": self.c["day"].max(),
            "rsms": [r for r in RSM_ORDER if r in set(self.asm_rsm.values())],
            "asms": sorted([{"asm": a, "rsm": r, "state": self.asm_state[a]} for a, r in self.asm_rsm.items()],
                           key=lambda x: x["asm"]),
            "states": [{"state": s, "region": region_of(s), "rsm": self.state_rsm.get(s, "Unassigned"),
                        "territory": self.state_src.get(s, "assumed")} for s in states],
            "regions": REGIONS,
        }

    # ------------------------------------------------------------ filtering
    def _filter(self, f):
        start, end = f.get("start"), f.get("end")
        rsm, asm, state, region = f.get("rsm") or [], f.get("asm") or [], f.get("state") or [], f.get("region") or []

        # states allowed by RSM / ASM territory
        allowed = None
        if rsm:
            allowed = {s for s, r in self.state_rsm.items() if r in rsm}
        if asm:
            a_states = {self.asm_state[a] for a in asm if a in self.asm_state}
            allowed = a_states if allowed is None else allowed & a_states
        if state:
            allowed = set(state) if allowed is None else allowed & set(state)

        def by_geo(df):
            if allowed is not None:
                df = df[df["state"].isin(allowed)]
            if region:
                df = df[df["region"].isin(region)]
            return df

        def by_date(df):
            if start:
                df = df[df["day"] >= start]
            if end:
                df = df[df["day"] <= end]
            return df

        c = by_date(by_geo(self.c))
        fm = by_date(self.f)
        if rsm:
            fm = fm[fm["rsm"].isin(rsm)]
        if asm:
            fm = fm[fm["asm"].isin(asm)]
        if state:
            fm = fm[fm["state"].isin(state)]
        if region:
            fm = fm[fm["region"].isin(region)]
        d = by_geo(self.d)  # courier sheets have no reliable dates
        return c, fm, d

    # ------------------------------------------------------------ aggregates
    def dashboard(self, filters=None):
        filters = filters or {}
        c, f, d = self._filter(filters)
        div = lambda a, b: (a / b) if b else None

        # daily calendar (registrations + audits)
        daily = c.groupby("day").agg(
            registrations=("Mobile", "size"), completed=("completed", "sum"), approved=("approved", "sum"),
            pending=("pending", "sum"), rejected=("rejected", "sum"), not_completed=("not_completed", "sum"),
        ).reset_index()
        aud = f.groupby("day").size().rename("branding_audits").reset_index()
        daily = daily.merge(aud, on="day", how="outer").sort_values("day")
        daily["branding_audits"] = daily["branding_audits"].fillna(0)
        daily_rows = [{k: (v if k == "day" or v is None else int(v)) for k, v in r.items()} for r in _records(daily)]

        # states
        states = c.groupby("state").agg(
            stores=("store_key", "nunique"), registrations=("Mobile", "size"), completed=("completed", "sum"),
            approved=("approved", "sum"), pending=("pending", "sum"), rejected=("rejected", "sum"),
        ).reset_index().sort_values("registrations", ascending=False)
        states["rsm"] = states["state"].map(self.state_rsm)
        states["region"] = states["state"].map(region_of)
        states["regs_per_store"] = (states["registrations"] / states["stores"]).round(2)
        states["completion_rate"] = (states["completed"] / states["registrations"]).round(4)

        # stores
        if len(c):
            names = c.groupby("store_key")["Store Name"].agg(
                lambda x: str(x.dropna().mode().iloc[0]).strip() if x.notna().any() else "(no name)")
            g = c.groupby("store_key").agg(
                city=("Store City", "first"), state=("state", "first"), registrations=("Mobile", "size"),
                completed=("completed", "sum"), approved=("approved", "sum"), pending=("pending", "sum"),
            ).reset_index()
            g["store"] = g["store_key"].map(names).str.title()
            g["city"] = g["city"].astype(str).str.title()
            g = g.sort_values(["registrations", "completed"], ascending=False)
        else:
            g = pd.DataFrame(columns=["store_key", "city", "state", "registrations", "completed", "approved", "pending", "store"])
        top = g.head(40).copy()
        top["rank"] = range(1, len(top) + 1)
        top["completion_rate"] = (top["completed"] / top["registrations"]).astype(float).round(4) if len(top) else []
        stores = top[["rank", "store", "city", "state", "registrations", "completed", "approved", "pending", "completion_rate"]]

        # store depth
        labels = ["1 registration", "2", "3–4", "5–9", "10+"]
        g = g.copy()
        g["registrations"] = g["registrations"].astype(int)
        g["bucket"] = pd.cut(g["registrations"], bins=[0, 1, 2, 4, 9, 10**6], labels=labels)
        depth = g.groupby("bucket", observed=False).agg(stores=("store_key", "size"), registrations=("registrations", "sum")).reset_index()
        depth["bucket"] = depth["bucket"].astype(str)
        ts, tr = depth["stores"].sum(), depth["registrations"].sum()
        depth["store_share"] = (depth["stores"] / ts).round(4) if ts else 0.0
        depth["reg_share"] = (depth["registrations"] / tr).round(4) if tr else 0.0

        basket = c.groupby("SKUs Purchased").size().rename("registrations").reset_index().rename(columns={"SKUs Purchased": "skus_per_bill"})

        # field execution
        asm = f.groupby(["asm", "rsm"]).agg(audits=("Shop Name", "size"), distributors=("distributor", "nunique"),
                                             active_days=("day", "nunique")).reset_index().sort_values("audits", ascending=False)
        asm["state"] = asm["asm"].map(self.asm_state)
        dist = f.groupby(["distributor", "rsm"]).agg(audits=("Shop Name", "size"), asms=("asm", "nunique")).reset_index().sort_values("audits", ascending=False)
        rsm = asm.groupby("rsm").agg(audits=("audits", "sum"), asms=("asm", "size")).reset_index().sort_values("audits", ascending=False)

        # dispatch by hub
        disp = []
        for hub, grp in d.groupby("hub"):
            cnt = grp["status"].value_counts()
            row = {"hub": hub, "shipped": int(len(grp))}
            for k in ["delivered", "out_for_delivery", "in_transit", "failed_rto", "no_status"]:
                row[k] = int(cnt.get(k, 0))
            row["delivery_rate"] = round(row["delivered"] / row["shipped"], 4)
            disp.append(row)
        disp.sort(key=lambda r: -r["shipped"])

        kp = {
            "registrations": int(len(c)), "unique_customers": int(c["Mobile"].nunique()),
            "completed": int(c["completed"].sum()), "approved": int(c["approved"].sum()),
            "pending": int(c["pending"].sum()), "rejected": int(c["rejected"].sum()),
            "not_completed": int(c["not_completed"].sum()),
            "stores": int(c["store_key"].nunique()), "states": int(c["state"].nunique()),
            "avg_skus_per_bill": round(float(c["SKUs Purchased"].mean()), 2) if len(c) else None,
            "branding_audits": int(len(f)), "branding_asms": int(f["asm"].nunique()),
            "branding_dup_phones": int(f["Retailer Phone Number"].duplicated().sum()),
            "kits_shipped": int(len(d)), "kits_delivered": int((d["status"] == "delivered").sum()),
            "kits_failed": int((d["status"] == "failed_rto").sum()),
        }

        reg_days = [x for x in daily_rows if x["registrations"] is not None]
        aud_days = [x for x in daily_rows if x["branding_audits"]]
        peak_p = max(reg_days, key=lambda x: x["pending"]) if reg_days else None
        peak_a = max(aud_days, key=lambda x: x["branding_audits"]) if aud_days else None
        single = depth[depth["bucket"] == "1 registration"]
        ten = depth[depth["bucket"] == "10+"]
        worst = min(disp, key=lambda r: r["delivery_rate"]) if disp else None
        most_rto = max(disp, key=lambda r: r["failed_rto"]) if disp else None
        rates = {
            "completion_rate": div(kp["completed"], kp["registrations"]),
            "approval_rate": div(kp["approved"], kp["completed"]),
            "dropoff_rate": div(kp["not_completed"], kp["registrations"]),
            "kit_delivery_rate": div(kp["kits_delivered"], kp["kits_shipped"]),
            "pending_peak": peak_p["pending"] if peak_p else None,
            "pending_peak_day": peak_p["day"] if peak_p else None,
            "approved_on_peak": peak_p["approved"] if peak_p else None,
            "audit_peak": peak_a["branding_audits"] if peak_a else None,
            "audit_peak_day": peak_a["day"] if peak_a else None,
            "last_reg_day": self.c["day"].max(),
            "single_store_share": float(single["store_share"].iloc[0]) if len(single) else None,
            "top_stores": int(ten["stores"].iloc[0]) if len(ten) else 0,
            "top_stores_reg_share": float(ten["reg_share"].iloc[0]) if len(ten) else None,
            "worst_hub": worst["hub"] if worst else None, "worst_hub_rate": worst["delivery_rate"] if worst else None,
            "rto_hub": most_rto["hub"] if most_rto and most_rto["failed_rto"] else None,
        }

        return {
            "filters": filters, "kpis": kp, "rates": rates, "daily": daily_rows,
            "states": _records(states), "stores": _records(stores), "store_depth": _records(depth),
            "basket": _records(basket), "asm": _records(asm), "distributors": _records(dist),
            "rsm": _records(rsm), "rsm_order": RSM_ORDER, "dispatch": disp,
        }


def build_dashboard(data_dir=DATA_DIR, filters=None):
    return PowerplayData(data_dir).dashboard(filters)


if __name__ == "__main__":
    p = PowerplayData()
    import json
    print(json.dumps(p.options(), indent=1)[:3000])
    print(p.dashboard({"rsm": ["Amit"]})["kpis"])
