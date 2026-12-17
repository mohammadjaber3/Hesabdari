/* =====================================================================
   factory.js — حساب «کارخانه»: داد و گرفت ما با کارخانه در یک دفتر
   منطق خالص (بدون صفحه/Firebase) تا هم برنامه و هم تست‌ها از یک کد استفاده کنند.
   هیچ داده‌ای را عوض نمی‌کند؛ فقط از سوابق موجود «دفتر حساب» می‌سازد.

   علامت مانده (B):  مثبت = کارخانه به ما بدهکار است ،  منفی = ما به کارخانه بدهکاریم.
   اثر هر رویداد روی B:
     برداشت نقدی کارخانه (مصارف ← برداشت شخصی)             +مبلغ
     فروش به حساب مشتریِ «کارخانه»                          +(مجموع − پرداخت زمان فروش)
     مانده افتتاحیهٔ مشتریِ «کارخانه» (قبل از سیستم)          +مبلغ
     پرداخت ما به کارخانه (پرداخت پول)                      +مبلغ
     خرید از کارخانه (بل)                                   −(مجموع − پرداخت زمان خرید)
     مانده افتتاحیهٔ عمده‌فروشِ «کارخانه» (قبل از سیستم)      −مبلغ
     دریافت از کارخانه (دریافت پول)                         −مبلغ
   ===================================================================== */
import { round2 } from "./core.js";
import { WITHDRAWAL_CATEGORY } from "./ledger.js";

export const FACTORY_NAME = 'کارخانه';

/* نام‌ها را برای مقایسه یکسان می‌کنیم: «ي/ك» عربی، اعراب، نیم‌فاصله و فاصله‌های اضافه */
function norm(s){
  return String(s == null ? '' : s)
    .replace(/[يى]/g,'ی').replace(/ك/g,'ک')
    .replace(/[\u064B-\u065F\u0640\u200C]/g,'')
    .replace(/\s+/g,' ').trim();
}
export function isFactoryName(s, name){ return norm(s) === norm(name || FACTORY_NAME); }

const day = d => String(d || '').slice(0,10);
const n = x => { const v = Number(x); return Number.isFinite(v) ? v : 0; };

function itemsText(items){
  const names = (items || []).map(i => i && i.name).filter(Boolean);
  if(!names.length) return '';
  return names.slice(0,2).join('، ') + (names.length > 2 ? ' و ' + (names.length-2) + ' قلم دیگر' : '');
}

/* گروه هر رویداد برای فیلتر صفحه:
   takes = کارخانه از ما برده ،  buys = ما از کارخانه گرفته‌ایم ،  pays = دریافت/پرداخت پول */
export const KIND_GROUP = {
  withdrawal:'takes', sale:'takes', opening_cust:'takes',
  purchase:'buys', opening_supp:'buys',
  recv:'pays', pay:'pays'
};

