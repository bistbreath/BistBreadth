const el = document.getElementById('chart');
const chartOptions = {
  layout: { background: { color: '#111c2e' }, textColor: '#a9b8cc' },
  grid: { vertLines: { color: '#1d2a3d' }, horzLines: { color: '#1d2a3d' } },
  rightPriceScale: { borderColor: '#28374c' },
  timeScale: { borderColor: '#28374c', timeVisible: false },
  crosshair: { mode: 0 },
};
let chart;
let series;
let data;
let selectedIndex;
let tooltip;
let selectedRange = 'all';
let pollingIndexData = false;
let stageHistoryChart;
let stage2HistorySeries;
let stage4HistorySeries;
let stageHistoryRows = [];
let followHistoryChart;
let followPositiveSeries;
let followNegativeSeries;
let followHistoryRows = [];
let followHistoryMode = 'count';
let highLowHistoryChart;
let netHighLowSeries;
let highLowSmaSeries;
let highLowHistoryRows = [];

const fmt = n => Number(n).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateFmt = value => new Intl.DateTimeFormat('tr-TR', { dateStyle: 'medium' }).format(new Date(value + 'T00:00:00'));
const rangeMonths = { '1m': 1, '3m': 3, '6m': 6, '1y': 12, '5y': 60 };

function setStatus(message, healthy = true) {
  const status = document.getElementById('status');
  status.textContent = message;
  status.style.color = healthy ? '#42c7a5' : '#e9bd66';
}

function showLatestPriceDate() {
  const dates = [
    data?.market_breadth?.as_of,
    ...Object.values(data?.indexes || {}).map(index => index.candles?.at(-1)?.time),
  ].filter(Boolean).sort();
  const latestDate = dates[0];
  setStatus(latestDate ? `Son fiyat tarihi ${latestDate.split('-').reverse().join('.')}` : 'Fiyat tarihi bulunamadı', Boolean(latestDate));
}

function ensureChart() {
  if (chart) return;
  const { width, height } = el.getBoundingClientRect();
  chart = LightweightCharts.createChart(el, {
    ...chartOptions,
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
  });
  series = chart.addCandlestickSeries({
    upColor: '#26a69a', downColor: '#ef5350',
    borderUpColor: '#26a69a', borderDownColor: '#ef5350',
    wickUpColor: '#26a69a', wickDownColor: '#ef5350',
  });
  tooltip = document.createElement('div');
  tooltip.className = 'chart-tooltip';
  tooltip.hidden = true;
  el.appendChild(tooltip);
  chart.subscribeCrosshairMove(showCandleTooltip);
  new ResizeObserver(entries => {
    if (!entries.length) return;
    const rect = entries[0].contentRect;
    if (rect.width > 0 && rect.height > 0) {
      chart.resize(Math.round(rect.width), Math.round(rect.height));
    }
  }).observe(el);
}

function dateKey(time) {
  if (typeof time === 'string') return time;
  if (typeof time === 'number') return new Date(time * 1000).toISOString().slice(0, 10);
  return `${time.year}-${String(time.month).padStart(2, '0')}-${String(time.day).padStart(2, '0')}`;
}

