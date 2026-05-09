/**
 * ISP Billing — Vyapar-style Light Theme v3
 */
(function () {
'use strict';

// ── BACK-BUTTON GUARD (must run before anything else can pop the stack) ──
// Push multiple history entries immediately so the Android Back button always
// has something to consume, even if the user presses it during the loading
// screen, before login, or before primeBackStack() runs.
try {
  history.replaceState({ispGuard:0, view:'boot'}, '', location.href);
  for (let i = 1; i <= 4; i++) {
    history.pushState({ispGuard:i, view:'boot'}, '', location.href);
  }
} catch {}

const API = './api.php';
const state = {
  token: localStorage.getItem('isp_token') || null,
  me: null, data: null, view: 'parties',
  filter: 'all', groupFilter: [], badgeFilter: [], polling: null,
};

async function api(action, payload=null, getParams={}) {
  let url = `${API}?action=${encodeURIComponent(action)}`;
  Object.entries(getParams).forEach(([k,v]) => { if(v!==''&&v!=null) url+=`&${k}=${encodeURIComponent(v)}`; });
  const hdrs = {'Content-Type':'application/json'};
  if(state.token) hdrs['Authorization'] = `Bearer ${state.token}`;
  const init = { method: payload!==null?'POST':'GET', headers:hdrs };
  if(payload!==null) init.body = JSON.stringify(payload);
  let res;
  try { res = await fetch(url, init); } catch(e) { throw new Error('Network error'); }
  const txt = await res.text();
  let data;
  try { data = txt ? JSON.parse(txt) : {}; } catch { data = {error:'Invalid response'}; }
  if(!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

const $ = (s,r=document) => r.querySelector(s);
const $$ = (s,r=document) => Array.from(r.querySelectorAll(s));
const esc = s => String(s==null?'':s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtINR = n => '₹'+Number(n||0).toLocaleString('en-IN',{minimumFractionDigits:0,maximumFractionDigits:2});
const fmtDate = iso => { if(!iso)return'—'; const d=new Date((iso+'').replace(' ','T')); return d.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'2-digit'}); };
const today = () => new Date().toISOString().split('T')[0];
// Split a stored DATETIME ('YYYY-MM-DD HH:MM:SS') into date + HH:MM parts
const splitNextBill = (val) => {
  if (!val) return {date:'', time:''};
  const s = String(val).replace('T',' ');
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
  if (!m) return {date: s.slice(0,10), time: '00:00'};
  return {date: m[1], time: m[2]};
};
const fmtDateTime = iso => {
  if (!iso) return '—';
  const d = new Date(String(iso).replace(' ','T'));
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {day:'2-digit', month:'short', year:'2-digit', hour:'2-digit', minute:'2-digit'});
};

// ── Customer badges (admin-set tags) ─────────────────────────────
// Predefined catalog. Add new ones here; nothing else needs to change.
const BADGES = {
  today:         {label:'Today',         bg:'#e3f2fd', color:'#1565c0', icon:'calendar-clock', autoExpiry:true},
  important:     {label:'Important',     bg:'#fff8e1', color:'#f57c00', icon:'star'},
  not_answering: {label:'Not Answering', bg:'#fde8e8', color:'#e53935', icon:'phone-off'},
  vip:           {label:'VIP',           bg:'#f3e5f5', color:'#7b1fa2', icon:'crown'},
  dispute:       {label:'Dispute',       bg:'#fff3e0', color:'#e65100', icon:'alert-triangle'},
  follow_up:     {label:'Follow Up',     bg:'#e0f7fa', color:'#00838f', icon:'rotate-cw'},
};
const BADGE_ORDER = ['today','important','not_answering','vip','dispute','follow_up'];

function customerBadges(c) {
  const codes = (c?.badge_codes||'').split(',').filter(Boolean);
  // Stable sort by BADGE_ORDER (so "today" is always first)
  return codes.sort((a,b)=>{
    const ai = BADGE_ORDER.indexOf(a), bi = BADGE_ORDER.indexOf(b);
    return (ai===-1?99:ai) - (bi===-1?99:bi);
  });
}

// Render a row of badge chips. opts.size = 'sm' | 'md'. opts.only filters to specific codes.
function badgeChips(codes, opts={}) {
  if (!codes || codes.length === 0) return '';
  const size = opts.size || 'sm';
  const list = opts.only ? codes.filter(c => opts.only.includes(c)) : codes;
  if (list.length === 0) return '';
  const pad = size==='md' ? '3px 9px' : '1px 7px';
  const fs  = size==='md' ? '11px'    : '10px';
  const ico = size==='md' ? 'w-3 h-3' : 'w-2.5 h-2.5';
  return list.map(code => {
    const b = BADGES[code]; if (!b) return '';
    return `<span style="display:inline-flex;align-items:center;gap:3px;padding:${pad};border-radius:20px;background:${b.bg};color:${b.color};font-size:${fs};font-weight:700;line-height:1.2;white-space:nowrap">${ic(b.icon, ico)}${esc(b.label)}</span>`;
  }).join('');
}
const currentYM = () => { const d=new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0'); };
const ic = (name,cls='w-4 h-4') => `<i data-lucide="${name}" class="${cls}"></i>`;
const initIcons = (r=document) => { if(window.lucide) window.lucide.createIcons({nodes: r===document?undefined:r.querySelectorAll('[data-lucide]')}); };

function toast(msg, tone='info') {
  const host=$('#toast-host'); if(!host)return;
  const bg={success:'bg-green-700',error:'bg-red-600',info:'bg-gray-800'};
  const el=document.createElement('div');
  el.className=`pointer-events-auto px-4 py-3 rounded-xl text-white text-sm font-medium slide-up shadow-lg ${bg[tone]||bg.info}`;
  el.textContent=msg; host.appendChild(el);
  setTimeout(()=>{el.style.transition='opacity .3s';el.style.opacity='0';setTimeout(()=>el.remove(),300);},2500);
}

function modal({title, body, footer, wide=false}) {
  // Push a history entry so Android Back closes the modal first
  try { history.pushState({modal:1}, '', location.hash || '#'); } catch {}
  const host=$('#modal-host');
  host.innerHTML=`
  <div class="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 fade-in">
    <div class="absolute inset-0 bg-black/50" data-close="1"></div>
    <div class="relative w-full ${wide?'sm:max-w-lg':'sm:max-w-md'} bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl slide-up flex flex-col" style="max-height:90vh">
      <div class="flex-shrink-0" style="width:36px;height:4px;background:#e0e0e0;border-radius:2px;margin:12px auto 0"></div>
      <div class="flex items-center justify-between px-5 py-3 border-b border-gray-100 flex-shrink-0">
        <h3 class="font-bold text-base text-gray-900">${esc(title)}</h3>
        <button data-close="1" class="h-8 w-8 rounded-full flex items-center justify-center text-gray-400 hover:bg-gray-100">${ic('x')}</button>
      </div>
      <div class="overflow-y-auto flex-1" style="scrollbar-width:thin;padding:20px 22px">${body}</div>
      ${footer?`<div class="border-t border-gray-100 flex gap-2 justify-end flex-shrink-0" style="padding:14px 22px">${footer}</div>`:''}
    </div>
  </div>`;
  initIcons(host);
  host.onclick = e => { if(e.target.closest('[data-close="1"]')) closeModal(); };
}
function closeModal() { $('#modal-host').innerHTML=''; }

function confirmDialog(msg, onYes, label='Confirm', danger=false) {
  modal({
    title:'Confirm', body:`<p class="text-sm text-gray-600">${esc(msg)}</p>`,
    footer:`<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button>
            <button id="cd-yes" class="btn ${danger?'btn-red':'btn-blue'} btn-sm">${esc(label)}</button>`,
  });
  $('#cd-yes').onclick = () => { closeModal(); onYes(); };
}

window.logout = async () => {
  clearInterval(state.polling);
  try { await api('logout', {}); } catch {}
  state.token=null; state.me=null; state.data=null;
  localStorage.removeItem('isp_token');
  renderLogin();
};
window.confirmLogout = () => confirmDialog('Sign out?', window.logout, 'Sign Out', true);

// ── Login ─────────────────────────────────────────────────────
function renderLogin() {
  clearInterval(state.polling);
  $('#root').innerHTML=`
  <div class="min-h-screen flex items-center justify-center p-4" style="background:#f5f6fa">
    <div class="w-full max-w-sm">
      <div class="text-center mb-8">
        <div class="inline-flex h-16 w-16 rounded-2xl items-center justify-center mb-3 shadow-lg" style="background:#e53935">
          ${ic('wifi','w-8 h-8 text-white')}
        </div>
        <h1 class="text-2xl font-bold text-gray-900">ISP Billing</h1>
        <p class="text-sm text-gray-400 mt-1">Collection Management</p>
      </div>
      <div class="bg-white rounded-2xl shadow-sm p-6 border border-gray-100">
        <div class="space-y-4">
          <div><label class="lbl">Username</label><input id="l-un" type="text" placeholder="admin" autocomplete="username"></div>
          <div><label class="lbl">Password</label><input id="l-pw" type="password" placeholder="••••••••" autocomplete="current-password"></div>
          <button id="l-btn" class="btn btn-red w-full" style="border-radius:12px;padding:13px;font-size:15px">Sign In</button>
          <p id="l-err" class="text-xs text-red-500 text-center hidden"></p>
        </div>
      </div>
      <p class="text-center text-xs text-gray-300 mt-4">Default: admin / admin123</p>
    </div>
  </div>`;
  initIcons($('#root'));
  const go = async () => {
    const un=$('#l-un').value.trim(), pw=$('#l-pw').value;
    const btn=$('#l-btn'), err=$('#l-err');
    if(!un||!pw){ err.textContent='Enter username and password'; err.classList.remove('hidden'); return; }
    btn.disabled=true; btn.textContent='Signing in…';
    try {
      const res = await api('login', {username:un, password:pw});
      state.token=res.token; state.me=res.user;
      localStorage.setItem('isp_token', res.token);
      toast(`Welcome, ${res.user.name.split(' ')[0]}!`, 'success');
      await loadSnapshot();
      state.view = state.me?.role==='admin'?'parties':'collect';
      primeBackStack();
      render(); startPolling();
    } catch(e) { err.textContent=e.message; err.classList.remove('hidden'); btn.disabled=false; btn.textContent='Sign In'; }
  };
  $('#l-btn').onclick=go; $('#l-pw').onkeydown=e=>{ if(e.key==='Enter')go(); }; $('#l-un').focus();
}

async function loadSnapshot(silent=false) {
  try { state.data=await api('snapshot'); if(state.data?.me)state.me=state.data.me; }
  catch(e) {
    if(!silent) toast(e.message,'error');
    if(e.message.includes('Not signed in')){ state.token=null; localStorage.removeItem('isp_token'); renderLogin(); }
  }
}
function startPolling() {
  clearInterval(state.polling);
  state.polling=setInterval(async()=>{
    await loadSnapshot(true);
    // Skip re-render if user is typing in an input/textarea/select, or a modal/sheet is open
    const a = document.activeElement;
    if (a && (a.tagName==='INPUT'||a.tagName==='TEXTAREA'||a.tagName==='SELECT')) return;
    if ($('#modal-host')?.children.length || $('#sheet-host')?.children.length) return;
    render(true);
  },10000);
}
function render(silent=false) {
  if(!state.me||!state.data) return;
  if(state.me.role==='admin') renderAdmin(); else renderEmployee();
  // Async data loaders for views that fetch outside the snapshot
  if (state.me.role==='admin') {
    if (state.view==='attendance' && !state.attCache?.[state.attEmpId+'|'+state.attMonth]) loadAdminAttendance();
    if (state.view==='payroll'    && state.payrollUserId && !state.payrollCache?.[state.payrollUserId]) loadLedger();
    if (state.view==='history')   setTimeout(()=>{ if($('#hf-total')) loadFilteredHistory(); }, 0);
    if (state.view==='settings' && state.showDisabled && !state.disabledCustomers) loadDisabledCustomers();
  } else {
    if (state.view==='attendance' && !state.empAttCache?.[state.empAttMonth]) loadEmpAttendance();
  }
}

// ════════════════════════════════════════════════════════════
// PDF STATEMENT GENERATOR (Vyapar/Tally-style ledger, A4)
// ════════════════════════════════════════════════════════════
function generatePDF(customer, transactions /* verified payments + rejected, NOT including bills */) {
  const fmt = d => {
    if (!d) return '';
    const dt = (d instanceof Date) ? d : new Date((d+'').replace(' ','T'));
    if (!dt || isNaN(dt.getTime())) return '';
    return ('0'+dt.getDate()).slice(-2)+'/'+('0'+(dt.getMonth()+1)).slice(-2)+'/'+dt.getFullYear();
  };
  const num = n => Number(n||0).toLocaleString('en-IN',{minimumFractionDigits:0,maximumFractionDigits:2});
  const inr = n => '₹ '+num(n);

  // Build the ledger: synthesize monthly bill rows from bill_start_date (or created_at) to today,
  // merge with payment rows, sort, and compute running receivable balance.
  const created  = new Date(((customer.created_at||today())+'').replace(' ','T'));
  const cycleRef = customer.bill_start_date ? new Date(customer.bill_start_date+'T00:00:00') : created;
  const opening  = parseFloat(customer.opening_balance||0);
  const pkg      = parseFloat(customer.package_amount||0);
  const isRec    = parseInt(customer.is_recurring==null?1:customer.is_recurring);
  const lastBilled = customer.last_billed_on || ''; // YYYY-MM
  const today_d  = new Date();

  // Beginning balance row
  const startDate = new Date(created.getFullYear(), created.getMonth(), created.getDate());
  const ledger = [{
    date: startDate, sort: startDate.getTime() - 1,
    txn: 'Beginning Balance', total: opening>0?opening:0, recv: 0, paid: 0,
    txnBal: opening>0?opening:0, isOpening: true,
  }];

  // Synthesize "Sale" rows for each billed month from cycleRef up to today
  if (isRec && pkg>0) {
    const billDay = cycleRef.getDate();
    const start   = new Date(cycleRef.getFullYear(), cycleRef.getMonth(), 1);
    const end     = lastBilled ? new Date(parseInt(lastBilled.slice(0,4)), parseInt(lastBilled.slice(5,7))-1, 1) : null;
    if (end) {
      const cur = new Date(start);
      while (cur <= end) {
        const daysIn = new Date(cur.getFullYear(), cur.getMonth()+1, 0).getDate();
        const day    = Math.min(billDay, daysIn);
        const billDate = new Date(cur.getFullYear(), cur.getMonth(), day);
        if (billDate >= cycleRef && billDate <= today_d) {
          ledger.push({
            date: billDate, sort: billDate.getTime(),
            txn: 'Sale', total: pkg, recv: 0, paid: 0, txnBal: pkg,
          });
        }
        cur.setMonth(cur.getMonth()+1);
      }
    }
  }

  // Payment rows
  (transactions||[]).forEach(t => {
    if (t.status === 'rejected') return;
    const d = new Date(((t.pay_date||t.created_at)+'').replace(' ','T'));
    const amt = parseFloat(t.amount||0);
    const pending = t.status === 'pending';
    ledger.push({
      date: d, sort: d.getTime()+1,
      txn: pending ? 'Payment-in (Pending)' : 'Payment-in',
      total: amt, recv: amt, paid: 0, txnBal: -amt,
      pending,
    });
  });

  // Sort
  ledger.sort((a,b)=>a.sort - b.sort);

  // Running receivable balance
  let running = 0;
  ledger.forEach(r => {
    if (r.isOpening) { running = r.txnBal; r.recvBal = running; return; }
    running += r.txnBal;
    r.recvBal = running;
  });

  const fromDate = ledger.length ? ledger[0].date : created;
  const toDate   = ledger.length ? ledger[ledger.length-1].date : today_d;
  const totalReceivable = Math.max(0, running);

  const rows = ledger.map(r => `
    <tr${r.pending?' style="background:#fff8e1"':''}>
      <td>${fmt(r.date)}</td>
      <td>${esc(r.txn)}</td>
      <td class="r">${r.isOpening?'':inr(r.total)}</td>
      <td class="r">${r.isOpening||r.txn.indexOf('Payment')!==0?(r.txn==='Sale'?inr(0):''):inr(r.recv)}</td>
      <td class="r">${r.paid?inr(r.paid):''}</td>
      <td class="r">${r.isOpening?'':inr(Math.abs(r.txnBal))}</td>
      <td class="r"><strong>${inr(Math.max(0,r.recvBal))}</strong></td>
      <td class="r">${r.recvBal<0?inr(Math.abs(r.recvBal)):''}</td>
    </tr>`).join('');

  // Pull per-tenant branding from snapshot (set by admin in Settings → PDF / Bill Header).
  // Falls back to placeholders if blank — tenants who haven't customized still get a usable PDF.
  const br      = state.data?.branding || {};
  const bizName = (br.business_name || state.data?.business_name || 'Your Business').toUpperCase();
  const bizLogo = br.business_logo || new URL('icons/icon-192.png', location.href).toString();
  const bizAddr = br.business_address || '';
  const bizPh   = br.business_phone   || '';
  const bizMail = br.business_email   || '';
  const bizTin  = br.business_tin     || '';

  // Render INLINE (not in a new tab) so back gesture / Android back returns to the
  // app cleanly. The toolbar has an explicit Close button too.
  const host = document.createElement('div');
  host.id = 'pdf-overlay';
  host.style.cssText = 'position:fixed;inset:0;z-index:1000;background:#fff;overflow:auto;-webkit-overflow-scrolling:touch';

  const headerHtml = `
    <div class="header">
      ${bizLogo?`<div class="logo-box"><img src="${esc(bizLogo)}" alt="${esc(bizName)}" onerror="this.style.display='none'"></div>`:''}
      <div class="biz">
        <div class="name">${esc(bizName)}</div>
        ${bizAddr?bizAddr.split(/\r?\n/).map(line=>`<div>${esc(line)}</div>`).join(''):''}
        ${(bizPh||bizMail)?`<div>${bizPh?'Phone no.: '+esc(bizPh):''}${(bizPh&&bizMail)?' &nbsp; ':''}${bizMail?'Email: '+esc(bizMail):''}</div>`:''}
        ${bizTin?`<div>TIN: ${esc(bizTin)}</div>`:''}
      </div>
    </div>`;

  host.innerHTML = `
  <style>
    @page { size: A4; margin: 18mm 16mm; }
    #pdf-overlay *{margin:0;padding:0;box-sizing:border-box}
    #pdf-overlay{font-family:Arial,Helvetica,sans-serif;color:#1a1a1a;font-size:12px}
    #pdf-overlay .pdf-toolbar{position:sticky;top:0;background:#1565c0;color:#fff;padding:10px 14px;display:flex;align-items:center;gap:10px;z-index:10;box-shadow:0 2px 8px rgba(0,0,0,.15)}
    #pdf-overlay .pdf-toolbar button{cursor:pointer;border:none;font:inherit}
    #pdf-overlay .sheet{padding:18px;max-width:980px;margin:0 auto}
    #pdf-overlay .header{display:flex;justify-content:space-between;align-items:center;padding:10px 14px 14px;border-bottom:1.5px solid #333;margin-bottom:18px;gap:14px}
    #pdf-overlay .logo-box{width:92px;height:92px;display:flex;align-items:center;justify-content:center;flex-shrink:0;padding-right:14px;border-right:1px solid #ddd}
    #pdf-overlay .logo-box img{max-width:84px;max-height:84px;object-fit:contain}
    #pdf-overlay .biz{flex:1;text-align:right;font-size:11px;line-height:1.55;color:#333}
    #pdf-overlay .biz .name{font-size:18px;font-weight:800;color:#000;letter-spacing:.5px;margin-bottom:3px}
    #pdf-overlay .title{text-align:center;font-size:20px;font-weight:800;text-decoration:underline;margin:6px 0 22px;color:#000;letter-spacing:.3px}
    #pdf-overlay .party{margin:0 4px 8px;font-size:13px}
    #pdf-overlay .party .lbl{font-weight:700}
    #pdf-overlay .party .name{font-weight:700;font-size:15px}
    #pdf-overlay .party .meta{font-size:11.5px;color:#444;margin-top:2px}
    #pdf-overlay .duration{font-weight:700;font-size:13px;margin:18px 4px 8px}
    #pdf-overlay .table-wrap{padding:0 4px;overflow-x:auto}
    #pdf-overlay table{width:100%;border-collapse:collapse;margin-top:4px;border:1px solid #333}
    #pdf-overlay thead th{background:#f5f5f5;border-bottom:1.5px solid #333;padding:9px 8px;font-size:10.5px;font-weight:700;text-align:left;color:#000}
    #pdf-overlay thead th.r{text-align:right}
    #pdf-overlay tbody td{padding:9px 8px;border-bottom:1px solid #e5e5e5;font-size:11.5px;vertical-align:top}
    #pdf-overlay tbody td.r{text-align:right;white-space:nowrap}
    #pdf-overlay tbody tr:last-child td{border-bottom:none}
    #pdf-overlay .total{font-weight:700;font-size:14px;margin:18px 4px 6px;padding:10px 12px;background:#f9f9f9;border:1px solid #ddd;border-radius:6px;display:inline-block}
    @media print {
      body > *:not(#pdf-overlay) { display:none !important; }
      #pdf-overlay { position:static !important; overflow:visible !important; }
      #pdf-overlay .pdf-toolbar { display:none !important; }
      #pdf-overlay .sheet { padding:0 !important; }
    }
  </style>
  <div class="pdf-toolbar">
    <button id="pdf-back" title="Back" style="background:rgba(255,255,255,.18);color:#fff;width:38px;height:38px;border-radius:50%;display:flex;align-items:center;justify-content:center">${ic('arrow-left','w-5 h-5')}</button>
    <div style="flex:1;font-weight:700;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Statement — ${esc(customer.name)}</div>
    <button id="pdf-print" style="background:#fff;color:#1565c0;padding:8px 14px;border-radius:8px;font-weight:800;font-size:13px;display:inline-flex;align-items:center;gap:6px">${ic('printer','w-4 h-4')} Print / Save</button>
  </div>
  <div class="sheet">
    ${headerHtml}
    <div class="title">Party Statement</div>
    <div class="party">
      <div><span class="lbl">Party name:</span> <span class="name">${esc(customer.name)}</span></div>
      <div class="meta">Contact no.: ${esc(customer.phone||'')}</div>
      ${customer.address?`<div class="meta">Address: ${esc(customer.address)}</div>`:''}
    </div>
    <div class="duration">Duration: From ${fmt(fromDate)} to ${fmt(toDate)}</div>
    <div class="table-wrap">
      <table>
        <thead><tr>
          <th style="width:10%">Date</th>
          <th style="width:14%">Txn Type</th>
          <th class="r" style="width:11%">Total Amount</th>
          <th class="r" style="width:12%">Received Amount</th>
          <th class="r" style="width:11%">Paid Amount</th>
          <th class="r" style="width:11%">Txn Balance</th>
          <th class="r" style="width:14%">Receivable Balance</th>
          <th class="r" style="width:14%">Payable Balance</th>
        </tr></thead>
        <tbody>${rows||'<tr><td colspan="8" style="text-align:center;padding:24px;color:#aaa">No transactions</td></tr>'}</tbody>
      </table>
    </div>
    <div class="total">Total Receivable balance: ${inr(totalReceivable)}</div>
  </div>`;

  document.body.appendChild(host);
  initIcons(host);
  // Push a history entry so Android Back closes the PDF instead of leaving the app
  try { history.pushState({pdfOpen:1, view:state.view}, '', location.href); } catch {}
  $('#pdf-back', host).onclick  = () => closePDF();
  $('#pdf-print', host).onclick = () => window.print();
}

// Close the inline PDF overlay (called by toolbar Back, popstate, or post-print)
window.closePDF = () => {
  const o = document.getElementById('pdf-overlay');
  if (o) o.remove();
};

// ════════════════════════════════════════════════════════════
// ADMIN
// ════════════════════════════════════════════════════════════
function renderAdmin() {
  const d=state.data;
  const totalDue = parseFloat(d.monthly_total||0);
  const allCollected = (d.history||[]).reduce((s,p)=>s+parseFloat(p.amount||0),0);
  const collectPct = totalDue>0?Math.min(100,Math.round((allCollected/totalDue)*100)):0;
  const pendingCnt = d.pending_payments?.length||0;
  const pendingRemCnt = (d.reminders||[]).filter(r=>r.verify_status==='pending').length;
  const remCnt = (d.reminders||[]).length;
  const instCnt = (d.installations||[]).filter(i=>i.status==='installed').length;
  const navTitle = ({parties:'Customers',new_connection:'New Order Booking',verify:'Verify Payments',reminders:'Reminders',attendance:'Attendance',payroll:'Payroll & Ledger',history:'Payment History',employees:'Employees',settings:'Settings'})[state.view]||'ISP Billing';

  $('#root').innerHTML=`
  <div style="display:flex;flex-direction:column;height:100dvh;background:#f5f6fa">

    <!-- Top bar with hamburger -->
    <div style="background:#fff;border-bottom:1px solid #f0f0f0;flex-shrink:0">
      <div style="display:flex;align-items:center;gap:10px;padding:0 12px;height:52px">
        <button onclick="openSidebar()" style="background:none;border:none;cursor:pointer;padding:6px;color:#1a1a2e">${ic('menu','w-6 h-6')}</button>
        <div style="height:32px;width:32px;border-radius:10px;background:#e53935;display:flex;align-items:center;justify-content:center;flex-shrink:0">${ic('wifi','w-4 h-4 text-white')}</div>
        <div style="flex:1;min-width:0">
          <div style="font-weight:800;font-size:15px;color:#1a1a2e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(navTitle)}</div>
          <div style="font-size:10px;color:#9e9e9e;font-weight:600">Admin</div>
        </div>
        ${pendingCnt>0?`<button onclick="setView('verify')" style="position:relative;background:none;border:none;cursor:pointer;padding:4px">
          ${ic('bell','w-5 h-5 text-gray-500')}
          <span style="position:absolute;top:-2px;right:-2px;background:#e53935;color:#fff;font-size:9px;font-weight:700;min-width:16px;height:16px;border-radius:8px;display:flex;align-items:center;justify-content:center;padding:0 3px">${pendingCnt}</span>
        </button>`:''}
      </div>
      ${state.view==='parties'?`
      <!-- You'll Get scrollable summary (only on Customers view) -->
      <div style="display:flex;gap:10px;padding:0 16px 12px;overflow-x:auto;scrollbar-width:none">
        <div style="background:#fff;border:1px solid #e8f5e9;border-radius:12px;padding:12px 14px;flex-shrink:0;min-width:155px">
          <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px">
            ${ic('trending-up','w-3.5 h-3.5 text-green-700')}
            <span style="font-size:11px;color:#888;font-weight:600">You'll Get</span>
          </div>
          <div style="font-size:20px;font-weight:800;color:#2e7d32">${fmtINR(totalDue)}</div>
          <div style="background:#e8f5e9;border-radius:20px;height:5px;margin-top:6px;overflow:hidden">
            <div style="height:100%;width:${collectPct}%;background:#2e7d32;border-radius:20px;transition:width .5s"></div>
          </div>
          <div style="font-size:10px;color:#9e9e9e;margin-top:3px">${collectPct}% collected</div>
        </div>
        <div style="background:#fff;border:1px solid #e3f2fd;border-radius:12px;padding:12px 14px;flex-shrink:0;min-width:145px">
          <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px">
            ${ic('check-circle','w-3.5 h-3.5 text-blue-600')}
            <span style="font-size:11px;color:#888;font-weight:600">Collected</span>
          </div>
          <div style="font-size:20px;font-weight:800;color:#1565c0">${fmtINR(allCollected)}</div>
          <div style="font-size:10px;color:#9e9e9e;margin-top:6px">${(d.history||[]).length} payments</div>
        </div>
        ${pendingCnt>0?`<div style="background:#fff;border:1px solid #fff3e0;border-radius:12px;padding:12px 14px;flex-shrink:0;min-width:130px">
          <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px">
            ${ic('clock','w-3.5 h-3.5 text-orange-500')}
            <span style="font-size:11px;color:#888;font-weight:600">Pending</span>
          </div>
          <div style="font-size:20px;font-weight:800;color:#f57c00">${pendingCnt}</div>
          <div style="font-size:10px;color:#9e9e9e;margin-top:6px">Need approval</div>
        </div>`:''}
      </div>`:''}
    </div>

    <!-- Content -->
    <main style="flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding-bottom:env(safe-area-inset-bottom)" id="main-content">${adminView()}</main>
  </div>`;

  initIcons($('#root'));
  // Stash sidebar items for openSidebar()
  const pendingAttCnt = parseInt(d.pending_attendance||0);
  state._navs = [
    {id:'parties',         icon:'users',         label:'Customers'},
    {id:'new_connection',  icon:'shopping-cart', label:'New Order Booking', badge:instCnt},
    {id:'verify',          icon:'check-circle',  label:'Verify Payments', badge:pendingCnt},
    {id:'reminders',       icon:'bell',          label:'Reminders',       badge:pendingRemCnt||remCnt},
    {id:'attendance',      icon:'calendar-check',label:'Attendance',      badge:pendingAttCnt},
    {id:'payroll',         icon:'wallet',        label:'Payroll & Ledger'},
    {id:'history',         icon:'clock',         label:'Payment History'},
    {id:'employees',       icon:'briefcase',     label:'Employees'},
    {id:'settings',        icon:'settings',      label:'Settings'},
  ];
}

// ── Back-button / history integration ─────────────────────────
// Goal:
//   1. Back never closes the app from any non-home view — always lands on home.
//   2. Back closes any open modal / sheet / sidebar before navigating.
//   3. Back from home is the only place that closes the app (standard Android).
//
// Strategy: maintain a 2-deep stack — [home] [current]. Back always goes home.
function _homeView() { return state.me?.role === 'admin' ? 'parties' : 'collect'; }

function primeBackStack() {
  const home = _homeView();
  try {
    // Push several home entries — gives the back button lots of buffer to chew on
    // before it could ever exit the activity.
    for (let i = 0; i < 5; i++) {
      history.pushState({view: home, anchor: 1, ispGuard: 'prime'+i}, '', location.href);
    }
    if (state.view && state.view !== home) {
      history.pushState({view: state.view}, '', location.href);
    }
  } catch {}
}

window.setView = (v) => {
  if (state.view === v) return;
  state.view = v;
  // Always push extra guard entries so Back has plenty to consume
  try {
    for (let i = 0; i < 3; i++) {
      history.pushState({view: v, ispGuard: 'sv'+i}, '', location.href);
    }
  } catch {}
  render();
};

let _backBusy = false;
window.addEventListener('popstate', (e) => {
  // Re-push IMMEDIATELY (synchronously) — before anything else.
  // Push two entries so even rapid back presses can't drain the stack to zero.
  try {
    history.pushState({ispGuard:'a', view: state.view || 'init'}, '', location.href);
    history.pushState({ispGuard:'b', view: state.view || 'init'}, '', location.href);
  } catch {}

  if (_backBusy) return;
  _backBusy = true;
  setTimeout(()=>{ _backBusy = false; }, 50);

  // 1) Close any open layer first
  const pdfOpen     = !!document.getElementById('pdf-overlay');
  const modalOpen   = $('#modal-host')?.children.length;
  const sheetOpen   = $('#sheet-host')?.children.length;
  const sidebarOpen = $('#sidebar-host')?.children.length;
  if (pdfOpen || modalOpen || sheetOpen || sidebarOpen) {
    if (pdfOpen)     { try { document.getElementById('pdf-overlay').remove(); } catch {} }
    if (modalOpen)   closeModal();
    if (sheetOpen)   { try { $('#sheet-host').innerHTML=''; } catch {} }
    if (sidebarOpen) { try { $('#sidebar-host').innerHTML=''; } catch {} }
    return;
  }

  // 2) No layer open — go to home if not already there.
  // App never exits via back; user must use task manager / app switcher.
  const home = _homeView();
  if (state.view && state.view !== home) {
    state.view = home;
    render();
  }
});

// Top-up the stack on visibility/focus changes — Android may drain it when the
// app is backgrounded/restored, and we want plenty of buffer at all times.
function _topUpHistory() {
  try {
    for (let i = 0; i < 3; i++) {
      history.pushState({ispGuard:'top'+i, view: state.view || 'init'}, '', location.href);
    }
  } catch {}
}
window.addEventListener('focus', _topUpHistory);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') _topUpHistory();
});

// ── Sidebar drawer ────────────────────────────────────────────
window.openSidebar = () => {
  const navs = state._navs || [];
  const isAdmin = state.me?.role === 'admin';
  const host = $('#sheet-host');
  host.innerHTML = `
  <div style="position:fixed;inset:0;z-index:60;display:flex" class="fade-in">
    <div style="position:absolute;inset:0;background:rgba(0,0,0,.45)" id="sb-bg"></div>
    <aside style="position:relative;width:78%;max-width:300px;background:#fff;height:100%;display:flex;flex-direction:column;box-shadow:2px 0 12px rgba(0,0,0,.15);transform:translateX(-100%);animation:slideInLeft .22s ease forwards">
      <div style="padding:18px 18px 14px;border-bottom:1px solid #f0f0f0;background:#e53935;color:#fff">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
          <div style="height:40px;width:40px;border-radius:12px;background:rgba(255,255,255,.2);display:flex;align-items:center;justify-content:center">${ic('wifi','w-5 h-5 text-white')}</div>
          <div>
            <div style="font-weight:800;font-size:15px">${esc(state.data?.business_name||'ISP Billing')}</div>
            <div style="font-size:11px;opacity:.85">${isAdmin?'Administrator':'Employee'}</div>
          </div>
        </div>
        <div style="font-size:13px;font-weight:600;margin-top:8px">${esc(state.me?.name||'')}</div>
        <div style="font-size:11px;opacity:.85">@${esc(state.me?.username||'')}</div>
      </div>
      <nav style="flex:1;overflow-y:auto;padding:8px 0">
        ${navs.map(n=>`
        <button data-nav="${n.id}" style="width:100%;display:flex;align-items:center;gap:14px;padding:13px 18px;border:none;background:${state.view===n.id?'#fde8e8':'transparent'};color:${state.view===n.id?'#e53935':'#1a1a2e'};cursor:pointer;font-size:14px;font-weight:${state.view===n.id?'700':'500'};text-align:left;border-left:3px solid ${state.view===n.id?'#e53935':'transparent'}">
          ${ic(n.icon,'w-5 h-5')}
          <span style="flex:1">${esc(n.label)}</span>
          ${n.badge?`<span style="background:#e53935;color:#fff;font-size:10px;font-weight:700;min-width:20px;height:20px;border-radius:10px;display:inline-flex;align-items:center;justify-content:center;padding:0 6px">${n.badge}</span>`:''}
        </button>`).join('')}
      </nav>
      <div style="padding:12px 18px;border-top:1px solid #f0f0f0">
        <button id="sb-out" style="width:100%;display:flex;align-items:center;gap:10px;padding:11px 14px;border-radius:10px;border:1.5px solid #e53935;background:#fff;color:#e53935;font-size:13px;font-weight:700;cursor:pointer;justify-content:center">${ic('log-out','w-4 h-4')} Sign Out</button>
      </div>
    </aside>
  </div>
  <style>@keyframes slideInLeft{from{transform:translateX(-100%)}to{transform:translateX(0)}}</style>`;
  initIcons(host);
  const close = () => { host.innerHTML=''; };
  $('#sb-bg').onclick = close;
  $('#sb-out').onclick = () => { close(); confirmLogout(); };
  $$('[data-nav]', host).forEach(b => {
    b.onclick = () => { state.view = b.dataset.nav; close(); render(); };
  });
};

function adminView() {
  switch(state.view) {
    case 'parties':         return adminParties();
    case 'new_connection':  return adminNewConnection();
    case 'installations':   return adminInstallations();
    case 'verify':          return adminVerify();
    case 'reminders':       return adminReminders();
    case 'attendance':      return adminAttendance();
    case 'payroll':         return adminPayroll();
    case 'history':         return adminHistory();
    case 'employees':       return adminEmployees();
    case 'settings':        return adminSettings();
    default:                return adminParties();
  }
}

// ── Customer list ─────────────────────────────────────────────
function adminParties() {
  const custs = state.data?.customers||[];

  let filtered=custs;
  if(state.filter==='receivable') filtered=filtered.filter(c=>parseFloat(c.display_balance||c.balance||0)>0);
  if(state.filter==='paid')       filtered=filtered.filter(c=>parseFloat(c.display_balance||c.balance||0)<=0);
  if(state.groupFilter.length>0)  filtered=filtered.filter(c=>state.groupFilter.includes(c.customer_group||''));
  if(state.badgeFilter.length>0)  filtered=filtered.filter(c=>customerBadges(c).some(b=>state.badgeFilter.includes(b)));

  const totalRec=filtered.reduce((s,c)=>s+Math.max(0,parseFloat(c.display_balance||c.balance||0)),0);

  return `<div>
    <!-- Search bar -->
    <div style="background:#fff;border-bottom:1px solid #f0f0f0;padding:10px 12px;display:flex;align-items:center;gap:8px;position:sticky;top:0;z-index:10">
      <div style="flex:1;position:relative">
        <span style="position:absolute;left:10px;top:50%;transform:translateY(-50%);color:#bbb">${ic('search','w-4 h-4')}</span>
        <input id="ps-q" type="search" placeholder="Search party…" style="padding-left:32px;border-radius:20px;background:#f5f6fa;border-color:#f0f0f0;height:38px" oninput="filterParties()">
      </div>
      <button onclick="showFilterSheet()" style="height:38px;width:38px;border-radius:50%;border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;background:${state.filter!=='all'||state.groupFilter.length>0||state.badgeFilter.length>0?'#fde8e8':'#f5f6fa'};color:${state.filter!=='all'||state.groupFilter.length>0||state.badgeFilter.length>0?'#e53935':'#9e9e9e'}">${ic('sliders-horizontal','w-4 h-4')}</button>
      <button onclick="showAddCustomer()" style="height:38px;padding:0 14px;border-radius:20px;background:#e53935;color:#fff;border:none;cursor:pointer;font-size:13px;font-weight:700;white-space:nowrap">+ Add</button>
    </div>

    <!-- Count + total bar -->
    <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 16px">
      <span style="font-size:12px;color:#9e9e9e;font-weight:500">${filtered.length} parties</span>
      ${totalRec>0?`<span style="font-size:12px;font-weight:700;color:#2e7d32">You'll Get: ${fmtINR(totalRec)}</span>`:''}
    </div>

    <!-- Party list -->
    <div id="party-list" style="background:#fff;margin:0 12px 12px;border-radius:12px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.08)">
      ${filtered.length===0
        ?`<div style="text-align:center;padding:48px;color:#bbb"><div style="font-size:40px;margin-bottom:8px">👥</div><p style="font-size:13px">No customers</p></div>`
        :filtered.map(c=>adminPartyRow(c)).join('')}
    </div>
  </div>`;
}

function adminPartyRow(c) {
  const bal=parseFloat(c.display_balance||c.balance||0);
  const ini=(c.name||'?')[0].toUpperCase();
  const dt=c.updated_at||c.created_at||'';
  const badges = customerBadges(c);
  return `<div onclick="openDetail('${c.id}')" style="display:flex;align-items:center;gap:12px;padding:13px 16px;border-bottom:1px solid #f5f5f5;cursor:pointer;transition:background .1s" onmouseover="this.style.background='#fafafa'" onmouseout="this.style.background=''">
    <div style="width:38px;height:38px;border-radius:50%;background:#fde8e8;color:#e53935;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:14px;flex-shrink:0">${ini}</div>
    <div style="flex:1;min-width:0">
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
        <span style="font-weight:600;font-size:14px;color:#1a1a2e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%">${esc(c.name)}</span>
        ${badgeChips(badges)}
      </div>
      <div style="font-size:11px;color:#9e9e9e;margin-top:1px">${dt?fmtDate(dt):'—'}${c.customer_group?` · ${esc(c.customer_group)}`:''}${!parseInt(c.is_recurring||1)?` · <span style="color:#f57c00">One-time</span>`:''}</div>
    </div>
    <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
      <div style="text-align:right;min-width:64px">
        <div style="font-size:15px;font-weight:700;color:${bal>0?'#2e7d32':'#9e9e9e'}">${bal<=0?'₹0':fmtINR(bal)}</div>
        <div style="font-size:10px;color:#9e9e9e">${bal>0?"You'll Get":bal<0?'Advance':'Settled'}</div>
      </div>
      <button onclick="event.stopPropagation();showAdminReminder('${c.id}','${esc(c.name).replace(/'/g,"\\'")}')" title="Set reminder" style="height:32px;width:32px;border-radius:50%;background:#fff3e0;color:#f57c00;border:none;cursor:pointer;display:flex;align-items:center;justify-content:center">${ic('bell','w-3.5 h-3.5')}</button>
      <a href="tel:${esc(c.phone)}" onclick="event.stopPropagation()" style="height:32px;width:32px;border-radius:50%;background:#e3f2fd;color:#1565c0;display:flex;align-items:center;justify-content:center">${ic('phone-call','w-3.5 h-3.5')}</a>
    </div>
  </div>`;
}

// Admin reminder shortcut — uses same modal as employee, marks admin-set reminders auto-approved
window.showAdminReminder = (cid, cname) => window.showReminder(cid, cname);

window.filterParties=()=>{
  const q=($('#ps-q')?.value||'').toLowerCase();
  const el=$('#party-list'); if(!el)return;
  const custs=state.data?.customers||[];
  let f=custs;
  if(state.filter==='receivable') f=f.filter(c=>parseFloat(c.display_balance||c.balance||0)>0);
  if(state.filter==='paid')       f=f.filter(c=>parseFloat(c.display_balance||c.balance||0)<=0);
  if(state.groupFilter.length>0)  f=f.filter(c=>state.groupFilter.includes(c.customer_group||''));
  if(state.badgeFilter.length>0)  f=f.filter(c=>customerBadges(c).some(b=>state.badgeFilter.includes(b)));
  if(q) f=f.filter(c=>c.name.toLowerCase().includes(q)||c.phone.includes(q));
  el.innerHTML=f.length===0?`<div style="text-align:center;padding:32px;color:#bbb;font-size:13px">No results</div>`:f.map(c=>adminPartyRow(c)).join('');
  initIcons(el);
};

// ── Filter sheet ──────────────────────────────────────────────
window.showFilterSheet=(opts={})=>{
  const showStatusFilter = opts.statusFilter !== false; // employee mode hides receivable/paid
  const custs=state.data?.customers||[];
  // Predefined groups + any legacy free-text values still in use
  const defined = (state.data?.groups||[]).map(g=>g.name);
  const legacy  = [...new Set(custs.map(c=>c.customer_group||'').filter(Boolean))]
                    .filter(n=>!defined.includes(n));
  const groups=[...defined, ...legacy].sort();
  const host=$('#sheet-host');
  host.innerHTML=`
  <div style="position:fixed;inset:0;z-index:50;display:flex;align-items:flex-end" class="fade-in">
    <div style="position:absolute;inset:0;background:rgba(0,0,0,.45)" id="fo"></div>
    <div style="position:relative;width:100%;background:#fff;border-radius:16px 16px 0 0;max-height:80vh;display:flex;flex-direction:column" class="slide-up">
      <div style="width:36px;height:4px;background:#e0e0e0;border-radius:2px;margin:12px auto 0;flex-shrink:0"></div>
      <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 20px;border-bottom:1px solid #f0f0f0;flex-shrink:0">
        <h3 style="font-weight:700;font-size:16px">Filter Party</h3>
        <button id="fc" style="background:none;border:none;cursor:pointer;color:#9e9e9e">${ic('x','w-5 h-5')}</button>
      </div>
      <div style="overflow-y:auto;padding:20px;flex:1">
        ${showStatusFilter?`<div style="margin-bottom:20px">
          ${['all','receivable','paid'].map(f=>`
          <label style="display:flex;align-items:center;gap:12px;padding:10px 0;cursor:pointer;border-bottom:1px solid #f9f9f9">
            <input type="radio" name="bf" value="${f}" ${state.filter===f?'checked':''} style="width:18px;height:18px;accent-color:#e53935">
            <span style="font-size:14px;font-weight:500;color:#1a1a2e">${f==='all'?'All Parties':f==='receivable'?'Receivable (You\'ll Get)':'Paid / Settled'}</span>
          </label>`).join('')}
        </div>`:''}
        <!-- Badges -->
        <div style="font-size:11px;font-weight:700;color:#9e9e9e;text-transform:uppercase;letter-spacing:.05em;margin-bottom:10px">Badges</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:18px">
          ${BADGE_ORDER.map(code=>{
            const b = BADGES[code];
            const on = state.badgeFilter.includes(code);
            return `<button data-bf="${code}" type="button" style="display:inline-flex;align-items:center;gap:4px;padding:6px 11px;border-radius:20px;border:1.5px solid ${on?b.color:'#e0e0e0'};background:${on?b.bg:'#fff'};color:${on?b.color:'#9e9e9e'};font-size:11px;font-weight:700;cursor:pointer">${ic(b.icon,'w-3 h-3')}${esc(b.label)}</button>`;
          }).join('')}
        </div>
        ${groups.length>0?`
        <div style="font-size:11px;font-weight:700;color:#9e9e9e;text-transform:uppercase;letter-spacing:.05em;margin-bottom:12px">Customer Group</div>
        ${groups.map(g=>`
        <label style="display:flex;align-items:center;gap:12px;padding:10px 0;cursor:pointer;border-bottom:1px solid #f9f9f9">
          <input type="checkbox" value="${esc(g)}" ${state.groupFilter.includes(g)?'checked':''} class="gcb" style="width:18px;height:18px;accent-color:#e53935">
          <span style="font-size:14px;font-weight:500;color:#1a1a2e">${esc(g)}</span>
        </label>`).join('')}`:`<div style="text-align:center;padding:18px;color:#bbb;font-size:12px">No groups defined yet.</div>`}
      </div>
      <div style="padding:14px 20px;border-top:1px solid #f0f0f0;display:flex;gap:10px;flex-shrink:0;padding-bottom:calc(14px + env(safe-area-inset-bottom))">
        <button id="fclr" style="flex:1;padding:12px;border-radius:24px;border:1.5px solid #e0e0e0;background:#fff;font-size:14px;font-weight:600;cursor:pointer">Clear</button>
        <button id="fapp" style="flex:1;padding:12px;border-radius:24px;border:none;background:#e53935;color:#fff;font-size:14px;font-weight:600;cursor:pointer">Apply</button>
      </div>
    </div>
  </div>`;
  initIcons(host);
  // Badge pill toggles in the sheet (track in a working set so user can cancel)
  let badgeWorking = [...state.badgeFilter];
  host.querySelectorAll('[data-bf]').forEach(btn => {
    btn.addEventListener('click', () => {
      const code = btn.dataset.bf;
      const on = !badgeWorking.includes(code);
      badgeWorking = on ? [...badgeWorking, code] : badgeWorking.filter(x=>x!==code);
      const b = BADGES[code];
      btn.style.borderColor = on ? b.color : '#e0e0e0';
      btn.style.background  = on ? b.bg    : '#fff';
      btn.style.color       = on ? b.color : '#9e9e9e';
    });
  });
  const close=()=>{ host.innerHTML=''; };
  $('#fo').onclick=close; $('#fc').onclick=close;
  $('#fclr').onclick=()=>{ if(showStatusFilter) state.filter='all'; state.groupFilter=[]; state.badgeFilter=[]; close(); render(); };
  $('#fapp').onclick=()=>{
    if(showStatusFilter){
      const bf=host.querySelector('input[name="bf"]:checked'); if(bf)state.filter=bf.value;
    }
    state.groupFilter=$$('.gcb',host).filter(c=>c.checked).map(c=>c.value);
    state.badgeFilter=badgeWorking;
    close(); render();
  };
};

// ── Customer Detail ───────────────────────────────────────────
window.openDetail=async(id)=>{
  const c=(state.data?.customers||[]).find(x=>x.id===id);
  if(!c) return;
  const bal=parseFloat(c.display_balance||c.balance||0);
  modal({title:'Party Details', body:`<div style="text-align:center;padding:24px;color:#bbb">${ic('loader','w-6 h-6 spin')} Loading…</div>`, wide:true});

  let pays=[];
  try {
    const res=await fetch(`${API}?action=customers.history&id=${id}`,{headers:state.token?{Authorization:`Bearer ${state.token}`}:{}});
    const d=await res.json(); pays=d.payments||[];
  } catch {}

  const el=document.querySelector('#modal-host .overflow-y-auto');
  if(!el)return;

  el.innerHTML=`
  <!-- Customer header -->
  <div style="background:#f9f9f9;border:1px solid #eee;border-radius:10px;padding:14px;margin-bottom:14px">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:10px">
      <div>
        <div style="font-size:16px;font-weight:700;color:#1a1a2e">${esc(c.name)}</div>
        <a href="tel:${esc(c.phone)}" style="font-size:13px;color:#1565c0;display:flex;align-items:center;gap:4px;margin-top:3px">${ic('phone','w-3.5 h-3.5')}${esc(c.phone)}</a>
        ${c.address?`<div style="font-size:12px;color:#9e9e9e;margin-top:2px">📍 ${esc(c.address)}</div>`:''}
        <div style="font-size:11px;color:#9e9e9e;margin-top:4px">Pkg: ${fmtINR(c.package_amount)}/mo · ${parseInt(c.is_recurring||1)?'Recurring':'One-time'}${c.next_bill_at && parseInt(c.is_recurring||1)?` · Next: ${esc(splitNextBill(c.next_bill_at).date)} ${esc(splitNextBill(c.next_bill_at).time)}`:''}</div>
      </div>
      <div style="text-align:right">
        <div style="font-size:11px;color:#2e7d32;font-weight:600">${ic('trending-up','w-3 h-3 text-green-700')} Receivable</div>
        <div style="font-size:20px;font-weight:800;color:${bal>0?'#e53935':'#2e7d32'}">${fmtINR(Math.abs(bal))}</div>
      </div>
    </div>
    <!-- 4 action buttons -->
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:8px">
      <button data-act="collect" style="display:flex;flex-direction:column;align-items:center;gap:4px;padding:10px 6px;border-radius:10px;background:#e8f5e9;border:none;cursor:pointer;color:#2e7d32">
        ${ic('banknote','w-5 h-5')}
        <span style="font-size:10px;font-weight:700">Collect</span>
      </button>
      <button data-act="remind" style="display:flex;flex-direction:column;align-items:center;gap:4px;padding:10px 6px;border-radius:10px;background:#e8f5e9;border:none;cursor:pointer;color:#2e7d32">
        ${ic('message-circle','w-5 h-5')}
        <span style="font-size:10px;font-weight:700">Remind</span>
      </button>
      <button data-act="edit" style="display:flex;flex-direction:column;align-items:center;gap:4px;padding:10px 6px;border-radius:10px;background:#e3f2fd;border:none;cursor:pointer;color:#1565c0">
        ${ic('pencil','w-5 h-5')}
        <span style="font-size:10px;font-weight:700">Edit</span>
      </button>
      <button data-act="disable" style="display:flex;flex-direction:column;align-items:center;gap:4px;padding:10px 6px;border-radius:10px;background:#fff3e0;border:none;cursor:pointer;color:#f57c00">
        ${ic('user-x','w-5 h-5')}
        <span style="font-size:10px;font-weight:700">Disable</span>
      </button>
    </div>
    <button data-act="delete" style="width:100%;margin-top:8px;padding:8px;border-radius:8px;border:1.5px dashed #e53935;background:#fff;color:#e53935;font-size:11px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px">${ic('trash-2','w-3.5 h-3.5')} Permanently Delete</button>
    ${parseInt(c.is_recurring||1)===0?`
    <button data-act="manual-bill" style="width:100%;margin-top:8px;padding:9px;border-radius:8px;border:1.5px dashed #f57c00;background:#fff8e1;color:#f57c00;font-size:12px;font-weight:700;cursor:pointer">
      + Manual Billing (One-time customer)
    </button>`:''}
  </div>

  <!-- Badges manager -->
  <div style="background:#fff;border:1px solid #f0f0f0;border-radius:10px;padding:12px;margin-bottom:12px">
    <div style="font-size:11px;font-weight:700;color:#9e9e9e;text-transform:uppercase;letter-spacing:.04em;margin-bottom:8px">Badges</div>
    <div id="bd-pills" style="display:flex;gap:6px;flex-wrap:wrap">
      ${BADGE_ORDER.map(code=>{
        const b = BADGES[code];
        const on = customerBadges(c).includes(code);
        return `<button data-bd="${code}" style="display:inline-flex;align-items:center;gap:4px;padding:6px 11px;border-radius:20px;border:1.5px solid ${on?b.color:'#e0e0e0'};background:${on?b.bg:'#fff'};color:${on?b.color:'#9e9e9e'};font-size:11px;font-weight:700;cursor:pointer;transition:all .15s">${ic(b.icon,'w-3 h-3')}${esc(b.label)}${b.autoExpiry?` <span style="opacity:.55;font-weight:500">· 24h</span>`:''}</button>`;
      }).join('')}
    </div>
  </div>

  ${(c.mac_address||c.db_power||c.router_name||c.user_id_assigned)?`
  <!-- Installation details -->
  <div style="background:#f5f8fb;border:1px solid #d6e4f0;border-radius:10px;padding:12px;margin-bottom:12px;position:relative">
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
      <div style="font-size:11px;font-weight:700;color:#1565c0;text-transform:uppercase;letter-spacing:.04em">Installation Details</div>
      <button onclick="copyCustomerInstall('${c.id}')" title="Copy" style="width:26px;height:26px;border-radius:50%;background:#fff;border:1px solid #d6e4f0;cursor:pointer;color:#1565c0;display:flex;align-items:center;justify-content:center">${ic('copy','w-3 h-3')}</button>
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px 10px;font-size:12px;color:#444">
      <div><strong style="color:#1a1a2e">MAC:</strong> ${esc(c.mac_address||'—')}</div>
      <div><strong style="color:#1a1a2e">dBm:</strong> ${esc(c.db_power||'—')}</div>
      <div><strong style="color:#1a1a2e">Router:</strong> ${esc(c.router_name||'—')}</div>
      <div><strong style="color:#1a1a2e">User ID:</strong> ${esc(c.user_id_assigned||'—')}</div>
    </div>
  </div>`:''}

  <!-- Balance breakdown -->
  ${parseFloat(c.opening_balance||0)>0||!parseInt(c.is_recurring||1)?`
  <div style="background:#fff8e1;border:1px solid #ffe082;border-radius:10px;padding:12px;margin-bottom:12px">
    <div style="font-size:11px;font-weight:700;color:#9e9e9e;text-transform:uppercase;letter-spacing:.04em;margin-bottom:8px">Balance Breakdown</div>
    ${parseFloat(c.opening_balance||0)>0?`<div style="display:flex;justify-content:space-between;font-size:13px;padding:3px 0"><span style="color:#666">Opening Balance</span><span style="font-weight:600;color:#f57c00">${fmtINR(c.opening_balance)}</span></div>`:''}
    <div style="display:flex;justify-content:space-between;font-size:13px;padding:3px 0"><span style="color:#666">Package</span><span style="font-weight:600">${fmtINR(c.package_amount)}/mo</span></div>
    <div style="display:flex;justify-content:space-between;font-size:13px;padding:6px 0;border-top:1px solid #ffe082;margin-top:4px"><span style="font-weight:700">Total Due</span><span style="font-weight:800;color:#e53935">${fmtINR(bal)}</span></div>
  </div>`:''}

  <!-- Statement + PDF button -->
  <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
    <div style="font-size:11px;font-weight:700;color:#9e9e9e;text-transform:uppercase;letter-spacing:.04em">Transaction History</div>
    <button data-act="pdf" style="display:flex;align-items:center;gap:5px;padding:6px 12px;border-radius:20px;border:1.5px solid #e53935;background:#fff;color:#e53935;font-size:11px;font-weight:700;cursor:pointer">
      ${ic('file-text','w-3.5 h-3.5')} A4 Statement
    </button>
  </div>

  <!-- Transactions — Vyapar style -->
  ${pays.length===0
    ?`<div style="text-align:center;padding:32px;color:#bbb"><div style="font-size:36px;margin-bottom:8px">📋</div><p style="font-size:13px">No transactions yet</p></div>`
    :pays.map((p,i)=>{
      const isPay=p.status==='verified';
      return `<div style="background:#fff;border:1px solid #f0f0f0;border-radius:10px;padding:13px 14px;margin-bottom:8px">
        <div style="display:flex;align-items:flex-start;justify-content:space-between">
          <div>
            <div style="font-size:14px;font-weight:700;color:#1a1a2e">${isPay?'Payment-In':'Bill'}</div>
            <div style="font-size:11px;color:#9e9e9e;margin-top:2px">${fmtDate(p.pay_date||p.created_at)} ${p.status==='pending'?'· <span style="color:#f57c00;font-weight:600">Pending</span>':p.status==='rejected'?'· <span style="color:#e53935;font-weight:600">Rejected</span>':''}</div>
            ${p.collector_name?`<div style="font-size:11px;color:#9e9e9e;margin-top:1px">by <strong style="color:#666">${esc(p.collector_name)}</strong></div>`:''}
          </div>
          <div style="display:flex;align-items:flex-start;gap:12px">
            <div>
              <div style="font-size:11px;color:#9e9e9e">${isPay?'Total':'Amount'}</div>
              <div style="font-size:14px;font-weight:700;color:${isPay?'#2e7d32':'#1a1a2e'}">${fmtINR(p.amount)}</div>
            </div>
            <button data-act="txn-pdf" data-idx="${i}" style="background:none;border:none;cursor:pointer;color:#bbb;padding:2px">${ic('printer','w-4 h-4')}</button>
          </div>
        </div>
        ${p.note?`<div style="font-size:11px;color:#9e9e9e;margin-top:6px;padding-top:6px;border-top:1px solid #f9f9f9">${esc(p.note)}</div>`:''}
      </div>`;
    }).join('')}`;
  initIcons(el);
  // Bind action buttons via JS (avoids inline onclick string-encoding bugs)
  el.querySelector('[data-act="collect"]')?.addEventListener('click', () => adminDirectPay(c.id, c.name, bal));
  el.querySelector('[data-act="remind"]')?.addEventListener('click', () => sendWhatsApp(c.phone, c.name, bal));
  el.querySelector('[data-act="edit"]')?.addEventListener('click', () => { closeModal(); showEditCustomer(c); });
  el.querySelector('[data-act="disable"]')?.addEventListener('click', () => { closeModal(); toggleCustomer(c.id, c.name, true); });
  el.querySelector('[data-act="delete"]')?.addEventListener('click', () => { closeModal(); delCustomer(c.id, c.name); });
  el.querySelector('[data-act="pdf"]')?.addEventListener('click', () => generatePDF(c, pays));
  el.querySelector('[data-act="manual-bill"]')?.addEventListener('click', () => showManualBill(c.id, c.name));
  el.querySelectorAll('[data-act="txn-pdf"]').forEach(btn => {
    const i = parseInt(btn.dataset.idx, 10);
    btn.addEventListener('click', () => generatePDF(c, [pays[i]]));
  });
  // Badge pill toggles
  el.querySelectorAll('[data-bd]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const code = btn.dataset.bd;
      const cur  = customerBadges(c);
      const isOn = cur.includes(code);
      btn.disabled = true;
      try {
        await api('customers.badge', {customer_id: c.id, badge_code: code, action: isOn ? 'unset' : 'set'});
        // Optimistically update local row
        const next = isOn ? cur.filter(x=>x!==code) : [...cur, code];
        c.badge_codes = next.join(',');
        // Repaint the pill row in place
        const b = BADGES[code], on = !isOn;
        btn.style.borderColor = on ? b.color : '#e0e0e0';
        btn.style.background  = on ? b.bg    : '#fff';
        btn.style.color       = on ? b.color : '#9e9e9e';
        toast(on ? `${b.label} added` : `${b.label} removed`, 'success');
        // Refresh snapshot in the background so the row in the list updates too
        loadSnapshot(true);
      } catch(e) { toast(e.message, 'error'); }
      btn.disabled = false;
    });
  });
};

// ── Admin direct payment (immediately verified) ───────────────
window.adminDirectPay=async(cid,cname,balance)=>{
  modal({
    title:`Collect — ${cname}`,
    body:`<div style="space-y:16px">
      <div style="display:flex;justify-content:space-between;align-items:center;padding:12px;border-radius:10px;background:#fde8e8;margin-bottom:14px">
        <span style="font-size:13px;color:#666">Outstanding</span>
        <span style="font-size:22px;font-weight:800;color:#e53935">${fmtINR(balance)}</span>
      </div>
      <div style="margin-bottom:12px"><label class="lbl">Amount (₹) *</label><input id="ap-amt" type="number" min="1" step="0.01" inputmode="decimal" value="${balance}" style="margin-top:4px"></div>
      <div style="margin-bottom:12px"><label class="lbl">Method</label>
        <select id="ap-method" style="margin-top:4px"><option value="cash">Cash</option><option value="upi">UPI</option><option value="other">Other</option></select>
      </div>
      <div style="margin-bottom:12px"><label class="lbl">Note (optional)</label><input id="ap-note" type="text" placeholder="Optional note…" style="margin-top:4px"></div>
      <p id="ap-err" style="font-size:12px;color:#e53935;display:none"></p>
    </div>`,
    footer:`<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button><button id="ap-save" style="padding:10px 20px;border-radius:20px;background:#2e7d32;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:13px">${ic('check','w-4 h-4')} Record & Verify</button>`,
  });
  $('#ap-save').onclick=async()=>{
    const amt=parseFloat($('#ap-amt').value||0); const err=$('#ap-err');
    if(amt<=0){ err.textContent='Enter valid amount'; err.style.display='block'; return; }
    try {
      $('#ap-save').disabled=true; $('#ap-save').textContent='Saving…';
      const res=await api('payments.submit',{customer_id:cid,amount:amt,method:$('#ap-method').value,note:$('#ap-note').value.trim()});
      await api('payments.verify',{payment_id:res.payment_id,action:'approve'});
      closeModal(); toast(`₹${amt.toLocaleString('en-IN')} collected from ${cname}`,'success');
      await loadSnapshot(); render();
    } catch(e) { err.textContent=e.message; err.style.display='block'; $('#ap-save').disabled=false; $('#ap-save').textContent='Record & Verify'; }
  };
};

// ── Manual bill for one-time customers ────────────────────────
window.showManualBill=(id,name)=>{
  modal({
    title:`Manual Bill — ${name}`,
    body:`<div style="space-y:12px">
      <div style="background:#fff8e1;border:1px solid #ffe082;border-radius:8px;padding:10px;font-size:12px;color:#f57c00;margin-bottom:14px">This will add to the customer's balance (manual billing for one-time customers).</div>
      <div><label class="lbl">Amount to Add (₹) *</label><input id="mb-amt" type="number" min="1" step="0.01" inputmode="decimal" style="margin-top:4px"></div>
      <p id="mb-err" style="font-size:12px;color:#e53935;display:none"></p>
    </div>`,
    footer:`<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button><button id="mb-save" style="padding:10px 20px;border-radius:20px;background:#f57c00;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:13px">Add to Balance</button>`,
  });
  $('#mb-save').onclick=async()=>{
    const amt=parseFloat($('#mb-amt').value||0); const err=$('#mb-err');
    if(amt<=0){ err.textContent='Enter valid amount'; err.style.display='block'; return; }
    try {
      await api('customers.manual_bill',{id,amount:amt});
      closeModal(); toast(`₹${amt.toLocaleString('en-IN')} added to ${name}'s balance`,'success');
      await loadSnapshot(); render();
    } catch(e){ err.textContent=e.message; err.style.display='block'; }
  };
};

