"""Builds the Powerplay dashboard datasets from the four workbooks in 'PowerPlay Data'.

Run: python build_data.py   (writes JSON files into ./data, one per dataset)
Each file is {rows, meta}; meta carries this script's text so every number can be traced.
"""
import json, re, pathlib
import pandas as pd

SRC = pathlib.Path(__file__).resolve().parent.parent / "PowerPlay Data"
OUT = pathlib.Path(__file__).resolve().parent / "data"
OUT.mkdir(exist_ok=True)
CODE = pathlib.Path(__file__).read_text(encoding="utf-8")

PROMO = SRC / "Powerplay_Promo_All_Data_2-13Dec2026.xlsx"
FORM = SRC / "Power Play offer .xlsx"
TRACK = SRC / "Retailers Tracking Details Updated.xlsx"


def save(name, rows, inputs):
    meta = [{"label": "build_data.py", "value": CODE, "type": "code", "lang": "python"},
            {"label": "Input", "value": inputs}]
    (OUT / f"{name}.json").write_text(json.dumps({"rows": rows, "meta": meta}, ensure_ascii=False, default=str), encoding="utf-8")
    print(name, len(rows))


def recs(df):
    return json.loads(df.to_json(orient="records"))


# ---------- Customer registrations (2-13 Dec) ----------
c = pd.read_excel(PROMO, sheet_name="All Customer Data")
c["day"] = c["Date"].dt.strftime("%Y-%m-%d")
c["Store State"] = c["Store State"].fillna("Unknown").str.strip()
c["store_key"] = c["Store Name"].astype(str).str.lower().str.replace(r"[^a-z0-9]", "", regex=True) + "|" + c["Store Pincode"].astype(str)

st = c["Approval Status"]
c["approved"] = (st == "Approved").astype(int)
c["pending"] = (st == "Pending").astype(int)
c["rejected"] = (st == "Rejected").astype(int)
c["completed"] = (c["Completed"] == "Yes").astype(int)
c["not_completed"] = 1 - c["completed"]

# Daily funnel
d = c.groupby("day").agg(registrations=("Mobile", "size"), completed=("completed", "sum"),
                         approved=("approved", "sum"), pending=("pending", "sum"),
                         rejected=("rejected", "sum"), not_completed=("not_completed", "sum")).reset_index()

# Branding audits per day (form) joined onto the same calendar
f = pd.read_excel(FORM, sheet_name=0).dropna(how="all", axis=1)
f.columns = [x.strip() for x in f.columns]
f = f.dropna(subset=["Shop Name"])
f["day"] = f["Timestamp"].dt.strftime("%Y-%m-%d")
fb = f.groupby("day").size().rename("branding_audits").reset_index()
# Days after 13 Dec have no registration file yet: those cells stay null, not zero
d = d.merge(fb, on="day", how="outer").sort_values("day")
d["branding_audits"] = d["branding_audits"].fillna(0)
for k in ["registrations", "completed", "approved", "pending", "rejected", "not_completed", "branding_audits"]:
    d[k] = d[k].astype("Int64")
save("daily", recs(d), "Powerplay_Promo_All_Data_2-13Dec2026.xlsx › All Customer Data (Date column); Power Play offer .xlsx › Form Responses 1 (Timestamp)")

# Totals
cust_regs = c.groupby("Mobile").size()
kp = {
    "registrations": int(len(c)),
    "unique_customers": int(c["Mobile"].nunique()),
    "repeat_customers": int((cust_regs > 1).sum()),
    "completed": int(c["completed"].sum()),
    "approved": int(c["approved"].sum()),
    "pending": int(c["pending"].sum()),
    "rejected": int(c["rejected"].sum()),
    "not_completed": int(c["not_completed"].sum()),
    "stores": int(c["store_key"].nunique()),
    "states": int(c["Store State"].nunique()),
    "skus_purchased": int(c["SKUs Purchased"].sum()),
    "avg_skus_per_bill": round(float(c["SKUs Purchased"].mean()), 2),
}

# States
s = c.groupby("Store State").agg(stores=("store_key", "nunique"), registrations=("Mobile", "size"),
                                 completed=("completed", "sum"), approved=("approved", "sum"),
                                 pending=("pending", "sum"), rejected=("rejected", "sum")).reset_index()
s = s.rename(columns={"Store State": "state"}).sort_values("registrations", ascending=False)
s["regs_per_store"] = (s["registrations"] / s["stores"]).round(2)
s["completion_rate"] = (s["completed"] / s["registrations"]).round(4)
save("states", recs(s), "Powerplay_Promo_All_Data_2-13Dec2026.xlsx › All Customer Data, grouped by Store State")

# Stores (top 40 by registrations); store = typed name + pincode, most common spelling shown
names = c.groupby("store_key")["Store Name"].agg(lambda x: str(x.mode().iloc[0]).strip())
g = c.groupby("store_key").agg(city=("Store City", "first"), state=("Store State", "first"),
                               registrations=("Mobile", "size"), completed=("completed", "sum"),
                               approved=("approved", "sum"), pending=("pending", "sum"),
                               skus=("SKUs Purchased", "sum")).reset_index()
