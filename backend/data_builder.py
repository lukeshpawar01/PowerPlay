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
import difflib
import re

import pandas as pd

DEFAULT_DIR = pathlib.Path(__file__).resolve().parent.parent.parent / "PowerPlay Data"
DATA_DIR = pathlib.Path(os.environ.get("POWERPLAY_DATA_DIR", DEFAULT_DIR))

PROMO_FILE = "Powerplay_Promo_All_Data_2-13Dec2026.xlsx"
# Later update (optional). Only dates AFTER the promo file's last day are taken from it, so 2-13 Dec stays as above:
#   sheet "Customers 21-27 Dec"            full customer rows, same columns as "All Customer Data"
#   sheets "Jio Subscription..." and "Pending Approval..."   one row per customer: approved (not a winner) or pending.
#       Used only for days between the promo file and the full rows (14-20 Dec). They have no rejected or
#       incomplete entries and no SKU counts, so those days are marked partial on the dashboard.
#   sheet "Other Winners..."               reward winners; new ones fill the empty draw slots of the reward workbook
UPDATE_FILE = "Powerplay data.xlsx"
PARTIAL_SOURCE = "Jio / pending lists (approved and pending customers only)"
# Full customer export for 14-20 Dec (same columns as "All Customer Data", Date like "14-Dec-26"). Its days replace the
# Jio / pending list rows above, so those days are no longer partial.
WEEK_FILE = "Powerplay data 14-20 Dec - Sheet1.csv"
FORM_FILE = "Power Play offer .xlsx"
TRACK_FILE = "Retailers Tracking Details Updated.xlsx"
# Newer DTDC poster-kit tracking (one sheet, "Source" = distributor or hub). When present it replaces TRACK_FILE as the
# kit list; TRACK_FILE is then read only to keep each kit's hub (matched by AWB / docket number).
DTDC_FILE = "DTDC_Techno SportsTracking - Poster Tracking.csv"
# India Post pincode directory (pincode -> district, state); rebuild with reference/build_pincodes.py
REWARD_FILE = "Technosport_Reward Details (3).xlsx"   # winners: Noise earbuds, Noise watches, MMT vouchers
REWARD_SHEETS = [("Noise Ear Buds", "Noise earbuds"), ("Noise Smart Watches", "Noise smart watch"), ("MMT Weekly", "MMT voucher")]
PINCODE_FILE = pathlib.Path(__file__).resolve().parent / "reference" / "pincode_directory.csv"

RSM_ORDER = ["Amit", "Akhilesh", "Prabhakar", "Samarpan"]

# ------------------------------------------------------------ distributors
# Distributor -> state list from the sales team. Distributors it does not list but that sent promo kits are added with
# the states their kits went to. Inactive ones are left out.
DIST_FILE = "TD Distributors - State Mapping.xlsx"
DIST_INACTIVE = {"Krishna Marketing", "KC Garments", "Jodhpur Apparels", "Test Textiles"}
UNASSIGNED = "Unassigned"
# BO retailer list (retailer -> distributor), the compact file the BO_data notebook writes to Dropbox /Power BI.
# Used for stores no kit links to. Distributors not active this quarter are ignored.
BO_FILE = "TD_BO_dashboard.csv.gz"
BO_INACTIVE = {"KC Garments", "Krishna", "Savo Investments", "Sports & Paper House", "Sri Sai Durga Traders - Bhadrachalam"}
BO_FUZZY = 0.9   # name similarity for a BO match when the name is not the same or contained
# distributors only in the branding form (no kits, not in the mapping): state and the pincode areas of their audited
# shops. Customer stores there whose name matches one of their audited shops are theirs (unless a kit links the store
# to another distributor). They do not count for the one-distributor-per-state rule.
AUDIT_DISTRIBUTORS = {
    "Jeyaram Agency": ("Tamil Nadu", ("627", "628")),               # Tirunelveli, Thoothukudi
    "Sri Sai Durga Trader - Jeypore": ("Odisha", ("764",)),        # Koraput (Jeypore, Kotpad)
}
# names used in the kit list (Source) and the branding form -> the name shown on the dashboard
DIST_ALIASES = {
    "Amber": "Amber Marketing", "Bk Enterprises": "BK Enterprises", "Creative Marketing": "Creative Marketing Group",
    "EM BEE": "EM Bee Sports", "Gandhi": "Gandhi Creation", "Gaurav": "Gaurav Trading Company",
    "Heera": "Heera Exports Inc", "Heera Export": "Heera Exports Inc", "Heera Export, M S Shree Ram Hosiery": "Heera Exports Inc",
    "Indigo fashion": "Indigo Fashions", "Indigo Fashion": "Indigo Fashions",
    "Ishwar Sports": "Ishwar Sports & Fitness", "Ishwar Sports And Fitness": "Ishwar Sports & Fitness",
    "Kanchan": "Kanchan Sales Corporation", "M S Shree Ram Hosiery": "Shree Ram Hosiery",
    "MD Creations": "MD Creation", "Md Creation": "MD Creation", "Mukesh Readymade": "Mukesh Readymade Stores",
    "Noble": "Noble Sports", "Om Sri Satnam": "Om Sri Satnam Sakhi Traders", "Om Sri Satnam Saki Traders": "Om Sri Satnam Sakhi Traders",
    "Radhe Radhe": "Radhe Radhe Apparels", "Rm Readymade": "RM Readymades", "SH Hosiery": "S H Hosiery",
    "Shivaani Sports, Jeyaram Agency": "Shivaani Sports", "Singh Sports": "Singh Sports & Distributors",
    "Singh Sports And Distributors": "Singh Sports & Distributors",
    "Sri Sai Enterprise": "Virat Sports Wear",            # same distributor in Andhra Pradesh, shown as Virat Sports Wear
    "Tirupati": "Tirupati Enterprises",
    # kit-list distributors the state mapping does not list (added with their kit states)
    "BK Enterprises": "BK Enterprises", "Dhoot & Co.": "Dhoot & Co.", "Arti Hosiery": "Arti Hosiery",
    "Kripal Traders": "Kripal Traders", "Bismi Tex": "Bismi Tex", "U S Urbanic": "U S Urbanic",
}

# States with no branding-form match get an RSM by geography. Edit if wrong.
STATE_RSM_ASSUMED = {
    "Gujarat": "Samarpan", "Goa": "Samarpan", "Dadra and Nagar Haveli and Daman and Diu": "Samarpan",
    "Haryana": "Akhilesh", "Himachal Pradesh": "Akhilesh", "Chandigarh": "Akhilesh",
    "Pondicherry": "Prabhakar", "Kerala": "Prabhakar",
    "Sikkim": "Amit", "Nagaland": "Amit", "Andaman and Nico.In.": "Amit",
    "Arunachal Pradesh": "Amit", "Meghalaya": "Amit", "Manipur": "Amit", "Mizoram": "Amit",
}
# Courier hubs whose sheets have no pincode or address; used only when nothing else places a kit
HUB_DEFAULT_STATE = {"Jammu": "Jammu and Kashmir", "Assam": "Assam"}  # single-state hubs only

_norm = lambda s: re.sub(r"[^a-z0-9]", "", str(s).lower())


# Sales zones. Edit here to move a state to another zone.
REGIONS = ["North", "South", "East", "West"]
STATE_REGION = {
    # North
    "Delhi": "North", "Punjab": "North", "Haryana": "North", "Himachal Pradesh": "North",
    "Jammu and Kashmir": "North", "Uttar Pradesh": "North", "Uttarakhand": "North",
    "Rajasthan": "North", "Chandigarh": "North", "Ladakh": "North",
    # South
    "Andhra Pradesh": "South", "Karnataka": "South", "Kerala": "South", "Tamil Nadu": "South",
    "Telangana": "South", "Pondicherry": "South", "Andaman and Nico.In.": "South",
    # East (incl. North-East)
    "West Bengal": "East", "Odisha": "East", "Bihar": "East", "Jharkhand": "East", "Assam": "East",
    "Tripura": "East", "Sikkim": "East", "Nagaland": "East", "Arunachal Pradesh": "East",
    "Meghalaya": "East", "Manipur": "East", "Mizoram": "East",
    # West (incl. Central)
    "Maharashtra": "West", "Gujarat": "West", "Goa": "West", "Dadra and Nagar Haveli and Daman and Diu": "West", "Madhya Pradesh": "West", "Chattisgarh": "West",
}


def region_of(state):
    return STATE_REGION.get(state, "Other")


def _records(df):
    df = df.astype(object).where(pd.notna(df), None)
    return df.to_dict(orient="records")