// WhatsApp
window.sendWhatsApp=(phone,name,amount)=>{
  const clean=String(phone).replace(/\D/g,'');
  const intl=clean.startsWith('91')?clean:'91'+clean;
  const msg=`Hi ${name}, your internet bill of ${fmtINR(amount)} is due. Please pay at the earliest.\n- Global Networks`;
  window.open(`https://wa.me/${intl}?text=${encodeURIComponent(msg)}`,'_blank');
};

// ── Add/Edit Customer ─────────────────────────────────────────
function custForm(c={}) {
  const isRec = parseInt(c.is_recurring==null?1:c.is_recurring);
  // Predefined groups (from admin-managed list); falls back to legacy free-text values for backward compat
  const defined = (state.data?.groups||[]).map(g=>g.name);
  const legacy  = [...new Set((state.data?.customers||[]).map(x=>x.customer_group).filter(Boolean))]
                    .filter(n=>!defined.includes(n));
  const allGroups = [...defined, ...legacy].sort();
  const cur = c.customer_group||'';
  return `<div style="display:flex;flex-direction:column;gap:14px">
    <div><label class="lbl">Full Name *</label><input id="mf-name" type="text" value="${esc(c.name||'')}" placeholder="Customer name" style="margin-top:4px"></div>
    <div><label class="lbl">Phone *</label><input id="mf-phone" type="tel" value="${esc(c.phone||'')}" placeholder="Mobile" style="margin-top:4px"></div>
    <div><label class="lbl">Address / Area</label><input id="mf-addr" type="text" value="${esc(c.address||'')}" placeholder="Address or locality" style="margin-top:4px"></div>
    <div>
      <label class="lbl">Group</label>
      <select id="mf-group" style="margin-top:4px">
        <option value="">— None —</option>
        ${allGroups.map(g=>`<option value="${esc(g)}" ${g===cur?'selected':''}>${esc(g)}</option>`).join('')}
      </select>
      ${defined.length===0?`<p style="font-size:11px;color:#9e9e9e;margin-top:4px">No groups yet — admin can add them under <strong>Settings → Customer Groups</strong></p>`:`<p style="font-size:11px;color:#9e9e9e;margin-top:4px">Manage the list under <strong>Settings → Customer Groups</strong></p>`}
    </div>
    <div><label class="lbl">Google Maps Link</label><input id="mf-maps" type="url" value="${esc(c.maps_link||'')}" placeholder="https://maps.app.goo.gl/…" style="margin-top:4px"></div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      <div><label class="lbl">Package ₹/mo *</label><input id="mf-amt" type="number" min="1" step="0.01" inputmode="decimal" value="${c.package_amount||''}" placeholder="500" style="margin-top:4px" oninput="updateObHint()"></div>
      <div><label class="lbl">Opening Balance ₹</label><input id="mf-ob" type="number" min="0" step="0.01" inputmode="decimal" value="${parseFloat(c.opening_balance||0)||0}" placeholder="0" style="margin-top:4px" oninput="updateObHint()"></div>
    </div>
    <div id="mf-recur-section">
      <label class="lbl">Next Auto-Bill (Date &amp; Time, IST) *</label>
      <div style="display:flex;gap:6px;margin-top:4px">
        <input id="mf-nba-date" type="date" value="${esc(splitNextBill(c.next_bill_at).date || today())}" style="flex:1">
        <input id="mf-nba-time" type="time" value="${esc(splitNextBill(c.next_bill_at).time || '00:00')}" style="width:120px">
      </div>
      <p style="font-size:11px;color:#9e9e9e;margin-top:4px">Bill fires at this exact moment. After billing, advances by 1 month.</p>
    </div>
    <!-- Recurring toggle -->
    <div style="background:#f9f9f9;border:1px solid #eee;border-radius:10px;padding:14px">
      <div style="font-size:13px;font-weight:700;color:#1a1a2e;margin-bottom:10px">Billing Type</div>
      <label style="display:flex;align-items:center;gap:10px;cursor:pointer;margin-bottom:8px">
        <input type="radio" name="btype" value="1" ${isRec?'checked':''} style="width:16px;height:16px;accent-color:#e53935">
        <div>
          <div style="font-size:13px;font-weight:600;color:#1a1a2e">Recurring (Monthly)</div>
          <div style="font-size:11px;color:#9e9e9e">Package auto-added on the same day each month (based on join date)</div>
        </div>
      </label>
      <label style="display:flex;align-items:center;gap:10px;cursor:pointer">
        <input type="radio" name="btype" value="0" ${!isRec?'checked':''} style="width:16px;height:16px;accent-color:#e53935">
        <div>
          <div style="font-size:13px;font-weight:600;color:#1a1a2e">One-Time / Manual</div>
          <div style="font-size:11px;color:#9e9e9e">No auto-billing. Admin adds manually</div>
        </div>
      </label>
    </div>
    <div id="ob-hint" style="display:${parseFloat(c.opening_balance||0)>0?'block':'none'};background:#fff3e0;border:1px solid #ffe0b2;border-radius:8px;padding:10px;font-size:12px;color:#f57c00">
      First collection = Opening (${fmtINR(c.opening_balance||0)}) + Package (${fmtINR(c.package_amount||0)}) = <strong>${fmtINR((parseFloat(c.opening_balance||0)+parseFloat(c.package_amount||0)))}</strong>
    </div>
    <p id="mf-err" style="font-size:12px;color:#e53935;display:none"></p>
  </div>`;
}

