(()=>{
 const F=window.__fb;
 const {sleep,clean,vtext,waitFor,canon,groupPath,profilePath,TIME,SPON,ACT,trunc,scrollerOf,num,pageLoading}=F;
 const main=()=>document.querySelector('[role=main]');
 const tab=s=>String(s==null?'':s).replace(/[\t\r\n]+/g,' ');
 const abs=h=>{try{const u=new URL(h,location.href);return u.pathname+u.search}catch(e){return h}};
 // canonical path; keeps the query only where it identifies the target (profile.php?id=, permalink.php?story_fbid=&id=, photo?fbid=)
 const stripQ=h=>{const c=canon(h);return c.includes('?')?c:(c.replace(/\/$/,'')||'/');};
 // scroll the page until `collect()` yields n rows or growth stalls
 const gather=async(n,collect,ms=25000,sc=null)=>{
  const t0=Date.now();let last=0,stall=0;const map=new Map();
  // The end of a list, as opposed to a pause while more loads: the scroller
  // sits pinned to its bottom and neither its height nor the row count moved
  // across settled rechecks — the same exhaustion test the chat-list scan
  // uses. Without it every short list paid the full 14-round stall tail.
  let endH=-1,endSeen=-1,endRounds=0;
  const metrics=el=>{
   if(el)return {h:el.scrollHeight,pos:el.scrollTop,clientH:el.clientHeight,bottom:el.scrollTop+el.clientHeight>=el.scrollHeight-2};
   const de=document.documentElement;
   return {h:de.scrollHeight,pos:window.scrollY,clientH:window.innerHeight,bottom:window.scrollY+window.innerHeight>=de.scrollHeight-2};
  };
  while(Date.now()-t0<ms){
   for(const r of collect())if(!map.has(r.k))map.set(r.k,r);
   if(map.size>=n)break;
   const el=typeof sc==='function'?sc():sc;
   const m=metrics(el);
   // While a load is in flight neither counter may advance: the height
   // and row count have not moved YET, and counting those settled
   // rechecks truncated lists whose next page was seconds out (a slow
   // pagination response reads exactly like the end of the list). The
   // overall ms cap still bounds a load that never finishes.
   const loading=pageLoading(el||document);
   if(map.size===last){if(!loading&&++stall>=14)break;}else{stall=0;last=map.size;}
   // only trust the bottom when scrolling demonstrably works on this
   // scroller (it moved, or there is nothing to scroll): a wrong scroller
   // must fall back to the stall tail, never truncate the list
   if(!loading&&m.bottom&&m.h===endH&&map.size===endSeen&&(m.pos>0||m.h<=m.clientH+2)){if(++endRounds>=3)break;}
   else{endRounds=0;endH=m.h;endSeen=map.size;}
   if(el)el.scrollTop+=el.clientHeight*0.8;else window.scrollBy(0,innerHeight*0.8);
   await sleep(220);
  }
  return [...map.values()].slice(0,n);
 };
 F.search=async(n)=>{
  const feed=await waitFor(()=>document.querySelector('[role=main] [role=feed] [role=article]')&&document.querySelector('[role=main] [role=feed]'),12000);
  if(!feed){const m=main();return {rows:[],note:m&&/không tìm thấy|no results|aucun résultat/i.test(m.innerText)?'no results':'no results loaded'};}
  const rows=await gather(n,()=>[...feed.querySelectorAll('[role=article]')].filter(a=>F.visible(a)).map(a=>{
   const links=[...a.querySelectorAll('a[href]')];
   const l=links.find(x=>/\/posts\/|pfbid|\/permalink|\/videos\/|\/reel\/|fbid=/.test(x.getAttribute('href')))||links[0];
   if(!l)return null;
   const all=vtext(a);
   const img=l.querySelector('img');
   const name=all[0]||clean((img&&img.alt)||'');
   const btn=new Set([...a.querySelectorAll('[role=button]')].map(b=>clean(b.innerText)));
   const info=all.slice(1).filter(c=>c!==name&&!btn.has(c)&&c!=='·');
   const url=stripQ(l.href);
   // what this row IS, from its link and the tab it was found on, so callers
   // can offer the right actions. Kinds an fb command can act on (post,
   // profile, page, group) carry a ref; the rest carry the full URL, which
   // only a browser or reader can open.
   const tab=location.pathname.split('/')[2]||'top';
   const kindOf=u=>{
    if(/\/groups\/[^/]+\/?$/.test(u))return 'group';
    if(/\/marketplace\/item\//.test(u))return 'listing';
    if(/\/events\/\d+/.test(u))return 'event';
    // a post's story_fbid is no photo: only the fbid parameter itself names one
    if(/\/photo|[?&]fbid=|\/photos\//.test(u))return 'photo';
    if(/\/watch|\/videos?\/|\/reel\//.test(u))return 'video';
    if(/\/posts\/|pfbid|\/permalink/.test(u))return 'post';
    return null;
   };
   const kind=kindOf(url)||({people:'profile',pages:'page',groups:'group',events:'event',photos:'photo',videos:'video',posts:'post',places:'place'})[tab]||'profile';
   const target=['photo','video','event','place','listing'].includes(kind)?'https://www.facebook.com'+url:{r:'u',v:url};
   // the row's own web address rides along as a fifth field: clients hold
   // only a ref for most kinds, and a ref cannot be opened in a browser.
   return {k:url,v:[name,target,trunc(info.join(' · '),160),kind,'https://www.facebook.com'+url]};
  }).filter(Boolean));
  return {rows:rows.map(r=>r.v)};
 };
 // people search narrowed by the page's own Friends filter chip; when the
 // chip is not offered, fall back to plain people results and say so
 F.searchFriends=async(n)=>{
  const chip=await waitFor(()=>[...document.querySelectorAll('[role=main] [role=button],[role=main] [role=switch],[role=main] [role=checkbox]')].find(b=>/^(Friends|Bạn bè|Amis)$/i.test(clean(b.innerText||b.getAttribute('aria-label')||''))),10000);
  let note;
  if(chip){
   // Wait for the filter to actually apply instead of a flat 1.8 s. The
   // chip reports aria-pressed the moment it is tapped, BEFORE the
   // filtered results arrive — reading on chip state alone can return
   // non-friends (reproduced upstream). What proves the filter landed is
   // the results changing: the feed or its rows re-render, a stranger row
   // leaves, or the result links differ. The chip state counts only with
   // a page that has stayed quiet (nothing loading) for a sustained
   // beat, and the cap stays as the timeout when the filter changes
   // nothing observable (every result already a friend).
   const feedEl=document.querySelector('[role=main] [role=feed]');
   const hadStranger=!!document.querySelector('[data-stranger]');
   const firstRow=feedEl?feedEl.querySelector('[role=article]'):null;
   const before=new Set(feedEl?[...feedEl.querySelectorAll('a[href]')].map(a=>a.getAttribute('href')):[]);
   chip.click();
   const changed=()=>{
    const f=document.querySelector('[role=main] [role=feed]');
    if(feedEl&&f!==feedEl)return true;
    if(hadStranger&&!document.querySelector('[data-stranger]'))return true;
    if(firstRow&&!firstRow.isConnected)return true;
    // sets on both sides: a result links its profile twice (avatar and name)
    if(f&&before.size){const now=new Set([...f.querySelectorAll('a[href]')].map(a=>a.getAttribute('href')));if(now.size!==before.size||[...now].some(h=>!before.has(h)))return true;}
    return false;
   };
   let calmSince=0;
   await waitFor(()=>{
    if(changed())return true;
    const pressed=chip.getAttribute('aria-pressed')==='true'||chip.getAttribute('aria-checked')==='true';
    if(pressed&&!pageLoading()){if(!calmSince)calmSince=Date.now();return Date.now()-calmSince>=500;}
    calmSince=0;return false;
   },4000,100);
  }else note='friends filter not offered by facebook here; showing all people';
  const r=await F.search(n);
  if(note&&!r.err)r.note=r.note?r.note+'; '+note:note;
  return r;
 };
 // marketplace search: listing cards link to /marketplace/item/<id>; the
 // card text is title, price and location in no guaranteed order, so the
 // price is the chunk that looks like money
 F.marketSearch=async(n)=>{
  const ok=await waitFor(()=>document.querySelector('[role=main] a[href*="/marketplace/item/"]'),12000);
  if(!ok)return {rows:[],note:'no listings loaded'};
  await sleep(500);
  const rows=await gather(n,()=>{
   const byPath=new Map();
   for(const a of document.querySelectorAll('[role=main] a[href*="/marketplace/item/"]')){
    const p=stripQ(a.getAttribute('href'));
    const chunks=vtext(a).map(clean).filter(Boolean);
    if(!chunks.length)continue;
    const price=chunks.find(c=>/^[$€£¥]|^[\d.,\s \u202f]+[$€£¥]$|^(Free|Miễn phí|Gratuit)$/i.test(c))||'';
    // a "Just listed" badge comes before the price and is not the listing's title
    const rest=chunks.filter(c=>c!==price&&!/^(Just listed|Annonce récente)$/i.test(c));
    if(!byPath.has(p))byPath.set(p,{title:rest[0]||'',price,loc:rest.slice(1).join(' · ')});
   }
   return [...byPath.entries()].map(([p,g])=>({k:p,v:[g.title,'https://www.facebook.com'+p,trunc([g.price,g.loc].filter(Boolean).join(' · '),120),'listing']}));
  });
  return {rows:rows.map(r=>r.v)};
 };
 F.friends=async(n)=>{
  const ok=await waitFor(()=>document.querySelector('[role=main] a[href*="friends_mutual"]')||document.querySelector('[role=main] [role=tablist]'),12000);
  if(!ok)return {rows:[],note:'no friends visible'};
  await sleep(600);
  const rows=await gather(n,()=>{
   const out=[];
   for(const m of document.querySelectorAll('[role=main] a[href*="friends_mutual"]')){
    const base=stripQ(m.href.replace(/\/friends_mutual.*/,''));
    const link=[...document.querySelectorAll('[role=main] a[href]')].find(a=>a!==m&&clean(a.innerText)&&stripQ(a.href)===base);
    if(!link)continue;
    out.push({k:base,v:[clean(link.innerText),{r:'u',v:base},clean(m.innerText)]});
   }
   return out;
  });
  return {rows:rows.map(r=>r.v)};
 };
 // A link the reader can see (display:contents wrappers have no boxes of their own).
 const linkShown=a=>{const st=getComputedStyle(a);return st.visibility==='visible'&&(a.getClientRects().length>0||st.display==='contents'&&!!clean(a.innerText))};
 /* an item's name is the first line of its first link; the other lines of all its links are details */
 const addLines=(m,p,lines)=>{const cur=m.get(p);if(!cur){m.set(p,{name:lines[0],info:lines.slice(1)});return}for(const l of lines)if(l!==cur.name&&!cur.info.includes(l))cur.info.push(l)};
 /* details can render on a later scroll pass than the name, so every pass merges into one entry
    per path; hidden anchors never count toward n; names come from rendered lines, not text nodes */
 const linkList=async(n,sel,pathOf,acc=new Map())=>{
  const scan=()=>{
   for(const a of document.querySelectorAll(sel)){
    const p=pathOf(a.getAttribute('href'));if(!p||!linkShown(a))continue;
    let lines=(a.innerText||'').split('\n').map(clean).filter(Boolean);
    if(!lines.length)lines=[clean(a.getAttribute('aria-label')||a.querySelector?.('img[alt]')?.alt||'')].filter(Boolean);
    /* a labelled action on an item already named ("View group": aria-label = its text) is not a detail */
    const label=clean(a.getAttribute('aria-label')||'');if(acc.has(p)&&label&&label===lines.join(' '))continue;
    if(lines.length)addLines(acc,p,lines);
   }
   return [...acc.keys()].map(k=>({k}));
  };
  await gather(n,scan);
  /* the limit can be reached before the last link's details render: let them settle once */
  await sleep(300);scan();
  return {rows:[...acc].slice(0,n).map(([p,g])=>[g.name,p,trunc(g.info.join(' · '),120)])};
 };
 let groupScan;
 F.groups=async(n,resume=false)=>{
  const ok=await waitFor(()=>document.querySelector('[role=main] a[href*="/groups/"]'),12000);
  if(!ok)return {rows:[],note:'no groups visible'};
  await sleep(600);
  return linkList(n,'[role=main] a[href]',groupPath,resume?(groupScan??=new Map()):new Map());
 };
 // browsable hub lists (events, pages, places): anchors in main whose
 // canonical path matches the hub's own link shape, gathered like groups.
 // The places page is a legacy directory with no [role=main] landmark at
 // all (verified live 2026-11-08: headings and links only), so its list
 // waits for a matching anchor anywhere in the document and gathers
 // document-wide; its rows are the "Things to do in <city>" pages.
 const placePath=h=>{const p=stripQ(h);return /^\/places\/[^/?#]+(\/\d+)?\/?$/.test(p)?p:null;};
 F.placePath=placePath;
 const hubList=async(n,ready,pathOf,note,anywhere=false)=>{
  const ok=await waitFor(()=>anywhere?[...document.querySelectorAll('a[href]')].some(a=>pathOf(a.getAttribute('href'))):document.querySelector(ready),12000);
  if(!ok)return {rows:[],note};
  await sleep(600);
  return linkList(n,anywhere?'a[href]':'[role=main] a[href]',pathOf);
 };
 F.events=async(n)=>hubList(n,'[role=main] a[href*="/events/"]',h=>{const p=stripQ(h);return /^\/events\/\d+\/?$/.test(p)?p:null;},'no events visible');
 F.pages=async(n)=>hubList(n,'[role=main] a[href]',h=>profilePath(h),'no pages visible');
 F.places=async(n)=>hubList(n,'[role=main] a[href*="/places/"]',placePath,'no places visible',true);
 F.groupMembers=async(n)=>{
  const ok=await waitFor(()=>document.querySelector('[role=main] a[href]'),12000);
  if(!ok)return {rows:[],note:'no members visible'};
  await sleep(600);
  const rows=await gather(n,()=>{
   const byPath=new Map();
   for(const a of document.querySelectorAll('[role=main] a[href]')){
    const p=profilePath(a.getAttribute('href'));if(!p)continue;
    const nm=clean(a.innerText||'');if(!nm||nm.length>80)continue;
    const block=a.closest('[role=listitem]')||a.closest('[role=article]')||(a.parentElement&&a.parentElement.parentElement);
    const chunks=(block?vtext(block):[nm]).map(clean).filter(Boolean);
    const cur=byPath.get(p)||{name:nm,info:[]};
    for(const c of chunks)if(c!==nm&&c!==cur.name&&!cur.info.includes(c)&&!/^(Add friend|Message|Follow|Friends|See all)$/i.test(c))cur.info.push(c);
    byPath.set(p,cur);
   }
   return [...byPath.entries()].map(([p,m])=>({k:p,v:[m.name,{r:'u',v:p},trunc(m.info.join(' · '),120)]}));
  /* a big group scrolls ~20 members a second: the default 25 s cut -n 500 at
     ~476, and a larger -n got no further. Scale with n; src/cmd.rs adds the extra time to the command limit. */
  },Math.min(120000,Math.max(25000,n*60)));
  return {rows:rows.map(r=>r.v)};
 };
 // a group's photos, newest first: the Media tab's photo permalinks. Rows
 // are [name, photo URL, description]; thumbnails without any label fall
 // back to a numbered name so every row stays addressable.
 F.groupPhotos=async(n)=>{
  const ok=await waitFor(()=>document.querySelector('[role=main] a[href*="/photo/?fbid="]'),12000);
  if(!ok)return {rows:[],note:'no photos visible'};
  await sleep(600);
  const rows=await gather(n,()=>{
   const byId=new Map();
   for(const a of document.querySelectorAll('[role=main] a[href*="/photo/?fbid="]')){
    let h=abs(a.href||a.getAttribute('href')||'');if(!h)continue;if(h.startsWith('/'))h='https://www.facebook.com'+h;
    const url=new URL(h);const id=url.searchParams.get('fbid');if(!id)continue;
    const img=a.querySelector('img');
    const descRaw=clean(a.getAttribute('aria-label')||a.title||(img&&(img.alt||img.title))||a.innerText||'');
    const block=a.closest('[role=listitem]')||a.closest('[role=article]')||a.parentElement;
    const blockRaw=block&&block!==a?clean(vtext(block).join(' ')):'';
    const desc=descRaw&&!/^no photo description/i.test(descRaw)?descRaw:'';
    const blockText=blockRaw&&!/^no photo description/i.test(blockRaw)?blockRaw:'';
    const name=desc||blockText||'Photo';
    // the description column carries whichever label text the name did
    // not use; it is empty only when the page offered just one
    const info=desc&&desc!==name?desc:(blockText&&blockText!==name?blockText:'');
    if(!byId.has(id))byId.set(id,{id,name:(/^(Photo|Foto|Фото)$/i.test(name)?`Photo ${byId.size+1}`:name),url:h,info});
   }
   return [...byId.values()].map(p=>({k:p.id,v:[trunc(p.name,120),p.url,trunc(p.info,200)]}));
  },Math.min(120000,Math.max(25000,n*120)));
  if(!rows.length)return {rows:[],note:'no photos visible'};
  return {rows:rows.map(r=>r.v)};
 };
 // a group's videos, newest first: the Media > Videos grid. Rows are
 // [title, video URL, uploader]; the title is the link's own text (the
 // caption), the uploader only exists inside the URL (/<user>/videos/<id>).
 F.groupVideos=async(n)=>{
  const ok=await waitFor(()=>document.querySelector('[role=main] a[href*="/videos/"]'),12000);
  if(!ok)return {rows:[],note:'no videos visible'};
  await sleep(600);
  const rows=await gather(n,()=>{
   const byId=new Map();
   for(const a of document.querySelectorAll('[role=main] a[href*="/videos/"]')){
    let h=abs(a.href||a.getAttribute('href')||'');if(!h)continue;if(h.startsWith('/'))h='https://www.facebook.com'+h;
    const m=h.match(/\/([^/?#]+)\/videos\/(\d+)/);if(!m)continue;
    const title=clean(a.innerText||a.getAttribute('aria-label')||'');
    if(!byId.has(m[2]))byId.set(m[2],{id:m[2],name:(title&&!/^video with no available description/i.test(title)?title:`Video ${byId.size+1}`),url:h,info:m[1]});
   }
   return [...byId.values()].map(v=>({k:v.id,v:[trunc(v.name,120),v.url,v.info]}));
  },Math.min(120000,Math.max(25000,n*120)));
  if(!rows.length)return {rows:[],note:'no videos visible'};
  return {rows:rows.map(r=>r.v)};
 };
 // a group's files: the Files tab is a table (name / type / modified), and
 // the name links to the post that shared the file, not a download. Rows
 // are [filename, permalink URL, "type · date · uploader"].
 F.groupFiles=async(n)=>{
  const ok=await waitFor(()=>document.querySelector('[role=main] a[href*="/permalink/"]'),12000);
  if(!ok)return {rows:[],note:'no files visible'};
  await sleep(600);
  const rows=await gather(n,()=>{
   const byUrl=new Map();
   for(const a of document.querySelectorAll('[role=main] a[href*="/permalink/"]')){
    const name=clean(a.innerText||'');if(!name)continue;
    let h=abs(a.href||a.getAttribute('href')||'');if(!h)continue;if(h.startsWith('/'))h='https://www.facebook.com'+h;
    const block=a.closest('[role=row]')||a.closest('[role=listitem]')||a.closest('tr')||a.parentElement;
    const rest=block?clean(vtext(block).join(' ')).replace(name,'').trim():'';
    // a file row is known by the table metadata beside the name (type /
    // date / uploader), not by the filename's shape: README, module.c
    // and design.sketch are files too
    if(!rest)continue;
    if(!byUrl.has(h))byUrl.set(h,{name,url:h,info:rest});
   }
   return [...byUrl.values()].map(f=>({k:f.url,v:[trunc(f.name,120),f.url,trunc(f.info,160)]}));
  },Math.min(120000,Math.max(25000,n*120)));
  if(!rows.length)return {rows:[],note:'no files visible'};
  return {rows:rows.map(r=>r.v)};
 };
 // a group's events, upcoming first then past: cards linking /events/<id>,
 // labelled with title, date and who created/shared them. Rows are
 // [title, event URL, "date · creator"].
 F.groupEvents=async(n)=>{
  const ok=await waitFor(()=>document.querySelector('[role=main] a[href*="/events/"]'),12000);
  if(!ok)return {rows:[],note:'no events visible'};
  await sleep(600);
  const rows=await gather(n,()=>{
   const byId=new Map();
   for(const a of document.querySelectorAll('[role=main] a[href*="/events/"]')){
    let h=abs(a.href||a.getAttribute('href')||'');if(!h)continue;if(h.startsWith('/'))h='https://www.facebook.com'+h;
    const m=h.match(/\/events\/(\d+)/);if(!m)continue;
    const block=a.closest('[role=listitem]')||a.closest('[role=article]')||a.parentElement;
    const ch=block?clean(vtext(block).join(' ')):'';
    const title=clean(a.innerText||'')||ch;
    if(!title)continue;
    const info=ch.startsWith(title)?ch.slice(title.length).trim():ch;
    if(!byId.has(m[1]))byId.set(m[1],{name:title,url:'https://www.facebook.com/events/'+m[1]+'/',info});
   }
   return [...byId.values()].map(e=>({k:e.url,v:[trunc(e.name,120),e.url,trunc(e.info,160)]}));
  },Math.min(120000,Math.max(25000,n*120)));
  if(!rows.length)return {rows:[],note:'no events visible'};
  return {rows:rows.map(r=>r.v)};
 };
 // a group's About tab: descriptive sections, not a feed. Rows are
 // [section, "", section text] — the same row shape as the other group
 // lists, so the app shows them the same way.
 F.groupAbout=async()=>{
  const m=await waitFor(()=>{const m=main();return m&&m.querySelector('h2')&&m},12000);
  if(!m)return {err:'group about not found'};
  await sleep(600);
  const rows=[];const seenT=new Set();
  for(const h of m.querySelectorAll('h2')){
   const title=clean(h.innerText||'');if(!title||seenT.has(title))continue;seenT.add(title);
   let box=h.parentElement,txt='';
   for(let up=0;box&&up<3;up++){const t=clean(vtext(box).join(' '));if(t.length>title.length){txt=t;break;}box=box.parentElement;}
   if(txt.startsWith(title))txt=txt.slice(title.length).trim();
   if(txt)rows.push([trunc(title,60),'',trunc(txt,600)]);
  }
  if(!rows.length){const t=clean(vtext(m).join(' '));if(t)rows.push(['About','',trunc(t,1000)]);}
  return {rows};
 };
 // a profile's / page's photos: the Photos tab grid (photo.php?fbid= links,
 // where the group grid uses /photo/?fbid= — the fbid is the identity in
 // both). Same row shape and fallbacks as the group photos.
 F.profilePhotos=async(n)=>{
  const ok=await waitFor(()=>document.querySelector('[role=main] a[href*="fbid="]'),12000);
  if(!ok)return {rows:[],note:'no photos visible'};
  await sleep(600);
  const rows=await gather(n,()=>{
   const byId=new Map();
   for(const a of document.querySelectorAll('[role=main] a[href*="fbid="]')){
    let h=abs(a.href||a.getAttribute('href')||'');if(!h)continue;if(h.startsWith('/'))h='https://www.facebook.com'+h;
    let id='';try{id=new URL(h).searchParams.get('fbid')||'';}catch(_){}
    if(!id)continue;
    const img=a.querySelector('img');
    const desc=clean(a.getAttribute('aria-label')||a.title||(img&&(img.alt||img.title))||a.innerText||'');
    const name=desc&&!/^no photo description/i.test(desc)&&!/^view photo \d+$/i.test(desc)?desc:'';
    if(!byId.has(id))byId.set(id,{id,name:(name||`Photo ${byId.size+1}`),url:h,info:''});
   }
   return [...byId.values()].map(p=>({k:p.id,v:[trunc(p.name,120),p.url,p.info]}));
  },Math.min(120000,Math.max(25000,n*120)));
  if(!rows.length)return {rows:[],note:'no photos visible'};
  return {rows:rows.map(r=>r.v)};
 };
 // a profile's albums: tiles linking the album (set=a.<id>), labelled with
 // the album name and its photo count. Rows are [name, album URL, count].
 F.profileAlbums=async(n)=>{
  const ok=await waitFor(()=>document.querySelector('[role=main] a[href*="set=a."]'),12000);
  if(!ok)return {rows:[],note:'no albums visible'};
  await sleep(600);
  const rows=await gather(n,()=>{
   const byId=new Map();
   for(const a of document.querySelectorAll('[role=main] a[href*="set=a."]')){
    let h=abs(a.href||a.getAttribute('href')||'');if(!h)continue;if(h.startsWith('/'))h='https://www.facebook.com'+h;
    let id='';try{id=new URL(h).searchParams.get('set')||'';}catch(_){}
    if(!id||!id.startsWith('a.'))continue;
    const ch=vtext(a).map(clean).filter(Boolean);
    const name=clean(a.getAttribute('aria-label')||'')||ch[0]||'';
    if(!name)continue;
    const info=ch.filter(c=>c!==name).join(' · ');
    if(!byId.has(id))byId.set(id,{id,name,url:h,info});
   }
   return [...byId.values()].map(p=>({k:p.id,v:[trunc(p.name,120),p.url,trunc(p.info,120)]}));
  },Math.min(120000,Math.max(25000,n*120)));
  if(!rows.length)return {rows:[],note:'no albums visible'};
  return {rows:rows.map(r=>r.v)};
 };
 // a profile's reels: the Reels tab grid of /reel/<id> tiles. Tiles carry
 // no title — the only text is a view count — so rows fall back to a
 // numbered name and keep the count as the info, like the photo grids.
 F.profileReels=async(n)=>{
  const ok=await waitFor(()=>document.querySelector('[role=main] a[href*="/reel/"]'),12000);
  if(!ok)return {rows:[],note:'no reels visible'};
  await sleep(600);
  const rows=await gather(n,()=>{
   const byId=new Map();
   for(const a of document.querySelectorAll('[role=main] a[href*="/reel/"]')){
    let h=abs(a.href||a.getAttribute('href')||'');if(!h)continue;if(h.startsWith('/'))h='https://www.facebook.com'+h;
    const m=h.match(/\/reel\/(\d+)/);if(!m)continue;
    const block=a.closest('[role=listitem]')||a.parentElement;
    const cnt=block?vtext(block).map(clean).find(c=>/^[\d.,]+\s*[KM]?$/.test(c))||'':'';
    if(!byId.has(m[1]))byId.set(m[1],{name:`Reel ${byId.size+1}`,url:'https://www.facebook.com/reel/'+m[1]+'/',info:cnt?cnt+' views':''});
   }
   return [...byId.values()].map(p=>({k:p.url,v:[p.name,p.url,p.info]}));
  },Math.min(120000,Math.max(25000,n*120)));
  if(!rows.length)return {rows:[],note:'no reels visible'};
  return {rows:rows.map(r=>r.v)};
 };
 // the pokes page (facebook.com/pokes): an incoming list (people who
 // poked you, each row with a profile link, a "poked you ..." line and a
 // Poke back button) over a Suggested Pokes list (name + Poke button, no
 // link). Rows are [name, profile URL, detail, action] with action
 // "back" or "poke"; suggested rows have no URL.
 F.pokeRow=(btn,needLink)=>{
  const btnText=clean(btn.innerText||'');
  let el=btn;
  for(let up=0;el&&up<8;up++){
   el=el.parentElement;if(!el)break;
   const t=clean(el.innerText||'');
   if(t.length>160)return null;
   if(t.length<=btnText.length+1)continue;
   if(needLink&&!el.querySelector('a[href]'))continue;
   return el;
  }
  return null;
 };
 F.pokeRows=()=>{
  const out=new Map();
  for(const b of document.querySelectorAll('button')){
   const label=clean(b.innerText||'');
   const back=/^poke back$/i.test(label),sug=/^poke$/i.test(label);
   if(!back&&!sug)continue;
   const row=F.pokeRow(b,back);if(!row)continue;
   const text=clean(row.innerText||'').replace(/\n+/g,' ');
   if(back){
    const a=row.querySelector('a[href]');if(!a)continue;
    let h=abs(a.href||a.getAttribute('href')||'');if(!h)continue;if(h.startsWith('/'))h='https://www.facebook.com'+h;
    const name=clean(a.innerText||'');if(!name)continue;
    const info=text.replace(name,'').replace(/\s*poke back$/i,'').replace(/^profile photo\s*/i,'').trim();
    out.set('in:'+h,[name,h,info,'back']);
   }else{
    const name=text.replace(/^profile photo\s*/i,'').replace(/\s*poke$/i,'').trim();
    if(!name||name.length>60)continue;
    out.set('sg:'+name.toLowerCase(),[name,'','Suggested poke','poke']);
   }
  }
  return out;
 };
 F.pokes=async(n)=>{
  const ok=await waitFor(()=>[...document.querySelectorAll('button')].some(b=>/^poke( back)?$/i.test(clean(b.innerText||''))),12000);
  if(!ok)return {rows:[],note:'no pokes'};
  await sleep(600);
  const rows=await gather(n,()=>[...F.pokeRows().entries()].map(([k,v])=>({k,v})),Math.min(120000,Math.max(25000,n*120)));
  if(!rows.length)return {rows:[],note:'no pokes'};
  return {rows:rows.map(r=>r.v)};
 };
 // a profile's match key: the path, except profile.php keeps its id —
 // /profile.php on its own is every numeric profile at once, and
 // matching it poked the wrong person (Codex review, PR #96).
 F.pokeKey=(href)=>{
  try{
   const u=new URL(abs(href||''),location.href);
   const pth=u.pathname.replace(/\/$/,'');
   if(pth==='/profile.php'){const id=u.searchParams.get('id');if(id)return '/profile.php?id='+id;}
   return pth;
  }catch(_){return '';}
 };
 // find one poke row for a person: by profile key when the spec is a
 // URL or path, else by exact name. Returns {name, via} or {err}.
 F.pokeFind=(who)=>{
  const w=String(who||'').trim();if(!w)return {err:'no person given'};
  const specKey=F.pokeKey(w);
  const cands=[];
  for(const b of document.querySelectorAll('button')){
   const label=clean(b.innerText||'');
   if(!/^(poke back|poke)$/i.test(label))continue;
   const row=F.pokeRow(b,label==='Poke back');if(!row)continue;
   const a=row.querySelector('a[href]');
   const key=a?F.pokeKey(a.href||a.getAttribute('href')||''):'';
   const name=a?clean(a.innerText||''):clean(row.innerText||'').replace(/\n+/g,' ').replace(/^profile photo\s*/i,'').replace(/\s*poke$/i,'').trim();
   if(name)cands.push({b,name,key,via:label,row});
  }
  let m=specKey?cands.filter(c=>c.key&&c.key===specKey):[];
  if(!m.length)m=cands.filter(c=>c.name.toLowerCase()===w.toLowerCase());
  if(!m.length)return {err:'no poke row for '+w};
  if(m.length>1)return {err:'several poke rows match '+w};
  return m[0];
 };
 // pokeFind with the page given time to work: goto returns before the
 // rows render, and suggested rows only mount as the page scrolls —
 // wait for the first rows, then scroll until the target mounts or
 // the page stops growing.
 F.pokeSearch=async(who)=>{
  await waitFor(()=>[...document.querySelectorAll('button')].some(b=>/^poke( back)?$/i.test(clean(b.innerText||''))),12000);
  let hit=F.pokeFind(who);
  if(!hit.err)return hit;
  let lastH=0,still=0;
  for(let i=0;i<40;i++){
   window.scrollBy(0,Math.max(600,innerHeight||600));
   await sleep(500);
   hit=F.pokeFind(who);
   if(!hit.err)return hit;
   const h=(document.documentElement&&document.documentElement.scrollHeight)||0;
   if(h===lastH){if(++still>=3)break;}else{still=0;lastH=h;}
  }
  return hit;
 };
 // serializable view of pokeSearch for --dry: who would be poked
 F.pokePeek=async(who)=>{const h=await F.pokeSearch(who);return h.err?{err:h.err}:{name:h.name,via:h.via};};
 F.poke=async(who)=>{
  const hit=await F.pokeSearch(who);
  if(hit.err)return {err:hit.err};
  const before=clean(hit.row.innerText||'');
  hit.b.click();
  const changed=await waitFor(()=>!document.contains(hit.b)||clean(hit.row.innerText||'')!==before,6000);
  if(!changed)return {err:'the poke did not register for '+hit.name};
  return {poked:hit.name,via:hit.via};
 };
 F.notifs=async(n)=>{
  const ok=await waitFor(()=>document.querySelector('[role=main] [role=list] [role=listitem] a[href]')||document.querySelector('[role=list] [role=listitem] a[href]'),12000);
  if(!ok)return {rows:[],note:'no notifications'};
  await sleep(500);
  const sc=document;
  const rows=await gather(n,()=>[...document.querySelectorAll('[role=list] [role=listitem]')].map(li=>{
   const a=li.querySelector('a[href]');if(!a)return null;
   const unread=!![...a.querySelectorAll('[role=button]')].length;
   const ch=vtext(a);
   const ti=ch.findIndex(c=>TIME.test(c));
   const time=ti>=0?ch[ti]:'';
   const body=ch.filter((c,i)=>i!==ti&&!/^(Chưa đọc|Unread|Non lu)$/i.test(c)).join(' ').replace(/ ([:,.!?])/g,'$1');
   const h=abs(a.href);
   return {k:h+body,v:[time,unread?'!':'-',trunc(body,140),{r:'p',v:h}]};
  }).filter(Boolean));
  return {rows:rows.map(r=>r.v)};
 };
 F.profile=async(n)=>{
  // A profile header (h1) is enough: some profile layouts never mount a
  // [role=tablist], and everything below already tolerates a missing one.
  // Requiring the tablist hard-failed `profile me` — and with it BlindFB's
  // sign-in session verification — on those profiles (BlindFB #28).
  const m=await waitFor(()=>{const m=main();return m&&(m.querySelector('[role=tablist]')||m.querySelector('h1'))&&m},15000);
  if(!m)return {err:'profile not found / not accessible'};
  await sleep(700);
  const lines=[];
  const big=[...m.querySelectorAll('h1,h2,span,div')].filter(e=>e.children.length<=3&&/\S/.test(e.innerText||'')&&e.innerText.length<70&&parseFloat(getComputedStyle(e).fontSize)>=26).sort((a,b)=>parseFloat(getComputedStyle(b).fontSize)-parseFloat(getComputedStyle(a).fontSize))[0];
  const name=clean(big?big.innerText:document.title.replace(/^\(\d+\)\s*/,'').replace(/\s*\|.*$/,''));
  lines.push('name\t'+tab(name));
  lines.push('url\t'+stripQ(location.href));
  const fr=[...m.querySelectorAll('a[href*="friends"]')].find(a=>/\d/.test(a.innerText));
  if(fr)lines.push('friends\t'+tab(clean(fr.innerText)));
  const fo=[...m.querySelectorAll('a[href*="followers"],a[href*="following"]')].filter(a=>/\d/.test(a.innerText)).map(a=>clean(a.innerText));
  if(fo.length)lines.push('follow\t'+tab(fo.join(' / ')));
  for(const l of m.querySelectorAll('[role=list]')){
   if(l.closest('[role=tablist]')||l.closest('[role=feed]'))continue;
   const items=[...l.children].map(c=>clean(vtext(c).join(' '))).filter(Boolean);
   if(!items.length||items.length>12)continue;
   const lab=l.getAttribute('aria-label')||'';
   lines.push(tab(lab?trunc(lab,24):'info')+'\t'+tab(items.join(' | ')));
  }
  const tl=m.querySelector('[role=tablist]');
  const btns=[...m.querySelectorAll('[role=button]')].filter(b=>!b.closest('[role=tablist],[role=feed],[role=list]')&&tl&&(tl.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_PRECEDING)&&/\S/.test(b.innerText)&&b.innerText.length<22&&!b.querySelector('img')&&clean(b.innerText)!==name&&!/\d/.test(b.innerText)).map(b=>clean(b.innerText));
  const bio=[...m.querySelectorAll('[data-pagelet*=ProfileTilesFeed],[data-pagelet*=Intro]')].map(e=>clean(vtext(e).join(' | '))).filter(Boolean);
  if(bio.length)lines.push('intro\t'+tab(trunc(bio[0],400)));
  lines.push('actions\t'+tab([...new Set(btns)].slice(0,12).join(' | ')));
  return {lines};
 };
 F.postView=async(n)=>{
  const find=()=>{for(const d of document.querySelectorAll('[role=dialog]'))if(d.querySelector('[data-ad-rendering-role=profile_name]'))return d;const m=main();return m&&m.querySelector('[data-ad-rendering-role=profile_name]')&&m;};
  const root=await waitFor(find,15000);
  if(!root)return {err:'post not found'};
  await sleep(800);
  const g=r=>root.querySelector('[data-ad-rendering-role='+r+']');
    const ch=vtext(g('profile_name').parentElement.parentElement.parentElement);
  const ti=ch.findIndex((c,i)=>i<12&&TIME.test(c));
  const head=ch.slice(0,ti<0?1:ti).filter(c=>c!=='·');
  const msg=g('story_message');
  const lines=[];
  lines.push('by\t'+tab(head.join(' / '))+(ti>=0?'\t'+tab(ch[ti]):''));
  lines.push('stats\t'+num(g('like_button'))+'/'+num(g('comment_button'))+'/'+num(g('share_button'))+'\t(react/comment/share)');
  if(msg)lines.push('text\t'+tab(F.postText(msg).replace(/\n/g,' ⏎ ')));
  const media=[...root.querySelectorAll('a[href*="/photo"] img,a[href*="/photo"],video')].length;
  if(media)lines.push('media\t'+media);
  const scEl=()=>{const a=root.querySelector('[role=article][aria-label]');return (a&&scrollerOf(a))||scrollerOf(root)||null;};
  const com=await gather(n,()=>[...root.querySelectorAll('[role=article][aria-label]')].map(a=>{
   const c=vtext(a).filter(x=>x!=='·');
   const ti=c.findIndex((x,i)=>i<6&&TIME.test(x));
   const end=c.findIndex((x,i)=>i>(ti<0?0:ti)&&ACT.test(x));
   const body=c.slice(ti<0?1:ti+1,end<0?c.length:end).filter(x=>!/^(của tác giả|Author|Auteur|Top fan|Người hâm mộ.*)$/i.test(x)).join(' ');
   const lab=a.getAttribute('aria-label')||'';
   const nested=!!a.parentElement.closest('[role=article][aria-label]');
   const ref=[...a.querySelectorAll('a[href]')].map(x=>profilePath(x.getAttribute('href'))).find(Boolean)||'';
   const links=F.commentLinks([...a.querySelectorAll('a[href]')].map(x=>({href:x.href,raw:x.getAttribute('href'),text:x.innerText||''})));
   return {k:lab+body,ref,links,v:[(nested?'  ↳':'')+c[0],ti>=0?c[ti]:'',trunc(body,300)]};
  }),20000,scEl);
  for(const c of com){if(c.ref)lines.push('cu\t'+tab(c.ref));lines.push('c\t'+c.v.map(tab).join('\t'));for(const l of c.links||[])lines.push('cl\t'+tab(l.url)+'\t'+tab(l.label));}
  return {lines};
 };
})();
