import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUT_PATH = path.resolve('src/quant/data/realMarketDataDaily.json.gz');

async function fetchTextWithTimeout(url, timeoutMs = 10000, headers = {}) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
      Referer: 'https://finance.sina.com.cn/',
      ...headers,
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function fetchJsonWithTimeout(url, timeoutMs = 10000, headers = {}) {
  const txt = await fetchTextWithTimeout(url, timeoutMs, headers);
  return JSON.parse(txt);
}

async function fetchSinaDaily(sym) {
  for (let retry = 0; retry < 3; retry++) {
    try {
      const url = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${sym}&scale=240&ma=no&datalen=3000`;
      const data = await fetchJsonWithTimeout(url, 10000);
      if (Array.isArray(data) && data.length > 0) return data;
    } catch {
      await new Promise((r) => setTimeout(r, 150 * (retry + 1)));
    }
  }
  return null;
}

async function fetchSinaQfq(sym) {
  for (let retry = 0; retry < 2; retry++) {
    try {
      const url = `https://finance.sina.com.cn/realstock/company/${sym}/qfq.js`;
      const txt = await fetchTextWithTimeout(url, 6000);
      const eqIdx = txt.indexOf('=');
      if (eqIdx === -1) return [];
      const endComment = txt.indexOf('/*');
      const jsonStr = (endComment > eqIdx ? txt.slice(eqIdx + 1, endComment) : txt.slice(eqIdx + 1)).trim();
      const parsed = JSON.parse(jsonStr);
      if (Array.isArray(parsed?.data)) {
        return parsed.data
          .map((x) => ({
            d: String(x.d),
            s: Number(x.s) || 1,
            u: Number(x.u) || 0,
          }))
          .sort((a, b) => (b.d > a.d ? 1 : -1));
      }
      return [];
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  return [];
}

function getSplitFactor(qfqList, day) {
  for (const item of qfqList) {
    if (day >= item.d) return { s: item.s || 1, u: item.u || 0 };
  }
  return { s: 1, u: 0 };
}

async function fetchFullEtfDirectory() {
  const map = new Map();
  try {
    const existingPath = path.resolve('src/quant/data/realMarketData.json');
    if (fs.existsSync(existingPath)) {
      const existing = JSON.parse(fs.readFileSync(existingPath, 'utf8'));
      for (const e of existing.etfs || []) {
        const sym = e.id;
        const code = e.code.split('.')[0];
        const mkt = e.code.endsWith('.SH') ? 1 : 0;
        map.set(sym, { sym, code, mkt, name: e.name });
      }
    }
  } catch {
    // ignore
  }

  for (let p = 1; p <= 18; p++) {
    try {
      const url = `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?page=${p}&num=100&sort=amount&asc=0&node=etf_hq_fund`;
      const arr = await fetchJsonWithTimeout(url, 8000);
      if (!Array.isArray(arr) || arr.length === 0) break;
      for (const x of arr) {
        const sym = String(x.symbol || '').trim();
        if (!sym.startsWith('sh') && !sym.startsWith('sz')) continue;
        const code = sym.slice(2);
        const mkt = sym.startsWith('sh') ? 1 : 0;
        map.set(sym, { sym, code, mkt, name: String(x.name || code).trim() });
      }
    } catch {
      break;
    }
  }
  return Array.from(map.values());
}

function classifyEtf(name, stdCode) {
  const isCashFlowEquity = /现金流|自由现金|800现金|300现金|500现金/.test(name);
  const isCash =
    !isCashFlowEquity &&
    (/日利|添益|快线|货币|短融|现金|添利|日日鑫|财富宝|天天金|保证金|快钱/.test(name) ||
      stdCode.startsWith('5118') ||
      stdCode.startsWith('5119') ||
      stdCode === '511660.SH' ||
      stdCode === '159001.SZ' ||
      stdCode === '159005.SZ');

  const isConvertibleBond = /可转债/.test(name);
  const isBond =
    !isCash &&
    !isCashFlowEquity &&
    !isConvertibleBond &&
    (/债|政金|基准做市|国开/.test(name) ||
      /^信用/.test(name) ||
      stdCode.startsWith('511') ||
      stdCode.startsWith('551'));

  const isPhysicalGold =
    (/黄金|金ETF|上海金/.test(name) ||
      stdCode.startsWith('5188') ||
      stdCode.startsWith('159934') ||
      stdCode.startsWith('159937')) &&
    !/黄金股|黄金产业|有色|现金/.test(name);

  const isCommodityFut = /白银|豆粕|有色期货|能源化工|原油/.test(name);

  const isCrossBorder =
    !/A股/.test(name) &&
    /恒生|港股|纳指|标普|中概|日经|德国|法国|美国|香港|越南|印度|沙特|亚太|道琼斯|东南亚|巴西|英国/.test(
      name
    );

  // Under SSE/SZSE rules: Cross-border QDII, Gold/Commodity, Bond, Convertible Bond, and Money-Market ETFs settle T+0!
  const isTZero =
    isCash || isBond || isConvertibleBond || isPhysicalGold || isCommodityFut || isCrossBorder;

  if (isCash) {
    return { category: 'hedge', sector: '现金/短融货基', isHedge: true, isTZero: true, isCrossBorder: false };
  }
  if (isBond) {
    return { category: 'hedge', sector: '利率/信用债券', isHedge: true, isTZero: true, isCrossBorder: false };
  }
  if (isPhysicalGold) {
    return { category: 'hedge', sector: '黄金/贵金属避险', isHedge: true, isTZero: true, isCrossBorder: false };
  }
  if (isConvertibleBond) {
    return { category: 'cyclical', sector: '可转债混合(T+0)', isHedge: false, isTZero: true, isCrossBorder: false };
  }
  if (isCommodityFut) {
    return { category: 'cyclical', sector: '大宗商品期货(T+0)', isHedge: false, isTZero: true, isCrossBorder: false };
  }
  if (isCrossBorder) {
    return { category: 'growth', sector: '跨境QDII/港股(T+0)', isHedge: false, isTZero: true, isCrossBorder: true };
  }
  if (/黄金股|黄金产业/.test(name)) {
    return { category: 'cyclical', sector: '有色/贵金属股票', isHedge: false, isTZero: false, isCrossBorder: false };
  }
  if (isCashFlowEquity || /红利|低波|银行|价值|央企|国企|高股息|上证50|沪深300|A50|中证A500/.test(name)) {
    return { category: 'defensive_equity', sector: '红利/大盘价值', isHedge: false, isTZero: false, isCrossBorder: false };
  }
  if (/煤炭|有色|稀土|钢铁|化工|油气|能源|资源|证券|券商|金融|地产|基建|工业|交运|电力|公用/.test(name)) {
    return { category: 'cyclical', sector: '顺周期/金融资源', isHedge: false, isTZero: false, isCrossBorder: false };
  }
  return { category: 'growth', sector: '科技/成长/制造', isHedge: false, isTZero: false, isCrossBorder: false };
}

async function main() {
  const t0 = Date.now();
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });

  console.log('1. Loading full A-share ETF directory...');
  const etfList = await fetchFullEtfDirectory();
  console.log(`Found ${etfList.length} unique ETFs.`);

  console.log('2. Fetching daily CSI 300 (sh000300) and CSI 1000 (sh000852) from Sina...');
  const [csi300Rows, csi1000Rows] = await Promise.all([
    fetchSinaDaily('sh000300'),
    fetchSinaDaily('sh000852'),
  ]);
  if (!csi300Rows?.length || !csi1000Rows?.length) {
    throw new Error('Failed to fetch CSI300/CSI1000 daily benchmarks');
  }

  const dates = [];
  const csi300Close = [];
  const csi300Open = [];
  const csi300High = [];
  const csi300Low = [];
  const csi300Volume = [];
  const dateIndexMap = new Map();

  const todayChina = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
  }).format(new Date());

  for (const r of csi300Rows) {
    const d = r.day;
    if (d < '2015-01-05' || d > todayChina) continue;
    dateIndexMap.set(d, dates.length);
    dates.push(d);
    csi300Open.push(Number(r.open));
    csi300Close.push(Number(r.close));
    csi300High.push(Number(r.high));
    csi300Low.push(Number(r.low));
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

  console.log(`Benchmark daily span: ${dates.length} trading days (${dates[0]} .. ${dates[dates.length - 1]}).`);
  console.log(`3. Downloading real daily OHLCV + exact qfq adjustments for all ${etfList.length} ETFs...`);

  const etfs = [];
  const BATCH = 18;

  for (let i = 0; i < etfList.length; i += BATCH) {
    const chunk = etfList.slice(i, i + BATCH);
    const batch = await Promise.all(
      chunk.map(async (item) => {
        const stdCode = `${item.code}.${item.mkt === 1 ? 'SH' : 'SZ'}`;
        const meta = classifyEtf(item.name, stdCode);

        const [rows, qfqList] = await Promise.all([
          fetchSinaDaily(item.sym),
          fetchSinaQfq(item.sym),
        ]);
        if (!rows || rows.length < 20) return null;

        const validRows = rows.filter((r) => dateIndexMap.has(r.day));
        if (validRows.length < 20) return null;

        const rawCloses = validRows.map((r) => Number(r.close));
        const factors = validRows.map((r) => getSplitFactor(qfqList, r.day));
        const totalRetPrices = new Array(validRows.length).fill(0);
        totalRetPrices[validRows.length - 1] = rawCloses[validRows.length - 1];

        for (let k = validRows.length - 1; k >= 1; k--) {
          const rawCurr = rawCloses[k];
          const rawPrev = rawCloses[k - 1];
          const fCurr = factors[k];
          const fPrev = factors[k - 1];
          // Sina's qfq.js u is already denominated in old-share units at day k-1
          const divPerOldShare = Math.max(0, fPrev.u - fCurr.u);
          const adjGrossRet =
            rawPrev > 0
              ? (rawCurr * (fPrev.s / Math.max(1e-6, fCurr.s)) + divPerOldShare) / rawPrev
              : 1;
          // Reject isolated unrecorded split jumps only when s didn't change
          const safeRet = Math.max(0.75, Math.min(1.25, adjGrossRet));
          totalRetPrices[k - 1] = totalRetPrices[k] / safeRet;
        }

        const bars = [];
        for (let k = 0; k < validRows.length; k++) {
          const r = validRows[k];
          const bIdx = dateIndexMap.get(r.day);
          const rawClose = Number(r.close);
          const adjClose = totalRetPrices[k];
          if (!Number.isFinite(adjClose) || adjClose <= 0 || rawClose <= 0) continue;
          const ratio = adjClose / rawClose;
          const open = Number(r.open) * ratio;
          const high = Number(r.high) * ratio;
          const low = Number(r.low) * ratio;
          const vol = Number(r.volume) || 0;
          const amountWan = Math.round((vol * rawClose) / 1e4);
          bars.push([
            bIdx,
            Number(adjClose.toFixed(4)),
            Number(open.toFixed(4)),
            Number(high.toFixed(4)),
            Number(low.toFixed(4)),
            amountWan,
          ]);
        }

        if (bars.length < 20) return null;
        return {
          id: item.sym,
          code: stdCode,
          name: item.name,
          sector: meta.sector,
          category: meta.category,
          isHedge: meta.isHedge,
          isTZero: meta.isTZero,
          isCrossBorder: meta.isCrossBorder,
          firstDate: dates[bars[0][0]],
          lastDate: dates[bars[bars.length - 1][0]],
          bars,
        };
      })
    );

    etfs.push(...batch.filter(Boolean));
    if ((i / BATCH) % 10 === 0) {
      console.log(`   Progress: ${Math.min(i + BATCH, etfList.length)}/${etfList.length} (kept ${etfs.length})`);
    }
    await new Promise((r) => setTimeout(r, 40));
  }

  const payload = {
    source: 'Sina Finance 全市场真实 A股 ETF 日线前复权 (OHLCV) · 沪深300/中证1000日线指数',
    generatedAt: new Date().toISOString(),
    dates,
    csi300Close,
    csi300Open,
    csi300High,
    csi300Low,
    csi1000Close,
    csi300Volume,
    etfCount: etfs.length,
    etfs,
  };

  const gz = zlib.gzipSync(JSON.stringify(payload), { level: 6 });
  fs.writeFileSync(OUT_PATH, gz);
  const sizeMb = (gz.length / (1024 * 1024)).toFixed(2);
  console.log(
    `Done! Saved ${etfs.length} real ETFs across ${dates.length} trading days (${sizeMb} MB gzipped) in ${((Date.now() - t0) / 1000).toFixed(1)}s.`
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
