#!/usr/bin/env python3
"""Build point-in-time equal-weight synthetic OHLC charts for BIST universes.

Historical membership uses dated Borsa Istanbul review snapshots (archived from
BIST annual constituent workbooks). All-shares baskets also admit new tickers
on their first available daily quote after a snapshot. Prices are third-party
Yahoo Finance data, so daily quote coverage is reported per candle.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from collections import Counter
from bisect import bisect_right
from io import StringIO
import json
from pathlib import Path
import time

import numpy as np
import pandas as pd
import requests
import yfinance as yf

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "docs" / "data" / "indices.json"
RS_RATING_OUTPUT = ROOT / "docs" / "data" / "rs_ratings.json"
MEMBERS_URL = "https://www.borsaistanbul.com/datum/hisse_endeks_ds.csv"
HISTORICAL_MEMBERS_URL = (
    "https://raw.githubusercontent.com/GocmenCo/bist-constituents/master/"
    "data/bist_constituents.csv"
)
BASE_VALUE = 1000.0
# VİOP derivative underlyings listed by Borsa İstanbul: listed shares plus
# TRALT/TRMET precious-metal certificates.
VIOP_RATING_TICKERS = {
    "AEFES", "AKBNK", "AKSEN", "ALARK", "ARCLK", "ASELS", "ASTOR", "BIMAS",
    "BRSAN", "CIMSA", "DOAS", "DOHOL", "EKGYO", "ENJSA", "ENKAI", "EREGL",
    "FROTO", "GARAN", "GUBRF", "HALKB", "HEKTS", "ISCTR", "KCHOL", "KRDMD",
    "MGROS", "ODAS", "OYAKC", "PETKM", "PGSUS", "SAHOL", "SASA", "SISE",
    "SOKM", "TAVHL", "TCELL", "THYAO", "TKFEN", "TOASO", "TSKB", "TTKOM",
    "TRALT", "TRMET", "TUPRS", "ULKER", "VAKBN", "VESTL", "YKBNK",
}
PERIOD = "5y"  # Re-scan recent closes on every scheduled or manual refresh.
SECTOR_INDEXES = [
    ("XBANK", "Bankacılık"), ("XSGRT", "Sigorta"), ("XGMYO", "Gayrimenkul Yatırım Ortaklığı"),
    ("XHOLD", "Holding ve Yatırım"), ("XBLSM", "Bilişim"), ("XUTEK", "Teknoloji"),
    ("XGIDA", "Gıda ve İçecek"), ("XULAS", "Ulaştırma"), ("XTRZM", "Turizm"),
    ("XELKT", "Elektrik"), ("XMADN", "Madencilik"), ("XKMYA", "Kimya, Petrol ve Plastik"),
    ("XTEKS", "Tekstil ve Deri"), ("XILTM", "İletişim"),
    ("XUSIN", "Sınai"), ("XUHIZ", "Hizmetler"), ("XUMAL", "Mali"),
]
# More specific classifications based on issuer activity descriptions (KAP/company sources).
# The official BIST component file only gives broad index memberships such as XUSIN.
COMPANY_SUBSECTORS = {
    "TOASO": "Otomotiv",
    "FROTO": "Otomotiv",
    "ASELS": "Savunma Sanayi",
}
# Issuer-specific parent sector when the BIST component file has no suitable label.
COMPANY_SECTORS = {
    "ASELS": "Teknoloji",
}
INDEXES = {
    "XU100": {"name": "BIST 100 Eşit Ağırlık", "short_name": "BIST 100", "color": "#75adf5", "minimum": 50},
    "XU030": {"name": "BIST 30 Eşit Ağırlık", "short_name": "BIST 30", "color": "#42c7a5", "minimum": 20},
    "XTUMY": {"name": "BIST Tüm-100 Eşit Ağırlık", "short_name": "XTUMY", "color": "#d69cff", "minimum": 50},
    "XUTUM": {"name": "BIST Tüm Eşit Ağırlık", "short_name": "Tüm BIST", "color": "#ffb86b", "minimum": 100},
}


def load_current_members() -> tuple[dict[str, set[str]], str, dict[str, str]]:
    response = requests.get(MEMBERS_URL, timeout=45)
    response.raise_for_status()
    text = response.content.decode("utf-8-sig", errors="replace")
    frame = pd.read_csv(StringIO(text), sep=";", dtype=str)
    required = {"ENDEKS KODU", "BILESEN KODU"}
    if not required.issubset(frame.columns):
        raise ValueError(f"BIST component file columns changed: {list(frame.columns)}")
    frame = frame.iloc[1:].copy()
    frame["index_code"] = frame["ENDEKS KODU"].str.strip().str.upper()
    frame["ticker"] = (
        frame["BILESEN KODU"].str.strip().str.upper()
        .str.replace(r"\.E$", "", regex=True)
    )
    frame = frame[frame["ticker"].str.fullmatch(r"[A-Z0-9]+", na=False)]
    current = {
        code: set(frame.loc[frame.index_code == code, "ticker"])
        for code in INDEXES
    }
    for code, config in INDEXES.items():
        if len(current[code]) < config["minimum"]:
            raise ValueError(f"Current BIST membership missing/too small for {code}: {len(current[code])}")
    sectors: dict[str, str] = {}
    for index_code, label in SECTOR_INDEXES:
        for ticker in frame.loc[frame.index_code == index_code, "ticker"]:
            sectors.setdefault(ticker, label)
    for ticker, label in COMPANY_SECTORS.items():
        if ticker in current["XUTUM"]:
            sectors[ticker] = label
    return current, datetime.now(timezone.utc).isoformat(), sectors


def load_historical_members() -> dict[str, dict[pd.Timestamp, set[str]]]:
    response = requests.get(HISTORICAL_MEMBERS_URL, timeout=60)
    response.raise_for_status()
    frame = pd.read_csv(StringIO(response.content.decode("utf-8-sig")))
    required = {"snapshot_date", "ticker", "index"}
    if not required.issubset(frame.columns):
        raise ValueError(f"Historical membership archive columns changed: {list(frame.columns)}")
    frame["snapshot_date"] = pd.to_datetime(frame["snapshot_date"], errors="coerce").dt.normalize()
    frame["ticker"] = frame["ticker"].astype(str).str.strip().str.upper()
    frame["index"] = frame["index"].fillna("").astype(str).str.strip().str.upper()
    frame = frame[
        frame["snapshot_date"].notna()
        & frame["ticker"].str.fullmatch(r"[A-Z0-9]+", na=False)
    ]
    snapshots: dict[str, dict[pd.Timestamp, set[str]]] = {code: {} for code in INDEXES}
    for date, rows in frame.groupby("snapshot_date", sort=True):
        market = set(rows["ticker"])
        tiers = rows.set_index("ticker")["index"]
        xu100 = set(tiers.index[tiers.isin({"XU030", "XU050", "XU100"})])
        xu030 = set(tiers.index[tiers == "XU030"])
        # Review dates are published before final memberships; preserve broad
        # listing snapshots but skip an index snapshot unless its set is valid.
        if len(xu100) >= INDEXES["XU100"]["minimum"]:
            snapshots["XU100"][date] = xu100
            snapshots["XU030"][date] = xu030
            snapshots["XTUMY"][date] = market - xu100
        snapshots["XUTUM"][date] = market
    if not snapshots["XUTUM"] or not snapshots["XU100"]:
        raise ValueError("Historical BIST membership archive did not contain usable snapshots")
    if not snapshots["XU030"] or not snapshots["XTUMY"]:
        raise ValueError("Historical membership archive is incomplete for XU030/XTUMY")
    return snapshots


def apply_current_members(
    history: dict[str, dict[pd.Timestamp, set[str]]],
    current: dict[str, set[str]],
    fetched_at: str,
) -> tuple[dict[str, dict[pd.Timestamp, set[str]]], pd.Timestamp]:
    fetched_day = pd.Timestamp(fetched_at[:10])
    # BIST reviews take effect at quarter boundaries. The current live component
    # file reflects the review in force during the current quarter.
    month = ((fetched_day.month - 1) // 3) * 3 + 1
    effective_date = pd.Timestamp(year=fetched_day.year, month=month, day=1)
    for code, members in current.items():
        history[code][effective_date] = set(members)
    return history, effective_date


def download_prices(symbols: list[str]) -> dict[str, pd.DataFrame]:
    result: dict[str, pd.DataFrame] = {}
    for start in range(0, len(symbols), 35):
        batch = symbols[start:start + 35]
        raw = yf.download(
            [f"{symbol}.IS" for symbol in batch],
            period=PERIOD,
            interval="1d",
            auto_adjust=True,
            actions=False,
            progress=False,
            threads=True,
            group_by="ticker",
            timeout=45,
        )
        for symbol in batch:
            yahoo_symbol = f"{symbol}.IS"
            if isinstance(raw.columns, pd.MultiIndex):
                if yahoo_symbol in raw.columns.get_level_values(0):
                    data = raw[yahoo_symbol].copy()
                elif yahoo_symbol in raw.columns.get_level_values(-1):
                    data = raw.xs(yahoo_symbol, axis=1, level=-1).copy()
                else:
                    continue
            else:
                data = raw.copy()
            data.columns = [str(column).lower() for column in data.columns]
            if not {"open", "high", "low", "close"}.issubset(data.columns):
                continue
            data = data[["open", "high", "low", "close"]].apply(pd.to_numeric, errors="coerce")
            data = data.dropna(subset=["open", "high", "low", "close"])
            data = data[(data[["open", "high", "low", "close"]] > 0).all(axis=1)]
            if not data.empty:
                data.index = pd.to_datetime(data.index).tz_localize(None).normalize()
                result[symbol] = data[~data.index.duplicated(keep="last")]
        if start + 35 < len(symbols):
            time.sleep(2)
    return result



def classify_price_stage(close: pd.Series) -> pd.Series:
    """Classify weekly closes using price versus 30-week SMA; volume is not used."""
    weekly = close.resample("W-FRI").last().dropna()
    average = weekly.rolling(30, min_periods=30).mean()
    slope = average / average.shift(4) - 1
    prior_slope = average.shift(4) / average.shift(8) - 1
    distance = weekly / average - 1
    valid = average.notna() & slope.notna() & prior_slope.notna()
    stage = pd.Series(float("nan"), index=weekly.index)
    stage.loc[valid] = 5  # transition / no clear match
    stage.loc[valid & (slope >= .01) & (weekly > average)] = 2
    stage.loc[valid & (slope <= -.01) & (weekly < average)] = 4
    stage.loc[valid & (slope.abs() < .01) & (distance.abs() <= .05) & (prior_slope <= -.01)] = 1
    stage.loc[valid & (slope.abs() < .01) & (distance.abs() <= .05) & (prior_slope >= .01)] = 3
    return stage



def build_market_breadth(prices: dict[str, pd.DataFrame], universe: set[str], benchmark: pd.DataFrame | None) -> dict:
    """Price-only market breadth and historical Stage 2/4 breadth for current XUTUM members."""
    benchmark_close = pd.to_numeric(benchmark["close"], errors="coerce").dropna() if benchmark is not None and not benchmark.empty and "close" in benchmark else pd.Series(dtype=float)
    if benchmark_close.empty:
        raise ValueError("XU100 has no usable prices for market breadth")
    benchmark_as_of = benchmark_close.index.max()
    rows = []
    for symbol in sorted(universe):
        frame = prices.get(symbol)
        if frame is None or frame.empty or "close" not in frame:
            continue
        close = pd.to_numeric(frame["close"], errors="coerce").dropna()
        close = close.loc[close.index <= benchmark_as_of]
        if not close.empty:
            rows.append((symbol, close))

    # Use a single date shared by a meaningful part of the stock universe.
    # An index provider can publish a new benchmark close before constituent
    # prices are available; counting that sparse date produced misleading 3/0 breadth.
    coverage_by_date = Counter()
    for _, close in rows:
        for date in close.index[1:]:
            coverage_by_date[date] += 1
    minimum_daily_coverage = max(30, (len(universe) + 1) // 2)
    common_dates = [date for date, coverage in coverage_by_date.items() if coverage >= minimum_daily_coverage]
    adequate_coverage = bool(common_dates)
    as_of = max(common_dates) if adequate_coverage else benchmark_as_of
    observed_coverage = coverage_by_date.get(as_of, 0)
    aligned_rows = [(symbol, close.loc[close.index <= as_of]) for symbol, close in rows]
    latest = [
        (symbol, close) for symbol, close in aligned_rows
        if adequate_coverage and as_of in close.index and close.index.get_loc(as_of) > 0
    ]
    advancing = declining = unchanged = 0
    for _, close in latest:
        delta = float(close.loc[as_of]) - float(close.iloc[close.index.get_loc(as_of) - 1])
        if delta > 0: advancing += 1
        elif delta < 0: declining += 1
        else: unchanged += 1
    highs = lows = both_extremes = high_low_eligible = 0
    stage_counts = {"stage1": 0, "stage2": 0, "stage3": 0, "stage4": 0, "transition": 0}
    stage_eligible = stage_insufficient = 0
    dates = benchmark_close.index[benchmark_close.index <= as_of]
    stage2_daily = [0] * len(dates)
    stage4_daily = [0] * len(dates)
    eligible_daily = [0] * len(dates)
    high_count_daily = pd.Series(0, index=dates, dtype="int64")
    low_count_daily = pd.Series(0, index=dates, dtype="int64")
    high_low_eligible_daily = pd.Series(0, index=dates, dtype="int64")
    for _, close in aligned_rows:
        rolling_high = close.rolling(252, min_periods=252).max()
        rolling_low = close.rolling(252, min_periods=252).min()
        has_52w = rolling_high.notna() & rolling_low.notna()
        is_high = has_52w & (close >= rolling_high * (1 - 1e-10))
        is_low = has_52w & (close <= rolling_low * (1 + 1e-10))
        both = is_high & is_low
        high_count_daily += (is_high & ~both).reindex(dates, fill_value=False).astype("int64")
        low_count_daily += (is_low & ~both).reindex(dates, fill_value=False).astype("int64")
        high_low_eligible_daily += has_52w.reindex(dates, fill_value=False).astype("int64")
        if as_of in close.index and bool(has_52w.loc[as_of]):
            high_low_eligible += 1
            if bool(both.loc[as_of]): both_extremes += 1
            elif bool(is_high.loc[as_of]): highs += 1
            elif bool(is_low.loc[as_of]): lows += 1

        stage_series = classify_price_stage(close)
        current_stage = stage_series.dropna()
        if current_stage.empty or (as_of - current_stage.index[-1]).days > 10:
            stage_insufficient += 1
            continue
        current_stage_value = int(current_stage.iloc[-1])
        stage_eligible += 1
        stage_name = {1: "stage1", 2: "stage2", 3: "stage3", 4: "stage4"}.get(current_stage_value, "transition")
        stage_counts[stage_name] += 1

        daily_states = stage_series.reindex(dates, method="ffill")
        for position, value in enumerate(daily_states):
            if pd.isna(value):
                continue
            eligible_daily[position] += 1
            if int(value) == 2: stage2_daily[position] += 1
            elif int(value) == 4: stage4_daily[position] += 1

    net_high_lows_daily = high_count_daily - low_count_daily
    sma20_daily = net_high_lows_daily.where(high_low_eligible_daily > 0).rolling(20, min_periods=20).mean()
    high_low_history = []
    for date in dates:
        sma_value = sma20_daily.loc[date]
        high_count = int(high_count_daily.loc[date])
        low_count = int(low_count_daily.loc[date])
        high_low_history.append({
            "time": date.strftime("%Y-%m-%d"),
            "new_highs": high_count,
            "new_lows": low_count,
            "net_new_highs": high_count - low_count,
            "sma20": round(float(sma_value), 2) if pd.notna(sma_value) else None,
            "eligible": int(high_low_eligible_daily.loc[date]),
        })

    stage_history = []
    for position, date in enumerate(dates):
        eligible = eligible_daily[position]
        stage_history.append({
            "time": date.strftime("%Y-%m-%d"),
            "stage2_pct": round(100 * stage2_daily[position] / eligible, 2) if eligible else None,
            "stage4_pct": round(100 * stage4_daily[position] / eligible, 2) if eligible else None,
            "eligible": eligible,
        })
    return {
        "as_of": as_of.strftime("%Y-%m-%d"), "benchmark_as_of": benchmark_as_of.strftime("%Y-%m-%d"),
        "universe": "XUTUM", "universe_count": len(universe),
        "daily_coverage": len(latest) if adequate_coverage else observed_coverage,
        "daily_coverage_threshold": minimum_daily_coverage,
        "daily_coverage_ok": adequate_coverage,
        "advancing": advancing if adequate_coverage else None,
        "declining": declining if adequate_coverage else None,
        "unchanged": unchanged if adequate_coverage else None,
        "advance_decline_pct": round(100 * advancing / (advancing + declining), 2) if adequate_coverage and advancing + declining else None,
        "high_low_eligible": high_low_eligible, "new_highs": highs, "new_lows": lows, "both_extremes": both_extremes,
        "high_low_pct": round(100 * highs / (highs + lows), 2) if highs + lows else None,
        "high_low_history": high_low_history,
        "stage_counts": stage_counts, "stage_eligible": stage_eligible, "stage_insufficient": stage_insufficient,
        "stage_history": stage_history,
        "stage_method": "Fiyat bazlı haftalık 30 haftalık ortalama kullanılır. Dört haftalık eğimde ±%1 ve fiyat/ortalama mesafesinde ±%5 yaklaşık eşiklerdir; hacim kullanılmaz."
    }


def build_rs_ratings(
    prices: dict[str, pd.DataFrame],
    universe: set[str],
    sectors: dict[str, str],
    updated_at: str,
) -> dict:
    """Rank current XUTUM shares and sectors by 1/3/6-month relative strength vs XU100."""
    benchmark = prices.get("XU100")
    if benchmark is None or benchmark.empty or "close" not in benchmark:
        raise ValueError("Yahoo Finance returned no XU100 benchmark prices")
    benchmark_close = pd.to_numeric(benchmark["close"], errors="coerce").dropna()
    if benchmark_close.empty:
        raise ValueError("XU100 benchmark has no usable closing prices")
    as_of = benchmark_close.index.max()
    periods = {"1m": 1, "3m": 3, "6m": 6}
    period_values: dict[str, dict[str, float]] = {period: {} for period in periods}
    sector_values: dict[str, dict[str, float]] = {period: {} for period in periods}

    for period, months in periods.items():
        cutoff = as_of - pd.DateOffset(months=months)
        benchmark_start = benchmark_close.loc[benchmark_close.index <= cutoff]
        benchmark_end = benchmark_close.loc[benchmark_close.index <= as_of]
        if benchmark_start.empty or benchmark_end.empty:
            continue
        b_start_date, b_start = benchmark_start.index[-1], float(benchmark_start.iloc[-1])
        b_end_date, b_end = benchmark_end.index[-1], float(benchmark_end.iloc[-1])
        if (cutoff - b_start_date).days > 10 or (as_of - b_end_date).days > 7 or b_start <= 0:
            continue
        benchmark_return = b_end / b_start
        for ticker in universe:
            data = prices.get(ticker)
            if data is None or data.empty or "close" not in data:
                continue
            close = pd.to_numeric(data["close"], errors="coerce").dropna()
            start = close.loc[close.index <= cutoff]
            end = close.loc[close.index <= as_of]
            if start.empty or end.empty or (cutoff - start.index[-1]).days > 10 or (as_of - end.index[-1]).days > 7:
                continue
            start_value, end_value = float(start.iloc[-1]), float(end.iloc[-1])
            value = (end_value / start_value / benchmark_return - 1) * 100 if start_value > 0 else None
            if value is not None:
                period_values[period][ticker] = value

        grouped: dict[str, list[float]] = {}
        for ticker, relative_return in period_values[period].items():
            sector = sectors.get(ticker)
            if sector and sector != "—":
                grouped.setdefault(sector, []).append(relative_return)
        sector_values[period] = {
            sector: sum(values) / len(values)
            for sector, values in grouped.items() if values
        }

    ratings: dict[str, dict[str, int | None]] = {ticker: {} for ticker in universe}
    for period in periods:
        values = period_values[period]
        count = len(values)
        if count == 1:
            ratings[next(iter(values))][period] = 50
        elif count > 1:
            ranks = pd.Series(values).rank(method="average", ascending=True)
            for ticker, rank in ranks.items():
                ratings[ticker][period] = int(round((float(rank) - 1) / (count - 1) * 100))
        for ticker in universe:
            ratings[ticker].setdefault(period, None)

    sector_names = sorted({sectors.get(ticker) for ticker in universe if sectors.get(ticker) and sectors.get(ticker) != "—"})
    sector_ratings: dict[str, dict[str, int | None]] = {sector: {} for sector in sector_names}
    for period in periods:
        values = sector_values[period]
        count = len(values)
        if count == 1:
            sector_ratings[next(iter(values))][period] = 50
        elif count > 1:
            ranks = pd.Series(values).rank(method="average", ascending=True)
            for sector, rank in ranks.items():
                sector_ratings[sector][period] = int(round((float(rank) - 1) / (count - 1) * 100))
        for sector in sector_names:
            sector_ratings[sector].setdefault(period, None)

    rows = [
        {"ticker": ticker, "sector": sectors.get(ticker, "—"), "subsector": COMPANY_SUBSECTORS.get(ticker, "—"), "ratings": ratings[ticker]}
        for ticker in sorted(universe)
    ]
    sector_rows = [
        {"sector": sector, "ratings": sector_ratings[sector]}
        for sector in sector_names
    ]
    return {
        "updated_at": updated_at,
        "as_of": as_of.strftime("%Y-%m-%d"),
        "benchmark": "XU100",
        "universe": "XUTUM",
        "method": "Hisse ve sektör RS değerleri XU100'e göre göreli performans üzerinden hesaplanır. Sektör getirisi, sınıflandırılmış güncel XUTUM hisselerinin eşit ağırlıklı ortalamasıdır.",
        "rows": rows,
        "sector_rows": sector_rows,
        "viop_rows": [row for row in rows if row["ticker"] in VIOP_RATING_TICKERS],
        "viop_universe": "Borsa İstanbul VİOP dayanak payları ve TRALT/TRMET kıymetli maden sertifikaları; RS yüzdelikleri güncel XUTUM evreninde hesaplanır.",
    }


def add_broad_universe_ipo_dates(
    history: dict[pd.Timestamp, set[str]],
    prices: dict[str, pd.DataFrame],
) -> dict[pd.Timestamp, set[str]]:
    """Move newly observed all-share listings to their first available quote date."""
    dates = sorted(history)
    if len(dates) < 2:
        return history
    additions: dict[pd.Timestamp, set[str]] = {}
    for prior_date, review_date in zip(dates, dates[1:]):
        new_tickers = history[review_date] - history[prior_date]
        for ticker in new_tickers:
            ticker_prices = prices.get(ticker)
            if ticker_prices is None or ticker_prices.empty:
                continue
            first_quote = ticker_prices.index.min()
            if prior_date < first_quote <= review_date:
                additions.setdefault(first_quote, set()).add(ticker)
    # The latest quarterly review can be only partially represented in the
    # archive. Existing price series identify current-quarter first quotes.
    last_review = dates[-1]
    for ticker in history[last_review]:
        ticker_prices = prices.get(ticker)
        if ticker_prices is None or ticker_prices.empty:
            continue
        first_quote = ticker_prices.index.min()
        if last_review < first_quote:
            additions.setdefault(first_quote, set()).add(ticker)

    # An IPO date is an additive membership event, not a replacement
    # snapshot. Carry the active basket forward and add the new listings.
    for date, tickers in sorted(additions.items()):
        if date in history:
            history[date].update(tickers)
            continue
        prior_dates = [snapshot_date for snapshot_date in history if snapshot_date < date]
        active = set(history[max(prior_dates)]) if prior_dates else set()
        history[date] = active | tickers
    return dict(sorted(history.items()))


def build_follow_through_history(
    prices: dict[str, pd.DataFrame],
    history: dict[pd.Timestamp, set[str]],
    benchmark: pd.DataFrame | None,
    as_of: str,
) -> list[list]:
    """Count consecutive positive and negative closes in the point-in-time market.

    Each row is [follow date, positive follow count, prior positive count,
    negative follow count, prior negative count, priced count, universe count].
    A stock must have three consecutive benchmark-session closes. Membership is
    evaluated on the first move's date. Flat follow sessions do not continue.
    """
    if benchmark is None or benchmark.empty or not history or "close" not in benchmark:
        return []

    benchmark_close = pd.to_numeric(benchmark["close"], errors="coerce").dropna()
    cutoff = pd.Timestamp(as_of)
    snapshot_dates = sorted(history)
    snapshots = [history[date] for date in snapshot_dates]
    all_symbols = set().union(*history.values())
    # The benchmark feed can omit a session even when stock quotes exist.
    # Include well-covered stock sessions so a missing benchmark date cannot
    # turn nonconsecutive closes into a follow-through observation.
    calendar_coverage = Counter()
    for symbol in all_symbols:
        frame = prices.get(symbol)
        if frame is None or frame.empty or "close" not in frame:
            continue
        close = pd.to_numeric(frame["close"], errors="coerce").dropna()
        calendar_coverage.update(close.index[(close.index <= cutoff) & (close > 0)].unique())
    sessions = set(benchmark_close.index[benchmark_close.index <= cutoff])
    for date, count in calendar_coverage.items():
        snapshot_index = bisect_right(snapshot_dates, date) - 1
        if snapshot_index >= 0 and count >= max(30, (len(snapshots[snapshot_index]) + 1) // 2):
            sessions.add(date)
    dates = pd.DatetimeIndex(sorted(sessions))
    if len(dates) < 3:
        return []
    members_by_session = [set(), set()]
    for position in range(2, len(dates)):
        snapshot_index = bisect_right(snapshot_dates, dates[position - 1]) - 1
        members_by_session.append(snapshots[snapshot_index] if snapshot_index >= 0 else set())

    universe_counts = np.array([len(members) for members in members_by_session], dtype=np.int64)
    priced = np.zeros(len(dates), dtype=np.int64)
    positive = np.zeros(len(dates), dtype=np.int64)
    positive_follow = np.zeros(len(dates), dtype=np.int64)
    negative = np.zeros(len(dates), dtype=np.int64)
    negative_follow = np.zeros(len(dates), dtype=np.int64)

    for symbol in all_symbols:
        frame = prices.get(symbol)
        if frame is None or frame.empty or "close" not in frame:
            continue
        close = pd.to_numeric(frame["close"], errors="coerce").reindex(dates)
        current = close.to_numpy(dtype=float)
        previous = close.shift(1).to_numpy(dtype=float)
        before = close.shift(2).to_numpy(dtype=float)
        active = np.fromiter((symbol in members for members in members_by_session), dtype=bool, count=len(dates))
        valid = active & np.isfinite(current) & np.isfinite(previous) & np.isfinite(before)
        valid &= (current > 0) & (previous > 0) & (before > 0)
        was_positive = valid & (previous > before)
        was_negative = valid & (previous < before)
        priced += valid
        positive += was_positive
        negative += was_negative
        positive_follow += was_positive & (current > previous)
        negative_follow += was_negative & (current < previous)

    rows = []
    for position in range(2, len(dates)):
        universe = int(universe_counts[position])
        if not universe:
            continue
        coverage_ok = priced[position] >= max(30, (universe + 1) // 2)
        counts = [
            int(series[position]) if coverage_ok else None
            for series in (positive_follow, positive, negative_follow, negative)
        ]
        rows.append([
            dates[position].strftime("%Y-%m-%d"), *counts, int(priced[position]), universe,
        ])
    return rows



def build_candles(
    history: dict[pd.Timestamp, set[str]],
    prices: dict[str, pd.DataFrame],
    minimum: int,
) -> list[dict]:
    sessions = sorted(set().union(*(set(data.index) for data in prices.values())))
    if not sessions:
        raise ValueError("Yahoo Finance returned no usable daily OHLC")
    review_dates = sorted(history)
    review_pos = 0
    current_members: set[str] = set()
    last_close: dict[str, float] = {}
    candles: list[dict] = []
    index_close: float | None = None
    for date in sessions:
        while review_pos < len(review_dates) and review_dates[review_pos] <= date:
            current_members = set(history[review_dates[review_pos]])
            review_pos += 1
        if not current_members:
            continue
        rows = []
        for ticker in current_members:
            data = prices.get(ticker)
            if data is None or date not in data.index:
                continue
            bar = data.loc[date]
            previous = last_close.get(ticker)
            if previous is None:
                # A newly listed stock has no previous close. Anchor its first
                # day at the open; intraday movement is included from there.
                denominator = float(bar["open"])
                factors = {
                    field: float(bar[field]) / denominator
                    for field in ("open", "high", "low", "close")
                }
            else:
                factors = {
                    field: float(bar[field]) / previous
                    for field in ("open", "high", "low", "close")
                }
            factors["high"] = max(factors["high"], factors["open"], factors["close"])
            factors["low"] = min(factors["low"], factors["open"], factors["close"])
            rows.append(factors)
        # Track every available quote, including symbols outside the current
        # basket. If a ticker joins or rejoins at a review, its return starts
        # from the immediately preceding session rather than a stale old close.
        for ticker, data in prices.items():
            if date in data.index:
                last_close[ticker] = float(data.loc[date, "close"])
        if len(rows) < minimum:
            continue
        factors = pd.DataFrame(rows).mean(axis=0)
        if index_close is None:
            candle = {field: BASE_VALUE for field in ("open", "high", "low", "close")}
            index_close = BASE_VALUE
        else:
            candle = {
                field: round(index_close * float(factors[field]), 6)
                for field in ("open", "high", "low", "close")
            }
            candle["high"] = max(candle["high"], candle["open"], candle["close"])
            candle["low"] = min(candle["low"], candle["open"], candle["close"])
            index_close = candle["close"]
        candles.append({
            "time": date.strftime("%Y-%m-%d"),
            **candle,
            "constituent_count": len(rows),
            "universe_count": len(current_members),
        })
    if len(candles) < 2:
        raise ValueError("Insufficient history/price coverage to build index candles")
    return candles


def build_follow_through(
    history: dict[pd.Timestamp, set[str]],
    prices: dict[str, pd.DataFrame],
    minimum_coverage: int,
    threshold_pct: float = 4.0,
) -> dict | None:
    """Track the next session's close for constituents up at least 4% yesterday."""
    benchmark = prices.get("XU100")
    if benchmark is None or benchmark.empty:
        return None
    sessions = sorted(benchmark.index)
    if len(sessions) < 3:
        return None
    reference_date, mover_date, follow_date = sessions[-3:]
    active_members: set[str] = set()
    for snapshot_date in sorted(history):
        if snapshot_date > mover_date:
            break
        active_members = set(history[snapshot_date])
    if not active_members:
        return None

    following = below = awaiting = 0
    candidates = priced_members = 0
    for ticker in active_members:
        ticker_prices = prices.get(ticker)
        if ticker_prices is None or reference_date not in ticker_prices.index or mover_date not in ticker_prices.index:
            continue
        priced_members += 1
        prior_close = float(ticker_prices.loc[reference_date, "close"])
        mover_close = float(ticker_prices.loc[mover_date, "close"])
        if prior_close <= 0 or mover_close < prior_close * (1 + threshold_pct / 100):
            continue
        candidates += 1
        if follow_date not in ticker_prices.index:
            awaiting += 1
        elif float(ticker_prices.loc[follow_date, "close"]) >= mover_close:
            following += 1
        else:
            below += 1

    resolved = following + below
    sufficient_coverage = priced_members >= minimum_coverage
    status = (
        "insufficient_coverage" if not sufficient_coverage
        else "no_movers" if candidates == 0
        else "ready"
    )
    return {
        "reference_date": reference_date.strftime("%Y-%m-%d"),
        "mover_date": mover_date.strftime("%Y-%m-%d"),
        "follow_through_date": follow_date.strftime("%Y-%m-%d"),
        "threshold_pct": threshold_pct,
        "status": status,
        "member_count": len(active_members),
        "priced_member_count": priced_members,
        "candidate_count": candidates,
        "following_through_count": following,
        "below_count": below,
        "awaiting_count": awaiting,
        "rate_percent": round(following / resolved * 100, 4) if resolved and sufficient_coverage else None,
        "rate_denominator": resolved,
    }


