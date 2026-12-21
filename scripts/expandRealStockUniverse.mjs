import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ETF_DATA_PATH = path.resolve('src/quant/data/realMarketDataDaily.json.gz');
const CUR_STK_PATH = path.resolve('src/quant/data/realStockDataDaily.json.gz');
const outArg = process.argv.find((a) => a.startsWith('--out='));
const OUT_PATH = outArg
  ? path.resolve(outArg.split('=')[1])
  : '/tmp/realStockDataDaily_expanded.json.gz';
const addArg = process.argv.find((a) => a.startsWith('--add='));
const TARGET_ADD = addArg ? Math.max(50, Number(addArg.split('=')[1])) : 800;

async function fetchTextWithTimeout(url, timeoutMs = 12000) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
      Referer: 'https://finance.sina.com.cn/',
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function fetchJsonWithTimeout(url, timeoutMs = 12000) {
  return JSON.parse(await fetchTextWithTimeout(url, timeoutMs));
}

async function fetchSinaDaily(sym) {
  for (let retry = 0; retry < 3; retry++) {
    try {
      const url = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${sym}&scale=240&ma=no&datalen=3000`;
      const data = await fetchJsonWithTimeout(url, 12000);
      if (Array.isArray(data) && data.length > 0) return data;
    } catch {
      await new Promise((r) => setTimeout(r, 150 * (retry + 1)));
    }
  }
  return null;
}

async function fetchStockQfq(sym) {
  for (let retry = 0; retry < 2; retry++) {
    try {
      const url = `https://finance.sina.com.cn/realstock/company/${sym}/qfq.js`;
      const txt = await fetchTextWithTimeout(url, 8000);
      const eqIdx = txt.indexOf('=');
      if (eqIdx === -1) return [];
      const endComment = txt.indexOf('/*');
      const jsonStr = (
        endComment > eqIdx ? txt.slice(eqIdx + 1, endComment) : txt.slice(eqIdx + 1)
      ).trim();
      const parsed = JSON.parse(jsonStr);
      if (Array.isArray(parsed?.data)) {
        return parsed.data
          .map((x) => ({ d: String(x.d), f: Number(x.f) || 1 }))
          .sort((a, b) => (b.d > a.d ? 1 : -1));
      }
      return [];
    } catch {
      await new Promise((r) => setTimeout(r, 80));
    }
  }
  return [];
}

function getStockQfqDivisor(qfqList, day) {
  for (const item of qfqList) {
    if (day >= item.d) return item.f > 0 ? item.f : 1;
  }
  return 1;
}

function classifyStockBoard(code) {
  if (code.startsWith('688') || code.startsWith('689')) return 'STAR';
  if (code.startsWith('300') || code.startsWith('301')) return 'CHINEXT';
  return 'MAIN';
}

function classifyStockSector(name, code) {
  if (/银行/.test(name) || code.startsWith('601398') || code.startsWith('601939') || code.startsWith('600036')) {
    return '个股·银行金融';
  }
  if (/证券|保险|平安|人寿|太保|东方财富|同花顺|中信|国泰|华泰|招商|广发/.test(name)) {
    return '个股·非银金融';
  }
  if (/茅台|五粮液|老窖|汾酒|古井|洋河|伊利|海天|牧原|温氏|农夫|东鹏|青岛|燕京|双汇|汤臣|食品|乳业|啤酒|酒业/.test(name)) {
    return '个股·食品消费';
  }
  if (/美的|格力|海尔|海信|石头|科沃斯|三花|立讯|歌尔|蓝思|传音|京东方|TCL|电子|光学|声学|消费/.test(name)) {
    return '个股·家电消费电子';
  }
  if (/寒武纪|海光|中芯|北方华创|中微|兆易|韦尔|紫光|圣邦|卓胜|长电|澜起|沪电|胜宏|工业富联|浪潮|中科曙光|华工|旭创|新易盛|天孚|金山|科大讯飞|恒生|半导|芯片|微电|科技|软件|信息|网络|数据|智能|算力|通信/.test(name)) {
    return '个股·半导体AI算力';
  }
  if (/宁德|比亚迪|阳光|隆基|通威|亿纬|赣锋|天齐|华友|先导|汇川|国轩|晶科|晶澳|德业|锦浪|特变|思源|国电南瑞|许继|平高|光伏|风电|锂电|储能|电池|电气|电力设备|电网/.test(name)) {
    return '个股·新能源电网';
  }
  if (/紫金|洛阳|山东黄金|中金黄金|赤峰|银泰|山金|江西铜|铜陵|云铝|中国铝|天山铝|北方稀土|中国稀土|盛和|神火|兴业银锡|西部矿业|宝钢|华菱|黄金|铜|铝|锌|钛|稀土|金属|矿业|钢铁|钨|钼/.test(name)) {
    return '个股·有色贵金属';
  }
  if (/神华|陕煤|兖矿|中煤|山西焦煤|潞安|淮北|海油|石油|石化|广汇|杰瑞|煤炭|焦化|燃气|油气|能源/.test(name)) {
    return '个股·煤炭油气';
  }
  if (/万华|荣盛|恒力|宝丰|盐湖|藏格|兴发|云天化|龙佰|巨化|扬农|化工|化学|材料|新材|塑|纤维|橡胶|涂料|氟/.test(name)) {
    return '个股·化工材料';
  }
  if (/长江电力|中国核电|国投电力|华能|川投|华电|国电|龙源|三峡|中国移动|中国电信|中国联通|电力|水务|热电|环保|高速|港口|机场|铁路|航运/.test(name)) {
    return '个股·公用电信红利';
  }
  if (/迈瑞|恒瑞|药明|片仔癀|云南白药|百济|联影|爱尔|智飞|长春高新|新产业|华东医药|科伦|人福|医药|制药|生物|医疗|基因|器械|健康|中药|堂/.test(name)) {
    return '个股·医药生物';
  }
  if (/赛力斯|长安|长城|上汽|广汽|宇通|福耀|拓普|伯特利|德赛|中航|航发|中船|中国重工|洪都|光启|徐工|三一|中联|恒立|振华|汽车|汽配|航天|航空|船舶|机械|装备|重工|制造|机器人|数控|机电/.test(name)) {
    return '个股·汽车高端制造';
  }
  return '个股·核心蓝筹成长';
}

