{
// Mockup interaktif Kueri. Tidak ada koneksi database sungguhan: query kecil dijalankan pada data contoh di file ini.
const $=i=>document.getElementById(i);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>`&#${c.charCodeAt(0)};`);
const i=(n,c='')=>`<svg class="i ${c}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
// tombol: aksi, ikon, label. only = hanya ikon, label jadi aria-label dan tooltip
const B=(a,ic,label,o={})=>`<button type="button" data-a="${a}"${o.v!=null?` data-v="${esc(o.v)}"`:''}${o.off?' disabled':''} class="${o.only?'ic ':''}${o.c||''}"${o.only?` aria-label="${esc(o.t||label)}"`:''}${o.only||o.t?` title="${esc(o.t||label)}"`:''} ${o.x||''}>${ic?i(ic):''}${o.only?'':esc(label)}</button>`;
const ENV={lokal:'Lokal',staging:'Staging',prod:'Production'};
const DB={pg:{n:'PostgreSQL',port:5432,ssl:['disable','prefer','require','verify-ca','verify-full']},my:{n:'MySQL',port:3306,ssl:['DISABLED','PREFERRED','REQUIRED','VERIFY_CA','VERIFY_IDENTITY']}};

/* ---------- skema dan data contoh ---------- */
const T={
customers:{pk:'id',cols:[['id','bigint'],['name','text'],['city','text'],['joined_at','timestamp']],idx:['customers_pkey']},
order_items:{pk:'id',cols:[['id','bigint'],['order_id','bigint','orders'],['product_id','bigint','products'],['qty','integer'],['price','numeric']],idx:['order_items_pkey','order_items_order_id_idx']},
orders:{pk:'id',cols:[['id','bigint'],['customer_id','bigint','customers'],['total','numeric'],['status','text'],['shipped_at','timestamp'],['created_at','timestamp']],idx:['orders_pkey','orders_customer_id_idx','orders_created_at_idx']},
products:{pk:'id',cols:[['id','bigint'],['sku','text'],['name','text'],['price','numeric'],['stock','integer']],idx:['products_pkey','products_sku_key']},
pending_orders:{view:1,cols:[['id','bigint'],['customer_id','bigint'],['total','numeric'],['created_at','timestamp']],idx:[]}};
const MY={text:'varchar(255)',numeric:'decimal(12,2)',timestamp:'datetime',integer:'int'},PG={numeric:'numeric(12,2)'};
const typ=(t,c)=>(c.type==='my'?MY:PG)[t]||t;
const isNum=t=>/int|numeric/.test(t);
let seed=20261;const rnd=n=>(seed=seed*48271%2147483647)%n;
const pad=n=>String(n).padStart(2,'0');
const ts=ms=>{const d=new Date(ms);return `${d.getUTCFullYear()}-${pad(d.getUTCMonth()+1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`};
const T0=Date.UTC(2026,11,24,16,42,7);
const base={
customers:['Ratna Kusuma','Bagas Pratama','Toko Sinar Laut','Mira Anggraini','Yohanes Tanu','Dewi Larasati','CV Karya Mandiri','Fajar Hidayat','Sekar Wulandari','Rizal Maulana','Warung Bu Tini','Agnes Simanjuntak','Putu Aryawan','Nadia Safitri','Hendra Gunawan','UD Makmur Jaya'].map((n,k)=>({id:k+1,name:n,city:['Bandung','Surabaya','Makassar','Yogyakarta','Medan','Denpasar'][k%6],joined_at:ts(T0-(400-k*19)*864e5-rnd(8e7))})),
products:['Kopi Gayo 250g','Kopi Toraja 250g','Teh Melati 100g','Gula Aren 500g','Madu Hutan 350ml','Cokelat Batang 80g','Keripik Tempe 200g','Sambal Roa 150g','Kacang Mete 250g','Sirup Markisa 600ml'].map((n,k)=>({id:k+1,sku:'SKU-'+(1040+k*7),name:n,price:(18000+rnd(90)*1000)+'.00',stock:k===4?0:rnd(240)})),
orders:Array.from({length:640},(_,k)=>{const st=['pending','paid','shipped','shipped','pending','cancelled','paid'][rnd(7)],at=T0-k*5400e3-rnd(4e6);return{id:10482-k,customer_id:rnd(16)+1,total:(45000+rnd(9600)*750)+'.00',status:st,shipped_at:st==='shipped'?ts(at+864e5+rnd(5e7)):null,created_at:ts(at)}}),
order_items:[]};
base.orders.slice(0,140).forEach(o=>{for(let k=0;k<=rnd(3);k++){const p=base.products[rnd(10)];base.order_items.push({id:base.order_items.length+1,order_id:o.id,product_id:p.id,qty:rnd(5)+1,price:p.price})}});

/* ---------- state ---------- */
let conns,data,tabs,act,open,sel,hist,ui,nid,timer=0,tick=0,F=null,G=null,cell=null,AC=null,SR=null,IM=null,EX='csv';
const conn=id=>conns.find(c=>c.id===id);
const tab=()=>tabs.find(t=>t.id===act);
const rowsOf=(cid,t)=>{const d=data[cid]??=structuredClone(base);return t==='pending_orders'?d.orders.filter(o=>o.status==='pending'):d[t]};
const Q0=`-- pesanan yang belum dibayar
SELECT id, customer_id, total, status, created_at
FROM orders
WHERE status = 'pending'
  AND total > 250000
ORDER BY created_at DESC;

SELECT * FROM customers;`;
const mkConsole=(cid,text='',name)=>({id:'t'+nid++,kind:'console',name:name||`console_${tabs.filter(t=>t.kind==='console').length+1}.sql`,conn:cid,text,pos:0,pane:'hasil',res:null,log:[],tx:'auto',dirty:0});
const mkTable=(cid,t,where='')=>({id:'t'+nid++,kind:'table',name:t,table:t,conn:cid,where,order:'',page:0,upd:{},del:{},ins:[]});
const add=t=>{tabs.push(t);act=t.id;return t};
const reset=()=>{clearTimeout(timer);clearInterval(tick);if($('dlg').open)$('dlg').close();
conns=[{id:'c1',name:'toko_dev',type:'pg',host:'localhost',port:5432,user:'dev',db:'toko',ssl:'disable',env:'lokal'},
{id:'c2',name:'toko_staging',type:'pg',host:'10.0.4.12',port:5432,user:'app',db:'toko',ssl:'require',env:'staging',ssh:1,sshHost:'bastion.example.com',sshPort:22,sshUser:'deploy',sshKey:'~/.ssh/id_ed25519'},
{id:'c3',name:'toko_prod',type:'pg',host:'db.example.com',port:5432,user:'readonly',db:'toko',ssl:'verify-full',env:'prod',ro:1},
{id:'c4',name:'gudang_dev',type:'my',host:'localhost',port:3306,user:'dev',db:'gudang',ssl:'PREFERRED',env:'lokal'}];
data={};tabs=[];nid=1;cell=null;AC=null;G=null;ui={tree:1,res:1};open=new Set(['c1','c1/s','c1/orders','c1/orders/kolom']);sel='c1/orders';
hist=[{sql:'SELECT * FROM products WHERE stock = 0;',conn:'c1',at:'15:02',ms:18,ok:1},{sql:"SELECT id, total FROM orders WHERE status = 'paid' LIMIT 50;",conn:'c1',at:'14:47',ms:26,ok:1},{sql:'SELECT * FROM order_item;',conn:'c1',at:'14:46',ms:4,ok:0}];
const t=add(mkConsole('c1',Q0));t.pos=70;return t};

/* ---------- SQL kecil ---------- */
const KW=new Set('select from where and or not null is like ilike in order by group having asc desc limit offset insert into values update set delete join left right inner outer on as begin commit rollback create table view primary key foreign references index unique default interval explain distinct between alter drop truncate using constraint'.split(' '));
const hi=(s,er)=>{let o='',p=0;for(const m of s.matchAll(/(--[^\n]*)|('(?:[^']|'')*'?)|\b(\d+(?:\.\d+)?)\b|\b([a-z_]\w*)\b/gi)){o+=esc(s.slice(p,m.index));const x=esc(m[0]);p=m.index+m[0].length;
o+=m[1]?`<span class="c">${x}</span>`:m[2]?`<span class="s">${x}</span>`:m[3]?`<span class="n">${x}</span>`:er&&m[0]===er?`<span class="er">${x}</span>`:KW.has(m[0].toLowerCase())?`<b>${x}</b>`:/^\s*\(/.test(s.slice(p))&&!T[m[0]]?`<span class="f">${x}</span>`:x}
return o+esc(s.slice(p))};
// pecah per titik koma, abaikan yang ada di string dan komentar
const stmts=s=>{const r=[];let a=0,q=0,c=0;for(let k=0;k<=s.length;k++){const h=s[k];if(c){if(h==='\n')c=0}else if(q){if(h==="'")q=0}else if(h==="'")q=1;else if(h==='-'&&s[k+1]==='-')c=1;
if(k===s.length||(h===';'&&!q&&!c)){const e=Math.min(k+1,s.length),lead=s.slice(a,e).match(/^\s*/)[0].length;if(s.slice(a,e).trim())r.push({s:a+lead,e});a=k+1}}return r};
const stAt=(s,p)=>{const l=stmts(s);return l.find(x=>p<=x.e)||l.at(-1)};
const bare=q=>q.replace(/--.*$/gm,' ').replace(/\s+/g,' ').trim().replace(/;$/,'').trim();
const fail=(msg,word)=>{throw{msg,word}};
const col=(t,n)=>T[t].cols.find(c=>c[0]===n.toLowerCase())||fail(`column "${n}" does not exist`,n);
const filter=(rows,t,w)=>{if(!w.trim())return rows;
const cs=w.trim().split(/\s+and\s+/i).map(p=>{const m=/^(\w+)\s*(is not null|is null|=|<>|!=|>=|<=|>|<|i?like\b)\s*('(?:[^']|'')*'|-?\d+(?:\.\d+)?)?$/i.exec(p.trim());if(!m||(!/^is/i.test(m[2])&&m[3]==null))fail('Mockup hanya mengerti filter sederhana, misalnya: status = \'paid\' AND total > 100000');
const c=col(t,m[1]),op=m[2].toLowerCase(),v=m[3]?.replace(/^'|'$/g,'').replace(/''/g,"'"),num=isNum(c[1]);
if(op.endsWith('like')){const re=new RegExp('^'+v.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/%/g,'.*').replace(/_/g,'.')+'$',op==='ilike'?'i':'');return r=>r[c[0]]!=null&&re.test(r[c[0]])}
return r=>{let a=r[c[0]];if(op==='is null')return a==null;if(op==='is not null')return a!=null;if(a==null)return false;const x=num?+a:String(a),y=num?+v:v;return op==='='?x===y:op==='>'?x>y:op==='<'?x<y:op==='>='?x>=y:op==='<='?x<=y:x!==y}});
return rows.filter(r=>cs.every(f=>f(r)))};
const sort=(rows,t,o)=>{if(!o.trim())return rows;const ks=o.split(',').map(p=>{const m=/^(\w+)(?:\s+(asc|desc))?$/i.exec(p.trim())||fail('ORDER BY tidak dikenali. Contoh: total DESC');const c=col(t,m[1]);return[c[0],/desc/i.test(m[2]||'')?-1:1,isNum(c[1])]});
return[...rows].sort((a,b)=>{for(const[k,d,n]of ks){const x=a[k],y=b[k];if(x===y)continue;if(x==null)return d;if(y==null)return-d;const z=n?x-y:x<y?-1:1;if(z)return z*d}return 0})};
const query=(q,cid)=>{const m=/^select (.+?) from (\w+)(?: where (.+?))?(?: order by (.+?))?(?: limit (\d+))?$/i.exec(bare(q));
if(!m)fail('Mockup hanya mengerti SELECT dari satu tabel. Di app asli, query ini dikirim ke server apa adanya.');
const t=m[2].toLowerCase();if(!T[t])fail(conn(cid).type==='my'?`Table '${conn(cid).db}.${m[2]}' doesn't exist`:`relation "${m[2]}" does not exist`,m[2]);
const cols=m[1].trim()==='*'?T[t].cols:m[1].split(',').map(x=>col(t,x.trim()));
let r=sort(filter(rowsOf(cid,t),t,m[3]||''),t,m[4]||'');if(m[5])r=r.slice(0,+m[5]);return{cols,rows:r,table:t}};

/* ---------- render ---------- */
const put=(el,h)=>{if(!el)return;const f=document.activeElement,k=el.contains(f)&&f.dataset?.a?[f.dataset.a,f.dataset.v]:0,y=el.scrollTop;el.innerHTML=h;el.scrollTop=y;
if(k)[...el.querySelectorAll('[data-a]')].find(b=>b.dataset.a===k[0]&&b.dataset.v===k[1])?.focus()};
let sayT=0;const say=m=>{$('say').textContent=m;clearTimeout(sayT);sayT=setTimeout(()=>$('say')&&($('say').textContent=''),5000)};

const rTree=()=>{let h='';
const nd=(d,k,ic,label,o={})=>`<div class="rw${sel===k?' on':''}" style="--d:${d}"${o.t?` data-dbl="${o.t}"`:''}${o.env?` data-env="${o.env}"`:''}>${o.leaf?`<span class="leaf">${i(ic)}${esc(label)}${o.s?`<small>${esc(o.s)}</small>`:''}</span>`:`<button type="button" data-a="tog" data-v="${k}" aria-expanded="${open.has(k)}">${i('caret-right','cv')}${i(ic,o.env?'env':'')}<span>${esc(label)}</span>${o.s?`<small>${esc(o.s)}</small>`:''}</button>`}${o.x||''}</div>`;
for(const c of conns){h+=nd(0,c.id,'database',c.name,{env:c.env,x:(c.ro?`<span title="Read-only">${i('lock-simple')}</span>`:'')+B('edit','pencil-simple','Edit koneksi '+c.name,{v:c.id,only:1,c:'ac'})});
if(!open.has(c.id))continue;if(ui.load===c.id){h+=`<div class="rw" style="--d:1"><span class="leaf">Memuat schema…</span></div>`;continue}
h+=nd(1,c.id+'/s','folder-simple',c.type==='pg'?'public':c.db);if(!open.has(c.id+'/s'))continue;
for(const t of Object.keys(T).sort((a,b)=>(T[a].view||0)-(T[b].view||0)||(a<b?-1:1))){const k=c.id+'/'+t,D=T[t];
h+=nd(2,k,D.view?'eye':'table',t,{t:c.id+'/'+t,x:B('ddl','code','Lihat DDL '+t,{v:k,only:1,c:'ac'})+B('otab','rows','Buka data '+t,{v:k,only:1,c:'ac'})});if(!open.has(k))continue;
const g=(n,ic,ls)=>{if(!ls.length)return;h+=nd(3,k+'/'+n,'folder-simple',n,{s:ls.length});if(open.has(k+'/'+n))for(const l of ls)h+=nd(4,'',l[2]||ic,l[0],{leaf:1,s:l[1]})};
g('kolom','columns',D.cols.map(x=>[x[0],typ(x[1],c),x[0]===D.pk?'key':x[2]?'link-simple':'columns']));
g('key','key',[...(D.pk?[[D.idx[0],D.pk]]:[]),...D.cols.filter(x=>x[2]).map(x=>[x[0],x[2],'link-simple'])]);
g('index','list-numbers',D.idx.map(x=>[x]))}}
put($('tree'),h||`<div class="msg">${i('plug','big')}<p>Belum ada koneksi.</p>${B('newconn','plus','Tambah koneksi',{c:'bd'})}</div>`)};

const TI={console:'terminal-window',table:'table',ddl:'code',erd:'graph'};
const pend=t=>t.kind==='table'?Object.keys(t.upd).length+Object.keys(t.del).length+t.ins.length:t.dirty||0;
const rTabs=()=>{put($('tabs'),tabs.map(t=>`<div class="tb1${t.id===act?' on':''}"><button type="button" data-a="tab" data-v="${t.id}" aria-current="${t.id===act}">${i(TI[t.kind])}${esc(t.name)}${pend(t)?'<span title="Ada perubahan yang belum disimpan">*</span>':''}</button>${B('close','x','Tutup '+t.name,{v:t.id,only:1})}</div>`).join('')+(conns.length?B('newcon','plus','Console baru',{only:1}):''));
const t=tab(),c=t&&conn(t.conn),a=$('app');if(c)a.dataset.env=c.env;else delete a.dataset.env;
$('fb').hidden=!c;$('fb').textContent=c?ENV[c.env]:'';$('ft').innerHTML=c?`<span>${esc(c.name)}</span><span>${DB[c.type].n}</span>${c.ro?`<span>${i('lock-simple')}Read-only</span>`:''}${c.ssh?`<span>${i('plugs-connected')}SSH</span>`:''}`:''};

const rBar=()=>{const t=tab(),c=conn(t.conn);
if(t.kind==='console'){const r=t.res?.st==='run';put($('tb'),B('run','play','Jalankan',{c:'go',off:r,t:'Jalankan statement di posisi kursor (Cmd+Enter)'})+B('stop','stop','Batalkan',{off:!r})+B('explain','tree-structure','Explain',{off:r})+`<span class="vr"></span><label>Transaksi <select id="tx" ${t.dirty||c.ro?'disabled':''}><option value="auto">Auto</option><option value="man"${t.tx==='man'?' selected':''}>Manual</option></select></label>`+B('commit','check','Commit',{off:!t.dirty,c:t.dirty?'bd':''})+B('rollback','arrow-u-up-left','Rollback',{off:!t.dirty,c:t.dirty?'bd':''})+`<span class="end"><label>${i('database','env')}<select id="cc" aria-label="Koneksi console" ${t.dirty?'disabled':''}>${conns.map(x=>`<option value="${x.id}"${x===c?' selected':''}>${esc(x.name)}</option>`).join('')}</select></label></span>`)}
else if(t.kind==='table'){const n=pend(t),D=T[t.table],ro=c.ro||D.view,cur=cell&&G&&G.cols[cell.c],fk=cur&&cur[2]&&G.rows[cell.r]?.v[cur[0]]!=null;
put($('tb'),B('reload','arrow-clockwise','Muat ulang',{only:1})+`<span class="vr"></span>`+B('addrow','plus','Tambah baris',{off:ro,only:1})+B('delrow','trash','Hapus baris terpilih',{off:ro||!cell,only:1})+B('setnull','prohibit','Isi NULL di sel terpilih',{off:ro||!cell,only:1})+B('revert','arrow-u-up-left','Batalkan semua perubahan',{off:!n,only:1})+B('preview','floppy-disk',n?`Submit ${n} perubahan`:'Submit',{off:!n,c:n?'go':''})+`<span class="vr"></span>`+B('gofk','link-simple','Buka relasi dari sel terpilih',{off:!fk,only:1})+B('copy','copy','Salin sel atau baris',{off:!cell,only:1})+B('export','export','Export',{only:1})+B('import','download-simple','Import CSV',{off:ro,only:1})+`<span class="end">${ro?i('lock-simple')+(D.view?'View tanpa primary key, read-only':'Koneksi read-only'):''}${B('pg','caret-left','Halaman sebelumnya',{v:-1,only:1,off:!t.page})}<span>${G?.total?`${t.page*100+1} sampai ${Math.min(t.page*100+100,G.total)} dari ${G.total}`:'0 baris'}</span>${B('pg','caret-right','Halaman berikutnya',{v:1,only:1,off:!G||(t.page+1)*100>=G.total})}</span>`)}};

const grid=(g,off=0)=>`<div class="gr" id="gr"><table><thead><tr><th class="g" scope="col" aria-label="Nomor baris">#</th>${g.cols.map(c=>{const ic=c[0]===T[g.table].pk?'key':c[2]?'link-simple':'';const l=(ic?i(ic):'')+c[0];return`<th scope="col" title="${typ(c[1],g.conn)}"${isNum(c[1])?' class="r"':''}>${g.edit!=null?`<button type="button" data-a="sort" data-v="${c[0]}">${l}${g.by===c[0]?' ▲':g.by===c[0]+' DESC'?' ▼':''}</button>`:l}</th>`}).join('')}</tr></thead><tbody>${g.rows.map((r,y)=>`<tr class="${r.k||''}${cell?.row&&cell.r===y?' sel':''}"><td class="g" data-r="${y}">${{mod:'~',ins:'+',del:'−'}[r.k]||''}${r.k==='ins'?'':off+y+1-g.ins}</td>${g.cols.map((c,x)=>{const v=r.v[c[0]];return`<td data-r="${y}" data-c="${x}" tabindex="${(cell?cell.r===y&&cell.c===x:!x&&!y)?0:-1}" class="${isNum(c[1])?'r':''}${r.ch?.[c[0]]!==undefined?' ch':''}">${v==null?`<span class="nul">${r.k==='ins'&&c[0]===T[g.table].pk?'otomatis':'NULL'}</span>`:esc(v)}${c[2]&&v!=null?`<button type="button" class="fk" data-a="fk" data-v="${c[2]}:${esc(v)}" tabindex="-1" aria-label="Buka ${c[2]} dengan id ${esc(v)}">${i('link-simple')}</button>`:''}</td>`}).join('')}</tr>`).join('')}</tbody></table>${g.rows.length?'':`<div class="msg">${i('funnel','big')}<p>Tidak ada baris yang cocok dengan filter ini.</p>${g.edit!=null?B('clearf','x','Hapus filter',{c:'bd'}):''}</div>`}</div>`;

const rTable=()=>{const t=tab(),c=conn(t.conn),D=T[t.table];let er='';G=null;
try{const all=sort(filter(rowsOf(t.conn,t.table),t.table,t.where),t.table,t.order),pk=D.pk;
const ins=t.page?[]:t.ins.map((v,n)=>({k:'ins',n,v}));
G={cols:D.cols,table:t.table,conn:c,total:all.length,ins:ins.length,by:t.order,edit:!(c.ro||D.view),rows:[...ins,...all.slice(t.page*100,t.page*100+100).map(r=>{const u=t.upd[r[pk]];return{o:r,v:{...r,...u},ch:u,k:t.del[r[pk]]?'del':u?'mod':''}})]}}catch(e){if(!e.msg)throw e;er=e.msg}
if(cell&&(!G||cell.r>=G.rows.length))cell=null;const sc=$('gr'),p=sc&&[sc.scrollTop,sc.scrollLeft];
$('gw').innerHTML=er?`<div class="bad" role="alert">${i('warning-circle')}<span>${esc(er)}</span></div>`:grid(G,t.page*100);if(p&&$('gr'))[$('gr').scrollTop,$('gr').scrollLeft]=p;rBar();rTabs()};

const rRes=()=>{const t=tab(),r=t.res,el=$('res');if(!el)return;G=null;
const P=[['hasil','table','Hasil'],['out','terminal-window','Output'],['plan','tree-structure','Explain'],['hist','clock-counter-clockwise','Riwayat']];
let inf='',b='';
if(t.pane==='hasil'){
if(!r)b=`<div class="msg">${i('play','big')}<p>Belum ada hasil. Tekan Cmd+Enter untuk menjalankan statement di posisi kursor.</p></div>`;
else if(r.st==='run')b=`<div class="msg"><p>Menjalankan query di ${esc(conn(t.conn).name)}, <span id="el" class="mono">0,0 detik</span></p>${B('stop','stop','Batalkan query',{c:'bd'})}</div>`;
else if(r.st==='stop')b=`<div class="msg">${i('prohibit','big')}<p>Query dibatalkan setelah ${r.t} detik. Session tetap terhubung.</p>${B('run','play','Jalankan lagi',{c:'bd'})}</div>`;
else if(r.st==='err')b=`<div class="msg" role="alert">${i('warning-circle','big')}<p class="mono">ERROR: ${esc(r.msg)}</p>${r.line?`<p>Baris ${r.line} di ${esc(t.name)}.</p>${B('goerr','caret-right','Ke posisi error',{c:'bd'})}`:''}</div>`;
else if(r.st==='done')b=`<div class="msg">${i('check-circle','big')}<p>${esc(r.msg)}</p></div>`;
else{const cut=!r.all&&r.rows.length>500;G={cols:r.cols,table:r.table,conn:conn(t.conn),ins:0,rows:(cut?r.rows.slice(0,500):r.rows).map(v=>({v}))};
b=(cut?`<div class="ban">${i('warning')}<span>Hasil dipotong di 500 baris.</span>${B('all','download-simple','Muat semua',{c:'bd'})}</div>`:'')+grid(G);inf=`<span>${cut?'500 baris pertama':r.rows.length+' baris'}, ${r.ms} ms</span>`+B('copy','copy','Salin sel atau baris terpilih',{only:1,off:!cell})+B('export','export','Export hasil',{only:1})}}
else if(t.pane==='out')b=t.log.length?`<ul class="log">${t.log.map(l=>`<li class="${l.ok?'':'bad0'}"><time>${l.at}</time>${i(l.ok?'check':'warning-circle')}<span>${esc(l.m)}</span></li>`).join('')}</ul>`:`<div class="msg"><p>Belum ada output. Pesan dari server muncul di sini setelah query dijalankan.</p></div>`;
else if(t.pane==='plan')b=t.plan?`<div class="plan">${t.plan.map(p=>`<div class="p" style="--d:${p[0]}"><span>${esc(p[1])}<em>${esc(p[2])}</em></span><span class="br"><i style="width:${p[3]/t.plan[0][3]*100}%"></i></span><span class="r">${String(p[3]).replace('.',',')} ms</span><span class="r">${p[4]} baris</span></div>`).join('')}<div class="tip">${i('warning')}<span>Seq Scan membaca seluruh tabel. Kalau query ini sering dipakai, index pada kolom filter bisa membantu. Angka waktu di mockup ini contoh.</span></div></div>`:`<div class="msg">${i('tree-structure','big')}<p>Tekan Explain untuk melihat rencana eksekusi statement di posisi kursor.</p></div>`;
else b=hist.length?`<ul class="log">${hist.map((h,n)=>`<li class="${h.ok?'':'bad0'}"><time>${h.at}</time>${i(h.ok?'check':'warning-circle')}<button type="button" data-a="usehist" data-v="${n}" title="Tempel ke console"><span>${esc(bare(h.sql))}</span></button><time>${esc(conn(h.conn)?.name||'')}, ${h.ms} ms</time></li>`).join('')}</ul>`:`<div class="msg"><p>Riwayat masih kosong.</p></div>`;
put(el,`<div class="tb">${P.map(p=>B('pane',p[1],p[2],{v:p[0],x:`aria-pressed="${t.pane===p[0]}"`})).join('')}<span class="end">${inf}</span></div>${b}`)};

let CW=7.8;
const rEd=()=>{const t=tab(),ta=$('ta');if(!ta)return;const s=t.text;$('hl').innerHTML=hi(s,t.res?.word)+'\n ';$('ln').textContent=s.split('\n').map((_,n)=>n+1).join('\n');
const st=stAt(s,t.pos),c=$('cur');if(st){const a=s.slice(0,st.s).split('\n').length-1,n=s.slice(st.s,st.e).split('\n').length;c.style.cssText=`top:${8+a*22}px;height:${n*22}px`}else c.style.cssText='display:none';rAC()};
const rAC=()=>{const el=$('ac');if(!AC){el.hidden=true;$('ta').removeAttribute('aria-activedescendant');return}const b=tab().text.slice(0,tab().pos).split('\n');el.hidden=false;el.style.left=(b.at(-1).length-AC.w.length)*CW+'px';el.style.top=8+b.length*22+'px';
el.innerHTML=AC.l.map((x,n)=>`<li role="option" id="o${n}" aria-selected="${n===AC.n}" data-a="acpick" data-v="${n}">${i(x[1])}${x[0]}<small>${x[2]}</small></li>`).join('');$('ta').setAttribute('aria-activedescendant','o'+AC.n)};
const suggest=()=>{const t=tab(),b=t.text.slice(0,t.pos),m=/(?:(\w+)\.)?(\w*)$/.exec(b);AC=null;if(!m[1]&&!m[2])return;
const st=stAt(t.text,t.pos),q=st?t.text.slice(st.s,st.e):'',al={};for(const x of q.matchAll(/\b(?:from|join|update)\s+(\w+)(?:\s+(?:as\s+)?(?!where|on|join|left|order|set|limit)(\w+))?/gi))if(T[x[1]]){al[x[1]]=x[1];if(x[2])al[x[2]]=x[1]}
const c=conn(t.conn),cs=n=>T[n].cols.map(x=>[x[0],x[0]===T[n].pk?'key':x[2]?'link-simple':'columns',typ(x[1],c)]);
let l=m[1]?(al[m[1]]?cs(al[m[1]]):[]):[...[...new Set(Object.values(al))].flatMap(cs),...Object.keys(T).map(n=>[n,T[n].view?'eye':'table',T[n].view?'view':'tabel']),...['SELECT','FROM','WHERE','ORDER BY','LIMIT','UPDATE','DELETE FROM'].map(k=>[k,'code','keyword'])];
const w=m[2].toLowerCase();l=l.filter(x=>x[0].toLowerCase().startsWith(w)&&x[0].toLowerCase()!==w).slice(0,7);if(l.length)AC={l,n:0,w:m[2]}};
const acPick=n=>{const t=tab(),x=AC.l[n][0],a=t.pos-AC.w.length;t.text=t.text.slice(0,a)+x+t.text.slice(t.pos);t.pos=a+x.length;AC=null;const ta=$('ta');ta.value=t.text;ta.focus();ta.setSelectionRange(t.pos,t.pos);rEd()};

const rMain=()=>{const t=tab(),m=$('main');G=null;cell=null;AC=null;rTabs();
if(!t){m.innerHTML=conns.length?`<div class="msg">${i('terminal-window','big')}<p>Tidak ada tab yang terbuka. Buka tabel dari explorer, atau mulai dari console.</p>${B('newcon','plus','Console baru',{c:'bd'})}</div>`:`<div class="msg">${i('plugs-connected','big')}<p>Hubungkan database pertamamu. Kueri mendukung PostgreSQL dan MySQL, dan password disimpan di Keychain.</p>${B('newconn','plus','Tambah koneksi',{c:'go'})}</div>`;return}
if(t.kind==='console'){m.innerHTML=`<div class="tb" id="tb"></div><div class="ed" id="ed"><pre class="ln" id="ln" aria-hidden="true"></pre><div class="wr"><div class="cur" id="cur"></div><pre class="hl" id="hl" aria-hidden="true"></pre><textarea id="ta" aria-label="Editor SQL" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off" rows="1" aria-controls="ac"></textarea><ul class="ac0" id="ac" role="listbox" aria-label="Saran" hidden></ul></div></div>${ui.res?'<div class="seph" role="separator" aria-label="Tinggi panel hasil" aria-orientation="horizontal" tabindex="0" data-sep="h"></div><div class="res" id="res"></div>':''}`;
$('ta').value=t.text;$('ta').setSelectionRange(t.pos,t.pos);rBar();rEd();rRes()}
else if(t.kind==='table'){m.innerHTML=`<div class="tb" id="tb"></div><div class="flt"><label>${i('funnel')}WHERE <input id="fw" value="${esc(t.where)}" placeholder="status = 'paid'" spellcheck="false" autocomplete="off"></label><label>${i('sort-ascending')}ORDER BY <input id="fo" value="${esc(t.order)}" placeholder="total DESC" spellcheck="false" autocomplete="off"></label></div><div id="gw" style="flex:1;display:flex;flex-direction:column;min-height:0"></div>`;rTable()}
else if(t.kind==='ddl'){m.innerHTML=`<div class="tb">${B('cpddl','copy','Salin DDL')}<span class="end">${i('lock-simple')}Hanya untuk dibaca</span></div><pre class="sql" style="flex:1" tabindex="0">${hi(ddl(t.table,conn(t.conn)))}</pre>`}
else m.innerHTML=`<div class="tb"><span class="end">Klik nama tabel untuk membuka datanya</span></div><div class="erd" tabindex="0" role="region" aria-label="Diagram relasi">${erd()}</div>`};
const render=()=>{$('body').classList.toggle('notree',!ui.tree);$('rt').setAttribute('aria-pressed',!!ui.tree);$('rr').setAttribute('aria-pressed',!!ui.res);rTree();rMain()};

const ddl=(t,c)=>{const D=T[t],my=c.type==='my';if(D.view)return`CREATE VIEW ${t} AS\nSELECT id, customer_id, total, created_at\nFROM orders\nWHERE status = 'pending';`;
return`CREATE TABLE ${t} (\n${[...D.cols.map(x=>`  ${x[0].padEnd(12)} ${typ(x[1],c)}${x[0]===D.pk?(my?' NOT NULL AUTO_INCREMENT':' GENERATED ALWAYS AS IDENTITY'):x[0]==='shipped_at'?'':' NOT NULL'}`),`  PRIMARY KEY (${D.pk})`,...D.cols.filter(x=>x[2]).map(x=>`  FOREIGN KEY (${x[0]}) REFERENCES ${x[2]} (id)`)].join(',\n')}\n);${D.idx.slice(1).map(x=>`\n\nCREATE ${x.endsWith('_key')?'UNIQUE ':''}INDEX ${x}\n  ON ${t} (${x.replace(t+'_','').replace(/_(idx|key)$/,'')});`).join('')}`};
const erd=()=>{const P={customers:[4,30],orders:[208,10],order_items:[412,60],products:[616,30]},W=160,y=(t,c)=>P[t][1]+28+T[t].cols.findIndex(x=>x[0]===c)*24+14;
const ln=(t,c,to,left)=>{const x1=P[t][0]+(left?0:W),x2=P[to][0]+(left?W:0),y1=y(t,c),y2=y(to,'id'),m=(x1+x2)/2,k=left?-9:9;return`<path d="M${x1} ${y1-6}L${x1+k} ${y1}L${x1} ${y1+6}M${x1} ${y1}H${m}V${y2}H${x2}M${x2-k} ${y2-6}v12" fill="none" stroke="var(--redup)" stroke-width="1.3"/>`};
return`<svg viewBox="0 0 784 264" role="group" aria-label="orders ke customers, order_items ke orders, order_items ke products">${ln('orders','customer_id','customers',1)}${ln('order_items','order_id','orders',1)}${ln('order_items','product_id','products',0)}${Object.entries(P).map(([t,[x,Y]])=>`<g transform="translate(${x} ${Y})"><rect width="${W}" height="${28+T[t].cols.length*24+6}" rx="4" fill="var(--panel)" stroke="var(--ctl)"/><g data-a="erdt" data-v="${t}" tabindex="0" role="button" aria-label="Buka data ${t}" style="cursor:pointer"><rect width="${W}" height="28" rx="4" fill="var(--select)"/><use href="#i-table" x="9" y="6" width="16" height="16" fill="var(--teks)"/><text x="32" y="19" fill="var(--teks)" font-weight="600">${t}</text></g>${T[t].cols.map((c,n)=>`<use href="#i-${c[0]===T[t].pk?'key':c[2]?'link-simple':'columns'}" x="10" y="${35+n*24}" width="13" height="13" fill="var(--redup)"/><text x="32" y="${46+n*24}" fill="var(--teks)">${c[0]}</text>`).join('')}</g>`).join('')}</svg>`};

/* ---------- eksekusi ---------- */
const now=()=>{const d=new Date();return pad(d.getHours())+':'+pad(d.getMinutes())};
const cur=t=>{const s=stAt(t.text,t.pos);return s?{...s,q:t.text.slice(s.s,s.e)}:null};
const run=(o={})=>{const t=tab();if(t?.kind!=='console'||t.res?.st==='run')return;const s=cur(t);if(!s)return say('Tulis query dulu di console.');
const c=conn(t.conn),q=bare(s.q),w=/^(insert|update|delete|alter|drop|truncate|create)\b/i.exec(q)?.[1].toUpperCase();
if(!c.ro&&/^(UPDATE|DELETE)$/.test(w)&&!/\bwhere\b/i.test(q)&&!o.ok)return dUnsafe(w,q);
clearTimeout(timer);cell=null;t.pane='hasil';t.res={st:'run'};if(!ui.res){ui.res=1;render()}rBar();rRes();rEd();
const t0=performance.now();clearInterval(tick);tick=setInterval(()=>{if($('el')&&tab()===t)$('el').textContent=((performance.now()-t0)/1000).toFixed(1).replace('.',',')+' detik'},100);t.t0=t0;
if(o.hold)return;
timer=setTimeout(()=>{clearInterval(tick);const ms=12+rnd(60);let ok=1,m;
try{if(w){if(c.ro)fail(c.type==='my'?'Cannot execute statement in a READ ONLY transaction':`cannot execute ${w} in a read-only transaction`);
if(t.tx==='man')t.dirty++;m=`${w} selesai${t.tx==='man'?', menunggu commit':''}. Di mockup, data contoh tidak diubah lewat console.`;t.res={st:'done',msg:m}}
else{const r=query(s.q,t.conn);t.res={st:'ok',ms,...r};m=`${r.rows.length} baris dalam ${ms} ms`}}
catch(e){if(!e.msg)throw e;ok=0;m='ERROR: '+e.msg;const k=e.word?s.q.search(new RegExp('\\b'+e.word+'\\b')):-1;t.res={st:'err',msg:e.msg,word:e.word,at:s.s+k,line:k<0?0:t.text.slice(0,s.s+k).split('\n').length}}
t.log.unshift({at:now(),ok,m});hist.unshift({sql:s.q,conn:t.conn,at:now(),ms,ok});if(tab()===t){rBar();rRes();rEd();rTabs()}},o.fast?0:700)};
const go=(t,o)=>{render();run({fast:1,...o})};

/* ---------- edit data ---------- */
const lit=(v,ty)=>v==null?'NULL':isNum(ty)?String(v):`'${String(v).replace(/'/g,"''")}'`;
const sqlOf=t=>{const D=T[t.table],ty=n=>D.cols.find(c=>c[0]===n)[1],l=['BEGIN;'];
for(const v of t.ins){const k=Object.keys(v).filter(x=>v[x]!=null);l.push(k.length?`INSERT INTO ${t.table} (${k.join(', ')})\nVALUES (${k.map(x=>lit(v[x],ty(x))).join(', ')});`:`INSERT INTO ${t.table} DEFAULT VALUES;`)}
for(const[id,u]of Object.entries(t.upd))if(!t.del[id])l.push(`UPDATE ${t.table} SET ${Object.entries(u).map(([k,v])=>`${k} = ${lit(v,ty(k))}`).join(', ')}\nWHERE ${D.pk} = ${id};`);
for(const id of Object.keys(t.del))l.push(`DELETE FROM ${t.table} WHERE ${D.pk} = ${id};`);return[...l,'COMMIT;'].join('\n')};
const setCell=(r,c,v)=>{const t=tab(),R=G.rows[r],[n,ty]=G.cols[c],pk=T[t.table].pk;
if(n===pk)return say('Primary key tidak bisa diedit dari grid.');if(v!=null&&isNum(ty)&&!/^-?\d+(\.\d+)?$/.test(v))return say(`Kolom ${n} harus angka.`);
if(R.k==='ins')t.ins[R.n][n]=v;else{const id=R.o[pk],u=t.upd[id]??={};if(String(R.o[n])===String(v)&&(R.o[n]==null)===(v==null))delete u[n];else u[n]=v;if(!Object.keys(u).length)delete t.upd[id]}};
const focusCell=()=>document.querySelector(`#gr td[data-r="${cell?.r}"][data-c="${cell?.c}"]`)?.focus();
const edit=td=>{if(!G?.edit)return tab().kind==='table'&&say('Tabel ini read-only.');const r=+td.dataset.r,c=+td.dataset.c,v=G.rows[r].v[G.cols[c][0]];if(G.cols[c][0]===T[tab().table].pk)return say('Primary key tidak bisa diedit dari grid.');
td.innerHTML=`<input aria-label="${G.cols[c][0]}" value="${esc(v)}" autocomplete="off">`;const n=td.firstChild;let done=0;n.focus();n.select();
const end=(k,f)=>{if(done)return;done=1;if(k&&!(v==null&&n.value===''))setCell(r,c,n.value);rTable();if(f)focusCell()};
n.onkeydown=e=>{e.stopPropagation();if(e.key==='Enter')end(1,1);if(e.key==='Escape'){e.preventDefault();end(0,1)}};n.onblur=()=>end(1)};
const pick=(r,c,row)=>{const o=cell;cell={r,c,row};const g=$('gr');if(!g)return;if(o){g.querySelector(`td[data-r="${o.r}"][data-c="${o.c}"]`)?.setAttribute('tabindex',-1);if(o.row)g.querySelector('tr.sel')?.classList.remove('sel')}
const td=g.querySelector(`td[data-r="${r}"][data-c="${c}"]`);td.tabIndex=0;if(row)td.parentNode.classList.add('sel');td.focus();if(tab().kind==='table')rBar();else for(const b of document.querySelectorAll('#res [data-a=copy]'))b.disabled=false};
const clip=(s,m)=>navigator.clipboard?.writeText(s).then(()=>say(m),()=>say('Browser menolak akses clipboard.'))??say('Clipboard tidak tersedia.');
const openT=(cid,t,w)=>{const x=!w&&tabs.find(y=>y.kind==='table'&&y.table===t&&y.conn===cid);if(x)act=x.id;else add(mkTable(cid,t,w));sel=cid+'/'+t;render()};

/* ---------- dialog ---------- */
const dlg=(h,c='')=>{const d=$('dlg');d.className=c;d.innerHTML=h;if(!d.open)d.showModal()};
const shut=()=>$('dlg').close();
const box=(ic,title,body,foot,c)=>dlg(`<h2 id="dt">${i(ic)}${title}</h2><div class="ct">${body}</div><div class="ft">${foot}</div>`,c);
const dUnsafe=(w,q)=>{const t=q.match(/^(?:update|delete from)\s+(\w+)/i)?.[1],n=T[t]&&!T[t].view?rowsOf(tab().conn,t).length:0;
box('warning',`${w} tanpa WHERE`,`<p>Statement ini mengenai ${n?`semua ${n} baris`:'semua baris'} di <span class="mono">${esc(t||'tabel')}</span> pada koneksi ${esc(conn(tab().conn).name)}.</p><pre class="sql pv">${hi(q)};</pre>`,`<span class="sp"></span>${B('shut','','Batal',{c:'bd',x:'autofocus'})}${B('force','warning',`Tetap jalankan ${w}`,{c:'bd'})}`)};
const dClose=t=>{const c=t.kind==='console';box('warning',c?'Transaksi belum di-commit':'Perubahan belum di-submit',`<p>${esc(t.name)} punya ${pend(t)} ${c?'perintah yang masih menunggu commit':'perubahan yang belum dikirim ke database'}. Kalau tab ditutup tanpa menyimpan, perubahan itu hilang.</p>`,`${B('shut','','Batal',{c:'bd',x:'autofocus'})}<span class="sp"></span>${B('drop','arrow-u-up-left',c?'Rollback lalu tutup':'Buang lalu tutup',{v:t.id,c:'bd'})}${B('keep','check',c?'Commit lalu tutup':'Submit lalu tutup',{v:t.id,c:'bd'})}`)};
const dPrev=()=>{const t=tab();box('floppy-disk',`Submit ${pend(t)} perubahan ke ${esc(conn(t.conn).name)}`,`<p>Semua statement dijalankan dalam satu transaksi. Kalau satu gagal, semuanya dibatalkan.</p><pre class="sql pv" style="max-height:320px" tabindex="0">${hi(sqlOf(t))}</pre>`,`${B('cpsql','copy','Salin SQL',{c:'bd'})}<span class="sp"></span>${B('shut','','Batal',{c:'bd'})}${B('submit','check','Submit',{c:'go'})}`);$('dlg').dataset.env=conn(t.conn).env};
const exp=()=>{const g=G,c=g.cols.map(x=>x[0]),r=g.rows.filter(x=>x.k!=='del').map(x=>x.v);if(EX==='json')return JSON.stringify(r.map(v=>Object.fromEntries(c.map(k=>[k,v[k]??null]))),null,2);
if(EX==='sql')return r.map(v=>`INSERT INTO ${g.table} (${c.join(', ')}) VALUES (${g.cols.map(x=>lit(v[x[0]],x[1])).join(', ')});`).join('\n');
const q=v=>v==null?'':/[",\n]/.test(v)?`"${String(v).replace(/"/g,'""')}"`:v;return[c.join(','),...r.map(v=>c.map(k=>q(v[k])).join(','))].join('\n')};
const dExp=()=>{if(!G)return;const s=exp();box('export',`Export ${G.rows.length} baris`,`<fieldset class="fm"><legend>Format</legend><div class="seg fl" style="flex-direction:row">${[['csv','CSV'],['json','JSON'],['sql','SQL INSERT']].map(x=>`<label><input type="radio" name="ex" value="${x[0]}"${EX===x[0]?' checked':''}>${x[1]}</label>`).join('')}</div></fieldset><p class="lead">Pratinjau</p><pre class="sql pv" tabindex="0">${esc(s.split('\n').slice(0,12).join('\n'))}</pre>`,`<span class="lead">Di app asli ada juga tombol simpan ke file.</span><span class="sp"></span>${B('shut','','Batal',{c:'bd'})}${B('cpexp','copy','Salin semua',{c:'bd'})}`)};
const parse=s=>{const l=s.trim().split(/\r?\n/).map(r=>[...r.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(m=>m[1]!=null?m[1].replace(/""/g,'"'):m[2].trim())),h=l.shift()||[];return{h,l}};
const dImp=()=>{const t=tab(),D=T[t.table],ex=D.cols.filter(c=>c[0]!==D.pk&&c[0]!=='shipped_at').map(c=>c[0]);IM??=t.table==='products'?'sku,name,price,stock\nSKU-1201,Kopi Kintamani 250g,68000.00,40\nSKU-1208,Teh Hijau 100g,31500.00,75':ex.join(',')+'\n';
box('download-simple',`Import CSV ke ${t.table}`,`<label class="fl" for="cf">File CSV<input id="cf" type="file" accept=".csv,text/csv" style="padding:3px"></label><label class="fl" for="ci" style="margin-top:12px">Atau tempel isinya, baris pertama adalah nama kolom<textarea id="ci" spellcheck="false">${esc(IM)}</textarea></label><p id="cm" class="st" style="margin-top:10px" aria-live="polite"></p>`,`<span class="lead">Baris masuk sebagai perubahan, belum langsung dikirim.</span><span class="sp"></span>${B('shut','','Batal',{c:'bd'})}${B('doimp','plus','Tambahkan ke grid',{c:'bd',x:'id="di"'})}`);impChk()};
const impChk=()=>{const D=T[tab().table],p=parse(IM),bad=p.h.filter(h=>!D.cols.some(c=>c[0]===h)),wr=p.l.findIndex(r=>r.length!==p.h.length||r.some((v,n)=>{const c=D.cols.find(x=>x[0]===p.h[n]);return c&&v&&isNum(c[1])&&!/^-?\d+(\.\d+)?$/.test(v)}));
const e=bad.length?`Kolom tidak ada di tabel: ${bad.join(', ')}`:!p.l.length?'Belum ada baris data.':wr>=0?`Baris ${wr+2} tidak cocok dengan tipe atau jumlah kolom.`:'';$('cm').className='st '+(e?'no':'ok');$('cm').innerHTML=i(e?'warning-circle':'check-circle')+`<span>${esc(e||`${p.l.length} baris siap, ${p.h.length} kolom cocok.`)}</span>`;$('di').disabled=!!e;return e?null:p};

/* koneksi */
const blank=()=>({id:null,name:'',type:'pg',host:'localhost',port:5432,user:'',db:'',ssl:'prefer',env:'lokal',sshPort:22});
const readF=()=>{const d=F.d;for(const k of['name','host','port','user','pass','db','ssl','ca','sshHost','sshPort','sshUser','sshKey'])if($('f-'+k))d[k]=$('f-'+k).value.trim();d.ssh=$('f-ssh').checked?1:0;d.ro=$('f-ro').checked?1:0;d.env=document.querySelector('[name=env]:checked').value};
const valF=()=>{const d=F.d,e=F.e={};if(!d.name)e.name='Isi nama koneksi.';else if(conns.some(c=>c.name===d.name&&c.id!==d.id))e.name='Nama ini sudah dipakai.';if(!d.host)e.host='Isi host, misalnya localhost.';if(!(+d.port>0&&+d.port<65536&&/^\d+$/.test(d.port)))e.port='Port 1 sampai 65535.';if(!d.user)e.user='Isi user database.';if(!d.db)e.db='Isi nama database.';if(d.ssh&&!d.sshHost)e.sshHost='Isi host SSH.';if(d.ssh&&!d.sshUser)e.sshUser='Isi user SSH.';return!Object.keys(e).length};
const dConn=(foc)=>{const d=F.d,e=F.e,D=DB[d.type];
const f=(k,l,w,o={})=>`<div class="fl ${w}"><label for="f-${k}">${l}</label><input id="f-${k}" type="${o.t||'text'}" value="${esc(d[k])}" placeholder="${esc(o.p)}" autocomplete="${o.t?'new-password':'off'}" spellcheck="false" ${o.n?'inputmode="numeric"':''} ${e[k]?'aria-invalid="true"':''} ${e[k]||o.h?`aria-describedby="h-${k}"`:''}>${e[k]||o.h?`<small id="h-${k}" class="${e[k]?'no':''}">${esc(e[k]||o.h)}</small>`:''}</div>`;
const ck=(k,l)=>`<label class="ck"><input type="checkbox" id="f-${k}"${d[k]?' checked':''}>${l}</label>`;
const st=F.t==='run'?`<span class="st">Menghubungi ${esc(d.host)}:${esc(d.port)}…</span>`:F.t==='ok'?`<span class="st ok">${i('check-circle')}<span>Terhubung. ${D.n}, database ${esc(d.db)} (simulasi).</span></span>`:F.t?`<span class="st no">${i('warning-circle')}<span>${esc(F.t)}</span></span>`:'<span class="st"></span>';
const top=document.querySelector('#dlg .ct')?.scrollTop||0;
dlg(`<h2 id="dt">${i('database')}Koneksi database</h2><div class="cn"><nav aria-label="Daftar koneksi">${conns.map(c=>`<button type="button" data-a="edit" data-v="${c.id}" data-env="${c.env}" aria-current="${c.id===d.id}">${i('database','env')}${esc(c.name)}</button>`).join('')}<button type="button" data-a="newconn" aria-current="${!d.id}">${i('plus')}Koneksi baru</button></nav>
<form class="ct" id="cform" novalidate>
<fieldset class="fm"><legend>Server</legend><div class="seg fl" style="flex-direction:row" role="radiogroup" aria-label="Jenis database">${Object.entries(DB).map(([k,v])=>`<label><input type="radio" name="type" value="${k}"${d.type===k?' checked':''}>${v.n}</label>`).join('')}</div>
${d.id?'':`<div class="fl"><label for="f-url">Tempel URL koneksi (opsional)</label><input id="f-url" placeholder="${d.type==='pg'?'postgresql':'mysql'}://user@host:${D.port}/database" autocomplete="off" spellcheck="false"><small>Isian di bawah terisi otomatis dari URL.</small></div>`}
${f('name','Nama koneksi','',{p:'toko_dev'})}${f('host','Host','w4')}${f('port','Port','w2',{n:1})}${f('user','User','w3')}${f('pass','Password','w3',{t:'password',p:d.id?'Tersimpan di Keychain':'',h:'Disimpan di Keychain, bukan di file config.'})}${f('db','Database','')}</fieldset>
<fieldset class="fm"><legend>Keamanan</legend><div class="fl w3"><label for="f-ssl">Mode SSL</label><select id="f-ssl">${D.ssl.map(s=>`<option${s===d.ssl?' selected':''}>${s}</option>`).join('')}</select></div>${/verify/i.test(d.ssl)?f('ca','File CA','w3',{p:'~/certs/ca.pem'}):''}
${ck('ssh','Lewat SSH tunnel')}${d.ssh?f('sshHost','Host SSH','w4',{p:'bastion.example.com'})+f('sshPort','Port SSH','w2',{n:1})+f('sshUser','User SSH','w3')+f('sshKey','Private key','w3',{p:'~/.ssh/id_ed25519'}):''}</fieldset>
<fieldset class="fm" style="margin:0"><legend>Lingkungan</legend><div class="seg fl" style="flex-direction:row" role="radiogroup" aria-label="Lingkungan">${Object.entries(ENV).map(([k,v])=>`<label data-env="${k}"><input type="radio" name="env" value="${k}"${d.env===k?' checked':''}>${i('database','env')}${v}</label>`).join('')}</div><small class="fl lead" style="font-size:13px">Menentukan warna tombol Jalankan, kursor, tab, dan status bar.</small>${ck('ro','Buka sebagai read-only')}</fieldset></form></div>
<div class="ft">${F.del?`<span class="st no">${i('warning-circle')}<span>Hapus koneksi ${esc(d.name)}? Password di Keychain ikut dihapus.</span></span>${B('delno','','Batal',{c:'bd'})}${B('delyes','trash','Hapus koneksi',{c:'bd'})}`:`${B('test','plugs-connected','Test koneksi',{c:'bd',off:F.t==='run'})}${st}${d.id?B('delask','trash','Hapus',{t:'Hapus koneksi ini'}):''}${B('shut','','Batal',{c:'bd'})}${B('savec','check','Simpan',{c:'go'})}`}</div>`,'lg');
$('dlg').dataset.env=d.env;document.querySelector('#dlg .ct').scrollTop=top;if(foc)(typeof foc==='string'?document.querySelector(foc):$('f-name'))?.focus()};
const openF=(c,foc=1)=>{clearTimeout(F?.tm);F={d:c?{...c}:blank(),e:{},t:null};if($('dlg').open)document.querySelector('#dlg .ct')?.scrollTo(0,0);dConn(foc)};
const test=()=>{readF();if(!valF()&&(F.e.host||F.e.port||F.e.user||F.e.db)){F.t=null;return dConn('[aria-invalid=true]')}F.e={};F.t='run';dConn('[data-a=shut]');const me=F;F.tm=setTimeout(()=>{if(F!==me||!$('dlg').open)return;readF();const d=F.d;F.t=/^(localhost|127\.0\.0\.1)$/.test(d.host)&&+d.port!==DB[d.type].port?`Koneksi ditolak di ${d.host}:${d.port}. Cek apakah server berjalan dan port-nya benar. Port bawaan ${DB[d.type].n} adalah ${DB[d.type].port}.`:'ok';dConn('[data-a=test]')},800)};

/* cari di mana saja */
const srItems=q=>{const c=tab()?.conn||conns[0]?.id,l=[];if(c)for(const t in T){l.push([t,T[t].view?'eye':'table',conn(c).name,()=>openT(c,t)]);for(const x of T[t].cols)l.push([`${t}.${x[0]}`,'columns',typ(x[1],conn(c)),()=>openT(c,t)])}
for(const t of tabs.filter(x=>x.kind==='console'))l.push([t.name,'terminal-window','console',()=>{act=t.id;render()}]);
l.push(['Tambah koneksi','plus','aksi',()=>openF()],['Console baru','terminal-window','aksi',A.newcon],['Diagram relasi','graph','aksi',A.erd],['Riwayat query','clock-counter-clockwise','aksi',A.hist]);q=q.toLowerCase();
return l.filter(x=>x[0].toLowerCase().includes(q)).sort((a,b)=>a[0].toLowerCase().indexOf(q)-b[0].toLowerCase().indexOf(q)||a[0].length-b[0].length).slice(0,40)};
const rSr=()=>{$('sl').innerHTML=SR.l.length?SR.l.map((x,n)=>`<li role="option" id="s${n}" aria-selected="${n===SR.n}" data-a="srpick" data-v="${n}">${i(x[1])}<span class="mono">${esc(x[0])}</span><small>${esc(x[2])}</small></li>`).join(''):'<li>Tidak ada yang cocok.</li>';$('sq').setAttribute('aria-activedescendant','s'+SR.n);$('s'+SR.n)?.scrollIntoView({block:'nearest'})};
const dSr=(q='')=>{SR={n:0,l:srItems(q)};dlg(`<h2 id="dt">${i('magnifying-glass')}Cari di mana saja</h2><div class="sr"><input id="sq" role="combobox" aria-expanded="true" aria-controls="sl" aria-label="Cari tabel, kolom, console, atau aksi" placeholder="Tabel, kolom, console, atau aksi" value="${esc(q)}" autocomplete="off" spellcheck="false"></div><ul class="srl" id="sl" role="listbox" aria-label="Hasil pencarian"></ul>`);$('sq').focus();rSr()};
const srPick=n=>{const f=SR.l[n]?.[3];if(f){shut();f()}};

/* ---------- aksi ---------- */
const killTab=id=>{const n=tabs.findIndex(t=>t.id===id);tabs.splice(n,1);if(act===id)act=tabs[Math.min(n,tabs.length-1)]?.id;render()};
const submit=t=>{const d=rowsOf(t.conn,t.table),pk=T[t.table].pk,n=pend(t);let mx=Math.max(0,...d.map(r=>r[pk]));for(const r of d)Object.assign(r,t.upd[r[pk]]);const left=d.filter(r=>!t.del[r[pk]]);for(const v of t.ins)left.unshift({...Object.fromEntries(T[t.table].cols.map(c=>[c[0],null])),...v,[pk]:++mx});data[t.conn][t.table]=left;t.upd={};t.del={};t.ins=[];say(`${n} perubahan tersimpan.`)};
const A={
tog(k){sel=k;const c=conn(k);if(open.has(k))open.delete(k);else{open.add(k);if(c){open.add(k+'/s');ui.load=k;setTimeout(()=>{if(ui.load===k){ui.load=0;rTree()}},450)}else if(k.split('/').length===2)open.add(k+'/kolom')}rTree()},
refresh(){const c=sel?.split('/')[0];if(!conn(c))return;open.add(c);ui.load=c;rTree();setTimeout(()=>{if(ui.load===c){ui.load=0;rTree();say('Schema dimuat ulang.')}},500)},
otab(k){const[c,t]=k.split('/');openT(c,t)},ddl(k){const[c,t]=k.split('/');sel=k;add({id:'t'+nid++,kind:'ddl',name:t+' (DDL)',table:t,conn:c});render()},
cpddl(){clip(ddl(tab().table,conn(tab().conn)),'DDL disalin.')},erd(){const c=tab()?.conn||conns[0]?.id;if(!c)return;const x=tabs.find(t=>t.kind==='erd'&&t.conn===c);if(x)act=x.id;else add({id:'t'+nid++,kind:'erd',name:'Relasi',conn:c});render()},erdt(t){openT(tab().conn,t)},
tab(id){act=id;render()},close(id){const t=tabs.find(x=>x.id===id);if(pend(t)){act=id;render();dClose(t)}else killTab(id)},drop(id){shut();killTab(id)},keep(id){const t=tabs.find(x=>x.id===id);if(t.kind==='table')submit(t);else say('Transaksi di-commit.');shut();killTab(id)},
newcon(){const c=tab()?.conn||conn(sel?.split('/')[0])?.id||conns[0]?.id;if(!c)return;add(mkConsole(c));render();$('ta').focus()},
run(){run()},force(){shut();run({ok:1})},stop(){const t=tab();if(t.res?.st!=='run')return;clearTimeout(timer);clearInterval(tick);t.res={st:'stop',t:((performance.now()-t.t0)/1000).toFixed(1).replace('.',',')};t.log.unshift({at:now(),ok:0,m:'Query dibatalkan oleh pengguna'});rBar();rRes()},
explain(){const t=tab(),s=cur(t);if(!s)return;try{const r=query(s.q,t.conn),n=rowsOf(t.conn,r.table).length,o=/order by (.+?)( limit|$)/i.exec(bare(s.q)),f=/where (.+?)( order| limit|$)/i.exec(bare(s.q)),a=[0,`Seq Scan on ${r.table}`,f?`Filter: ${f[1]}. Dibaca ${n} baris`:'Tanpa filter',2.8,r.rows.length];t.plan=o?[[0,'Sort','Urut: '+o[1],3.6,r.rows.length],[1,...a.slice(1)]]:[a];t.pane='plan'}catch(e){if(!e.msg)throw e;t.plan=null;t.pane='hasil';t.res={st:'err',msg:e.msg}}rRes()},
commit(){const t=tab();t.dirty=0;t.log.unshift({at:now(),ok:1,m:'COMMIT'});say('Transaksi di-commit.');rBar();rTabs()},rollback(){const t=tab();t.dirty=0;t.log.unshift({at:now(),ok:1,m:'ROLLBACK'});say('Transaksi dibatalkan.');rBar();rTabs()},
goerr(){const t=tab(),a=t.res.at;$('ta').focus();$('ta').setSelectionRange(a,a+t.res.word.length);t.pos=a;rEd()},all(){tab().res.all=1;rRes()},pane(p){const t=tab();t.pane=p;cell=null;rRes()},usehist(n){const t=tab(),s=hist[n].sql.trim();t.text=(t.text.trimEnd()+'\n\n'+s).trimStart();t.pos=t.text.length;$('ta').value=t.text;$('ta').focus();$('ta').setSelectionRange(t.pos,t.pos);rEd();$('ed').scrollTop=1e5;say('Query ditempel ke console.')},
acpick(n){acPick(+n)},srpick(n){srPick(+n)},
reload(){cell=null;rTable();say('Data dimuat ulang.')},addrow(){const t=tab();t.page=0;t.ins.unshift({});cell={r:0,c:1};rTable();$('gr').scrollTop=0;const td=document.querySelector('#gr td[data-r="0"][data-c="1"]');if(td)edit(td)},
delrow(){const t=tab(),R=G.rows[cell.r];if(R.k==='ins'){t.ins.splice(R.n,1);cell=null}else{const id=R.o[T[t.table].pk];if(t.del[id])delete t.del[id];else t.del[id]=1}rTable();focusCell()},setnull(){setCell(cell.r,cell.c,null);rTable();focusCell()},revert(){const t=tab();t.upd={};t.del={};t.ins=[];rTable();say('Semua perubahan dibatalkan.')},
preview(){dPrev()},submit(){submit(tab());shut();rTable()},cpsql(){clip(sqlOf(tab()),'SQL disalin.')},pg(v){tab().page+=+v;cell=null;rTable();$('gr').scrollTop=0},sort(c){const t=tab();t.order=t.order===c?c+' DESC':t.order===c+' DESC'?'':c;$('fo').value=t.order;t.page=0;rTable()},clearf(){const t=tab();t.where='';$('fw').value='';rTable()},
fk(v){const[t,id]=v.split(':');openT(tab().conn,t,`id = ${id}`)},gofk(){const c=G.cols[cell.c];A.fk(c[2]+':'+G.rows[cell.r].v[c[0]])},
copy(){if(!cell||!G)return;const r=G.rows[cell.r].v;cell.row?clip(G.cols.map(c=>r[c[0]]??'').join('\t'),'Baris disalin.'):clip(String(r[G.cols[cell.c][0]]??''),'Sel disalin.')},
export(){dExp()},cpexp(){clip(exp(),`${G.rows.length} baris disalin sebagai ${EX.toUpperCase()}.`);shut()},import(){IM=null;dImp()},doimp(){const p=impChk();if(!p)return;const t=tab();t.page=0;for(const r of p.l.reverse())t.ins.unshift(Object.fromEntries(p.h.map((h,n)=>[h,r[n]===''?null:r[n]])));shut();rTable();say(`${p.l.length} baris ditambahkan, belum di-submit.`)},
shut(){shut()},newconn(){openF()},edit(id){openF(conn(id))},test(){test()},delask(){readF();F.del=1;dConn('[data-a=delno]')},delno(){F.del=0;dConn('[data-a=delask]')},delyes(){const id=F.d.id;conns=conns.filter(c=>c.id!==id);tabs=tabs.filter(t=>t.conn!==id);if(!tab())act=tabs[0]?.id;shut();render();say('Koneksi dihapus.')},
savec(){readF();if(!valF())return dConn('[aria-invalid=true]');const d={...F.d,port:+F.d.port};delete d.pass;if(d.id)conns[conns.findIndex(c=>c.id===d.id)]=d;else{d.id='c'+Date.now();conns.push(d);open.add(d.id);open.add(d.id+'/s');sel=d.id;add(mkConsole(d.id))}shut();render();say(`Koneksi ${d.name} disimpan.`)},
search(){dSr()},hist(){let t=tab();if(t?.kind!=='console'){t=tabs.find(x=>x.kind==='console');if(!t)return A.newcon();act=t.id}ui.res=1;t.pane='hist';render()},
tree(){ui.tree^=1;render()},res(){ui.res^=1;render()},tour(n){tour(+n)}};

document.addEventListener('click',e=>{const b=e.target.closest('[data-a]');if(b){if(!b.disabled)A[b.dataset.a](b.dataset.v);return}
const td=e.target.closest('#gr td');if(td&&!e.target.closest('input')){td.dataset.c!=null?pick(+td.dataset.r,+td.dataset.c):pick(+td.dataset.r,0,1);return}
const w=e.target.closest('.leaf');if(!w&&AC&&!e.target.closest('#ed')){AC=null;if($('ac'))rAC()}});
document.addEventListener('mousedown',e=>{if(e.target.closest('#ac'))e.preventDefault()});
document.addEventListener('dblclick',e=>{const td=e.target.closest('#gr td[data-c]');if(td&&!e.target.closest('input,button'))return edit(td);const r=e.target.closest('[data-dbl]');if(r&&!e.target.closest('.ac'))A.otab(r.dataset.dbl)});
document.addEventListener('input',e=>{const x=e.target;if(x.id==='ta'){const t=tab();t.text=x.value;t.pos=x.selectionStart;if(t.res?.word)t.res.word=null;suggest();rEd()}else if(x.id==='sq'){SR={n:0,l:srItems(x.value)};rSr()}else if(x.id==='ci'){IM=x.value;impChk()}});
document.addEventListener('selectionchange',()=>{const x=$('ta'),t=tab();if(x&&document.activeElement===x&&t?.kind==='console'&&t.pos!==x.selectionStart){t.pos=x.selectionStart;AC=null;rEd()}});
document.addEventListener('change',e=>{const x=e.target,t=tab();if(x.id==='tx'){t.tx=x.value;say(x.value==='man'?'Perubahan baru tersimpan setelah Commit.':'Setiap statement langsung tersimpan.')}
else if(x.id==='cc'){t.conn=x.value;t.res=null;t.plan=null;rTabs();rBar();rRes()}
else if(x.id==='fw'||x.id==='fo'){t[x.id==='fw'?'where':'order']=x.value;t.page=0;cell=null;rTable()}
else if(x.name==='ex'){EX=x.value;dExp();document.querySelector('[name=ex]:checked').focus()}
else if(x.id==='cf'&&x.files[0])x.files[0].text().then(s=>{IM=s;$('ci').value=s;impChk()});
else if(x.name==='type'){readF();const d=F.d,o=DB[d.type],n=DB[x.value];if(+d.port===o.port)d.port=n.port;d.ssl=n.ssl[1];d.type=x.value;F.t=null;dConn('[name=type]:checked')}
else if(x.name==='env'){readF();if(x.value==='prod')F.d.ro=1;dConn('[name=env]:checked')}
else if(x.id==='f-ssh'||x.id==='f-ssl'){readF();dConn('#'+x.id)}
else if(x.id==='f-url'){readF();const m=/^(postgres(?:ql)?|mysql):\/\/(?:([^:@/]+)(?::([^@]*))?@)?([^:/?]+)(?::(\d+))?(?:\/([^?]*))?/.exec(x.value.trim()),d=F.d;if(!m)return say('URL tidak dikenali.');d.type=m[1]==='mysql'?'my':'pg';d.user=m[2]||d.user;d.pass=m[3]||d.pass;d.host=m[4];d.port=m[5]||DB[d.type].port;d.db=m[6]||d.db;d.ssl=DB[d.type].ssl[1];d.name||=d.db;F.e={};dConn('#f-name')}});
document.addEventListener('submit',e=>{e.preventDefault();if(e.target.id==='cform')A.savec()});
let sh=0;
document.addEventListener('keydown',e=>{const x=e.target,k=e.key,mod=e.metaKey||e.ctrlKey;
if(k==='Shift'&&!e.repeat){if(e.timeStamp-sh<350&&!$('dlg').open&&conns.length){sh=0;return dSr()}sh=e.timeStamp}else sh=0;
if(x.id==='ta'){if(mod&&k==='Enter'){e.preventDefault();AC=null;return run()}
if(AC){if(k==='ArrowDown'||k==='ArrowUp'){e.preventDefault();AC.n=(AC.n+(k==='ArrowDown'?1:AC.l.length-1))%AC.l.length;return rAC()}if((k==='Enter'||k==='Tab')&&!e.shiftKey){e.preventDefault();return acPick(AC.n)}if(k==='Escape'){AC=null;return rAC()}}return}
if(x.id==='sq'){if(k==='ArrowDown'||k==='ArrowUp'){e.preventDefault();SR.n=Math.max(0,Math.min(SR.l.length-1,SR.n+(k==='ArrowDown'?1:-1)));rSr()}else if(k==='Enter'){e.preventDefault();srPick(SR.n)}return}
if((x.id==='fw'||x.id==='fo')&&k==='Enter'){x.dispatchEvent(new Event('change',{bubbles:true}));return}
if(x.dataset?.a==='erdt'&&(k==='Enter'||k===' ')){e.preventDefault();return A.erdt(x.dataset.v)}
if(x.dataset?.sep){const d={ArrowUp:16,ArrowRight:16,ArrowDown:-16,ArrowLeft:-16}[k];if(d){e.preventDefault();size(x.dataset.sep,d)}return}
const td=x.closest?.('#gr td[data-c]');if(td&&x===td){const r=+td.dataset.r,c=+td.dataset.c,m={ArrowUp:[-1,0],ArrowDown:[1,0],ArrowLeft:[0,-1],ArrowRight:[0,1]}[k];
if(m){e.preventDefault();const a=r+m[0],b=c+m[1];if(a>=0&&b>=0&&a<G.rows.length&&b<G.cols.length)pick(a,b)}else if(k==='Enter'||k==='F2'){e.preventDefault();edit(td)}else if(mod&&k==='c'){cell??={r,c};A.copy()}else if((k==='Delete'||k==='Backspace')&&G.edit){e.preventDefault();cell={r,c};A.delrow()}}});
// ukuran panel
const SZ={v:290,h:350},size=(w,d,abs)=>{SZ[w]=w==='v'?Math.max(180,Math.min(440,abs??SZ.v+d)):Math.max(120,Math.min(560,abs??SZ.h+d));$('app').style.setProperty(w==='v'?'--tw':'--rh',SZ[w]+'px')};
document.addEventListener('pointerdown',e=>{const s=e.target.closest('[data-sep]');if(!s)return;e.preventDefault();s.setPointerCapture(e.pointerId);const w=s.dataset.sep,a=w==='v'?e.clientX:e.clientY,b=SZ[w];s.onpointermove=m=>size(w,0,w==='v'?b+m.clientX-a:b-m.clientY+a);s.onpointerup=s.onpointercancel=()=>{s.onpointermove=null}});
$('dlg').addEventListener('close',()=>{if($('dlg').open)return;delete $('dlg').dataset.env;F&&clearTimeout(F.tm)});

/* ---------- tur ---------- */
const con=(txt,cid='c1',o={})=>{reset();const t=tab();t.conn=cid;t.text=txt;t.pos=o.pos??txt.length;Object.assign(t,o.t);return t};
const tb=(cid,t,o={})=>{reset();open.add(cid);open.add(cid+'/s');const x=add(mkTable(cid,t));sel=cid+'/'+t;Object.assign(x,o);render();return x};
const some=()=>tb('c1','orders',{upd:{10482:{status:'paid'},10479:{total:'1890000.00'}},del:{10476:1},ins:[{customer_id:'3',total:'275000.00',status:'pending',created_at:'2026-12-25 09:10:00'}]});
const TOUR=[['v0.1, bisa query',[
['Console dan hasil',()=>{reset();go()}],
['Pertama kali dibuka',()=>{reset();conns=[];tabs=[];act=0;render()}],
['Tambah koneksi',()=>{reset();go();openF()}],
['Test koneksi gagal',()=>{reset();go();openF(conns[0],0);Object.assign(F.d,{port:5433});dConn();test()}],
['Database explorer',()=>{reset();open.add('c1/orders/key').add('c1/orders/index').add('c1/customers');go()}],
['Query berjalan',()=>{con('SELECT * FROM orders;');render();run({hold:1})}],
['Error di query',()=>{con("SELECT id, totl, status\nFROM orders\nWHERE status = 'paid';");go()}],
['Hasil dipotong 500 baris',()=>{con('SELECT * FROM orders;');go()}]]],
['v0.2, pengganti DBeaver',[
['Edit data tabel',some],
['Preview dan submit',()=>{some();dPrev()}],
['Filter dan urutan',()=>tb('c1','orders',{where:"status = 'paid' AND total > 3000000",order:'total DESC'})],
['MySQL',()=>{con('SELECT sku, name, stock\nFROM products\nWHERE stock < 60\nORDER BY stock;','c4');open=new Set(['c4','c4/s','c4/products','c4/products/kolom']);sel='c4/products';go()}],
['Transaksi manual',()=>{con("UPDATE orders SET status = 'paid'\nWHERE id = 10482;",'c2',{t:{tx:'man'}});go()}],
['Tutup tab belum commit',()=>{const t=con("UPDATE orders SET status = 'paid'\nWHERE id = 10482;",'c2',{t:{tx:'man',dirty:1}});render();dClose(t)}],
['UPDATE tanpa WHERE',()=>{con("UPDATE orders SET status = 'paid';",'c2');render();run()}],
['Production read-only',()=>{con('DELETE FROM orders WHERE id = 10482;','c3');go()}],
['Autocomplete',()=>{con('SELECT o.id, o.\nFROM orders o;','c1',{pos:15});render();$('ta').focus({preventScroll:true});$('ta').setSelectionRange(15,15);suggest();rEd()}],
['Riwayat query',()=>{reset();A.hist()}],
['Export',()=>{reset();go();setTimeout(dExp,30)}]]],
['v0.3, senyaman DataGrip',[
['SSH tunnel',()=>{reset();go();openF(conns[1],0);$('f-ssh').scrollIntoView({block:'center'})}],
['Cari di mana saja',()=>{reset();go();dSr('cust')}],
['Lompat foreign key',()=>{reset();add(mkTable('c1','orders'));openT('c1','customers','id = 3')}],
['Lihat DDL',()=>{reset();A.ddl('c1/orders')}],
['Explain',()=>{reset();render();A.explain()}],
['Import CSV',()=>{tb('c1','products');A.import()}],
['Diagram relasi',()=>{reset();A.erd()}]]]];
const flat=TOUR.flatMap(g=>g[1]);
const tour=n=>{for(const b of document.querySelectorAll('.tour button'))b.setAttribute('aria-current',+b.dataset.v===n);flat[n][1]()};
let n0=0;$('tour').innerHTML=TOUR.map(g=>`<div><h2>${g[0]}</h2><ul>${g[1].map(x=>`<li><button type="button" data-a="tour" data-v="${n0++}">${x[0]}</button></li>`).join('')}</ul></div>`).join('');
$('rail').innerHTML=`<button type="button" id="rt" data-a="tree" aria-label="Tampilkan explorer" title="Tampilkan explorer">${i('sidebar-simple')}</button><button type="button" id="rr" data-a="res" aria-label="Tampilkan panel hasil" title="Tampilkan panel hasil">${i('rows')}</button><span class="vr" style="width:18px;height:1px;margin:3px 0"></span>`+B('search','magnifying-glass','Cari di mana saja (Shift dua kali)',{only:1})+B('hist','clock-counter-clockwise','Riwayat query',{only:1})+B('erd','graph','Diagram relasi',{only:1});
$('sideh').innerHTML='<b>Database</b>'+B('newconn','plus','Tambah koneksi',{only:1})+B('newcon','terminal-window','Console baru',{only:1})+B('refresh','arrow-clockwise','Muat ulang schema',{only:1});

/* ---------- spesifikasi ---------- */
const lum=h=>{const v=[1,3,5].map(k=>parseInt(h.slice(k,k+2),16)/255).map(x=>x<=.03928?x/12.92:((x+.055)/1.055)**2.4);return .2126*v[0]+.7152*v[1]+.0722*v[2]};
const cr=(a,b)=>{const[x,y]=[lum(a),lum(b)].sort((p,q)=>q-p);return((x+.05)/(y+.05)).toFixed(1).replace('.',',')+':1'};
const sw=l=>l.map(x=>`<div style="background:${x[1]}"><b>${x[0]}</b><code>${x[1]}</code>${x[2]}${x[3]?', '+cr(x[1],'#DCE1DD'):''}</div>`).join('');
$('swc').innerHTML=sw([['Lokal','#4DB8A8','Teal, tenang. Bebas bereksperimen.'],['Staging','#E3AE4A','Kuning, perlu perhatian.'],['Production','#F07A6E','Merah, read-only secara default. Menulis harus dibuka dengan sengaja.']]);
$('swn').innerHTML=sw([['Editor','#1A1D1B','Editor dan isi grid',1],['Panel','#232725','Tree, toolbar, dialog',1],['Terangkat','#2E3330','Hover dan menu',1],['Terpilih','#343B37','Baris atau tab terpilih',1],['Garis','#3A413D','Pemisah panel',1]]);
$('swe').innerHTML=sw([['+ Baris baru','#24332A','Hijau tua dan tanda tambah',1],['~ Sel diubah','#24465E','Biru dan tanda gelombang',1],['− Baris dihapus','#3A2826','Merah tua, dicoret, dan tanda kurang',1]]);
$('sws').innerHTML=[['SELECT','#DCE1DD','Keyword, tebal'],["'pending'",'#A9C48C','String'],['250000','#8FB8DC','Angka'],['now()','#C9A9D6','Fungsi'],['-- catatan','#8E9891','Komentar, miring']].map((x,n)=>`<div style="background:var(--editor)"><b style="color:${x[1]};font:${n===4?'italic 400':n?'400':'600'} 20px var(--mono)">${x[0]}</b><code>${x[1]}</code>${x[2]}, ${cr(x[1],'#1A1D1B')}</div>`).join('');
$('ics').innerHTML=[['database','Koneksi'],['folder-simple','Schema dan grup'],['table','Tabel'],['eye','View'],['columns','Kolom'],['key','Primary key'],['link-simple','Foreign key'],['list-numbers','Index'],['terminal-window','Console'],['code','DDL'],['graph','Diagram relasi'],['tree-structure','Explain'],['play','Jalankan'],['stop','Batalkan'],['check','Commit'],['arrow-u-up-left','Rollback'],['floppy-disk','Submit perubahan'],['funnel','Filter WHERE'],['sort-ascending','ORDER BY'],['plugs-connected','Test koneksi, SSH'],['lock-simple','Read-only'],['clock-counter-clockwise','Riwayat'],['export','Export'],['download-simple','Import']].map(x=>`<li>${i(x[0])}${x[1]}</li>`).join('');

tour(0);
const meas=()=>{const s=document.createElement('span');s.style.cssText='position:absolute;visibility:hidden;font:13px var(--mono)';s.textContent='0'.repeat(50);$('app').append(s);CW=s.getBoundingClientRect().width/50||CW;s.remove()};
meas();document.fonts?.ready.then(meas);
}
