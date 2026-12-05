(()=>{
 const F=window.__fb;
 const {sleep,clean,vtext,waitFor,dismissRestore}=F;
 const parseArticle=(a,log)=>{
  const labels=[...a.querySelectorAll('[aria-label]')].map(e=>e.getAttribute('aria-label'));
  const {t,sender,text}=F.parseLabel(labels);
  const ar=a.getBoundingClientRect();
  const probe=[...a.querySelectorAll('[dir=auto],img,video')].map(e=>e.getBoundingClientRect()).find(r=>r.width>=3&&r.height>=6);
  // null = could not tell from layout (e.g. no visible bubble)
  const mine=probe?(probe.right>=ar.right-25&&probe.left>ar.left+ar.width*0.2):null;
  const att=[];
  for(const i of a.querySelectorAll('img')){if(i.clientWidth>=80&&!/emoji\.php/.test(i.src))att.push('img');}
  if(a.querySelector('video'))att.push('video');
  if(!att.length)for(const l of a.querySelectorAll('a[href*="/messenger_media"],a[download],a[href*="attachment"]'))att.push('file');
  const re=[];
  for(const l of labels){const r=/^(\d+)[^;]*?(\S+);/.exec(l);if(r&&/emoji|cảm xúc|reaction|réaction/i.test(l))re.push(r[2]+(+r[1]>1?r[1]:''));}
  const idEl=a.querySelector('[data-message-id]');
  return {id:idEl?idEl.getAttribute('data-message-id'):'',t,from:mine===true?'me':sender,sender,mine,text,att:[...new Set(att)].join(','),re:re.join('')};
 };
 window.__fb.parseMessage=parseArticle;
 const scrolls=p=>p.scrollHeight>p.clientHeight+20&&/auto|scroll/.test(getComputedStyle(p).overflowY);
 // Facebook now keeps the scroll container INSIDE the chat grid and the
 // message log (live 2026-11-29: grid 110px tall, inner div 1160px of rows),
 // not around them. An upward-only search found nothing, so the chat scan
 // never scrolled past the rows mounted at first (14 or 23, by window size)
 // and a history read never left the first window (27 messages). Ancestors
 // still win; failing them, the tallest scrollable descendant is the list.
 const scroller=log=>{
  let p=log;while(p&&p!==document.body){if(scrolls(p))return p;p=p.parentElement;}
  let best=null;
  if(log&&log.querySelectorAll)for(const e of log.querySelectorAll('div'))if(scrolls(e)&&(!best||e.scrollHeight>best.scrollHeight))best=e;
  return best;
 };
 window.__fb.scroller=scroller;
 // Scroll a (virtualized) log to its newest rows and wait until its last row stops changing, so the
 // caller never works on rows that were mounted before the jump.
 window.__fb.settleBottom=async(log,checks,gap)=>{
  const sc=scroller(log);
  let lastEl=null,stable=0;
  for(let i=0;i<30&&stable<checks;i++){
   if(sc)sc.scrollTop=sc.scrollHeight;else window.scrollTo(0,document.body.scrollHeight);
   await window.__fb.sleep(gap);
   const cur=[...log.querySelectorAll('[role=article]')].pop();
   if(cur&&cur===lastEl)stable++;else{stable=0;lastEl=cur;}
  }
  return stable>=checks;
 };
 F.threadReady=async()=>{
  await dismissRestore();
  const t0=Date.now();
  // ready once messages render, or (empty/new conversation) once the composer has been there a moment
  const ok=await waitFor(async()=>{await dismissRestore();return document.querySelector('[role=log] [role=article] [aria-label]')||(location.pathname.startsWith('/messages')&&(document.querySelector('[role=textbox][contenteditable=true]')||F.e2eeContinue())&&Date.now()-t0>2500)},15000);
  return !!ok;
 };
 const snapshot=log=>{
  const out=[];
  for(const e of log.querySelectorAll('[role=article],[data-scope=date_break]')){
   if(e.getAttribute('data-scope')==='date_break'){out.push({d:clean(e.innerText)});continue;}
   if(e.closest('[role=article]')!==e)continue;
   out.push(parseArticle(e,log));
  }
  return out;
 };
 F.read=async n=>{
  const log=document.querySelector('[role=log]');
  if(!log)return {msgs:[]};
  const sc=scroller(log);
  const toBottom=()=>{if(sc)sc.scrollTop=sc.scrollHeight;else window.scrollTo(0,document.body.scrollHeight);};
  const labelled=()=>[...log.querySelectorAll('[role=article]')].slice(-4).every(a=>a.querySelector('[aria-label]'));
  // a reused tab may still be scrolled up from an earlier history read: capture the newest rows
  await F.settleBottom(log,2,200);
  await waitFor(labelled,6000,100);
  const msgCount=l=>l.filter(m=>!m.d).length;
  let acc=snapshot(log);
  let prev=-1,complete=false,lastGrow=Date.now();
  // a full-history read (--all passes a huge n) needs far more scroll rounds
  // than a page; the round cap scales with what was asked for
  const maxRounds=n>500?600:60;
  // scroll up until enough history is mounted; rows that get unmounted on the way stay in `acc`
  for(let i=0;i<maxRounds&&msgCount(acc)<n+3;i++){
   await dismissRestore();
   const have=msgCount(acc);
   if(have!==prev){prev=have;lastGrow=Date.now();}
   // BlindFB #33: Messenger can take seconds to fetch the next history
   // chunk after the scroll reaches the top. Four unchanged rounds (~1s)
   // proved only the first mounted window (27 messages) and called it the
   // whole conversation. Like the chat scan (#32), completeness needs a
   // sustained window with no growth AND nothing still loading, while the
   // scroll stays pinned to the top so the fetch stays asked. The window
   // was 3.5s; #35 showed a slower account still fetching past it (the
   // same 27 messages), so it is 8s now.
   let loading=false;try{loading=F.pageLoading(log);}catch(_){}
   if(!loading&&Date.now()-lastGrow>=8000){complete=true;break;}
   if(sc)sc.scrollTop=0;else window.scrollTo(0,0);
   await sleep(250);
   await waitFor(labelled,3000,100);
   acc=F.mergeChunks(snapshot(log),acc);
  }
  toBottom(); // leave the thread where `send` and the next `read` expect it
  const out=acc;
  // layout is authoritative; the sender name only decides messages whose layout was unreadable
  const selfNames=new Set(out.filter(m=>m.mine===true&&m.sender).map(m=>m.sender));
  for(const m of out)if(!m.d&&m.mine===null&&selfNames.has(m.sender))m.from='me';
  let msgs=0;const res=[];
  let first=0;
  for(let i=out.length-1;i>=0;i--){first=i;res.push(out[i]);if(!out[i].d&&++msgs>=n)break;}
  // keep the nearest date header above the oldest returned message
  for(let j=first-1;j>=0;j--)if(out[j].d){if(j!==first)res.push(out[j]);break;}
  return {msgs:res.reverse(),complete};
 };
 // The page can keep more than one chat grid mounted at once: the inbox
 // grid stays in the document while the archived view's grid mounts beside
 // it, and every first-grid lookup then reads the inbox forever, however
 // long it waits (BlindFB #30, third report — the row-replacement wait
 // could never pass on such a page). The archived view's grid is the one
 // whose own label names it; grid identity, not document order, decides.
 const ARCHIVE_STEM=/archiv|archiw|архив|lưu trữ/i;
 const allGrids=()=>{const all=[...document.querySelectorAll('[role=grid]')];const one=document.querySelector('[role=grid]');if(one&&!all.includes(one))all.unshift(one);return all;};
 const archivedGrid=()=>allGrids().find(g=>ARCHIVE_STEM.test(g.getAttribute('aria-label')||''))||null;
 F.archivedGrid=archivedGrid;
 // Facebook retired the /messages/archived/ route — it now serves the
 // "content isn't available" page, with no list at all. The archived view
 // only opens from the inbox, through the "Settings, help and more" menu.
 // Arrival is proven by the pane itself (its heading or its grid carries
 // the archived name), never by the URL, which does not change.
 F.openArchived=async()=>{
  await dismissRestore();
  const STEM=ARCHIVE_STEM;
  const arrived=()=>{if(archivedGrid())return true;return [...document.querySelectorAll('h1')].some(h=>STEM.test(clean(h.innerText)));};
  F.archivedArrived=arrived;
  // The pane's heading and label flip to the archived name before its rows
  // do: the same grid element still shows the inbox rows for a beat, and a
  // scan taken then returns the inbox as if it were the archived list
  // (BlindFB #27). Wait until the row set stops changing while the pane
  // still proves itself archived. An empty archived list has no rows to
  // settle: its empty signature is stable at once.
  // Rows are read from the archived view's own grid when it can be told
  // apart. Several mounted grids with none of them labelled archived is
  // ambiguous — a null signature, which never settles, so the refusal
  // below names the grids instead of returning some other view's rows.
  // No grid at all keeps the empty signature the settle has always used.
  const rowsSig=()=>{const all=allGrids();const g=archivedGrid()||(all.length===1?all[0]:null);if(!g)return all.length?null:'';return [...g.querySelectorAll('[role=row] a[href*="/t/"]')].map(a=>a.getAttribute('href')).join('|');};
  const gridNames=()=>JSON.stringify(allGrids().map(g=>g.getAttribute('aria-label')));
  // Stability alone is not proof (BlindFB #30): the inbox rows can sit
  // unchanged for well over a second under the flipped archived heading
  // before Facebook swaps them, so a stable-signature wait still returns
  // the inbox. A chat is either archived or in the inbox, never both, so
  // when the inbox rows were seen before opening the view, the archived
  // list has only arrived once the row set no longer equals that inbox
  // signature — and then stays put. No pre-open signature (the view was
  // already open) falls back to stability alone.
  const settleRows=async(excludeSig)=>{let prev=null,stable=0;for(let i=0;i<40;i++){if(!arrived())return false;const sig=rowsSig();if(sig===null){stable=0;prev=null;await sleep(250);continue;}const fresh=!excludeSig||sig!==excludeSig;if(fresh&&sig===prev){if(++stable>=3)return true;}else{stable=0;prev=sig;}await sleep(250);}return false;};
  if(arrived()){if(await settleRows(null))return {ok:true};return {err:'the Archived chats view looks open but its list could not be verified — refusing to read it; grids on the page: '+gridNames()};}

  const inboxSig=rowsSig();
  const SETTINGS=/settings|paramètres|cài đặt|настрой|nastaven|seaded/i;
  const buttons=await waitFor(async()=>{
   await dismissRestore();
   const choices=[...document.querySelectorAll('button,[role=button]')].filter(b=>F.visible(b)&&SETTINGS.test(b.getAttribute('aria-label')||''));
   return choices.length?choices:null;
  },12000,100)||[];
  let menuSeen=[];
  for(const b of buttons){
   F.press(b);
   const item=await waitFor(()=>[...document.querySelectorAll('[role=menuitem]')].find(i=>F.visible(i)&&STEM.test(clean(i.innerText))),4000);
   if(!item){menuSeen=[...document.querySelectorAll('[role=menuitem]')].map(i=>clean(i.innerText)).filter(Boolean);F.press(b);await sleep(300);continue;}
   F.press(item);
   const ok=await waitFor(()=>arrived()||null,10000);
   if(ok){if(await settleRows(inboxSig))return {ok:true};return {err:'the Archived chats view opened but its list never replaced the inbox rows — refusing to read the inbox as archived chats; grids on the page: '+gridNames()};}

   return {err:'the Archived chats view did not open after choosing it from the inbox settings menu'};
  }
  return {err:'no Archived chats entry found in the inbox settings menu'+(menuSeen.length?'; menu: '+JSON.stringify(menuSeen):' (no settings button found)')};
 };
 F.chats=async(n,archived)=>{
  await dismissRestore();
  // An archived scan must read the archived view's own grid: with both
  // grids mounted, the first grid in the document can be the inbox, and
  // its rows are not archived chats however settled they look (#30).
  // The labelled grid wins, but a page with exactly one grid mounted has
  // no other list it could be: openArchived already proved the pane is
  // the archived view (its heading can carry the name when the grid
  // itself is unlabelled or labelled in a language the stem misses),
  // and rowsSig in openArchived settles on that same single grid. A pick
  // stricter than the settle could only ever answer "no chat list" on
  // such a page (BlindFB #31).
  const pick=()=>{if(!archived)return document.querySelector('[role=grid]');const labelled=archivedGrid();if(labelled)return labelled;const all=allGrids();return all.length===1?all[0]:null;};
  let g=await waitFor(async()=>{await dismissRestore();const g=pick();return g&&g.querySelector('[role=row] a[href*="/t/"]')&&g},15000);
  if(!g){
   // A view with nothing in it (an archived list nobody has archived into yet)
   // mounts the grid but never a row: that is an empty list, not a broken page.
   // Only a settled grid counts — one still loading may yet grow its rows.
   const empty=await waitFor(()=>{const e=pick();return e&&!F.pageLoading(e)&&e},5000);
   if(empty)return {chats:[],complete:true};
   if(archived)return {err:'no chat list; grids on the page: '+JSON.stringify(allGrids().map(g=>g.getAttribute('aria-label')))};
   return {err:'no chat list'};
  }
  const sc=scroller(g)||g.parentElement;
  if(sc){sc.scrollTop=0;await sleep(400);}
  const atBottom=()=>!sc||sc.scrollTop+sc.clientHeight>=sc.scrollHeight-2;
  const seen=new Map();
  let stallSince=0,prevSeen=-1,prevTop=-1,complete=false,bottomSeen=-1,bottomH=-1,bottomSince=0;
  const t0=Date.now();
  // time-budgeted, not iteration-budgeted: a large account must actually be scanned, not truncated early.
  // 60s, not 20s: on a slow account the scan spends most of its time waiting
  // out the settle windows below, and 20s ran out mid-list (BlindFB #35).
  // A scrolling scan reads ~4 rows a second live, so 60s also lets a
  // 100-chat ask (chats --active) finish; a name lookup asks twice, 120s,
  // under the 150s command limit.
  while(Date.now()-t0<60000){
   for(const row of g.querySelectorAll('[role=row]')){
    const a=row.querySelector('a[href*="/t/"]');if(!a)continue;
    const href=a.getAttribute('href');if(seen.has(href))continue;
    const ch=vtext(row);
    const dot=ch.lastIndexOf('·');
    const time=dot>=0?ch[dot+1]||'':'';
    // presence text ("Active now", "Active 5m ago") renders as its own chunk
    // ahead of the title on some rows; it is not part of the chat's name
    // The wording comes from Facebook's usePresenceUnifiedStatusText, read
    // live per language (2026-11-29): "<now>" or "<ago> {time}", where time
    // is BaseRelativeTimestampUtils' minimized form. Only those two shapes
    // exist; earlier guesses ("Aktivní teď", "Actif il y a") never occur,
    // and missing the real Czech "Právě aktivní" made it the chat's NAME on
    // Czech accounts while Active contacts stayed empty (BlindFB #34/#35).
    //   en  Active now      | Active {5m,2h,3d,1w,1y} ago
    //   fr  En ligne        | En ligne il y a {5 min,2 h,3 j,1 sem.,1 an}
    //   cs  Právě aktivní   | Aktivní před {5 min,2 h,3 d,1 t,1r}
    //   sk  Teraz aktívne   | Aktívny/-a pred {5 min,2 h,3 d.,1 t.,1 r.}
    // Anchored to the whole chunk with a real number + unit, so a title or
    // preview that merely starts with the same words is text, not presence.
    const PRES=/^(Active (now|\d+\s*[smhdwy] ago)|En ligne( il y a \d+\s*(min|h|j|sem\.|ans?))?|Právě aktivní|Aktivní před \d+\s*(min|h|d|t|r)|Teraz aktívne|Aktívny\/-a pred \d+\s*(min|h|d\.?|t\.?|r\.?))$/i;
    // the presence chunk is the chat's current status: kept as its own field
    // so callers can show it and filter on it, never folded into the name
    const pres=ch.find(c=>PRES.test(c))||'';
    const body=ch.slice(0,dot>=0?dot:ch.length).filter(c=>!PRES.test(c));
    const bold=+getComputedStyle(row.querySelector('span')||row).fontWeight>=600;
    seen.set(href,{href,name:body[0]||'',preview:body.slice(1).join(' '),time,unread:bold,presence:pres,group:/\/t\/\d+\/?$/.test(href)&&!!a.getAttribute('aria-label')&&/:/.test(a.getAttribute('aria-label'))});
   }
   // genuine exhaustion, checked BEFORE consulting `n`: a cap must never get mislabelled as the real end
   if(atBottom()){
    // Bottom of what is mounted so far is not the end of the list: lazy
    // pagination fetches the next page once the bottom is reached, and on a
    // slow connection that fetch lands seconds later, not within one
    // recheck — a single settled recheck proved lists "complete" at one
    // mounted page (14 chats, BlindFB #32). Only a bottom that stays
    // unchanged, with no load in flight, for the whole settle window is
    // the real end; re-pin the scroll meanwhile so the fetch stays asked.
    // The window was 3.5s; #35's account was still fetching past it (23 of
    // 26 chats), so it is 8s now.
    let loading=false;try{loading=F.pageLoading(sc||g);}catch(_){}
    if(seen.size!==bottomSeen||(sc&&sc.scrollHeight!==bottomH)||loading){bottomSeen=seen.size;bottomH=sc?sc.scrollHeight:-1;bottomSince=Date.now();}
    else if(Date.now()-bottomSince>=8000){complete=true;break;}
    if(sc)sc.scrollTop=sc.scrollHeight;
    await sleep(400);continue;
   }
   bottomSince=0;
   if(seen.size>=n)break;                 // enough for the caller; completeness stays unproven (false)
   // stuck = nothing new AND the list did not move AND nothing is loading:
   // scrolling that still advances is progress, not a stall, and a fetch in
   // flight is not a stall either — the old counter gave up after ~2.4s
   // (8 x 300ms) even mid-fetch, truncating slow accounts partway (BlindFB
   // #35). Only 8s of true standstill short of the bottom gives up, and
   // still unproven.
   const top=sc?sc.scrollTop:0;
   let loading=false;try{loading=F.pageLoading(sc||g);}catch(_){}
   if(seen.size===prevSeen&&top===prevTop&&!loading){if(!stallSince)stallSince=Date.now();else if(Date.now()-stallSince>=8000)break;}
   else stallSince=0;
   prevSeen=seen.size;prevTop=top;
   // step by (less than) a viewport: a virtualized list unmounts rows it was scrolled past
   sc.scrollTop=Math.min(sc.scrollTop+Math.max(sc.clientHeight*0.7,100),sc.scrollHeight);
   await sleep(300);
  }
  // a list cut to n rows is not the whole list, however far the scan got
  return {chats:[...seen.values()].slice(0,n),complete:complete&&seen.size<=n};
 };
 // Facebook keeps closed panels (the Notifications jewel) mounted as hidden [role=dialog]: only a shown one blocks.
 const openDialog=()=>[...document.querySelectorAll('[role=dialog]')].some(F.visible);
 const shownDialog=()=>[...document.querySelectorAll('[role=dialog]')].find(F.visible)||null;
 // Name a blocking dialog by labels only (heading + button labels, never body text: a dialog can hold a draft).
 const dialogInfo=d=>{
  if(!d)return '';
  const head=d.querySelector?d.querySelector('[role=heading],h1,h2,h3'):null;
  const title=clean((d.getAttribute&&d.getAttribute('aria-label'))||(head&&head.innerText)||'').slice(0,60);
  const labels=d.querySelectorAll?[...new Set([...d.querySelectorAll('[role=button],button')].filter(F.visible).map(b=>clean(b.getAttribute('aria-label')||b.innerText||'').slice(0,30)).filter(Boolean))].slice(0,8):[];
  return ` (dialog "${title||'untitled'}", buttons: ${labels.join(' | ')||'none'})`;
 };
 const dialogError=()=>Error('Messenger dialog blocks input'+dialogInfo(shownDialog())+'; inspect with `fb page`');
 // Buttons that only ever dismiss or defer a prompt. NEVER a primary action (Continue, Turn on,
 // Allow, Delete, Send): pressing one could decline a chat restore, grant a permission, or confirm
 // something destructive. Continue is pressed only for the component-identified secured-chat
 // notice in clearDialogs, exactly as in focusComposer's footer case.
 const DISMISS=/^(Close|Not now|Cancel|Remind me later|Skip|Got it|OK|Dismiss|Đóng|Hủy|Không phải bây giờ|Annuler|Fermer|Plus tard|Cancelar|Fechar|Agora não|Schließen|Später|Cerrar|Más tarde|Chiudi|Più tardi|Sluiten|Later|Zamknij|Później|Zavřít|Později|Zavrieť|Neskôr|Kapat|İptal|Daha sonra|Закрыть|Отмена|Позже|Закрити|Скасувати|Пізніше|Stäng|Avbryt|Senare|Lukk|Avbryt|Senere|Luk|Annuller|Sulje|Peruuta|Myöhemmin)$/i;
 // A one-to-one chat Facebook moved to end-to-end encryption keeps its old thread, read-only: in place of
 // the composer, MWDefaultE2eeThreadBlockedComposer shows "This chat is now secured..." and one Continue
 // button that opens the secure chat with the same person. Found by component, not by its words: a blocked
 // or request chat has a single button there too (Unblock, Accept), which must never be pressed.
 const e2eeContinue=()=>{
  let C;try{C=require('__debug').modulesMap['MWDefaultE2eeThreadBlockedComposer.react'].defaultExport;}catch(_){}
  if(typeof C!=='function')return null;
  // Facebook's DOM nodes carry no fiber key: search the tree from React's root container.
  for(const r of document.querySelectorAll('[id^=mount_]')){
   const k=Object.keys(r).find(k=>k.startsWith('__reactContainer$'));
   const stack=k?[r[k]]:[];let hit=null;
   for(let n=0;stack.length&&n<300000&&!hit;n++){const f=stack.pop();if(f.type===C)hit=f;else{if(f.sibling)stack.push(f.sibling);if(f.child)stack.push(f.child);}}
   if(!hit)continue;
   const buttons=[];
   for(const q=[hit.child];q.length;){const f=q.pop();if(!f)continue;if(f.stateNode instanceof Element&&f.stateNode.matches('[role=button]')&&F.visible(f.stateNode))buttons.push(f.stateNode);q.push(f.sibling,f.child);}
   if(buttons.length===1)return buttons[0];
  }
  return null;
 };
 F.e2eeContinue=e2eeContinue;
 // Clear whatever prompt Facebook puts over a thread before typing (live 2026-12-05: sends died
 // with "Messenger dialog blocks input" and with "no composer" when the prompt landed mid-wait and
 // trapped the focus). Two kinds are safe to clear: the secured-chat notice shown as a modal (its
 // Continue is the blocked composer's own button, component-identified above, never word-matched),
 // and a prompt a DISMISS button closes. A dialog with a field of its own (a PIN, a recipient
 // search, a composer) is never auto-answered; it stays up and dialogError names it.
 const clearDialogs=async()=>{
  for(let round=0;round<4;round++){
   const d=shownDialog();
   if(!d)return true;
   const cont=e2eeContinue();
   if(cont&&d.contains&&d.contains(cont)){cont.click();await waitFor(()=>!shownDialog(),6000,100);continue;}
   if(d.querySelector&&d.querySelector('input,textarea,[role=textbox],[contenteditable=true]'))return false;
   const b=d.querySelectorAll?[...d.querySelectorAll('[role=button],button')].filter(F.visible).find(b=>DISMISS.test(clean(b.getAttribute('aria-label')||b.innerText||''))):null;
   if(!b)return false;
   b.click();
   await waitFor(()=>!shownDialog(),4000,100);
  }
  return !shownDialog();
 };
 F.clearDialogs=clearDialogs;
 F.focusComposer=async()=>{
  await dismissRestore();
  if(!await clearDialogs())throw dialogError();
  const box=()=>document.querySelector('[role=textbox][contenteditable=true]');
  let tb=null,cleared=false;
  // a prompt can also land while the thread settles: re-check between waits instead of typing under it;
  // a cleared secured-chat notice gets the long wait, its secure chat is still opening
  for(let round=0;round<3&&!tb;round++){
   tb=await waitFor(()=>box()||e2eeContinue(),round?(cleared?15000:3000):8000,100);
   if(!tb&&shownDialog()){if(!await clearDialogs())throw dialogError();cleared=true;}
  }
  // a chat Facebook moved to end-to-end encryption: its Continue opens the secure chat with the same person
  if(tb&&tb!==box()){F.press(tb);tb=await waitFor(box,15000,100);}
  if(!tb){
   if(shownDialog())throw dialogError();
   return false;
  }
  tb.focus();
  // focus that did not stick because a prompt holds it is that prompt's fault, not a missing composer
  if(document.activeElement!==tb&&shownDialog())throw dialogError();
  return document.activeElement===tb;
 };
 F.composerMatches=text=>{const tb=document.querySelector('[role=textbox][contenteditable=true]');return !!tb&&document.activeElement===tb&&!openDialog()&&clean(tb.innerText)===clean(text)};
 // `markSent` remembers the mounted messages and which one is the newest; `sentSince` is true once a NEW
 // message that is ours (by layout) shows up BELOW that newest one. Ids, not content: identical repeated
 // messages and recycled rows are handled; "below" matters because a virtualized log mounts older rows
 // while it re-renders, and those are not new. The text check keeps a concurrent send from confirming this one.
 const norm=t=>clean(t||'').toLowerCase();
 const idOf=a=>{const e=a.querySelector('[data-message-id]');return e?e.getAttribute('data-message-id'):'';};
 F.markSent=async()=>{
  const getLog=()=>document.querySelector('[role=log]');
  const articles=l=>l?[...l.querySelectorAll('[role=article]')]:[];
  // history may still be loading: only a conversation that stays empty after a grace period counts as empty
  await waitFor(()=>articles(getLog()).length>0,4000,200);
  const log=getLog();
  // the newest rows must be mounted before we remember what is already there; if that cannot be
  // established, confirming a send would be a guess
  if(articles(log).length&&!await F.settleBottom(log,2,200))return false;
  if(getLog()!==log)return false;
  const arts=articles(log),last=arts[arts.length-1];
  window.__fbBefore={ids:new Set([...(log?log.querySelectorAll('[data-message-id]'):[])].map(e=>e.getAttribute('data-message-id'))),els:new WeakSet(arts),last:last||null,lastId:last?idOf(last):''};
  return true;
 };
 // `file` set: a NEW outgoing message of ours that carries an attachment and, unless `loose` (images, videos:
 // their bubbles show no name), has a leaf label that is exactly the file name. Otherwise a new outgoing
 // message with exactly our text. Nothing to look for never counts as sent.
 F.sentSince=(text,file,loose)=>{
  const log=document.querySelector('[role=log]');if(!log||!window.__fbBefore)return false;
  const want=norm(text),key=file?norm(file):'',before=window.__fbBefore;
  if(!want&&!file)return false;
  const arts=[...log.querySelectorAll('[role=article]')];
  let from=0;
  if(before.last){
   // the newest message at the moment of marking is the anchor (by id when it has one: elements get
   // recycled); if it is gone we cannot place anything
   const k=before.lastId?arts.findIndex(x=>idOf(x)===before.lastId):arts.indexOf(before.last);
   if(k<0)return false;
   from=k+1;
  }
  const named=a=>!!key&&[...a.querySelectorAll('span,a,div')].some(e=>!e.children.length&&norm(e.textContent)===key);
  return arts.slice(from).some(a=>{
   const m=parseArticle(a,log);
   // new = unknown id; rows without an id fall back to element identity
   if(m.id?before.ids.has(m.id):before.els.has(a))return false;
   if(m.mine!==true)return false;
   return file?(!!m.att&&(!!loose||named(a))):norm(m.text)===want;
  });
 };
 F.lastCount=()=>{const log=document.querySelector('[role=log]');return log?log.querySelectorAll('[role=article]').length:-1;};
 F.lastMsg=()=>{const log=document.querySelector('[role=log]');if(!log)return null;const a=[...log.querySelectorAll('[role=article]')].pop();return a?parseArticle(a,log):null;};
})();
(()=>{
 const F=window.__fb;
 // The file arrives in chunks (each a base64 string that decodes on its own): one huge CDP call would be slow.
 F.upBegin=()=>{window.__fbUp=[];return true;};
 F.upChunk=s=>{(window.__fbUp||(window.__fbUp=[])).push(s);return true;};
 // previews of a draft live in the composer; the log may hold blob images of its own
 const blobs=()=>[...document.querySelectorAll('[role=main] img[src^="blob:"],[role=main] video[src^="blob:"]')].filter(e=>!e.closest('[role=log]')).length;
 // the attachment chip in the composer shows the file name; sent messages (in the log) do not count
 const chips=name=>[...document.querySelectorAll('[role=main] span,[role=main] div')].filter(e=>!e.children.length&&e.textContent===name&&!e.closest('[role=log]')).length;
 // still waiting in the composer: Enter was ignored (e.g. the upload had not finished), nothing was sent
 F.pendingFile=name=>chips(name)>0||blobs()>0;
 F.attach=async(name,mime)=>{
  const parts=window.__fbUp||[];window.__fbUp=null;
  if(!parts.length)return 'no data';
  const image=/^image\//.test(mime);
  // images are pasted so that Messenger shows them as photos; the file input would send them as files
  const inp=image?await F.waitFor(()=>document.querySelector('[role=textbox][contenteditable=true]'),8000,100):await F.waitFor(()=>document.querySelector('input[type=file]'),8000,100);
  if(!inp)return image?'no composer':'no file input (is this a chat you can write to?)';
  const bytes=parts.map(p=>{const bin=atob(p);const u8=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u8[i]=bin.charCodeAt(i);return u8;});
  const dt=new DataTransfer();dt.items.add(new File(bytes,name,{type:mime}));
  const b0=blobs(),c0=chips(name);
  if(image){inp.focus();inp.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));}
  else{inp.files=dt.files;inp.dispatchEvent(new Event('change',{bubbles:true}));}
  const ok=await F.waitFor(()=>blobs()>b0||chips(name)>c0,15000,100);
  const tb=document.querySelector('[role=textbox][contenteditable=true]');if(tb)tb.focus();
  return !!ok||'attachment did not show up in the composer';
 };
})();
(()=>{
 const F=window.__fb;
 F.draft=()=>{const tb=document.querySelector('[role=textbox][contenteditable=true]');const imgs=document.querySelectorAll('[role=main] img[src^="blob:"]').length;return JSON.stringify({text:tb?tb.innerText.trim():null,blobs:imgs});};
 F.clearDraft=async()=>{
  const tb=document.querySelector('[role=textbox][contenteditable=true]');
  if(tb){tb.focus();document.execCommand('selectAll');document.execCommand('delete');}
  for(const b of document.querySelectorAll('[role=main] [role=button][aria-label]')){if(/^(Xóa|Remove|Supprimer)/i.test(b.getAttribute('aria-label')))b.click();}
 };
})();
;(()=>{
 const F=window.__fb;
 const dialogText=d=>(d.innerText||'')+[...d.querySelectorAll('[aria-label]')].map(e=>e.getAttribute('aria-label')).join(' ');
 const pinDialog=()=>[...document.querySelectorAll('[role=dialog]')].find(d=>d.querySelector('input,[role=textbox]')&&/PIN/i.test(dialogText(d)));
 // The PIN is one field on some surfaces and one box per digit on others.
 const pinInputs=d=>[...d.querySelectorAll('input:not([type=hidden]),[role=textbox]')].filter(i=>!['checkbox','radio','search','file'].includes(i.type));
 // Restoration is a walk, not a single dialog: Facebook may first explain
 // secure storage, then offer a choice of restore methods, and only then
 // show the PIN field. A finder that requires the PIN input up front never
 // sees those earlier stages and reports the dialog missing while it is on
 // screen (a dialog with no input yet produced exactly that error in CI).
 const HINT=/restore|secure storage|chat history|end-to-end|\bPIN\b|\bcode\b|khôi phục|restaur|sécuris/i;
 const restoreDialog=()=>[...document.querySelectorAll('[role=dialog]')].find(d=>HINT.test(dialogText(d)));
 // A PIN field can also sit directly in the page (a full-page restore
 // interstitial): a password/tel field, a cluster of one-character boxes,
 // or a PIN/code-labelled field inside a container that talks about restoring.
 const pagePinRoot=()=>{
  const main=document.querySelector('[role=main]')||document.body;
  const inputs=pinInputs(main).filter(i=>F.visible(i));
  const cluster=inputs.filter(i=>i.maxLength===1);
  const cand=inputs.find(i=>/password|tel/.test(i.type||''))||(cluster.length>=4?cluster[0]:null)||inputs.find(i=>/pin|code/i.test((i.getAttribute('aria-label')||'')+(i.getAttribute('placeholder')||'')));
  if(!cand)return null;
  for(let p=cand;p&&p!==document.body;p=p.parentElement)if(HINT.test(p.innerText||''))return p;
  return null;
 };
 // The surface Brandon's account actually shows (verified live on his
 // account, 2026-10-31): a prompt with NO role=dialog wrapper and NO
 // submit button — the heading "Enter your PIN to restore your chats",
 // ONE text field whose label is a separate element (aria-labelledby or
 // a <label>, never aria-label/placeholder), and entry auto-submits when
 // the PIN is complete. Role- and attribute-based finders walk straight
 // past it; find it by its heading and take the field in the same
 // container. (The often-cited facebook.com/secure-storage URL is NOT a
 // door: on his account it redirects to an unrelated business Page.)
 const headingRoot=()=>{
  const h=[...document.querySelectorAll('h1,h2,h3,[role=heading]')].find(e=>F.visible(e)&&/enter your pin to restore/i.test(F.clean(e.innerText||'')));
  if(!h)return null;
  for(let p=h.parentElement;p&&p!==document.body;p=p.parentElement){
   if(pinInputs(p).some(i=>F.visible(i)))return p;
  }
  return null;
 };
 const pinRoot=()=>{const d=pinDialog();if(d)return d;const hr=headingRoot();if(hr)return hr;const r=pagePinRoot();if(r)return r;const rd=restoreDialog();return rd&&pinInputs(rd).length?rd:null;};
 const label=e=>F.clean(e.innerText||e.getAttribute('aria-label')||'');
 // Clickable elements whose whole label matches: buttons and links, plus
 // the plain divs Facebook uses for some actions (no role, just a
 // pointer cursor).
 const pressable=(root,re)=>[...root.querySelectorAll('button,[role=button],a[href],[role=link],div,span')].find(e=>F.visible(e)&&F.enabled(e)&&re.test(label(e))&&(e.tagName==='BUTTON'||e.tagName==='A'||(e.getAttribute&&e.getAttribute('role'))||getComputedStyle(e).cursor==='pointer'));
 const ADVANCE=/^(continue|next|restore|restore messages|restore chat history|restore history|get started|start|submit|done|tiếp tục|tiếp theo|khôi phục|continuer|suivant|restaurer|commencer)$/i;
 const STAGE=/^(privacy\s*&\s*safety|privacy and safety|end-to-end encrypted chats|message storage|secure storage)$/i;
 const OPEN=/enter (your |a )?pin|use (your )?pin|restore( messages| chat history| history)?|restore now|sync now|nhập mã pin|saisir (?:le |votre )?code pin|saisissez (?:le |votre )?code pin/i;
 // What Facebook actually put on screen, so a not-found error names the real
 // stage instead of sending the user to restore in the wrong place. Dialog
 // text and button labels only — never chat content.
 // Only restore-relevant text and controls belong in this diagnostic: a
 // chat list's rows also mention end-to-end encryption, and reading a
 // person's name and message preview back in an error is both noise and
 // their private content. Rows are excluded by their list container.
 const RESTORE_ONLY=/restore|secure storage|chat history|\bPIN\b|khôi phục|restaur|sécuris/i;
 const inChatList=e=>!!e.closest('[role=list],[role=grid],[role=row],[role=log],[role=complementary]');
 const seenRestore=()=>{
  const parts=[];
  for(const d of document.querySelectorAll('[role=dialog]')){const t=F.clean(d.innerText).slice(0,160);if(t&&RESTORE_ONLY.test(t))parts.push('dialog: '+t);}
  const inDlg=[...document.querySelectorAll('[role=dialog] button,[role=dialog] [role=button],[role=dialog] a[href],[role=dialog] [role=link]')].filter(b=>F.visible(b)).map(label).filter(Boolean);
  const btns=[...inDlg,...[...document.querySelectorAll('button,[role=button],a[href],[role=link]')].filter(b=>F.visible(b)&&!inChatList(b)).map(label).filter(t=>t&&RESTORE_ONLY.test(t))].slice(0,10);
  if(btns.length)parts.push('restore controls: '+btns.join(' | '));
  const hints=new Set();
  for(const e of document.querySelectorAll('div,span,a,p')){if(hints.size>=3)break;if(!F.visible(e)||e.children.length>3||inChatList(e))continue;const t=F.clean(e.innerText||'');if(t&&t.length<=160&&RESTORE_ONLY.test(t))hints.add(e.tagName.toLowerCase()+': '+t.slice(0,120));}
  if(hints.size)parts.push('restore text: '+[...hints].join(' | '));
  return parts.length?(' On screen: '+parts.join(' ;; ').slice(0,500)):'';
 };
 F.pinFocus=async(budget)=>{
  const pressed=new WeakSet();
  let lastHint=0;
  const end=Date.now()+(budget||45000);
  while(Date.now()<end){
   const root=pinRoot();
   if(root){const inp=pinInputs(root).filter(i=>F.visible(i))[0]||pinInputs(root)[0];if(inp){try{inp.click();}catch(e){}inp.focus();return true;}}
   // A restore stage with no PIN field yet: choose the PIN method when one
   // is offered (never the forgot/reset path), then press what advances it.
   const d=restoreDialog();
   if(d){
    const opt=[...d.querySelectorAll('[role=radio],[role=option],[role=listitem],label,button,[role=button]')].find(e=>F.visible(e)&&F.enabled(e)&&/pin/i.test(label(e))&&!/forgot|reset/i.test(label(e)));
    if(opt&&!pressed.has(opt)){pressed.add(opt);try{F.press(opt);}catch(e){}await F.sleep(300);continue;}
    const btn=pressable(d,ADVANCE);
    if(btn&&!pressed.has(btn)){pressed.add(btn);try{F.press(btn);}catch(e){}await F.sleep(300);continue;}
   }
   // No dialog: the restore offer may be a banner or link in the chat pane.
   // It is not always a <button>: Facebook also renders it as a link, and a
   // banner button's label is the whole sentence, well past 60 chars.
   const open=[...document.querySelectorAll('button,[role=button],a[href],[role=link],[role=menuitem],[role=tab]')].find(b=>F.visible(b)&&F.enabled(b)&&label(b).length<=140&&OPEN.test(label(b)));
   if(open&&!pressed.has(open)){pressed.add(open);try{F.press(open);}catch(e){}await F.sleep(300);continue;}
   // Settings surfaces lead to the same restore entry one level at a
   // time (Privacy & safety, then End-to-end encrypted chats, then
   // Message storage); advance whichever step is on screen.
   const stage=[...document.querySelectorAll('button,[role=button],a[href],[role=link],[role=menuitem],[role=tab],[role=option],[role=listitem]')].find(b=>F.visible(b)&&F.enabled(b)&&STAGE.test(label(b)));
   if(stage&&!pressed.has(stage)){pressed.add(stage);try{F.press(stage);}catch(e){}await F.sleep(300);continue;}
   // Last resort, throttled: a bare text element that reads like a restore
   // entry and is clickable (pointer cursor or inside a clickable ancestor).
   if(Date.now()-lastHint>1500){
    lastHint=Date.now();
    const hint=[...document.querySelectorAll('a,div,span,[role=link]')].filter(e=>F.visible(e)&&e.children.length<4).find(e=>{const t=label(e);return t.length>0&&t.length<=140&&/restore (your )?(chat history|messages)|restore from secure storage|enter (your )?pin/i.test(t)&&(e.closest('a,button,[role=button],[role=link]')||getComputedStyle(e).cursor==='pointer');});
    if(hint){const c=hint.closest('a,button,[role=button],[role=link]')||hint;if(!pressed.has(c)){pressed.add(c);try{F.press(c);}catch(e){}await F.sleep(300);continue;}}
   }
   await F.sleep(200);
  }
  // No prompt was found in either walk. Say what that means, because on a
  // profile that once answered "Don't restore messages" Facebook keeps that
  // answer and never offers the prompt again here — retrying unlock there can
  // never succeed.
  return 'PIN restore prompt not found. If "Don\'t restore messages" was chosen on this browser profile before, Facebook remembers it and will not offer the prompt again here: chats this profile already restored still read, but history missing from it cannot be restored from this profile. Otherwise the restore UI changed — inspect it with `fb page`.'+seenRestore();
 };
 F.pinDone=async(budget)=>{
  // Typing alone does not submit every surface: some wait for a Continue /
  // Restore button once the PIN is complete, and a wrong PIN is reported in
  // the dialog instead of closing it. And on the real surface the PIN
  // auto-submits into a "Verifying your PIN" state that can run for
  // minutes: a sealed field with the surface still up is Facebook still
  // restoring, NOT success and NOT failure. The restore runs in this page,
  // so the caller keeps the tab alive and unfrozen until the surface has
  // actually cleared (sustained, not a remount blip) or the budget ends;
  // a budget that ends on a sealed surface reports 'VERIFYING' so the
  // caller leaves the tab running instead of freezing the restore dead.
  const SUBMIT=/^(Continue|Restore|Restore messages|Next|Submit|Done|Tiếp tục|Khôi phục|Tiếp theo|Continuer|Restaurer|Suivant)$/i;
  const BAD=/incorrect|wrong PIN|invalid PIN|PIN (was )?not accepted|không đúng|sai mã|erroné/i;
  // Facebook can accept the PIN and still fail the restore itself
  // (BlindFB #30): "Messenger could not restore your history. Check the
  // PIN, or restore history in Messenger and retry." That is a terminal
  // restore failure, not a wrong PIN and not success — the dialog may
  // close afterwards, which the gone-check below would otherwise call
  // unlocked. Name it wherever it appears, dialog or full page.
  const RESTORE_FAIL=/could not restore|couldn't restore|cannot restore|unable to restore/i;
  // only restore UI may name a restore failure: a dialog, an alert, or a
  // main area that is showing the failure INSTEAD of a conversation. The
  // main area of a working chat view holds the grid/log, and a message
  // like "I could not restore a deleted photo" in it is chat content,
  // not a terminal failure (Codex review, facebook-cli PR #85).
  const restoreFail=()=>{
   for(const d of document.querySelectorAll('[role=dialog]')){const t=F.clean(d.innerText||'');if(t.length<1000&&RESTORE_FAIL.test(t))return t;}
   for(const m of document.querySelectorAll('[role=main]')){
    for(const a of m.querySelectorAll('[role=alert]')){const t=F.clean(a.innerText||'');if(t&&t.length<1000&&RESTORE_FAIL.test(t))return t;}
    if(m.querySelector('[role=grid],[role=log]'))continue;
    const t=F.clean(m.innerText||'');if(t.length<1000&&RESTORE_FAIL.test(t))return t;
   }
   return null;
  };
  const failMsg=t=>'Facebook could not restore your chat history: '+t+' — this can happen even with the correct PIN; restore your history in the Messenger app first, then retry unlock here.';
  const clicked=new WeakSet();
  const end=Date.now()+(budget||240000);
  let gone=0;
  while(Date.now()<end){
   const rf=restoreFail();
   if(rf)return failMsg(rf);
   const d=pinRoot();
   if(!d){
    if(!gone)gone=Date.now();else if(Date.now()-gone>1000)return true;
    await F.sleep(250);continue;
   }
   gone=0;
   const err=[...d.querySelectorAll('[role=alert],div,span')].map(e=>F.clean(e.innerText)).find(t=>t&&t.length<200&&BAD.test(t));
   if(err)return 'Facebook says the PIN was not accepted: '+err;
   const inputs=pinInputs(d);
   const filled=inputs.reduce((n,i)=>{const v=(i.value==null?i.innerText:i.value)||'';return n+v.replace(/\D/g,'').length},0);
   const btn=pressable(d,SUBMIT);
   if(btn&&filled>=4&&!clicked.has(btn)){clicked.add(btn);F.press(btn);}
   await F.sleep(250);
  }
  const rf=restoreFail();
  if(rf)return failMsg(rf);
  const d=pinRoot();
  if(!d)return true;
  const inputs=pinInputs(d);
  if(inputs.length&&!inputs.some(i=>F.visible(i)&&F.enabled(i)))return 'VERIFYING';
  return 'PIN rejected or dialog still open';
 };
})();

