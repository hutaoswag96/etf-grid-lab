import type { EtfCategory } from '../types'

/**
 * 常见 A 股 / 港股通 ETF 静态名册。
 *
 * 用途：当行情搜索接口不可达（跨域、公司网络、断网）时，仍能用中文关键词
 * 找到大致标的，再走「抓真实行情」或「离线手动补充」。因此这里只收录
 * 代码与名称都能确定的标的，宁可少列也不要写错代码。
 */
export interface CatalogEntry {
  code: string
  name: string
  /** 拼音首字母，支持输入 zq / hs 这类简拼 */
  py: string
  category: EtfCategory
}

export const ETF_CATALOG: CatalogEntry[] = [
  // ---------- 宽基 / 规模 ----------
  { code: '510050', name: '上证50ETF', py: 'SZ50ETF', category: '成长宽基' },
  { code: '510300', name: '沪深300ETF', py: 'HS300ETF', category: '成长宽基' },
  { code: '510310', name: '沪深300ETF', py: 'HS300ETF', category: '成长宽基' },
  { code: '510500', name: '中证500ETF', py: 'ZZ500ETF', category: '中盘宽基' },
  { code: '512500', name: '中证500ETF', py: 'ZZ500ETF', category: '中盘宽基' },
  { code: '159919', name: '沪深300ETF', py: 'HS300ETF', category: '成长宽基' },
  { code: '510180', name: '上证180ETF', py: 'SZ180ETF', category: '成长宽基' },
  { code: '159901', name: '深证100ETF', py: 'SZ100ETF', category: '成长宽基' },
  { code: '159915', name: '创业板ETF', py: 'CYBETF', category: '成长宽基' },
  { code: '159949', name: '创业板50ETF', py: 'CYB50ETF', category: '成长宽基' },
  { code: '588000', name: '科创50ETF', py: 'KC50ETF', category: '高波科技' },
  { code: '588080', name: '科创板50ETF', py: 'KC50ETF', category: '高波科技' },
  { code: '512100', name: '中证1000ETF', py: 'ZZ1000ETF', category: '中盘宽基' },
  { code: '159845', name: '中证1000ETF', py: 'ZZ1000ETF', category: '中盘宽基' },
  { code: '510880', name: '上证红利ETF', py: 'SZHLETF', category: '红利价值' },
  { code: '512890', name: '红利低波ETF', py: 'HLDBETF', category: '红利价值' },

  // ---------- 行业 / 主题 ----------
  { code: '512880', name: '证券ETF', py: 'ZQETF', category: '成长宽基' },
  { code: '512000', name: '券商ETF', py: 'QSETF', category: '成长宽基' },
  { code: '512800', name: '银行ETF', py: 'YHETF', category: '红利价值' },
  { code: '512170', name: '医疗ETF', py: 'YLETF', category: '成长宽基' },
  { code: '512010', name: '医药ETF', py: 'YYETF', category: '成长宽基' },
  { code: '159928', name: '消费ETF', py: 'XFETF', category: '成长宽基' },
  { code: '512690', name: '酒ETF', py: 'JETF', category: '成长宽基' },
  { code: '515790', name: '光伏ETF', py: 'GFETF', category: '高波科技' },
  { code: '515030', name: '新能源车ETF', py: 'XNYCETF', category: '高波科技' },
  { code: '516160', name: '新能源ETF', py: 'XNYETF', category: '高波科技' },
  { code: '512480', name: '半导体ETF', py: 'BDTETF', category: '高波科技' },
  { code: '512760', name: '芯片ETF', py: 'XPETF', category: '高波科技' },
  { code: '159995', name: '芯片ETF', py: 'XPETF', category: '高波科技' },
  { code: '588200', name: '科创芯片ETF', py: 'KCXPETF', category: '高波科技' },
  { code: '515880', name: '通信ETF', py: 'TXETF', category: '高波科技' },
  { code: '159869', name: '游戏ETF', py: 'YXETF', category: '高波科技' },
  { code: '512660', name: '军工ETF', py: 'JGETF', category: '成长宽基' },
  { code: '512710', name: '军工龙头ETF', py: 'JGLTETF', category: '成长宽基' },
  { code: '159611', name: '电力ETF', py: 'DLETF', category: '红利价值' },
  { code: '515220', name: '煤炭ETF', py: 'MTETF', category: '红利价值' },
  { code: '512400', name: '有色金属ETF', py: 'YSJSETF', category: '成长宽基' },
  { code: '512200', name: '房地产ETF', py: 'FDCEFT', category: '红利价值' },
  { code: '159825', name: '农业ETF', py: 'NYETF', category: '成长宽基' },
  { code: '159865', name: '养殖ETF', py: 'YZETF', category: '成长宽基' },

  // ---------- 跨境 ----------
  { code: '513180', name: '恒生科技ETF', py: 'HSKJETF', category: '高波科技' },
  { code: '513130', name: '恒生科技ETF', py: 'HSKJETF', category: '高波科技' },
  { code: '513050', name: '中概互联网ETF', py: 'ZGHWLETF', category: '高波科技' },
  { code: '513330', name: '恒生互联网ETF', py: 'HSHWLETF', category: '高波科技' },
  { code: '513500', name: '标普500ETF', py: 'BP500ETF', category: '成长宽基' },
  { code: '513100', name: '纳指ETF', py: 'NZETF', category: '高波科技' },
  { code: '513300', name: '纳斯达克100ETF', py: 'NSDK100ETF', category: '高波科技' },
  { code: '513520', name: '日经ETF', py: 'RJETF', category: '成长宽基' },
  { code: '513030', name: '德国ETF', py: 'DGETF', category: '成长宽基' },
  { code: '159920', name: '恒生ETF', py: 'HSETF', category: '成长宽基' },
  { code: '510900', name: 'H股ETF', py: 'HGETF', category: '红利价值' },
  { code: '513660', name: '恒生中国企业ETF', py: 'HSZQYYETF', category: '成长宽基' },

  // ---------- 商品 ----------
  { code: '518880', name: '黄金ETF', py: 'HJETF', category: '商品避险' },
  { code: '518800', name: '黄金ETF', py: 'HJETF', category: '商品避险' },
  { code: '159934', name: '黄金ETF', py: 'HJETF', category: '商品避险' },
  { code: '159937', name: '黄金ETF', py: 'HJETF', category: '商品避险' },
  { code: '159980', name: '有色期货ETF', py: 'YSQHETF', category: '商品避险' },
  { code: '159981', name: '能源化工ETF', py: 'NYHGETF', category: '商品避险' },
  { code: '159985', name: '豆粕ETF', py: 'DPETF', category: '商品避险' },

  // ---------- 债券 / 货币 ----------
  { code: '511010', name: '国债ETF', py: 'GZETF', category: '债券' },
  { code: '511260', name: '十年国债ETF', py: 'SNGZETF', category: '债券' },
  { code: '511130', name: '30年国债ETF', py: '30NGZETF', category: '债券' },
  { code: '511220', name: '城投债ETF', py: 'CTZETF', category: '债券' },
  { code: '511360', name: '短融ETF', py: 'DRETF', category: '债券' },
  { code: '511380', name: '可转债ETF', py: 'KZZETF', category: '债券' },
  { code: '511990', name: '华宝添益', py: 'HBTY', category: '债券' },
  { code: '511880', name: '银华日利', py: 'YHRL', category: '债券' },
]

/** 本地名册模糊匹配：代码前缀 / 中文包含 / 拼音首字母 */
export function searchCatalog(keyword: string, limit = 20): CatalogEntry[] {
  const raw = keyword.trim()
  if (!raw) return []
  const kw = raw.toLowerCase()
  const upper = raw.toUpperCase()
  const isNum = /^\d+$/.test(raw)

  const scored = ETF_CATALOG.map((e) => {
    let score = 0
    if (e.code === raw) score = 100
    else if (isNum && e.code.startsWith(raw)) score = 88 - e.code.length
    else if (e.name.includes(raw)) score = 80 - Math.min(20, e.name.indexOf(raw))
    else if (e.py.startsWith(upper)) score = 60 - Math.min(10, e.py.length)
    else if (e.py.includes(upper)) score = 40
    else if (kw.length >= 2 && e.name.toLowerCase().includes(kw)) score = 30
    return { e, score }
  }).filter((x) => x.score > 0)

  scored.sort((a, b) => b.score - a.score || a.e.code.localeCompare(b.e.code))
  return scored.slice(0, limit).map((x) => x.e)
}