def main() -> None:
    current, fetched_at, sectors = load_current_members()
    history = load_historical_members()
    history, current_review_date = apply_current_members(history, current, fetched_at)

    all_symbols = sorted(set().union(
        *[set(members) for dates in history.values() for members in dates.values()]
    ) | {"XU100"})
    prices = download_prices(all_symbols)
    # IPO dates refine broad-market membership between review snapshots.
    for code in ("XTUMY", "XUTUM"):
        history[code] = add_broad_universe_ipo_dates(history[code], prices)
    rs_ratings = build_rs_ratings(prices, current["XUTUM"], sectors, fetched_at)
    market_breadth = build_market_breadth(prices, current["XUTUM"], prices.get("XU100"))
    now_tr = datetime.now(ZoneInfo("Europe/Istanbul"))
    last_closed_day = now_tr.date()
    if now_tr.weekday() < 5 and (now_tr.hour, now_tr.minute) < (18, 15):
        last_closed_day -= timedelta(days=1)
    while last_closed_day.weekday() >= 5:
        last_closed_day -= timedelta(days=1)
    follow_as_of = last_closed_day.strftime("%Y-%m-%d")
    market_breadth["follow_through_history"] = build_follow_through_history(
        prices, history["XUTUM"], prices.get("XU100"), follow_as_of
    )
    market_breadth["follow_through_method"] = (
        "Önceki seansta yükselen veya düşen hisselerin sonraki seansta aynı yönde kapanması. "
        "Üyelik önceki seans tarihine göre, üç ardışık tamamlanmış seansın kapanışıyla hesaplanır."
    )
    # Do not publish a new update stamp when Yahoo's latest usable session is stale.
    # During the session, the previous completed weekday is expected; after the
    # 18:15 TRT refresh, today's completed session is expected.
    now_tr = datetime.now(ZoneInfo("Europe/Istanbul"))
    expected_session = now_tr.date()
    before_final_close_refresh = now_tr.hour < 18 or (now_tr.hour == 18 and now_tr.minute < 15)
    if now_tr.weekday() < 5 and before_final_close_refresh:
        expected_session -= timedelta(days=1)
    while expected_session.weekday() >= 5:
        expected_session -= timedelta(days=1)
    latest_market_date = pd.to_datetime(market_breadth.get("as_of"), errors="coerce")
    if pd.isna(latest_market_date):
        raise RuntimeError("Yahoo Finance returned no usable market date; refusing to publish chart data")
    latest_market_date = latest_market_date.date()
    print(f"Yahoo latest market date: {latest_market_date}; expected weekday session: {expected_session}")
    prices_fresh = latest_market_date >= expected_session
    if not prices_fresh:
        print(
            f"Yahoo Finance data is stale (latest {latest_market_date}, expected at least "
            f"{expected_session}); retaining published price charts while allowing metadata updates"
        )
    payload = {
        "updated_at": fetched_at,
        "price_source": "Yahoo Finance (yfinance), auto-adjusted daily OHLC",
        "membership_source": "Borsa İstanbul review files (historical archive) + live BIST components",
        "method": (
            "Point-in-time membership by historical review snapshot; daily equal-weight "
            "rebalanced synthetic OHLC, base 1000. XTUMY = BIST All Shares less BIST 100."
        ),
        "membership_cadence": "Historical membership archive is quarterly; broad-market IPO entries use first available quote date.",
        "market_breadth": market_breadth,
        "indexes": {},
    }
    for code, config in INDEXES.items():
        candles = build_candles(history[code], prices, config["minimum"])
        follow_through = build_follow_through(history[code], prices, config["minimum"])
        payload["indexes"][code] = {
            **config,
            "code": code,
            "constituent_count": len(current[code]),
            "membership_as_of": fetched_at[:10],
            "history_starts": candles[0]["time"],
            "history_start_blockers": [],
            "membership_method": "point-in-time",
            "history_membership_snapshots": len(history[code]),
            "candles": candles,
            "follow_through": follow_through,
        }
        print(
            f"{code}: {len(current[code])} current members, "
            f"{len(candles)} candles from {candles[0]['time']}"
        )

    # Keep published index/RS files when Yahoo returns an older benchmark close.
    write_indexes = prices_fresh
    if OUTPUT.exists() and write_indexes:
        published = json.loads(OUTPUT.read_text(encoding="utf-8"))
        for code in INDEXES:
            published_candles = published.get("indexes", {}).get(code, {}).get("candles", [])
            new_candles = payload["indexes"][code]["candles"]
            published_latest = published_candles[-1]["time"] if published_candles else ""
            new_latest = new_candles[-1]["time"] if new_candles else ""
            if published_latest and new_latest < published_latest:
                print(
                    f"Keeping published {code} chart: latest provider candle {new_latest} "
                    f"is older than published {published_latest}"
                )
                write_indexes = False
                break

    if write_indexes and OUTPUT.exists():
        published = json.loads(OUTPUT.read_text(encoding="utf-8"))
        compared_keys = ("indexes", "price_source", "membership_source", "method", "membership_cadence", "market_breadth", "bac_trading_value")
        if all(published.get(key) == payload.get(key) for key in compared_keys):
            print("Keeping published index data: prices and memberships are unchanged")
            write_indexes = False

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    if write_indexes:
        OUTPUT.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    if RS_RATING_OUTPUT.exists():
        published_rs = json.loads(RS_RATING_OUTPUT.read_text(encoding="utf-8"))
        if published_rs.get("as_of", "") > rs_ratings.get("as_of", ""):
            sector_as_of = rs_ratings.get("as_of", "")
            print(
                f"Keeping published stock RS ratings as of {published_rs['as_of']}; "
                f"sector ratings use provider data as of {sector_as_of}"
            )
            latest_rows = published_rs.get("rows", [])
            for row in latest_rows:
                ticker = row.get("ticker", "")
                row["sector"] = sectors.get(ticker, "—")
                row["subsector"] = COMPANY_SUBSECTORS.get(ticker, "—")
            rs_ratings["rows"] = latest_rows
            rs_ratings["viop_rows"] = [row for row in latest_rows if row.get("ticker") in VIOP_RATING_TICKERS]
            rs_ratings["as_of"] = published_rs["as_of"]
            rs_ratings["sector_as_of"] = sector_as_of
        else:
            rs_ratings["sector_as_of"] = rs_ratings.get("as_of", "")
    else:
        rs_ratings["sector_as_of"] = rs_ratings.get("as_of", "")
    write_rs = True
    if RS_RATING_OUTPUT.exists():
        published_rs = json.loads(RS_RATING_OUTPUT.read_text(encoding="utf-8"))
        published_values = {key: value for key, value in published_rs.items() if key != "updated_at"}
        calculated_values = {key: value for key, value in rs_ratings.items() if key != "updated_at"}
        if published_values == calculated_values:
            rs_ratings["updated_at"] = published_rs.get("updated_at", rs_ratings["updated_at"])
            print("Keeping published RS ratings: scores and dates are unchanged")
            write_rs = False
    if write_rs:
        RS_RATING_OUTPUT.write_text(json.dumps(rs_ratings, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    print(f"Wrote {RS_RATING_OUTPUT}" + (f", {OUTPUT}" if write_indexes else ""))


if __name__ == "__main__":
    main()