;(()=>{
 const F=window.__fb;
 const norm=p=>p.replace(/\/$/,'');
 F.spaOpen=async path=>{
  if(!location.pathname.startsWith('/messages'))return false;
  await F.dismissRestore();
  const id=norm(path);
  if(norm(location.pathname)===id)return await F.threadReady();
  const a=[...document.querySelectorAll('[role=grid] a[href]')].find(a=>norm(a.getAttribute('href'))===id);
  if(!a)return false;
  const oldFirst=(document.querySelector('[role=log]')||document).querySelector('[role=article]');
  F.press(a);
  if(!await F.waitFor(()=>norm(location.pathname)===id,5000,30))return false;
  // the old conversation must be replaced; otherwise report failure so the caller navigates for real
  const swapped=await F.waitFor(()=>{const l=document.querySelector('[role=log]');const f=l&&l.querySelector('[role=article]');return f&&f!==oldFirst},12000,50);
  if(!swapped)return false;
  return await F.threadReady();
 };
})();
;(()=>{
 const F=window.__fb;
 const {sleep,clean,waitFor}=F;
 // "unsend" (for everyone) -- NOT "remove" (Gỡ / Remove), which only hides it for me
 const UNSEND=/^(Thu hồi|Unsend|Annuler l.envoi)/i;
 const EVERYONE=/(mọi người|everyone|tout le monde)/i;
 const dialogs=()=>[...document.querySelectorAll('[role=dialog]')];
 // Step 1: find our latest message (optionally containing `match`), focus it (that renders its action
 // toolbar, no hover needed), open "more", pick "unsend", choose "for everyone". Stops before the confirm.
 F.unsendOpen=async match=>{
  const log=document.querySelector('[role=log]');
  if(!log)return 'no thread';
  // a reused tab may be scrolled up (virtualized log): start from the newest messages
  const sc=F.scroller(log);
  if(sc)sc.scrollTop=sc.scrollHeight;else window.scrollTo(0,document.body.scrollHeight);
  await sleep(250);
  // never choose among half-rendered rows: the newest message might be the unreadable one
  const ready=await waitFor(()=>[...log.querySelectorAll('[role=article]')].slice(-4).every(a=>a.querySelector('[aria-label]')),5000,100);
  if(!ready)return 'messages are still loading; try again';
  // the newest rows must have mounted before we choose among them
  if(!await F.settleBottom(log,3,300))return 'could not reach the newest messages; nothing was changed';
  let target=null,text='';
  for(const a of [...log.querySelectorAll('[role=article]')].reverse()){
   const m=F.parseMessage(a,log);
   // a newer message we cannot classify might be ours: never fall back to an older one
   if(m.mine===null)return 'cannot tell which of the newest messages are yours; nothing was changed';
   if(m.mine!==true)continue;
   if(match&&!(m.text||'').toLowerCase().includes(match.toLowerCase()))continue;
   // an already-unsent message leaves an empty row of ours behind: nothing to unsend there
   if(!m.text&&!m.att&&!a.querySelector('audio,video,img,canvas,svg,a[href],[role=img],[role=slider]'))continue;
   target=a;text=m.text||(m.att?'['+m.att+']':'');break;
  }
  if(!target)return match?'no recent message of yours contains that text':'no message of yours found';
  target.scrollIntoView({block:'center'});
  const focusable=target.querySelector('[tabindex="0"]');
  if(!focusable)return 'message cannot be focused';
  focusable.focus();
  // only a toolbar inside the chosen message counts
  const more=await waitFor(()=>{
   const b=[...target.querySelectorAll('[role=toolbar] [role=button],[role=toolbar] [aria-label]')].filter(e=>e.getBoundingClientRect().width>0);
   return b.length>=2?b[b.length-1]:null;
  },3000,100);
  if(!more)return 'message actions not available';
  window.__fbUnsend={target,text};
  F.press(more);
  const item=await waitFor(()=>[...document.querySelectorAll('[role=menuitem]')].find(i=>UNSEND.test(clean(i.innerText))),5000);
  if(!item)return 'unsend is not offered for this message (too old?); menu: '+JSON.stringify([...document.querySelectorAll('[role=menuitem]')].map(i=>clean(i.innerText)));
  F.press(item);
  const d=await waitFor(()=>dialogs().find(d=>d.querySelector('[role=radio],input[type=radio]')),6000);
  if(!d)return 'unsend dialog did not open';
  // the "for everyone" option; refuse anything else (remove-for-me must never pass as unsend)
  const labels=[...d.querySelectorAll('label')];
  const lab=labels.find(l=>EVERYONE.test(clean(l.innerText)))||labels[0];
  if(!lab||!EVERYONE.test(clean(lab.innerText)))return 'could not find the "unsend for everyone" option';
  F.press(lab);
  await sleep(300);
  const btn=[...d.querySelectorAll('[role=button]')].filter(b=>clean(b.innerText)).pop();
  if(!btn)return 'confirm button not found';
  window.__fbUnsend.btn=btn;
  return {text,option:clean(lab.innerText).slice(0,60)};
 };
 // Step 2: the irreversible click
 F.unsendConfirm=async()=>{
  const u=window.__fbUnsend;if(!u||!u.btn)return 'nothing to confirm';
  F.press(u.btn);
  const gone=await waitFor(()=>!u.target.isConnected||!dialogs().some(d=>d.contains(u.btn)),10000,150);
  await sleep(600);
  return gone?true:'not confirmed by messenger';
 };
 // Delete one chat from the list: same row menu as archive, then
 // Facebook's own confirmation dialog, which this command presses —
 // callers confirm with the user before invoking it. The proof is the
 // row leaving the inbox list, same as archive.
 F.deleteChat=async(path,dry)=>{
  await F.dismissRestore();
  const g=await waitFor(()=>document.querySelector('[role=grid]'),10000);
  if(!g)return 'no chat list';
  const norm=p=>(p||'').replace(/\/$/,'');
  const rowOf=()=>[...g.querySelectorAll('[role=row]')].find(r=>{const a=r.querySelector('a[href*="/t/"]');return a&&norm(a.getAttribute('href'))===norm(path)});
  let row=rowOf();
  if(!row){
   const sc=F.scroller(g)||g.parentElement;
   const t0=Date.now();
   while(!row&&sc&&Date.now()-t0<20000){
    if(sc.scrollTop+sc.clientHeight>=sc.scrollHeight-2)break;
    sc.scrollTop=Math.min(sc.scrollTop+Math.max(sc.clientHeight*0.7,100),sc.scrollHeight);
    await sleep(300);
    row=rowOf();
   }
  }
  if(!row)return 'chat is not in the inbox list';
  row.scrollIntoView({block:'center'});
  await sleep(300);
  const btn=row.querySelector('[aria-haspopup="menu"],[aria-haspopup="true"]');
  if(!btn)return 'chat row has no actions menu';
  F.press(btn);
  const DELETE=/^(Delete|Supprimer|Xóa|Удалить|Smazat|Odstranit|Vymazať|Odstrániť|Kustuta)/i;
  const firstLine=s=>clean(s||'').split('\n')[0].trim();
  const item=await waitFor(()=>[...document.querySelectorAll('[role=menuitem]')].find(i=>F.visible(i)&&DELETE.test(firstLine(i.innerText))),5000);
  if(!item){
   const menu=[...document.querySelectorAll('[role=menuitem]')].map(i=>clean(i.innerText));
   document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
   return 'delete is not offered for this chat; menu: '+JSON.stringify(menu);
  }
  if(dry)return {dry:true};
  F.press(item);
  // Facebook asks once more in a dialog: press its Delete button
  const dlgBtn=await waitFor(()=>{const d=dialogs()[0];if(!d)return null;return [...d.querySelectorAll('[role=button]')].find(b=>DELETE.test(firstLine(b.innerText)))||null},2500);
  if(dlgBtn)F.press(dlgBtn);
  const gone=await waitFor(()=>!rowOf(),8000,200);
  return gone?{ok:true}:'delete was pressed but the chat is still in the inbox list';
 };
 // Members of the open group chat, from its details panel. One-to-one
 // chats have no members section: that comes back as an error saying so.
 // Rows are collected while scrolling the panel, like the chat list scan:
 // the panel virtualizes long member lists the same way.
 F.chatMembers=async n=>{
  const MEMBERS=/^(Members|Membres|Thành viên|Участники|Члены|Členové|Členovia|Liikmed)$/i;
  const ADMIN=/admin|administrateur|quản trị|админ|správc|administrátor/i;
  const heading=()=>[...document.querySelectorAll('h1,h2,h3,h4,[role=heading]')].find(e=>MEMBERS.test(clean(e.innerText||'').trim()));
  let head=heading();
  if(!head){
   // open the details panel from the thread header's information button
   const btn=[...document.querySelectorAll('[role=button]')].find(b=>F.visible(b)&&/information|details|détails|informations/i.test(b.getAttribute('aria-label')||''));
   if(btn){F.press(btn);head=await waitFor(heading,6000);}
  }
  if(!head){
   const saw=[...document.querySelectorAll('h1,h2,h3,h4,[role=heading]')].map(e=>clean(e.innerText||'').trim()).filter(Boolean);
   return {err:'no members section in this chat (one-to-one chats have none); headings: '+JSON.stringify(saw.slice(0,12))};
  }
  // a collapsed section is its own toggle: open it and wait for rows
  const region=()=>{let p=head;while(p&&p!==document.body){if(p.querySelector('a[href],[role=listitem]'))return p;p=p.parentElement;}return document.body;};
  if(!region().querySelector('a[href*="facebook.com/"],a[href^="/"],[role=listitem]')){
   const toggle=head.closest('[role=button]')||head;
   F.press(toggle);
   await sleep(800);
  }
  const sc=F.scroller(head)||region();
  if(sc&&sc.scrollTop!==undefined)sc.scrollTop=0;
  const seen=new Map();
  const collect=()=>{
   const root=region();
   for(const a of root.querySelectorAll('a[href]')){
    const href=a.getAttribute('href')||'';
    if(!/\/t\/|messages/.test(href)&&!/profile\.php|people\/|\.com\/[^/?#]+$/.test(href))continue;
    const lines=clean(a.innerText||'').split('\n').map(s=>s.trim()).filter(Boolean);
    const name=lines[0]||clean(a.getAttribute('aria-label')||'').trim();
    if(!name||MEMBERS.test(name))continue;
    const row=a.closest('[role=listitem],li,div');
    const role=lines.slice(1).find(l=>ADMIN.test(l))||(row&&ADMIN.test(clean(row.innerText||''))?'admin':'');
    if(!seen.has(name))seen.set(name,{name,ref:href,role:role?'admin':''});
   }
  };
  const t0=Date.now();
  let stall=0,prev=-1;
  while(Date.now()-t0<20000&&seen.size<n){
   collect();
   if(!sc||sc.scrollTop+sc.clientHeight>=sc.scrollHeight-2)break;
   if(seen.size===prev){if(++stall>=8)break;}else stall=0;
   prev=seen.size;
   sc.scrollTop=Math.min(sc.scrollTop+Math.max(sc.clientHeight*0.7,100),sc.scrollHeight);
   await sleep(300);
  }
  collect();
  return {members:[...seen.values()].slice(0,n)};
 };
 // Archive one chat from the list: open the row's actions menu, press
 // Archive, then prove the row left the inbox. The row may sit below the
 // fold of a virtualized list, so scroll the list until it mounts.
 F.archiveChat=async(path,dry)=>{
  await F.dismissRestore();
  const g=await waitFor(()=>document.querySelector('[role=grid]'),10000);
  if(!g)return 'no chat list';
  const norm=p=>(p||'').replace(/\/$/,'');
  const rowOf=()=>[...g.querySelectorAll('[role=row]')].find(r=>{const a=r.querySelector('a[href*="/t/"]');return a&&norm(a.getAttribute('href'))===norm(path)});
  let row=rowOf();
  if(!row){
   const sc=F.scroller(g)||g.parentElement;
   const t0=Date.now();
   while(!row&&sc&&Date.now()-t0<20000){
    if(sc.scrollTop+sc.clientHeight>=sc.scrollHeight-2)break;
    sc.scrollTop=Math.min(sc.scrollTop+Math.max(sc.clientHeight*0.7,100),sc.scrollHeight);
    await sleep(300);
    row=rowOf();
   }
  }
  if(!row)return 'chat is not in the inbox list (already archived?)';
  row.scrollIntoView({block:'center'});
  await sleep(300);
  // the row's actions button renders on hover/focus and carries a menu popup
  const btn=row.querySelector('[aria-haspopup="menu"],[aria-haspopup="true"]');
  if(!btn)return 'chat row has no actions menu';
  F.press(btn);
  const ARCHIVE=/^(Archive|Archiver|Lưu trữ|Архивировать|Archivovat|Archivovať|Arhiveeri)/i;
  const firstLine=s=>clean(s||'').split('\n')[0].trim();
  const item=await waitFor(()=>[...document.querySelectorAll('[role=menuitem]')].find(i=>F.visible(i)&&ARCHIVE.test(firstLine(i.innerText))),5000);
  if(!item){
   const menu=[...document.querySelectorAll('[role=menuitem]')].map(i=>clean(i.innerText));
   document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
   return 'archive is not offered for this chat; menu: '+JSON.stringify(menu);
  }
  if(dry)return {dry:true};
  F.press(item);
  // no confirm dialog is expected; if one opens with an Archive button, press it
  const dlgBtn=await waitFor(()=>{const d=dialogs()[0];if(!d)return null;return [...d.querySelectorAll('[role=button]')].find(b=>ARCHIVE.test(firstLine(b.innerText)))||null},1500);
  if(dlgBtn)F.press(dlgBtn);
  const gone=await waitFor(()=>!rowOf(),8000,200);
  return gone?{ok:true}:'archive was pressed but the chat is still in the inbox list';
 };
 // Find one message in the open thread: the newest whose text contains
 // `match` (any sender), or the newest message at all. `nth` counts
 // matches from the newest (0 = the newest), so a caller that shows the
 // user a list can name an older duplicate exactly. Same discipline as
 // unsendOpen: start from the newest rows, never pick among half-rendered
 // ones, never act on a row with no readable text or attachment.
 F.msgTarget=async(match,nth=0)=>{
  const log=document.querySelector('[role=log]');
  if(!log)return null;
  const sc=F.scroller(log);
  if(sc)sc.scrollTop=sc.scrollHeight;else window.scrollTo(0,document.body.scrollHeight);
  await sleep(250);
  const ready=await waitFor(()=>[...log.querySelectorAll('[role=article]')].slice(-4).every(a=>a.querySelector('[aria-label]')),5000,100);
  if(!ready)return null;
  if(!await F.settleBottom(log,3,300))return null;
  return F.msgScan(match,nth);
 };
 // The scan itself, over whatever is currently rendered: the nth newest
 // message whose text contains `match` and that has readable text or an
 // attachment. Verification re-runs it, so a duplicate is re-found by
 // the same counting that targeted it, never by text alone.
 F.msgScan=(match,nth=0)=>{
  const log=document.querySelector('[role=log]');
  if(!log)return null;
  let seen=0;
  for(const a of [...log.querySelectorAll('[role=article]')].reverse()){
   const m=F.parseMessage(a,log);
   if(match&&!(m.text||'').toLowerCase().includes(match.toLowerCase()))continue;
   if(!m.text&&!m.att)continue;
   if(seen++<nth)continue;
   return{a,m};
  }
  return null;
 };
 // Focus a message and find one of its hover toolbar's buttons by label.
 F.msgToolbarBtn=async(a,re)=>{
  a.scrollIntoView({block:'center'});
  const focusable=a.querySelector('[tabindex="0"]');
  if(!focusable)return null;
  focusable.focus();
  return await waitFor(()=>{
   const b=[...a.querySelectorAll('[role=toolbar] [role=button],[role=toolbar] [aria-label]')].filter(e=>e.getBoundingClientRect().width>0);
   return b.find(e=>re.test((e.getAttribute('aria-label')||'')+' '+(e.title||'')))||null;
  },4000,100);
 };
 const REACT_EMOJI={like:'👍',love:'❤️',care:'🥰',haha:'😆',wow:'😮',sad:'😢',angry:'😡'};
 // React to one message: its toolbar reaction button opens an emoji
 // picker; pick ours and verify it landed on the message.
 F.msgReact=async(match,name,nth=0)=>{
  const emoji=REACT_EMOJI[name];
  if(!emoji)return 'unknown reaction: '+name;
  const t=await F.msgTarget(match,nth);
  if(!t)return match?'no message contains that text':'no message found in this chat';
  const btn=await F.msgToolbarBtn(t.a,/react|emoji|cảm xúc|réagir/i);
  if(!btn)return 'no react button on that message';
  F.press(btn);
  const pick=await waitFor(()=>{
   const pops=[...document.querySelectorAll('[role=dialog],[role=menu]')].filter(e=>e.getBoundingClientRect().width>0&&!e.querySelector('[role=log]'));
   for(const p of pops.reverse()){
    const b=[...p.querySelectorAll('[role=button],button')].find(e=>(e.textContent||'').includes(emoji)||(e.getAttribute('aria-label')||'').toLowerCase()===name);
    if(b)return b;
   }
   return null;
  },4000,100);
  if(!pick)return 'the reaction picker did not open';
  F.press(pick);
  // The message row itself may be re-rendered by the reaction: re-find
  // it by the same nth-from-newest scan that targeted it. (Re-finding
  // by text alone lands on the newest duplicate and can miss.)
  const ok=await waitFor(()=>{
   const again=F.msgScan(match,nth);
   return !!again&&again.m.re.includes(emoji);
  },3000,150);
  if(!ok)return 'the reaction did not land on the message';
  return{text:'reacted '+emoji+' to '+(t.m.sender||'a message')+': '+(t.m.text||'['+(t.m.att||'attachment')+']')};
 };
 // Arm a reply: the message's toolbar Reply button makes Messenger quote
 // it above the composer; the caller then sends the reply text normally.
 F.msgReplyOpen=async(match,nth=0)=>{
  const t=await F.msgTarget(match,nth);
  if(!t)return match?'no message contains that text':'no message found in this chat';
  const btn=await F.msgToolbarBtn(t.a,/^reply|reply|trả lời|répondre/i);
  if(!btn)return 'no reply button on that message';
  F.press(btn);
  const log=document.querySelector('[role=log]');
  const banner=await waitFor(()=>[...document.querySelectorAll('div,span')].find(e=>!log.contains(e)&&e.children.length<4&&/replying to|đang trả lời|vous répondez/i.test(e.textContent||'')&&e.getBoundingClientRect().width>0)||null,4000,150);
  if(!banner)return 'the reply quote did not appear above the message box';
  return{text:'replying to '+(t.m.sender||'a message')+': '+(t.m.text||'['+(t.m.att||'attachment')+']')};
 };
})();