async function fetchHfStockSet() {
  const txt = await fetchTextWithTimeout(
    'https://huggingface.co/api/datasets/vessel888/china-a-share-1min-ohlcv',
    25000
  );
  const d = JSON.parse(txt);
  const map = new Map();
  for (const s of d.siblings || []) {
    const m = String(s.rfilename || '').match(/^data\/stock_1m\/(SH|SZ)\/(\d{6})\.parquet$/);
    if (m) map.set(`${m[1].toLowerCase()}${m[2]}`, s.rfilename);
  }
  return map;
}

async function fetchAllSinaHsA() {
  const out = [];
  const seen = new Set();
  for (let p = 1; p <= 60; p++) {
    try {
      const url = `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?page=${p}&num=100&sort=mktcap&asc=0&node=hs_a`;
      const arr = await fetchJsonWithTimeout(url, 12000);
      if (!Array.isArray(arr) || arr.length === 0) break;
      for (const x of arr) {
        const sym = String(x.symbol || '').trim().toLowerCase();
        const name = String(x.name || '').trim();
        if (!sym.startsWith('sh') && !sym.startsWith('sz')) continue;
        if (seen.has(sym)) continue;
        if (/ST|\*|退/i.test(name)) continue;
        const mktcap = Number(x.mktcap) || 0;
        const amount = Number(x.amount) || 0;
        if (mktcap <= 0 || amount < 2e7) continue; // liquid >= 2000万 daily turnover
        seen.add(sym);
        out.push({
          sym,
          code: sym.slice(2),
          mkt: sym.startsWith('sh') ? 1 : 0,
          name,
          mktcap,
          amount,
        });
      }
      if (p % 10 === 0) console.log(`  Sina hs_a page ${p}: collected ${out.length} clean liquid stocks`);
    } catch (e) {
      console.warn(`  Sina page ${p} failed: ${e.message}`);
      await new Promise((r) => setTimeout(r, 300));
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  return out;
}

async function main() {
  const t0 = Date.now();
  const etfPayload = JSON.parse(zlib.gunzipSync(fs.readFileSync(ETF_DATA_PATH)).toString('utf8'));
  const curPayload = JSON.parse(zlib.gunzipSync(fs.readFileSync(CUR_STK_PATH)).toString('utf8'));
  const dates = etfPayload.dates;
  const dateIndexMap = new Map();
  for (let i = 0; i < dates.length; i++) dateIndexMap.set(dates[i], i);

  const existingIds = new Set(curPayload.stocks.map((s) => s.id));
  console.log(`1. Loaded ${curPayload.stocks.length} existing stocks, ${dates.length} dates (${dates[0]} .. ${dates.at(-1)}).`);

  console.log('2. Fetching HuggingFace 1-min stock coverage & full Sina hs_a list...');
  const [hfMap, allHsA] = await Promise.all([fetchHfStockSet(), fetchAllSinaHsA()]);
  console.log(`   HF 1-min stocks: ${hfMap.size}, Sina clean liquid hs_a: ${allHsA.length}`);

  // Candidates MUST exist in HF 1-min dataset and NOT already be in existing 462 stocks
  const pool = allHsA.filter((x) => !existingIds.has(x.sym) && hfMap.has(x.sym));
  // Sort by mktcap desc so we can sample STRICTLY UNIFORMLY across large, mid, and small caps!
  pool.sort((a, b) => b.mktcap - a.mktcap);

  // Also ensure good small/mid-cap breadth (50% mid/small cap, 50% uniform across full pool)
  const chosen = [];
  const step = pool.length / TARGET_ADD;
  for (let i = 0; i < TARGET_ADD; i++) {
    const idx = Math.min(pool.length - 1, Math.floor(i * step));
    chosen.push(pool[idx]);
  }
  const uniqMap = new Map();
  for (const x of chosen) uniqMap.set(x.sym, x);
  const candidates = Array.from(uniqMap.values());
  const capSummary = [0, 0.25, 0.5, 0.75, 0.99].map((q) => {
    const c = candidates[Math.min(candidates.length - 1, Math.floor(q * candidates.length))];
    return `${(c.mktcap / 1e4).toFixed(0)}亿`;
  });
  console.log(`   Stratified ${candidates.length} new stocks across mktcap (p0/25/50/75/99): ${capSummary.join(' / ')}`);

  const added = [];
  const BATCH = 20;
  for (let i = 0; i < candidates.length; i += BATCH) {
    const chunk = candidates.slice(i, i + BATCH);
    const batch = await Promise.all(
      chunk.map(async (item) => {
        const [rows, qfqList] = await Promise.all([
          fetchSinaDaily(item.sym),
          fetchStockQfq(item.sym),
        ]);
        if (!rows || rows.length < 120) return null;
        const validRows = rows.filter((r) => dateIndexMap.has(r.day));
        if (validRows.length < 120) return null;
        const bars = [];
        for (const r of validRows) {
          const bIdx = dateIndexMap.get(r.day);
          const f = getStockQfqDivisor(qfqList, r.day);
          const rawClose = Number(r.close);
          const adjClose = rawClose / f;
          const adjOpen = Number(r.open) / f;
          const adjHigh = Number(r.high) / f;
          const adjLow = Number(r.low) / f;
          if (
            !Number.isFinite(adjClose) ||
            !Number.isFinite(adjOpen) ||
            !Number.isFinite(adjHigh) ||
            !Number.isFinite(adjLow) ||
            adjClose <= 0 ||
            adjOpen <= 0 ||
            rawClose <= 0
          ) {
            continue;
          }
          const vol = Number(r.volume) || 0;
          const amountWan = Math.round((vol * rawClose) / 1e4);
          bars.push([
            bIdx,
            Number(adjClose.toFixed(4)),
            Number(adjOpen.toFixed(4)),
            Number(adjHigh.toFixed(4)),
            Number(adjLow.toFixed(4)),
            amountWan,
          ]);
        }
        if (bars.length < 120) return null;
        const stdCode = `${item.code}.${item.mkt === 1 ? 'SH' : 'SZ'}`;
        return {
          id: item.sym,
          code: stdCode,
          name: item.name,
          sector: classifyStockSector(item.name, item.code),
          board: classifyStockBoard(item.code),
          firstDate: dates[bars[0][0]],
          lastDate: dates[bars[bars.length - 1][0]],
          bars,
        };
      })
    );
    added.push(...batch.filter(Boolean));
    if ((i / BATCH) % 5 === 0 || i + BATCH >= candidates.length) {
      console.log(`   Progress: ${Math.min(i + BATCH, candidates.length)}/${candidates.length} (kept ${added.length})`);
    }
    await new Promise((r) => setTimeout(r, 40));
  }

  const fixedExisting = curPayload.stocks.map((s) => ({
    ...s,
    board: s.code.startsWith('688') || s.code.startsWith('689')
      ? 'STAR'
      : s.code.startsWith('30')
        ? 'CHINEXT'
        : (s.board ?? 'MAIN'),
  }));
  const allStocks = [...fixedExisting, ...added];
  const payload = {
    source: `Sina Finance 全市场分层抽样真实A股日线前复权 (OHLCV, 原462核心+${added.length}扩充)`,
    generatedAt: new Date().toISOString(),
    dates,
    stockCount: allStocks.length,
    stocks: allStocks,
  };
  const gz = zlib.gzipSync(JSON.stringify(payload), { level: 6 });
  fs.writeFileSync(OUT_PATH, gz);
  console.log(
    `Done! Saved ${allStocks.length} stocks (+${added.length} new) -> ${OUT_PATH} (${(gz.length / 1048576).toFixed(2)} MB) in ${((Date.now() - t0) / 1000).toFixed(1)}s.`
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