window.updateObHint=()=>{
  const ob=parseFloat($('#mf-ob')?.value||0), amt=parseFloat($('#mf-amt')?.value||0);
  const h=$('#ob-hint'); if(!h)return;
  if(ob>0){ h.style.display='block'; h.innerHTML=`First collection = Opening (${fmtINR(ob)}) + Package (${fmtINR(amt)}) = <strong>${fmtINR(ob+amt)}</strong>`; }
  else h.style.display='none';
};

window.showAddCustomer=()=>{
  modal({title:'Add Customer', body:custForm(), footer:`<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button><button id="mf-save" style="padding:10px 20px;border-radius:20px;background:#e53935;color:#fff;border:none;font-weight:700;cursor:pointer">Add Customer</button>`});
  $('#mf-save').onclick=async()=>{
    const err=$('#mf-err');
    const btype=document.querySelector('input[name="btype"]:checked')?.value??'1';
    const name=$('#mf-name').value.trim(), phone=$('#mf-phone').value.trim(), amt=parseFloat($('#mf-amt').value||0);
    if(!name||!phone||amt<=0){ err.textContent='Name, phone and package amount required'; err.style.display='block'; return; }
    try {
      $('#mf-save').disabled=true; $('#mf-save').textContent='Saving…';
      const nbaD = $('#mf-nba-date')?.value||'', nbaT = $('#mf-nba-time')?.value||'00:00';
      const nba  = nbaD ? `${nbaD} ${nbaT}:00` : '';
      await api('customers.create',{name,phone,address:$('#mf-addr').value.trim(),customer_group:$('#mf-group').value.trim(),maps_link:$('#mf-maps').value.trim(),package_amount:amt,opening_balance:parseFloat($('#mf-ob').value||0),is_recurring:btype,next_bill_at:nba});
      closeModal(); toast('Customer added','success'); await loadSnapshot(); render();
    } catch(e){ err.textContent=e.message; err.style.display='block'; $('#mf-save').disabled=false; $('#mf-save').textContent='Add Customer'; }
  };
};

window.showEditCustomer=c=>{
  modal({title:'Edit Customer', body:custForm(c), footer:`<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button><button id="mf-save" style="padding:10px 20px;border-radius:20px;background:#e53935;color:#fff;border:none;font-weight:700;cursor:pointer">Save Changes</button>`});
  window.updateObHint();
  $('#mf-save').onclick=async()=>{
    const err=$('#mf-err');
    const btype=document.querySelector('input[name="btype"]:checked')?.value??'1';
    try {
      $('#mf-save').disabled=true; $('#mf-save').textContent='Saving…';
      const nbaD = $('#mf-nba-date')?.value||'', nbaT = $('#mf-nba-time')?.value||'00:00';
      const nba  = nbaD ? `${nbaD} ${nbaT}:00` : '';
      await api('customers.update',{id:c.id,name:$('#mf-name').value.trim(),phone:$('#mf-phone').value.trim(),address:$('#mf-addr').value.trim(),customer_group:$('#mf-group').value.trim(),maps_link:$('#mf-maps').value.trim(),package_amount:parseFloat($('#mf-amt').value||0),opening_balance:parseFloat($('#mf-ob').value||0),is_recurring:btype,next_bill_at:nba});
      closeModal(); toast('Updated','success'); await loadSnapshot(); render();
    } catch(e){ err.textContent=e.message; err.style.display='block'; $('#mf-save').disabled=false; $('#mf-save').textContent='Save Changes'; }
  };
};

// "Delete" = permanent purge (was previously a soft-disable; now use Disable button for that)
window.delCustomer=(id,name)=>confirmDialog(`PERMANENTLY delete "${name}"? All payment history will be erased. This can't be undone.\n\nTo just stop billing, use the Disable button instead.`,async()=>{
  try{ await api('customers.purge',{id}); toast('Permanently deleted'); await loadSnapshot(); render(); }catch(e){ toast(e.message,'error'); }
},'Delete Forever',true);

// Disable / re-enable a customer (recurring stops, hidden from list, restorable from Settings)
window.toggleCustomer = (id, name, isActive) => {
  const verb = isActive ? 'Disable' : 'Re-enable';
  const msg  = isActive
    ? `Disable "${name}"? Recurring billing will stop and they'll be hidden from the customer list. You can re-enable from Settings.`
    : `Re-enable "${name}"? They'll reappear in the customer list and recurring billing resumes.`;
  confirmDialog(msg, async () => {
    try {
      await api('customers.toggle', {id});
      toast(isActive ? 'Customer disabled' : 'Customer re-enabled', 'success');
      await loadSnapshot(); render();
      if (state.disabledCustomers) await loadDisabledCustomers();
    } catch(e) { toast(e.message,'error'); }
  }, verb, isActive);
};

window.copyCustomerInstall = async (id) => {
  const c = (state.data?.customers||[]).find(x=>x.id===id); if (!c) return;
  const text =
`Customer: ${c.name}
Phone: ${c.phone}
${c.address?'Address: '+c.address+'\n':''}MAC: ${c.mac_address||'—'}
dBm: ${c.db_power||'—'}
Router: ${c.router_name||'—'}
User ID: ${c.user_id_assigned||'—'}`;
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position='fixed'; ta.style.opacity='0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
    toast('Install details copied','success');
  } catch(e) { toast('Copy failed','error'); }
};

async function loadDisabledCustomers() {
  try {
    const r = await api('customers.disabled');
    state.disabledCustomers = r.customers || [];
    const el = $('#disabled-cust-list');
    if (el) { el.innerHTML = renderDisabledCustomers(); initIcons(el); }
  } catch(e) { toast(e.message,'error'); }
}

function renderDisabledCustomers() {
  const all = state.disabledCustomers || [];
  const q = (state.disabledQ||'').toLowerCase();
  const list = q
    ? all.filter(c => (c.name||'').toLowerCase().includes(q) || (c.phone||'').includes(q))
    : all;
  if (all.length === 0) {
    return `<div style="text-align:center;padding:20px;color:#bbb;font-size:13px">No disabled customers</div>`;
  }
  if (list.length === 0) {
    return `<div style="text-align:center;padding:20px;color:#bbb;font-size:13px">No matches</div>`;
  }
  return list.map(c => `
    <div style="display:flex;align-items:center;gap:10px;padding:10px;border:1px solid #f0f0f0;border-radius:10px;background:#fafbfc;margin-bottom:6px">
      <div style="width:32px;height:32px;border-radius:50%;background:#fff3e0;color:#f57c00;display:flex;align-items:center;justify-content:center;font-weight:700;flex-shrink:0">${esc((c.name||'?')[0].toUpperCase())}</div>
      <div style="flex:1;min-width:0">
        <div style="font-size:13px;font-weight:700;color:#1a1a2e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(c.name)}</div>
        <div style="font-size:11px;color:#9e9e9e">${esc(c.phone)}${c.customer_group?` · ${esc(c.customer_group)}`:''} · Bal ${fmtINR(c.balance||0)}</div>
      </div>
      <button onclick="toggleCustomer('${c.id}','${esc(c.name).replace(/'/g,"\\'")}',false)" style="padding:7px 12px;border-radius:18px;background:#2e7d32;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:11px;display:inline-flex;align-items:center;gap:4px;flex-shrink:0">${ic('user-check','w-3.5 h-3.5')} Re-enable</button>
    </div>`).join('');
}

