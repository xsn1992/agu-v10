import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ETF_DATA_PATH = path.resolve('src/quant/data/realMarketDataDaily.json.gz');
const OUT_PATH = path.resolve('src/quant/data/realStockDataDaily.json.gz');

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
  const txt = await fetchTextWithTimeout(url, timeoutMs);
  return JSON.parse(txt);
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
          .map((x) => ({
            d: String(x.d),
            f: Number(x.f) || 1,
          }))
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
  if (/茅台|五粮液|老窖|汾酒|古井|洋河|伊利|海天|牧原|温氏|农夫|东鹏|青岛|燕京|双汇|汤臣/.test(name)) {
    return '个股·食品消费';
  }
  if (/美的|格力|海尔|海信|石头|科沃斯|三花|立讯|歌尔|蓝思|传音|京东方|TCL/.test(name)) {
    return '个股·家电消费电子';
  }
  if (/寒武纪|海光|中芯|北方华创|中微|兆易|韦尔|紫光|圣邦|卓胜|长电|澜起|沪电|胜宏|工业富联|浪潮|中科曙光|华工|旭创|新易盛|天孚|金山|科大讯飞|恒生/.test(name)) {
    return '个股·半导体AI算力';
  }
  if (/宁德|比亚迪|阳光|隆基|通威|亿纬|赣锋|天齐|华友|先导|汇川|国轩|晶科|晶澳|德业|锦浪|特变|思源|国电南瑞|许继|平高/.test(name)) {
    return '个股·新能源电网';
  }
  if (/紫金|洛阳|山东黄金|中金黄金|赤峰|银泰|山金|江西铜|铜陵|云铝|中国铝|天山铝|北方稀土|中国稀土|盛和|神火|兴业银锡|西部矿业|宝钢|华菱/.test(name)) {
    return '个股·有色贵金属';
  }
  if (/神华|陕煤|兖矿|中煤|山西焦煤|潞安|淮北|海油|石油|石化|广汇|杰瑞/.test(name)) {
    return '个股·煤炭油气';
  }
  if (/万华|荣盛|恒力|宝丰|盐湖|藏格|兴发|云天化|龙佰|巨化|扬农/.test(name)) {
    return '个股·化工材料';
  }
  if (/长江电力|中国核电|国投电力|华能|川投|华电|国电|龙源|三峡|中国移动|中国电信|中国联通/.test(name)) {
    return '个股·公用电信红利';
  }
  if (/迈瑞|恒瑞|药明|片仔癀|云南白药|百济|联影|爱尔|智飞|长春高新|新产业|华东医药|科伦|人福/.test(name)) {
    return '个股·医药生物';
  }
  if (/赛力斯|长安|长城|上汽|广汽|宇通|福耀|拓普|伯特利|德赛|中航|航发|中船|中国重工|洪都|光启|徐工|三一|中联|恒立|振华/.test(name)) {
    return '个股·汽车高端制造';
  }
  return '个股·核心蓝筹成长';
}

async function fetchStockDirectory() {
  const map = new Map();
  const nodes = [
    { node: 'hs300', pages: 4 },
    { node: 'cyb', pages: 2 },
  ];

  for (const cfg of nodes) {
    for (let p = 1; p <= cfg.pages; p++) {
      try {
        const url = `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?page=${p}&num=100&sort=mktcap&asc=0&node=${cfg.node}`;
        const arr = await fetchJsonWithTimeout(url, 10000);
        if (!Array.isArray(arr) || arr.length === 0) break;
        for (const x of arr) {
          const sym = String(x.symbol || '').trim();
          const name = String(x.name || '').trim();
          if (!sym.startsWith('sh') && !sym.startsWith('sz')) continue;
          if (/ST|\*/i.test(name)) continue;
          const code = sym.slice(2);
          const mkt = sym.startsWith('sh') ? 1 : 0;
          // Exclude STAR market if desired or keep liquid STAR stocks; filter strictly clean A-shares
          if (!map.has(sym)) {
            map.set(sym, { sym, code, mkt, name });
          }
        }
      } catch {
        break;
      }
    }
  }

  return Array.from(map.values());
}

async function main() {
  const t0 = Date.now();
  const etfPayload = JSON.parse(
    zlib.gunzipSync(fs.readFileSync(ETF_DATA_PATH)).toString('utf8')
  );
  const dates = etfPayload.dates;
  const dateIndexMap = new Map();
  for (let i = 0; i < dates.length; i++) dateIndexMap.set(dates[i], i);

  console.log(`1. Loaded ${dates.length} benchmark dates (${dates[0]} .. ${dates[dates.length - 1]}).`);
  console.log('2. Fetching real CSI 300 & ChiNext core stock directory from Sina Finance...');
  const dir = await fetchStockDirectory();
  console.log(`Found ${dir.length} unique liquid A-share stocks.`);

  const stocks = [];
  const BATCH = 20;

  for (let i = 0; i < dir.length; i += BATCH) {
    const chunk = dir.slice(i, i + BATCH);
    const batch = await Promise.all(
      chunk.map(async (item) => {
        const [rows, qfqList] = await Promise.all([
          fetchSinaDaily(item.sym),
          fetchStockQfq(item.sym),
        ]);
        if (!rows || rows.length < 60) return null;

        const validRows = rows.filter((r) => dateIndexMap.has(r.day));
        if (validRows.length < 60) return null;

        const bars = [];
        for (const r of validRows) {
          const bIdx = dateIndexMap.get(r.day);
          const f = getStockQfqDivisor(qfqList, r.day);
          const rawClose = Number(r.close);
          const adjClose = rawClose / f;
          if (!Number.isFinite(adjClose) || adjClose <= 0 || rawClose <= 0) continue;
          const adjOpen = Number(r.open) / f;
          const adjHigh = Number(r.high) / f;
          const adjLow = Number(r.low) / f;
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
        if (bars.length < 60) return null;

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
    stocks.push(...batch.filter(Boolean));
    if ((i / BATCH) % 5 === 0) {
      console.log(`   Progress: ${Math.min(i + BATCH, dir.length)}/${dir.length} (kept ${stocks.length})`);
    }
    await new Promise((r) => setTimeout(r, 40));
  }

  const payload = {
    source: 'Sina Finance 沪深300+创业板指真实A股个股日线前复权 (OHLCV)',
    generatedAt: new Date().toISOString(),
    dates,
    stockCount: stocks.length,
    stocks,
  };

  const gz = zlib.gzipSync(JSON.stringify(payload), { level: 6 });
  fs.writeFileSync(OUT_PATH, gz);
  const sizeMb = (gz.length / (1024 * 1024)).toFixed(2);
  console.log(
    `Done! Saved ${stocks.length} real A-share stocks across ${dates.length} trading days (${sizeMb} MB gzipped) in ${((Date.now() - t0) / 1000).toFixed(1)}s.`
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