function showCandleTooltip(param) {
  if (!tooltip || !selectedIndex || !param.point || !param.seriesData) {
    if (tooltip) tooltip.hidden = true;
    return;
  }
  const bar = param.seriesData.get(series);
  if (!bar || !('close' in bar)) {
    tooltip.hidden = true;
    return;
  }
  const key = dateKey(bar.time ?? param.time);
  const index = selectedIndex.candles.findIndex(candle => candle.time === key);
  if (index < 0) {
    tooltip.hidden = true;
    return;
  }
  const candle = selectedIndex.candles[index];
  const previous = index > 0 ? selectedIndex.candles[index - 1] : null;
  const difference = previous ? candle.close - previous.close : null;
  const percent = previous ? difference / previous.close * 100 : null;
  const signed = value => `${value >= 0 ? '+' : ''}${fmt(value)}`;
  const deltaClass = difference === null ? '' : difference >= 0 ? 'positive' : 'negative';

  tooltip.innerHTML = `<strong>${dateFmt(candle.time)}</strong>
    <span>Açılış <b>${fmt(candle.open)}</b></span>
    <span>Yüksek <b>${fmt(candle.high)}</b></span>
    <span>Düşük <b>${fmt(candle.low)}</b></span>
    <span>Kapanış <b>${fmt(candle.close)}</b></span>
    <span>Fiyat verisi bulunan hisse <b>${candle.constituent_count}/${candle.universe_count}</b></span>
    <div class="tooltip-delta">
      <small>Önceki mum kapanışına göre</small>
      <b class="${deltaClass}">${previous ? `${signed(difference)} (${percent >= 0 ? '+' : ''}${percent.toFixed(2).replace('.', ',')}%)` : '—'}</b>
    </div>`;
  tooltip.hidden = false;

  const left = Math.max(8, Math.min(param.point.x + 14, el.clientWidth - tooltip.offsetWidth - 8));
  const top = Math.max(8, Math.min(param.point.y + 14, el.clientHeight - tooltip.offsetHeight - 8));
  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${top}px`;
}

function showRange(range) {
  if (!selectedIndex?.candles?.length) return;
  const candles = selectedIndex.candles;
  const last = new Date(candles[candles.length - 1].time + 'T00:00:00');
  const from = new Date(last);
  if (range !== 'all') from.setMonth(from.getMonth() - rangeMonths[range]);
  const key = from.toISOString().slice(0, 10);
  series.setData(range === 'all' ? candles : candles.filter(row => row.time >= key));
  chart.timeScale().fitContent();
}

function renderFollowThrough(report) {
  const section = document.getElementById('follow-through');
  const period = document.getElementById('follow-through-period');
  const rate = document.getElementById('follow-through-rate');
  const summary = document.getElementById('follow-through-summary');
  const positive = document.getElementById('follow-through-positive');
  const negative = document.getElementById('follow-through-negative');
  const pending = document.getElementById('follow-through-pending');
  const positiveBar = document.getElementById('follow-through-bar-positive');
  const negativeBar = document.getElementById('follow-through-bar-negative');
  const pendingBar = document.getElementById('follow-through-bar-pending');

  if (!report) {
    period.textContent = 'Takip hesabı için yeterli seans verisi yok.';
    rate.textContent = '—';
    summary.textContent = 'Uygun fiyat verisi geldiğinde hesaplanacak.';
    [positive, negative, pending].forEach(node => { node.textContent = '—'; });
    [positiveBar, negativeBar, pendingBar].forEach(node => { node.style.width = '0%'; });
    return;
  }

  period.textContent = `${dateFmt(report.mover_date)} hareketi → ${dateFmt(report.follow_through_date)} takibi • ≥%4 yükselenler • Fiyat kapsamı ${report.priced_member_count}/${report.member_count}`;
  const resolved = report.following_through_count + report.below_count;
  const enoughCoverage = report.status !== 'insufficient_coverage';
  rate.textContent = !enoughCoverage || report.rate_percent == null ? '—' : `${report.rate_percent.toFixed(2).replace('.', ',')}%`;
  if (!enoughCoverage) {
    summary.textContent = `Yeterli dünkü hisse fiyatı yok (${report.priced_member_count}/${report.member_count}); oran hesaplanamadı.`;
    positive.textContent = negative.textContent = pending.textContent = '—';
    [positiveBar, negativeBar, pendingBar].forEach(node => { node.style.width = '0%'; });
  } else if (report.status === 'no_movers') {
    summary.textContent = 'Dünkü kapanışı en az %4 yükselen hisse bulunamadı.';
    positive.textContent = report.following_through_count;
    negative.textContent = report.below_count;
    pending.textContent = report.awaiting_count;
    [positiveBar, negativeBar, pendingBar].forEach(node => { node.style.width = '0%'; });
  } else {
    summary.textContent = `${report.following_through_count} / ${report.candidate_count} hissede bugünkü kapanış dünkü kapanışı korudu${report.awaiting_count ? ` • ${report.awaiting_count} hisse beklemede` : ''}`;
    positive.textContent = report.following_through_count;
    negative.textContent = report.below_count;
    pending.textContent = report.awaiting_count;
    const denominator = report.candidate_count || 1;
    positiveBar.style.width = `${report.following_through_count / denominator * 100}%`;
    negativeBar.style.width = `${report.below_count / denominator * 100}%`;
    pendingBar.style.width = `${report.awaiting_count / denominator * 100}%`;
  }
  document.getElementById('follow-through-bar').setAttribute(
    'aria-label',
    `${report.following_through_count} kapanışı korudu, ${report.below_count} altına indi, ${report.awaiting_count} fiyat bekleniyor`
  );
}

function renderFollowThroughHistory(history) {
  const container = document.getElementById('follow-history-chart');
  const tooltip = document.getElementById('follow-history-tooltip');
  const latest = document.getElementById('follow-history-latest');
  if (!container || !tooltip || !latest) return;

  followHistoryRows = (history || []).map(row => ({
    time: row[0], positive: row[1], positiveTotal: row[2],
    negative: row[3], negativeTotal: row[4], priced: row[5], universe: row[6],
  }));
  if (!followHistoryRows.length) {
    latest.textContent = 'Geçmiş veriler bir sonraki fiyat yenilemesinde hazırlanacak.';
    return;
  }

  if (!followHistoryChart) {
    followHistoryChart = LightweightCharts.createChart(container, {
      width: Math.max(1, Math.round(container.clientWidth)),
      height: Math.max(1, Math.round(container.clientHeight)),
      layout: { background: { color: '#111c2e' }, textColor: '#91a2b8' },
      grid: { vertLines: { color: '#1d2a3d' }, horzLines: { color: '#1d2a3d' } },
      rightPriceScale: { borderColor: '#28374c', scaleMargins: { top: 0.12, bottom: 0.12 } },
      timeScale: { borderColor: '#28374c', timeVisible: false, rightOffset: 2 },
      crosshair: { mode: 0 },
    });
    container.appendChild(tooltip);
    followPositiveSeries = followHistoryChart.addLineSeries({ color: '#42c7a5', lineWidth: 2, title: 'Pozitif → Pozitif' });
    followNegativeSeries = followHistoryChart.addLineSeries({ color: '#ff7777', lineWidth: 2, title: 'Negatif → Negatif' });
    followHistoryChart.subscribeCrosshairMove(param => {
      if (!param.point || !param.time) { tooltip.hidden = true; return; }
      const row = followHistoryRows.find(item => item.time === dateKey(param.time));
      if (!row || row.positive == null || row.negative == null) { tooltip.hidden = true; return; }
      const percent = (count, total) => total ? '%' + (100 * count / total).toLocaleString('tr-TR', { maximumFractionDigits: 2 }) : '—';
      tooltip.innerHTML = '<strong>' + dateFmt(row.time) + '</strong>' +
        '<span class="follow-positive-text">Pozitif → Pozitif <b>' + row.positive + '/' + row.positiveTotal + ' · ' + percent(row.positive, row.positiveTotal) + '</b></span>' +
        '<span class="follow-negative-text">Negatif → Negatif <b>' + row.negative + '/' + row.negativeTotal + ' · ' + percent(row.negative, row.negativeTotal) + '</b></span>' +
        '<small>Fiyat kapsamı ' + row.priced + '/' + row.universe + '</small>';
      tooltip.hidden = false;
      const bounds = container.getBoundingClientRect();
      tooltip.style.left = Math.max(6, Math.min(bounds.width - (tooltip.offsetWidth || 230) - 6, param.point.x + 12)) + 'px';
      tooltip.style.top = Math.max(6, Math.min(bounds.height - (tooltip.offsetHeight || 90) - 6, param.point.y + 12)) + 'px';
    });
    new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect;
      if (rect?.width > 0 && rect?.height > 0) followHistoryChart.resize(Math.round(rect.width), Math.round(rect.height));
    }).observe(container);
  }
  updateFollowThroughHistoryChart();
}

function updateFollowThroughHistoryChart() {
  if (!followHistoryChart) return;
  const percentMode = followHistoryMode === 'percent';
  const format = {
    type: 'custom', minMove: percentMode ? 0.1 : 1,
    formatter: value => percentMode ? Number(value).toLocaleString('tr-TR', { maximumFractionDigits: 1 }) + '%' : Math.round(value).toLocaleString('tr-TR'),
  };
  followPositiveSeries.applyOptions({ priceFormat: format });
  followNegativeSeries.applyOptions({ priceFormat: format });
  const points = (countKey, totalKey) => followHistoryRows.map(row => {
    const count = row[countKey], total = row[totalKey];
    if (count == null || (percentMode && !total)) return { time: row.time };
    return { time: row.time, value: percentMode ? 100 * count / total : count };
  });
  followPositiveSeries.setData(points('positive', 'positiveTotal'));
  followNegativeSeries.setData(points('negative', 'negativeTotal'));
  const last = [...followHistoryRows].reverse().find(row => row.positive != null && row.negative != null);
  const latest = document.getElementById('follow-history-latest');
  if (last) {
    const pct = (count, total) => total ? '%' + (100 * count / total).toLocaleString('tr-TR', { maximumFractionDigits: 2 }) : '—';
    latest.innerHTML = '<span>' + dateFmt(last.time) + '</span><span class="follow-positive-text">Pozitif <b>' + last.positive + '/' + last.positiveTotal + ' · ' + pct(last.positive, last.positiveTotal) + '</b></span>' +
      '<span class="follow-negative-text">Negatif <b>' + last.negative + '/' + last.negativeTotal + ' · ' + pct(last.negative, last.negativeTotal) + '</b></span>';
  } else latest.textContent = 'Yeterli ardışık fiyat verisi bulunamadı.';
}

function renderStageHistory(history) {
  if (!history?.length) return;
  stageHistoryRows = history;
  const container = document.getElementById('stage-history-chart');
  const tooltip = document.getElementById('stage-history-tooltip');
  if (!stageHistoryChart) {
    stageHistoryChart = LightweightCharts.createChart(container, {
      width: Math.max(1, Math.round(container.clientWidth)),
      height: Math.max(1, Math.round(container.clientHeight)),
      layout: { background: { color: '#111c2e' }, textColor: '#91a2b8' },
      grid: { vertLines: { color: '#1d2a3d' }, horzLines: { color: '#1d2a3d' } },
      rightPriceScale: { borderColor: '#28374c', scaleMargins: { top: 0.12, bottom: 0.12 } },
      timeScale: { borderColor: '#28374c', timeVisible: false, rightOffset: 2 },
      crosshair: { mode: 0 },
    });
    container.appendChild(tooltip);
    const priceFormat = { type: 'custom', minMove: 0.1, formatter: value => `${Number(value).toFixed(1)}%` };
    stage2HistorySeries = stageHistoryChart.addLineSeries({ color: '#3979e8', lineWidth: 2, priceFormat, title: 'Stage 2' });
    stage4HistorySeries = stageHistoryChart.addLineSeries({ color: '#e83eaa', lineWidth: 2, priceFormat, title: 'Stage 4' });
    stageHistoryChart.subscribeCrosshairMove(param => {
      if (!param.point || !param.time) { tooltip.hidden = true; return; }
      const key = dateKey(param.time);
      const row = stageHistoryRows.find(item => item.time === key);
      if (!row || row.stage2_pct == null || row.stage4_pct == null) { tooltip.hidden = true; return; }
      tooltip.innerHTML = `<strong>${dateFmt(key)}</strong><span class="stage2-text">Stage 2 <b>%${Number(row.stage2_pct).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b></span><span class="stage4-text">Stage 4 <b>%${Number(row.stage4_pct).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b></span>`;
      tooltip.hidden = false;
      const bounds = container.getBoundingClientRect();
      const tipWidth = tooltip.offsetWidth || 180;
      tooltip.style.left = `${Math.max(6, Math.min(bounds.width - tipWidth - 6, param.point.x + 12))}px`;
      tooltip.style.top = `${Math.max(6, Math.min(bounds.height - 72, param.point.y + 12))}px`;
    });
    new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect;
      if (rect?.width > 0 && rect?.height > 0) stageHistoryChart.resize(Math.round(rect.width), Math.round(rect.height));
    }).observe(container);
  }
  stage2HistorySeries.setData(history.filter(item => item.stage2_pct != null).map(item => ({ time: item.time, value: item.stage2_pct })));
  stage4HistorySeries.setData(history.filter(item => item.stage4_pct != null).map(item => ({ time: item.time, value: item.stage4_pct })));
  stageHistoryChart.timeScale().fitContent();
}

function renderHighLowHistory(history) {
  if (!history?.length) return;
  highLowHistoryRows = history;
  const container = document.getElementById('high-low-history-chart');
  const tooltip = document.getElementById('high-low-history-tooltip');
  if (!highLowHistoryChart) {
    highLowHistoryChart = LightweightCharts.createChart(container, {
      width: Math.max(1, Math.round(container.clientWidth)),
      height: Math.max(1, Math.round(container.clientHeight)),
      layout: { background: { color: '#0d1726' }, textColor: '#91a2b8' },
      grid: { vertLines: { color: '#1d2a3d' }, horzLines: { color: '#1d2a3d' } },
      rightPriceScale: { borderColor: '#28374c', scaleMargins: { top: 0.12, bottom: 0.12 } },
      timeScale: { borderColor: '#28374c', timeVisible: false, rightOffset: 2 },
      crosshair: { mode: 0 },
    });
    container.appendChild(tooltip);
    netHighLowSeries = highLowHistoryChart.addHistogramSeries({
      base: 0,
      priceFormat: { type: 'price', precision: 0, minMove: 1 },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    highLowSmaSeries = highLowHistoryChart.addLineSeries({
      color: '#f2bd18',
      lineWidth: 2,
      priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
      title: 'SMA 20',
      lastValueVisible: true,
      priceLineVisible: false,
    });
    highLowHistoryChart.subscribeCrosshairMove(param => {
      if (!param.point || !param.time) { tooltip.hidden = true; return; }
      const key = dateKey(param.time);
      const row = highLowHistoryRows.find(item => item.time === key);
      if (!row) { tooltip.hidden = true; return; }
      const signed = value => `${value > 0 ? '+' : ''}${Number(value).toLocaleString('tr-TR', { maximumFractionDigits: 0 })}`;
      const smaText = row.sma20 == null ? '—' : signed(row.sma20);
      tooltip.innerHTML = `<strong>${dateFmt(key)}</strong><span>Net yeni zirve − dip <b>${signed(row.net_new_highs)}</b></span><span class="high-low-components">Yeni zirve ${row.new_highs} · Yeni dip ${row.new_lows}</span><span class="high-low-sma">20 günlük SMA <b>${smaText}</b></span>`;
      tooltip.hidden = false;
      const bounds = container.getBoundingClientRect();
      const tipWidth = tooltip.offsetWidth || 190;
      tooltip.style.left = `${Math.max(6, Math.min(bounds.width - tipWidth - 6, param.point.x + 12))}px`;
      tooltip.style.top = `${Math.max(6, Math.min(bounds.height - 86, param.point.y + 12))}px`;
    });
    new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect;
      if (rect?.width > 0 && rect?.height > 0) highLowHistoryChart.resize(Math.round(rect.width), Math.round(rect.height));
    }).observe(container);
  }
  netHighLowSeries.setData(history.map(item => ({
    time: item.time,
    value: item.net_new_highs,
    color: item.net_new_highs >= 0 ? '#42c7a5' : '#ff697d',
  })));
  highLowSmaSeries.setData(history.filter(item => item.sma20 != null).map(item => ({ time: item.time, value: item.sma20 })));
  highLowHistoryChart.timeScale().fitContent();
}

function renderMarketBreadth(report) {
  if (!report) return;
  renderHighLowHistory(report.high_low_history);
  renderStageHistory(report.stage_history);
  renderFollowThroughHistory(report.follow_through_history);
  const pct = value => value == null ? '—' : `${Number(value).toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  document.getElementById('breadth-date').textContent = `Kapanış verisi • ${dateFmt(report.as_of)}`;
  document.getElementById('breadth-coverage').textContent = `XUTUM • ${report.universe_count} hisse evreni`;
  document.getElementById('high-low-ratio').textContent = pct(report.high_low_pct);
  document.getElementById('new-highs').textContent = report.new_highs;
  document.getElementById('new-lows').textContent = report.new_lows;
  document.getElementById('high-low-coverage').textContent = `52 hafta fiyat geçmişi olan ${report.high_low_eligible} hisse; yeni zirve/dip olmayanlar yüzde paydasına girmez.`;
  document.getElementById('high-low-bar').style.width = `${Math.max(0, Math.min(100, report.high_low_pct || 0))}%`;
  document.getElementById('advance-decline-ratio').textContent = pct(report.advance_decline_pct);
  document.getElementById('advancing').textContent = report.advancing ?? '—';
  document.getElementById('declining').textContent = report.declining ?? '—';
  document.getElementById('daily-coverage').textContent = report.daily_coverage_ok
    ? `${dateFmt(report.as_of)} • ${report.daily_coverage}/${report.universe_count} hissede fiyat; yatay ${report.unchanged} hisse yüzdeye dahil değil.`
    : `Yeterli ortak fiyat verisi yok (${report.daily_coverage}/${report.daily_coverage_threshold} gerekli); yükselen/düşen oranı gösterilmiyor.`;
  document.getElementById('advance-decline-bar').style.width = `${Math.max(0, Math.min(100, report.advance_decline_pct || 0))}%`;
  const counts = report.stage_counts || {}, total = report.stage_eligible || 0;
  const stages = [['stage1','Stage 1'],['stage2','Stage 2'],['stage3','Stage 3'],['stage4','Stage 4'],['transition','Geçiş']];
  document.getElementById('stage-bar').innerHTML = stages.map(([key]) => `<i class="${key === 'transition' ? 'stage-transition' : key}" style="width:${total ? counts[key] / total * 100 : 0}%"></i>`).join('');
  document.getElementById('stage-counts').innerHTML = stages.map(([key,label]) => `<div class="stage-item"><i class="stage-dot ${key === 'transition' ? 'stage-transition' : key}"></i><span>${label}<b>${counts[key] || 0}</b></span></div>`).join('');
  const stage1Note = counts.stage1 ? '' : ' Bugün Stage 1 kriterlerini karşılayan hisse yok.';
  document.getElementById('stage-method').textContent = `Fiyat bazlı haftalık 30 haftalık ortalama kullanılır; hacim hesaba katılmaz. Geçiş, verisi yeterli olsa da fiyat ve ortalama koşulları Stage 1–4 tanımlarına net uymayan hisseleri gösterir. Stage 1 için 30 haftalık ortalamanın yataylaşması, fiyatın ortalama çevresinde kalması ve öncesinde düşüş trendi aranır.${stage1Note} Veri yetersiz: ${report.stage_insufficient}.`;
}

function renderIndex(code) {
  selectedIndex = data.indexes[code];
  if (!selectedIndex?.candles?.length) throw new Error(`${code} için henüz mum verisi bulunamadı.`);

  const candles = selectedIndex.candles;
  const last = candles[candles.length - 1];
  const previous = candles.length > 1 ? candles[candles.length - 2] : null;
  document.getElementById('index-name').textContent = selectedIndex.short_name;
  document.getElementById('subtitle').textContent =
    `Günlük tarihsel bileşenlerle eşit ağırlıklı sentetik fiyat endeksi • Son listede ${selectedIndex.constituent_count} hisse`;
  document.getElementById('chart-title').textContent = `${selectedIndex.short_name} günlük mum grafiği`;
  document.getElementById('history-note').textContent =
    `Tarihsel BIST bileşen kayıtları • ${selectedIndex.history_membership_snapshots} üyelik dönemi • Geniş endekslere ilk fiyat gününde eklenen yeni hisseler • Başlangıç 1.000`;
  renderFollowThrough(selectedIndex.follow_through);
  document.getElementById('value').textContent = fmt(last.close);
  document.getElementById('date').textContent = dateFmt(last.time);
  document.getElementById('count').textContent = selectedIndex.constituent_count;
  document.getElementById('membership-date').textContent = dateFmt(selectedIndex.membership_as_of);
  const change = document.getElementById('change');
  if (previous) {
    const pct = (last.close / previous.close - 1) * 100;
    change.textContent = `${pct >= 0 ? '+' : ''}${pct.toFixed(2).replace('.', ',')}%`;
    change.style.color = pct >= 0 ? '#42c7a5' : '#ff7777';
  } else {
    change.textContent = '—';
  }

  // Reveal the panel before creating the canvas so its initial width and height
  // are measurable; hidden chart containers can otherwise remain blank.
  document.getElementById('empty').style.display = 'none';
  document.getElementById('panel').style.display = '';
  ensureChart();
  document.querySelectorAll('[data-range]').forEach(button => button.classList.toggle('active', button.dataset.range === selectedRange));
  showRange(selectedRange);
}

document.querySelectorAll('[data-ft-mode]').forEach(button => {
  button.addEventListener('click', () => {
    followHistoryMode = button.dataset.ftMode;
    document.querySelectorAll('[data-ft-mode]').forEach(item => {
      const active = item === button;
      item.classList.toggle('active', active);
      item.setAttribute('aria-pressed', String(active));
    });
    updateFollowThroughHistoryChart();
  });
});

document.querySelectorAll('[data-range]').forEach(button => {
  button.addEventListener('click', () => {
    document.querySelectorAll('[data-range]').forEach(item => item.classList.remove('active'));
    button.classList.add('active');
    selectedRange = button.dataset.range;
    showRange(selectedRange);
  });
});

document.getElementById('index-select').addEventListener('change', event => {
  try {
    renderIndex(event.target.value);
  } catch (error) {
    setStatus(error.message, false);
  }
});

async function refreshIndexData() {
  if (pollingIndexData || document.visibilityState === 'hidden' || !data) return;
  pollingIndexData = true;
  try {
    const response = await fetch(`./data/indices.json?refresh=${Date.now()}`, { cache: 'no-store' });
    if (!response.ok) return;
    const latest = await response.json();
    if (!latest.updated_at || latest.updated_at === data.updated_at) return;
    data = latest;
    renderMarketBreadth(data.market_breadth);
    const picker = document.getElementById('index-select');
    const available = Object.keys(data.indexes || {});
    [...picker.options].forEach(option => { option.disabled = !available.includes(option.value); });
    if (!available.includes(picker.value)) picker.value = available[0];
    renderIndex(picker.value);
    showLatestPriceDate();
  } catch (_) {
    // Keep showing the last published data and retry on the next poll.
  } finally {
    pollingIndexData = false;
  }
}

setInterval(refreshIndexData, 60_000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshIndexData();
});

fetch('./data/indices.json', { cache: 'no-store' })
  .then(response => {
    if (!response.ok) throw new Error('Veri dosyası henüz yayımlanmamış.');
    return response.json();
  })
  .then(payload => {
    data = payload;
    renderMarketBreadth(data.market_breadth);
    const picker = document.getElementById('index-select');
    const available = Object.keys(data.indexes || {});
    if (!available.length) throw new Error('Endeks verisi bulunamadı.');
    [...picker.options].forEach(option => { option.disabled = !available.includes(option.value); });
    if (!available.includes(picker.value)) picker.value = available[0];
    renderIndex(picker.value);
    showLatestPriceDate();
  })
  .catch(error => {
    document.getElementById('empty-title').textContent = 'Piyasa verisi yüklenemedi.';
    document.getElementById('empty-message').textContent =
      `${error.message} Veri yenilemesi tamamlandığında grafik otomatik görünür.`;
    setStatus('Veri bekleniyor', false);
  });