// ── Admin Verify ──────────────────────────────────────────────
function adminVerify() {
  const pays=state.data?.pending_payments||[];
  const totalAmt=pays.reduce((s,p)=>s+parseFloat(p.amount||0),0);

  // Group pending payments by employee (collector)
  const byEmp={};
  pays.forEach(p=>{
    const k=p.collector_id;
    if(!byEmp[k]) byEmp[k]={name:p.collector_name,id:p.collector_id,items:[],total:0};
    byEmp[k].items.push(p);
    byEmp[k].total+=parseFloat(p.amount||0);
  });
  const groups=Object.values(byEmp).sort((a,b)=>b.total-a.total);

  if(pays.length===0){
    return `<div style="padding:14px">
      <h2 style="font-weight:800;font-size:16px;color:#1a1a2e;margin-bottom:12px">Pending Payments</h2>
      <div style="text-align:center;padding:60px;color:#bbb"><div style="font-size:40px;margin-bottom:12px">✅</div><p style="font-size:14px">All verified!</p></div>
    </div>`;
  }

  return `<div style="padding:12px">
    <!-- Summary header with global Verify All -->
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:12px 14px;margin-bottom:10px;display:flex;align-items:center;gap:10px">
      <div style="flex:1;min-width:0">
        <div style="font-size:11px;color:#9e9e9e;font-weight:600">PENDING</div>
        <div style="display:flex;align-items:baseline;gap:8px">
          <span style="font-size:20px;font-weight:800;color:#2e7d32">${fmtINR(totalAmt)}</span>
          <span style="font-size:12px;color:#9e9e9e">${pays.length} payment${pays.length!==1?'s':''} · ${groups.length} employee${groups.length!==1?'s':''}</span>
        </div>
      </div>
      <button onclick="verifyAllPending()" style="padding:9px 14px;border-radius:20px;background:#2e7d32;color:#fff;border:none;font-weight:700;font-size:12px;cursor:pointer;display:flex;align-items:center;gap:5px;flex-shrink:0">${ic('check-check','w-4 h-4')} Verify All</button>
    </div>

    ${groups.map(g=>`
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;margin-bottom:10px;overflow:hidden">
      <!-- Employee section header -->
      <div style="background:#f9f9fb;padding:9px 12px;display:flex;align-items:center;gap:8px;border-bottom:1px solid #f0f0f0">
        <div style="width:26px;height:26px;border-radius:50%;background:#e3f2fd;color:#1565c0;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:11px;flex-shrink:0">${esc((g.name||'?')[0].toUpperCase())}</div>
        <div style="flex:1;min-width:0">
          <div style="font-size:13px;font-weight:700;color:#1a1a2e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(g.name)}</div>
          <div style="font-size:10px;color:#9e9e9e">${g.items.length} payment${g.items.length!==1?'s':''}</div>
        </div>
        <div style="text-align:right">
          <div style="font-size:14px;font-weight:800;color:#2e7d32">${fmtINR(g.total)}</div>
        </div>
        <button onclick="verifyEmpPending('${g.id}','${esc(g.name).replace(/'/g,"\\'")}')" style="padding:5px 10px;border-radius:14px;background:#2e7d32;color:#fff;border:none;font-weight:700;font-size:10px;cursor:pointer;display:flex;align-items:center;gap:3px;flex-shrink:0">${ic('check','w-3 h-3')} All</button>
      </div>
      <!-- Compact rows -->
      ${g.items.map(p=>`
      <div style="display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid #f5f5f5;font-size:12px">
        <div style="flex:1;min-width:0">
          <div style="font-size:13px;font-weight:600;color:#1a1a2e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(p.customer_name)}</div>
          <div style="font-size:10px;color:#9e9e9e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${fmtDate(p.pay_date)} · ${esc(p.method||'cash')}${p.note?` · ${esc(p.note)}`:''}</div>
        </div>
        <div style="font-size:13px;font-weight:700;color:#2e7d32;flex-shrink:0;min-width:60px;text-align:right">${fmtINR(p.amount)}</div>
        <button onclick="doVerify('${p.id}','approve')" title="Approve" style="width:28px;height:28px;border-radius:50%;background:#e8f5e9;color:#2e7d32;border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0">${ic('check','w-3.5 h-3.5')}</button>
        <button onclick="doVerify('${p.id}','reject')" title="Reject" style="width:28px;height:28px;border-radius:50%;background:#fde8e8;color:#e53935;border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0">${ic('x','w-3.5 h-3.5')}</button>
      </div>`).join('')}
    </div>`).join('')}
  </div>`;
}

window.doVerify=(id,action)=>confirmDialog(action==='approve'?'Approve this payment?':'Reject this payment?',async()=>{
  try{ await api('payments.verify',{payment_id:id,action}); toast(action==='approve'?'Approved ✓':'Rejected','success'); await loadSnapshot(); render(); }
  catch(e){ toast(e.message,'error'); }
},action==='approve'?'Approve':'Reject',action==='reject');

window.verifyAllPending=()=>{
  const pays=state.data?.pending_payments||[];
  if(pays.length===0) return;
  const total=pays.reduce((s,p)=>s+parseFloat(p.amount||0),0);
  confirmDialog(`Approve all ${pays.length} pending payments (${fmtINR(total)})?`,async()=>{
    try{
      const res=await api('payments.verify_bulk',{payment_ids:pays.map(p=>p.id),action:'approve'});
      toast(`${res.count||0} approved ✓`,'success'); await loadSnapshot(); render();
    } catch(e){ toast(e.message,'error'); }
  },'Approve All',false);
};

window.verifyEmpPending=(empId,empName)=>{
  const pays=(state.data?.pending_payments||[]).filter(p=>p.collector_id===empId);
  if(pays.length===0) return;
  const total=pays.reduce((s,p)=>s+parseFloat(p.amount||0),0);
  confirmDialog(`Approve all ${pays.length} payments from ${empName} (${fmtINR(total)})?`,async()=>{
    try{
      const res=await api('payments.verify_bulk',{payment_ids:pays.map(p=>p.id),action:'approve'});
      toast(`${res.count||0} approved ✓`,'success'); await loadSnapshot(); render();
    } catch(e){ toast(e.message,'error'); }
  },'Approve',false);
};

