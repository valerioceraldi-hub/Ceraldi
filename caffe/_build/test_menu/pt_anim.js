// Passaggi animati tra schermate, indietro veloce (niente scrollRestoration manual), popup «in primo piano» con listino prodotti.
const {chromium}=require('playwright');
(async()=>{const b=await chromium.launch();let f=0;const ok=(n,c)=>{console.log((c?'OK  ':'FAIL ')+n);if(!c)f++;};
const apri=async(dir,opt)=>{const p=await b.newPage(Object.assign({viewport:{width:390,height:700}},opt||{}));p._err=[];p.on('pageerror',e=>p._err.push(e.message));
 await p.route('**/*',r=>/^file:/.test(r.request().url())?r.continue():r.abort());await p.goto('file://'+process.cwd()+'/'+dir+'/index.html');await p.addStyleTag({content:'#app{padding-bottom:1800px}'});return p;};
const vt=p=>p.evaluate(()=>document.documentElement.getAttribute('data-vt'));const y=p=>p.evaluate(()=>Math.round(scrollY));
let p=await apri('out');
ok('scrollRestoration lasciata al browser (auto)',await p.evaluate(()=>history.scrollRestoration)==='auto');
await p.locator('.tav').first().scrollIntoViewIfNeeded();await p.waitForTimeout(100);const y0=await y(p);
await p.locator('.tav').first().click();ok('avanti: passaggio animato «av»',await vt(p)==='av');
await p.waitForTimeout(600);ok('avanti: animazione finita',await vt(p)===null);ok('avanti: sezione in cima',await p.locator('.sezv').count()===1&&await y(p)===0);
ok('nessuno scorrimento orizzontale',await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
await p.locator('.ind').first().click();await p.waitForTimeout(30);ok('‹ Menu: passaggio animato «ind»',await vt(p)==='ind');
await p.waitForTimeout(600);ok('‹ Menu: home alla stessa posizione '+await y(p)+'/'+y0,Math.abs(await y(p)-y0)<=2&&await p.locator('.sezv').count()===0);
// scorrimento del dito: il telefono ha già animato (hasUAVisualTransition) → cambio immediato, senza animazione nostra
await p.locator('.tav').first().click();await p.waitForTimeout(600);
const sw=await p.evaluate(()=>{history.replaceState(Object.assign({},history.state),'');const st={vista:'home',y:123};const e=new PopStateEvent('popstate',{state:st,hasUAVisualTransition:true});
 window.dispatchEvent(e);return {vt:document.documentElement.getAttribute('data-vt'),home:!document.querySelector('.sezv'),ua:'hasUAVisualTransition' in e};});
ok('dito: niente seconda animazione',sw.vt===null);ok('dito: schermata cambiata subito (stesso istante)',sw.home);ok('browser segnala hasUAVisualTransition',sw.ua);
// cambio di #indirizzo: immediato
await p.goto(p.url().split('#')[0]+'#s-1');ok('#indirizzo: nessuna animazione',await vt(p)===null);await p.waitForTimeout(100);ok('#indirizzo: sezione mostrata',await p.locator('.sezv').count()===1);
ok('senza errori JS '+p._err.join('|'),p._err.length===0);await p.close();
p=await apri('out',{reducedMotion:'reduce'});await p.locator('.tav').first().click();ok('riduci movimento: nessuna animazione',await vt(p)===null&&await p.locator('.sezv').count()===1);await p.close();
// popup «in primo piano» con prodotti: listino
p=await apri('out_pp');await p.waitForTimeout(300);
ok('popup aperto',await p.locator('#velo .foglio.pp').count()===1);ok('popup: 3 prodotti in listino',await p.locator('#velo .pp .pv').count()===3);
const cl=await p.evaluate(()=>{const s=document.querySelector('#velo .pp .pv small');return s.scrollHeight<=s.clientHeight+1&&getComputedStyle(s).webkitLineClamp!=='2';});ok('popup: descrizione intera (non tagliata)',cl);
ok('popup: prezzo e Aggiungi',await p.locator('#velo .pp .pv .prz').count()===3&&await p.locator('#velo .pp .pv .r .btn, #velo .pp .pv .r .tag').count()===3);
await p.locator('#velo .pp .pv [data-aggiungi]').first().click();ok('popup: Aggiungi mette in ordinazione',await p.locator('#ord').count()===1);
ok('popup: niente scorrimento orizzontale',await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
await p.screenshot({path:'/tmp/pp_listino.png'});
ok('senza errori JS '+p._err.join('|'),p._err.length===0);
await b.close();process.exit(f?1:0)})();
