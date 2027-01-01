(()=>{
 const F=window.__fb;
 const {sleep,clean,vtext,waitFor,dismissRestore}=F;
 const parseArticle=(a,log)=>{
  const labels=[...a.querySelectorAll('[aria-label]')].map(e=>e.getAttribute('aria-label'));
  const {t,sender,text}=F.parseLabel(labels);
  const ar=a.getBoundingClientRect();
  const probe=[...a.querySelectorAll('[dir=auto],img,video')].map(e=>e.getBoundingClientRect()).find(r=>r.width>=3&&r.height>=6);
  // null = could not tell from layout (e.g. no visible bubble). Ours hugs the right edge and sits right of
  // centre; a long bubble wraps to full width and starts left of 20% of the row (live 2026-12-08: 101px of 599)
  const mine=probe?(probe.right>=ar.right-25&&probe.left-ar.left>2*(ar.right-probe.right)):null;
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
 const scrolls=e=>e.scrollHeight>e.clientHeight+20&&/auto|scroll/.test(getComputedStyle(e).overflowY);
 // Messenger scrolls a chat list or message log from around it or, since late 2026, from a box inside it.
 const scroller=log=>{
  for(let p=log;p&&p!==document.body;p=p.parentElement)if(scrolls(p))return p;
  let best=null;for(const e of log.querySelectorAll('div'))if(scrolls(e)&&(!best||e.scrollHeight>best.scrollHeight))best=e;
  return best;
 };
 // the element that renders a message's action toolbar when focused. Messenger's roving focus leaves
 // every message cell at tabindex -1 (live 2026-12-08); only the current one has 0
 F.msgFocusable=a=>a.querySelector('[tabindex="0"]')||a.querySelector('[tabindex]:not([role=button])');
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
 /* An encrypted chat shows a spinner while its messages are decrypted; false = still nothing after `ms`.
    A log without either is an empty chat, unless the spinner is only about to be drawn. */
 F.historyShown=async ms=>{
  let empty=0;
  return !!await waitFor(()=>{
   const l=document.querySelector('[role=log]');
   if(l?.querySelector('[role=article]'))return true;
   if(!l||F.busy(l)){empty=0;return false}
   empty||=Date.now();return Date.now()-empty>=1000;
  },ms,100);
 };
 F.read=async n=>{
  await F.historyShown(15000);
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
  const t0=Date.now();let prev=-1,grew=t0;
  // scroll up until enough history is mounted; rows that get unmounted on the way stay in `acc`
  while(msgCount(acc)<n+3&&Date.now()-t0<45000){
   await dismissRestore();
   const have=msgCount(acc);
   if(have!==prev){prev=have;grew=Date.now()}else if(Date.now()-grew>=(F.busy(log)?8000:1000))break; // the start of the conversation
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
  return {msgs:res.reverse()};
 };
 F.chats=async n=>{
  /* the list is readable behind a history prompt: only a prompt that keeps it from rendering is dismissed */
  const grid=()=>{const g=document.querySelector('[role=grid]');return g&&g.querySelector('[role=row] a[href*="/t/"]')&&g};
  const g=await waitFor(grid,3000)||await waitFor(async()=>{await dismissRestore();return grid()},12000);
  if(!g)return {err:'no chat list'};
  /* names render before previews and times; a few rows never get any */
  await waitFor(()=>{const rows=[...g.querySelectorAll('[role=row]')].slice(0,n);return rows.filter(r=>vtext(r).includes('·')).length>=rows.length*.7},3000);
  const sc=scroller(g)||g.parentElement;
  /* a page that was asleep needs a moment to catch up with new messages */
  if(sc){sc.scrollTop=0;await sleep(400);}
  const atBottom=()=>!sc||sc.scrollTop+sc.clientHeight>=sc.scrollHeight-2;
  const seen=new Map();
  /* placeholder rows: older chats are on their way, or wait for the encrypted history to be unlocked */
  const pending=()=>F.busy(g);
  let stall=0,prevSeen=-1,prevTop=-1,complete=false,bottomSeen=-1,bottomH=-1,settled=Date.now();
  const t0=Date.now();
  // time-budgeted, not iteration-budgeted: a large account must actually be scanned, not truncated early
  const budget=Math.min(100000,Math.max(20000,n*500)); // Messenger delivers about three chats a second
  while(Date.now()-t0<budget){
   for(const row of g.querySelectorAll('[role=row]')){
    const a=row.querySelector('a[href*="/t/"]');if(!a)continue;
    const href=a.getAttribute('href'),known=seen.get(href);if(known?.name&&known.time)continue; /* a row is drawn in steps */
    const ch=vtext(row);
    const dot=ch.lastIndexOf('·');
    const time=dot>=0?ch[dot+1]||'':'';
    // presence text ("Active now", "Active 5m ago") renders as its own chunk
    // ahead of the title on some rows; it is not part of the chat's name
    const PRES=/^Active (now|\d+\s*[smhd]\s*ago|today|yesterday)$/i;
    const body=ch.slice(0,dot>=0?dot:ch.length).filter(c=>!PRES.test(c));
    const bold=+getComputedStyle(row.querySelector('span')||row).fontWeight>=600;
    seen.set(href,{href,name:body[0]||'',preview:body.slice(1).join(' '),time,unread:bold,group:/\/t\/\d+\/?$/.test(href)&&!!a.getAttribute('aria-label')&&/:/.test(a.getAttribute('aria-label'))});
   }
   // genuine exhaustion, checked BEFORE consulting `n`: a cap must never get mislabelled as the real end
   if(atBottom()){
    if(seen.size>=n&&pending())break;
    // bottom of what is mounted so far: lazy pagination may still be fetching, so require a settled recheck
    if(!sc||(seen.size===bottomSeen&&sc.scrollHeight===bottomH)){
     if(!pending()){complete=true;break;}
     if(Date.now()-settled>=6000)break;
    }else settled=Date.now();
    bottomSeen=seen.size;bottomH=sc?sc.scrollHeight:0;
    /* go on as soon as the next chats arrive */
    await waitFor(()=>!atBottom(),700,50);continue;
   }
   if(seen.size>=n)break;                 // enough for the caller; completeness stays unproven (false)
   // stuck = nothing new AND the list did not move: scrolling that still advances is progress, not a stall
   const top=sc?sc.scrollTop:0;
   if(seen.size===prevSeen&&top===prevTop){if(++stall>=24)break;}else stall=0; // stuck short of the bottom: give up, unproven
   prevSeen=seen.size;prevTop=top;
   // step by (less than) a viewport: a virtualized list unmounts rows it was scrolled past
   sc.scrollTop=Math.min(sc.scrollTop+Math.max(sc.clientHeight*0.7,100),sc.scrollHeight);
   await sleep(100);
  }
  // a list cut to n rows is not the whole list, however far the scan got
  return {chats:[...seen.values()].slice(0,n),complete:complete&&seen.size<=n};
 };
 // Facebook keeps a hidden (zero-size) notifications dialog mounted; only a visible dialog blocks input
 const openDialog=()=>[...document.querySelectorAll('[role=dialog]')].some(F.visible);
 const shownDialog=()=>[...document.querySelectorAll('[role=dialog]')].find(F.visible)||null;
 // what a blocking dialog IS, in the error: its heading plus its button labels (never field text)
 const dialogInfo=d=>{
  if(!d)return '';
  let title='';
  const h=typeof d.querySelector==='function'?d.querySelector('h1,h2,[role=heading]'):null;
  title=clean((h&&h.innerText)||(d.getAttribute&&d.getAttribute('aria-label'))||'');
  if(!title)title=(clean(d.innerText||'').split('\n')[0]||'');
  if(title.length>60)title=title.slice(0,60);
  const btns=typeof d.querySelectorAll==='function'?[...d.querySelectorAll('[role=button],button')].filter(b=>F.visible(b)).map(b=>clean(b.innerText||(b.getAttribute&&b.getAttribute('aria-label'))||'')).filter(Boolean).map(t=>t.length>30?t.slice(0,30):t).slice(0,8):[];
  return (title?` (dialog "${title}"`:' (dialog')+(btns.length?`, buttons: ${btns.join(', ')}`:'')+')';
 };
 const dialogError=()=>Error('Messenger dialog blocks input'+dialogInfo(shownDialog())+'; inspect with `fb page`');
 const dialogBtns=d=>typeof d.querySelectorAll==='function'?[...d.querySelectorAll('[role=button],button')].filter(b=>F.visible(b)):[];
 const btnText=b=>clean(b.innerText||(b.getAttribute&&b.getAttribute('aria-label'))||'');
 // buttons that only ever dismiss or defer a prompt; never a primary action (Continue, Turn on,
 // Allow, Delete, Send) — a prompt with one of those stays up and gets named instead
 const DISMISS=/^(close|not now|cancel|remind me later|skip|dismiss|zavřít|teď ne|zrušit|připomenout později|přeskočit|zavrieť|teraz nie|zrušiť|pripomenúť neskôr|preskočiť|bezárás|most nem|mégse|kihagyás|schließen|jetzt nicht|abbrechen|später erinnern|überspringen|fermer|pas maintenant|annuler|me le rappeler plus tard|ignorer|cerrar|ahora no|cancelar|recordármelo más tarde|omitir|fechar|agora não|lembrar mais tarde|pular|chiudi|non ora|annulla|ricordamelo più tardi|salta|sluiten|niet nu|annuleren|later herinneren|overslaan|zamknij|nie teraz|anuluj|przypomnij później|pomiń|закрыть|не сейчас|отмена|напомнить позже|пропустить|kapat|şimdi değil|iptal|daha sonra hatırlat|atla)$/i;
 // OK confirms when there is another choice: it only dismisses as a dialog's sole button
 const ACKNOWLEDGE=/^(got it|ok|rozumím|értettem|verstanden|compris|entendido|entendi|ho capito|begrepen|rozumiem|понятно|anladım)$/i;
 // clear whatever prompt sits over the thread when — and only when — it is safe to clear: a dialog
 // with a field of its own (a PIN, a recipient search, a composer) is never auto-answered, and a
 // dialog with no dismiss button stays up; the caller then names it instead of a bare failure
 const clearDialogs=async()=>{
  for(let round=0;round<4;round++){
   const d=shownDialog();
   if(!d)return true;
   if(typeof d.querySelector==='function'&&d.querySelector('input,textarea,[role=textbox],[contenteditable=true]'))return false;
   const all=dialogBtns(d),btn=all.find(b=>DISMISS.test(btnText(b)))||(all.length===1&&ACKNOWLEDGE.test(btnText(all[0]))?all[0]:null);
   if(!btn)return false;
   btn.click();
   await waitFor(()=>!F.visible(d),4000,100);
  }
  return !shownDialog();
 };
 F.clearDialogs=clearDialogs;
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
 F.focusComposer=async()=>{
  await dismissRestore();
  if(!await clearDialogs())throw dialogError();
  const box=()=>document.querySelector('[role=textbox][contenteditable=true]');
  let tb=await waitFor(()=>box()||e2eeContinue(),8000,100);
  // a chat Facebook moved to end-to-end encryption: its Continue opens the secure chat with the same person
  if(tb&&tb!==box()){
   F.press(tb);tb=await waitFor(box,15000,100);
   /* `send` tells a new message from the ones already there: they have to be there */
   await F.historyShown(20000);
  }
  if(!tb){
   // a prompt that landed while waiting explains the missing composer; one that appeared over an
   // existing composer is left for the focus check below
   if(shownDialog()&&!await clearDialogs())throw dialogError();
   return false;
  }
  tb.focus();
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
  if(!await F.focusComposer())return 'no composer';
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
   // Any field under the heading counts, visible or not: a submitted PIN may be hidden while the prompt stays up.
   // A real <input> only: the message composer is a role=textbox and shares ancestors with the heading.
   if(pinInputs(p).some(i=>i.tagName==='INPUT'))return p;
  }
  return null;
 };
 const pinRoot=()=>{const d=pinDialog();if(d)return d;const hr=headingRoot();if(hr)return hr;const r=pagePinRoot();if(r)return r;const rd=restoreDialog();return rd&&pinInputs(rd).length?rd:null;};
 const label=e=>F.clean(e.innerText||e.getAttribute('aria-label')||'');
 // Buttons and links whose whole label matches. Never a wrapper element: a
 // role-less or role=presentation ancestor shares its child's label but
 // swallows the press.
 const pressable=(root,re)=>[...root.querySelectorAll('button,[role=button],a[href],[role=link]')].find(e=>F.visible(e)&&F.enabled(e)&&re.test(label(e)));
 const ADVANCE=/^(continue|next|restore|restore messages|restore chat history|restore history|get started|start|submit|done|tiếp tục|tiếp theo|khôi phục|continuer|suivant|restaurer|commencer)$/i;
 const OPEN=/enter (your |a )?pin|use (your )?pin|restore( messages| chat history| history)?|restore now|sync now|nhập mã pin|saisir (?:le |votre )?code pin|saisissez (?:le |votre )?code pin/i;
 // What Facebook actually put on screen, so a not-found error names the real
 // stage instead of sending the user to restore in the wrong place. Dialog
 // text and button labels only — never chat content.
 // Only restore-relevant text and controls belong in this diagnostic: a
 // chat list's rows also mention end-to-end encryption, and reading a
 // person's name and message preview back in an error is both noise and
 // their private content. Rows are excluded by their list container.
 const RESTORE_ONLY=/restore|secure storage|chat history|\bPIN\b|khôi phục|restaur|sécuris/i;
 const CHAT_LIST='[role=list],[role=grid],[role=row],[role=log],[role=complementary]';
 // Excludes both a chat list's descendants and the wrappers that merely contain one: a wrapper's text is the rows' text.
 const inChatList=e=>!!e.closest(CHAT_LIST);
 // A chat row's name or preview can say anything, "restore" included: never press one.
 const inChatRow=e=>!!e.closest('[role=grid],[role=row],[role=log]');
 const seenRestore=()=>{
  const parts=[];
  for(const d of document.querySelectorAll('[role=dialog]')){const t=F.clean(d.innerText).slice(0,160);if(t&&RESTORE_ONLY.test(t))parts.push('dialog: '+t);}
  const btns=[...document.querySelectorAll('button,[role=button],a[href],[role=link]')].filter(b=>F.visible(b)&&!inChatList(b)).map(label).filter(t=>t&&t.length<=160&&RESTORE_ONLY.test(t)).slice(0,10);
  if(btns.length)parts.push('restore controls: '+btns.join(' | '));
  const hints=new Set();
  for(const e of document.querySelectorAll('div,span,a,p')){if(hints.size>=3)break;if(!F.visible(e)||e.children.length>3||inChatList(e)||e.querySelector(CHAT_LIST))continue;const t=F.clean(e.innerText||'');if(t&&t.length<=160&&RESTORE_ONLY.test(t))hints.add(e.tagName.toLowerCase()+': '+t.slice(0,120));}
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
   const open=[...document.querySelectorAll('button,[role=button],a[href],[role=link],[role=menuitem],[role=tab]')].find(b=>F.visible(b)&&F.enabled(b)&&!pressed.has(b)&&!inChatRow(b)&&label(b).length<=140&&OPEN.test(label(b)));
   if(open){pressed.add(open);try{F.press(open);}catch(e){}await F.sleep(300);continue;}
   // Last resort, throttled: a bare text element that reads like a restore
   // entry and is clickable (pointer cursor or inside a clickable ancestor).
   if(Date.now()-lastHint>1500){
    lastHint=Date.now();
    const hint=[...document.querySelectorAll('a,div,span,[role=link]')].filter(e=>F.visible(e)&&e.children.length<4&&!inChatRow(e)).find(e=>{const t=label(e);return t.length>0&&t.length<=140&&/restore (your )?(chat history|messages)|restore from secure storage|enter (your )?pin/i.test(t)&&(e.closest('a,button,[role=button],[role=link]')||getComputedStyle(e).cursor==='pointer')&&!pressed.has(e.closest('a,button,[role=button],[role=link]')||e);});
    if(hint){const c=hint.closest('a,button,[role=button],[role=link]')||hint;pressed.add(c);try{F.press(c);}catch(e){}await F.sleep(300);continue;}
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
  // not a terminal failure (Codex review, PR #85).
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
 const {clean}=F,norm=p=>p.replace(/\/$/,'');
 /* Scroll the chat list to a chat and open it there. True once it is open, false when that did not
    work, 'stuck' when it was open already but its messages never came. */
 F.openFromList=async path=>{
  const g=await F.waitFor(()=>{const g=document.querySelector('[role=grid]');return g?.querySelector('[role=row] a[href]')&&g},15000),id=norm(path);
  if(!g)return false;
  if(norm(location.pathname)===id)return await F.historyShown(8000)?await F.threadReady():'stuck';
  /* the rows on screen follow the scroll position with a delay */
  const list=F.scroller(g);if(list){list.scrollTop=0;await F.sleep(400)}
  const t0=Date.now();
  let last='',moved=t0;
  while(Date.now()-t0<45000){
   if([...g.querySelectorAll('a[href]')].some(a=>norm(a.getAttribute('href'))===id)){
    if(!await F.spaOpen(path))return false;
    /* a slow decryption is waited for here: the chat's address would never show it */
    await F.historyShown(20000);return true;
   }
   const sc=F.scroller(g),at=sc?sc.scrollTop+'/'+sc.scrollHeight:'';
   if(at!==last){last=at;moved=Date.now()}else if(Date.now()-moved>=(F.busy(g)?10000:3000))return false; /* the end of the list */
   if(sc)sc.scrollTop+=sc.clientHeight*.7;
   await F.sleep(100);
  }
  return false;
 };
 F.spaOpen=async path=>{
  if(!location.pathname.startsWith('/messages'))return false;
  await F.dismissRestore();
  const id=norm(path);
  if(norm(location.pathname)===id)return await F.threadReady();
  const a=[...document.querySelectorAll('[role=grid] a[href]')].find(a=>norm(a.getAttribute('href'))===id);
  if(!a)return false;
  const log=()=>document.querySelector('[role=log]'),box=()=>document.querySelector('[role=textbox][contenteditable=true]');
  /* a group's row starts with "Group chat: <name>", then the name */
  const names=F.vtext(a.closest('[role=row]')||a).slice(0,2).map(clean).filter(Boolean),oldLog=log(),oldBox=box();
  F.press(a);
  /* The address changes before the conversation does, and the old one may still be drawing its messages.
     Messenger replaces both the log and the composer, and names the chat in the log's label: without all
     of that a message could go to the wrong chat, so the caller navigates for real instead. */
  const swapped=await F.waitFor(()=>{
   const l=log(),b=box(),label=l?.getAttribute('aria-label');
   return norm(location.pathname)===id&&l&&l!==oldLog&&b&&b!==oldBox&&(!label||names.some(n=>clean(label).includes(n)));
  },12000,50);
  return !!swapped&&await F.threadReady()&&norm(location.pathname)===id;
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
  const focusable=F.msgFocusable(target);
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
 // Find one message in the open thread: the newest whose text contains
 // `match` (any sender), or the newest message at all. `nth` counts
 // matches from the newest (0 = the newest), so a caller that shows the
 // user a list can name an older duplicate exactly. Same discipline as
 // unsendOpen: start from the newest rows, never pick among half-rendered
 // ones. A row counts as rendered only once its message label parses (a
 // toolbar's own aria-label appears earlier), and a newer row that never
 // does is an error: falling through would act on an older message.
 // Returns {a,m} or {err}.
 F.msgTarget=async(match,nth=0)=>{
  const log=document.querySelector('[role=log]');
  if(!log)return{err:'no thread'};
  const sc=F.scroller(log);
  if(sc)sc.scrollTop=sc.scrollHeight;else window.scrollTo(0,document.body.scrollHeight);
  await sleep(250);
  const readable=m=>!!(m.t||m.text);
  const ready=await waitFor(()=>[...log.querySelectorAll('[role=article]')].slice(-4).every(a=>readable(F.parseMessage(a,log))),5000,100);
  if(!ready)return{err:'messages are still loading; try again'};
  if(!await F.settleBottom(log,3,300))return{err:'could not reach the newest messages; nothing was changed'};
  let seen=0;
  for(const a of [...log.querySelectorAll('[role=article]')].reverse()){
   const m=F.parseMessage(a,log);
   if(!readable(m))return{err:'a newer message could not be read; nothing was changed'};
   if(match&&!(m.text||'').toLowerCase().includes(match.toLowerCase()))continue;
   if(!m.text&&!m.att){
    // a readable row with no text or attachment (voice message, sticker) can never match; with no
    // selector it is a candidate like any other, and as the target it cannot be acted on: never
    // fall through to an older one in its place
    if(match)continue;
    if(seen++<nth)continue;
    return{err:'the newest message has no readable text; nothing was changed'};
   }
   if(seen++<nth)continue;
   return{a,m};
  }
  return{err:match?'no message contains that text':'no message found in this chat'};
 };
 // Focus a message and find one of its hover toolbar's buttons by label.
 F.msgToolbarBtn=async(a,re)=>{
  a.scrollIntoView({block:'center'});
  const focusable=F.msgFocusable(a);
  if(!focusable)return null;
  focusable.focus();
  return await waitFor(()=>{
   const b=[...a.querySelectorAll('[role=toolbar] [role=button],[role=toolbar] [aria-label]')].filter(e=>e.getBoundingClientRect().width>0);
   return b.find(e=>re.test((e.getAttribute('aria-label')||'')+' '+(e.title||'')))||null;
  },4000,100);
 };
 const REACT_EMOJI={like:'👍',love:'❤️',care:'🥰',haha:'😆',wow:'😮',sad:'😢',angry:'😡'};
 // React to one message in two steps, so the caller can still cancel
 // between them: Open finds the message and opens its toolbar's emoji
 // picker, Confirm clicks our emoji and verifies it landed.
 F.msgReactOpen=async(match,name,nth=0)=>{
  const emoji=REACT_EMOJI[name];
  if(!emoji)return 'unknown reaction: '+name;
  const t=await F.msgTarget(match,nth);
  if(t.err)return t.err;
  const btn=await F.msgToolbarBtn(t.a,/react|emoji|cảm xúc|réagir/i);
  if(!btn)return 'no react button on that message';
  F.press(btn);
  const pick=await waitFor(()=>{
   const pops=[...document.querySelectorAll('[role=dialog],[role=menu]')].filter(e=>e.getBoundingClientRect().width>0&&!e.querySelector('[role=log]'));
   for(const p of pops.reverse()){
    const bs=[...p.querySelectorAll('[role=button],button')];
    // exactly our emoji (a skin-tone variant is another one), or a label on a glyph-less button
    const b=bs.find(e=>(e.textContent||'').trim()===emoji||!(e.textContent||'').trim()&&(e.getAttribute('aria-label')||'').toLowerCase()===name);
    if(b)return b;
   }
   return null;
  },4000,100);
  if(!pick)return 'the reaction picker did not open';
  window.__fbReact={t,pick,emoji};
  return true;
 };
 F.msgReactConfirm=async()=>{
  const r=window.__fbReact;if(!r)return 'no reaction picker is open';
  window.__fbReact=null;
  const {t,pick,emoji}=r;
  const log=document.querySelector('[role=log]');
  // the row may be re-rendered by the reaction: re-find OUR message by id (or the row itself
  // when ids are absent), never a newer one with the same sender and text
  const rows=()=>[...log.querySelectorAll('[role=article]')];
  const ours=()=>t.m.id?rows().find(x=>F.parseMessage(x,log).id===t.m.id):t.a.isConnected?t.a:undefined;
  // reactions are aggregates without authors ("❤️2", skin-tone variants are separate graphemes): our
  // emoji's count must grow from its value right before the click, or someone else's identical
  // emoji (or an unrelated change) would confirm a reaction that never landed
  // (Messenger exposes no per-user ownership here, so a click that toggles an existing own reaction off is reported as not landed)
  const count=re=>{
   const g=[...new Intl.Segmenter().segment(re)].map(x=>x.segment);let total=0;
   for(let i=0;i<g.length;i++){if(g[i]!==emoji)continue;let n='';while(/^\d$/.test(g[i+1]||''))n+=g[++i];total+=n?+n:1;}
   return total;
  };
  const now=()=>{const m=ours();return m?count(F.parseMessage(m,log).re):-1};
  // no baseline without the message on screen: a remount with old reactions must not look like a new one
  const before=now();
  if(before<0)return 'the message is no longer on screen; nothing was changed';
  F.press(pick);
  const ok=await waitFor(()=>now()>before,3000,150);
  if(!ok)return 'the reaction did not land on the message';
  return{text:'reacted '+emoji+' to '+(t.m.sender||'a message')+': '+(t.m.text||'['+(t.m.att||'attachment')+']')};
 };
 // Arm a reply: the message's toolbar Reply button makes Messenger quote
 // it above the composer; the caller then sends the reply text normally.
 F.msgReplyOpen=async(match,nth=0)=>{
  const t=await F.msgTarget(match,nth);
  if(t.err)return t.err;
  const btn=await F.msgToolbarBtn(t.a,/^reply|reply|trả lời|répondre/i);
  if(!btn)return 'no reply button on that message';
  const log=document.querySelector('[role=log]');
  const quotes=()=>[...document.querySelectorAll('div,span')].filter(e=>!log.contains(e)&&!e.contains(log)&&e.children.length<4&&/replying to|đang trả lời|vous répondez/i.test(e.textContent||'')&&e.getBoundingClientRect().width>0);
  // only a quote that appears after our click counts: a sidebar preview or an earlier quote must not confirm it
  const had=new Set(quotes());
  F.press(btn);
  const banner=await waitFor(()=>quotes().find(e=>!had.has(e))||null,4000,150);
  if(!banner)return 'the reply quote did not appear above the message box';
  return{text:'replying to '+(t.m.sender||'a message')+': '+(t.m.text||'['+(t.m.att||'attachment')+']')};
 };
})();
