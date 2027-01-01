(()=>{
 const {TIME,SPON,shortBadge,vtext,num,postCards,postText,canon,profilePath,waitFor,clean}=window.__fb;
 let seen=new WeakMap();let seq=0,current=null;
 const timeline=window.__fb.storeList(/TimelineFeed_user_timeline_list_feed_units_connection/);
 const timeNode=(u,tt)=>{const w=document.createTreeWalker(u,NodeFilter.SHOW_TEXT);let n;while(n=w.nextNode()){const t=n.nodeValue;if(!t||t.includes('\u034f')||n.parentElement.closest('blockquote'))continue;if(t.replace(/[\u200b-\u200f\u2060\ufeff]/g,'').trim()===tt)return n;}return null;};
 const decode=a=>{
  const cs=[];const w=document.createTreeWalker(a,NodeFilter.SHOW_TEXT);let n;
  while(n=w.nextNode()){const p=n.parentElement;if(getComputedStyle(p).position!=='relative')continue;const rg=document.createRange();rg.selectNodeContents(n);const r=rg.getBoundingClientRect();if(r.width>0)cs.push({t:n.nodeValue,r});}
  cs.sort((x,y)=>x.r.left-y.r.left);
  if(!cs.length)return null;
  const L=Math.min(...cs.map(c=>c.r.left)),R=Math.max(...cs.map(c=>c.r.right)),T=Math.min(...cs.map(c=>c.r.top)),B=Math.max(...cs.map(c=>c.r.bottom));
  return {text:cs.map(c=>c.t).join('').trim(),x:(L+R)/2,y:(T+B)/2};
 };
 /* Facebook draws some timestamps, and an ad's label, as SVG text behind a chain of <use> references */
 const svgText=a=>{let u=a?.querySelector?.('svg use'),s=null;for(let i=0;u&&i<12;i++){s=document.getElementById((u.getAttribute('href')||u.getAttribute('xlink:href')||'').slice(1));u=s&&s.querySelector('use')}return s&&s.tagName.toLowerCase()==='text'?clean(s.textContent):''};
 const timeLink=u=>[...u.querySelectorAll('a[href]')].find(a=>/^(\?|.*(?:\/posts\/|story_fbid|\/permalink))/.test(a.getAttribute('href')));
 const g=(u,r)=>u.querySelector('[data-ad-rendering-role='+r+']');
 const more=msg=>msg?[...msg.querySelectorAll('[role=button],button')].filter(b=>window.__fb.visible(b)&&/^(See more|Xem thêm|Voir plus|Afficher la suite)$/i.test(clean(b.innerText))):[];
 const render=u=>[u.getAttribute('aria-posinset')||'',g(u,'profile_name')?.innerText||'',g(u,'profile_name')?.querySelector('a')?.getAttribute('href')||'',postText(g(u,'story_message')),attached(u),timeLink(u)?.innerText||''].join('\0');
 const POST=/\/posts\/|pfbid|\/permalink|story_fbid|multi_permalinks|\/videos\/|\/reel\/|\/photo\/?\?fbid/;
 /* which post a card shows: position, author and text; its time and links fill in later and would
    make the same post look new, while the position tells a recycled card's new post from the old */
 const key=u=>{const a=g(u,'profile_name')?.querySelector('a');let p='';try{const l=a&&new URL(a.getAttribute('href'),location.href);p=l?l.pathname+(l.searchParams.get('id')||''):''}catch(e){}return (u.getAttribute('aria-posinset')||'')+'\0'+p+'\0'+postText(g(u,'story_message'))};
 /* the permalink a timestamp link has revealed, else '' */
 const permalink=a=>{const h=a?.getAttribute('href')||'';return !/^\?/.test(h)&&POST.test(h)&&!/comment_id/.test(h)?canon(h):''};
 /* a card is read again when its content changed or its revealed permalink became another one:
    cards without a position (profiles, groups) can be recycled for another post with the same
    author and caption. A link that was not revealed yet is no identity, and revealing one is not a change. */
 const linkId=u=>permalink(timeLink(u));
 const unread=u=>{const s=seen.get(u);if(!s)return true;const l=linkId(u);if(s.k!==key(u)||(s.l&&s.l!==l))return true;s.l=l;return false};
 const mark=u=>seen.set(u,{k:key(u),l:linkId(u)});
 /* a share or reel without a message of its own: its attachment title, else a photo description.
    Attachment fields can hold scrambled single-word tokens instead of text, so require a space. */
 const attached=u=>{
  const t=['title','description'].map(r=>clean(g(u,r)?.innerText)).filter(s=>/\s/.test(s));
  if(t.length)return t.join(' ');
  const alt=[...u.querySelectorAll('img')].find(i=>i.width>=100&&i.alt&&!/^No photo description/i.test(i.alt))?.alt;
  return alt?'Photo: '+clean(alt):'';
 };
 /* Facebook's data store has the whole text and the permalink of every loaded post, long before the page
    can expand a text or reveal a link. A card is matched by text and author, and only when that names
    one post, and not one that another post shares: its text then also stands on the card of the share. */
 const letters=s=>s.replace(/[^\p{L}\p{N}]+/gu,'');
 const stories=()=>{
  const out=[];
  try{
   const src=window.require('CometRelayEnvironment').getStore().getSource(),shared=new Set();
   for(const id of src.getRecordIDs()){
    if(!id.startsWith('UzpfS')||id.includes(':'))continue;
    const r=src.get(id);if(r?.__typename!=='Story')continue;
    if(r.attached_story)shared.add(r.attached_story.__ref);
    const text=r.message&&src.get(r.message.__ref)?.text,actor=r.actors?.__refs?.[0]&&src.get(r.actors.__refs[0]);
    if(!text||!actor||!POST.test(r.url||''))continue;
    const f=src.get(r.feedback?.__ref)||{},sub=(o,k)=>o&&o[k]?.__ref?src.get(o[k].__ref):null;
    const comments=sub(sub(f,Object.keys(f).find(k=>k.startsWith('comment_rendering_instance'))),'comments');
    out.push({id,text,plain:letters(text),url:canon(r.url).replace(/^(\/groups\/[^/]+)\/permalink\//,'$1/posts/'),by:['/profile.php?id='+actor.id,profilePath(actor.url||'')],
      r:sub(f,'reactors')?.count,c:comments?.total_count,s:sub(f,'reshares')?.count});
   }
   for(const s of out)s.shared=shared.has(s.id);
  }catch(e){}
  return out;
 };
 const storyOf=(u,all)=>{
  const msg=g(u,'story_message');if(!all.length||!msg)return null;
  const button=more(msg)[0],label=button?clean(button.innerText):'';let text=postText(msg);
  if(label&&text.endsWith(label))text=text.slice(0,-label.length);
  const plain=letters(text);if(plain.length<(label?20:1))return null;
  let links=null;
  const hits=all.filter(s=>(label?s.plain.startsWith(plain):s.plain===plain)&&(links??=new Set([...u.querySelectorAll('a[href]')].map(a=>profilePath(a.href)))).has(s.by.find(p=>p&&links.has(p))));
  return hits.length&&hits.every(s=>s.url===hits[0].url&&!s.shared)?hits[0]:null;
 };
 const count=(exact,e)=>Number.isInteger(exact)?String(exact):num(e);
 let waited=false;
 window.__fbFeed={
  /* returns every new post that needs no hover, then at most one that does: the caller must
     hover that last one before the page scrolls again */
  async step(){
   let all=stories();
   /* the first cards are drawn before their data arrives */
   if(!all.length&&!waited&&typeof window.require==='function'){waited=true;await waitFor(()=>(all=stories()).length,1000,50)}
   await this.expand(all);
   const out=[];
   for(const u of postCards()){
    const name=g(u,'profile_name');
    if(!name)continue;
    const story=unread(u)?storyOf(u,all):null;
    if(!story&&more(g(u,'story_message')).length)continue;
    /* skip read cards before any waiting: ads never reveal, so waiting on every mounted card
       each step made one page of posts take a minute */
    if(!unread(u))continue;
    /* Facebook leaves the timestamp link as ?__cft__ until it is hovered or focused; focus needs no
       coordinates. It fills the href in asynchronously, so wait for it before reading the link. */
    const hidden=timeLink(u);
    if(!story&&hidden&&/^\?/.test(hidden.getAttribute('href'))){
     const was=key(u)+'\0'+attached(u);
     hidden.focus({preventScroll:true});
     await waitFor(()=>!/^\?/.test(hidden.getAttribute('href')||''),400,30);
     hidden.blur();
     /* the card may have been recycled for another post while we waited: read it again next step */
     if(!u.contains(hidden)||key(u)+'\0'+attached(u)!==was)continue;
    }
    const url=story?.url||permalink(hidden);
    mark(u);
    const pos=++seq;
    const ch=vtext(u);
    let ti=ch.findIndex((c,i)=>i<10&&TIME.test(c));
    const dot=ch.indexOf('·');
    /* a Follow button and the time read out for screen readers are not part of the author */
    const actions=new Set([...u.querySelectorAll('[data-ad-rendering-role=profile_name] [role=button]')].map(b=>clean(b.innerText)));
    const head=[...new Set(ch.slice(0,ti>=0?ti:(dot>0?dot:1)).map(shortBadge))].filter(c=>c!=='·'&&c.length>1&&!actions.has(c)&&!TIME.test(c.replace(/,$/,''))&&!/\b20\d\d\b.*\d[:h]\d\d/.test(c)&&!/^(view post|xem bài viết|voir la publication)$/i.test(c));
    /* Shared-source headers follow the first timestamp; comments follow the post's reactions. */
    const reactions=g(u,'like_button');
    for(const profile of u.querySelectorAll('[data-ad-rendering-role=profile_name]')){
     if(!window.__fb.visible(profile)||profile.closest('blockquote')||(reactions&&!(profile.compareDocumentPosition(reactions)&Node.DOCUMENT_POSITION_FOLLOWING)))continue;
     const parts=[...new Set(clean(profile.innerText).split(/ ?· ?|\n/).map(shortBadge))].filter(c=>c&&!actions.has(c));
     if(parts.some(c=>!head.includes(c)))head.push(parts.join(' · '));
    }
    /* A shared post's original author heads its own header without the profile_name marker: a
       linked heading (h3 on a profile, h4 in the feed, h5 for a reel shared in the feed) whose
       first link is the name. */
    for(const h of u.querySelectorAll('h2,h3,h4,h5,h6')){
     const a=h.querySelector('a[href]');
     if(!a||!window.__fb.visible(h)||h.closest('blockquote,[data-ad-rendering-role=profile_name],[data-ad-rendering-role=story_message]')||h.querySelector('[data-ad-rendering-role=profile_name]')||(reactions&&!(h.compareDocumentPosition(reactions)&Node.DOCUMENT_POSITION_FOLLOWING)))continue;
     const author=shortBadge(clean(a.innerText));if(author&&!head.some(h=>h.split(' · ').includes(author)))head.push(author);
    }
    const msg=g(u,'story_message');
    /* an unfilled card has no author or text yet: read it again once Facebook renders it */
    if(!head.length&&!postText(msg)){seen.delete(u);continue}
    let hover=null,dt=null;
    const tlk=timeLink(u);
    if(tlk){if(!url)tlk.scrollIntoView({block:'center'});dt=decode(tlk);if(dt)hover=[dt.x,dt.y];}
    const svg=svgText(tlk);if(svg&&!dt?.text)dt={text:svg};
    if(url)hover=null;
    else if(!hover){const tn=ti<0?null:timeNode(u,ch[ti]);if(tn){tn.parentElement.scrollIntoView({block:'center'});const rg=document.createRange();rg.selectNodeContents(tn);const r=rg.getBoundingClientRect();if(r.width>0)hover=[r.x+r.width/2,r.y+r.height/2];}}
    const alt=[...u.querySelectorAll('a[href]')].map(a=>a.getAttribute('href')).find(h=>POST.test(h)&&!/comment_id/.test(h));
    out.push({pos,url,alt:alt?canon(alt):'',author:head.join(' / '),time:dt&&dt.text?dt.text:(ti<0?'':ch[ti]),text:story?clean(story.text):postText(msg)||attached(u),
      r:count(story?.r,g(u,'like_button')),c:count(story?.c,g(u,'comment_button')),s:count(story?.s,g(u,'share_button')),
      ad:SPON.test(svg)||/^Ad$/.test(svg)||ch.slice(0,12).some(c=>SPON.test(c)),hover});
    if(url||!hover)continue;
    current={pos,u,render:render(u),name,msg};
    break;
   }
   return out;
  },
  href(x,y,pos){
   const e=document.elementFromPoint(x,y);
   const a=e&&e.closest('a[href]');
   const pending=current&&current.pos===pos?current:null;current=null;const u=pending&&pending.u;
   if(!u||pending.render!==render(u)||pending.name!==g(u,'profile_name')||pending.msg!==g(u,'story_message')){if(u)seen.delete(u);return null}
   mark(u);
   return a&&u&&u.contains(a)?canon(a.href):'';
  },
  async expand(all=[]){
   const pending=[];
   for(const card of postCards()){
    const msg=g(card,'story_message');if(!msg||!more(msg).length||storyOf(card,all))continue;
    for(const b of more(msg)){
     /* React can replace the card under the press; its text stays collapsed, so the next step retries */
     try{window.__fb.press(b)}catch(e){continue}
     pending.push(msg);
    }
   }
   // Expand the whole batch together; never cache a card while its text is still collapsed.
   if(pending.length)await waitFor(()=>pending.every(msg=>!more(msg).length),1500,30);
  },
  scroll(){window.scrollBy(0,innerHeight*0.7)},
  /* a profile's whole timeline is loaded and every post on the page was read */
  ended(){return timeline()?.more===false&&!postCards().some(unread)},
  /* the feed sometimes stops loading at the bottom; leaving and re-entering it starts it again */
  async nudge(){scrollBy(0,-innerHeight*2);await new Promise(r=>setTimeout(r,400));scrollTo(0,document.body.scrollHeight);return 1}
 };
 return 1;
})()
