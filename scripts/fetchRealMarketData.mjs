import fs from 'node:fs';
import path from 'node:path';

const OUT_PATH = path.resolve('src/quant/data/realMarketData.json');

async function fetchTextWithTimeout(url, timeoutMs = 8000) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
      Referer: 'https://finance.sina.com.cn/',
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function fetchJsonWithTimeout(url, timeoutMs = 8000) {
  const txt = await fetchTextWithTimeout(url, timeoutMs);
  return JSON.parse(txt);
}

async function fetchSinaWeekly(symbol) {
  for (let retry = 0; retry < 3; retry++) {
    try {
      const url = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${symbol}&scale=1680&ma=no&datalen=700`;
      const data = await fetchJsonWithTimeout(url, 8000);
      if (Array.isArray(data) && data.length > 0) return data;
    } catch {
      await new Promise((r) => setTimeout(r, 150 * (retry + 1)));
    }
  }
  return null;
}

async function fetchSinaQfq(symbol) {
  try {
    const url = `https://finance.sina.com.cn/realstock/company/${symbol}/qfq.js`;
    const txt = await fetchTextWithTimeout(url, 6000);
    const eqIdx = txt.indexOf('=');
    if (eqIdx === -1) return [];
    const endComment = txt.indexOf('/*');
    const jsonStr = (endComment > eqIdx ? txt.slice(eqIdx + 1, endComment) : txt.slice(eqIdx + 1)).trim();
    const parsed = JSON.parse(jsonStr);
    if (Array.isArray(parsed?.data)) {
      // Sorted newest date first
      return parsed.data
        .map((x) => ({
          d: String(x.d),
          s: Number(x.s) || 1,
          u: Number(x.u) || 0,
        }))
        .sort((a, b) => (b.d > a.d ? 1 : -1));
    }
  } catch {
    // ignore missing qfq
  }
  return [];
}

function getSplitFactor(qfqList, day) {
  // qfqList is sorted descending by date d. Find first entry where day >= entry.d
  for (const item of qfqList) {
    if (day >= item.d) {
      return { s: item.s || 1, u: item.u || 0 };
    }
  }
  return { s: 1, u: 0 };
}

function classifyEtf(name, code) {
  if (/日利|添益|快线|货币|短融|现金/.test(name) || code.startsWith('5118') || code.startsWith('5119') || code === '511660.SH') {
    return { category: 'hedge', sector: '现金/短融货基', isHedge: true };
  }
  if (/国债|政金|城投|地方债|公司债|可转债|十年债|30年|信用债|基准做市/.test(name) || code.startsWith('511')) {
    return { category: 'hedge', sector: '利率/信用债券', isHedge: true };
  }
  if (/黄金|金ETF|白银|豆粕|有色期货|能源化工/.test(name) || code.startsWith('5188') || code.startsWith('159934') || code.startsWith('159937')) {
    return { category: 'hedge', sector: '黄金/商品避险', isHedge: true };
  }
  if (/恒生|港股|纳指|标普|中概|日经|德国|法国|美国|香港|越南|印度|沙特|亚太|道琼斯|东南亚/.test(name)) {
    return { category: 'growth', sector: '跨境QDII/港股', isHedge: false };
  }
  if (/红利|低波|银行|价值|央企|国企|高股息|上证50|沪深300|A50|中证A500/.test(name)) {
    return { category: 'defensive_equity', sector: '红利/大盘价值', isHedge: false };
  }
  if (/煤炭|有色|稀土|钢铁|化工|油气|能源|资源|证券|券商|金融|地产|基建|工业|交运|电力|公用/.test(name)) {
    return { category: 'cyclical', sector: '顺周期/金融资源', isHedge: false };
  }
  return { category: 'growth', sector: '科技/成长/制造', isHedge: false };
}

async function main() {
  const t0 = Date.now();
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });

  console.log('1. Fetching full tradable A-share ETF directory from Sina Finance...');
  const rawList = [];
  for (let p = 1; p <= 25; p++) {
    const url = `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?page=${p}&num=100&sort=amount&asc=0&node=etf_hq_fund`;
    const arr = await fetchJsonWithTimeout(url, 8000);
    if (!Array.isArray(arr) || arr.length === 0) break;
    rawList.push(...arr);
  }
  const uniqueList = Array.from(new Map(rawList.map((x) => [x.symbol, x])).values());
  console.log(`Found ${uniqueList.length} unique A-share ETFs.`);

  console.log('2. Fetching real benchmark indices (CSI 300 sh000300, CSI 1000 sh000852)...');
  const [csi300Rows, csi1000Rows] = await Promise.all([
    fetchSinaWeekly('sh000300'),
    fetchSinaWeekly('sh000852'),
  ]);

  if (!csi300Rows?.length || !csi1000Rows?.length) {
    throw new Error('Failed to fetch CSI 300 / CSI 1000 benchmarks');
  }

  const filtered300 = csi300Rows.filter((r) => r.day >= '2015-01-01' && r.day <= '2026-12-31');
  const dates = [];
  const csi300Close = [];
  const csi300Volume = [];
  const dateIndexMap = new Map();

  for (const r of filtered300) {
    dateIndexMap.set(r.day, dates.length);
    dates.push(r.day);
    csi300Close.push(Number(r.close));
    csi300Volume.push(Number(r.volume) || 0);
  }

  const csi1000Close = new Array(dates.length).fill(null);
  for (const r of csi1000Rows) {
    const idx = dateIndexMap.get(r.day);
    if (idx !== undefined) csi1000Close[idx] = Number(r.close);
  }
  for (let i = 1; i < csi1000Close.length; i++) {
    if (csi1000Close[i] === null) csi1000Close[i] = csi1000Close[i - 1];
  }
  for (let i = csi1000Close.length - 2; i >= 0; i--) {
    if (csi1000Close[i] === null) csi1000Close[i] = csi1000Close[i + 1];
  }

  console.log(`Benchmark spans ${dates.length} trading weeks (${dates[0]} .. ${dates[dates.length - 1]}).`);
  console.log(`3. Downloading real weekly bars & split/dividend factors for all ${uniqueList.length} ETFs...`);

  const etfs = [];
  const BATCH = 18;

  for (let i = 0; i < uniqueList.length; i += BATCH) {
    const chunk = uniqueList.slice(i, i + BATCH);
    const batch = await Promise.all(
      chunk.map(async (item) => {
        const isSh = item.symbol.startsWith('sh');
        const codeNum = item.symbol.slice(2);
        const stdCode = `${codeNum}.${isSh ? 'SH' : 'SZ'}`;

        const [rows, qfqList] = await Promise.all([
          fetchSinaWeekly(item.symbol),
          fetchSinaQfq(item.symbol),
        ]);
        if (!rows || rows.length < 4) return null;

        const name = String(item.name || stdCode).trim();
        const meta = classifyEtf(name, stdCode);

        // Compute split+dividend total-return adjusted close series without ever letting cumulative cash dividends go negative.
        // Between consecutive weeks i-1 and i: account for split ratio sRatio = s_i / s_{i-1} and proportional dividend yield (u_{i-1} - u_i).
        const validRows = rows.filter((r) => dateIndexMap.has(r.day));
        if (validRows.length < 4) return null;

        const bars = [];
        // Work forward with a cumulative total-return price index anchored to the latest close
        const rawCloses = validRows.map((r) => Number(r.close));
        const factors = validRows.map((r) => getSplitFactor(qfqList, r.day));
        const totalRetPrices = new Array(validRows.length).fill(0);
        totalRetPrices[validRows.length - 1] = rawCloses[validRows.length - 1];

        for (let k = validRows.length - 1; k >= 1; k--) {
          const rawCurr = rawCloses[k];
          const rawPrev = rawCloses[k - 1];
          const fCurr = factors[k];
          const fPrev = factors[k - 1];
          // If a split or dividend occurred between k-1 and k:
          // Split-adjusted ratio: (rawCurr * fPrev.s / fCurr.s + Math.max(0, fPrev.u - fCurr.u)) / rawPrev
          const divPerOldShare = Math.max(0, (fPrev.u - fCurr.u) * fPrev.s);
          const adjGrossRet =
            rawPrev > 0
              ? ((rawCurr * (fPrev.s / Math.max(1e-6, fCurr.s))) + divPerOldShare) / rawPrev
              : 1;
          const safeRet = Math.max(0.45, Math.min(1.65, adjGrossRet));
          totalRetPrices[k - 1] = totalRetPrices[k] / safeRet;
        }

        for (let k = 0; k < validRows.length; k++) {
          const r = validRows[k];
          const bIdx = dateIndexMap.get(r.day);
          const rawClose = Number(r.close);
          const adjClose = Number(totalRetPrices[k].toFixed(4));
          const vol = Number(r.volume) || 0;
          const amountWan = Math.round((vol * rawClose) / 1e4);
          const highRatio = rawClose > 0 ? Number(r.high) / rawClose : 1;
          const lowRatio = rawClose > 0 ? Number(r.low) / rawClose : 1;
          if (!Number.isFinite(adjClose) || adjClose <= 0) continue;
          // Tuple: [barIdx, adjClose, rawClose, highRatio, lowRatio, amountWan]
          bars.push([
            bIdx,
            adjClose,
            Number(rawClose.toFixed(4)),
            Number(highRatio.toFixed(4)),
            Number(lowRatio.toFixed(4)),
            amountWan,
          ]);
        }

        if (bars.length < 4) return null;
        return {
          id: item.symbol,
          code: stdCode,
          name,
          sector: meta.sector,
          category: meta.category,
          isHedge: meta.isHedge,
          firstDate: dates[bars[0][0]],
          lastDate: dates[bars[bars.length - 1][0]],
          bars,
        };
      })
    );

    etfs.push(...batch.filter(Boolean));
    if ((i / BATCH) % 6 === 0) {
      console.log(`   Progress: ${Math.min(i + BATCH, uniqueList.length)}/${uniqueList.length} (kept ${etfs.length})`);
    }
    await new Promise((r) => setTimeout(r, 60));
  }

  const payload = {
    source: 'Sina Finance 全量 A股 ETF 真实历史周线 + 拆分分红前复权 (qfq) · 沪深300/中证1000真实指数',
    generatedAt: new Date().toISOString(),
    dates,
    csi300Close,
    csi1000Close,
    csi300Volume,
    etfCount: etfs.length,
    etfs,
  };

  fs.writeFileSync(OUT_PATH, JSON.stringify(payload));
  const sizeMb = (fs.statSync(OUT_PATH).size / (1024 * 1024)).toFixed(2);
  console.log(`Done! Saved ${etfs.length} real ETFs across ${dates.length} weeks (${sizeMb} MB) in ${((Date.now() - t0) / 1000).toFixed(1)}s.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