// ── Admin Reminders ───────────────────────────────────────────
function adminReminders() {
  const rems=state.data?.reminders||[];
  const emps=state.data?.employees||[];
  const tod=state.data?.today||today();
  const pending = rems.filter(r=>r.verify_status==='pending');
  const approved = rems.filter(r=>r.verify_status!=='pending');
  const empOpts = emps.filter(e=>e.active).map(e=>`<option value="${e.id}">${esc(e.name)}</option>`).join('');

  const card = (r, isPending) => `
    <div style="background:#fff;border:1px solid ${isPending?'#fff3e0':r.remind_date<=tod?'#ffcdd2':'#f0f0f0'};border-radius:12px;padding:11px 12px;margin-bottom:8px;${isPending?'border-left:4px solid #f57c00':r.remind_date<=tod?'border-left:4px solid #e53935':''}">
      <div style="display:flex;align-items:flex-start;gap:10px">
        <div style="flex:1;min-width:0">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span style="font-weight:700;font-size:14px;color:#1a1a2e">${esc(r.customer_name)}</span>
            ${isPending?`<span style="background:#fff3e0;color:#f57c00;font-size:10px;font-weight:700;padding:1px 7px;border-radius:20px">Needs Verify</span>`:r.remind_date<=tod?`<span style="background:#fde8e8;color:#e53935;font-size:10px;font-weight:700;padding:1px 7px;border-radius:20px">DUE</span>`:''}
            <span style="background:${isPending?'#fff3e0':r.remind_date<=tod?'#fde8e8':'#e3f2fd'};color:${isPending?'#f57c00':r.remind_date<=tod?'#e53935':'#1565c0'};font-size:10px;font-weight:600;padding:1px 7px;border-radius:20px">${fmtDate(r.remind_date)}</span>
          </div>
          <a href="tel:${esc(r.customer_phone)}" style="font-size:12px;color:#1565c0">${esc(r.customer_phone)}</a>
          <div style="font-size:11px;color:#9e9e9e;margin-top:2px">Set by ${esc(r.employee_name)}${r.assignee_name && r.assignee_name!==r.employee_name?` · Assigned to <strong style="color:#1565c0">${esc(r.assignee_name)}</strong>`:r.assignee_name?` · ${esc(r.assignee_name)}`:''}${r.note?` · "${esc(r.note)}"`:''}</div>
          <div style="display:flex;align-items:center;gap:6px;margin-top:8px;flex-wrap:wrap">
            <select onchange="reassignReminder(${r.id}, this.value)" style="padding:5px 8px;border-radius:8px;font-size:11px;height:auto;width:auto;flex:0 1 auto">
              <option value="">— Reassign to —</option>
              ${emps.filter(e=>e.active).map(e=>`<option value="${e.id}" ${e.id===r.assigned_to?'selected':''}>${esc(e.name)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;flex-shrink:0">
          ${isPending?`
            <button onclick="verifyReminder(${r.id},'approve')" title="Approve" style="background:#e8f5e9;border:none;border-radius:50%;width:32px;height:32px;cursor:pointer;color:#2e7d32;display:flex;align-items:center;justify-content:center">${ic('check','w-4 h-4')}</button>
            <button onclick="verifyReminder(${r.id},'reject')" title="Reject" style="background:#fde8e8;border:none;border-radius:50%;width:32px;height:32px;cursor:pointer;color:#e53935;display:flex;align-items:center;justify-content:center">${ic('x','w-4 h-4')}</button>
          `:`
            <button onclick="sendWhatsApp('${esc(r.customer_phone)}','${esc(r.customer_name)}',0)" title="WhatsApp" style="background:#e8f5e9;border:none;border-radius:50%;width:32px;height:32px;cursor:pointer;color:#2e7d32;display:flex;align-items:center;justify-content:center">${ic('message-circle','w-4 h-4')}</button>
            <button onclick="markRemDone(${r.id})" title="Mark done" style="background:#f5f6fa;border:none;border-radius:50%;width:32px;height:32px;cursor:pointer;color:#9e9e9e;display:flex;align-items:center;justify-content:center">${ic('check','w-4 h-4')}</button>
          `}
        </div>
      </div>
    </div>`;

  return `<div style="padding:14px">
    ${pending.length>0?`
    <div style="background:#fff8e1;border:1px solid #ffe082;border-radius:10px;padding:9px 12px;margin-bottom:10px;display:flex;align-items:center;gap:8px;font-size:12px;color:#f57c00">
      ${ic('alert-circle','w-4 h-4')} ${pending.length} reminder${pending.length!==1?'s':''} need${pending.length===1?'s':''} your verification
    </div>
    <div style="font-size:11px;font-weight:700;color:#f57c00;text-transform:uppercase;letter-spacing:.04em;margin-bottom:8px">Awaiting Verify</div>
    ${pending.map(r=>card(r,true)).join('')}
    `:''}
    ${approved.length>0?`
      <div style="font-size:11px;font-weight:700;color:#9e9e9e;text-transform:uppercase;letter-spacing:.04em;margin:${pending.length>0?'14px 0 8px':'0 0 8px'}">Scheduled</div>
      ${approved.map(r=>card(r,false)).join('')}
    `:pending.length===0?`<div style="text-align:center;padding:60px;color:#bbb"><div style="font-size:40px;margin-bottom:12px">🔔</div><p style="font-size:14px">No reminders</p></div>`:''}
  </div>`;
}
window.markRemDone=async id=>{ try{ await api('reminders.done',{id}); await loadSnapshot(); render(); }catch(e){ toast(e.message,'error'); } };
window.verifyReminder = (id, action) => {
  const label = action==='approve' ? 'Approve' : 'Reject';
  confirmDialog(`${label} this reminder?`, async () => {
    try { await api('reminders.verify', {id, action}); toast(`${label}d ✓`,'success'); await loadSnapshot(); render(); }
    catch(e) { toast(e.message,'error'); }
  }, label, action==='reject');
};
window.reassignReminder = async (id, to) => {
  if (!to) return;
  try { await api('reminders.reassign', {id, assigned_to: to}); toast('Reassigned ✓','success'); await loadSnapshot(); render(); }
  catch(e) { toast(e.message,'error'); }
};

// ── Admin History ─────────────────────────────────────────────
function adminHistory() {
  const emps = state.data?.employees||[];
  const initialPays  = (state.data?.history||[]).slice(0,50);
  const initialTotal = initialPays.reduce((s,p)=>s+parseFloat(p.amount||0), 0);
  return `<div style="padding:14px">
    <h2 style="font-weight:800;font-size:16px;color:#1a1a2e;margin-bottom:12px">Payment History</h2>
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:14px;margin-bottom:12px">
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px">
        <div><label class="lbl">From</label><input type="date" id="hf-from" onchange="loadFilteredHistory()" style="margin-top:4px"></div>
        <div><label class="lbl">To</label><input type="date" id="hf-to" value="${today()}" onchange="loadFilteredHistory()" style="margin-top:4px"></div>
      </div>
      <div><label class="lbl">Employee</label>
        <select id="hf-emp" onchange="loadFilteredHistory()" style="margin-top:4px">
          <option value="">All Employees</option>
          ${emps.map(e=>`<option value="${e.id}">${esc(e.name)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div id="hf-total" style="background:#e8f5e9;border-radius:10px;padding:12px 14px;display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
      <span style="font-size:13px;color:#666">Total Collected (${initialPays.length} payment${initialPays.length!==1?'s':''})</span>
      <span style="font-size:18px;font-weight:800;color:#2e7d32">${fmtINR(initialTotal)}</span>
    </div>
    <div id="hf-list" style="space-y:8px">
      ${initialPays.map(p=>histRow(p)).join('')||`<div style="text-align:center;padding:32px;color:#bbb;font-size:13px">No payments yet</div>`}
    </div>
  </div>`;
}

function histRow(p) {
  return `<div style="background:#fff;border:1px solid #f0f0f0;border-radius:10px;padding:11px 13px;margin-bottom:7px;display:flex;align-items:center;gap:10px">
    <div style="width:36px;height:36px;border-radius:50%;background:#e8f5e9;display:flex;align-items:center;justify-content:center;flex-shrink:0">${ic('banknote','w-4 h-4 text-green-700')}</div>
    <div style="flex:1;min-width:0">
      <div style="font-size:13px;font-weight:600;color:#1a1a2e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(p.customer_name)}</div>
      <div style="font-size:11px;color:#9e9e9e">${fmtDate(p.pay_date)} · ${esc(p.collector_name||'')} · ${esc(p.method||'cash')}</div>
    </div>
    <span style="font-weight:700;color:#2e7d32;flex-shrink:0">${fmtINR(p.amount)}</span>
  </div>`;
}

window.loadFilteredHistory=async()=>{
  const from=$('#hf-from')?.value||'', to=$('#hf-to')?.value||today();
  const empId=$('#hf-emp')?.value||'';
  const list=$('#hf-list'), totalEl=$('#hf-total'); if(!list)return;
  list.innerHTML=`<div style="text-align:center;padding:20px;color:#bbb">${ic('loader','w-5 h-5 spin')} Loading…</div>`;
  try {
    const res=await api('payments.filtered',null,{from,to,emp_id:empId});
    const pays=res.payments||[];
    if(totalEl) totalEl.innerHTML=`<span style="font-size:13px;color:#666">Total (${pays.length} payments)</span><span style="font-size:18px;font-weight:800;color:#2e7d32">${fmtINR(res.total||0)}</span>`;
    list.innerHTML=pays.map(p=>histRow(p)).join('')||`<div style="text-align:center;padding:32px;color:#bbb;font-size:13px">No results</div>`;
    initIcons(list);
  } catch(e){ list.innerHTML=`<div style="text-align:center;padding:20px;color:#e53935;font-size:13px">${esc(e.message)}</div>`; }
};

// ── Admin Employees ───────────────────────────────────────────
function adminEmployees() {
  const emps=state.data?.employees||[];
  return `<div style="padding:14px">
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:14px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
        <span style="font-weight:700;font-size:14px;color:#1a1a2e">Employees</span>
        <button onclick="showAddEmp()" style="padding:7px 16px;border-radius:20px;background:#e53935;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:12px">+ Add</button>
      </div>
      ${emps.length===0?`<div style="text-align:center;padding:20px;color:#bbb;font-size:13px">No employees yet</div>`:
        emps.map(e=>`<div style="display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid #f9f9f9;opacity:${!e.active?.5:1}">
          <div style="width:36px;height:36px;border-radius:50%;background:#e3f2fd;color:#1565c0;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px;flex-shrink:0">${esc((e.name||'?')[0].toUpperCase())}</div>
          <div style="flex:1;min-width:0">
            <div style="font-size:13px;font-weight:600;color:#1a1a2e">${esc(e.name)}</div>
            <div style="font-size:11px;color:#9e9e9e">@${esc(e.username)}${e.phone?` · ${esc(e.phone)}`:''}</div>
          </div>
          <div style="display:flex;gap:6px">
            <button onclick="showResetPw('${e.id}','${esc(e.name)}')" style="padding:5px 10px;border-radius:16px;border:1.5px solid #e0e0e0;background:#fff;font-size:11px;font-weight:600;cursor:pointer;color:#666">${ic('key','w-3.5 h-3.5')}</button>
            <button onclick="toggleEmp('${e.id}','${esc(e.name)}',${e.active})" style="padding:5px 10px;border-radius:16px;border:1.5px solid ${e.active?'#f57c00':'#e0e0e0'};background:#fff;font-size:11px;font-weight:600;cursor:pointer;color:${e.active?'#f57c00':'#9e9e9e'}">${e.active?'Disable':'Enable'}</button>
          </div>
        </div>`).join('')}
    </div>
  </div>`;
}

// ── Attendance helpers ─────────────────────────────────────────
function ymNow() { const d=new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0'); }
function shiftYM(ym, delta) {
  const [y,m]=ym.split('-').map(Number);
  const d=new Date(y, m-1+delta, 1);
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0');
}
function ymLabel(ym) {
  const [y,m]=ym.split('-').map(Number);
  return new Date(y, m-1, 1).toLocaleDateString('en-IN',{month:'long',year:'numeric'});
}
function attCell(dateStr, row, today, isClickable) {
  const dn = parseInt(dateStr.slice(8,10));
  const isFuture = dateStr > today;
  const isToday = dateStr === today;
  let label='', bg='#fafafa', color='#bbb', border='#f0f0f0';
  if (row) {
    if (row.status==='present')      { label='P'; bg='#e8f5e9'; color='#2e7d32'; border='#c8e6c9'; }
    else if (row.status==='absent')  { label='A'; bg='#fde8e8'; color='#e53935'; border='#ffcdd2'; }
    else if (row.status==='holiday') { label='H'; bg='#e3f2fd'; color='#1565c0'; border='#bbdefb'; }
    else if (row.status==='pending'){ label='⏳'; bg='#fff3e0'; color='#f57c00'; border='#ffe0b2'; }
  } else if (!isFuture) {
    label='A'; bg='#fef5f5'; color='#e53935'; border='#fadcdc';
  }
  if (isFuture) { label=''; bg='#fff'; color='#ccc'; border='#f5f5f5'; }
  const todayRing = isToday ? 'box-shadow:0 0 0 2px #1565c0 inset;' : '';
  const cursor = (isClickable && !isFuture) ? 'cursor:pointer;' : '';
  const click = (isClickable && !isFuture) ? `onclick="markAttendance('${dateStr}', '${row?.punch_time||''}')"` : '';
  return `<div ${click} style="aspect-ratio:1;border:1px solid ${border};border-radius:8px;background:${bg};color:${color};display:flex;flex-direction:column;align-items:center;justify-content:center;${todayRing}${cursor}font-weight:600">
    <div style="font-size:11px;opacity:.65">${dn}</div>
    <div style="font-size:14px;font-weight:800;line-height:1">${label}</div>
    ${row?.punch_time?`<div style="font-size:9px;color:#666;margin-top:2px">${esc(row.punch_time)}</div>`:''}
  </div>`;
}
function attCalendarGrid(ym, daysData, todayStr, isClickable) {
  const [y,m]=ym.split('-').map(Number);
  const first=new Date(y, m-1, 1);
  const lastDay=new Date(y, m, 0).getDate();
  const startDow=first.getDay();
  const dayMap={};
  (daysData||[]).forEach(d=>{ dayMap[(d.date+'').slice(0,10)] = d; });
  let cells='';
  const dn = ['Su','Mo','Tu','We','Th','Fr','Sa'];
  cells += dn.map(n=>`<div style="text-align:center;font-size:10px;font-weight:700;color:#9e9e9e;padding:4px 0">${n}</div>`).join('');
  for (let i=0; i<startDow; i++) cells += '<div></div>';
  for (let d=1; d<=lastDay; d++) {
    const ds=`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    cells += attCell(ds, dayMap[ds], todayStr, isClickable);
  }
  return `<div style="display:grid;grid-template-columns:repeat(7,1fr);gap:5px">${cells}</div>`;
}
function attLegend() {
  return `<div style="display:flex;flex-wrap:wrap;gap:10px;font-size:11px;color:#666;margin-top:10px">
    <span style="display:inline-flex;align-items:center;gap:4px"><span style="width:14px;height:14px;border-radius:4px;background:#e8f5e9;border:1px solid #c8e6c9;color:#2e7d32;display:inline-flex;align-items:center;justify-content:center;font-weight:800;font-size:9px">P</span> Present</span>
    <span style="display:inline-flex;align-items:center;gap:4px"><span style="width:14px;height:14px;border-radius:4px;background:#fde8e8;border:1px solid #ffcdd2;color:#e53935;display:inline-flex;align-items:center;justify-content:center;font-weight:800;font-size:9px">A</span> Absent</span>
    <span style="display:inline-flex;align-items:center;gap:4px"><span style="width:14px;height:14px;border-radius:4px;background:#e3f2fd;border:1px solid #bbdefb;color:#1565c0;display:inline-flex;align-items:center;justify-content:center;font-weight:800;font-size:9px">H</span> Holiday</span>
    <span style="display:inline-flex;align-items:center;gap:4px"><span style="width:14px;height:14px;border-radius:4px;background:#fff3e0;border:1px solid #ffe0b2;color:#f57c00;display:inline-flex;align-items:center;justify-content:center;font-weight:800;font-size:9px">⏳</span> Pending verify</span>
  </div>`;
}

// ── Admin Attendance ──────────────────────────────────────────
function adminAttendance() {
  const emps=(state.data?.employees||[]).filter(e=>e.active);
  if (!state.attEmpId && emps.length>0) state.attEmpId = emps[0].id;
  if (!state.attMonth) state.attMonth = ymNow();
  const empId  = state.attEmpId;
  const ym     = state.attMonth;
  const cached = state.attCache?.[empId+'|'+ym];

  return `<div style="padding:14px;display:grid;grid-template-columns:minmax(0,1fr);gap:12px;max-width:920px;margin:0 auto">
    <!-- Employee chips -->
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:10px 12px;display:flex;align-items:center;gap:8px;overflow-x:auto;scrollbar-width:none">
      ${emps.length===0?`<div style="color:#bbb;font-size:13px;padding:6px">No active employees</div>`:emps.map(e=>{
        const sel = e.id===empId;
        return `<button onclick="setAttEmp('${e.id}')" style="flex-shrink:0;padding:7px 14px;border-radius:20px;border:1.5px solid ${sel?'#e53935':'#e0e0e0'};background:${sel?'#fde8e8':'#fff'};color:${sel?'#e53935':'#666'};font-size:12px;font-weight:700;cursor:pointer">${esc(e.name)}</button>`;
      }).join('')}
    </div>

    <!-- Month nav + actions -->
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:12px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <button onclick="shiftAttMonth(-1)" style="width:36px;height:36px;border-radius:50%;border:1px solid #e0e0e0;background:#fff;cursor:pointer;color:#666;display:flex;align-items:center;justify-content:center">${ic('chevron-left','w-4 h-4')}</button>
      <div style="flex:1;text-align:center;font-weight:800;font-size:15px;color:#1a1a2e">${ymLabel(ym)}</div>
      <button onclick="shiftAttMonth(1)" style="width:36px;height:36px;border-radius:50%;border:1px solid #e0e0e0;background:#fff;cursor:pointer;color:#666;display:flex;align-items:center;justify-content:center">${ic('chevron-right','w-4 h-4')}</button>
      <button onclick="markHolidayAll()" style="padding:7px 12px;border-radius:20px;border:1.5px solid #1565c0;background:#fff;color:#1565c0;font-weight:700;font-size:11px;cursor:pointer;display:inline-flex;align-items:center;gap:5px">${ic('calendar-plus','w-3.5 h-3.5')} Mark Holiday (all)</button>
    </div>

    <!-- Stats + Calendar -->
    <div id="att-cal" style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:14px">
      ${cached ? renderAdminCalBody(empId, ym, cached) : `<div style="text-align:center;padding:40px;color:#bbb">${ic('loader','w-5 h-5 spin')} Loading…</div>`}
    </div>
  </div>`;
}

function renderAdminCalBody(empId, ym, data) {
  const days = data.days||[];
  const today = data.today;
  const stats = days.reduce((a,d)=>{ a[d.status]=(a[d.status]||0)+1; return a; },{});
  return `
    <div style="display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap">
      <div style="flex:1;min-width:90px;background:#e8f5e9;border:1px solid #c8e6c9;border-radius:10px;padding:9px 12px"><div style="font-size:10px;font-weight:700;color:#2e7d32">PRESENT</div><div style="font-size:18px;font-weight:800;color:#2e7d32">${stats.present||0}</div></div>
      <div style="flex:1;min-width:90px;background:#fde8e8;border:1px solid #ffcdd2;border-radius:10px;padding:9px 12px"><div style="font-size:10px;font-weight:700;color:#e53935">ABSENT</div><div style="font-size:18px;font-weight:800;color:#e53935">${stats.absent||0}</div></div>
      <div style="flex:1;min-width:90px;background:#e3f2fd;border:1px solid #bbdefb;border-radius:10px;padding:9px 12px"><div style="font-size:10px;font-weight:700;color:#1565c0">HOLIDAY</div><div style="font-size:18px;font-weight:800;color:#1565c0">${stats.holiday||0}</div></div>
      <div style="flex:1;min-width:90px;background:#fff3e0;border:1px solid #ffe0b2;border-radius:10px;padding:9px 12px"><div style="font-size:10px;font-weight:700;color:#f57c00">PENDING</div><div style="font-size:18px;font-weight:800;color:#f57c00">${stats.pending||0}</div></div>
    </div>
    ${attCalendarGrid(ym, days, today, true)}
    ${attLegend()}
    <div style="font-size:11px;color:#9e9e9e;margin-top:8px;text-align:center">Tap any day to mark Present / Absent / Holiday</div>
  `;
}

window.setAttEmp = (id) => { state.attEmpId = id; render(); loadAdminAttendance(); };
window.shiftAttMonth = (delta) => { state.attMonth = shiftYM(state.attMonth||ymNow(), delta); render(); loadAdminAttendance(); };
async function loadAdminAttendance() {
  const empId = state.attEmpId, ym = state.attMonth;
  if (!empId) return;
  try {
    const r = await api('attendance.month', null, {user_id: empId, ym});
    state.attCache = state.attCache || {};
    state.attCache[empId+'|'+ym] = r;
    const host = $('#att-cal'); if (host) { host.innerHTML = renderAdminCalBody(empId, ym, r); initIcons(host); }
  } catch(e) { toast(e.message,'error'); }
}

window.markAttendance = (dateStr, existingPunchTime) => {
  const empId = state.attEmpId; if (!empId) return;
  const cached = state.attCache?.[empId+'|'+state.attMonth];
  const cur = (cached?.days||[]).find(d=>(d.date+'').slice(0,10)===dateStr);
  const punchedAt = existingPunchTime || (cur?.punch_in ? new Date(cur.punch_in.replace(' ','T')).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'}) : '');
  const dispDate = new Date(dateStr).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'});
  modal({
    title: `Mark — ${dispDate}`,
    body: `<div style="display:flex;flex-direction:column;gap:10px">
      ${punchedAt?`<div style="background:#fff3e0;border:1px solid #ffe0b2;border-radius:8px;padding:10px;font-size:12px;color:#f57c00">Employee punched in at <strong>${punchedAt}</strong></div>`:''}
      <button id="mk-p" style="padding:12px;border-radius:10px;background:#e8f5e9;color:#2e7d32;border:1.5px solid #c8e6c9;font-weight:800;cursor:pointer;font-size:13px;display:flex;align-items:center;justify-content:center;gap:6px">${ic('check','w-4 h-4')} Mark Present</button>
      <button id="mk-a" style="padding:12px;border-radius:10px;background:#fde8e8;color:#e53935;border:1.5px solid #ffcdd2;font-weight:800;cursor:pointer;font-size:13px;display:flex;align-items:center;justify-content:center;gap:6px">${ic('x','w-4 h-4')} Mark Absent</button>
      <button id="mk-h" style="padding:12px;border-radius:10px;background:#e3f2fd;color:#1565c0;border:1.5px solid #bbdefb;font-weight:800;cursor:pointer;font-size:13px;display:flex;align-items:center;justify-content:center;gap:6px">${ic('calendar','w-4 h-4')} Mark Holiday</button>
    </div>`,
    footer: `<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button>`
  });
  const go = async (status) => {
    try {
      await api('attendance.mark', {user_id: empId, date: dateStr, status, punch_time: punchedAt});
      closeModal(); toast('Saved','success');
      delete state.attCache[empId+'|'+state.attMonth];
      await loadSnapshot(); await loadAdminAttendance();
    } catch(e) { toast(e.message,'error'); }
  };
  $('#mk-p').onclick = ()=>go('present');
  $('#mk-a').onclick = ()=>go('absent');
  $('#mk-h').onclick = ()=>go('holiday');
};

window.markHolidayAll = () => {
  modal({
    title: 'Mark Holiday for All Employees',
    body: `<div style="display:flex;flex-direction:column;gap:12px">
      <div><label class="lbl">Date *</label><input id="mha-date" type="date" value="${today()}" style="margin-top:4px"></div>
      <div><label class="lbl">Note</label><input id="mha-note" type="text" placeholder="e.g. Republic Day" style="margin-top:4px"></div>
    </div>`,
    footer: `<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button>
             <button id="mha-save" style="padding:9px 18px;border-radius:8px;background:#1565c0;color:#fff;border:none;font-weight:700;cursor:pointer">Mark Holiday</button>`
  });
  $('#mha-save').onclick = async () => {
    const date = $('#mha-date').value, note = $('#mha-note').value.trim();
    if (!date) return;
    try {
      const r = await api('attendance.mark_holiday_all', {date, note});
      closeModal(); toast(`Holiday marked for ${r.count||0} employees`,'success');
      state.attCache = {};
      await loadSnapshot(); await loadAdminAttendance();
    } catch(e) { toast(e.message,'error'); }
  };
};

// ── Admin Payroll & Ledger ────────────────────────────────────
function adminPayroll() {
  const users = [...(state.data?.employees||[])];
  if (!state.payrollUserId && users.length>0) state.payrollUserId = users[0].id;
  const userId = state.payrollUserId;
  const u = users.find(x=>x.id===userId);
  const cached = state.payrollCache?.[userId];

  return `<div style="padding:14px;max-width:980px;margin:0 auto">
    <p style="font-size:13px;color:#9e9e9e;margin-bottom:12px">Maintain credit / debit records for each team member — salaries, advances, bonuses.</p>
    <div style="display:grid;grid-template-columns:1fr;gap:12px">

      <!-- Team selector -->
      <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:10px 12px">
        <div style="font-size:10px;font-weight:700;color:#9e9e9e;letter-spacing:.05em;margin-bottom:8px">TEAM MEMBERS</div>
        <div style="display:flex;gap:8px;overflow-x:auto;scrollbar-width:none;padding-bottom:2px">
          ${users.length===0?`<div style="color:#bbb;font-size:13px;padding:8px">No employees</div>`:users.map(e=>{
            const sel = e.id===userId;
            const ini = (e.name||'?')[0].toUpperCase();
            return `<button onclick="setPayrollUser('${e.id}')" style="flex-shrink:0;display:flex;align-items:center;gap:8px;padding:8px 12px;border-radius:12px;border:1.5px solid ${sel?'#2e7d32':'#e0e0e0'};background:${sel?'#e8f5e9':'#fff'};cursor:pointer;text-align:left">
              <div style="width:28px;height:28px;border-radius:8px;background:${sel?'#2e7d32':'#e3f2fd'};color:${sel?'#fff':'#1565c0'};display:flex;align-items:center;justify-content:center;font-weight:800;font-size:11px">${ini}</div>
              <div><div style="font-size:13px;font-weight:700;color:#1a1a2e">${esc(e.name)}</div><div style="font-size:10px;color:#9e9e9e;text-transform:uppercase">${esc(e.role||'EMPLOYEE')}</div></div>
            </button>`;
          }).join('')}
        </div>
      </div>

      ${u?`
      <!-- Header card -->
      <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:14px;display:flex;align-items:center;gap:12px">
        <div style="width:46px;height:46px;border-radius:10px;background:#e3f2fd;color:#1565c0;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:16px;flex-shrink:0">${(u.name||'?')[0].toUpperCase()}</div>
        <div style="flex:1;min-width:0">
          <div style="font-size:16px;font-weight:800;color:#1a1a2e">${esc(u.name)}</div>
          <div style="font-size:11px;color:#9e9e9e;text-transform:uppercase">${esc(u.role||'EMPLOYEE')}${u.username?` · @${esc(u.username)}`:''}</div>
        </div>
        <button onclick="showLedgerAdd()" style="padding:9px 14px;border-radius:20px;background:#2e7d32;color:#fff;border:none;font-weight:700;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:5px">${ic('plus','w-4 h-4')} Add entry</button>
      </div>

      <!-- Ledger body (loaded async) -->
      <div id="ledger-body">
        ${cached ? renderLedgerBody(cached) : `<div style="text-align:center;padding:40px;color:#bbb">${ic('loader','w-5 h-5 spin')} Loading…</div>`}
      </div>
      `:''}
    </div>
  </div>`;
}

function renderLedgerBody(data) {
  const credit = parseFloat(data.credit||0), debit = parseFloat(data.debit||0);
  const bal = credit - debit;
  const balLabel = bal>=0 ? 'CR' : 'DR';
  return `
    <!-- Totals strip -->
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;border-radius:12px;overflow:hidden;border:1px solid #f0f0f0">
      <div style="background:#e8f5e9;color:#2e7d32;padding:14px;text-align:center"><div style="font-size:10px;font-weight:700">CREDIT (₹)</div><div style="font-size:20px;font-weight:800;margin-top:2px">${Number(credit).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2})}</div></div>
      <div style="background:#fde8e8;color:#e53935;padding:14px;text-align:center"><div style="font-size:10px;font-weight:700">DEBIT (₹)</div><div style="font-size:20px;font-weight:800;margin-top:2px">${Number(debit).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2})}</div></div>
      <div style="background:${bal>=0?'#e8f5e9':'#fde8e8'};color:${bal>=0?'#2e7d32':'#e53935'};padding:14px;text-align:center"><div style="font-size:10px;font-weight:700">BALANCE (${balLabel})</div><div style="font-size:20px;font-weight:800;margin-top:2px">${Number(Math.abs(bal)).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2})}</div></div>
    </div>
    <!-- Entries -->
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;margin-top:12px;overflow:hidden">
      <div style="display:grid;grid-template-columns:90px 1fr 100px 100px 36px;gap:8px;padding:10px 12px;background:#f9f9fb;font-size:10px;font-weight:700;color:#9e9e9e;letter-spacing:.04em;border-bottom:1px solid #f0f0f0">
        <span>DATE</span><span>NOTE</span><span style="text-align:right;color:#2e7d32">CREDIT</span><span style="text-align:right;color:#e53935">DEBIT</span><span></span>
      </div>
      ${(data.entries||[]).length===0?`<div style="text-align:center;padding:40px;color:#bbb;font-size:13px">No entries yet. Click "Add entry" to start.</div>`:
      (data.entries||[]).map(en=>`
      <div style="display:grid;grid-template-columns:90px 1fr 100px 100px 36px;gap:8px;padding:10px 12px;border-bottom:1px solid #f5f5f5;align-items:center;font-size:13px">
        <span style="font-size:12px;color:#666">${fmtDate(en.entry_date)}</span>
        <span style="color:#1a1a2e;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(en.note||'—')}</span>
        <span style="text-align:right;font-weight:700;color:#2e7d32">${en.type==='credit'?fmtINR(en.amount):'—'}</span>
        <span style="text-align:right;font-weight:700;color:#e53935">${en.type==='debit'?fmtINR(en.amount):'—'}</span>
        <button onclick="delLedger(${en.id})" title="Delete" style="background:none;border:none;cursor:pointer;color:#bbb;display:flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:50%">${ic('trash-2','w-3.5 h-3.5')}</button>
      </div>`).join('')}
    </div>
  `;
}

window.setPayrollUser = (id) => { state.payrollUserId = id; render(); loadLedger(); };
async function loadLedger() {
  const uid = state.payrollUserId; if (!uid) return;
  try {
    const r = await api('ledger.list', null, {user_id: uid});
    state.payrollCache = state.payrollCache || {};
    state.payrollCache[uid] = r;
    const el = $('#ledger-body'); if (el) { el.innerHTML = renderLedgerBody(r); initIcons(el); }
  } catch(e) { toast(e.message,'error'); }
}

window.showLedgerAdd = () => {
  const uid = state.payrollUserId; if (!uid) return;
  const u = (state.data?.employees||[]).find(x=>x.id===uid);
  let entryType = 'credit';
  modal({
    title: `Add ledger entry · ${u?u.name:''}`,
    body: `<div style="display:flex;flex-direction:column;gap:12px">
      <div><label class="lbl">Date *</label><input id="le-date" type="date" value="${today()}" style="margin-top:4px"></div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
        <button id="le-cr" type="button" style="padding:14px;border-radius:10px;border:2px solid #2e7d32;background:#e8f5e9;color:#2e7d32;font-weight:800;cursor:pointer;text-align:center">
          <div style="font-size:14px">CREDIT</div><div style="font-size:11px;font-weight:500;margin-top:2px;opacity:.8">earned / paid to them</div>
        </button>
        <button id="le-db" type="button" style="padding:14px;border-radius:10px;border:1.5px solid #e0e0e0;background:#fff;color:#666;font-weight:800;cursor:pointer;text-align:center">
          <div style="font-size:14px">DEBIT</div><div style="font-size:11px;font-weight:500;margin-top:2px;opacity:.8">advance / deduction</div>
        </button>
      </div>
      <div><label class="lbl">Amount (₹) *</label><input id="le-amt" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="e.g. 7500" style="margin-top:4px"></div>
      <div><label class="lbl">Note (optional)</label><input id="le-note" type="text" placeholder="e.g. Salary May 2026 / advance / bonus" style="margin-top:4px"></div>
      <p id="le-err" style="font-size:12px;color:#e53935;display:none"></p>
    </div>`,
    footer: `<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button>
             <button id="le-save" style="padding:10px 22px;border-radius:8px;background:#2e7d32;color:#fff;border:none;font-weight:700;cursor:pointer">Save entry</button>`
  });
  const setType = (t) => {
    entryType = t;
    const cr=$('#le-cr'), db=$('#le-db');
    cr.style.borderColor = t==='credit'?'#2e7d32':'#e0e0e0';
    cr.style.background  = t==='credit'?'#e8f5e9':'#fff';
    cr.style.color       = t==='credit'?'#2e7d32':'#666';
    cr.style.borderWidth = t==='credit'?'2px':'1.5px';
    db.style.borderColor = t==='debit'?'#e53935':'#e0e0e0';
    db.style.background  = t==='debit'?'#fde8e8':'#fff';
    db.style.color       = t==='debit'?'#e53935':'#666';
    db.style.borderWidth = t==='debit'?'2px':'1.5px';
    $('#le-save').style.background = t==='credit'?'#2e7d32':'#e53935';
  };
  $('#le-cr').onclick = ()=>setType('credit');
  $('#le-db').onclick = ()=>setType('debit');
  $('#le-save').onclick = async () => {
    const err=$('#le-err');
    const amt = parseFloat($('#le-amt').value||0);
    if (!(amt>0)) { err.textContent='Enter a valid amount'; err.style.display='block'; return; }
    try {
      $('#le-save').disabled=true;
      await api('ledger.add', {user_id: uid, entry_date: $('#le-date').value, type: entryType, amount: amt, note: $('#le-note').value.trim()});
      closeModal(); toast('Entry saved','success');
      delete state.payrollCache[uid];
      await loadLedger();
    } catch(e) { err.textContent=e.message; err.style.display='block'; $('#le-save').disabled=false; }
  };
};

window.delLedger = (id) => confirmDialog('Delete this entry?', async () => {
  try {
    await api('ledger.delete', {id});
    toast('Deleted');
    const uid = state.payrollUserId;
    if (uid) delete state.payrollCache[uid];
    await loadLedger();
  } catch(e) { toast(e.message,'error'); }
}, 'Delete', true);

// ── Admin Settings ────────────────────────────────────────────
function adminSettings() {
  const groups = state.data?.groups||[];
  const usage = {};
  (state.data?.customers||[]).forEach(c=>{ if(c.customer_group){ usage[c.customer_group]=(usage[c.customer_group]||0)+1; } });
  const bizName = state.data?.business_name || 'ISP Billing';
  const br = state.data?.branding || {};
  return `<div style="padding:14px;max-width:680px;margin:0 auto">
    <!-- PDF / Bill Header -->
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:14px;margin-bottom:12px">
      <div style="font-weight:700;font-size:14px;color:#1a1a2e;margin-bottom:4px">PDF / Bill Header</div>
      <div style="font-size:11px;color:#9e9e9e;margin-bottom:14px">Logo + business info shown on every customer PDF statement.</div>

      <!-- Logo -->
      <div style="display:flex;align-items:center;gap:14px;margin-bottom:14px">
        <div id="bh-logo-preview" style="width:78px;height:78px;border:1.5px dashed #e0e0e0;border-radius:10px;background:#fafafa;display:flex;align-items:center;justify-content:center;flex-shrink:0;overflow:hidden">
          ${br.business_logo
            ? `<img src="${esc(br.business_logo)}" style="max-width:100%;max-height:100%;object-fit:contain">`
            : `<div style="text-align:center;color:#bbb;font-size:10px">No logo</div>`}
        </div>
        <div style="flex:1;min-width:0">
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <label for="bh-logo-input" style="padding:8px 14px;border-radius:20px;background:#1565c0;color:#fff;font-weight:700;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:6px">${ic('upload','w-3.5 h-3.5')} Upload Logo</label>
            <input id="bh-logo-input" type="file" accept="image/jpeg,image/png,image/webp" style="display:none" onchange="onLogoPicked(this)">
            ${br.business_logo?`<button onclick="removeLogo()" type="button" style="padding:8px 14px;border-radius:20px;background:#fff;color:#e53935;border:1.5px solid #e53935;font-weight:700;font-size:12px;cursor:pointer">Remove</button>`:''}
          </div>
          <div style="font-size:10px;color:#9e9e9e;margin-top:6px">JPEG, PNG, or WEBP. Auto-resized to a 400×400 square.</div>
        </div>
      </div>

      <!-- Business info form -->
      <form id="bh-form" style="display:flex;flex-direction:column;gap:10px">
        <div>
          <label class="lbl">Business Name *</label>
          <input id="bh-name" type="text" value="${esc(bizName)}" maxlength="200" placeholder="e.g. Global Networks" style="margin-top:4px">
        </div>
        <div>
          <label class="lbl">Address</label>
          <textarea id="bh-addr" rows="2" maxlength="500" placeholder="Shop address — multiple lines OK" style="margin-top:4px">${esc(br.business_address||'')}</textarea>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div>
            <label class="lbl">Phone</label>
            <input id="bh-phone" type="tel" value="${esc(br.business_phone||'')}" maxlength="60" placeholder="e.g. 8050678121" style="margin-top:4px">
          </div>
          <div>
            <label class="lbl">Email</label>
            <input id="bh-email" type="email" value="${esc(br.business_email||'')}" maxlength="120" placeholder="e.g. you@domain.com" style="margin-top:4px">
          </div>
        </div>
        <div>
          <label class="lbl">TIN / GST</label>
          <input id="bh-tin" type="text" value="${esc(br.business_tin||'')}" maxlength="60" placeholder="Optional" style="margin-top:4px">
        </div>
        <button type="submit" style="margin-top:4px;padding:10px;border-radius:20px;background:#e53935;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:13px">Save Bill Header</button>
      </form>
    </div>

    <!-- Customer Groups -->
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:14px;margin-bottom:12px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
        <div>
          <div style="font-weight:700;font-size:14px;color:#1a1a2e">Customer Groups</div>
          <div style="font-size:11px;color:#9e9e9e;margin-top:2px">Predefined list shown in Add/Edit Customer & filters</div>
        </div>
        <span style="background:#e3f2fd;color:#1565c0;font-size:11px;font-weight:700;padding:3px 10px;border-radius:20px">${groups.length}</span>
      </div>
      <form id="grp-form" style="display:flex;gap:8px;margin-bottom:12px">
        <input id="grp-name" type="text" placeholder="e.g. Sector 5, Zone A" style="flex:1" maxlength="100">
        <button type="submit" style="padding:0 16px;border-radius:20px;background:#e53935;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:13px;white-space:nowrap">+ Add</button>
      </form>
      ${groups.length===0?`<div style="text-align:center;padding:20px;color:#bbb;font-size:13px">No groups yet. Add one above.</div>`:`
      <div style="display:flex;flex-direction:column;gap:6px">
        ${groups.map(g=>`
        <div style="display:flex;align-items:center;gap:8px;padding:9px 12px;border:1px solid #f0f0f0;border-radius:10px;background:#fafbfc">
          <div style="width:28px;height:28px;border-radius:8px;background:#e3f2fd;color:#1565c0;display:flex;align-items:center;justify-content:center;flex-shrink:0">${ic('tag','w-4 h-4')}</div>
          <div style="flex:1;min-width:0">
            <div style="font-size:13px;font-weight:600;color:#1a1a2e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(g.name)}</div>
            <div style="font-size:10px;color:#9e9e9e">${usage[g.name]||0} customer${(usage[g.name]||0)!==1?'s':''}</div>
          </div>
          <button onclick="renameGroup(${g.id},'${esc(g.name).replace(/'/g,"\\'")}')" title="Rename" style="width:30px;height:30px;border-radius:50%;background:#fff;border:1px solid #e0e0e0;cursor:pointer;color:#1565c0;display:flex;align-items:center;justify-content:center">${ic('pencil','w-3.5 h-3.5')}</button>
          <button onclick="delGroup(${g.id},'${esc(g.name).replace(/'/g,"\\'")}',${usage[g.name]||0})" title="Delete" style="width:30px;height:30px;border-radius:50%;background:#fff;border:1px solid #ffcdd2;cursor:pointer;color:#e53935;display:flex;align-items:center;justify-content:center">${ic('trash-2','w-3.5 h-3.5')}</button>
        </div>`).join('')}
      </div>`}
    </div>

    <!-- Disabled Customers (collapsible) -->
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;margin-bottom:12px;overflow:hidden">
      <button onclick="toggleDisabled()" style="width:100%;display:flex;align-items:center;justify-content:space-between;padding:14px;background:none;border:none;cursor:pointer;text-align:left">
        <div>
          <div style="font-weight:700;font-size:14px;color:#1a1a2e">Disabled Customers</div>
          <div style="font-size:11px;color:#9e9e9e;margin-top:2px">Stopped recurring · hidden from main list. Tap to ${state.showDisabled?'hide':'view'}.</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px">
          <span style="background:#fff3e0;color:#f57c00;font-size:11px;font-weight:700;padding:3px 10px;border-radius:20px">${(state.disabledCustomers||[]).length}</span>
          ${ic(state.showDisabled?'chevron-up':'chevron-down','w-4 h-4 text-gray-500')}
        </div>
      </button>
      ${state.showDisabled?`
      <div style="padding:0 14px 14px;border-top:1px solid #f5f5f5">
        <div style="display:flex;gap:8px;margin:12px 0">
          <div style="flex:1;position:relative">
            <span style="position:absolute;left:10px;top:50%;transform:translateY(-50%);color:#bbb">${ic('search','w-4 h-4')}</span>
            <input id="dc-q" type="search" placeholder="Search by name or phone…" oninput="filterDisabled()" value="${esc(state.disabledQ||'')}" style="padding-left:32px;border-radius:20px;background:#f5f6fa;border-color:#f0f0f0;height:36px">
          </div>
          <button onclick="loadDisabledCustomers()" title="Refresh" style="width:36px;height:36px;border-radius:50%;background:#fff;border:1px solid #e0e0e0;cursor:pointer;color:#666;display:flex;align-items:center;justify-content:center;flex-shrink:0">${ic('refresh-cw','w-4 h-4')}</button>
        </div>
        <div id="disabled-cust-list">${state.disabledCustomers ? renderDisabledCustomers() : `<div style="text-align:center;padding:20px;color:#bbb;font-size:13px">${ic('loader','w-4 h-4 spin')} Loading…</div>`}</div>
      </div>`:''}
    </div>

    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:14px;margin-bottom:12px">
      <div style="font-weight:700;font-size:14px;color:#1a1a2e;margin-bottom:12px">Change Password</div>
      <div style="display:flex;flex-direction:column;gap:10px">
        <div><label class="lbl">Current Password</label><input id="cp-old" type="password" style="margin-top:4px"></div>
        <div><label class="lbl">New Password</label><input id="cp-new" type="password" style="margin-top:4px"></div>
        <p id="cp-err" style="font-size:12px;color:#e53935;display:none"></p>
        <p id="cp-ok" style="font-size:12px;color:#2e7d32;display:none">Password changed!</p>
        <button id="cp-save" style="padding:10px;border-radius:20px;background:#e53935;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:13px">Update</button>
      </div>
    </div>
    <button onclick="confirmLogout()" style="width:100%;padding:12px;border-radius:20px;border:1.5px solid #e53935;background:#fff;color:#e53935;font-weight:700;cursor:pointer;font-size:14px;display:flex;align-items:center;justify-content:center;gap:8px">${ic('log-out','w-4 h-4')} Sign Out</button>
  </div>`;
}

window.addGroup = async (name) => {
  if (!name) return;
  try { await api('groups.add', {name}); toast('Group added','success'); await loadSnapshot(); render(); }
  catch(e) { toast(e.message,'error'); }
};
window.renameGroup = (id, oldName) => {
  modal({
    title: 'Rename Group',
    body: `<div><label class="lbl">Group name</label><input id="grn-name" type="text" value="${esc(oldName)}" maxlength="100" style="margin-top:4px"></div>`,
    footer: `<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button>
             <button id="grn-save" style="padding:9px 18px;border-radius:8px;background:#1565c0;color:#fff;border:none;font-weight:700;cursor:pointer">Save</button>`
  });
  $('#grn-save').onclick = async () => {
    const name = $('#grn-name').value.trim();
    if (!name) return;
    try { await api('groups.rename', {id, name}); closeModal(); toast('Renamed','success'); await loadSnapshot(); render(); }
    catch(e) { toast(e.message,'error'); }
  };
};
window.delGroup = (id, name, count) => {
  const msg = count>0
    ? `Delete "${name}"? ${count} customer${count!==1?'s':''} will be ungrouped.`
    : `Delete "${name}"?`;
  confirmDialog(msg, async () => {
    try { await api('groups.delete', {id}); toast('Deleted'); await loadSnapshot(); render(); }
    catch(e) { toast(e.message,'error'); }
  }, 'Delete', true);
};

document.addEventListener('click',e=>{
  if(e.target.id==='cp-save'){
    api('change_password',{old_password:$('#cp-old')?.value,new_password:$('#cp-new')?.value})
      .then(()=>{const ok=$('#cp-ok');if(ok)ok.style.display='block';const er=$('#cp-err');if(er)er.style.display='none';if($('#cp-old'))$('#cp-old').value='';if($('#cp-new'))$('#cp-new').value='';})
      .catch(er=>{const el=$('#cp-err');if(el){el.textContent=er.message;el.style.display='block';}});
  }
});

// Settings forms (delegated, survives re-renders)
document.addEventListener('submit', e => {
  if (e.target.id === 'grp-form') {
    e.preventDefault();
    const inp = $('#grp-name');
    const name = (inp?.value||'').trim();
    if (name) { window.addGroup(name); if (inp) inp.value=''; }
    return;
  }
  if (e.target.id === 'bh-form') {
    e.preventDefault();
    const payload = {
      business_name:    ($('#bh-name')?.value||'').trim(),
      business_address: ($('#bh-addr')?.value||'').trim(),
      business_phone:   ($('#bh-phone')?.value||'').trim(),
      business_email:   ($('#bh-email')?.value||'').trim(),
      business_tin:     ($('#bh-tin')?.value||'').trim(),
    };
    if (!payload.business_name) { toast('Business name cannot be empty','error'); return; }
    api('settings.update', payload)
      .then(async () => { toast('Bill header updated','success'); await loadSnapshot(); render(); })
      .catch(er => toast(er.message,'error'));
    return;
  }
});

// ── Logo upload (client-side resize → 400px JPEG → base64) ────────
window.onLogoPicked = async (inputEl) => {
  const file = inputEl?.files?.[0];
  inputEl.value = ''; // reset so picking the same file again still fires
  if (!file) return;
  if (!/^image\/(jpeg|jpg|png|webp)$/i.test(file.type)) { toast('Use JPEG, PNG or WEBP','error'); return; }
  if (file.size > 6 * 1024 * 1024)                       { toast('File too large (max 6 MB)','error'); return; }
  try {
    const dataUrl = await resizeImageToSquare(file, 400, 0.85);
    await api('settings.update', {business_logo: dataUrl});
    toast('Logo uploaded','success');
    await loadSnapshot(); render();
  } catch (e) { toast(e.message || 'Could not upload logo','error'); }
};
window.removeLogo = () => confirmDialog('Remove the current logo from your PDF header?', async () => {
  try { await api('settings.update', {business_logo: ''}); toast('Logo removed'); await loadSnapshot(); render(); }
  catch (e) { toast(e.message,'error'); }
}, 'Remove', true);

function resizeImageToSquare(file, size=400, quality=0.85) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = size; canvas.height = size;
        const ctx = canvas.getContext('2d');
        // White background so transparent PNGs print cleanly on white PDF
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, size, size);
        // "Contain" fit — preserve aspect ratio, center in the square
        const ratio = Math.min(size / img.width, size / img.height);
        const w = img.width * ratio, h = img.height * ratio;
        ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
        URL.revokeObjectURL(url);
        // JPEG keeps base64 size small (~30-50KB). MEDIUMTEXT in DB handles plenty.
        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch (e) { reject(e); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read image')); };
    img.src = url;
  });
}

window.toggleDisabled = () => {
  state.showDisabled = !state.showDisabled;
  if (state.showDisabled && !state.disabledCustomers) loadDisabledCustomers();
  render();
};
window.filterDisabled = () => {
  state.disabledQ = $('#dc-q')?.value || '';
  const el = $('#disabled-cust-list');
  if (el) { el.innerHTML = renderDisabledCustomers(); initIcons(el); }
};

window.showAddEmp=()=>{
  modal({title:'Add Employee', body:`<div style="display:flex;flex-direction:column;gap:12px">
    <div><label class="lbl">Full Name *</label><input id="ef-name" type="text" placeholder="Employee name" style="margin-top:4px" autocomplete="off"></div>
    <div>
      <label class="lbl">Username *</label>
      <input id="ef-user" type="text" placeholder="login username (globally unique)" style="margin-top:4px" autocomplete="off">
      <p id="ef-user-msg" style="font-size:11px;color:#9e9e9e;margin-top:4px">Letters, digits and underscore only. Will be checked as you type.</p>
    </div>
    <div><label class="lbl">Password *</label><input id="ef-pw" type="password" placeholder="Password" style="margin-top:4px" autocomplete="new-password"></div>
    <div><label class="lbl">Phone</label><input id="ef-phone" type="tel" placeholder="Mobile" style="margin-top:4px" autocomplete="off"></div>
    <p id="ef-err" style="font-size:12px;color:#e53935;display:none"></p></div>`,
  footer:`<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button><button id="ef-save" style="padding:9px 20px;border-radius:20px;background:#e53935;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:13px">Add</button>`});

  // Live username availability check (debounced) with one-click suggestion
  let _checkTimer = null;
  let _lastChecked = '';
  const checkUsername = async () => {
    const inp = $('#ef-user'), msg = $('#ef-user-msg');
    if (!inp || !msg) return;
    const v = inp.value.trim();
    if (!v) { msg.textContent='Letters, digits and underscore only. Will be checked as you type.'; msg.style.color='#9e9e9e'; return; }
    if (v === _lastChecked) return;
    _lastChecked = v;
    msg.textContent='Checking…'; msg.style.color='#9e9e9e';
    try {
      const r = await api('users.check_username', null, {username: v});
      if (inp.value.trim() !== v) return; // user typed more in the meantime
      if (r.taken) {
        msg.innerHTML = `Already taken — try <a href="#" id="ef-use-sug" style="color:#1565c0;font-weight:700;text-decoration:underline">${esc(r.suggestion)}</a>?`;
        msg.style.color='#e53935';
        const sug = $('#ef-use-sug');
        if (sug) sug.onclick = (e) => { e.preventDefault(); inp.value = r.suggestion; checkUsername(); };
      } else {
        msg.textContent = '✓ Available'; msg.style.color = '#2e7d32';
      }
    } catch (e) {
      msg.textContent = e.message || 'Could not check username'; msg.style.color = '#e53935';
    }
  };
  $('#ef-user').oninput = () => {
    clearTimeout(_checkTimer);
    _checkTimer = setTimeout(checkUsername, 350);
  };

  $('#ef-save').onclick = async () => {
    const err = $('#ef-err');
    err.style.display = 'none';
    const name = $('#ef-name').value.trim();
    const user = $('#ef-user').value.trim();
    const pw   = $('#ef-pw').value;
    const phone= $('#ef-phone').value.trim();
    if (!name || !user || !pw) { err.textContent='Name, username and password required'; err.style.display='block'; return; }
    $('#ef-save').disabled = true; $('#ef-save').textContent = 'Saving…';
    try {
      const r = await api('users.create', {name, username:user, password:pw, phone});
      // Server returns ok=true even on username clash — but with username_taken=true + suggestion
      if (r && r.username_taken) {
        const sug = r.suggestion || '';
        err.innerHTML = `Username <strong>${esc(user)}</strong> is taken — try <a href="#" id="ef-err-sug" style="color:#1565c0;font-weight:700;text-decoration:underline">${esc(sug)}</a>?`;
        err.style.display = 'block';
        const a = $('#ef-err-sug');
        if (a) a.onclick = (e) => {
          e.preventDefault();
          $('#ef-user').value = sug;
          err.style.display = 'none';
          checkUsername();
          $('#ef-user').focus();
        };
        $('#ef-save').disabled = false; $('#ef-save').textContent = 'Add';
        return;
      }
      closeModal();
      toast('Employee added', 'success');
      await loadSnapshot();
      render();
    } catch (e) {
      err.textContent = e.message;
      err.style.display = 'block';
      $('#ef-save').disabled = false;
      $('#ef-save').textContent = 'Add';
    }
  };
};

window.showResetPw=(id,name)=>{
  modal({title:`Reset Password — ${name}`, body:`<div><label class="lbl">New Password</label><input id="rp-pw" type="password" style="margin-top:4px"><p id="rp-err" style="font-size:12px;color:#e53935;margin-top:6px;display:none"></p></div>`,
  footer:`<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button><button id="rp-save" style="padding:9px 20px;border-radius:20px;background:#e53935;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:13px">Reset</button>`});
  $('#rp-save').onclick=async()=>{
    try{ await api('users.reset_password',{id,password:$('#rp-pw').value}); closeModal(); toast('Password reset','success'); }
    catch(e){ const er=$('#rp-err'); if(er){er.textContent=e.message;er.style.display='block';} }
  };
};
window.toggleEmp=(id,name,active)=>confirmDialog(`${active?'Disable':'Enable'} ${name}?`,async()=>{
  try{ await api('users.toggle',{id}); toast(`${active?'Disabled':'Enabled'} ${name}`,'info'); await loadSnapshot(); render(); }catch(e){ toast(e.message,'error'); }
},active?'Disable':'Enable',active);

// ════════════════════════════════════════════════════════════
// EMPLOYEE
// ════════════════════════════════════════════════════════════
function renderEmployee() {
  const d=state.data;
  const pendingCnt = d.my_pending?.length || 0;
  const instCnt    = (d.my_installations||[]).filter(i=>i.status==='booked').length;
  const navTitle = ({collect:'Collect Payments',installations:'New Connections',attendance:'Attendance',pending:'Submitted',reminders:'Reminders',profile:'Profile'})[state.view]||'ISP Billing';

  $('#root').innerHTML=`
  <div style="display:flex;flex-direction:column;height:100dvh;background:#f5f6fa">
    <div style="background:#fff;border-bottom:1px solid #f0f0f0;display:flex;align-items:center;gap:10px;padding:0 12px;height:52px;flex-shrink:0">
      <button onclick="openSidebar()" style="background:none;border:none;cursor:pointer;padding:6px;color:#1a1a2e">${ic('menu','w-6 h-6')}</button>
      <div style="height:32px;width:32px;border-radius:10px;background:#e53935;display:flex;align-items:center;justify-content:center;flex-shrink:0">${ic('wifi','w-4 h-4 text-white')}</div>
      <div style="flex:1;min-width:0">
        <div style="font-weight:800;font-size:15px;color:#1a1a2e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(navTitle)}</div>
        <div style="font-size:10px;color:#9e9e9e;font-weight:600">${esc(state.me?.name?.split(' ')[0]||'')}</div>
      </div>
    </div>
    <main style="flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding-bottom:env(safe-area-inset-bottom)" id="main-content">${empView()}</main>
  </div>`;
  initIcons($('#root'));
  const punchedToday = !!d.today_attendance?.punch_in;
  state._navs = [
    {id:'collect',       icon:'banknote',     label:'Collect Payments'},
    {id:'installations', icon:'wrench',       label:'New Connections', badge:instCnt},
    {id:'attendance',    icon:'calendar-check',label:'Attendance', badge:punchedToday?0:0},
    {id:'pending',       icon:'clock',        label:'Submitted',       badge:pendingCnt},
    {id:'reminders',     icon:'bell',         label:'Reminders'},
    {id:'profile',       icon:'user-circle',  label:'Profile'},
  ];
}

function empView() {
  switch(state.view) {
    case 'collect':       return empCollect();
    case 'installations': return empInstallations();
    case 'attendance':    return empAttendance();
    case 'pending':       return empPending();
    case 'reminders':     return empReminders();
    case 'profile':       return empProfile();
    default:              return empCollect();
  }
}

function empCollect() {
  const custs=state.data?.customers||[];
  const d=state.data;
  const tod=d?.today||today();
  const myPending=d?.my_pending||[];
  // Today's submitted = sum of pending payments with pay_date == today (waiting admin verify)
  const todayPays  = myPending.filter(p=>p.pay_date===tod);
  const todayAmt   = todayPays.reduce((s,p)=>s+parseFloat(p.amount||0),0);
  const todayCount = todayPays.length;

  let filtered=custs;
  if(state.groupFilter.length>0) filtered=filtered.filter(c=>state.groupFilter.includes(c.customer_group||''));
  if(state.badgeFilter.length>0) filtered=filtered.filter(c=>customerBadges(c).some(b=>state.badgeFilter.includes(b)));

  return `<div>
    <!-- Today's submitted — waiting admin verify -->
    <div style="background:#fff;border-bottom:1px solid #f0f0f0;padding:12px 16px">
      <div style="font-size:11px;color:#9e9e9e;font-weight:600;margin-bottom:2px">SUBMITTED TODAY (waiting verify)</div>
      <div style="display:flex;align-items:baseline;gap:10px">
        <span style="font-size:24px;font-weight:800;color:#1565c0">${fmtINR(todayAmt)}</span>
        <span style="font-size:12px;color:#9e9e9e">${todayCount} payment${todayCount!==1?'s':''}</span>
      </div>
      <div style="font-size:11px;color:#9e9e9e;margin-top:2px">${filtered.length} customer${filtered.length!==1?'s':''} awaiting collection</div>
    </div>
    <!-- Search + filter -->
    <div style="background:#fff;border-bottom:1px solid #f0f0f0;padding:10px 12px;display:flex;align-items:center;gap:8px">
      <div style="flex:1;position:relative">
        <span style="position:absolute;left:10px;top:50%;transform:translateY(-50%);color:#bbb">${ic('search','w-4 h-4')}</span>
        <input id="ec-q" type="search" placeholder="Search name or phone…" style="padding-left:32px;border-radius:20px;background:#f5f6fa;border-color:#f0f0f0;height:38px" oninput="empFilter()">
      </div>
      <button onclick="showFilterSheet({statusFilter:false})" style="height:38px;width:38px;border-radius:50%;border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;background:${state.groupFilter.length>0||state.badgeFilter.length>0?'#fde8e8':'#f5f6fa'};color:${state.groupFilter.length>0||state.badgeFilter.length>0?'#e53935':'#9e9e9e'}">${ic('sliders-horizontal','w-4 h-4')}</button>
    </div>
    <!-- List -->
    <div id="ec-list" style="background:#fff;margin:12px;border-radius:12px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.08)">
      ${filtered.length===0
        ?`<div style="text-align:center;padding:60px;color:#bbb"><div style="font-size:40px;margin-bottom:12px">🎉</div><p style="font-size:14px;font-weight:600">All done for today!</p></div>`
        :filtered.map(c=>empRow(c)).join('')}
    </div>
  </div>`;
}

function empRow(c) {
  const bal=parseFloat(c.display_balance||c.balance||0);
  const pkg=parseFloat(c.package_amount||0);
  const ob=parseFloat(c.opening_balance||0);
  const notBilled=!c.last_billed_on||c.last_billed_on!==currentYM();
  const isRec=parseInt(c.is_recurring||1);
  const showBreakdown=ob>0||(isRec&&notBilled&&pkg>0);
  const badges = customerBadges(c);
  return `<div onclick="showCollect('${c.id}','${esc(c.name)}',${bal})" style="display:flex;align-items:center;gap:12px;padding:13px 16px;border-bottom:1px solid #f5f5f5;cursor:pointer" onmouseover="this.style.background='#fafafa'" onmouseout="this.style.background=''">
    <div style="width:38px;height:38px;border-radius:50%;background:#fde8e8;color:#e53935;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:14px;flex-shrink:0">${esc((c.name||'?')[0].toUpperCase())}</div>
    <div style="flex:1;min-width:0">
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
        <span style="font-weight:600;font-size:14px;color:#1a1a2e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%">${esc(c.name)}</span>
        ${badgeChips(badges, {only:['today']})}
      </div>
      <div style="font-size:11px;color:#9e9e9e;margin-top:1px">
        ${showBreakdown?
          (ob>0&&isRec&&notBilled?`Opening ₹${ob.toLocaleString('en-IN')} + Pkg ₹${pkg.toLocaleString('en-IN')}`:
           ob>0?`Opening ₹${ob.toLocaleString('en-IN')}`:
           isRec&&notBilled?`Package ₹${pkg.toLocaleString('en-IN')}/mo`:'')
          :'Monthly package'}${c.customer_group?` · ${esc(c.customer_group)}`:''}
      </div>
    </div>
    <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
      <div style="text-align:right;min-width:64px">
        <div style="font-size:15px;font-weight:700;color:${bal>0?'#e53935':'#9e9e9e'}">${bal<=0?'₹0':fmtINR(bal)}</div>
        <div style="font-size:10px;color:#9e9e9e">${bal>0?'Collect':'Settled'}</div>
      </div>
      <button onclick="event.stopPropagation();showReminder('${c.id}','${esc(c.name).replace(/'/g,"\\'")}')" title="Set reminder" style="height:32px;width:32px;border-radius:50%;background:#fff3e0;color:#f57c00;border:none;cursor:pointer;display:flex;align-items:center;justify-content:center">${ic('bell','w-3.5 h-3.5')}</button>
      ${c.maps_link?`<a href="${esc(c.maps_link)}" target="_blank" onclick="event.stopPropagation()" style="height:32px;width:32px;border-radius:50%;background:#e8f5e9;color:#2e7d32;display:flex;align-items:center;justify-content:center">${ic('navigation','w-3.5 h-3.5')}</a>`:''}
      <a href="tel:${esc(c.phone)}" onclick="event.stopPropagation()" style="height:32px;width:32px;border-radius:50%;background:#e3f2fd;color:#1565c0;display:flex;align-items:center;justify-content:center">${ic('phone-call','w-3.5 h-3.5')}</a>
    </div>
  </div>`;
}

window.empFilter=()=>{
  const q=($('#ec-q')?.value||'').toLowerCase(); const el=$('#ec-list'); if(!el)return;
  let f=state.data?.customers||[];
  if(state.groupFilter.length>0) f=f.filter(c=>state.groupFilter.includes(c.customer_group||''));
  if(state.badgeFilter.length>0) f=f.filter(c=>customerBadges(c).some(b=>state.badgeFilter.includes(b)));
  if(q) f=f.filter(c=>c.name.toLowerCase().includes(q)||c.phone.includes(q));
  el.innerHTML=f.length===0?`<div style="text-align:center;padding:32px;color:#bbb;font-size:13px">No results</div>`:f.map(c=>empRow(c)).join('');
  initIcons(el);
};

window.showCollect=(cid,cname,balance)=>{
  const c = (state.data?.customers||[]).find(x=>x.id===cid) || {};
  const hasInstall = c.mac_address || c.db_power || c.router_name || c.user_id_assigned;
  const badges = customerBadges(c);
  modal({
    title:`Collect — ${cname}`,
    body:`<div style="display:flex;flex-direction:column;gap:14px">
      ${badges.length?`<div style="display:flex;gap:6px;flex-wrap:wrap">${badgeChips(badges,{size:'md'})}</div>`:''}
      <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 14px;border-radius:10px;background:#fde8e8">
        <span style="font-size:13px;color:#666">Outstanding Balance</span>
        <span style="font-size:24px;font-weight:800;color:#e53935">${fmtINR(balance)}</span>
      </div>
      ${hasInstall?`
      <div style="background:#f5f8fb;border:1px solid #d6e4f0;border-radius:10px;padding:10px 12px">
        <div style="font-size:10px;font-weight:700;color:#1565c0;text-transform:uppercase;letter-spacing:.04em;margin-bottom:6px">Installation Details</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 10px;font-size:11px;color:#444">
          <div><strong style="color:#1a1a2e">MAC:</strong> ${esc(c.mac_address||'—')}</div>
          <div><strong style="color:#1a1a2e">dBm:</strong> ${esc(c.db_power||'—')}</div>
          <div><strong style="color:#1a1a2e">Router:</strong> ${esc(c.router_name||'—')}</div>
          <div><strong style="color:#1a1a2e">User ID:</strong> ${esc(c.user_id_assigned||'—')}</div>
        </div>
      </div>`:''}
      <div><label class="lbl">Amount to Collect (₹) *</label><input id="cl-amt" type="number" min="1" step="0.01" inputmode="decimal" value="${balance}" style="margin-top:4px">
        <p style="font-size:11px;color:#9e9e9e;margin-top:4px">Partial or advance — any amount</p>
      </div>
      <div><label class="lbl">Method</label>
        <select id="cl-method" style="margin-top:4px"><option value="cash">Cash</option><option value="upi">UPI</option><option value="other">Other</option></select>
      </div>
      <div><label class="lbl">Note (optional)</label><input id="cl-note" type="text" placeholder="Optional note…" style="margin-top:4px"></div>
      <div style="background:#e3f2fd;border-radius:8px;padding:10px;font-size:12px;color:#1565c0">Payment goes to admin for verification.</div>
      <p id="cl-err" style="font-size:12px;color:#e53935;display:none"></p>
    </div>`,
    footer:`<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button><button id="cl-save" style="padding:10px 20px;border-radius:20px;background:#e53935;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:13px">Submit Collection</button>`,
  });
  $('#cl-save').onclick=async()=>{
    const amt=parseFloat($('#cl-amt').value||0); const err=$('#cl-err');
    if(amt<=0){ err.textContent='Enter valid amount'; err.style.display='block'; return; }
    try {
      $('#cl-save').disabled=true; $('#cl-save').textContent='Submitting…';
      await api('payments.submit',{customer_id:cid,amount:amt,method:$('#cl-method').value,note:$('#cl-note').value.trim()});
      closeModal(); toast('Submitted for admin approval','success'); await loadSnapshot(); render();
    } catch(e){ err.textContent=e.message; err.style.display='block'; $('#cl-save').disabled=false; $('#cl-save').textContent='Submit Collection'; }
  };
};

window.showReminder=(cid,cname)=>{
  const tom=new Date(); tom.setDate(tom.getDate()+1);
  modal({
    title:`Reminder — ${cname}`,
    body:`<div style="display:flex;flex-direction:column;gap:12px">
      <div><label class="lbl">Remind Date *</label><input id="rm-date" type="date" min="${today()}" value="${tom.toISOString().split('T')[0]}" style="margin-top:4px"></div>
      <div><label class="lbl">Note</label><input id="rm-note" type="text" placeholder="e.g. Will pay after 5pm" style="margin-top:4px"></div>
      <p id="rm-err" style="font-size:12px;color:#e53935;display:none"></p>
    </div>`,
    footer:`<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button><button id="rm-save" style="padding:9px 18px;border-radius:20px;background:#f57c00;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:13px">Set Reminder</button>`,
  });
  $('#rm-save').onclick=async()=>{
    const d=$('#rm-date').value; const err=$('#rm-err');
    if(!d){ err.textContent='Select date'; err.style.display='block'; return; }
    try {
      $('#rm-save').disabled=true; $('#rm-save').textContent='Setting…';
      await api('reminders.set',{customer_id:cid,remind_date:d,note:$('#rm-note').value.trim()});
      closeModal(); toast('Reminder set','success'); await loadSnapshot(); render();
    } catch(e){ err.textContent=e.message; err.style.display='block'; $('#rm-save').disabled=false; $('#rm-save').textContent='Set Reminder'; }
  };
};

function empPending() {
  const pays=state.data?.my_pending||[];
  return `<div style="padding:14px">
    <h2 style="font-weight:800;font-size:16px;color:#1a1a2e;margin-bottom:4px">Submitted</h2>
    <p style="font-size:12px;color:#9e9e9e;margin-bottom:12px">Awaiting admin approval</p>
    ${pays.length===0?`<div style="text-align:center;padding:60px;color:#bbb"><div style="font-size:40px;margin-bottom:12px">📬</div><p style="font-size:14px">Nothing pending</p></div>`:
    pays.map(p=>`<div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:13px;margin-bottom:8px;display:flex;align-items:center;gap:10px">
      <div style="width:36px;height:36px;border-radius:50%;background:#fff3e0;display:flex;align-items:center;justify-content:center;flex-shrink:0">${ic('clock','w-4 h-4 text-orange-500')}</div>
      <div style="flex:1;min-width:0">
        <div style="font-size:14px;font-weight:600;color:#1a1a2e">${esc(p.customer_name)}</div>
        <div style="font-size:11px;color:#9e9e9e">${fmtDate(p.pay_date)} · ${esc(p.method||'cash')}${p.note?` · ${esc(p.note)}`:''}</div>
      </div>
      <div style="text-align:right;flex-shrink:0">
        <div style="font-weight:800;color:#2e7d32">${fmtINR(p.amount)}</div>
        <span style="background:#fff3e0;color:#f57c00;font-size:10px;font-weight:700;padding:2px 7px;border-radius:20px">Pending</span>
      </div>
    </div>`).join('')}
  </div>`;
}

function empReminders() {
  const rems=state.data?.my_reminders||[];
  const tod=state.data?.today||today();
  const pending  = rems.filter(r=>r.verify_status==='pending');
  const due      = rems.filter(r=>r.verify_status==='approved' && r.remind_date<=tod);
  const upcoming = rems.filter(r=>r.verify_status==='approved' && r.remind_date>tod);

  const card = (r) => {
    const isPending = r.verify_status==='pending';
    const isDue = !isPending && r.remind_date<=tod;
    return `<div style="background:#fff;border:1px solid ${isPending?'#ffe082':isDue?'#ffcdd2':'#f0f0f0'};border-radius:12px;padding:11px 12px;margin-bottom:8px;${isPending?'border-left:4px solid #f57c00':isDue?'border-left:4px solid #e53935':''}">
      <div style="display:flex;align-items:center;gap:10px">
        <div style="flex:1;min-width:0">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span style="font-weight:700;font-size:14px;color:#1a1a2e">${esc(r.customer_name)}</span>
            ${isPending?`<span style="background:#fff3e0;color:#f57c00;font-size:10px;font-weight:700;padding:1px 7px;border-radius:20px">Awaiting Admin</span>`:isDue?`<span style="background:#fde8e8;color:#e53935;font-size:10px;font-weight:700;padding:1px 7px;border-radius:20px">DUE</span>`:''}
          </div>
          <div style="display:flex;align-items:center;gap:6px;margin-top:2px;flex-wrap:wrap">
            <a href="tel:${esc(r.customer_phone)}" style="font-size:12px;color:#1565c0">${esc(r.customer_phone)}</a>
            ${r.note?`<span style="color:#ccc">·</span><span style="font-size:11px;color:#9e9e9e">${esc(r.note)}</span>`:''}
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
          <span style="background:${isPending?'#fff3e0':isDue?'#fde8e8':'#e3f2fd'};color:${isPending?'#f57c00':isDue?'#e53935':'#1565c0'};font-size:11px;font-weight:600;padding:3px 9px;border-radius:20px">${fmtDate(r.remind_date)}</span>
          ${r.customer_maps_link?`<a href="${esc(r.customer_maps_link)}" target="_blank" style="width:32px;height:32px;border-radius:50%;background:#e8f5e9;color:#2e7d32;display:flex;align-items:center;justify-content:center">${ic('navigation','w-3.5 h-3.5')}</a>`:''}
          ${!isPending?`<button onclick="showCollect('${r.customer_id}','${esc(r.customer_name).replace(/'/g,"\\'")}',${parseFloat(r.balance||0)})" style="padding:6px 12px;border-radius:20px;background:#e53935;color:#fff;border:none;font-size:12px;font-weight:700;cursor:pointer">Collect</button>`:''}
        </div>
      </div>
    </div>`;
  };

  if (rems.length === 0) {
    return `<div style="padding:14px"><div style="text-align:center;padding:60px;color:#bbb"><div style="font-size:40px;margin-bottom:12px">🔔</div><p style="font-size:14px">No reminders</p></div></div>`;
  }
  return `<div style="padding:14px">
    ${due.length>0?`<div style="font-size:11px;font-weight:700;color:#e53935;text-transform:uppercase;letter-spacing:.04em;margin-bottom:8px">Due Today</div>${due.map(card).join('')}`:''}
    ${pending.length>0?`<div style="font-size:11px;font-weight:700;color:#f57c00;text-transform:uppercase;letter-spacing:.04em;margin:${due.length>0?'14px 0 8px':'0 0 8px'}">Awaiting Admin Verify</div>${pending.map(card).join('')}`:''}
    ${upcoming.length>0?`<div style="font-size:11px;font-weight:700;color:#9e9e9e;text-transform:uppercase;letter-spacing:.04em;margin:${(due.length||pending.length)>0?'14px 0 8px':'0 0 8px'}">Upcoming</div>${upcoming.map(card).join('')}`:''}
  </div>`;
}

// ── Employee Attendance ───────────────────────────────────────
function empAttendance() {
  if (!state.empAttMonth) state.empAttMonth = ymNow();
  const ym = state.empAttMonth;
  const cached = state.empAttCache?.[ym];
  const tod = state.data?.today_attendance;
  const punchedIn = !!tod?.punch_in;
  const punchTime = punchedIn ? new Date((tod.punch_in+'').replace(' ','T')).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'}) : '';
  const status = tod?.status || (punchedIn ? 'pending' : '');
  const statusInfo = ({
    present:{label:'Approved as Present',bg:'#e8f5e9',color:'#2e7d32'},
    pending:{label:'Awaiting admin verify',bg:'#fff3e0',color:'#f57c00'},
    holiday:{label:'Marked Holiday',bg:'#e3f2fd',color:'#1565c0'},
    absent:{label:'Marked Absent',bg:'#fde8e8',color:'#e53935'},
  })[status] || null;

  return `<div style="padding:14px;max-width:760px;margin:0 auto;display:flex;flex-direction:column;gap:12px">
    <!-- Punch-in card -->
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:14px;padding:18px;text-align:center">
      <div style="font-size:11px;color:#9e9e9e;font-weight:700;letter-spacing:.04em;margin-bottom:4px">TODAY · ${new Date().toLocaleDateString('en-IN',{weekday:'long',day:'2-digit',month:'short'})}</div>
      ${punchedIn?`
        <div style="font-size:32px;font-weight:800;color:#1a1a2e;margin:4px 0">${punchTime}</div>
        <div style="font-size:13px;color:#666;margin-bottom:14px">Punched in</div>
        ${statusInfo?`<div style="display:inline-flex;align-items:center;gap:6px;padding:7px 14px;border-radius:20px;background:${statusInfo.bg};color:${statusInfo.color};font-size:12px;font-weight:700">${ic(status==='present'?'check':status==='pending'?'clock':'info','w-4 h-4')} ${statusInfo.label}</div>`:''}
      `:`
        <div style="font-size:13px;color:#666;margin:8px 0 16px">You haven't punched in yet</div>
        <button onclick="doPunchIn()" style="padding:14px 32px;border-radius:30px;background:#2e7d32;color:#fff;border:none;font-size:15px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;gap:8px;box-shadow:0 4px 14px rgba(46,125,50,.3)">${ic('log-in','w-5 h-5')} Punch In</button>
      `}
    </div>

    <!-- Month nav -->
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:10px;display:flex;align-items:center;gap:8px">
      <button onclick="shiftEmpAttMonth(-1)" style="width:34px;height:34px;border-radius:50%;border:1px solid #e0e0e0;background:#fff;cursor:pointer;color:#666;display:flex;align-items:center;justify-content:center">${ic('chevron-left','w-4 h-4')}</button>
      <div style="flex:1;text-align:center;font-weight:800;font-size:14px;color:#1a1a2e">${ymLabel(ym)}</div>
      <button onclick="shiftEmpAttMonth(1)" style="width:34px;height:34px;border-radius:50%;border:1px solid #e0e0e0;background:#fff;cursor:pointer;color:#666;display:flex;align-items:center;justify-content:center">${ic('chevron-right','w-4 h-4')}</button>
    </div>

    <!-- Calendar -->
    <div id="emp-att-cal" style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:14px">
      ${cached ? renderEmpCalBody(cached) : `<div style="text-align:center;padding:40px;color:#bbb">${ic('loader','w-5 h-5 spin')} Loading…</div>`}
    </div>
  </div>`;
}

function renderEmpCalBody(data) {
  const days = data.days || [], today = data.today;
  const stats = days.reduce((a,d)=>{ a[d.status]=(a[d.status]||0)+1; return a; },{});
  return `
    <div style="display:flex;gap:6px;margin-bottom:12px;flex-wrap:wrap">
      <div style="flex:1;min-width:80px;background:#e8f5e9;border-radius:8px;padding:8px;text-align:center"><div style="font-size:9px;font-weight:700;color:#2e7d32">PRESENT</div><div style="font-size:16px;font-weight:800;color:#2e7d32">${stats.present||0}</div></div>
      <div style="flex:1;min-width:80px;background:#fde8e8;border-radius:8px;padding:8px;text-align:center"><div style="font-size:9px;font-weight:700;color:#e53935">ABSENT</div><div style="font-size:16px;font-weight:800;color:#e53935">${stats.absent||0}</div></div>
      <div style="flex:1;min-width:80px;background:#e3f2fd;border-radius:8px;padding:8px;text-align:center"><div style="font-size:9px;font-weight:700;color:#1565c0">HOLIDAY</div><div style="font-size:16px;font-weight:800;color:#1565c0">${stats.holiday||0}</div></div>
    </div>
    ${attCalendarGrid(state.empAttMonth, days, today, false)}
    ${attLegend()}
  `;
}

window.shiftEmpAttMonth = (delta) => { state.empAttMonth = shiftYM(state.empAttMonth||ymNow(), delta); render(); loadEmpAttendance(); };
async function loadEmpAttendance() {
  const ym = state.empAttMonth || ymNow();
  try {
    const r = await api('attendance.month', null, {ym});
    state.empAttCache = state.empAttCache || {};
    state.empAttCache[ym] = r;
    const el = $('#emp-att-cal'); if (el) { el.innerHTML = renderEmpCalBody(r); initIcons(el); }
  } catch(e) { toast(e.message,'error'); }
}

window.doPunchIn = async () => {
  try {
    await api('attendance.punch', {});
    toast('Punched in ✓','success');
    state.empAttCache = {};
    await loadSnapshot(); render();
  } catch(e) { toast(e.message,'error'); }
};

function empProfile() {
  return `<div style="padding:14px;max-width:400px;margin:0 auto">
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:14px;padding:20px;text-align:center;margin-bottom:12px">
      <div style="width:64px;height:64px;border-radius:50%;background:#e53935;color:#fff;display:flex;align-items:center;justify-content:center;font-size:24px;font-weight:800;margin:0 auto 12px">${esc((state.me?.name||'?')[0].toUpperCase())}</div>
      <div style="font-weight:800;font-size:17px;color:#1a1a2e">${esc(state.me?.name||'')}</div>
      <div style="font-size:13px;color:#9e9e9e;margin-top:3px">@${esc(state.me?.username||'')} · Employee</div>
      <button onclick="confirmLogout()" style="margin-top:14px;width:100%;padding:11px;border-radius:20px;border:1.5px solid #e53935;background:#fff;color:#e53935;font-weight:700;cursor:pointer;font-size:14px">Sign Out</button>
    </div>
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:14px;padding:16px">
      <div style="font-weight:700;font-size:14px;color:#1a1a2e;margin-bottom:12px">Change Password</div>
      <div style="display:flex;flex-direction:column;gap:10px">
        <div><label class="lbl">Current</label><input id="ep-old" type="password" style="margin-top:4px"></div>
        <div><label class="lbl">New</label><input id="ep-new" type="password" style="margin-top:4px"></div>
        <p id="ep-err" style="font-size:12px;color:#e53935;display:none"></p>
        <p id="ep-ok" style="font-size:12px;color:#2e7d32;display:none">Changed!</p>
        <button id="ep-save" style="padding:10px;border-radius:20px;background:#e53935;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:13px">Update</button>
      </div>
    </div>
  </div>`;
}

document.addEventListener('click',e=>{
  if(e.target.id==='ep-save'){
    api('change_password',{old_password:$('#ep-old')?.value,new_password:$('#ep-new')?.value})
      .then(()=>{ const ok=$('#ep-ok');if(ok)ok.style.display='block'; const er=$('#ep-err');if(er)er.style.display='none'; if($('#ep-old'))$('#ep-old').value='';if($('#ep-new'))$('#ep-new').value=''; })
      .catch(er=>{ const el=$('#ep-err');if(el){el.textContent=er.message;el.style.display='block';} });
  }
});

// ════════════════════════════════════════════════════════════
// NEW CONNECTION WORKFLOW
// ════════════════════════════════════════════════════════════
// ── Admin: Merged "New Order Booking" page (booking + connections list) ──
function adminNewConnection() {
  // Tab + filter state
  if (!state.ncTab) state.ncTab = 'verify'; // default: ready to verify (most actionable)
  if (!('ncFrom' in state)) { state.ncFrom = ''; state.ncTo = ''; }
  const fromSnap = state.data?.installations || []; // active items from snapshot

  // For Verified tab we need to fetch on-demand
  const cacheKey = state.ncTab + '|' + (state.ncFrom||'') + '|' + (state.ncTo||'');
  const cached = state.ncListCache?.[cacheKey];

  // Pick which list to render
  let items = [];
  let needFetch = false;
  if (state.ncTab === 'all') {
    if (cached) items = cached; else needFetch = true;
  } else if (state.ncTab === 'verified' || state.ncTab === 'rejected') {
    if (cached) items = cached; else needFetch = true;
  } else if (state.ncTab === 'verify') {
    items = fromSnap.filter(i=>i.status==='installed');
  } else if (state.ncTab === 'booked') {
    items = fromSnap.filter(i=>i.status==='booked');
  }
  if (needFetch) setTimeout(loadInstallationsFiltered, 0);

  const counts = {
    verify : fromSnap.filter(i=>i.status==='installed').length,
    booked : fromSnap.filter(i=>i.status==='booked').length,
  };

  const tab = (id, label, badge) => {
    const sel = state.ncTab === id;
    return `<button onclick="setNcTab('${id}')" style="flex-shrink:0;padding:8px 14px;border-radius:20px;border:1.5px solid ${sel?'#1565c0':'#e0e0e0'};background:${sel?'#e3f2fd':'#fff'};color:${sel?'#1565c0':'#666'};font-size:12px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:6px">
      ${esc(label)}${badge?`<span style="background:${sel?'#1565c0':'#fde8e8'};color:${sel?'#fff':'#e53935'};font-size:10px;padding:1px 7px;border-radius:20px">${badge}</span>`:''}
    </button>`;
  };

  return `<div style="padding:14px;max-width:920px;margin:0 auto;display:flex;flex-direction:column;gap:12px">

    <!-- Header -->
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:14px;display:flex;align-items:center;gap:12px">
      <div style="height:40px;width:40px;border-radius:10px;background:#1565c0;display:flex;align-items:center;justify-content:center;flex-shrink:0">${ic('shopping-cart','w-5 h-5 text-white')}</div>
      <div style="flex:1;min-width:0">
        <div style="font-weight:800;font-size:15px;color:#1a1a2e">New Order Booking</div>
        <div style="font-size:11px;color:#9e9e9e">Book new connections, track installs, verify and convert to customers</div>
      </div>
      <button onclick="showNewBookingForm()" style="padding:9px 16px;border-radius:20px;background:#1565c0;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:12px;display:inline-flex;align-items:center;gap:5px;flex-shrink:0">${ic('plus','w-4 h-4')} New Booking</button>
    </div>

    <!-- Tabs -->
    <div style="display:flex;gap:6px;overflow-x:auto;scrollbar-width:none">
      ${tab('verify',  'Ready to Verify', counts.verify)}
      ${tab('booked',  'Awaiting Install', counts.booked)}
      ${tab('verified','Converted')}
      ${tab('all',     'All')}
      ${tab('rejected','Rejected')}
    </div>

    <!-- Date filter -->
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:10px 12px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px">
      <span style="color:#9e9e9e;font-weight:600">Filter by date:</span>
      <input id="nc-from" type="date" value="${state.ncFrom||''}" onchange="setNcDate('from',this.value)" style="height:34px;padding:4px 8px;border-radius:8px;width:auto">
      <span style="color:#9e9e9e">to</span>
      <input id="nc-to" type="date" value="${state.ncTo||''}" onchange="setNcDate('to',this.value)" style="height:34px;padding:4px 8px;border-radius:8px;width:auto">
      ${(state.ncFrom||state.ncTo)?`<button onclick="clearNcDate()" style="padding:6px 10px;border-radius:14px;border:1px solid #e0e0e0;background:#fff;color:#666;cursor:pointer;font-size:11px">Clear</button>`:''}
    </div>

    <!-- List -->
    <div id="nc-list">${needFetch ? `<div style="text-align:center;padding:40px;color:#bbb">${ic('loader','w-5 h-5 spin')} Loading…</div>` : adminInstallationsList(items)}</div>
  </div>`;
}

function adminInstallationsList(items) {
  // Apply date filter for snapshot-driven tabs (verified is already filtered server-side)
  const inRange = (d) => {
    if (!d) return true;
    const ds = (d+'').slice(0,10);
    if (state.ncFrom && ds < state.ncFrom) return false;
    if (state.ncTo   && ds > state.ncTo)   return false;
    return true;
  };
  const filtered = items.filter(i => inRange(i.created_at));
  if (filtered.length === 0) {
    return `<div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;text-align:center;padding:48px;color:#bbb">
      <div style="font-size:36px;margin-bottom:10px">📋</div>
      <p style="font-size:13px">No connections in this view</p>
    </div>`;
  }
  return filtered.map(adminInstallationCard).join('');
}

function adminInstallationCard(i) {
  const statusInfo = ({
    booked   : {label:'Awaiting Install',  bg:'#fff3e0', color:'#f57c00', icon:'clock'},
    installed: {label:'Ready to Verify',   bg:'#e8f5e9', color:'#2e7d32', icon:'check-circle'},
    verified : {label:'Converted',         bg:'#e3f2fd', color:'#1565c0', icon:'user-check'},
    rejected : {label:'Rejected',          bg:'#fde8e8', color:'#e53935', icon:'x-circle'},
  })[i.status] || {label:i.status,bg:'#f5f5f5',color:'#666',icon:'circle'};

  const showInstallInfo = i.status === 'installed' || i.status === 'verified';
  const showActions     = i.status === 'installed' || i.status === 'booked';

  return `<div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:12px;margin-bottom:8px">
    <div style="display:flex;align-items:flex-start;gap:10px">
      <div style="width:38px;height:38px;border-radius:50%;background:${statusInfo.bg};color:${statusInfo.color};display:flex;align-items:center;justify-content:center;flex-shrink:0">${ic(statusInfo.icon,'w-4 h-4')}</div>
      <div style="flex:1;min-width:0">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span style="font-weight:700;font-size:14px;color:#1a1a2e">${esc(i.customer_name)}</span>
          <span style="background:${statusInfo.bg};color:${statusInfo.color};font-size:10px;font-weight:700;padding:2px 8px;border-radius:20px">${statusInfo.label}</span>
        </div>
        <div style="font-size:12px;color:#9e9e9e;margin-top:2px">${esc(i.phone)}${i.address?` · ${esc(i.address)}`:''}</div>
        ${i.maps_link?`<a href="${esc(i.maps_link)}" target="_blank" rel="noopener" style="font-size:11px;color:#2e7d32;font-weight:600;display:inline-flex;align-items:center;gap:3px;margin-top:3px">${ic('navigation','w-3 h-3')} Open in Maps</a>`:''}
        <div style="font-size:11px;color:#1565c0;margin-top:3px;font-weight:600">${ic('user','w-3 h-3')} ${esc(i.assigned_name||'Unassigned')} · <span style="color:#9e9e9e;font-weight:500">${fmtDate(i.created_at)}</span>${i.converted_customer_name?` · <span style="color:#2e7d32">→ ${esc(i.converted_customer_name)}</span>`:''}</div>
        ${showInstallInfo?`
        <div style="margin-top:8px;padding:8px;background:#f9f9fb;border:1px solid #f0f0f0;border-radius:8px;font-size:11px;color:#666;display:grid;grid-template-columns:1fr 1fr;gap:6px;position:relative">
          <div><strong style="color:#1a1a2e">DB Power:</strong> ${esc(i.db_power||'—')}</div>
          <div><strong style="color:#1a1a2e">MAC:</strong> ${esc(i.mac_address||'—')}</div>
          <div><strong style="color:#1a1a2e">Router:</strong> ${esc(i.router_name||'—')}</div>
          <div><strong style="color:#1a1a2e">User ID:</strong> ${esc(i.user_id_assigned||'—')}</div>
          <button onclick="copyInstallDetails('${i.id}')" title="Copy install details" style="position:absolute;top:6px;right:6px;width:26px;height:26px;border-radius:50%;background:#fff;border:1px solid #e0e0e0;cursor:pointer;color:#1565c0;display:flex;align-items:center;justify-content:center">${ic('copy','w-3 h-3')}</button>
        </div>`:''}
      </div>
      <div style="text-align:right;flex-shrink:0">
        <div style="font-size:14px;font-weight:800;color:#2e7d32">${fmtINR(i.monthly_amount)}/mo</div>
        ${parseFloat(i.amount)>0?`<div style="font-size:10px;color:#9e9e9e">Setup ${fmtINR(i.amount)}</div>`:''}
      </div>
    </div>
    ${showActions?`
    <div style="display:flex;gap:6px;margin-top:10px;flex-wrap:wrap">
      ${i.status==='installed'?`<button onclick="verifyInstall('${i.id}')" style="flex:1;padding:8px;border-radius:8px;background:#2e7d32;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:12px;display:inline-flex;align-items:center;justify-content:center;gap:5px">${ic('check','w-3.5 h-3.5')} Verify & Add Customer</button>`:''}
      <button onclick="editInstall('${i.id}')" style="padding:8px 12px;border-radius:8px;background:#fff;color:#1565c0;border:1.5px solid #1565c0;font-weight:700;cursor:pointer;font-size:12px">${ic('pencil','w-3.5 h-3.5')}</button>
      <button onclick="rejectInstall('${i.id}','${esc(i.customer_name).replace(/'/g,"\\'")}')" style="padding:8px 12px;border-radius:8px;background:#fff;color:#e53935;border:1.5px solid #e53935;font-weight:700;cursor:pointer;font-size:12px">${ic('x','w-3.5 h-3.5')}</button>
    </div>`:''}
  </div>`;
}

window.setNcTab = (id) => {
  state.ncTab = id;
  // Snapshot-driven tabs don't need fetching; for verified/all/rejected we may need to load
  render();
};
window.setNcDate = (which, val) => {
  if (which==='from') state.ncFrom = val;
  if (which==='to')   state.ncTo   = val;
  // Server-fetched tabs need to refetch with new range
  if (state.ncTab==='verified' || state.ncTab==='all' || state.ncTab==='rejected') {
    state.ncListCache = {};
  }
  render();
};
window.clearNcDate = () => {
  state.ncFrom = ''; state.ncTo = '';
  if (state.ncTab==='verified' || state.ncTab==='all' || state.ncTab==='rejected') state.ncListCache = {};
  render();
};

async function loadInstallationsFiltered() {
  const params = {};
  if (state.ncTab === 'verified') params.status = 'verified';
  else if (state.ncTab === 'rejected') params.status = 'rejected';
  else params.status = 'all';
  if (state.ncFrom) params.from = state.ncFrom;
  if (state.ncTo)   params.to   = state.ncTo;
  try {
    const r = await api('installations.list', null, params);
    state.ncListCache = state.ncListCache || {};
    state.ncListCache[state.ncTab + '|' + (state.ncFrom||'') + '|' + (state.ncTo||'')] = r.installations || [];
    const el = $('#nc-list');
    if (el) { el.innerHTML = adminInstallationsList(r.installations || []); initIcons(el); }
  } catch(e) { toast(e.message,'error'); }
}

window.copyInstallDetails = async (id) => {
  // Look up across snapshot AND any cached list
  const all = [
    ...(state.data?.installations||[]),
    ...Object.values(state.ncListCache||{}).flat(),
  ];
  const i = all.find(x=>x.id===id); if (!i) return;
  const text =
`Customer: ${i.customer_name}
Phone: ${i.phone}
${i.address?'Address: '+i.address+'\n':''}MAC: ${i.mac_address||'—'}
dBm: ${i.db_power||'—'}
Router: ${i.router_name||'—'}
User ID: ${i.user_id_assigned||'—'}`;
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position='fixed'; ta.style.opacity='0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
    toast('Install details copied','success');
  } catch(e) { toast('Copy failed','error'); }
};

window.showNewBookingForm = () => {
  const emps = (state.data?.employees||[]).filter(e=>e.active);
  modal({
    title: 'New Order Booking', wide: true,
    body: `<div style="display:flex;flex-direction:column;gap:14px">
      <div><label class="lbl">Customer Name *</label><input id="nc-name" type="text" placeholder="Enter customer name" autocomplete="off" style="margin-top:4px"></div>
      <div><label class="lbl">Mobile Number *</label><input id="nc-phone" type="tel" placeholder="Enter mobile number" autocomplete="off" style="margin-top:4px"></div>
      <div><label class="lbl">Address</label><textarea id="nc-addr" rows="2" placeholder="Enter address (optional)" style="margin-top:4px"></textarea></div>
      <div>
        <label class="lbl">Google Maps Link</label>
        <input id="nc-maps" type="url" placeholder="Paste Google Maps link (optional)" autocomplete="off" style="margin-top:4px">
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
        <div>
          <label class="lbl">Setup / Opening ₹</label>
          <input id="nc-amt" type="number" min="0" step="0.01" inputmode="decimal" placeholder="Optional" autocomplete="off" style="margin-top:4px">
          <p style="font-size:10px;color:#9e9e9e;margin-top:3px">Becomes the customer's opening balance</p>
        </div>
        <div>
          <label class="lbl">Monthly Amount ₹</label>
          <input id="nc-monthly" type="number" min="0" step="0.01" inputmode="decimal" placeholder="Optional" autocomplete="off" style="margin-top:4px">
        </div>
      </div>
      <div>
        <label class="lbl">Assign To Employee</label>
        <select id="nc-assign" style="margin-top:4px">
          <option value="">Unassigned (assign later)</option>
          ${emps.map(e=>`<option value="${e.id}">${esc(e.name)} (@${esc(e.username)})</option>`).join('')}
        </select>
      </div>
      <div><label class="lbl">Notes</label><textarea id="nc-notes" rows="2" placeholder="Internal notes for the technician (optional)" style="margin-top:4px"></textarea></div>
      <p id="nc-err" style="font-size:12px;color:#e53935;display:none"></p>
    </div>`,
    footer: `<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button>
             <button id="nc-save" style="padding:10px 22px;border-radius:8px;background:#1565c0;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:13px;display:inline-flex;align-items:center;gap:6px">${ic('send','w-4 h-4')} Submit Order</button>`
  });
  $('#nc-save').onclick = submitNewConnection;
};

async function submitNewConnection() {
  const err = $('#nc-err');
  const payload = {
    customer_name: $('#nc-name')?.value.trim() || '',
    phone: $('#nc-phone')?.value.trim() || '',
    address: $('#nc-addr')?.value.trim() || '',
    maps_link: $('#nc-maps')?.value.trim() || '',
    amount: parseFloat($('#nc-amt')?.value||0) || 0,
    monthly_amount: parseFloat($('#nc-monthly')?.value||0) || 0,
    assigned_to: $('#nc-assign')?.value||'',
    notes: $('#nc-notes')?.value.trim() || '',
  };
  if (!payload.customer_name || !payload.phone) {
    err.textContent='Customer name and mobile number are required';
    err.style.display='block';
    return;
  }
  const btn = $('#nc-save'); if (btn) { btn.disabled = true; btn.innerHTML='Submitting…'; }
  try {
    await api('installations.create', payload);
    closeModal(); toast('Order booked','success');
    state.ncTab = 'booked';
    state.ncListCache = {};
    await loadSnapshot(); render();
  } catch(e) {
    err.textContent = e.message; err.style.display='block';
    if (btn) { btn.disabled=false; btn.innerHTML=ic('send','w-4 h-4')+' Submit Order'; }
  }
}

// (legacy stub removed — adminInstallations no longer used; kept as alias for safety)
// Legacy alias — old code paths that still call adminInstallations() now show the merged view
function adminInstallations() { return adminNewConnection(); }

window.verifyInstall = id => {
  const i = (state.data?.installations||[]).find(x=>x.id===id); if(!i) return;
  // Use predefined groups (from admin-managed list); include any legacy free-text values still in use
  const defined = (state.data?.groups||[]).map(g=>g.name);
  const legacy  = [...new Set((state.data?.customers||[]).map(x=>x.customer_group).filter(Boolean))]
                    .filter(n=>!defined.includes(n));
  const allGroups = [...defined, ...legacy].sort();
  const preGroup = (i.customer_group||'').trim(); // empty for fresh installs
  modal({title:'Verify & Add Customer', wide:true, body:`
    <div style="background:#e8f5e9;border:1px solid #c8e6c9;border-radius:8px;padding:10px;margin-bottom:14px;font-size:12px;color:#2e7d32">
      ${ic('check-circle','w-3.5 h-3.5')} Installation completed by <strong>${esc(i.assigned_name)}</strong>. Review and add to customer list.
    </div>
    <div style="display:flex;flex-direction:column;gap:12px">
      <div><label class="lbl">Name *</label><input id="vi-name" type="text" value="${esc(i.customer_name)}" style="margin-top:4px"></div>
      <div><label class="lbl">Phone *</label><input id="vi-phone" type="tel" value="${esc(i.phone)}" style="margin-top:4px"></div>
      <div><label class="lbl">Address</label><input id="vi-addr" type="text" value="${esc(i.address||'')}" style="margin-top:4px"></div>
      <div>
        <label class="lbl">Group</label>
        <select id="vi-group" style="margin-top:4px">
          <option value="">— None —</option>
          ${allGroups.map(g=>`<option value="${esc(g)}" ${g===preGroup?'selected':''}>${esc(g)}</option>`).join('')}
        </select>
        ${defined.length===0?`<p style="font-size:11px;color:#9e9e9e;margin-top:4px">No groups yet — add some under <strong>Settings → Customer Groups</strong></p>`:''}
      </div>
      <div><label class="lbl">Google Maps Link</label><input id="vi-maps" type="url" value="${esc(i.maps_link||'')}" placeholder="https://maps.app.goo.gl/…" style="margin-top:4px"></div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
        <div><label class="lbl">Monthly ₹ *</label><input id="vi-monthly" type="number" min="1" step="0.01" inputmode="decimal" value="${i.monthly_amount}" style="margin-top:4px"></div>
        <div>
          <label class="lbl">Opening Balance ₹</label>
          <input id="vi-ob" type="number" min="0" step="0.01" inputmode="decimal" value="${parseFloat(i.amount||0)||0}" style="margin-top:4px">
          <p style="font-size:10px;color:#9e9e9e;margin-top:3px">Pre-filled from setup amount</p>
        </div>
      </div>
      <div>
        <label class="lbl">Recurring Start Date *</label>
        <input id="vi-bsd" type="date" value="${today()}" style="margin-top:4px">
        <p style="font-size:11px;color:#9e9e9e;margin-top:4px">First auto-bill on this date; recurs same day each month</p>
      </div>
      <div>
        <label class="lbl">First Bill Time (IST)</label>
        <input id="vi-nba-time" type="time" value="10:00" style="margin-top:4px;width:120px">
        <p style="font-size:11px;color:#9e9e9e;margin-top:4px">Time of day for recurring billing</p>
      </div>
      <div style="background:#f9f9fb;border-radius:8px;padding:10px;font-size:11px;color:#666">
        <strong>Tech:</strong> DB ${esc(i.db_power||'—')} · MAC ${esc(i.mac_address||'—')} · ${esc(i.router_name||'—')} · UID ${esc(i.user_id_assigned||'—')}
      </div>
      <p id="vi-err" style="font-size:12px;color:#e53935;display:none"></p>
    </div>`,
    footer:`<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button>
            <button id="vi-save" style="padding:10px 20px;border-radius:20px;background:#2e7d32;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:13px">Verify & Add</button>`,
  });
  $('#vi-save').onclick = async () => {
    const err = $('#vi-err');
    const bsd = $('#vi-bsd').value;
    const nbaTime = $('#vi-nba-time').value || '10:00';
    const payload = {
      id: i.id,
      customer_name: $('#vi-name').value.trim(),
      phone: $('#vi-phone').value.trim(),
      address: $('#vi-addr').value.trim(),
      customer_group: $('#vi-group').value,
      maps_link: $('#vi-maps').value.trim(),
      monthly_amount: parseFloat($('#vi-monthly').value||0),
      opening_balance: parseFloat($('#vi-ob').value||0),
      bill_start_date: bsd,
      next_bill_at: bsd ? `${bsd} ${nbaTime}:00` : '',
    };
    if (!payload.customer_name || !payload.phone || payload.monthly_amount<=0) { err.textContent='Name, phone, monthly amount required'; err.style.display='block'; return; }
    if (!bsd) { err.textContent='Recurring start date required'; err.style.display='block'; return; }
    try {
      $('#vi-save').disabled = true; $('#vi-save').textContent = 'Saving…';
      await api('installations.verify', payload);
      closeModal(); toast(`${payload.customer_name} added to customers ✓`,'success');
      await loadSnapshot(); render();
    } catch(e) { err.textContent = e.message; err.style.display='block'; $('#vi-save').disabled=false; $('#vi-save').textContent='Verify & Add'; }
  };
};

window.editInstall = id => {
  const i = (state.data?.installations||[]).find(x=>x.id===id); if(!i) return;
  const emps = (state.data?.employees||[]).filter(e=>e.active);
  modal({title:'Edit Booking', body:`
    <div style="display:flex;flex-direction:column;gap:12px">
      <div><label class="lbl">Customer Name *</label><input id="ei-name" type="text" value="${esc(i.customer_name)}" style="margin-top:4px"></div>
      <div><label class="lbl">Phone *</label><input id="ei-phone" type="tel" value="${esc(i.phone)}" style="margin-top:4px"></div>
      <div><label class="lbl">Address</label><input id="ei-addr" type="text" value="${esc(i.address||'')}" style="margin-top:4px"></div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
        <div><label class="lbl">Setup ₹</label><input id="ei-amt" type="number" min="0" step="0.01" inputmode="decimal" value="${i.amount}" style="margin-top:4px"></div>
        <div><label class="lbl">Monthly ₹ *</label><input id="ei-monthly" type="number" min="1" step="0.01" inputmode="decimal" value="${i.monthly_amount}" style="margin-top:4px"></div>
      </div>
      <div><label class="lbl">Assigned To *</label>
        <select id="ei-assign" style="margin-top:4px">
          ${emps.map(e=>`<option value="${e.id}" ${e.id===i.assigned_to?'selected':''}>${esc(e.name)}</option>`).join('')}
        </select>
      </div>
      <p id="ei-err" style="font-size:12px;color:#e53935;display:none"></p>
    </div>`,
    footer:`<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button>
            <button id="ei-save" style="padding:9px 18px;border-radius:20px;background:#1565c0;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:13px">Save</button>`,
  });
  $('#ei-save').onclick = async () => {
    try {
      await api('installations.update', {
        id: i.id,
        customer_name: $('#ei-name').value.trim(),
        phone: $('#ei-phone').value.trim(),
        address: $('#ei-addr').value.trim(),
        amount: parseFloat($('#ei-amt').value||0),
        monthly_amount: parseFloat($('#ei-monthly').value||0),
        assigned_to: $('#ei-assign').value,
      });
      closeModal(); toast('Updated','success'); await loadSnapshot(); render();
    } catch(e) { const er=$('#ei-err'); if(er){er.textContent=e.message;er.style.display='block';} }
  };
};

window.rejectInstall = (id, name) => confirmDialog(`Reject installation for "${name}"?`, async () => {
  try { await api('installations.reject', {id}); toast('Rejected'); await loadSnapshot(); render(); }
  catch(e) { toast(e.message,'error'); }
}, 'Reject', true);

// ── Employee: complete installation form ──────────────────────
// ── MAC barcode scanner ─────────────────────────────────────────
// Uses native BarcodeDetector if available (Chrome on Android).
// No image is saved — frames are fed straight into the detector and discarded.
window.scanMac = (targetInputId) => {
  const hasDetector = ('BarcodeDetector' in window);
  const host = $('#sheet-host'); if (!host) return;

  let stream = null, detector = null, detecting = false, lastValue = '', stopped = false;

  const close = () => {
    stopped = true;
    if (stream) { try { stream.getTracks().forEach(t=>t.stop()); } catch {} stream = null; }
    host.innerHTML = '';
  };

  host.innerHTML = `
  <div style="position:fixed;inset:0;z-index:60;background:#000;display:flex;flex-direction:column" class="fade-in">
    <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 16px;background:rgba(0,0,0,.6);color:#fff">
      <div style="font-weight:700;font-size:14px">Scan MAC Barcode</div>
      <button id="sm-close" style="background:rgba(255,255,255,.15);border:none;color:#fff;width:36px;height:36px;border-radius:50%;cursor:pointer;display:flex;align-items:center;justify-content:center">${ic('x','w-5 h-5')}</button>
    </div>
    <div style="flex:1;position:relative;display:flex;align-items:center;justify-content:center;overflow:hidden">
      <video id="sm-video" autoplay muted playsinline style="width:100%;height:100%;object-fit:cover"></video>
      <!-- Aiming reticle -->
      <div style="position:absolute;inset:20% 8%;border:2px solid rgba(46,125,50,.9);border-radius:14px;box-shadow:0 0 0 9999px rgba(0,0,0,.35);pointer-events:none"></div>
      <div id="sm-status" style="position:absolute;bottom:90px;left:0;right:0;text-align:center;color:#fff;font-size:13px;text-shadow:0 1px 4px rgba(0,0,0,.6)">Point camera at the MAC barcode…</div>
    </div>
    <!-- Confirm bar (hidden until a code is scanned) -->
    <div id="sm-confirm" style="display:none;background:#fff;padding:14px 16px;border-top:1px solid #f0f0f0">
      <div style="font-size:11px;color:#9e9e9e;font-weight:700;letter-spacing:.04em;margin-bottom:4px">DETECTED</div>
      <div id="sm-value" style="font-size:18px;font-weight:800;color:#1a1a2e;font-family:monospace;letter-spacing:1px;margin-bottom:12px;word-break:break-all"></div>
      <div style="display:flex;gap:10px">
        <button id="sm-retake" style="flex:1;padding:11px;border-radius:10px;border:1.5px solid #e0e0e0;background:#fff;color:#666;font-weight:700;cursor:pointer;font-size:13px">Retake</button>
        <button id="sm-ok" style="flex:1;padding:11px;border-radius:10px;background:#2e7d32;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:13px">OK · Use This</button>
      </div>
    </div>
  </div>`;
  initIcons(host);

  $('#sm-close').onclick = close;

  if (!hasDetector) {
    $('#sm-status').textContent = 'Barcode scanner not supported on this device — type the MAC manually.';
    $('#sm-status').style.color = '#ffeb3b';
    return;
  }

  // Try a wide set of formats; routers commonly use Code 128, Code 39, Data Matrix, QR
  detector = new window.BarcodeDetector({formats:['code_128','code_39','codabar','ean_13','ean_8','itf','qr_code','data_matrix','upc_a','upc_e','pdf417']});
  const video = $('#sm-video');

  navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}}, audio:false}).then(s => {
    if (stopped) { s.getTracks().forEach(t=>t.stop()); return; }
    stream = s; video.srcObject = s;
    video.onloadedmetadata = () => video.play().catch(()=>{});
    detecting = true;
    tick();
  }).catch(err => {
    $('#sm-status').textContent = 'Camera access denied: ' + (err.message||err);
    $('#sm-status').style.color = '#ff8a80';
  });

  const tick = async () => {
    if (!detecting || stopped) return;
    try {
      const codes = await detector.detect(video);
      if (codes && codes.length) {
        const raw = (codes[0].rawValue||'').trim();
        if (raw && raw !== lastValue) {
          lastValue = raw;
          showConfirm(raw);
          return; // pause until user retakes
        }
      }
    } catch {}
    requestAnimationFrame(tick);
  };

  const showConfirm = (val) => {
    detecting = false;
    $('#sm-status').textContent = 'Hold steady — confirm or retake';
    $('#sm-value').textContent = val;
    $('#sm-confirm').style.display = 'block';
    $('#sm-retake').onclick = () => {
      $('#sm-confirm').style.display = 'none';
      $('#sm-status').textContent = 'Point camera at the MAC barcode…';
      lastValue = '';
      detecting = true;
      tick();
    };
    $('#sm-ok').onclick = () => {
      const inp = $('#'+targetInputId);
      if (inp) {
        inp.value = val;
        inp.dispatchEvent(new Event('input', {bubbles:true}));
        inp.focus();
      }
      close();
      toast('MAC scanned ✓','success');
    };
  };
};

window.showCompleteInstall = id => {
  const i = (state.data?.my_installations||[]).find(x=>x.id===id); if(!i) return;
  modal({title:'After Installation - Complete Entry', wide:true, body:`
    <!-- Customer Details section -->
    <div style="background:#f9f9fb;border-radius:10px;padding:14px;margin-bottom:14px">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">
        ${ic('user','w-4 h-4 text-blue-600')}
        <span style="font-size:13px;font-weight:700;color:#1565c0">Customer Details</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:10px">
        <div><label class="lbl">Customer Name *</label><input id="ci-name" type="text" value="${esc(i.customer_name)}" style="margin-top:4px"></div>
        <div><label class="lbl">Mobile Number *</label><input id="ci-phone" type="tel" value="${esc(i.phone)}" style="margin-top:4px"></div>
        <div><label class="lbl">Address</label><textarea id="ci-addr" rows="2" style="margin-top:4px">${esc(i.address||'')}</textarea></div>
        <div>
          <label class="lbl">Google Maps Link</label>
          <div style="display:flex;gap:6px;margin-top:4px">
            <input id="ci-maps" type="url" value="${esc(i.maps_link||'')}" placeholder="Paste Google Maps link" style="flex:1">
            ${i.maps_link?`<a href="${esc(i.maps_link)}" target="_blank" rel="noopener" title="Open in Maps" style="width:42px;height:42px;border-radius:8px;background:#e8f5e9;color:#2e7d32;display:flex;align-items:center;justify-content:center;flex-shrink:0">${ic('navigation','w-4 h-4')}</a>`:''}
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div><label class="lbl">Setup Amount ₹</label><input id="ci-amt" type="number" min="0" step="0.01" inputmode="decimal" value="${i.amount}" style="margin-top:4px"></div>
          <div><label class="lbl">Monthly Amount ₹</label><input id="ci-monthly" type="number" min="0" step="0.01" inputmode="decimal" value="${i.monthly_amount}" style="margin-top:4px"></div>
        </div>
      </div>
    </div>
    <!-- Installation Details section -->
    <div style="background:#fff8e1;border:1px solid #ffe082;border-radius:10px;padding:14px;margin-bottom:14px">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">
        ${ic('wrench','w-4 h-4 text-orange-600')}
        <span style="font-size:13px;font-weight:700;color:#f57c00">Installation Details</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:10px">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div><label class="lbl">DB Power (dBm) *</label><input id="ci-db" type="text" value="${esc(i.db_power||'')}" placeholder="e.g. -22 dBm" style="margin-top:4px"></div>
          <div>
            <label class="lbl">MAC Address *</label>
            <div style="position:relative;margin-top:4px">
              <input id="ci-mac" type="text" value="${esc(i.mac_address||'')}" placeholder="AA:BB:CC:DD:EE:FF" style="padding-right:44px">
              <button type="button" onclick="scanMac('ci-mac')" title="Scan barcode" style="position:absolute;top:50%;right:6px;transform:translateY(-50%);width:28px;height:28px;border-radius:6px;background:transparent;color:#9e9e9e;border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0">${ic('scan-line','w-4 h-4')}</button>
            </div>
            <p style="font-size:10px;color:#9e9e9e;margin-top:4px">Tap the camera icon to scan the MAC barcode</p>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div><label class="lbl">Router Name *</label><input id="ci-router" type="text" value="${esc(i.router_name||'')}" placeholder="Router model" style="margin-top:4px"></div>
          <div><label class="lbl">User ID *</label><input id="ci-uid" type="text" value="${esc(i.user_id_assigned||'')}" placeholder="Login ID" style="margin-top:4px"></div>
        </div>
      </div>
    </div>
    <p id="ci-err" style="font-size:12px;color:#e53935;display:none"></p>`,
    footer:`<button class="btn btn-ghost btn-sm" data-close="1">Cancel</button>
            <button id="ci-save" style="padding:10px 20px;border-radius:20px;background:#2e7d32;color:#fff;border:none;font-weight:700;cursor:pointer;font-size:13px;display:inline-flex;align-items:center;gap:6px">${ic('check','w-4 h-4')} Complete Installation</button>`,
  });
  $('#ci-save').onclick = async () => {
    const err = $('#ci-err');
    const payload = {
      id: i.id,
      customer_name: $('#ci-name').value.trim(),
      phone: $('#ci-phone').value.trim(),
      address: $('#ci-addr').value.trim(),
      maps_link: $('#ci-maps').value.trim(),
      amount: parseFloat($('#ci-amt').value||0),
      monthly_amount: parseFloat($('#ci-monthly').value||0),
      db_power: $('#ci-db').value.trim(),
      mac_address: $('#ci-mac').value.trim(),
      router_name: $('#ci-router').value.trim(),
      user_id_assigned: $('#ci-uid').value.trim(),
    };
    if (!payload.db_power || !payload.mac_address || !payload.router_name || !payload.user_id_assigned) {
      err.textContent='All installation fields are required'; err.style.display='block'; return;
    }
    try {
      $('#ci-save').disabled = true; $('#ci-save').textContent = 'Submitting…';
      await api('installations.complete', payload);
      closeModal(); toast('Submitted for admin verification ✓','success');
      await loadSnapshot(); render();
    } catch(e) { err.textContent=e.message; err.style.display='block'; $('#ci-save').disabled=false; $('#ci-save').innerHTML=ic('check','w-4 h-4')+' Complete Installation'; }
  };
};

function empInstallations() {
  const items = state.data?.my_installations || [];
  if (items.length === 0) {
    return `<div style="padding:14px"><div style="text-align:center;padding:60px;color:#bbb"><div style="font-size:40px;margin-bottom:12px">📋</div><p style="font-size:14px;font-weight:600">No new connections</p><p style="font-size:12px;margin-top:4px">New orders from admin will appear here</p></div></div>`;
  }
  return `<div style="padding:14px">
    <h2 style="font-weight:800;font-size:16px;color:#1a1a2e;margin-bottom:4px">Assigned Connections</h2>
    <p style="font-size:12px;color:#9e9e9e;margin-bottom:12px">${items.length} order${items.length!==1?'s':''} assigned to you</p>
    ${items.map(i=>`
    <div style="background:#fff;border:1px solid #f0f0f0;border-radius:12px;padding:12px;margin-bottom:8px">
      <div style="display:flex;align-items:flex-start;gap:10px">
        <div style="width:38px;height:38px;border-radius:50%;background:${i.status==='installed'?'#e8f5e9':'#fff3e0'};color:${i.status==='installed'?'#2e7d32':'#f57c00'};display:flex;align-items:center;justify-content:center;flex-shrink:0">${ic(i.status==='installed'?'check':'wrench','w-4 h-4')}</div>
        <div style="flex:1;min-width:0">
          <div style="font-weight:700;font-size:14px;color:#1a1a2e">${esc(i.customer_name)}</div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:2px">
            <a href="tel:${esc(i.phone)}" style="font-size:12px;color:#1565c0;display:inline-flex;align-items:center;gap:3px">${ic('phone','w-3 h-3')} ${esc(i.phone)}</a>
            ${i.maps_link?`<a href="${esc(i.maps_link)}" target="_blank" rel="noopener" style="font-size:12px;color:#2e7d32;display:inline-flex;align-items:center;gap:3px;font-weight:600">${ic('navigation','w-3 h-3')} Navigate</a>`:''}
          </div>
          ${i.address?`<div style="font-size:11px;color:#9e9e9e;margin-top:2px">📍 ${esc(i.address)}</div>`:''}
          <div style="font-size:11px;color:#9e9e9e;margin-top:3px">${fmtINR(i.monthly_amount)}/mo${parseFloat(i.amount)>0?` · setup ${fmtINR(i.amount)}`:''}</div>
        </div>
        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;flex-shrink:0">
          <span style="background:${i.status==='installed'?'#e8f5e9':'#fff3e0'};color:${i.status==='installed'?'#2e7d32':'#f57c00'};font-size:10px;font-weight:700;padding:3px 9px;border-radius:20px">${i.status==='installed'?'Submitted':'Pending'}</span>
          ${i.maps_link?`<a href="${esc(i.maps_link)}" target="_blank" rel="noopener" title="Open in Maps" style="width:34px;height:34px;border-radius:50%;background:#e8f5e9;color:#2e7d32;display:flex;align-items:center;justify-content:center">${ic('navigation','w-4 h-4')}</a>`:''}
        </div>
      </div>
      <div style="margin-top:10px">
        <button onclick="showCompleteInstall('${i.id}')" style="width:100%;padding:9px;border-radius:8px;background:${i.status==='installed'?'#fff':'#1565c0'};color:${i.status==='installed'?'#1565c0':'#fff'};border:${i.status==='installed'?'1.5px solid #1565c0':'none'};font-weight:700;cursor:pointer;font-size:12px;display:inline-flex;align-items:center;justify-content:center;gap:6px">${ic(i.status==='installed'?'pencil':'wrench','w-3.5 h-3.5')} ${i.status==='installed'?'Edit Installation':'Complete Installation'}</button>
      </div>
    </div>`).join('')}
  </div>`;
}

// ════════════════════════════════════════════════════════════
// BOOT
// ════════════════════════════════════════════════════════════
async function boot() {
  if(!state.token){ renderLogin(); return; }
  $('#root').innerHTML=`<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f5f6fa">
    <div style="text-align:center">
      <div style="height:56px;width:56px;border-radius:16px;background:#e53935;display:flex;align-items:center;justify-content:center;margin:0 auto 12px;box-shadow:0 4px 16px rgba(229,57,53,.3)">${ic('wifi','w-7 h-7 text-white')}</div>
      <div style="font-size:13px;color:#9e9e9e">Loading…</div>
    </div>
  </div>`;
  if(window.lucide)window.lucide.createIcons();
  try {
    await loadSnapshot();
    if(!state.data){ renderLogin(); return; }
    state.view=state.me?.role==='admin'?'parties':'collect';
    primeBackStack();
    render(); startPolling();
  } catch{ renderLogin(); }
}

// Register SW + auto-update
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').then(reg => {
    // When a new SW is found and finishes installing, activate it immediately
    const promote = w => w && w.addEventListener('statechange', () => {
      if (w.state === 'installed' && navigator.serviceWorker.controller) {
        w.postMessage('SKIP_WAITING');
      }
    });
    promote(reg.waiting);
    reg.addEventListener('updatefound', () => promote(reg.installing));
    // Poll for updates every 60s and on tab focus
    setInterval(() => reg.update().catch(()=>{}), 60000);
    window.addEventListener('focus', () => reg.update().catch(()=>{}));
  }).catch(()=>{});

  // When the new SW takes control, reload once so the page picks up new assets
  let _refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (_refreshing) return;
    _refreshing = true;
    location.reload();
  });
}

boot();
})();