_MONTHS = {m: i for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}


def _parse_dates(text):
    """'2nd Dec 2026' -> (d, d); '2nd to 7th Dec 2026', '8th Dec to 13th 2026', '2nd Dec 2026 to 5th Jan 2027' -> (start, end)."""
    parts = re.findall(r"(\d{1,2})(?:st|nd|rd|th)?(?:\s+([A-Za-z]{3,}))?(?:\s+(\d{4}))?", str(text))
    if not parts:
        return None, None
    days = [int(p[0]) for p in parts]
    mons = [_MONTHS.get(p[1][:3].lower()) if p[1] else None for p in parts]
    yrs = [int(p[2]) if p[2] else None for p in parts]
    for i in range(len(parts) - 1, -1, -1):           # fill a missing month / year from the next part, then the previous
        mons[i] = mons[i] or next((m for m in mons[i:] if m), None) or next((m for m in reversed(mons[:i]) if m), None)
        yrs[i] = yrs[i] or next((y for y in yrs[i:] if y), None) or next((y for y in reversed(yrs[:i]) if y), None)
    try:
        dates = [pd.Timestamp(year=y, month=m, day=d) for d, m, y in zip(days, mons, yrs)]
    except (TypeError, ValueError):
        return None, None
    return min(dates), max(dates)


def _short(day):
    return pd.Timestamp(day).strftime("%-d %b") if os.name != "nt" else pd.Timestamp(day).strftime("%#d %b")


# other spellings of a state -> the customer file's spelling (the lists in UPDATE_FILE write "Chhattisgarh")
STATE_ALIASES = {"Chhattisgarh": "Chattisgarh"}


def _state_name(s):
    s = " ".join(str(s).split()).strip()
    s = s.title() if s.isupper() else s   # keep the customer file's spellings (e.g. "Chattisgarh")
    return STATE_ALIASES.get(s, s)


def _title(series):
    """Title case that leaves apostrophes alone: "BROTHER'S HUB" -> "Brother's Hub" (str.title gives "Brother'S")."""
    return series.str.replace(r"[^\W\d_]+(?:'[^\W\d_]+)?", lambda m: m.group(0).capitalize(), regex=True)


def _clean_shop(name):
    """Shop name for matching: drop '(TOWN)' suffixes and ' - town' tails, then normalise."""
    if not isinstance(name, str):
        return ""
    n = re.sub(r"\(.*?(\)|$)", " ", name)
    n = re.sub(r"\s-\s?\w+\s*$", "", n)
    return _norm(n)


