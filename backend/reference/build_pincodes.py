"""Build pincode_directory.csv (pincode -> district, state) from the India Post All India Pincode Directory.

Source: data.gov.in "All India Pincode Directory" (Government Open Data License - India),
        GitHub copy: https://raw.githubusercontent.com/dropdevrahul/pincodes-india/main/pincode.csv

Run from this folder to refresh:   python build_pincodes.py
It downloads the source (~24 MB), keeps one row per pincode (the district/state most of its post offices
are in) and writes pincode_directory.csv (~0.5 MB), which data_builder.py reads.
"""
import pathlib
import urllib.request

import pandas as pd

URL = "https://raw.githubusercontent.com/dropdevrahul/pincodes-india/main/pincode.csv"
HERE = pathlib.Path(__file__).resolve().parent
RAW = HERE / "pincodes_raw.csv"
OUT = HERE / "pincode_directory.csv"

# India Post state names -> the spellings used in the Powerplay customer file
STATE_FIX = {
    "ANDAMAN AND NICOBAR ISLANDS": "Andaman and Nico.In.",
    "CHHATTISGARH": "Chattisgarh",
    "PUDUCHERRY": "Pondicherry",
    "THE DADRA AND NAGAR HAVELI AND DAMAN AND DIU": "Dadra and Nagar Haveli and Daman and Diu",
}


def build(download=True):
    if download or not RAW.exists():
        urllib.request.urlretrieve(URL, RAW)
    r = pd.read_csv(RAW, dtype=str).drop_duplicates()
    r = r[r["Pincode"].str.fullmatch(r"\d{6}", na=False)]
    r["state"] = r["StateName"].str.strip().map(lambda s: STATE_FIX.get(s, s.title().replace(" And ", " and ")))
    r["district"] = r["District"].str.strip().str.title()
    best = (r.groupby(["Pincode", "state", "district"]).size().rename("n").reset_index()
              .sort_values(["Pincode", "n"], ascending=[True, False]).drop_duplicates("Pincode"))
    best.rename(columns={"Pincode": "pincode"})[["pincode", "district", "state"]].to_csv(OUT, index=False)
    return len(best)


if __name__ == "__main__":
    print(f"{build(download=not RAW.exists())} pincodes written to {OUT}")