g["store"] = g["store_key"].map(names).str.title()
g["city"] = g["city"].str.title()
g = g.sort_values(["registrations", "completed"], ascending=False)
# store-concentration
tot = g["registrations"].sum()
kp["stores_1_reg"] = int((g["registrations"] == 1).sum())
kp["top100_share"] = round(float(g["registrations"].head(100).sum() / tot), 4)
top = g.head(40).copy()
top["rank"] = range(1, len(top) + 1)
top["completion_rate"] = (top["completed"] / top["registrations"]).round(4)
save("stores", recs(top[["rank", "store", "city", "state", "registrations", "completed", "approved", "pending", "completion_rate", "skus"]]),
     "Powerplay_Promo_All_Data_2-13Dec2026.xlsx › All Customer Data, grouped by store name + pincode (top 40)")

# Store depth buckets
bins = [0, 1, 2, 4, 9, 10_000]
labels = ["1 registration", "2", "3–4", "5–9", "10+"]
g["bucket"] = pd.cut(g["registrations"], bins=bins, labels=labels)
b = g.groupby("bucket", observed=False).agg(stores=("store_key", "size"), registrations=("registrations", "sum")).reset_index()
b["order"] = range(len(b))
save("store_depth", recs(b), "Powerplay_Promo_All_Data_2-13Dec2026.xlsx › All Customer Data, stores bucketed by registrations")

# Basket size
bk = c.groupby("SKUs Purchased").size().rename("registrations").reset_index().rename(columns={"SKUs Purchased": "skus_per_bill"})
save("basket", recs(bk), "Powerplay_Promo_All_Data_2-13Dec2026.xlsx › All Customer Data (SKUs Purchased)")

# ---------- Retail branding form ----------
f["asm"] = f["Asm /Executive"].astype(str).str.replace('"', "").str.strip().str.title()
f["distributor"] = f["Under Which Distributor"].astype(str).str.strip().str.title()
f["rsm"] = f["RSM"].astype(str).str.strip().str.title()
a = f.groupby(["asm", "rsm"]).agg(audits=("Shop Name", "size"), distributors=("distributor", "nunique"),
                                  first_day=("day", "min"), last_day=("day", "max"),
                                  active_days=("day", "nunique")).reset_index().sort_values("audits", ascending=False)
save("asm", recs(a), "Power Play offer .xlsx › Form Responses 1, grouped by ASM / Executive")
dd = f.groupby(["distributor", "rsm"]).agg(audits=("Shop Name", "size"), asms=("asm", "nunique")).reset_index().sort_values("audits", ascending=False)
save("distributors", recs(dd), "Power Play offer .xlsx › Form Responses 1, grouped by distributor")
kp["branding_audits"] = int(len(f))
kp["branding_asms"] = int(f["asm"].nunique())
kp["branding_distributors"] = int(f["distributor"].nunique())
kp["branding_dup_phones"] = int(f["Retailer Phone Number"].duplicated().sum())

# ---------- Kit dispatch tracking ----------
def bucket(sv):
    if pd.isna(sv) or not str(sv).strip():
        return "no_status"
    t = str(sv).strip().lower()
    if t == "delivered":
        return "delivered"
    if t == "out for delivery":
        return "out_for_delivery"
    if t.startswith("rto") or "not delivered" in t or "undelivered" in t or "incomplete" in t:
        return "failed_rto"
    return "in_transit"   # in transit, received/at destination, accepted, pickup rescheduled

rows = []
for hub, df in pd.read_excel(TRACK, sheet_name=None, dtype=str).items():
    sc = df.columns[[i for i, col in enumerate(df.columns) if col.strip() == "Status"][0]]   # main retailer list only
    idcol = [col for col in df.columns if any(k in col.lower() for k in ["awb", "docket", "c/n", "barcode"])][0]
    df = df[df[idcol].notna()]
    cnt = df[sc].map(bucket).value_counts()
    r = {"hub": hub, "shipped": int(len(df))}
    for k in ["delivered", "out_for_delivery", "in_transit", "failed_rto", "no_status"]:
        r[k] = int(cnt.get(k, 0))
    r["delivery_rate"] = round(r["delivered"] / r["shipped"], 4)
    rows.append(r)
rows.sort(key=lambda r: -r["shipped"])
save("dispatch", rows, "Retailers Tracking Details Updated.xlsx, one sheet per hub; main retailer list (first Status column). Status grouped: in transit = In Transit / Received or At Destination / Accepted / Pickup Rescheduled; failed/RTO = RTO, Not Delivered, Undelivered, Incomplete Address")
kp["kits_shipped"] = sum(r["shipped"] for r in rows)
kp["kits_delivered"] = sum(r["delivered"] for r in rows)
kp["kits_failed"] = sum(r["failed_rto"] for r in rows)

save("kpis", [kp], "All four workbooks in PowerPlay Data")
