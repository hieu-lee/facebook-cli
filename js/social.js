(()=>{
 const F=window.__fb;
 const {COMMENT,commentParts,commentText,sleep,clean,waitFor,visible,enabled,profilePath,vtext,trunc}=F;
 const main=()=>document.querySelector('[role=main]');
 const first=e=>clean(e.innerText||e.getAttribute('aria-label')||'').split('\n')[0].trim();
 const pressable=(root,re)=>[...root.querySelectorAll('[role=button],button')].filter(b=>visible(b)&&enabled(b)&&re.test(first(b)));
 /* a page's Following button opens a dialog with labelled choices in place of a menu */
 const menuItems=()=>[...document.querySelectorAll('[role=menuitem],[role=menuitemradio],[role=dialog] label')].filter(visible);
 const itemOf=re=>menuItems().find(i=>re.test(first(i)));
 const closeMenu=async()=>{document.activeElement?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',keyCode:27,bubbles:true}));await waitFor(()=>!menuItems().length,2000,50)};
 /* every action has two steps, so that the caller can still stop before the one that counts:
    `prepare` answers 'ready', 'already' or why not, `commit` answers true or why not */
 let commit=null;
 F.commit=async()=>{const c=commit;commit=null;return c?await c():'nothing to do'};

 // ---- people: the relation buttons above a profile's tabs
 const P={
  accept:/^(Confirm request|Confirm|Xác nhận lời mời|Xác nhận|Confirmer la demande|Confirmer)$/i,
  decline:/^(Delete request|Delete|Gỡ lời mời|Xóa lời mời|Supprimer la demande|Supprimer)$/i,
  add:/^(Add friend|Thêm bạn bè|Ajouter un ami|Ajouter)$/i,
  friends:/^(Friends|Bạn bè|Amis|Ami\(e\)s)$/i,
  unfriend:/^(Unfriend|Hủy kết bạn|Retirer de la liste d.ami.*|Retirer)$/i,
  follow:/^(Follow|Theo dõi|Suivre|S.abonner|Sledovat|Sledovať|Подписаться|Jälgi)$/i,
  following:/^(Following|Đang theo dõi|Suivi\(e\)|Abonnée?|Abonné\(e\)|Sledujete|Вы подписаны|Jälgid)$/i,
  unfollow:/^(Unfollow|Bỏ theo dõi|Ne plus suivre|Se désabonner|Přestat sledovat|Prestať sledovať|Отписаться|Отменить подписку|Lõpeta jälgimine)$/i,
  yes:/^(Confirm|Xác nhận|Confirmer|Unfollow|Bỏ theo dõi|Update|Cập nhật|Mettre à jour|Unfriend|Hủy kết bạn)$/i,
 };
 const relation=re=>{
  const m=main(),tabs=m?.querySelector('[role=tablist]');if(!tabs)return null;
  const own=pressable(m,re).filter(b=>!b.closest('[role=tablist],[role=feed],[role=list],[role=article]')&&(tabs.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_PRECEDING));
  return own.length===1?own[0]:null;
 };
 /* the "…" menus of the header, also beside the tabs: what they share with the tabs holds no post */
 const headerMenus=()=>{
  const m=main(),tabs=m?.querySelector('[role=tablist]');if(!tabs)return [];
  const cards=F.postCards();
  return [...m.querySelectorAll('[role=button][aria-haspopup=menu]')].filter(b=>{
   if(!visible(b)||!enabled(b)||b.closest('[role=tablist],[role=feed],[role=list],[role=article],[role=dialog]'))return false;
   let box=tabs;while(!box.contains(b))box=box.parentElement;
   return !!(tabs.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_PRECEDING)||!box.querySelector('[role=article],[role=feed]')&&!cards.some(c=>box.contains(c));
  });
 };
 /* a declined request is gone when its button is, also a disabled one, while the page is complete */
 const declined=ms=>{
  let since=0;
  return waitFor(()=>{
   if(relation(P.add))return true;
   const m=main(),still=!m?.querySelector('[role=tablist]')||[...m.querySelectorAll('[role=button],button')].some(b=>visible(b)&&P.decline.test(first(b)));
   if(still){since=0;return false}
   since||=Date.now();return Date.now()-since>=2000;
  },ms,150);
 };
 const either=(a,b)=>new RegExp(a.source+'|'+b.source,'i');
 /* a button pressed before the page is ready does nothing: press again while nothing opened */
 const openMenu=async(button,re)=>{
  for(let i=0;i<3;i++){
   const b=button();if(!b)return null;
   if(!menuItems().length)F.press(b);
   const item=await waitFor(()=>itemOf(re),3000,50);if(item)return item;
  }
  return null;
 };
 /* after a change: the menu offers `now`, no longer `before`. An open menu keeps showing the old state */
 const menuOffers=async(button,now,before)=>{
  for(let i=0;i<4;i++){
   await sleep(800);
   await openMenu(button,either(now,before));
   const hit=!!itemOf(now);await closeMenu();
   if(hit)return true;
  }
  return 'not confirmed by facebook';
 };
 /* some items ask once more in a dialog */
 const confirmAsked=async(done,ms)=>{
  await waitFor(()=>{
   if(done())return true;
   for(const d of document.querySelectorAll('[role=dialog]'))if(visible(d)&&!d.contains(main())){const b=pressable(d,P.yes);if(b.length===1){F.press(b[0]);return true}}
  },ms,100);
 };
 F.preparePerson=async kind=>{
  commit=null;
  const settled={accept:'friends',unfriend:'add',follow:'following',unfollow:'follow'}[kind];
  const start={accept:'accept',decline:'decline',unfriend:'friends',follow:'follow',unfollow:'following'}[kind];
  const follows=kind==='follow'||kind==='unfollow',from=Date.now();
  /* beside Add friend there may be no Follow button: give one a moment to appear, then look in the "…" menu */
  const seen=await waitFor(()=>settled&&relation(P[settled])?'already':relation(P[start])?'start':follows&&relation(P.friends)?'friend':follows&&relation(P.add)&&Date.now()-from>=2000&&headerMenus().length?'more':null,12000,100)||(follows&&headerMenus().length?'more':null);
  if(seen==='already')return 'already';
  if(!seen)return kind==='decline'||kind==='accept'?'no friend request from this person':'no such button on this profile';
  if(seen==='start'&&['accept','decline','follow'].includes(kind)){
   commit=async()=>{
    /* a press that comes before the page is ready does nothing and leaves the button as it was */
    for(let i=0;i<3;i++){
     const b=relation(P[start]);if(b)F.press(b);
     if(await (kind==='decline'?declined(4000):waitFor(()=>relation(P[settled]),4000,150)))return true;
    }
    return 'not confirmed by facebook';
   };
   return 'ready';
  }
  /* the rest sits in the menu of the Friends or Following button, or in a "…" menu */
  const want=P[kind],other=kind==='follow'?P.unfollow:kind==='unfollow'?P.follow:null;
  let button=()=>relation(seen==='friend'?P.friends:P[start]);
  /* the one beside the tabs comes last in the page and is the likeliest */
  if(seen==='more')for(const b of headerMenus().reverse()){
   button=()=>b.isConnected?b:null;
   if(await openMenu(button,either(want,other)))break;
   await closeMenu();
  }else await openMenu(button,other?either(want,other):want);
  const item=itemOf(want);
  if(!item){const done=other&&itemOf(other);await closeMenu();return done?'already':'not offered in the menu of this profile'}
  commit=async()=>{
   const done=()=>seen!=='friend'&&relation(P[settled]);
   F.press(item);await confirmAsked(done,seen==='start'?4000:1200);
   /* the Friends and "…" buttons look the same afterwards: only their menu tells */
   if(seen!=='start')return !!done()||menuOffers(button,other,want);
   return !!await waitFor(done,10000,150)||'not confirmed by facebook';
  };
  return 'ready';
 };
 F.requests=async n=>{
  const ACCEPT=/^(?:Confirm|Xác nhận|Confirmer)\s+(.+)$/i;
  const buttons=()=>[...document.querySelectorAll('[role=button][aria-label]')].filter(b=>visible(b)&&ACCEPT.test(b.getAttribute('aria-label')));
  await waitFor(()=>buttons().length,8000,100);
  const rows=await F.gather(n,()=>buttons().map(b=>{
   const name=clean(ACCEPT.exec(b.getAttribute('aria-label'))[1]);
   let card=b;while(card&&!card.querySelector('a[href]'))card=card.parentElement;
   const ref=card&&profilePath(card.querySelector('a[href]').href);if(!ref)return null;
   const labels=new Set([...card.querySelectorAll('[role=button][aria-label]')].flatMap(x=>vtext(x)));
   return {k:ref,v:[name,{r:'u',v:ref},vtext(card,true).filter(c=>c!==name&&!labels.has(c)).join(' · ')]};
  }).filter(Boolean),{list:/FriendRequests\w*_friending_possibilities_connection/,long:true,sc:()=>F.scrollerOf(buttons().pop())});
  return {rows:rows.map(r=>r.v),...(rows.length?F.cut(rows,n):{note:rows.ended?'no friend requests':'no friend requests visible'})};
 };
 /* today's and the next ones; the months further down name people without a date */
 F.birthdays=async n=>{
  const read=()=>{
   const seen=new Map();
   for(const a of main()?.querySelectorAll('a[aria-label][href]')||[]){
    const name=clean(a.innerText),label=clean(a.getAttribute('aria-label')),ref=profilePath(a.href);
    if(ref&&name&&label.startsWith(name+', ')&&!seen.has(ref))seen.set(ref,[name,{r:'u',v:ref},label.slice(name.length+2)]);
   }
   return [...seen.values()];
  };
  if(!await waitFor(()=>read().length,12000,100))return {rows:[],note:'no birthdays visible'};
  await sleep(500);
  return {rows:read().slice(0,n)};
 };

 // ---- posts
 const M={
  save:/^(Save (post|video|reel|link|photo)|Lưu (bài viết|video|thước phim|liên kết|ảnh)|Enregistrer (la|le|l.).*)$/i,
  unsave:/^(Unsave.*|Remove from saved.*|Bỏ lưu.*|Hủy lưu.*|Ne plus enregistrer.*|Annuler l.enregistrement.*|Supprimer des éléments enregistrés.*)$/i,
  edit:/^(Edit post|Chỉnh sửa bài viết|Modifier la publication)$/i,
 };
 const postMenuButton=()=>{
  const r=F.postRoot();if(!r)return null;
  const card=F.postCards().find(c=>r.contains(c))||r;
  return [...card.querySelectorAll('[role=button][aria-haspopup=menu][aria-label]')].find(b=>visible(b)&&!b.closest('[role=article][aria-label]'));
 };
 F.prepareSave=async on=>{
  commit=null;
  const want=on?M.save:M.unsave,other=on?M.unsave:M.save;
  await openMenu(postMenuButton,either(want,other));
  const item=itemOf(want);
  if(!item){const done=!!itemOf(other);await closeMenu();return done?'already':'this post cannot be saved'}
  commit=async()=>{
   F.press(item);
   /* saving can ask for a collection: the default one is chosen */
   await waitFor(()=>{for(const d of document.querySelectorAll('[role=dialog]'))if(visible(d)&&d!==F.postRoot()){const b=pressable(d,/^(Done|Xong|Terminé|OK)$/i);if(b.length===1){F.press(b[0]);return true}}},2500,100);
   return menuOffers(postMenuButton,other,want);
  };
  return 'ready';
 };
 /* the page draws saved things in many layouts; the data store lists them all alike */
 F.saved=async n=>{
  const all=/AllItems_all_saves_connection$/;let src=null,id=null;
  const list=()=>{try{src=window.require('CometRelayEnvironment').getStore().getSource();id||=src.getRecordIDs().find(i=>all.test(i));return id&&src.get(id)?.edges?.__refs}catch(e){return null}};
  if(!await waitFor(list,12000,100))return {rows:[],note:'the saved list did not load'};
  const at=(r,k)=>{const v=r?.[k];return v?.__ref?src.get(v.__ref):v};
  const rows=await F.gather(n,()=>(list()||[]).map(e=>{
   const save=at(src.get(e),'node'),thing=at(save,'savable'),story=at(save,'story_pointer'),link=r=>r&&(r['savable_permalink(site:"comet")']||r.savable_permalink||r['url(site:"www")']);
   const url=link(story)||link(thing);if(!url)return null;
   const u=new URL(url),own=/(^|\.)facebook\.com$/.test(u.hostname);
   return {k:url,v:[own?{r:'p',v:F.canon(url)}:url,trunc(at(thing,'savable_title')?.text||'',200),(thing?.savable_default_category||'').toLowerCase()]};
  }).filter(Boolean),{list:all,long:true});
  return {rows:rows.map(r=>r.v),...(rows.length?F.cut(rows,n):{note:'nothing saved'})};
 };
 let editor=null;
 F.editOpen=async()=>{
  editor=null;
  const item=await openMenu(postMenuButton,M.edit);if(!item){await closeMenu();return 'not your post, or it cannot be edited'}
  F.press(item);
  editor=await waitFor(()=>[...document.querySelectorAll('[role=dialog]')].find(d=>visible(d)&&d!==F.postRoot()&&d.querySelector('[role=textbox][contenteditable=true]')&&pressable(d,/^(Save|Lưu|Enregistrer)$/i).length),12000,100);
  if(!editor)return 'the editor did not open';
  const box=editor.querySelector('[role=textbox][contenteditable=true]');box.focus();
  return document.activeElement===box||'the editor did not take the focus';
 };
 F.editSave=async text=>{
  const box=editor?.querySelector('[role=textbox][contenteditable=true]'),save=editor?pressable(editor,/^(Save|Lưu|Enregistrer)$/i):[];
  const plain=s=>clean(s).replace(/\n+/g,'\n');
  if(!box||plain(box.innerText)!==plain(text))return 'the editor does not hold the new text; nothing was saved';
  if(save.length!==1)return 'Save button not found; nothing was saved';
  const d=editor;editor=null;F.press(save[0]);
  return !!await waitFor(()=>!d.isConnected||!visible(d),30000,150)||'the editor is still open: the change may not be saved';
 };
 /* share a post on the own feed: opens the post composer with the post attached */
 F.shareOpen=async()=>{
  const b=await waitFor(()=>F.postRoot()?.querySelector('[data-ad-rendering-role=share_button]')?.closest('[role=button]'),5000,100);
  if(!b)return 'this post cannot be shared';
  /* never the dialog of the post itself: its text box is for comments */
  const composer=()=>[...document.querySelectorAll('[role=dialog]')].find(d=>visible(d)&&d.querySelector('[role=textbox][contenteditable=true]')&&!d.querySelector('[data-ad-rendering-role=like_button],[data-ad-rendering-role=comment_button]'));
  const choice=()=>composer()||[...document.querySelectorAll('[role=dialog] [role=button],[role=menuitem]')].find(x=>visible(x)&&/^(Share to Feed|Chia sẻ lên Bảng feed|Partager (dans|sur) (le|votre) fil.*)$/i.test(first(x)));
  let next=null;
  for(let i=0;i<3&&!next;i++){b.scrollIntoView({block:'center'});await sleep(200);F.press(b);next=await waitFor(choice,4000,100)}
  if(!next)return 'sharing to your feed is not offered for this post';
  if(next!==composer())F.press(next);
  const d=await waitFor(composer,12000,100);if(!d)return 'the share composer did not open';
  F.useSharing(d);d.querySelector('[role=textbox]').focus();return true;
 };

 // ---- one comment of the open post
 const own=(a,sel)=>[...a.querySelectorAll(sel)].filter(e=>e.closest(COMMENT)===a);
 const findComment=async text=>{
  const flat=s=>clean(s).replace(/\s+/g,' ').toLowerCase(),want=flat(text),r=F.postRoot();if(!r)return 'no post';
  const t0=Date.now();let count=-1,moved=t0;
  /* more comments may follow that contain the text as well: decide once no further ones arrive */
  for(;;){
   const all=[...r.querySelectorAll(COMMENT)],now=Date.now();
   if(all.length!==count||F.busy(r,'[data-visualcompletion=loading-state]')){count=all.length;moved=now}
   const hits=all.filter(a=>flat(commentText(a)).includes(want));
   if(now-moved>=(hits.length?1500:count?4000:8000)||now-t0>=(hits.length?8000:15000)){
    const exact=hits.filter(a=>flat(commentParts(a)[0])===want),found=exact.length?exact:hits;
    return found.length===1?found[0]:found.length?'several comments contain that text: use more of it':'no comment shown there contains that text (replies that are folded away are not searched)';
   }
   const sc=count&&F.scrollerOf(all[count-1]);
   if(sc)sc.scrollTop+=sc.clientHeight*.8;else scrollBy(0,innerHeight*.8);
   await sleep(200);
  }
 };
 F.commentReply=async text=>{
  const a=await findComment(text);if(typeof a==='string')return a;
  const reply=own(a,'[role=button]').find(b=>/^(Reply|Trả lời|Répondre)$/i.test(first(b)));if(!reply)return 'this comment takes no replies';
  const boxes=()=>[...F.postRoot()?.querySelectorAll('[role=textbox][contenteditable=true]')||[]];
  /* the box for the post itself can come late and must not pass for the reply box */
  await waitFor(()=>boxes().length,10000,100);
  const before=new Set(boxes());
  reply.scrollIntoView({block:'center'});F.press(reply);
  const box=await waitFor(()=>boxes().find(b=>!before.has(b)),6000,100);if(!box)return 'the reply box did not open';
  /* it opens with the author mentioned; the text goes behind that */
  await sleep(300);box.focus();getSelection().selectAllChildren(box);getSelection().collapseToEnd();
  return document.activeElement===box||'the reply box did not take the focus';
 };
 F.reactToComment=async text=>{
  const a=await findComment(text);if(typeof a==='string')return a;
  const buttons=own(a,'[role=button]').filter(visible),more=buttons.findIndex(b=>b.getAttribute('aria-haspopup')==='dialog');
  if(more<1)return 'this comment takes no reactions';
  /* its time links to it by number; the author's link carries an encoded form */
  const ids=own(a,'a[href*="comment_id="]').filter(l=>!l.parentElement.closest('[dir=auto]')).map(l=>{const q=new URL(l.href).searchParams;return q.get('reply_comment_id')||q.get('comment_id')});
  F.reactOn({button:buttons[more-1],id:ids.find(i=>/^\d+$/.test(i))});
  return true;
 };
})();
