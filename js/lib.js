(()=>{
 if(window.__fb)return;
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const clean=s=>(s||'').replace(/[͏​-‏⁠﻿]/g,'').replace(/[ \t \u202f]+/g,' ').replace(/ *\n */g,'\n').trim();
 const vtext=(root,visibleOnly=false,includeAriaHidden=false,preserveSpace=false)=>{
  const w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),o=[];let n;
  while(n=w.nextNode()){
   const t=n.nodeValue,p=n.parentElement;if(!t||(!preserveSpace&&!t.trim())||(!visibleOnly&&t.includes('͏'))||!p||!visibleOnly&&p.closest('blockquote'))continue;
   if(visibleOnly){
    if(p.closest('[hidden]')||!includeAriaHidden&&p.closest('[aria-hidden="true"]'))continue;
    const shown=p.checkVisibility?p.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}):p.getClientRects().length&&getComputedStyle(p).visibility==='visible';
    if(!shown){
     if(getComputedStyle(p).display!=='contents')continue;
     let hidden=false;for(let e=p;e;e=e.parentElement){const s=getComputedStyle(e);if(s.display==='none'||s.visibility!=='visible'||Number(s.opacity)===0){hidden=true;break}}
     if(hidden)continue;const r=document.createRange();r.selectNodeContents(n);if(!r.getClientRects().length)continue;
    }
   }
   const c=t.replace(/[͏​-‏⁠﻿]/g,'').replace(/ /g,' ');if(preserveSpace?c:c.trim())o.push(preserveSpace?c:c.trim());
  }
  return o;
 };
 const waitFor=async(f,ms=10000,step=60)=>{const t=Date.now();for(;;){let v;try{v=await f()}catch(e){}if(v)return v;if(Date.now()-t>ms)return null;await sleep(step);}};
 // The verified-badge tooltip is accessibility metadata that lands inside author headers; shorten it there only,
 // never in message text or drafts, which must compare and read back exactly.
 const shortBadge=s=>s.replace(/Accounts with a verified badge have been authenticated and can be Meta Verified subscribers or notable persons or brands\.?|Các tài khoản có huy hiệu đã xác minh đều .*?nổi tiếng\.?|^Tài khoản đã xác minh$|^Verified account$|^Compte vérifié$|Les comptes avec un badge Vérifié ont été authentifiés\. Il peut s[’']agir d[’']abonnés Meta Verified ou de personnes ou de marques notables\.?/gi,'Verified');
 const visible=e=>e.isConnected&&e.getClientRects().length&&getComputedStyle(e).visibility==='visible';
 const enabled=e=>!e.matches(':disabled')&&e.closest('[aria-disabled="true" i],[aria-disabled="false" i]')?.getAttribute('aria-disabled').toLowerCase()!=='true';
 // Use application buttons: removing a modal leaves React's focus trap and state alive.
 const dismissRestore=async()=>{
  const deadline=Date.now()+5000,clicked=new WeakSet();let acted=false,quiet=0,cancelled=false;
  const blockedErr=()=>Error('Messenger history prompt blocked input; use `fb unlock` or inspect with `fb page`');
  while(true){
   const ds=[...document.querySelectorAll('[role=dialog]')];
   const d=ds.find(d=>/PIN/i.test(d.innerText)&&/restore|khôi phục|restaur/i.test(d.innerText)&&d.querySelector('input,[role=textbox]'));
   const confirm=ds.find(d=>/Continue without restoring|Tiếp tục mà không khôi phục|Continuer sans restaurer/i.test(d.innerText));
   if(confirm){
    // NEVER "Don't restore messages": that declines the restore for this
    // device, and the PIN prompt `fb unlock` waits for never comes back.
    // Cancel returns to the prompt untouched; the read reports blocked.
    if(cancelled)throw blockedErr();
    const b=[...confirm.querySelectorAll('button,[role=button]')].find(b=>visible(b)&&/^(Cancel|Hủy|Annuler)$/i.test(clean(b.getAttribute('aria-label')||b.innerText)));
    if(!b)throw blockedErr();
    if(!clicked.has(b)){b.click();clicked.add(b);cancelled=true;acted=true;}
    await sleep(60);continue;
   }
   if(!d){
    if(!acted)return true;
    if(!quiet)quiet=Date.now();
    if(Date.now()-quiet>=250)return true;
    await sleep(50);continue;
   }
   quiet=0;
   // The prompt is back (or never left) after a Close + Cancel cycle: it can
   // only be cleared by unlocking or by declining, and a read does neither.
   if(cancelled||Date.now()>deadline)throw blockedErr();
   const b=[...d.querySelectorAll('button,[role=button]')].find(b=>visible(b)&&/^(Close|Đóng|Fermer)$/i.test(clean(b.getAttribute('aria-label')||b.innerText)));
   if(b&&!clicked.has(b)){b.click();clicked.add(b);acted=true;}
   await sleep(60);
  }
 };
 // Facebook draws most emoji as <img alt="😀">, which innerText drops. Swap them for text only
 // while reading, in one synchronous step, so the page never renders the change.
 const emojiText=e=>{
  const swaps=[...e.querySelectorAll('img[alt]')].filter(i=>/^[\p{Extended_Pictographic}\p{Emoji_Component}]+$/u.test(i.alt)).map(i=>{const t=document.createTextNode(i.alt);i.replaceWith(t);return [i,t]});
  try{return e.innerText}finally{for(const [i,t] of swaps)t.replaceWith(i)}
 };
 const postText=e=>{
  if(!e)return '';
  const text=clean(emojiText(e));
  for(const b of e.querySelectorAll('[role=button],button')){
   const label=clean(b.innerText);
   if(!/^(See less|Thu gọn|Afficher moins|Réduire)$/i.test(label)||!visible(b)||!text.endsWith(label))continue;
   const tail=document.createRange();tail.selectNodeContents(e);tail.setStartAfter(b);
   if(!clean(tail.toString()))return clean(text.slice(0,-label.length));
  }
  return text;
 };
 /* what a comment says, each part on one line: its text, then the preview of a link in it. The name of its
    author is a link and left out */
 const COMMENT='[role=article][aria-label]';
 const commentParts=a=>[...a.querySelectorAll('[dir=auto]')].filter(e=>e.closest(COMMENT)===a&&!e.parentElement.closest('[dir=auto]')&&!e.closest('a[href]')).map(e=>postText(e).replace(/\s+/g,' ')).filter(Boolean);
 const commentText=a=>commentParts(a).join(' ');
 const postCards=()=>{
  const marker='[data-ad-rendering-role=profile_name]';
  const cards=[...document.querySelectorAll('[aria-posinset]')].filter(u=>u.querySelector(marker));
  for(const name of document.querySelectorAll(marker)){
   if(cards.some(u=>u.contains(name))||name.closest('blockquote'))continue;
   for(let u=name.parentElement;u&&u!==document.body;u=u.parentElement){
    if(u.matches('[role=main]')||u.querySelector(marker)!==name)break;
    if(u.querySelector('[data-ad-rendering-role=story_message],[data-ad-rendering-role=like_button]')){cards.push(u);break;}
   }
  }
  return cards;
 };
 const canon=h=>{try{const u=new URL(h,location.href);const KEEP=['fbid','story_fbid','id','v','set','idorvanity','q'];const mp=u.searchParams.get('multi_permalinks');if(mp&&/^\/groups\/\d+\/?$/.test(u.pathname))return u.pathname.replace(/\/?$/,'/posts/'+mp);for(const p of [...u.searchParams.keys()])if(!KEEP.includes(p))u.searchParams.delete(p);return u.pathname+u.search;}catch(e){return ''}};
 const groupPath=h=>{try{const u=new URL(h,location.href);const m=u.pathname.match(/^\/groups\/([^/]+)\/?$/);if(!m)return null;if(/^(feed|discover|joins|create|search)$/.test(m[1]))return null;return '/groups/'+m[1];}catch(e){return null}};
 const profilePath=h=>{try{const u=new URL(h,location.href);if(!/^https?:$/.test(u.protocol)||!/^(?:[a-z0-9-]+\.)*facebook\.com$/i.test(u.hostname)||/^(?:l|lm)\./i.test(u.hostname))return null;const pp=u.pathname.match(/^\/people\/[^/]+\/(\d+)\/?$/);if(pp)return '/profile.php?id='+pp[1];const gu=u.pathname.match(/^\/groups\/[^/]+\/user\/(\d+)\/?$/);if(gu)return '/profile.php?id='+gu[1];if(u.pathname==='/profile.php'){const id=u.searchParams.get('id');return /^\d+$/.test(id||'')?'/profile.php?id='+id:null;}const m=u.pathname.match(/^\/([A-Za-z0-9.]{3,})\/?$/);if(!m)return null;if(/^(groups|watch|reels?|videos|events|pages|search|friends|notifications|messages|marketplace|gaming|bookmarks|settings|help|login|login\.php|l\.php|sharer|sharer\.php|dialog|plugins|hashtag|checkpoint|ajax|photo|photo\.php|permalink\.php|story\.php|share|media|albums|notes|offers|jobs|fundraisers|saved|memories|news|local|people|home|menu|privacy|terms|about|developers|careers)$/i.test(m[1]))return null;return '/'+m[1];}catch(e){return null}};
 /* a group's name is the first line of its first link; the other lines of all its links are details */
 const addGroup=(m,p,lines)=>{const cur=m.get(p);if(!cur){m.set(p,{name:lines[0],info:lines.slice(1)});return}for(const l of lines)if(l!==cur.name&&!cur.info.includes(l))cur.info.push(l)};
 const TIME=/^(\d+\s*(giây|phút|giờ|ngày|tuần|tháng|năm)(\s*trước)?|Hôm qua.*|Vừa xong|Yesterday.*|Just now|\d+\s*(s|m|h|d|w|y|hr|hrs|min|mins)|\d+\s+(seconds?|minutes?|hours?|days?|weeks?|months?|years?)(\s+ago)?|\d{1,2}\s+tháng\s+\d{1,2}.*|(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}.*|il y a .*|hier.*|aujourd[’']hui(\s+[àa]\s+\d{1,2}[:h]\d{2})?|[àa] l[’']instant|\d+\s*(j|sem\.?|ans?)|\d+\s+(secondes?|minutes?|heures?|jours?|semaines?|mois|ans?)|(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)(\s+[àa]\s+\d{1,2}[:h]\d{2})?|(\d{1,2}|1er) (janv|févr|mars|avr|mai|juin|juil|août|sept|oct|nov|déc).*)$/i;
 const SPON=/^(Được tài trợ|Sponsored|Sponsorisé|Gesponsert|Patrocinado)/i;
 const trunc=(s,n)=>{if(!s)return s;const a=Array.from(s);return a.length>n?a.slice(0,n).join('')+'…':s;};
 const scrollerOf=el=>{let p=el;while(p&&p!==document.body&&p!==document.documentElement){if(p.scrollHeight>p.clientHeight+20&&/auto|scroll/.test(getComputedStyle(p).overflowY))return p;p=p.parentElement;}return null;};
 const num=e=>{const g=e&&e.parentElement&&e.parentElement.parentElement;const t=g?g.innerText.trim():'';return /^[\d.,]+(?:[ \u00a0\u202f]\d{3})*(?:[ \u00a0\u202f]?[KMkmN])?$/.test(t)?t:'0';};
 const press=(el,{events=['pointerover','mouseover','pointerdown','mousedown','pointerup','mouseup','click'],valid=()=>true}={})=>{
  const identity=()=>[location.href,el.getAttribute('role'),el.getAttribute('aria-label')||clean(el.innerText),el.getAttribute('href')].join('\n');
  const key=identity();
  for(const t of events){
   if(!visible(el)||!enabled(el)||identity()!==key||!valid())throw Error('action target changed; nothing further was dispatched');
   const rc=el.getBoundingClientRect();const o={bubbles:true,cancelable:true,view:window,clientX:rc.x+rc.width/2,clientY:rc.y+rc.height/2,button:0,pointerId:1,pointerType:'mouse',isPrimary:true};
   const C=t.startsWith('pointer')?PointerEvent:MouseEvent;
   el.dispatchEvent(new C(t,{...o,buttons:t.endsWith('down')?1:0}));
  }
 };
 // Join two snapshots of a virtualized list: `older` was captured after scrolling up, `newer` before.
 // Rows that were unmounted in between are recovered from `newer`; messages that arrived meanwhile
 // extend it. Alignment is found on the MESSAGES only (date separators may differ) by id when present.
 const mergeChunks=(older,newer,key=m=>m&&m.id?'id:'+m.id:JSON.stringify(m))=>{
  const isMsg=m=>!(m&&m.d!==undefined);
  const om=older.map((m,i)=>[i,m]).filter(([,m])=>isMsg(m)),nm=newer.map((m,i)=>[i,m]).filter(([,m])=>isMsg(m));
  const a=om.map(([,m])=>key(m)),b=nm.map(([,m])=>key(m));
  // a separator that repeats the date already in effect adds nothing
  const tidy=l=>{let cur=null;return l.filter(m=>{if(isMsg(m))return true;if(m.d===cur)return false;cur=m.d;return true;});};
  if(!a.length||!b.length)return tidy(older.concat(newer));
  // Real message rows always carry an id. Without ids equal-looking messages are indistinguishable, so
  // only trust a long, varied suffix/prefix overlap (2+ rows that are not all the same message).
  if(a.some(k=>!k.startsWith('id:'))||b.some(k=>!k.startsWith('id:'))){
   if(a.join('\n')===b.join('\n'))return older;
   for(let k=Math.min(a.length,b.length);k>=2;k--){
    const ov=b.slice(0,k);
    if(new Set(ov).size<2)continue;
    if(a.slice(a.length-k).join('\n')===ov.join('\n'))return tidy(older.concat(newer.slice(nm[k-1][0]+1)));
   }
   return tidy(older.concat(newer));
  }
  // Anchor on the ids both snapshots share: everything of `newer` up to its last shared message is
  // already represented in `older` (a message missing from older's contiguous window was unsent, not
  // lost), whatever follows that point is newer than older's window and is appended.
  const inA=new Set(a);
  let last=-1;for(let i=0;i<b.length;i++)if(inA.has(b[i]))last=i;
  if(last>=0){
   // newer's tail is only newer than older's window if older ends at the last shared message;
   // otherwise it conflicts with what older saw (e.g. a message removed while another arrived)
   if(a.lastIndexOf(b[last])<a.length-1)return older;
   return tidy(older.concat(newer.slice(nm[last][0]+1)));
  }
  return tidy(older.concat(newer));                      // no overlap: a gap we cannot fill
 };
 // The per-message accessibility labels look like "<prefix> <time>, <sender>: <text>" in every locale and
 // with weekday/date/AM-PM variations ("Lúc Thứ bảy 23:45ch, Bạn: hi", "At 4:05 PM, Alice: hi",
 // "Lúc 15:33 12 Tháng 12, 2024, Bạn: hi"); the other label ("Nhập, Tin nhắn do ... gửi lúc ...") has its
 // comma BEFORE the time. Colon+space separates sender from text (the time's own colon has no space).
 const TIMERE=/\d{1,2}[:h.]\d{2}(?:\s?[AaPp]\.?[Mm]\.?)?/;
 const parseLabel=labels=>{
  // The sender separator is the LAST ", " before the colon, not the first
  // comma in the label: the timestamp of anything older than today carries
  // its own comma ("At September 5, 2026, 10:24 PM, You: hi"), and a finder
  // that wants a comma after the time never saw a date's label, so those
  // messages read as empty lines. A label whose only comma sits before the
  // time stays the secondary "Nhập, Tin nhắn do ... gửi lúc 18:43: x" form and
  // is skipped.
  const pick=labels.map(l=>{
   const tm=TIMERE.exec(l);
   if(!tm)return null;
   const colon=l.indexOf(': ');
   const sep=l.lastIndexOf(', ',colon<0?l.length:colon);
   return sep>tm.index?{l,tm,colon,sep}:null;
  }).find(Boolean);
  if(!pick)return {t:'',sender:'',text:''};
  const {l,tm,colon,sep}=pick;
  const before=l.slice(sep+2,colon<0?l.length:colon).trim();
  return {t:tm[0],sender:before,text:colon>=0?clean(l.slice(colon+2)):''};
 };
 /* placeholder rows or a spinner: more content of this list is on its way */
 const busy=(root,kinds='[role=progressbar],[data-visualcompletion=loading-state]')=>[...root.querySelectorAll(kinds)].some(visible);
 /* Facebook's own data store knows how many entries of a list are loaded and whether more follow.
    Returns a reader for the list whose record id matches `re`: {n,more}, or null when it is not tracked. */
 const storeList=re=>{
  let id=null;
  return ()=>{
   try{
    const src=window.require('CometRelayEnvironment').getStore().getSource();
    const read=i=>{const c=src.get(i),p=c?.page_info&&src.get(c.page_info.__ref);return c?.edges?.__refs&&typeof p?.has_next_page==='boolean'?{n:c.edges.__refs.length,more:p.has_next_page}:null};
    if(!id)id=src.getRecordIDs().find(i=>re.test(i)&&read(i))||null;
    return id?read(id):null;
   }catch(e){return null}
  };
 };
 window.__fb={busy,storeList,shortBadge,parseLabel,mergeChunks,press,sleep,clean,vtext,waitFor,visible,enabled,dismissRestore,postCards,postText,commentParts,commentText,COMMENT,canon,groupPath,profilePath,addGroup,TIME,SPON,trunc,scrollerOf,num};
})();
