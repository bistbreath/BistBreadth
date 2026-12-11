import csv, datetime as dt, json
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.parse import quote
import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/"docs/data/fed-futures-expectations.json"
HEADERS={"User-Agent":"Mozilla/5.0 (compatible; BISTMacro/1.0)"}
CODES={1:"F",2:"G",3:"H",4:"J",5:"K",6:"M",7:"N",8:"Q",9:"U",10:"V",11:"X",12:"Z"}
TODAY=dt.datetime.now(dt.timezone.utc).date()
START=TODAY-dt.timedelta(days=740)

def plus_months(d,n):
    m=d.year*12+d.month-1+n
    y,mm=divmod(m,12); mm+=1
    nxt=dt.date(y+(mm==12),1 if mm==12 else mm+1,1)
    return dt.date(y,mm,min(d.day,(nxt-dt.timedelta(days=1)).day))

def sym(y,m): return f"ZQ{CODES[m]}{y%100:02d}.CBT"
def get_session():
    s=requests.Session()
    retry=Retry(total=5,connect=5,read=5,backoff_factor=1,status_forcelist=[429,500,502,503,504],allowed_methods=["GET"])
    adapter=HTTPAdapter(max_retries=retry,pool_connections=8,pool_maxsize=8)
    s.mount("https://",adapter)
    return s

def effr_series():
    url="https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json"
    params={"startDate":START.isoformat(),"endDate":TODAY.isoformat()}
    response=get_session().get(url,params=params,headers=HEADERS,timeout=(15,45))
    response.raise_for_status()
    payload=response.json()
    rates={}
    for row in payload.get("refRates",[]):
        try:
            day=dt.date.fromisoformat(row["effectiveDate"])
            value=float(row["percentRate"])
        except (KeyError,ValueError,TypeError):
            continue
        if START<=day<=TODAY: rates[day]=value
    if len(rates)<100: raise RuntimeError("New York Fed returned too little EFFR history")
    return rates

def contract_data(ticker):
    a=int(dt.datetime.combine(START,dt.time(),dt.timezone.utc).timestamp())
    b=int(dt.datetime.combine(TODAY+dt.timedelta(days=1),dt.time(),dt.timezone.utc).timestamp())
    url="https://query1.finance.yahoo.com/v8/finance/chart/"+quote(ticker,safe=".")
    r=get_session().get(url,params={"period1":a,"period2":b,"interval":"1d","events":"history"},headers=HEADERS,timeout=(15,90))
    r.raise_for_status(); result=r.json().get("chart",{}).get("result")
    if not result:return ticker,{}
    item=result[0]; closes=(item.get("indicators",{}).get("quote") or [{}])[0].get("close") or []
    series={}
    for ts,price in zip(item.get("timestamp") or [],closes):
        if price is not None: series[dt.datetime.fromtimestamp(ts,dt.timezone.utc).date()]=100-float(price)
    return ticker,series

def target_contracts(d,h):
    t=plus_months(d,h); first=dt.date(t.year,t.month,1); n=plus_months(first,1)
    w=(t.day-1)/(n-first).days
    return sym(t.year,t.month),sym(n.year,n.month),w

def rate_at(series,d):
    for lag in range(6):
        v=series.get(d-dt.timedelta(days=lag))
        if v is not None:return v
    return None

def blend(data,d,h):
    a,b,w=target_contracts(d,h); x=rate_at(data.get(a,{}),d); y=rate_at(data.get(b,{}),d)
    if x is None:return y
    if y is None:return x
    return x*(1-w)+y*w

def main():
    effr=effr_series(); symbols=set()
    for d in effr:
        for h in (6,12): symbols.update(target_contracts(d,h)[:2])
    data={}; errors=[]
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs={pool.submit(contract_data,s):s for s in symbols}
        for f in as_completed(jobs):
            try:
                s,series=f.result()
                if series:data[s]=series
            except Exception as e: errors.append(str(e))
    rows=[]
    for d,e in sorted(effr.items()):
        a=blend(data,d,6); b=blend(data,d,12)
        if a is not None and b is not None:
            rows.append({"date":d.isoformat(),"effr":round(e,4),"moves6m":round((a-e)/.25,3),"moves12m":round((b-e)/.25,3)})
    if len(rows)<80: raise RuntimeError(f"Only {len(rows)} rows; futures download failed: {errors[:3]}")
    OUT.parent.mkdir(parents=True,exist_ok=True)
    OUT.write_text(json.dumps({"updatedAt":dt.datetime.now(dt.timezone.utc).isoformat(timespec="minutes"),"rows":rows},separators=(",",":"))+"\n",encoding="utf-8")
if __name__=="__main__": main()
