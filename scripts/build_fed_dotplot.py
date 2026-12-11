from __future__ import annotations
import json, re, datetime
from pathlib import Path
from bs4 import BeautifulSoup
import requests

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs" / "data" / "fed-dot-plot.json"
HEADERS = {"User-Agent": "BISTMarketBreadth/1.0 (Fed SEP chart; contact: site maintainer)"}
YEARS = sorted({datetime.date.today().year, datetime.date.today().year - 1})

def get_soup(url):
    response = requests.get(url, headers=HEADERS, timeout=30)
    response.raise_for_status()
    return BeautifulSoup(response.text, "html.parser")

def find_releases():
    found = {}
    for year in YEARS:
        archive = f"https://www.federalreserve.gov/newsevents/pressreleases/{year}-press-fomc.htm"
        soup = get_soup(archive)
        for a in soup.find_all("a", href=True):
            title = " ".join(a.get_text(" ", strip=True).split())
            if "release economic projections" not in title.lower():
                continue
            href = a["href"]
            match = re.search(r"(20\\d{6})", href) or re.search(r"(20\\d{6})", title)
            if not match:
                continue
            date = match.group(1)
            source = f"https://www.federalreserve.gov/monetarypolicy/fomcprojtabl{date}.htm"
            found[date] = {"date": f"{date[:4]}-{date[4:6]}-{date[6:]}", "source": source}
    return sorted(found.values(), key=lambda item: item["date"])

def parse_projection(release):
    soup = get_soup(release["source"])
    heading = next((h for h in soup.find_all(re.compile("^h[1-6]$")) if "Figure 2." in h.get_text()), None)
    if not heading:
        raise RuntimeError(f"Figure 2 not found: {release['source']}")
    table = heading.find_next("table")
    if not table:
        raise RuntimeError(f"Dot-plot table not found: {release['source']}")
    rows = table.find_all("tr")
    years = [cell.get_text(" ", strip=True) for cell in rows[0].find_all(["th", "td"])][1:]
    years = [re.sub(r"\\s+", " ", year).strip() for year in years]
    points = []
    for row in rows[1:]:
        cells = [cell.get_text(" ", strip=True).replace("\\xa0", "").strip() for cell in row.find_all(["th", "td"])]
        if len(cells) < 2:
            continue
        try:
            rate = float(cells[0])
        except ValueError:
            continue
        for year, raw_count in zip(years, cells[1:]):
            if raw_count.isdigit() and int(raw_count) > 0:
                for _ in range(int(raw_count)):
                    points.append({"year": year, "rate": rate, "count": 1})
    if not points or len(years) != 5:
        raise RuntimeError(f"Unexpected Figure 2 table structure: {release['source']}")
    date = release["date"]
    month = datetime.date.fromisoformat(date).strftime("%b")
    return {"date": date, "label": f"{month} Dots", "source": release["source"], "years": years, "points": points}

def main():
    releases = find_releases()
    if len(releases) < 2:
        raise RuntimeError("Could not locate two official SEP releases")
    parsed = [parse_projection(item) for item in releases[-2:]]
    payload = {"checkedAt": datetime.datetime.now(datetime.timezone.utc).date().isoformat(), "releases": parsed}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\\n", encoding="utf-8")

if __name__ == "__main__":
    main()