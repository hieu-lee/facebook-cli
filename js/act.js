(()=>{
 const F=window.__fb;
 const {sleep,clean,vtext,waitFor}=F;
 const main=()=>document.querySelector('[role=main]');
 const dialogs=()=>[...document.querySelectorAll('[role=dialog]')];
 const btnText=b=>clean(b.innerText||'');
 // ---- post composer
 const POST=/^(Post|Đăng|Publier|Publicar|Posten|Veröffentlichen|Pubblica|Plaatsen|Opublikuj|Přidat|Zveřejnit|Pridať|Uverejniť|Paylaş|Опубликовать|Опублікувати|Publicera|Publiser|Julkaise|Közzététel)$/i;
 const NEXT=/^(Next|Tiếp|Tiếp tục|Suivant|Siguiente|Próximo|Seguinte|Weiter|Avanti|Volgende|Dalej|Další|Ďalej|İleri|Далее|Далі|Nästa|Næste|Neste|Seuraava)$/i;
 const actionLabel=b=>clean(b.getAttribute('aria-label')||btnText(b));
 const actionControls=d=>[...d.querySelectorAll('[role=button],button')];
 // What the screen shows when a step fails: labels only, never draft text. A control in or
 // around an editor keeps only its aria-label: its innerText would carry the draft.
 const EDITABLE='[contenteditable]:not([contenteditable=false]),textarea,[role=textbox]';
 const safeLabel=b=>clean(b.getAttribute('aria-label')||(b.closest(EDITABLE)||b.querySelector?.(EDITABLE)?'':btnText(b)));
 const composerState=d=>{
  const labels=d?[...new Set(actionControls(d).filter(F.visible).map(b=>safeLabel(b).slice(0,40)).filter(Boolean))].slice(0,14).join(' | '):'';
  const title=d?clean(d.querySelector('[role=heading],h2')?.innerText).slice(0,50):'';
  return ` (dialog "${title}", page language ${document.documentElement?.lang||'unknown'}, buttons: ${labels||'none'})`;
 };
 // In any language the composer card is its text button followed by labelled
 // shortcuts (Live video, Photo/video, ...). Menu buttons such as a profile's
 // "Share a thought..." note are not it.
 const isComposerTrigger=b=>{
  if(b.getAttribute('aria-label')||b.getAttribute('aria-haspopup')||btnText(b).length<=6)return false;
  let card=b.parentElement;
  while(card&&card.querySelectorAll('[role=button]').length<2)card=card.parentElement;
  const buttons=card?[...card.querySelectorAll('[role=button]')]:[];
  return buttons[0]===b&&buttons.length>=3&&buttons.length<=5&&buttons.slice(1).every(x=>x.getAttribute('aria-label'));
 };
 F.composeOpen=async(group=false)=>{
  const m=await waitFor(()=>main(),15000);
  if(!m)return 'no main';
  /* an address can lead elsewhere, where the composer would post to the own feed */
  if(group&&!/^\/groups\/(?!(feed|discover|joins)\b)[^/]+\/?$/.test(location.pathname))return 'this group did not open; nothing was posted';
  const trigger=await waitFor(()=>{
   if(group&&/can-join|pending/.test(F.groupState()))return 'you are not a member of this group; nothing was posted';
   const all=[...m.querySelectorAll('[role=button]')];
   const named=all.find(b=>/^(What.s on your mind|Write something|Bạn đang nghĩ gì|Bạn viết gì đi|Écrivez quelque chose|Exprimez-vous|Que voulez-vous dire)/i.test(btnText(b)))||all.find(isComposerTrigger);
   if(named)return named;
   if(group)return null;
   const regs=[...m.querySelectorAll('[role=region]')];
   for(const r of regs){const h=r.querySelector('h1,h2,h3,h4');if(!h)continue;const b=[...r.querySelectorAll('[role=button]')].find(b=>btnText(b).length>6&&!b.getAttribute('aria-haspopup'));if(b)return b;}
   return null;
  },15000);
  if(!trigger)return 'no composer button';
  if(typeof trigger==='string')return trigger;
  await waitFor(()=>document.readyState==='complete'&&performance.now()>2500,6000,100);
  trigger.click();
  const d=await waitFor(()=>dialogs().find(d=>d.querySelector('[role=textbox]')),10000);
  if(!d)return 'composer did not open';
  // Notes and profile editors also hold a textbox, but only the post composer takes files.
  if(!await waitFor(()=>d.querySelector('input[type=file]'),3000,100))return 'opened the wrong dialog instead of the post composer'+composerState(d)+'; nothing was posted';
  const tb=d.querySelector('[role=textbox]');tb.focus();
  return true;
 };
 /* the composer in use once it is known, and whether its Next was pressed, which can remove the editor */
 let composer=null,advanced=false,sharing=false;
 F.useSharing=d=>{composer=d;advanced=false;sharing=true};
 const SHARE=/^(Share|Share now|Chia sẻ|Chia sẻ ngay|Partager|Partager maintenant)$/i;
 F.composeDialog=()=>{
  const k=composer;
  /* behind a share composer the shared post stays open, with a text box for comments */
  if(sharing)return k.isConnected&&F.visible(k)?k:null;
  return k&&k.isConnected?k:dialogs().find(d=>d.querySelector('[role=textbox]'));
 };
 F.composeFocus=()=>{const d=F.composeDialog();const tb=d&&d.querySelector('[role=textbox]');if(!tb)return false;tb.focus();return true;};
 F.composeCheck=text=>{const d=F.composeDialog();if(!d)return 'no composer; nothing was posted';const tb=d.querySelector('[role=textbox]');const draft=tb?clean(tb.innerText):'';if(advanced&&!draft)return true; /* compared before Next; the settings pane shows no draft */ return draft===clean(text)?true:!draft?'composer text is empty; nothing was posted':'composer text does not match the requested text; nothing was posted';};
 // the bytes arrive beforehand as base64 chunks (upBegin/upChunk in msg.js), one CDP call each
 F.composeAttach=async(name,mime)=>{
  const parts=window.__fbUp;window.__fbUp=null;
  const d=F.composeDialog();const inp=d&&d.querySelector('input[type=file]');
  if(!inp)return 'no file input';
  if(!parts)return 'no data';
  const bytes=parts.map(p=>{const bin=atob(p);const u8=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u8[i]=bin.charCodeAt(i);return u8;});
  const dt=new DataTransfer();dt.items.add(new File(bytes,name,{type:mime}));
  const before=d.querySelectorAll('img[src^="blob:"],video').length;
  inp.files=dt.files;inp.dispatchEvent(new Event('change',{bubbles:true}));
  const ok=await waitFor(()=>d.querySelectorAll('img[src^="blob:"],video').length>before||d.querySelectorAll('img[src^="data:"]').length>0,15000,150);
  return ok?true:'no preview';
 };
 // matched against the first line only: "Friends except..." is a different audience from "Friends"
 const AUD={public:/^(Công khai|Public|Publique)$/i,friends:/^(Bạn bè|Friends|Amis)$/i,me:/^(Chỉ mình tôi|Only me|Moi uniquement)$/i};
 const first=t=>clean(t).split('\n')[0].trim();
 F.composeAudience=async(kind)=>{
  const d=F.composeDialog();if(!d)return 'no composer';
  const visible=e=>F.visible(e)&&!e.closest?.('[aria-hidden=true],[hidden],[inert]');
  /* a labelled button showing the audience, or (since late 2026) a row "Post audience" with the audience below */
  const audienceButton=()=>{const dialog=F.composeDialog();return dialog&&[...dialog.querySelectorAll('[role=button]')].find(e=>visible(e)&&(/\./.test(e.getAttribute('aria-label')||'')&&btnText(e).length>0&&btnText(e).length<30||/^(Post audience|Đối tượng của bài viết|Audience de la publication)\n./i.test(btnText(e))));};
  const chosen=b=>btnText(b).split('\n').pop().trim();
  const ab=audienceButton();
  if(!ab)return 'no audience button';
  if(AUD[kind].test(chosen(ab)))return true;
  ab.click();
  const visibleDialogs=()=>dialogs().filter(visible);
  const lab=await waitFor(()=>{
   const choices=[...new Set(visibleDialogs().flatMap(p=>[...p.querySelectorAll('label,[role=radio],[role=option]')]))].filter(l=>visible(l)&&AUD[kind].test(first(l.innerText||l.getAttribute('aria-label'))));
   const options=choices.filter(l=>!choices.some(other=>other!==l&&l.contains(other)));
   return options.length===1?options[0]:null;
  },6000);
  if(!lab)return 'audience option not found';
  lab.click();
  await sleep(300);
  const done=await waitFor(()=>{
   const buttons=[...new Set(visibleDialogs().flatMap(p=>[...p.querySelectorAll('[role=button],button')]))].filter(b=>visible(b)&&F.enabled(b)&&/^(Done|Xong|Terminé|Hotovo|Готово|Valmis|Listo|Concluir|Fertig|Fine|Klaar|Bitti|Gotowe|Klar|Færdig|Ferdig)$/i.test(first(b.innerText||b.getAttribute('aria-label'))));
   return buttons.length===1?buttons[0]:null;
  },6000);
  if(!done)return 'audience confirmation button not found; nothing was posted';
  done.click();
  await sleep(200);
  const current=await waitFor(()=>{const b=audienceButton();return b&&AUD[kind].test(chosen(b))},3000);
  return current?true:'audience change not confirmed; nothing was posted';
 };
 const setVal=(el,v)=>{const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;const set=Object.getOwnPropertyDescriptor(proto,'value').set;set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));};
 // ---- group join / leave: the header button cycles Join group -> Requested
 // (private, approval needed) or Joined; leaving goes through the Joined menu
 const G_JOIN=/^(Join group|Join|Tham gia nhóm|Rejoindre le groupe|Rejoindre)$/i;
 const G_JOINED=/^(Joined|Đã tham gia|Membre)$/i;
 const G_PENDING=/^(Requested|Pending|Cancel request|Đã yêu cầu|Demande envoyée|Annuler la demande)$/i;
 const G_LEAVE=/^(Leave group|Rời khỏi nhóm|Quitter le groupe)$/i;
 // a membership question is a text field or a radio group; one answer per question, in displayed order
 const Q_SEL='textarea,[role=textbox],input[type=text],[role=radiogroup]';
 const qDialog=()=>dialogs().find(d=>d.querySelector(Q_SEL));
 const questionControls=d=>[...d.querySelectorAll(Q_SEL)].filter(e=>F.visible(e)&&!e.parentElement?.closest('[role=radiogroup]'));
 // a prompt is the nearest text block before the control that holds no control itself
 const promptOf=(c,d)=>{for(let n=c;n&&n!==d;n=n.parentElement)for(let s=n.previousElementSibling;s;s=s.previousElementSibling){if(s.matches(Q_SEL)||s.querySelector(Q_SEL))return '';const t=clean(s.innerText||'');if(t)return t.split('\n')[0].slice(0,200)}return ''};
 const groupButton=()=>{const m=main();if(!m)return null;const bs=[...m.querySelectorAll('[role=button]')].filter(b=>!b.closest('[role=feed],[role=article],[role=list],[role=dialog]')).map(b=>({b,t:clean(b.innerText||'').split('\n')[0].trim()}));const j=bs.find(x=>G_JOINED.test(x.t));if(j)return j.b;const p=bs.find(x=>G_PENDING.test(x.t));if(p)return p.b;const a=bs.find(x=>G_JOIN.test(x.t));return a?a.b:null;};
 F.groupState=()=>{const b=groupButton();if(!b)return 'none';const t=clean(b.innerText||'').split('\n')[0].trim();if(G_JOINED.test(t))return 'joined';if(G_PENDING.test(t))return 'pending';if(G_JOIN.test(t))return 'can-join';return 'none';};
 // the header mounts after DOMContentLoaded: wait for a membership control before concluding there is none
 F.groupWait=async()=>(await waitFor(()=>{const s=F.groupState();return s!=='none'?s:null},15000,200))||'none';
 F.groupJoin=async()=>{
  const st=F.groupState();if(st!=='can-join')return st;
  const b=groupButton();if(!b)return 'none';b.click();
  const out=await waitFor(()=>{
   if(qDialog())return 'questions';
   const s=F.groupState();return s==='joined'||s==='pending'?s:null;
  },10000,250);
  if(out==='questions'){
   // membership questions: report them and back out; answering is the user's
   // call. One prompt per answerable control, in the order group-apply answers.
   const d=qDialog();
   const qs=questionControls(d).map((c,i)=>promptOf(c,d)||'question '+(i+1));
   const cancel=[...d.querySelectorAll('[role=button]')].find(x=>/^(Cancel|Hủy|Annuler|Close|Đóng|Fermer)$/i.test(clean(x.innerText||'')));
   if(cancel)cancel.click();
   return 'questions:'+JSON.stringify(qs);
  }
  return out||'unconfirmed';
 };
 // leaving is two steps so the caller can still cancel once the confirm button is showing
 let leaveConfirm=null;
 F.groupLeaveOpen=async()=>{
  leaveConfirm=null;
  const st=F.groupState();if(st!=='joined')return st;
  const b=groupButton();if(!b)return 'none';b.click();
  const item=await waitFor(()=>[...document.querySelectorAll('[role=menuitem],[role=menu] [role=button]')].find(i=>G_LEAVE.test(clean(i.innerText||'').split('\n')[0].trim())),6000);
  if(!item)return 'no-leave-item';
  item.click();
  leaveConfirm=await waitFor(()=>{for(const d of dialogs()){const c=[...d.querySelectorAll('[role=button]')].find(x=>G_LEAVE.test(clean(x.innerText||'').split('\n')[0].trim()));if(c)return c;}return null;},6000);
  return leaveConfirm?'ready':'no-confirm';
 };
 F.groupLeaveConfirm=async()=>{
  const c=leaveConfirm;leaveConfirm=null;
  if(!c||!c.isConnected)return 'no-confirm';
  c.click();
  return (await waitFor(()=>F.groupState()==='can-join'?'left':null,10000,250))||'unconfirmed';
 };
 // answer a group's membership questions and submit: choice questions
 // (radio groups) take the answer whose text matches an option; the rest
 // are text fields filled in order. Nothing is invented — a missing answer
 // leaves its field empty and Facebook's own validation complains.
 // two steps so the caller can still cancel once the answers are filled in
 let applySubmit=null;
 F.groupApplyFill=async(answers)=>{
  applySubmit=null;
  let st=F.groupState();
  if(st==='joined')return 'joined';if(st==='pending')return 'pending';
  if(st==='can-join'){const b=groupButton();if(!b)return 'none';b.click();}
  const d=await waitFor(qDialog,10000);
  if(!d){
   const s=await waitFor(()=>{const x=F.groupState();return x==='joined'||x==='pending'?x:null;},4000,250);
   return s||'no-questions';
  }
  const controls=questionControls(d);
  const label=o=>clean(o.innerText||o.getAttribute('aria-label')||'').toLowerCase();
  for(const [i,c] of controls.entries()){
   const want=answers[i];if(want==null)break;
   if(c.getAttribute('role')==='radiogroup'){
    const opts=[...c.querySelectorAll('[role=radio],[role=checkbox],label')],w=want.toLowerCase();
    const opt=w?opts.find(o=>label(o)===w)||opts.find(o=>label(o).includes(w)):null;
    if(!opt)return 'no-option:'+want;
    opt.click();
   }else if(c.tagName==='TEXTAREA'||c.tagName==='INPUT')setVal(c,want);
   else{c.focus();document.execCommand('selectAll',false,null);document.execCommand('insertText',false,want);}
  }
  applySubmit=[...d.querySelectorAll('[role=button]')].find(x=>/^(Submit|Submit answers|Send|Gửi|Envoyer|Soumettre)$/i.test(clean(x.innerText||'')));
  return applySubmit?'ready':'no-submit';
 };
 F.groupApplySubmit=async()=>{
  const submit=applySubmit;applySubmit=null;
  if(!submit||!submit.isConnected)return 'no-submit';
  submit.click();
  const done=await waitFor(()=>{if(qDialog())return null;const s=F.groupState();return s==='joined'||s==='pending'?s:'submitted';},10000,250);
  return done||'unconfirmed';
 };
 const FRIEND_ADD=/^(Add friend|Thêm bạn bè|Ajouter un ami|Ajouter)$/i;
 const FRIEND_SENT=/^(Friend request sent|Cancel request|Đã gửi lời mời kết bạn|Demande envoyée|Annuler la demande)$/i;
 const FRIEND_IS=/^(Friends|Bạn bè|Amis)$/i;
 // Only controls in the profile header (above the tab strip, outside feed/list/article/dialog regions) belong to the requested profile; recommendations and feed cards live elsewhere.
 const friendControls=()=>{const m=main();const tl=m&&m.querySelector('[role=tablist]');if(!tl)return [];return [...m.querySelectorAll('[role=button]')].filter(x=>!x.closest('[role=tablist],[role=feed],[role=list],[role=article],[role=dialog]')&&(tl.compareDocumentPosition(x)&Node.DOCUMENT_POSITION_PRECEDING)&&F.visible(x)).filter(x=>{const t=btnText(x).split('\n')[0].trim();return FRIEND_ADD.test(t)||FRIEND_SENT.test(t)||FRIEND_IS.test(t);});};
 const friendButton=()=>{const bs=friendControls();return bs.length===1?bs[0]:null;};
 F.friendState=()=>{const bs=friendControls();if(!bs.length)return 'no-button';if(bs.length>1)return 'ambiguous';const t=btnText(bs[0]).split('\n')[0].trim();if(FRIEND_IS.test(t))return 'friends';if(FRIEND_SENT.test(t))return 'requested';if(!F.enabled(bs[0]))return 'no-button';return 'can-add';};
 // The profile header mounts after DOMContentLoaded: wait for the tab strip, then for the relationship control, before concluding there is none.
 F.friendWait=async()=>{const m=await waitFor(()=>{const m=main();return m&&m.querySelector('[role=tablist]')&&m},15000);if(!m)return 'no-profile';const st=await waitFor(()=>{const s=F.friendState();return s!=='no-button'?s:null},5000,200);return st||'no-button';};
 F.friendAdd=async()=>{const st=F.friendState();if(st!=='can-add')return st;const b=friendButton();if(!b)return 'no-button';b.click();const ok=await waitFor(()=>{const s=F.friendState();return s==='requested'||s==='friends'?s:null;},8000,200);return ok||'unconfirmed';};
 const postButtons=()=>{const d=F.composeDialog();return d?actionControls(d).filter(b=>{if(!F.visible(b))return false;const l=actionLabel(b);return POST.test(l)||sharing&&SHARE.test(l);}):[];};
 const postButton=()=>{const bs=postButtons();return bs.length===1?bs[0]:null;};
 const nextButton=()=>{const d=F.composeDialog();const bs=d?actionControls(d).filter(b=>F.visible(b)&&NEXT.test(actionLabel(b))):[];return bs.length===1?bs[0]:null;};
 // Retained audience panes can put Done after Post; order is not action identity.
 F.composePrepare=async text=>{
  if(!F.composeDialog())return 'no composer';
  const post=await waitFor(()=>{
   const b=postButton();if(b&&F.enabled(b))return b;
   // Some accounts get Next, then a settings pane holding Post. Next publishes nothing,
   // but it can remove the editor, so this is the last chance to compare the draft.
   // A settings pane's Post is found by the POST list only. Guessing among its
   // unlabelled toggles could press the wrong one; an unknown word fails and names the buttons.
   const n=!advanced&&nextButton();
   if(n&&F.enabled(n)&&F.composeCheck(text)===true){
    const d=F.composeDialog();
    F.press(n,{valid:()=>n===nextButton()&&F.enabled(n)&&F.composeCheck(text)===true});
    composer=d;advanced=true;
   }
   return null;
  },60000,150);
  if(!post){
   const d=F.composeDialog();if(!d)return 'composer disappeared before Post became ready; nothing was posted';
   const bs=postButtons();
   const tb=d.querySelector('[role=textbox]');
   const reason=tb&&!clean(tb.innerText)&&!d.querySelector('img[src^="blob:"],img[src^="data:"],video')?'composer text is empty and no attachments were found':!bs.length?'Post button not found':bs.length>1?'multiple visible Post buttons found':'Post button is disabled';
   const progress=[...d.querySelectorAll('[role=progressbar]')].some(F.visible)?'; progress indicator visible':'';
   return reason+progress+composerState(d)+'; nothing was posted';
  }
  F.press(post,{events:['pointerover','mouseover'],valid:()=>post===postButton()&&F.enabled(post)});
  await sleep(0);
  if(post!==postButton()||!F.enabled(post))return 'post button changed; nothing was posted';
  window.__fbPostBtn=post;
  return true;
 };
 F.composePress=async text=>{
  const post=window.__fbPostBtn;if(!post||post!==postButton()||!F.enabled(post))return 'post button changed; nothing was posted';
  const checked=F.composeCheck(text);if(checked!==true)return checked;
  F.press(post,{events:['pointerdown','mousedown','pointerup','mouseup','click'],valid:()=>post===postButton()&&F.enabled(post)&&F.composeCheck(text)===true});
  const closed=await waitFor(()=>!F.composeDialog(),90000,200);
  return closed?true:'post dialog still open (upload slow?)';
 };
 // ---- post-level actions (root = dialog showing the post, or main)
 const postRoot=()=>{for(const d of dialogs())if(d.querySelector('[data-ad-rendering-role=profile_name]'))return d;const m=main();return m&&m.querySelector('[data-ad-rendering-role=profile_name]')&&m;};
 F.postRoot=postRoot;
 F.postReady=async()=>{const r=await waitFor(postRoot,15000);if(r)await sleep(600);return !!r;};
 const MENU_RE={del:/Chuyển vào thùng rác|Move to trash|Move to Recycle|Xóa bài viết|Delete post|Supprimer|Déplacer vers la corbeille|Xóa/i};
 // two steps so the caller can still abort before the irreversible click
 F.postDeleteOpen=async()=>{
  const r=postRoot();if(!r)return 'no post';
  const cards=F.postCards();const card=cards.find(c=>r.contains(c))||r;
  const act=[...card.querySelectorAll('[role=button][aria-haspopup]')].find(b=>b.getAttribute('aria-label'));
  if(!act)return 'no actions menu (not your post?)';
  act.click();
  const item=await waitFor(()=>[...document.querySelectorAll('[role=menuitem]')].find(i=>MENU_RE.del.test(clean(i.innerText))),5000);
  if(!item)return 'delete not available (not your post?)';
  window.__fbDeleteAct=act;
  item.click();
  const confirm=await waitFor(()=>{for(const d of dialogs()){const b=[...d.querySelectorAll('[role=button]')].find(b=>/^(Di chuyển|Move|Xóa|Delete|Supprimer|Déplacer|Remove)/i.test(clean(b.innerText)||b.getAttribute('aria-label')||''));if(b)return b;}return null;},6000);
  if(!confirm)return 'delete confirmation dialog not found';
  window.__fbDeleteConfirm=confirm;
  return true;
 };
 F.postDeleteConfirm=async()=>{
  const act=window.__fbDeleteAct,confirm=window.__fbDeleteConfirm;
  if(!act||!confirm)return 'nothing to confirm';
  F.press(confirm);
  // success = the post view that held the actions button is gone (dialog closed or page re-rendered)
  const gone=await waitFor(()=>!act.isConnected,10000,200);
  return gone?true:'delete not confirmed by facebook';
 };
 F.commentFocus=async()=>{
  if(!postRoot())return 'no post';
  /* the box can come a few seconds after the post */
  const tb=await waitFor(()=>[...postRoot()?.querySelectorAll('[role=textbox][contenteditable=true]')||[]].pop(),10000,100);
  if(!tb)return 'no comment box';
  tb.scrollIntoView({block:'center'});tb.focus();return true;
 };
 /* a group can hold a post back until an admin approves it; its author sees it all the same */
 F.awaitsApproval=()=>{
  if(/\/pending/.test(location.pathname))return true;
  /* what people wrote does not count */
  const r=(postRoot()||document.body).cloneNode(true);
  for(const e of r.querySelectorAll('[data-ad-rendering-role=story_message],[role=article][aria-label]'))e.remove();
  return vtext(r).some(c=>c.length<200&&/pending (admin )?approval|(waiting|wait) for (admin )?approval|chờ (quản trị viên )?(phê )?duyệt|en attente d.approbation/i.test(c));
 };
 /* Right before Enter: remember the comments already there and what the box holds, which can differ from
    what was typed (a reply starts with a name, ":)" becomes an emoji). `commentSent` is true once a NEW
    comment says exactly that: "ok" must not match someone else's "this looks okay". */
 let sending=null;
 const oneLine=s=>clean(s).replace(/\s+/g,' ');
 F.commentMark=()=>{
  const box=document.activeElement,text=box?.isContentEditable?oneLine(F.postText(box)):'';
  sending={box,text,before:new Set(document.querySelectorAll(F.COMMENT))};
  return !!text||'the comment box is empty; nothing was commented';
 };
 F.commentSent=()=>{
  const r=postRoot();if(!r)return false;
  /* our submit empties the box; one still holding text means ours is pending or failed, so a matching
     comment that appeared is somebody else's */
  if(sending.box.isConnected&&clean(sending.box.innerText))return false;
  return [...r.querySelectorAll(F.COMMENT)].some(a=>!sending.before.has(a)&&F.commentParts(a)[0]===sending.text);
 };
 /* what `react` acts on: the post, or one of its comments ({button,id}) */
 let reacting=null;
 F.reactOn=target=>{reacting=target};
 const likeButton=()=>{if(reacting)return reacting.button.isConnected?reacting.button:null;const m=postRoot()?.querySelector('[data-ad-rendering-role=like_button]');return m&&(m.closest('[role=button]')||m)};
 /* The reaction of this account to the post on the page, from Facebook's data store: its place in the
    reaction picker, -1 for none, undefined when the store does not tell. The button's label names the
    author too and differs by language, so it cannot be relied on. */
 const viewerReaction=()=>{
  try{
   const u=new URL(location.href),token=reacting?reacting.id:u.searchParams.get('story_fbid')||u.searchParams.get('fbid')||u.searchParams.get('v')||u.pathname.split('/').filter(Boolean).pop();
   const src=window.require('CometRelayEnvironment').getStore().getSource();
   /* the address holds either form of a post's id; both lead to the post's feedback record. The address
      of a reply names the comment above it as well */
   const comment=url=>{const q=new URL(url,location.href).searchParams;return q.get('reply_comment_id')||q.get('comment_id')};
   const here=r=>reacting?!!r.url?.includes(token)&&comment(r.url)===token:r.post_id===token||!!r.url?.includes(token)&&!r.url.includes('comment_id');
   for(const id of token?src.getRecordIDs():[]){
    const r=src.get(id);if(!r||!here(r))continue;
    const f=r.feedback?.__ref?src.get(r.feedback.__ref):r,keys=Object.keys(f||{});
    const own=keys.find(k=>k.startsWith('viewer_feedback_reaction_info')),all=keys.find(k=>k.startsWith('supported_reaction_infos'));
    if(own&&f[all]?.__refs)return f[own]?f[all].__refs.indexOf(f[own].__ref):-1;
   }
  }catch(e){}
 };
 F.likeInfo=async()=>{
  const l=await waitFor(likeButton,8000,100);
  if(!l)return null;
  l.scrollIntoView({block:'center'});
  const rc=l.getBoundingClientRect();
  const label=l.getAttribute('aria-label')||'';
  return {x:rc.x+rc.width/2,y:rc.y+rc.height/2,label,current:viewerReaction()};
 };
 F.likePress=()=>{const l=likeButton();if(!l)return false;F.press(l);return true;};
})();
(()=>{
 const F=window.__fb;
 // Tag every toolbar already on the page. The reaction picker is the
 // toolbar that APPEARS after the hover; page furniture (the comment
 // composer, comment rows) can hold as many buttons and must never be
 // mistaken for it, however long the picker takes to open.
 F.markToolbars=()=>{document.querySelectorAll('[role=toolbar]').forEach(t=>t.setAttribute('data-fb-seen','1'));return true};
 F.reactionPick=(idx,x,y)=>{
  const r=F.postRoot();if(!r)return null;
  const cands=[...document.querySelectorAll('[role=dialog] [role=toolbar],[role=toolbar]')]
   .filter(t=>!t.hasAttribute('data-fb-seen'))
   .map(tb=>({tb,items:[...tb.querySelectorAll('[role=button]')].filter(b=>b.getBoundingClientRect().width>10)}))
   .filter(c=>c.items.length>=6);
  if(!cands.length)return null;
  // The picker opens right at the Like button. Other toolbars on the page
  // (the comment composer, comment rows) can hold as many buttons and are
  // often later in the document — the old last-in-document pick clicked
  // those instead, some of the time. Nearest to the button wins.
  let chosen=cands[cands.length-1];
  if(typeof x==='number'&&typeof y==='number'){
   let best=Infinity;
   for(const c of cands){
    const rc=c.tb.getBoundingClientRect();
    const dx=Math.max(rc.left-x,0,x-rc.right),dy=Math.max(rc.top-y,0,y-rc.bottom);
    const d=dx*dx+dy*dy;
    if(d<=best){best=d;chosen=c}
   }
  }
  const it=chosen.items[idx];if(!it)return null;
  const rc=it.getBoundingClientRect();
  return {x:rc.x+rc.width/2,y:rc.y+rc.height/2,labels:chosen.items.map(b=>b.getAttribute('aria-label')||'')};
 };
})();