export function buildFactoryStatement({ state, from, to, name, usdRate }){
  const st = state || {};
  const fname = name || FACTORY_NAME;
  const rate = n(usdRate);
  let hasUSD = false;
  const toAfn = (amount, currency, r) => {
    if(currency === 'USD'){ hasUSD = true; return round2(n(amount) * (n(r) || rate)); }
    return round2(n(amount));
  };

  // رکوردهای «کارخانه» را یک‌بار با نام پیدا می‌کنیم و از آن به بعد فقط با شناسه (id) کار می‌کنیم
  const custIds = new Set((st.customers||[]).filter(c => isFactoryName(c.name, fname)).map(c => c.id));
  const suppIds = new Set((st.suppliers||[]).filter(c => isFactoryName(c.name, fname)).map(c => c.id));

  const E = [];   // همهٔ رویدادها
  const push = e => E.push({ ts:0, note:'', items:'', gross:0, paidNow:0, ref:'', ...e, date:day(e.date) });

  // ۱) برداشت‌های نقدی (مصارف ← برداشت شخصی ← برداشت‌کننده: کارخانه)
  const similar = {};
  (st.expenses||[]).forEach(x => {
    if(x.category !== WITHDRAWAL_CATEGORY) return;
    if(isFactoryName(x.withdrawnBy, fname)){
      const amt = n(x.amount);
      push({ kind:'withdrawal', id:x.id, date:x.date, ts:x.ts, label:'برداشت نقدی', note:x.note||'', gross:amt, effect:amt, srcRec:x });
    } else if(norm(x.withdrawnBy).includes(norm(fname))){
      similar[x.withdrawnBy] = (similar[x.withdrawnBy]||0) + 1;   // مثلاً «کارخانه جیلی» — جمع نمی‌شود، فقط هشدار می‌دهیم
    }
  });

  // ۲) فروش به حساب مشتریِ «کارخانه»
  (st.sales||[]).forEach(s => {
    if(!custIds.has(s.customerId) || s.status === 'cancelled') return;
    const total = n(s.total), paidNow = n(s.paid);
    push({ kind:'sale', id:s.id, date:s.date, ts:s.ts, label:'فروش به حساب کارخانه', items:itemsText(s.items),
      gross:total, paidNow, effect:round2(total - paidNow), ref:s.id, srcRec:s });
  });

  // ۳) خرید از کارخانه — پرداخت‌های بعدیِ تخصیص‌یافته به بل، ردیف جدا دارند (مثل پروفایل عمده‌فروش)
  const allocByPur = {};
  (st.payments||[]).forEach(p => { if(p.purchaseId) allocByPur[p.purchaseId] = (allocByPur[p.purchaseId]||0) + n(p.allocatedAmount); });
  (st.purchases||[]).forEach(p => {
    if(!suppIds.has(p.supplierId) || p.status === 'cancelled') return;
    const cur = p.currency === 'USD' ? 'USD' : 'AFN';
    const total = toAfn(p.total, cur, p.rateAtPurchase);
    const paidNow = toAfn(n(p.paid) - (allocByPur[p.id]||0), cur, p.rateAtPurchase);
    push({ kind:'purchase', id:p.id, date:p.date, ts:p.ts,
      label:'خرید از کارخانه'+(p.supplierInvoiceNo ? ' (بل #'+p.supplierInvoiceNo+')' : '')+(cur==='USD' ? ' (دالری)' : ''),
      note:p.note||'', items:itemsText(p.items), gross:total, paidNow, effect:round2(-(total - paidNow)), ref:p.id, srcRec:p });
  });

  // ۴) دریافت/پرداخت پول — باطل‌شده‌ها و برگشت‌هایشان خالص صفر است و نمایش داده نمی‌شود
  (st.payments||[]).forEach(p => {
    if(!(custIds.has(p.partyId) || suppIds.has(p.partyId))) return;
    if(p.voided || p.reversalOf || p.status === 'reversal') return;
    const amt = toAfn(p.amount, p.currency === 'USD' ? 'USD' : 'AFN', p.rate);
    if(p.type === 'receive') push({ kind:'recv', id:p.id, date:p.date, ts:p.ts, label:'دریافت پول از کارخانه', note:p.note||'', gross:amt, effect:-amt, srcRec:p });
    else                     push({ kind:'pay',  id:p.id, date:p.date, ts:p.ts, label:'پرداخت پول به کارخانه', note:p.note||'', gross:amt, effect:amt, srcRec:p });
  });

  // ۵) مانده‌های افتتاحیه (قبل از شروع به کار با برنامه)
  (st.openingEntries||[]).forEach(o => {
    const cur = o.currency === 'USD' ? 'USD' : 'AFN';
    const isCust = o.partyType === 'customers' && custIds.has(o.partyId);
    const isSupp = o.partyType === 'suppliers' && suppIds.has(o.partyId);
    if(!isCust && !isSupp) return;
    const amt = toAfn(o.amount, cur);
    const note = (o.partyName && !isFactoryName(o.partyName, fname)) ? o.partyName : (o.note||'');
    if(isCust) push({ kind:'opening_cust', id:o.id, date:o.date, ts:o.ts, label:'مانده افتتاحیه — کارخانه از ما (قبل از سیستم)', note, gross:amt, effect:amt, srcRec:o });
    else       push({ kind:'opening_supp', id:o.id, date:o.date, ts:o.ts, label:'مانده افتتاحیه — ما از کارخانه (قبل از سیستم)', note, gross:amt, effect:-amt, srcRec:o });
  });

  // ترتیب زمانی و مانده بعد از هر ردیف (مانده واقعی؛ مستقل از بازه و فیلتر)
  E.sort((a,b) => a.date.localeCompare(b.date) || n(a.ts) - n(b.ts));
  let run = 0;
  E.forEach(e => { run = round2(run + e.effect); e.runBal = run; e.group = KIND_GROUP[e.kind]; });

  const lo = from || '0000-01-01', hi = to || '9999-12-31';
  const before = E.filter(e => e.date < lo);
  const rows = E.filter(e => e.date >= lo && e.date <= hi);
  const openingBalance = before.length ? before[before.length-1].runBal : 0;
  const closingBalance = rows.length ? rows[rows.length-1].runBal : openingBalance;

  const sumBy = (arr, k, f) => round2(arr.filter(e => e.kind === k).reduce((a,e) => a + f(e), 0));
  const cnt = k => rows.filter(e => e.kind === k).length;
  const t = {
    withdrawals: sumBy(rows,'withdrawal', e=>e.gross),
    sales:       sumBy(rows,'sale',        e=>e.gross),
    openingCust: sumBy(rows,'opening_cust',e=>e.gross),
    purchases:   sumBy(rows,'purchase',    e=>e.gross),
    openingSupp: sumBy(rows,'opening_supp',e=>e.gross),
    received:    round2(sumBy(rows,'recv', e=>e.gross) + sumBy(rows,'sale',     e=>e.paidNow)),   // پولی که کارخانه به ما داد
    paid:        round2(sumBy(rows,'pay',  e=>e.gross) + sumBy(rows,'purchase', e=>e.paidNow))    // پولی که ما به کارخانه دادیم
  };
  t.fromUs = round2(t.withdrawals + t.sales + t.openingCust);   // کارخانه از ما برده
  t.toUs   = round2(t.purchases + t.openingSupp);               // ما از کارخانه گرفته‌ایم

  // کنترل: مانده‌ای که از سوابق می‌آید باید با مانده‌های ثبت‌شدهٔ مشتری/عمده‌فروش (+ برداشت‌های نقدی) برابر باشد
  const storedCust = round2((st.customers||[]).filter(c => custIds.has(c.id)).reduce((a,c) => a + n(c.balance), 0));
  const storedSupp = round2((st.suppliers||[]).filter(c => suppIds.has(c.id)).reduce((a,c) => a + n(c.balance), 0));
  const allWithdrawals = round2(E.filter(e => e.kind === 'withdrawal').reduce((a,e) => a + e.gross, 0));
  const fromStored = round2(storedCust - storedSupp + allWithdrawals);
  const fromLedger = E.length ? E[E.length-1].runBal : 0;

  return {
    found: { customers: custIds.size, suppliers: suppIds.size },
    entries: E, rows, openingBalance, closingBalance,
    totals: t,
    counts: { withdrawal:cnt('withdrawal'), sale:cnt('sale'), purchase:cnt('purchase'), recv:cnt('recv'), pay:cnt('pay'), all:rows.length },
    hasUSD,
    similarNames: Object.entries(similar).map(([nm,c]) => ({ name:nm, count:c })),
    crossCheck: { fromLedger, fromStored, diff: round2(fromLedger - fromStored) },
    customerId: [...custIds][0] || '', supplierId: [...suppIds][0] || ''
  };
}