def _bucket(value):
    if value is None or pd.isna(value) or not str(value).strip():
        return "no_status"
    t = " ".join(str(value).lower().split())
    if t in ("delivered", "direct delivery"):        # direct delivery: handed over by the distributor, no courier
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
        self._build_distributors()
        self._load_rewards()

    # ------------------------------------------------------------ loading
    def _update_sheet(self, prefix):
        """A sheet of UPDATE_FILE whose name starts with prefix (names carry dates and stray spaces), or None."""
        path = self.data_dir / UPDATE_FILE
        if not path.exists():
            return None
        if not hasattr(self, "_update_sheets"):
            self._update_sheets = pd.ExcelFile(path).sheet_names
        name = next((n for n in self._update_sheets if n.strip().lower().startswith(prefix.lower())), None)
        return pd.read_excel(path, sheet_name=name) if name else None

    def _load_customers(self):
        c = pd.read_excel(self.data_dir / PROMO_FILE, sheet_name="All Customer Data")
        c["source"] = "Customer file"
        last = c["Date"].max()
        full = self._update_sheet("Customers")
        if full is not None:
            full["Date"] = pd.to_datetime(full["Date"], errors="coerce")
            # the 2-13 Dec file had its duplicate rows removed; do the same here (the 21-27 Dec sheet repeats 114 rows)
            full = full[full["Date"] > last].drop_duplicates().assign(source="Customer file")
        first_full = full["Date"].min() if full is not None and len(full) else None
        week = None
        if (self.data_dir / WEEK_FILE).exists():
            week = pd.read_csv(self.data_dir / WEEK_FILE)
            week["Date"] = pd.to_datetime(week["Date"], format="%d-%b-%y", errors="coerce")
            week = week[(week["Date"] > last) & ((week["Date"] < first_full) if first_full is not None else True)]
            week = week.drop_duplicates().assign(source="Customer file")   # the export repeats 191 rows exactly
        week_days = set(week["Date"].dt.normalize()) if week is not None else set()
        lists = []
        for prefix, status in (("Jio Subscription", "Approved"), ("Pending Approval", "Pending")):
            l = self._update_sheet(prefix)
            if l is None:
                continue
            l["Date"] = pd.to_datetime(l["Registered on"], errors="coerce")
            l = l[(l["Date"] > last) & ((l["Date"] < first_full) if first_full is not None else True)]
            l = l[~l["Date"].dt.normalize().isin(week_days)]   # days covered by the full export come from it
            l = l[["Name", "Mobile", "Email", "Store Name", "Store Pincode", "Store City", "Store State", "Date"]].copy()
            l["Approval Status"], l["Completed"], l["source"] = status, "Yes", PARTIAL_SOURCE
            l["Region"] = l["Store State"].astype(str).str.strip().eq("Tamil Nadu").map({True: "TN", False: "ROI"})
            lists.append(l)
        c = pd.concat([c] + lists + [x for x in (week, full) if x is not None], ignore_index=True)
        c["Store Pincode"] = c["Store Pincode"].astype(str).str.replace(r"\.0$", "", regex=True).replace("nan", "")
        self.partial_days = sorted(c.loc[c["source"] == PARTIAL_SOURCE, "Date"].dt.strftime("%Y-%m-%d").unique())
        c["day"] = c["Date"].dt.strftime("%Y-%m-%d")
        c["state"] = c["Store State"].fillna("Unknown").astype(str).str.strip().replace(STATE_ALIASES)
        c["region"] = c["state"].map(region_of)
        c["store_key"] = c["Store Name"].map(_norm) + "|" + c["Store Pincode"].astype(str)
        st = c["Approval Status"]
        c["approved"] = (st == "Approved").astype(int)
        c["pending"] = (st == "Pending").astype(int)
        c["rejected"] = (st == "Rejected").astype(int)
        c["completed"] = (c["Completed"] == "Yes").astype(int)
        c["not_completed"] = 1 - c["completed"]
        # customer directory helpers
        c["status"] = st.replace({"Not Completed": "No bill"}).fillna("No bill")
        c["entries"] = c.groupby("Mobile")["Mobile"].transform("size")
        txt = lambda col: c[col].fillna("").astype(str)
        c["_search"] = (txt("Name") + " " + txt("Mobile") + " " + txt("Email") + " " + txt("Store Name") + " "
                        + txt("Store City") + " " + txt("Store Pincode") + " " + c["state"]).str.lower()
        # display name per store: its most common spelling (computed once; the same for every filter)
        nm = c.dropna(subset=["Store Name"]).assign(n=lambda x: x["Store Name"].astype(str).str.strip())
        top = nm.groupby(["store_key", "n"]).size().reset_index(name="k").sort_values(["store_key", "k", "n"], ascending=[True, False, True])
        self.store_names = top.drop_duplicates("store_key").set_index("store_key")["n"]
        self.c = c

    def _load_form(self):
        f = pd.read_excel(self.data_dir / FORM_FILE, sheet_name=0).dropna(how="all", axis=1)
        f.columns = [x.strip() for x in f.columns]
        f = f.dropna(subset=["Shop Name"]).copy()
        f["day"] = f["Timestamp"].dt.strftime("%Y-%m-%d")
        f["asm"] = f["Asm /Executive"].astype(str).str.replace('"', "").str.strip().str.title()
        f["distributor"] = _title(f["Under Which Distributor"].astype(str).str.strip().str.lower())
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
        """Courier sheets -> one row per kit, placed in a state and district.

        Order of evidence: pincode in the India Post directory -> pincode's first 3 digits ->
        state or district named in the address / city column -> shop name matched to a customer
        store -> home state of a single-state hub (Jammu, Assam) -> Unknown.
        """
        c = self.c
        pdir = pd.read_csv(PINCODE_FILE, dtype=str) if PINCODE_FILE.exists() else pd.DataFrame(columns=["pincode", "district", "state"])
        pin_info = dict(zip(pdir["pincode"], zip(pdir["state"], pdir["district"])))
        pre_state = pdir.assign(p3=pdir["pincode"].str[:3]).groupby("p3")["state"].agg(lambda x: x.mode().iloc[0]).to_dict()
        # fall back to the customer file for pincodes the directory lacks
        for p, st in c.groupby(c["Store Pincode"].astype(str))["state"].agg(lambda x: x.mode().iloc[0]).items():
            pin_info.setdefault(p, (st, None))
        state_names = sorted(set(pdir["state"]) | set(c["state"]), key=len, reverse=True)
        state_alias = {"CHHATTISGARH": "Chattisgarh", "PUDUCHERRY": "Pondicherry", "ORISSA": "Odisha",
                       "J&K": "Jammu and Kashmir", "ANDAMAN": "Andaman and Nico.In.", "ARUNACHAL": "Arunachal Pradesh",
                       "BANGALORE": "Karnataka", "BENGALURU": "Karnataka"}
        # district names that point to exactly one state (skip short / generic ones)
        dist_state = pdir.groupby("district")["state"].agg(lambda x: x.unique().tolist())
        generic = {"Central", "North", "South", "East", "West", "North East", "North West", "South East", "South West", "New Delhi"}
        districts = {d.upper(): (st[0], d) for d, st in dist_state.items() if len(st) == 1 and len(d) >= 4 and d not in generic}
        district_names = sorted(districts, key=len, reverse=True)
        # shop name -> state / pincode of the matching customer store
        cs = c.dropna(subset=["Store Name"])
        # only names that occur in a single state: generic names ("Sports Zone") exist in many states
        g = cs.groupby(cs["Store Name"].map(_clean_shop))
        shop_state = {k: v[0] for k, v in g["state"].unique().items() if len(v) == 1}
        shop_pin = g["Store Pincode"].agg(lambda x: str(x.mode().iloc[0])).to_dict()
        state_districts = {st: sorted(set(grp["district"]), key=len, reverse=True) for st, grp in pdir.groupby("state")}

        def from_text(text):
            if not isinstance(text, str) or not text.strip():
                return None
            t = " " + re.sub(r"[^A-Z0-9&]+", " ", text.upper()) + " "
            found = next((st for a, st in state_alias.items() if f" {a} " in t), None) or \
                next((st for st in state_names if f" {st.upper()} " in t), None)
            if found:   # look for one of that state's districts too
                dist = next((dn for dn in state_districts.get(found, []) if len(dn) >= 4 and f" {dn.upper()} " in t), None)
                return found, dist
            for dn in district_names:
                if f" {dn} " in t:
                    return districts[dn]
            return None

        def locate(hub, pincode, address, city, name):
            pins = re.findall(r"\b(\d{6})\b", " ".join(str(v) for v in (pincode, address) if isinstance(v, str)))
            for p in pins:
                if p in pin_info:
                    st, dist = pin_info[p]
                    return st, dist, "pincode"
            for p in pins:
                if p[:3] in pre_state:
                    return pre_state[p[:3]], None, "pincode prefix"
            for text in (address, city):
                hit = from_text(text)
                if hit:
                    return hit[0], hit[1], "address"
            if hub in HUB_DEFAULT_STATE:
                return HUB_DEFAULT_STATE[hub], None, "hub"
            nk = _clean_shop(name)
            if len(nk) >= 3 and shop_state.get(nk) in hub_states.get(hub, ()):
                info = pin_info.get(shop_pin.get(nk))
                return shop_state[nk], (info[1] if info else None), "shop name"
            return "Unknown", None, "unknown"

        if (self.data_dir / DTDC_FILE).exists():
            sheets = self._dtdc_sheets(pin_info)
        else:
            sheets = pd.read_excel(self.data_dir / TRACK_FILE, sheet_name=None, dtype=str)
        # states each hub ships to (from kits with a known pincode), so a shop-name match can't land far away
        hub_states = {}
        for hub, df in sheets.items():
            text = [" ".join(str(v) for v in row if isinstance(v, str)) for row in df.itertuples(index=False)]
            sts = [pin_info[p][0] for t in text for p in re.findall(r"\b(\d{6})\b", t) if p in pin_info]
            if sts:
                vc = pd.Series(sts).value_counts()
                hub_states[hub] = set(vc[vc >= max(2, 0.01 * len(sts))].index)

        rows = []
        for hub, df in sheets.items():
            status_cols = [col for col in df.columns if col.strip() == "Status"]
            id_cols = [col for col in df.columns if any(k in col.lower() for k in ["awb", "docket", "c/n", "barcode"])]
            if not status_cols or not id_cols:
                continue
            df = df[df[id_cols[0]].notna()]
            pin_col = next((col for col in df.columns if "pin" in col.lower()), None)
            addr_col = next((col for col in df.columns if col.lower().startswith("address")), None)
            name_col = next((col for col in df.columns if col.strip().lower() in ("name", "names", "recipient name")), None)
            city_col = next((col for col in df.columns if col.lower().startswith(("city", "dest"))), None)
            for _, r in df.iterrows():
                pin, addr = (r.get(pin_col) if pin_col else None), (r.get(addr_col) if addr_col else None)
                if isinstance(addr, str):   # Punjab / MP sheets carry the word "null" for empty address parts
                    addr = re.sub(r"\s*,\s*", ", ", re.sub(r"(^|,)\s*null\s*(?=,|$)", r"\1", addr, flags=re.I))
                    addr = re.sub(r"\s+null\b", "", addr, flags=re.I)            # "... GIDDERBAHA null null GIDDARBHA ..."
                    addr = re.sub(r"(,\s*)+", ", ", addr).strip(" ,") or None
                name = r.get(name_col) if name_col else None
                if not isinstance(name, str) and isinstance(addr, str):   # MP sheet: name is the first part of the address
                    name = addr.split(",")[0]
                city = r.get(city_col) if city_col else None
                state, district, located_by = locate(hub, pin, addr, city, name)
                pins = re.findall(r"\b(\d{6})\b", " ".join(str(v) for v in (pin, addr) if isinstance(v, str)))
                rows.append({"hub": hub, "state": state, "district": district or "Unknown", "located_by": located_by, "status": _bucket(r[status_cols[0]]),
                             "retailer": name.replace("\\", "").strip() if isinstance(name, str) else None,
                             "address": " ".join(addr.split()) if isinstance(addr, str) else None,
                             "pincode": pins[0] if pins else None,
                             "city": city.strip().title() if isinstance(city, str) else None,
                             "awb": str(r[id_cols[0]]).strip(), "source": r.get("Source"),
                             "kit_status": " ".join(str(r[status_cols[0]]).split()) if pd.notna(r[status_cols[0]]) else None})
        d = pd.DataFrame(rows)
        for st in d["state"].unique():   # states that only appear in the courier sheets (e.g. Chandigarh)
            if st not in self.state_rsm:
                self.state_rsm[st] = STATE_RSM_ASSUMED.get(st, "Unassigned")
                self.state_src[st] = "assumed"
        d["rsm"] = d["state"].map(self.state_rsm).fillna("Unassigned")
        d["region"] = d["state"].map(region_of)
        self.d = d
        self._match_retailers()

    def _dtdc_sheets(self, pin_info):
        """DTDC_FILE as {hub: DataFrame} in the shape of TRACK_FILE's hub sheets, so the same placing code reads it.

        Hub of a kit: its hub in TRACK_FILE (same AWB); else the hub most of its Source's kits came from; else the hub
        most kits of its state came from; else "Direct / other". Kits with no AWB ("-": direct delivery or post office)
        are kept, with the AWB shown as "No AWB".
        """
        n = pd.read_csv(self.data_dir / DTDC_FILE, dtype=str, encoding_errors="replace").dropna(how="all")
        n = n[n["Source"].notna()].copy()
        n["awb_key"] = n["AWB / Docket"].fillna("").str.strip().str.upper()
        hub_of = {}
        if (self.data_dir / TRACK_FILE).exists():
            for hub, df in pd.read_excel(self.data_dir / TRACK_FILE, sheet_name=None, dtype=str).items():
                for col in [c for c in df.columns if any(k in c.lower() for k in ["awb", "docket", "c/n", "barcode"])][:1]:
                    for a in df[col].dropna().astype(str).str.strip().str.upper():
                        hub_of.setdefault(a, hub)
        n["hub"] = n["awb_key"].map(lambda a: hub_of.get(a) if len(a) > 4 else None)
        src_hub = n.dropna(subset=["hub"]).groupby("Source")["hub"].agg(lambda x: x.mode().iloc[0])
        n["hub"] = n["hub"].fillna(n["Source"].map(src_hub))
        pin6 = n["Pincode"].fillna("").str.extract(r"(\d{6})")[0]
        n["_st"] = pin6.map(lambda p: pin_info.get(p, (None,))[0] if isinstance(p, str) else None)
        st_hub = n.dropna(subset=["hub", "_st"]).groupby("_st")["hub"].agg(lambda x: x.mode().iloc[0])
        n["hub"] = n["hub"].fillna(n["_st"].map(st_hub)).fillna("Direct / other")
        out = pd.DataFrame({"hub": n["hub"], "Name": n["Retailer Name"], "Address": n["Address"],
                            "Pin Code": n["Pincode"], "City": n["District"],
                            "AWB": n["awb_key"].where(n["awb_key"].str.len() > 4, "No AWB"),
                            "Status": n["Delivery Status"], "Source": n["Source"]})
        return {hub: g.drop(columns="hub") for hub, g in out.groupby("hub")}

    # ------------------------------------------------------------ retailer activation
    def _match_retailers(self):
        """Link every kit retailer to the customer-file stores that are the same shop.

        - 'pincode': same pincode and the same (or a containing, or a >=85% similar) store name
        - 'name':    same store name in the same state, pincode differs or is missing (less certain)
        Unmatched retailers have no customer registrations we can find: not activated.
        Also links the retailer to a branding-form shop by name, for its ASM and distributor.
        """
        c, d, f = self.c, self.d, self.f
        cs = c.dropna(subset=["Store Name"])
        cs = pd.DataFrame({"nk": cs["Store Name"].map(_norm), "pin": cs["Store Pincode"].astype(str),
                           "state": cs["state"], "key": cs["store_key"]}).drop_duplicates("key")
        by_pin = {p: list(zip(g["nk"], g["key"])) for p, g in cs.groupby("pin")}
        by_name_state = {k: list(g["key"]) for k, g in cs.groupby(["nk", "state"])}

        form = f.assign(nk=f["Shop Name"].map(_clean_shop))
        form = form[form["nk"].str.len() >= 3]
        form_info = form.groupby("nk").agg(asm=("asm", lambda x: x.mode().iloc[0]),
                                           distributor=("distributor", lambda x: x.mode().iloc[0])).to_dict("index")

        keys, how, asm, dist = [], [], [], []
        for name, pin, state in zip(d["retailer"], d["pincode"], d["state"]):
            nk = _clean_shop(name) if isinstance(name, str) else ""
            k, h = [], None
            if len(nk) >= 3:
                best = (0.0, None)
                for snk, key in by_pin.get(pin, []) if pin else []:
                    if snk == nk or (min(len(snk), len(nk)) >= 6 and (snk in nk or nk in snk)):
                        k.append(key)
                    else:
                        r = difflib.SequenceMatcher(None, snk, nk).ratio()
                        if r > best[0]:
                            best = (r, key)
                if not k and best[0] >= 0.85:
                    k = [best[1]]
                if k:
                    h = "pincode"
                elif (nk, state) in by_name_state:
                    k, h = by_name_state[(nk, state)], "name"
            info = form_info.get(nk, {})
            keys.append(k); how.append(h); asm.append(info.get("asm")); dist.append(info.get("distributor"))
        d["store_keys"], d["match"], d["branding_asm"], d["branding_distributor"] = keys, how, asm, dist

    def _build_distributors(self):
        """Give every registration, kit and branding audit one distributor.

        Kit: its Source (the kit list wins over everything). Kits under a courier hub (Ranchi) have no Source
        distributor: their retailer is looked up in the BO retailer list (same pincode, same or nearly the same name),
        else they go to the only distributor of their state.
        Registration, first rule that applies: the distributor whose kit went to the same store; the BO distributor of
        the same retailer (one active distributor that serves the store's state); a shop audited by a form-only
        distributor (AUDIT_DISTRIBUTORS); the only distributor of the state; else Unassigned.
        """
        c, f, d = self.c, self.f, self.d
        canon = {_norm(k): v for k, v in DIST_ALIASES.items()}
        for name in AUDIT_DISTRIBUTORS:
            canon[_norm(name)] = name
        master = {}
        path = self.data_dir / DIST_FILE
        self.dist_file_found = path.exists()
        if path.exists():
            for _, r in pd.read_excel(path, sheet_name=0).iterrows():
                name = " ".join(str(r["Distributor"]).split())
                if name in DIST_INACTIVE or name.lower() == "nan":
                    continue
                canon.setdefault(_norm(name), name)
                e = master.setdefault(name, {"code": r.get("Distributor Code"), "city": r.get("City"), "states": set(),
                                             "sheet_asm": r.get("ASM"), "listed": True})
                e["states"].add(_state_name(r["State"]))
        cn = lambda x: canon.get(_norm(x)) if isinstance(x, str) and x.strip() and x.strip().lower() != "nan" else None

        d["distributor"] = d["source"].map(cn)
        for name, g in d.dropna(subset=["distributor"]).groupby("distributor"):
            if name not in master:   # in the kit list only: its states are where 10%+ of its kits went (2+ kits)
                vc = g.loc[g["state"] != "Unknown", "state"].value_counts()
                master[name] = {"code": None, "city": None, "states": set(vc[(vc >= 2) & (vc >= 0.1 * vc.sum())].index) or set(vc.index[:1]),
                                "sheet_asm": None, "listed": False}
        state_d = {}
        for n, e in master.items():
            for st in e["states"]:
                state_d.setdefault(st, set()).add(n)
        single = {st: next(iter(v)) for st, v in state_d.items() if len(v) == 1}
        # form-only distributors serve their state too, but do not break the one-distributor-per-state rule
        serves = {st: set(v) for st, v in state_d.items()}
        for name, (st, _) in AUDIT_DISTRIBUTORS.items():
            master[name] = {"code": None, "city": None, "states": {st}, "sheet_asm": None, "listed": False}
            serves.setdefault(st, set()).add(name)

        # BO retailer list: pincode -> (name variants, distributor); inactive distributors are left out
        bo_pin = {}
        bo_path = self.data_dir / BO_FILE
        self.bo_file_found = bo_path.exists()
        if bo_path.exists():
            b = pd.read_csv(bo_path, usecols=["Quarter_Start", "Retailer_ID", "Retailer Name", "Distributor", "Pincode"], low_memory=False)
            b = b.sort_values("Quarter_Start").drop_duplicates("Retailer_ID", keep="last")
            for name, dist, pin in zip(b["Retailer Name"], b["Distributor"], b["Pincode"]):
                dn = cn(dist)
                if not dn or dist in BO_INACTIVE or not isinstance(name, str) or pd.isna(pin):
                    continue
                nks = {_clean_shop(name), _clean_shop(re.sub(r"-[^-]*$", "", name))} - {""}   # "WORLD SPORTS-ALLHABAD"
                bo_pin.setdefault(str(int(pin)), []).append((nks, dn))

        def bo_match(name, pin, state):
            """BO distributor of the retailer with this pincode and (nearly) this name; None if none or several."""
            nk = _clean_shop(name) if isinstance(name, str) else ""
            if len(nk) < 3 or not pin:
                return None
            exact, near = set(), {}
            for nks, dist in bo_pin.get(str(pin), []):
                if state and state != "Unknown" and dist not in serves.get(state, ()):
                    continue
                if any(a == nk or (min(len(a), len(nk)) >= 6 and (a in nk or nk in a)) for a in nks):
                    exact.add(dist)
                elif len(nk) >= 5:
                    near[dist] = max(near.get(dist, 0), max(difflib.SequenceMatcher(None, a, nk).ratio() for a in nks))
            if exact:
                return next(iter(exact)) if len(exact) == 1 else None
            close = [dd for dd, r in near.items() if r >= BO_FUZZY]
            return close[0] if len(close) == 1 else None

        self._bo_match = bo_match
        miss = d["distributor"].isna()      # courier-hub kits: BO retailer, else the state's only distributor
        d.loc[miss, "distributor"] = [bo_match(n, p, st) or single.get(st) for n, p, st in
                                      zip(d.loc[miss, "retailer"], d.loc[miss, "pincode"], d.loc[miss, "state"])]
        d["distributor"] = d["distributor"].fillna(UNASSIGNED)

        store_d = {}
        for dist, keys in zip(d["distributor"], d["store_keys"]):
            if dist != UNASSIGNED:
                for k in keys:
                    store_d.setdefault(k, {}).setdefault(dist, 0)
                    store_d[k][dist] += 1

        store_info = c.drop_duplicates(["store_key", "state"]).set_index(["store_key", "state"])[["Store Name", "Store Pincode"]]

        def pick(key, st):
            cnt = store_d.get(key)
            if cnt:   # several distributors sent this store a kit: prefer one that serves its state, then the most kits
                pool = {n: v for n, v in cnt.items() if n in state_d.get(st, ())} or cnt
                return max(sorted(pool), key=lambda n: pool[n]), "store"
            name, pin = store_info.loc[(key, st)]
            bo = bo_match(name, pin, st)
            if bo:
                return bo, "bo"
            return (single[st], "state") if st in single else (UNASSIGNED, "none")
        pairs = {kp: pick(*kp) for kp in set(zip(c["store_key"], c["state"]))}
        c["distributor"] = [pairs[kp][0] for kp in zip(c["store_key"], c["state"])]
        c["dist_by"] = [pairs[kp][1] for kp in zip(c["store_key"], c["state"])]

        for name, (st, pfx) in AUDIT_DISTRIBUTORS.items():   # shops audited by a form-only distributor
            shops = {_clean_shop(x) for x in f.loc[f["distributor"].map(cn) == name, "Shop Name"]} - {""}
            for key, sname, pin in c.loc[(c["state"] == st) & c["dist_by"].isin(["state", "none"]), ["store_key", "Store Name", "Store Pincode"]].drop_duplicates("store_key").itertuples(index=False):
                nk = _clean_shop(sname)
                if len(nk) >= 4 and str(pin).startswith(pfx) and any(a == nk or (min(len(a), len(nk)) >= 6 and (a in nk or nk in a)) for a in shops):
                    hit = c["store_key"] == key
                    c.loc[hit, "distributor"], c.loc[hit, "dist_by"] = name, "audit"

        f["distributor_form"] = f["distributor"]
        f["distributor"] = f["distributor_form"].map(lambda x: cn(x) or x)   # Jeyaram Agency etc. keep their form name

        self.dist_state, self.dist_single = state_d, single
        info = {}
        for n, e in master.items():
            fa = f[f["distributor"] == n]
            sts = sorted(e["states"] | set(c.loc[c["distributor"] == n, "state"]) | set(d.loc[d["distributor"] == n, "state"]) - {"Unknown"})
            asms = sorted(fa["asm"].unique()) if len(fa) else ([str(e["sheet_asm"])] if isinstance(e["sheet_asm"], str) else [])
            rsms = [r for r in RSM_ORDER if r in {self.state_rsm.get(st) for st in sts}]
            info[n] = {"distributor": n, "code": e["code"] if isinstance(e["code"], str) else None,
                       "city": e["city"] if isinstance(e["city"], str) else None, "home_states": sorted(e["states"]),
                       "states": sts, "asms": asms, "asm_from": "branding form" if len(fa) else "state mapping",
                       "rsms": rsms, "listed": e["listed"]}
        un = sorted((set(c.loc[c["distributor"] == UNASSIGNED, "state"]) | set(d.loc[d["distributor"] == UNASSIGNED, "state"])) - {"Unknown"})
        info[UNASSIGNED] = {"distributor": UNASSIGNED, "code": None, "city": None, "home_states": [], "states": un, "asms": [],
                            "asm_from": None, "rsms": [r for r in RSM_ORDER if r in {self.state_rsm.get(st) for st in un}], "listed": False}
        self.dist_info = info

    def retailers(self, filters=None):
        """Kit retailers with their registrations in the filtered period: who is activated, who is not."""
        c, _, d = self._filter(filters or {})
        regs = c.groupby("store_key").size().to_dict()
        appr = c.groupby("store_key")["approved"].sum().to_dict()
        d = d.copy()
        d["registrations"] = [sum(regs.get(k, 0) for k in ks) for ks in d["store_keys"]]
        d["approved"] = [int(sum(appr.get(k, 0) for k in ks)) for ks in d["store_keys"]]
        d["activation"] = "Not activated"
        d.loc[(d["registrations"] > 0) & (d["match"] == "pincode"), "activation"] = "Activated"
        d.loc[(d["registrations"] > 0) & (d["match"] == "name"), "activation"] = "Likely activated"
        d.loc[d["retailer"].isna(), "activation"] = "Can't check"     # Assam sheet lists only the destination town
        d["retailer"] = d["retailer"].fillna(d["city"]).fillna("—")   # Assam sheet: only the destination town is known
        d["store_key"] = [ks[0] if ks else None for ks in d["store_keys"]]
        cols = ["retailer", "address", "city", "pincode", "district", "state", "region", "rsm", "hub", "awb", "kit_status", "status", "located_by",
                "branding_asm", "branding_distributor", "distributor", "registrations", "approved", "activation", "match", "store_key"]
        out = d[cols].sort_values(["activation", "status", "hub", "retailer"], kind="stable")

        def summary(g):
            act_mask = g["activation"].isin(["Activated", "Likely activated"])
            n = len(g); act = int(act_mask.sum()); nc = int((g["activation"] == "Can't check").sum())
            dl = g["status"] == "delivered"
            dn = int(dl.sum()); dact = int((dl & act_mask).sum()); dnc = int((dl & (g["activation"] == "Can't check")).sum())
            return {"kits": n, "activated": act, "not_activated": n - act - nc, "cant_check": nc,
                    "rate": round(act / (n - nc), 4) if n - nc else None,
                    "delivered": dn, "delivered_not_activated": dn - dact - dnc,
                    "delivered_rate": round(dact / (dn - dnc), 4) if dn - dnc else None}

        by_hub = [{"hub": h, **summary(g)} for h, g in out.groupby("hub")]
        by_state = [{"state": s, **summary(g)} for s, g in out.groupby("state")]
        return {"summary": summary(out), "by_hub": sorted(by_hub, key=lambda x: -x["kits"]),
                "by_state": sorted(by_state, key=lambda x: -x["kits"]), "rows": _records(out)}

    # ------------------------------------------------------------ filter options
    def options(self):
        days = sorted(set(self.c["day"]) | set(self.f["day"]))
        states = sorted(set(self.c["state"]) | set(self.d["state"]) - {"Unknown"})
        return {
            "date_min": days[0], "date_max": days[-1],
            "reg_date_min": self.c["day"].min(), "reg_date_max": self.c["day"].max(),
            "partial_days": self.partial_days,
            "rsms": [r for r in RSM_ORDER if r in set(self.asm_rsm.values())],
            "asms": sorted([{"asm": a, "rsm": r, "state": self.asm_state[a]} for a, r in self.asm_rsm.items()],
                           key=lambda x: x["asm"]),
            "states": [{"state": s, "region": region_of(s), "rsm": self.state_rsm.get(s, "Unassigned"),
                        "territory": self.state_src.get(s, "assumed")} for s in states],
            "regions": REGIONS,
            "distributors": sorted(self.dist_info.values(), key=lambda x: (x["distributor"] == UNASSIGNED, x["distributor"].lower())),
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
        dist = f.get("distributor") or []
        if dist:
            c = c[c["distributor"].isin(dist)]
            fm = fm[fm["distributor"].isin(dist)]
        if rsm:
            fm = fm[fm["rsm"].isin(rsm)]
        if asm:
            fm = fm[fm["asm"].isin(asm)]
        if state:
            fm = fm[fm["state"].isin(state)]
        if region:
            fm = fm[fm["region"].isin(region)]
        d = by_geo(self.d)  # courier sheets have no reliable dates
        if dist:
            d = d[d["distributor"].isin(dist)]
        return c, fm, d

    # ------------------------------------------------------------ rewards (winners + Jio Hotstar)
    def _load_rewards(self):
        """One row per prize slot from the reward workbook, read the way the sheet is laid out:
        the date cell is filled only on a day's first row (later rows repeat it), a "1" in Weeks starts a new
        week, ROI rows are lucky-draw slots, TN rows are Tamil Nadu skill-contest slots. Stops at the subtotal row."""
        path = self.data_dir / REWARD_FILE
        self.reward_file_found = path.exists()
        rows = []
        if path.exists():
            for sheet, prize in REWARD_SHEETS:
                raw = pd.read_excel(path, sheet_name=sheet, header=3, dtype=str).iloc[:, 1:]
                raw.columns = [str(x).strip() for x in raw.columns]
                col = {k.lower(): k for k in raw.columns}
                get = lambda r, name: (str(r[col[name.lower()]]).strip() if name.lower() in col and pd.notna(r[col[name.lower()]]) else "")
                week, date_txt = 0, ""
                for _, r in raw.iterrows():
                    roi, tn, dt = get(r, "ROI"), get(r, "TN"), get(r, "Dates (Mon to Sun)")
                    num = lambda v: int(float(v)) if re.fullmatch(r"\d+(\.0)?", v) else 0
                    if "total" in dt.lower() or (num(roi) and num(tn)):
                        break                                   # subtotal / total rows
                    if get(r, "Weeks"):
                        week += 1
                    if dt:
                        date_txt = dt
                    if not (num(roi) or num(tn)):
                        continue
                    pool = "TN" if num(tn) else "ROI"
                    start, end = _parse_dates(date_txt)
                    mob = re.sub(r"\D", "", get(r, "Mobile No").replace(".0", "") if get(r, "Mobile No").endswith(".0") else get(r, "Mobile No"))[-10:]
                    campaign = start is not None and end is not None and (end - start).days > 10
                    rows.append({
                        "prize": prize, "pool": pool, "slots": num(roi) or num(tn),
                        "draw": "Daily" if start == end else ("Whole campaign" if campaign else "Weekly"),
                        "draw_label": date_txt, "draw_start": start.strftime("%Y-%m-%d") if start else None,
                        "draw_end": end.strftime("%Y-%m-%d") if end else None,
                        "week": None if campaign else (week or None),
                        "mobile": mob or None, "name": get(r, "Name") or None, "email": get(r, "Email ID") or None,
                        "store": get(r, "Store Name") or None, "store_pincode": get(r, "Store PinCode").replace(".0", "") or None,
                        "store_city": get(r, "Store City").title() or None, "state": _state_name(get(r, "Store State")) or "Unknown",
                        "sms_sent": (get(r, "TN (SMS Sent)") if pool == "TN" else get(r, "ROI (SMS Sent)")) in ("1", "1.0"),
                        "address": " ".join(get(r, "Address").split()) or None,
                        "verified": get(r, "Verified (Entered Address)") not in ("", "-"),
                        "delivery_status": get(r, "Delivery Status (45 Business Days)") or None,
                        "delivered": get(r, "DELIVERED") not in ("", "-", "0", "0.0"),
                        "voucher_status": get(r, "Email with voucher sent (45 Business Days)") or None,
                        "skill_answer": " ".join(get(r, "Skill Based Answer (TN)").split()) or None,
                    })
        w = pd.DataFrame(rows, columns=["prize", "pool", "slots", "draw", "draw_label", "draw_start", "draw_end", "week", "mobile",
                                        "name", "email", "store", "store_pincode", "store_city", "state", "sms_sent", "address",
                                        "verified", "delivery_status", "delivered", "voucher_status", "skill_answer"])
        w = self._add_update_winners(w)
        w["region"] = w["state"].map(region_of)
        w["rsm"] = w["state"].map(lambda x: self.state_rsm.get(x, STATE_RSM_ASSUMED.get(x, "Unassigned")))
        w["day"] = w["draw_end"]                              # for the date filter: when the slot was drawn
        # week labels: first and last day of each week number across the sheets
        wk = w.dropna(subset=["week", "draw_start"]).groupby("week").agg(a=("draw_start", "min"), b=("draw_end", "max"))
        lab = {k: f"Week {int(k)} · {_short(v.a)} – {_short(v.b)}" for k, v in wk.iterrows()}
        w["week_label"] = w["week"].map(lambda k: lab.get(k) if pd.notna(k) else "Whole campaign")
        self.day_week = {d.strftime("%Y-%m-%d"): lab[k] for k, v in wk.iterrows() for d in pd.date_range(v.a, v.b)}
        # check each winner against the customer file
        c = self.c
        c_mob = c["Mobile"].astype(str).str.replace(r"\.0$", "", regex=True).str.replace(r"\D", "", regex=True).str[-10:]
        self.c["mob10"] = c_mob
        g = c.assign(mob10=c_mob).groupby("mob10").agg(entries=("mob10", "size"), approved_entries=("approved", "sum"),
                                                       first_day=("day", "min"), statuses=("status", lambda x: ", ".join(sorted(set(x)))))
        w = w.merge(g, left_on="mobile", right_index=True, how="left")
        has = w["mobile"].notna()
        w["bill_check"] = None
        w.loc[has & w["entries"].isna(), "bill_check"] = "Not in customer file"
        w.loc[has & (w["approved_entries"] > 0), "bill_check"] = "Approved"
        w.loc[has & w["entries"].notna() & ~(w["approved_entries"] > 0), "bill_check"] = "Not approved"
        if "sheet_bill" in w:
            # the update file's winners sheet (as of 20 Dec) is newer than the 2-13 Dec rows, and winners are left out of
            # its Jio list, so a 14-20 Dec winning bill has no customer row: use the sheet wherever the rows show no approval
            nf = (w["bill_check"] != "Approved") & w["mobile"].notna() & w["sheet_bill"].notna()
            w.loc[nf, "bill_check"] = w.loc[nf, "sheet_bill"].map(lambda v: "Approved" if str(v).strip().lower() == "approved" else "Not approved")
        mob_d = c.groupby("mob10")["distributor"].agg(lambda x: x.mode().iloc[0])
        w["distributor"] = w["mobile"].map(mob_d).fillna(w["state"].map(self.dist_single)).fillna(UNASSIGNED)
        stores = w[has].assign(k=w["store"].fillna("").map(_norm)).groupby("k")["mobile"].transform("size")
        w["store_winners"] = 0
        w.loc[has, "store_winners"] = stores.values
        w["fulfilment"] = None
        w.loc[has, "fulfilment"] = "Won"
        w.loc[has & w["sms_sent"], "fulfilment"] = "SMS sent"
        w.loc[has & (w["address"].notna() | w["voucher_status"].notna()), "fulfilment"] = "Details received"
        w.loc[has & (w["verified"] | w["voucher_status"].fillna("").str.contains("verified", case=False)), "fulfilment"] = "Verified"
        w.loc[has & w["voucher_status"].fillna("").str.contains("sent", case=False) & ~w["voucher_status"].fillna("").str.contains("yet", case=False), "fulfilment"] = "Delivered"
        w.loc[has & w["delivered"], "fulfilment"] = "Delivered"
        self.w = w

    REWARD_STEPS = ["Won", "SMS sent", "Details received", "Verified", "Delivered"]
    HOTSTAR_COLS = {"name": ("Name", "Name"), "mobile": ("mob10", "Mobile"), "email": ("Email", "Email"),
                    "store": ("Store Name", "Store"), "city": ("Store City", "City"), "state": ("state", "State"),
                    "region": ("region", "Region"), "rsm": ("rsm", "RSM"), "distributor": ("distributor", "Distributor"), "first_approved": ("first_approved", "First approved bill"),
                    "approved_entries": ("approved_entries", "Approved bills"), "week": ("week_label", "Week")}
    HOTSTAR_HEADERS = {**{k: h for k, (_, h) in HOTSTAR_COLS.items()}, "check": "Check"}

    def _add_update_winners(self, w):
        """Winners in UPDATE_FILE's winners sheet that the reward workbook does not list yet (e.g. the 17-18 Dec
        draws) go into the first empty slot of the same prize, pool and draw date."""
        n = self._update_sheet("Other Winners")
        if n is None:
            return w
        prize_of = {"noise earbuds": "Noise earbuds", "noise smartwatch": "Noise smart watch", "noise smart watch": "Noise smart watch",
                    "makemytrip voucher": "MMT voucher", "mmt voucher": "MMT voucher"}
        known = set(w["mobile"].dropna())
        for _, r in n.iterrows():
            mob = re.sub(r"\D", "", str(r["Mobile"]).replace(".0", ""))[-10:]
            prize = prize_of.get(str(r["Reward"]).strip().lower())
            start, _ = _parse_dates(str(r["Draw date / week"]))
            if not mob or mob in known or not prize or start is None:
                continue
            state = _state_name(r["Store State"]) if pd.notna(r["Store State"]) else "Unknown"
            pool = "TN" if state == "Tamil Nadu" else "ROI"
            free = w[(w["prize"] == prize) & (w["pool"] == pool) & (w["draw_start"] == start.strftime("%Y-%m-%d")) & w["mobile"].isna()]
            if free.empty:
                continue
            txt = lambda col: (" ".join(str(r[col]).split()) if pd.notna(r[col]) else None)
            w.loc[free.index[0], ["mobile", "name", "email", "store", "store_pincode", "store_city", "state"]] = [
                mob, txt("Name"), txt("Email"), txt("Store Name"), (txt("Store Pincode") or "").replace(".0", "") or None,
                (txt("Store City") or "").title() or None, state]
            known.add(mob)
        # bill status the update file gives each winner (winners are left out of its Jio list, so 14-20 Dec winners
        # have no customer row); used when the customer rows do not have them
        mob10 = n["Mobile"].astype(str).str.replace(r"\.0$", "", regex=True).str.replace(r"\D", "", regex=True).str[-10:]
        w["sheet_bill"] = w["mobile"].map(dict(zip(mob10, n["Bill status in customer data"])))
        return w

    def hotstar_frame(self, filters=None):
        """Jio Hotstar list: every customer (one per mobile) with at least one approved bill in the filtered
        period who has NOT won earbuds, a watch or an MMT voucher."""
        c, _, _ = self._filter(filters or {})
        a = c[c["approved"] == 1]
        winners = set(self.w["mobile"].dropna())
        a = a[~a["mob10"].isin(winners)].sort_values("day")
        g = a.groupby("mob10").agg(Name=("Name", "first"), Email=("Email", "first"), **{"Store Name": ("Store Name", "first")},
                                   **{"Store City": ("Store City", "first")}, state=("state", "first"), region=("region", "first"), distributor=("distributor", "first"),
                                   first_approved=("day", "min"), approved_entries=("approved", "sum")).reset_index()
        g["rsm"] = g["state"].map(lambda x: self.state_rsm.get(x, "Unassigned"))
        g["week_label"] = g["first_approved"].map(self.day_week).fillna("—")
        out = pd.DataFrame({k: g[col] for k, (col, _) in self.HOTSTAR_COLS.items()})
        out["store"] = out["store"].fillna("").astype(str).str.strip()
        out["city"] = _title(out["city"].fillna("").astype(str).str.lower())
        # check before sending a code: mistyped email domains (send those by SMS)
        dom = out["email"].fillna("").astype(str).str.split("@").str[-1].str.lower().str.strip()
        typo = dom.isin(["gamil.com", "gamail.com", "gmil.com", "gmail.con", "gmai.com", "gmial.com", "gmail.co", "gmail.cm", "gmal.com",
                         "gmaill.com", "gmail.om", "gimal.com", "gnail.com", "gmail.in", "yaho.com", "yahoo.con"]) | ~dom.str.contains(r"\.")
        out["check"] = None
        out.loc[typo, "check"] = "Email domain looks mistyped"
        return out.sort_values(["first_approved", "state", "name"], kind="stable")

    def rewards(self, filters=None):
        filters = filters or {}
        c, _, _ = self._filter(filters)
        geo = {k: filters.get(k) for k in ("rsm", "asm", "state", "region")}
        allowed = None
        if any(geo.values()):     # states in the chosen territory, whatever the dates (a state may have no registrations that day)
            gc, _, _ = self._filter(geo)
            terr = set(gc["state"].unique())
            # winners' states that are not in the customer file: keep them when the territory rules allow it
            rsm_ok = lambda st: not geo["rsm"] or self.state_rsm.get(st, STATE_RSM_ASSUMED.get(st)) in geo["rsm"]
            extra = {st for st in self.w["state"].unique() if st not in self.state_rsm and rsm_ok(st)
                     and (not geo["state"] or st in geo["state"]) and (not geo["region"] or region_of(st) in geo["region"]) and not geo["asm"]}
            allowed = terr | extra
        w = self.w
        if allowed is not None:
            w = w[w["state"].isin(allowed)]
        if filters.get("distributor"):
            w = w[w["distributor"].isin(filters["distributor"])]
        if filters.get("start"):
            w = w[w["draw_end"].fillna("9999") >= filters["start"]]
        if filters.get("end"):
            w = w[w["draw_start"].fillna("0000") <= filters["end"]]
        allw = self.w                                       # the plan (slots) is national, not filtered by geography
        won = w[w["mobile"].notna()]

        def block(g, wg):
            return {"planned": int(g["slots"].sum()), "awarded": int(len(wg)),
                    "sms": int(wg["sms_sent"].sum()), **{s: int((wg["fulfilment"] == s).sum()) for s in self.REWARD_STEPS}}
        prizes = []
        for _, prize in REWARD_SHEETS:
            for pool in ("ROI", "TN"):
                g = allw[(allw["prize"] == prize) & (allw["pool"] == pool)]
                wg = won[(won["prize"] == prize) & (won["pool"] == pool)]
                if len(g):
                    prizes.append({"prize": prize, "pool": pool, "draw": " / ".join(sorted(set(g["draw"]))), **block(g, wg)})
        weeks = []
        for lab, g in allw.groupby("week_label", sort=False):
            g2 = won[won["week_label"] == lab]
            weeks.append({"week": lab, "start": g["draw_start"].min(), **{
                p: {"planned": int(g[g["prize"] == p]["slots"].sum()), "awarded": int((g2["prize"] == p).sum())} for _, p in REWARD_SHEETS}})
        weeks.sort(key=lambda x: (x["week"] == "Whole campaign", x["start"] or ""))
        hs = self.hotstar_frame(filters)
        cols = ["prize", "pool", "draw", "draw_label", "draw_start", "week_label", "name", "mobile", "email", "store", "store_city",
                "state", "region", "rsm", "distributor", "bill_check", "statuses", "sms_sent", "address", "verified", "delivery_status",
                "voucher_status", "fulfilment", "skill_answer", "store_winners"]
        flags = {
            "not_approved": int((won["bill_check"] == "Not approved").sum()),
            "not_in_file": int((won["bill_check"] == "Not in customer file").sum()),
            "multi_store": int(won[won["store_winners"] > 1]["store"].fillna("").map(_norm).nunique()),
            "tn_no_answer": int(((won["pool"] == "TN") & won["skill_answer"].isna()).sum()),
            "hs_email": int((hs["check"] == "Email domain looks mistyped").sum()),
            "customer_file_last_day": self.c["day"].max(),
        }
        hs_by_state = hs.groupby("state").size().sort_values(ascending=False)
        return {
            "file_found": self.reward_file_found,
            "summary": {"planned": int(allw["slots"].sum()), "awarded": int(len(won)), "hotstar": int(len(hs)),
                        "approved_customers": int(c[c["approved"] == 1]["mob10"].nunique()),
                        "winners_approved": int((won["bill_check"] == "Approved").sum()),
                        "delivered": int((won["fulfilment"] == "Delivered").sum())},
            "prizes": prizes, "weeks": weeks, "flags": flags, "steps": self.REWARD_STEPS,
            "winners": _records(won[cols].sort_values(["draw_start", "prize", "pool"], kind="stable")),
            "hotstar_by_state": [{"state": k, "count": int(v)} for k, v in hs_by_state.items()],
            "hotstar": _records(hs),
        }

    # ------------------------------------------------------------ customer directory
    CUSTOMER_COLS = {  # api key -> (source column, CSV header)
        "date": ("day", "Registered on"), "name": ("Name", "Name"), "mobile": ("Mobile", "Mobile"),
        "email": ("Email", "Email"), "store": ("Store Name", "Store"), "city": ("Store City", "City"),
        "state": ("state", "State"), "pincode": ("Store Pincode", "Pincode"), "region": ("region", "Region"),
        "distributor": ("distributor", "Distributor"),
        "skus": ("SKUs Purchased", "SKUs purchased"), "status": ("status", "Status"),
        "bill_at": ("Bill Uploaded At", "Bill uploaded at"), "entries": ("entries", "Entries by this mobile"),
    }
    STATUSES = ["Approved", "Pending", "Rejected", "No bill"]

    def customer_frame(self, filters=None, q="", status=None, sort="date", desc=True, store=None):
        """Customers matching the dashboard filters, a free-text search, a status list and optionally one store."""
        c, _, _ = self._filter(filters or {})
        if store:
            c = c[c["store_key"] == store]
        for term in (q or "").lower().split():          # every word must match somewhere
            c = c[c["_search"].str.contains(term, regex=False)]
        counts = {s: int((c["status"] == s).sum()) for s in self.STATUSES}
        if status:
            c = c[c["status"].isin(status)]
        src = self.CUSTOMER_COLS.get(sort, self.CUSTOMER_COLS["date"])[0]
        keys = [src, "Bill Uploaded At"] if src != "Bill Uploaded At" else [src]
        c = c.sort_values(keys, ascending=not desc, na_position="last", kind="stable")
        out = pd.DataFrame({k: c[col] for k, (col, _) in self.CUSTOMER_COLS.items()})
        out["store_key"] = c["store_key"]   # lets the page jump to "all customers of this store"
        out["store"] = out["store"].fillna("").astype(str).str.strip()
        out["city"] = _title(out["city"].fillna("").astype(str).str.lower())
        return out, counts

    def customers(self, filters=None, q="", status=None, sort="date", desc=True, page=1, size=50, store=None):
        out, counts = self.customer_frame(filters, q, status, sort, desc, store)
        size = max(1, min(int(size), 500))
        pages = max(1, -(-len(out) // size))
        page = max(1, min(int(page), pages))
        rows = out.iloc[(page - 1) * size: page * size]
        return {"total": int(len(out)), "page": page, "pages": pages, "size": size,
                "status_counts": counts, "rows": _records(rows)}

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
            names = self.store_names
            g = c.groupby("store_key").agg(
                city=("Store City", "first"), state=("state", "first"), registrations=("Mobile", "size"),
                completed=("completed", "sum"), approved=("approved", "sum"), pending=("pending", "sum"),
                not_completed=("not_completed", "sum"), rejected=("rejected", "sum"),
            ).reset_index()
            g["store"] = _title(g["store_key"].map(names).fillna("(no name)").str.lower())
            g["city"] = _title(g["city"].astype(str).str.lower())
            g = g.sort_values(["registrations", "completed"], ascending=False)
        else:
            g = pd.DataFrame(columns=["store_key", "city", "state", "registrations", "completed", "approved", "pending",
                                      "not_completed", "rejected", "store"])
        top = g.copy()  # every store; the frontend searches, sorts and pages them
        top["rank"] = range(1, len(top) + 1)
        top["completion_rate"] = (top["completed"] / top["registrations"]).astype(float).round(4) if len(top) else []
        stores = top[["rank", "store_key", "store", "city", "state", "registrations", "completed", "not_completed", "approved",
                      "pending", "rejected", "completion_rate"]]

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

        # distributors: registrations, kits and audits per distributor (everything in the filtered view adds up)
        dc = c.groupby("distributor").agg(registrations=("Mobile", "size"), customers=("mob10", "nunique") if "mob10" in c else ("Mobile", "nunique"),
                                         stores=("store_key", "nunique"), approved=("approved", "sum"), pending=("pending", "sum"),
                                         rejected=("rejected", "sum"), completed=("completed", "sum"),
                                         by_store=("dist_by", lambda x: int((x == "store").sum())),
                                         by_bo=("dist_by", lambda x: int((x == "bo").sum())))
        dk = d.groupby("distributor").agg(kits=("status", "size"), delivered=("status", lambda x: int((x == "delivered").sum())))
        da = f.groupby("distributor").agg(audits=("Shop Name", "size"))
        ds = dc.join(dk, how="outer").join(da, how="outer").fillna(0).astype(int).reset_index().rename(columns={"index": "distributor"})
        ds["states"] = ds["distributor"].map(lambda n: ", ".join((self.dist_info.get(n) or {}).get("home_states") or []))
        ds["rsms"] = ds["distributor"].map(lambda n: " / ".join((self.dist_info.get(n) or {}).get("rsms") or []))
        ds["listed"] = ds["distributor"].isin([k for k, v in self.dist_info.items() if v["distributor"] != UNASSIGNED])
        ds["approval_rate"] = (ds["approved"] / ds["registrations"].where(ds["registrations"] > 0)).round(4)
        ds["delivery_rate"] = (ds["delivered"] / ds["kits"].where(ds["kits"] > 0)).round(4)
        ds = ds.sort_values(["registrations", "kits"], ascending=False)
        ds = pd.concat([ds[ds["distributor"] != UNASSIGNED], ds[ds["distributor"] == UNASSIGNED]])

        # dispatch by hub / state / district
        KIT_STATUSES = ["delivered", "out_for_delivery", "in_transit", "failed_rto", "no_status"]

        def kit_rows(keys):
            if not len(d):
                return []
            t = pd.crosstab([d[k] for k in keys], d["status"]).reindex(columns=KIT_STATUSES, fill_value=0)
            t["shipped"] = t.sum(axis=1)
            t["delivery_rate"] = (t["delivered"] / t["shipped"]).round(4)
            if "hub" not in keys:   # hubs that shipped there, biggest first
                h = d.groupby(keys + ["hub"]).size().reset_index(name="n").sort_values(keys + ["n"], ascending=[True] * len(keys) + [False])
                t["hubs"] = h.groupby(keys)["hub"].agg(", ".join)
            t = t.reset_index().sort_values("shipped", ascending=False, kind="stable")
            out = []
            for r in t.to_dict("records"):
                row = {k: r[k] for k in keys} | {"shipped": int(r["shipped"])} | {k: int(r[k]) for k in KIT_STATUSES}
                row["delivery_rate"] = float(r["delivery_rate"])
                if "hubs" in r:
                    row["hubs"] = r["hubs"]
                out.append(row)
            return out
        disp = kit_rows(["hub"])
        disp_state = kit_rows(["state"])
        disp_district = kit_rows(["state", "district"])
        located = d["located_by"].value_counts().to_dict() if len(d) else {}

        kp = {
            "registrations": int(len(c)), "unique_customers": int(c["Mobile"].nunique()),
            "completed": int(c["completed"].sum()), "approved": int(c["approved"].sum()),
            "pending": int(c["pending"].sum()), "rejected": int(c["rejected"].sum()),
            "not_completed": int(c["not_completed"].sum()),
            "stores": int(c["store_key"].nunique()), "states": int(c["state"].nunique()),
            # rows from the Jio / pending lists (14-20 Dec) have no SKU count: average only the rows that do
            "avg_skus_per_bill": round(float(c["SKUs Purchased"].mean()), 2) if c["SKUs Purchased"].notna().any() else None,
            "branding_audits": int(len(f)), "branding_asms": int(f["asm"].nunique()),
            "branding_dup_phones": int(f["Retailer Phone Number"].duplicated().sum()),
            "kits_shipped": int(len(d)), "kits_delivered": int((d["status"] == "delivered").sum()),
            "kits_failed": int((d["status"] == "failed_rto").sum()),
        }
        rw = self.rewards(filters)["summary"]
        kp["prizes_awarded"], kp["hotstar"] = rw["awarded"], rw["hotstar"]

        reg_days = [x for x in daily_rows if x["registrations"] is not None]
        aud_days = [x for x in daily_rows if x["branding_audits"]]
        peak_p = max(reg_days, key=lambda x: x["pending"]) if reg_days else None
        peak_a = max(aud_days, key=lambda x: x["branding_audits"]) if aud_days else None
        single = depth[depth["bucket"] == "1 registration"]
        ten = depth[depth["bucket"] == "10+"]
        worst = min(disp, key=lambda r: r["delivery_rate"]) if disp else None
        most_rto = max(disp, key=lambda r: r["failed_rto"]) if disp else None
        ra = self.retailers(filters)
        rows = ra["rows"]
        na = [r for r in rows if r["activation"] == "Not activated"]
        nst = lambda *ss: sum(1 for r in na if r["status"] in ss)
        target = {
            **ra["summary"],
            "na_on_way": nst("in_transit", "out_for_delivery"),
            "na_in_transit": nst("in_transit"), "na_out": nst("out_for_delivery"),
            "na_rto": nst("failed_rto"), "na_no_status": nst("no_status"),
            "states": [{"state": x["state"], "target": x["delivered_not_activated"], "delivered": x["delivered"],
                        "delivered_rate": x["delivered_rate"]}
                       for x in sorted(ra["by_state"], key=lambda x: -x["delivered_not_activated"])
                       if x["delivered_not_activated"] and x["state"] != "Unknown"][:6],
            "hubs": [{"hub": x["hub"], "target": x["delivered_not_activated"]}
                     for x in sorted(ra["by_hub"], key=lambda x: -x["delivered_not_activated"]) if x["delivered_not_activated"]],
        }
        rates = {
            "completion_rate": div(kp["completed"], kp["registrations"]),
            "approval_rate": div(kp["approved"], kp["completed"]),
            "dropoff_rate": div(kp["not_completed"], kp["registrations"]),
            "kit_delivery_rate": div(kp["kits_delivered"], kp["kits_shipped"]),
            "retailer_activation_rate": ra["summary"]["rate"],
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
            "basket": _records(basket), "asm": _records(asm), "distributors": _records(dist), "dist_summary": _records(ds),
            "rsm": _records(rsm), "rsm_order": RSM_ORDER, "dispatch": disp,
            "dispatch_state": disp_state, "dispatch_district": disp_district,
            "dispatch_located": {k: int(v) for k, v in located.items()},
            "retailer_target": target,
        }


def build_dashboard(data_dir=DATA_DIR, filters=None):
    return PowerplayData(data_dir).dashboard(filters)


if __name__ == "__main__":
    p = PowerplayData()
    import json
    print(json.dumps(p.options(), indent=1)[:3000])
    print(p.dashboard({"rsm": ["Amit"]})["kpis"])
