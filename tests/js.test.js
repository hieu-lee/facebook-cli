// Pure-function checks for the injected page scripts. Run: node tests/js.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

global.window = { };
global.document = { querySelectorAll: () => [], querySelector: () => null };
global.location = { href: 'https://www.facebook.com/' };
global.URL = URL;
// A loader Facebook draws on screen; pageLoading ignores 0x0 ones.
const LOADER = { getBoundingClientRect: () => ({ width: 24, height: 24 }) };

const src = fs.readFileSync(path.join(__dirname, '../js/lib.js'), 'utf8');
new Function(src).call(global.window);
const F = global.window.__fb;

// A redirect must never turn a requested group post into a profile post.
{
  const vm = require('vm');
  const G = {};
  const location = { pathname: '/groups/111/' };
  const ctx = vm.createContext({ window: { __fb: G }, location });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/act.js'), 'utf8'), ctx);
  assert.strictEqual(G.composeGroupCheck('/groups/111'), true);
  location.pathname = '/fixture';
  assert.match(G.composeGroupCheck('/groups/111'), /selected group.*nothing was posted/);
  location.pathname = '/groups/222';
  assert.match(G.composeGroupCheck('/groups/111'), /selected group.*nothing was posted/);
  const hidden={querySelector:()=>({}),closest:()=>({})},visible={querySelector:()=>({}),closest:()=>null};
  ctx.document={querySelectorAll:()=>[hidden,visible]};
  ctx.window.__fbPostGroup='/groups/111';
  G.visible=()=>true;
  assert.strictEqual(G.composeDialog(),visible,'all group composer steps ignore retained hidden dialogs');
}

// A scan resumes after its time budget even when earlier rows were virtualized away.
(async () => {
  const vm = require('vm');
  let now=0, batch=1;
  const anchor=()=>({innerText:'Group '+batch,getAttribute:()=>'/groups/'+batch,getClientRects:()=>[{}]});
  const G={pageLoading:()=>false,clean:s=>String(s||'').trim(),groupPath:s=>s,addGroup:(m,k,lines)=>m.set(k,{name:lines[0],info:[]}),trunc:s=>s,
    waitFor:async f=>f(),sleep:async ms=>{if(ms===220)now+=15000;}};
  const ctx=vm.createContext({window:{__fb:G,scrollY:0,innerHeight:800,scrollBy:()=>batch++},document:{documentElement:{scrollHeight:100000},querySelector:()=>({}),querySelectorAll:()=>[anchor()]},
    Date:{now:()=>now},innerHeight:800,getComputedStyle:()=>({visibility:'visible',display:'block'})});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/ops.js'),'utf8'),ctx);
  const first=await G.groups(10,true),second=await G.groups(10,true);
  assert(second.rows.length>first.rows.length,'Load more advances beyond the per-call time budget');
  assert.deepStrictEqual(Array.from(second.rows.slice(0,first.rows.length),r=>r[1]),Array.from(first.rows,r=>r[1]),'keep rows virtualized out of the DOM');
})().catch(e=>{console.error(e);process.exitCode=1;});



// Facebook can replace the composer node while mounting the audience picker.
// Only the picker's explicit Done action may be pressed, never the Post button.
(async () => {
  const vm = require('vm');
  async function choose(hasDone, hidden = false, nested = false) {
    let opened = false, finished = false, selected = false, posted = false, donePressed = false;
    const audience = { get innerText() { return finished ? 'Public' : 'Friends'; },
      getAttribute: () => 'Edit privacy. Sharing with friends.', click: () => { opened = true; } };
    const post = { innerText: 'Post', getAttribute: () => 'Post', click: () => { posted = true; } };
    const done = { innerText: 'Done', getAttribute: () => 'Done', click: () => { assert(selected); donePressed = true; finished = true; } };
    const option = { innerText: 'Public\nAnyone on or off Facebook', visible: true, closest: () => hidden ? {} : null,
      getAttribute: () => null, contains: () => false, click: () => { selected = true; } };
    const old = { querySelector: () => null, querySelectorAll: s => s === '[role=button]' ? [audience, post] : [] };
    const wrapper = { innerText: option.innerText, contains: e => e === option };
    const picker = { querySelector: () => null, querySelectorAll: s => s.includes('[role=button]') ? hasDone ? [done, post] : [post] : nested ? [wrapper, option] : [option] };
    const G = { clean: s => String(s || '').trim(), vtext: () => [], visible: e => e.visible !== false,
      enabled: () => true, sleep: async () => {}, waitFor: async f => f() };
    const ctx = vm.createContext({ window: { __fb: G }, document: { querySelectorAll: () => opened && !finished ? [picker] : [old] } });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/act.js'), 'utf8'), ctx);
    G.composeDialog = () => old;
    const result = await G.composeAudience('public');
    assert.strictEqual(posted, false, 'audience selection must never publish');
    assert.strictEqual(donePressed, hasDone && !hidden);
    return result;
  }
  assert.strictEqual(await choose(true), true, 'find Public in the replacement picker');
  assert.strictEqual(await choose(true, false, true), true, 'one nested radio and label is one audience option');
  assert.notStrictEqual(await choose(false), true, 'missing Done must fail safely');
  assert.notStrictEqual(await choose(true, true), true, 'ignore a hidden audience option');
  console.log('js audience replacement dialog ok');
})().catch(e => { console.error(e); process.exit(1); });

// A picker language the label sets miss: Public is first, Friends second, Only me the
// choice without a description line, and the audience button must show the pick.
(async () => {
  const vm = require('vm');
  async function pick(kind, shown) {
    let opened = false, finished = false, picked = null;
    const labels = ['Публично\nВсеки', 'Приятели\nВашите приятели', 'Близки приятели\nСписък', 'Само аз'];
    const options = labels.map(t => ({ innerText: t, closest: () => null, getAttribute: () => null,
      contains: () => false, click() { picked = t.split('\n')[0]; } }));
    const audience = { get innerText() { return finished ? (shown || picked) : 'Нещо'; },
      getAttribute: () => 'Edit privacy.', click: () => { opened = true; } };
    const done = { innerText: 'Готово', getAttribute: () => null, click: () => { finished = true; } };
    const old = { querySelector: () => null, querySelectorAll: s => s === '[role=button]' ? [audience] : [] };
    const picker = { querySelector: () => null, querySelectorAll: s => s.includes('[role=button]') ? [done] : options };
    const G = { clean: s => String(s || '').trim(), vtext: () => [], visible: () => true,
      enabled: () => true, sleep: async () => {}, waitFor: async f => f() };
    const ctx = vm.createContext({ window: { __fb: G }, document: { querySelectorAll: () => opened && !finished ? [picker] : [old] } });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/act.js'), 'utf8'), ctx);
    G.composeDialog = () => old;
    return [await G.composeAudience(kind), picked];
  }
  assert.deepStrictEqual(await pick('public'), [true, 'Публично']);
  assert.deepStrictEqual(await pick('friends'), [true, 'Приятели']);
  assert.deepStrictEqual(await pick('me'), [true, 'Само аз']);
  assert.notStrictEqual((await pick('friends', 'Публично'))[0], true, 'a button that does not show the pick must fail');
  console.log('js audience unknown language ok');
})().catch(e => { console.error(e); process.exit(1); });


// Relationship menus may mount before their items. Preparation must never follow
// anyone: the caller checks cancellation before the separate synchronous press.
(async () => {
  const vm = require('vm');
  let now = 0, openedAt = 0, opened = false, pressed = 0, pendingLabel = 'Follow', cards = [];
  const item = { get innerText() { return pendingLabel; }, isConnected: true };
  const menu = { querySelectorAll: () => now - openedAt >= 100 ? [item] : [] };
  const options = { innerText: 'Options', closest: () => null };
  const header = { contains: () => true, querySelector: () => null };
  const tabs = { parentElement: header, contains: () => false, compareDocumentPosition: () => 4 };
  const main = { querySelector: () => tabs, querySelectorAll: () => [options] };
  const G = {
    clean: s => s.trim(), vtext: () => [], visible: () => true, enabled: () => true,
    postCards: () => cards, sleep: async ms => { now += ms; },
    waitFor: async (f, ms, step = 100) => {
      for (const end = now + ms; now <= end; now += step) { const v = await f(); if (v) return v; }
      return null;
    },
    press: b => { if (b === options) { opened = true; openedAt = now; } else { assert.strictEqual(b, item); pressed++; } },
  };
  const body = { dispatchEvent: () => { opened = false; } };
  const ctx = vm.createContext({ window: { __fb: G },
    document: { body, querySelector: () => main, querySelectorAll: () => opened ? [menu] : [] },
    Node: { DOCUMENT_POSITION_PRECEDING: 2 }, KeyboardEvent: class {}, Date: { now: () => now },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/act.js'), 'utf8'), ctx);
  assert.strictEqual(await G.followState(), 'can-follow', 'wait for a delayed Follow item');
  assert.strictEqual(pressed, 0, 'reading state changes no relationship');
  assert.strictEqual(await G.followPrepare(true), 'ready');
  assert.strictEqual(pressed, 0, 'cancel after preparation by omitting the press');
  pendingLabel = 'Unfollow';
  assert.notStrictEqual(G.followPress(), 'pressed', 'reject a changed prepared action');
  assert.strictEqual(pressed, 0);
  pendingLabel = 'Follow';
  assert.strictEqual(await G.followPrepare(true), 'ready');
  assert.strictEqual(G.followPress(), 'pressed');
  assert.strictEqual(pressed, 1);
  assert.notStrictEqual(G.followPress(), 'pressed', 'consume the prepared action once');
  opened = false;
  cards = [{}];
  assert.strictEqual(await G.followState(), 'no-follow', 'exclude menus beside role-less posts');
  assert.strictEqual(opened, false, 'never open a post menu as a relationship menu');
  console.log('js follow preparation ok');
})().catch(e => { console.error(e); process.exit(1); });

// composeOpen on a Czech profile page (BlindFB #16): the prompt is named in
// Czech, and the card's top row is the owner's text-less avatar button beside
// the prompt, with the labelled shortcuts in a second row. The old shape
// check stopped climbing at that two-button row and rejected the card, so
// posting fell through to a header button and reported "composer did not
// open (dialog "Michal Suchý", buttons: Zavřít)".
(async () => {
  const vm = require('vm');
  async function open(prompt, labelled) {
    let opened = false;
    const mk = (text, label) => ({ innerText: text, parentElement: null,
      getAttribute: n => n === 'aria-label' ? label : null,
      closest: () => null, isConnected: true, click() { if (this === trigger) opened = true; } });
    const avatar = mk('', 'Michal Suchý');
    const trigger = mk(prompt, null);
    const cuts = ['Živé video', 'Fotka/video', 'Pocit/aktivita'].map(t => mk('', labelled ? t : null));
    const buttons = [avatar, trigger, ...cuts];
    const card = { querySelectorAll: () => buttons };
    buttons.forEach(b => { b.parentElement = card; });
    const textbox = { focus() {} };
    const publish = { innerText: 'Zveřejnit', disabled: true, getAttribute: () => null };
    const dialog = { querySelector: s => s === '[role=textbox]' ? textbox : s.includes('file') ? {} : null,
      querySelectorAll: () => [publish] };
    const main = { querySelectorAll: s => s === '[role=button]' ? buttons : [] };
    const G = { clean: s => String(s || '').trim(), vtext: () => [], visible: () => true,
      enabled: e => !e.disabled, sleep: async () => {},
      waitFor: async f => { for (let i = 0; i < 60; i++) { const v = await f(); if (v) return v; } return null; } };
    const ctx = vm.createContext({ window: { __fb: G }, location: { pathname: '/' },
      document: { documentElement: { lang: 'cs' },
        querySelector: s => s === '[role=main]' ? main : null,
        querySelectorAll: s => s === '[role=dialog]' ? (opened ? [dialog] : []) : [] } });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/act.js'), 'utf8'), ctx);
    return G.composeOpen();
  }
  assert.strictEqual(await open('Co máte na mysli, Michale?', true), true, 'Czech prompt opens the composer');
  assert.strictEqual(await open('Čo máte na mysli, Michal?', true), true, 'Slovak prompt opens the composer');
  assert.strictEqual(await open('Some new prompt wording', true), true, 'avatar-row card opens by shape in an unknown language');
  assert.notStrictEqual(await open('Some new prompt wording', false), true, 'unlabelled shortcuts are not a composer card');
  console.log('js composeOpen profile card ok');
})().catch(e => { console.error(e); process.exit(1); });

// Anonymous group posts: the switch must really swap the author, and Post is never taken for the notice.
(async () => {
  const vm = require('vm');
  const make = ({offered = true, notice = true, swaps = true} = {}) => {
    const control = (text, extra = {}) => ({innerText: text, attrs: {role: 'button'}, clicks: 0, enabled: true, closest: () => null, querySelector: () => null, getAttribute(n) { return this.attrs[n] ?? null; }, click() { this.clicks++; this.onClick?.(); }, ...extra});
    const box = {innerText: '', attrs: {'aria-label': 'Create a public post'}, getAttribute(n) { return this.attrs[n] ?? null; }};
    const post = control('Post', {enabled: false});
    const sw = control('', {attrs: {role: 'switch', 'aria-checked': 'false'}});
    const buttons = [post];
    const turnOn = () => { sw.attrs['aria-checked'] = 'true'; if (swaps) box.attrs['aria-label'] = 'Submit an anonymous post'; };
    sw.onClick = () => { if (notice) { const accept = control('Got it'); accept.onClick = turnOn; buttons.push(accept); } else turnOn(); };
    const dialog = {querySelector: s => s === '[role=textbox]' ? box : null, querySelectorAll: s => s === '[role=switch]' ? (offered ? [sw] : []) : s.includes('[role=button]') ? buttons : []};
    const F = {clean: s => String(s || '').trim(), vtext: () => [], sleep: async () => {}, visible: () => true, enabled: b => b.enabled !== false,
      waitFor: async (fn) => { for (let i = 0; i < 5; i++) { const v = await fn(); if (v) return v; } return null; }};
    const ctx = vm.createContext({window: {__fb: F}, location: {pathname: '/groups/9'}, document: {documentElement: {lang: 'en'}, querySelector: () => null, querySelectorAll: s => s === '[role=dialog]' ? [dialog] : []}});
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/act.js'), 'utf8'), ctx);
    return {F, ctx, sw, post, box};
  };
  const first = make();
  assert.strictEqual(await first.F.composeAnonymous(), true, 'the first-use notice is accepted');
  assert.strictEqual(first.post.clicks, 0, 'Post is never pressed while turning the switch on');
  first.ctx.window.__fbPostGroup = null;
  assert.match(first.F.composeCheck('words'), /text is empty/, 'the draft is still checked');
  first.box.innerText = 'words';
  assert.strictEqual(first.F.composeCheck('words'), true);
  first.sw.attrs['aria-checked'] = 'false';
  assert.match(first.F.composeCheck('words'), /no longer on; nothing was posted/, 'a switch turned off stops the post');
  assert.strictEqual(await make({notice: false}).F.composeAnonymous(), true, 'no notice after the first use');
  assert.match(await make({offered: false}).F.composeAnonymous(), /does not offer anonymous posts; nothing was posted/);
  assert.match(await make({swaps: false}).F.composeAnonymous(), /did not turn on anonymous posting; nothing was posted/, 'a switch that keeps the named author is refused');
  console.log('js anonymous group post ok');
})().catch(e => { console.error(e); process.exit(1); });

// Composer timeouts use an immediate waitFor so every failure state is checked without a minute's delay.
(async () => {
  const vm = require('vm');
  const textbox = { innerText: 'requested draft' };
  let buttons = [], present = true, attached = false, progress = false, afterWait = () => {};
  const dialog = {
    querySelector(sel) {
      if (sel === '[role=textbox]') return textbox;
      if (sel.includes('progressbar')) return progress ? {} : null;
      if (sel.includes('img') || sel.includes('video')) return attached ? {} : null;
      return null;
    },
    querySelectorAll(sel) { return sel === '[role=progressbar]' ? progress ? [button()] : [] : buttons.filter(b => sel.includes('[role=button]') && b.role === 'button' || sel.split(',').includes('button') && b.tag === 'button'); },
  };
  const ctx = vm.createContext({ window: {}, document: { querySelectorAll: () => present ? [dialog] : [] }, location: { href: 'https://www.facebook.com/' }, URL,
    getComputedStyle: e => ({ visibility: e.visibility }), MouseEvent: class { constructor(type) { this.type = type; } }, PointerEvent: class { constructor(type) { this.type = type; } } });
  vm.runInContext(src, ctx);
  const G = ctx.window.__fb;
  Object.assign(G, { sleep: async () => {}, waitFor: async (fn, ms) => { const result = fn(); if (ms === 60000) afterWait(); return result; } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/act.js'), 'utf8'), ctx);
  const button = (tag = 'div', label = 'Post') => ({ tag, role: tag === 'div' ? 'button' : null, innerText: label, visibility: 'visible', isConnected: true, disabled: false, events: [],
    getAttribute(name) { return name === 'role' ? this.role : name === 'aria-label' ? this.innerText : null; },
    getClientRects() { return [{}]; }, matches() { return this.disabled; }, closest() { return null; }, getBoundingClientRect() { return { x: 0, y: 0, width: 20, height: 20 }; },
    dispatchEvent(e) { this.events.push(e.type); this.onEvent?.(e.type); },
  });
  // post-menu (#56 review): a card Facebook reuses for another post during the press's
  // pointer events fails the walk's identity check, so the click never reaches it.
  {
    let same = true;
    const actions = button('div', 'Actions for this post');
    actions.onEvent = type => { if (type === 'pointerover') same = false; };
    assert.throws(() => G.press(actions, { valid: () => same }), /action target changed/);
    assert.deepEqual(actions.events, ['pointerover']);
  }
  buttons = [button('button')];
  assert.strictEqual(await G.composePrepare(), true, 'native Post button is recognized');
  assert.strictEqual(G.composeCheck('requested draft'), true);
  textbox.innerText = ' requested\u00a0 draft\u200b ';
  assert.strictEqual(G.composeCheck('requested draft'), true, 'draft uses receipt normalization');
  textbox.innerText = '';
  assert.match(G.composeCheck('requested draft'), /text is empty/);
  assert.match(await G.composePress('requested draft'), /text is empty/);
  assert(!buttons[0].events.includes('click'), 'empty draft must not publish');
  textbox.innerText = 'private different draft';
  const mismatch = await G.composePress('requested draft');
  assert.match(mismatch, /does not match/);
  assert(!mismatch.includes('private different draft'), 'error must not expose draft');
  assert(!buttons[0].events.includes('click'), 'mismatched draft must not publish');
  textbox.innerText = '';
  buttons = [];
  assert.match(await G.composePrepare(), /text is empty.*no attachments/);
  attached = true;
  assert.match(await G.composePrepare(), /Post button not found/);
  buttons = [button('div', 'Share note')];
  assert.match(await G.composePrepare(), /Post button not found.*Share note.*nothing was posted/, 'the error names what is on screen');
  // a control wrapping an editor names no draft text in the diagnostics
  const wrapper = Object.assign(button('div', 'Public action PRIVATE_NESTED_DRAFT'), {
    getAttribute(name) { return name === 'role' ? 'button' : null; },
    querySelector: sel => (sel.includes('contenteditable') ? {} : null),
  });
  buttons = [button('div', 'Share note'), wrapper];
  const nested = await G.composePrepare();
  assert.match(nested, /Share note/);
  assert(!nested.includes('PRIVATE_NESTED_DRAFT'), 'diagnostics must not expose a nested draft: ' + nested);
  buttons = [];
  buttons = [button()]; buttons[0].disabled = true;
  assert.match(await G.composePrepare(), /Post button.*disabled/);
  progress = true;
  assert.match(await G.composePrepare(), /progress indicator/);
  progress = false; attached = false; textbox.innerText = 'requested draft';
  buttons = [button()]; buttons[0].visibility = 'hidden';
  assert.match(await G.composePrepare(), /Post button not found/);
  buttons = [button(), button('button')];
  assert.match(await G.composePrepare(), /multiple.*Post buttons/);
  buttons = [button()]; buttons[0].disabled = true;
  afterWait = () => { present = false; };
  assert.match(await G.composePrepare(), /composer.*closed|composer.*disappeared/);
  assert.strictEqual(G.composeCheck('requested draft'), 'no composer; nothing was posted');
  present = true; afterWait = () => {};
  buttons = [button()];
  assert.strictEqual(await G.composePrepare(), true);
  buttons[0].innerText = 'Other action';
  assert.match(await G.composePress('requested draft'), /post button changed/);
  buttons = [button()];
  assert.strictEqual(await G.composePrepare(), true);
  buttons[0].onEvent = event => { if (event === 'pointerdown') textbox.innerText = 'changed during press'; };
  await assert.rejects(() => G.composePress('requested draft'), /action target changed/);
  assert(!buttons[0].events.includes('click'), 'draft mutation during press must not publish');
  textbox.innerText = ''; attached = true; buttons = [button('button')];
  assert.strictEqual(await G.composePrepare(), true);
  buttons[0].onEvent = event => { if (event === 'click') present = false; };
  assert.strictEqual(await G.composePress(''), true, 'attachment-only posts remain supported');
  assert(buttons[0].events.includes('click'));
  // Next can remove the editor, so a changed draft must never pass it.
  present = true; attached = false; textbox.innerText = 'changed draft';
  const next = button('div', 'Next'); buttons = [next];
  await G.composePrepare('requested draft');
  assert.strictEqual(next.events.length, 0, 'a changed draft must not advance past the editor');
  textbox.innerText = 'requested draft';
  next.onEvent = event => { if (event === 'pointerdown') textbox.innerText = 'changed draft'; };
  await assert.rejects(() => G.composePrepare('requested draft'), /action target changed/);
  assert(!next.events.includes('click'), 'a draft changed while pressing Next must not advance');
  textbox.innerText = 'requested draft'; next.onEvent = null; next.events = [];
  const pane = button('div', 'Post'); pane.visibility = 'hidden'; buttons = [next, pane];
  next.onEvent = event => { if (event === 'click') { buttons = [pane]; pane.visibility = 'visible'; } };
  await G.composePrepare('requested draft');
  assert(next.events.includes('click'), 'the requested draft advances past Next');
  // Audience labels for every language the Post button list knows
  // (BlindFB #20: a Czech/Slovak interface matched none of them).
  for (const t of ['Public', 'Publique', 'Veřejné', 'Verejné', 'Publiczne', 'Öffentlich', 'Público', 'Доступно всем'])
    assert(G.AUD.public.test(t), 'AUD public should match: ' + t);
  for (const t of ['Friends', 'Amis', 'Přátelé', 'Priatelia', 'Znajomi', 'Freunde', 'Друзья', 'Kaverit'])
    assert(G.AUD.friends.test(t), 'AUD friends should match: ' + t);
  for (const t of ['Only me', 'Moi uniquement', 'Jen já', 'Len ja', 'Iba ja', 'Tylko ja', 'Nur ich', 'Только я', 'Vain minä'])
    assert(G.AUD.me.test(t), 'AUD me should match: ' + t);
  assert(!G.AUD.friends.test('Friends except…'), 'AUD must not match a different audience');
  assert(!G.AUD.public.test('Friends'), 'AUD public must not match Friends');
  // Friend button labels for every language the Post list knows
  // (BlindFB #13: a Czech interface matched none of the old three-language
  // lists, so an existing friend read as "no Add friend button").
  for (const t of ['Add friend', 'Ajouter un ami', 'Přidat si mezi přátele', 'Přidat přítele', 'Pridať si medzi priateľov', 'Pridať priateľa', 'Freund hinzufügen', 'Dodaj do znajomych', 'Añadir a amigos', 'Добавить в друзья'])
    assert(G.FRIEND.add.test(t), 'FRIEND add should match: ' + t);
  for (const t of ['Friends', 'Amis', 'Přátelé', 'Priatelia', 'Freunde', 'Znajomi', 'Друзья', 'Kaverit'])
    assert(G.FRIEND.is.test(t), 'FRIEND is should match: ' + t);
  for (const t of ['Friend request sent', 'Cancel request', 'Žádost odeslána', 'Žiadosť odoslaná', 'Anfrage gesendet', 'Wysłano zaproszenie'])
    assert(G.FRIEND.sent.test(t), 'FRIEND sent should match: ' + t);
  assert(!G.FRIEND.is.test('Friends except…'), 'FRIEND is must not match a different button');
  // friendState against a fake profile main: an existing Czech friend is
  // "friends", not "no-button".
  let profileButtons = [];
  vm.runInContext('document.querySelector = () => globalThis.__fakeMain;', ctx);
  ctx.__fakeMain = { querySelectorAll: () => profileButtons };
  profileButtons = [button('div', 'Přátelé')];
  assert.strictEqual(G.friendState(), 'friends', 'Czech Friends button is already friends');
  profileButtons = [button('div', 'Pridať si medzi priateľov')];
  assert.strictEqual(G.friendState(), 'can-add', 'Slovak Add friend button can be added');
  profileButtons = [button('div', 'Žádost odeslána')];
  assert.strictEqual(G.friendState(), 'requested', 'Czech sent button is a pending request');
  profileButtons = [button('div', 'Message')];
  assert.strictEqual(G.friendState(), 'no-button');
  assert.strictEqual(G.friendButtonLabels(), 'Message', 'the diagnostic names the buttons on screen');
  vm.runInContext('document.querySelector = () => null;', ctx);
  console.log('js friend labels ok');
  console.log('js audience labels ok');
  console.log('js composer ok');
})().catch(e => { console.error(e); process.exit(1); });

for (const t of ['3 giờ trước', '22 phút', 'Hôm qua lúc 14:00', '17 Tháng 6', '4 tháng 10 lúc 22:05', '2h', '5 minutes ago', 'Just now', 'il y a 3 jours', 'Oct 4 at 10:05 PM'])
  assert(F.TIME.test(t), 'TIME should match: ' + t);
for (const t of ['Thích', 'Hieu Lee', '22 bình luận', 'Trả lời'])
  assert(!F.TIME.test(t), 'TIME should not match: ' + t);

assert.strictEqual(F.canon('https://www.facebook.com/groups/123/?multi_permalinks=456&hoisted=1&__cft__[0]=abc'), '/groups/123/posts/456');
assert.strictEqual(F.canon('https://www.facebook.com/page/posts/pfbid0X?__cft__[0]=zz&__tn__=%2CO'), '/page/posts/pfbid0X');
assert.strictEqual(F.canon('https://www.facebook.com/photo/?fbid=99&set=a.1&__cft__[0]=z'), '/photo/?fbid=99&set=a.1');
assert.strictEqual(F.clean('a͏ ​b  c'), 'a b c');
assert.strictEqual(F.clean('AH.FM Accounts with a verified badge have been authenticated and can be Meta Verified subscribers or notable persons or brands. is with Tiësto'), 'AH.FM Verified is with Tiësto');
// a group post's profile_name: the poster, then a Follow button
const follow = { innerText: 'Follow' };
assert.strictEqual(F.profileName({ innerText: 'Parker Hankins\n \n·\nFollow', querySelectorAll: () => [follow] }), 'Parker Hankins');
assert.strictEqual(F.profileName({ innerText: 'Fixture User', querySelectorAll: () => [] }), 'Fixture User');
assert.strictEqual(F.groupPath('https://www.facebook.com/groups/123456/'), '/groups/123456');
assert.strictEqual(F.groupPath('/groups/hikers.uk?__cft__[0]=x'), '/groups/hikers.uk');
assert.strictEqual(F.groupPath('https://www.facebook.com/groups/123/posts/456'), null);
assert.strictEqual(F.groupPath('https://www.facebook.com/groups/feed/'), null);
assert.strictEqual(F.groupPath('https://www.facebook.com/groups/joins'), null);
assert.strictEqual(F.groupPath('https://www.facebook.com/somepage'), null);
console.log('js groupPath ok');
assert.strictEqual(F.profilePath('https://www.facebook.com/some.user'), '/some.user');
assert.strictEqual(F.profilePath('/profile.php?id=123&sk=about'), '/profile.php?id=123');
assert.strictEqual(F.profilePath('https://www.facebook.com/groups/123456'), null);
assert.strictEqual(F.profilePath('https://www.facebook.com/groups/123456/user/789/'), '/profile.php?id=789');
assert.strictEqual(F.profilePath('https://www.facebook.com/some.user/posts/456'), null);
assert.strictEqual(F.profilePath('https://www.facebook.com/watch?v=1'), null);
assert.strictEqual(F.profilePath('https://www.facebook.com/photo.php?fbid=1'), null);
console.log('js profilePath ok');
// Comment links: unwrap the redirect, drop people/permalinks/hashtags and
// unrevealed targets, strip trackers, dedupe (BlindFB comment link browsing).
assert.deepStrictEqual(F.commentLinks([
  {href: 'https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Fstory%3Fa%3D1&h=xyz', raw: 'https://l.facebook.com/l.php?u=x', text: 'example.com/story'},
  {href: 'https://othersite.org/page?fbclid=zz&keep=1', raw: 'https://othersite.org/page?fbclid=zz&keep=1', text: 'Other Site'},
  {href: 'https://othersite.org/page?keep=1', raw: 'https://othersite.org/page?keep=1', text: 'dupe'},
  {href: 'https://www.facebook.com/some.user', raw: '/some.user', text: 'Some User'},
  {href: 'https://www.facebook.com/fixture/posts/100?comment_id=555', raw: '/fixture/posts/100?comment_id=555', text: '2h'},
  {href: 'https://www.facebook.com/hashtag/news', raw: '/hashtag/news', text: '#news'},
  {href: 'https://www.facebook.com/fixture/posts/100?__cft__[0]=q', raw: '?__cft__[0]=q', text: 'unrevealed'},
  {href: 'https://www.facebook.com/photo/?fbid=99&__cft__[0]=z', raw: '/photo/?fbid=99', text: ''},
]), [
  {label: 'example.com/story', url: 'https://example.com/story?a=1'},
  {label: 'Other Site', url: 'https://othersite.org/page?keep=1'},
  {label: 'www.facebook.com', url: 'https://www.facebook.com/photo/?fbid=99'},
]);
console.log('js commentLinks ok');
assert.strictEqual(F.trunc('abcdef', 3), 'abc…');
assert(F.ACT.test('Thích') && F.ACT.test('Reply') && !F.ACT.test('Hello'));
// A French Facebook account (labels seen live, see BlindFB docs/fr-labels.md).
for (const t of ['il y a 10 heures', '8 h', '1 j', '1 sem.', '7 sem.', '2 ans', 'À l’instant', 'Aujourd’hui à 14:05', 'Hier à 9:00', 'lundi à 10:00', '1er janv.', '12 mars 2024'])
  assert(F.TIME.test(t), 'TIME should match: ' + t);
for (const t of ['J’aime', "J'aime", 'Répondre', 'Partager', 'Modifié', 'Voir la traduction'])
  assert(F.ACT.test(t), 'ACT should match: ' + t);
assert.strictEqual(F.clean('Oh My Mag Les comptes avec un badge Vérifié ont été authentifiés. Il peut s’agir d’abonnés Meta Verified ou de personnes ou de marques notables.'), 'Oh My Mag Verified');
assert.strictEqual(F.clean('4\u202f890\u00a0€'), '4 890 €');
const count = text => F.num({parentElement: {parentElement: {innerText: text}}});
// a newline or tab inside a counter would split TSV records: not a count
for (const t of ['1,9\nK', '4\t890']) assert.strictEqual(count(t), '0', 'count ' + JSON.stringify(t));
// an author named like a weekday or "today" is not a timestamp
for (const t of ['Lundi Matin', 'Aujourd’hui en France', 'Dimanche soir']) assert(!F.TIME.test(t), 'TIME must not match: ' + t);
for (const t of ['lundi à 10:00', 'Aujourd’hui à 14:05']) assert(F.TIME.test(t), 'TIME should match: ' + t);
// comment-link UI filters apply to Facebook only: external pages keep these shapes
assert.deepStrictEqual(F.commentLinks([
  {href: 'https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.org%2Fstory%3Fcomment_id%3D42&h=x', raw: 'https://l.facebook.com/l.php?u=x', text: 'story'},
  {href: 'https://www.tiktok.com/hashtag/cats', raw: 'https://www.tiktok.com/hashtag/cats', text: '#cats on TikTok'},
  {href: 'https://www.facebook.com/hashtag/news', raw: '/hashtag/news', text: '#news'},
]), [
  {label: 'story', url: 'https://example.org/story?comment_id=42'},
  {label: '#cats on TikTok', url: 'https://www.tiktok.com/hashtag/cats'},
]);
for (const t of ['28', '1.2K', '1,9 K', '40,1\u00a0K', '4\u202f890']) assert.strictEqual(count(t), t, 'count ' + t);
assert.strictEqual(count('28 réactions'), '0');
console.log('js french ok');
console.log('js ok');

// emoji must never be cut in half (a lone surrogate is invalid JSON for the Rust side)
const long = 'a'.repeat(159) + '😀😀';
assert.strictEqual(F.trunc(long, 160), 'a'.repeat(159) + '😀…');
assert.doesNotThrow(() => JSON.parse(JSON.stringify(F.trunc(long, 160))));
console.log('js trunc ok');

// virtualized logs: rows unmounted while scrolling up are recovered from the earlier snapshot
const m = (...ids) => ids.map(i => ({ id: String(i), t: String(i) }));
assert.deepStrictEqual(F.mergeChunks(m(1, 2, 3, 4, 5), m(6, 7, 8)), m(1, 2, 3, 4, 5, 6, 7, 8)); // no overlap: concat
assert.deepStrictEqual(F.mergeChunks(m(1, 2, 3, 4, 5, 6), m(5, 6, 7, 8)), m(1, 2, 3, 4, 5, 6, 7, 8)); // overlap 5,6
assert.deepStrictEqual(F.mergeChunks(m(1, 2), m(1, 2)), m(1, 2));
assert.deepStrictEqual(F.mergeChunks([], m(1)), m(1));
console.log('js merge ok');

// identical repeated messages stay distinct when they carry ids
const mm = (...ids) => ids.map(id => ({ id, t: '10:00', text: 'ok' }));
assert.deepStrictEqual(F.mergeChunks(mm('a', 'b', 'c'), mm('c', 'd')), mm('a', 'b', 'c', 'd'));
assert.deepStrictEqual(F.mergeChunks(mm('a', 'b'), mm('c', 'd')), mm('a', 'b', 'c', 'd')); // same text, different ids: no false overlap
console.log('js ids ok');

// date separators must not break overlap detection
const D = d => ({ d });
const withDates = [D('Today'), ...mm('a', 'b', 'c')];
assert.deepStrictEqual(
  F.mergeChunks([D('Today'), ...mm('a', 'b', 'c')], [D('Today'), ...mm('b', 'c', 'd')]).map(m => m.id || m.d),
  ['Today', 'a', 'b', 'c', 'd']
);
assert.strictEqual(F.mergeChunks(withDates, withDates).length, 4);
console.log('js dates ok');

// messages that arrive while history loads extend the list instead of duplicating it
assert.deepStrictEqual(F.mergeChunks(mm('1', '2', '3', '4', '5', '6'), mm('1', '2', '3', '4', '5')).map(m => m.id), ['1', '2', '3', '4', '5', '6']); // newer inside older
assert.deepStrictEqual(F.mergeChunks(mm('1', '2', '3'), mm('2', '3', '4', '5')).map(m => m.id), ['1', '2', '3', '4', '5']);
assert.deepStrictEqual(F.mergeChunks(mm('1', '2', '3', '4'), mm('3', '4')).map(m => m.id), ['1', '2', '3', '4']);
console.log('js arrivals ok');

// rows without ids are never aligned by content (identical messages would be fabricated)
const same = () => [{ t: '10:00', text: 'ok' }, { t: '10:00', text: 'ok' }];
assert.strictEqual(F.mergeChunks(same(), same()).length, 2);
console.log('js id-less ok');

// a message unsent while history loads must not duplicate or resurrect rows
assert.deepStrictEqual(F.mergeChunks(m('1', '2', '4', '5'), m('3', '4', '5', '6')).map(x => x.id), ['1', '2', '4', '5', '6']);
console.log('js unsent-gap ok');

// per-message labels in the formats Messenger really uses (weekday/date/AM-PM variants)
const L = (...labels) => F.parseLabel(labels);
assert.deepStrictEqual(L('Lúc 18:38, Bạn: hi there', 'Hành động', 'Nhập, Tin nhắn do Bạn gửi lúc 18:38: hi there'), { t: '18:38', sender: 'Bạn', text: 'hi there' });
assert.deepStrictEqual(L('Lúc Thứ bảy 23:45ch, Bạn: round cuối', 'Nhập, Tin nhắn do Bạn gửi lúc Thứ bảy 23:45ch: round cuối'), { t: '23:45', sender: 'Bạn', text: 'round cuối' });
assert.deepStrictEqual(L('Lúc 15:33 12 Tháng 12, 2024, Bạn: a: b'), { t: '15:33', sender: 'Bạn', text: 'a: b' });
assert.deepStrictEqual(L('At 4:05 PM, Alice Smith: hello', 'Nhập, x'), { t: '4:05 PM', sender: 'Alice Smith', text: 'hello' });
assert.deepStrictEqual(L('Lúc 18:43, Bạn', 'Nhập, Tin nhắn do Bạn gửi lúc 18:43'), { t: '18:43', sender: 'Bạn', text: '' }); // attachment: no text
assert.deepStrictEqual(L('Nhập, Tin nhắn do Bạn gửi lúc 18:43: x'), { t: '', sender: '', text: '' }); // only the secondary label
// The timestamp itself can carry a comma: "At September 5, 2026, 10:24 PM, You: ...".
// The sender separator is the LAST ", " before the colon, never the date's own comma.
assert.deepStrictEqual(L('At September 5, 2026, 10:24 PM, You: Hello everyone, and thanks'), { t: '10:24 PM', sender: 'You', text: 'Hello everyone, and thanks' });
assert.deepStrictEqual(L('At December 12, 2024, 3:05 PM, Alice: hi'), { t: '3:05 PM', sender: 'Alice', text: 'hi' });
// attachment-only rows keep their sender and have no text
assert.deepStrictEqual(L('At September 5, 2026, 10:24 PM, You'), { t: '10:24 PM', sender: 'You', text: '' });
console.log('js labels ok');

// id-less rows: long varied overlaps are merged, ambiguous ones are never guessed
const k = (...t) => t.map(x => ({ t: '10:00', text: x }));
assert.deepStrictEqual(F.mergeChunks(k('a', 'b', 'c', 'd'), k('c', 'd', 'e')).map(x => x.text), ['a', 'b', 'c', 'd', 'e']);
assert.strictEqual(F.mergeChunks(k('ok', 'ok'), k('ok', 'ok', 'ok')).length, 5); // identical rows: no alignment guess
console.log('js id-less overlap ok');

// the previous newest message was removed while a new one arrived: it must not come back last
assert.deepStrictEqual(F.mergeChunks(m('1', '2', '4'), m('1', '2', '3')).map(x => x.id), ['1', '2', '4']);
console.log('js removed-newest ok');

// F.chats completeness: only a settled bottom of an uncapped scan may claim "that is everything"
(async () => {
  const mk = (total, lazy) => {
    let mounted = Math.min(total, 10), top = 0, grown = null;
    const row = i => ({
      text: ['Chat ' + i, 'hi', '·', '1h'],
      querySelector: q => (q.includes('a[') ? { getAttribute: k => (k === 'href' ? '/t/' + (1000 + i) + '/' : null) } : null),
    });
    const g = {
      parentElement: null,
      get scrollHeight() { return mounted * 100; },
      clientHeight: 500,
      get scrollTop() { return top; },
      set scrollTop(v) {
        top = Math.min(v, this.scrollHeight - 500);
        if (lazy && top + 500 >= this.scrollHeight - 2 && mounted < total && !grown)
          grown = setTimeout(() => { mounted = total; grown = null; }, 500);
        else if (!lazy) mounted = Math.min(total, mounted + 10);
      },
      querySelector: () => true,
      querySelectorAll: () => Array.from({ length: mounted }, (_, i) => row(i)),
    };
    return g;
  };
  const run = async (g, n) => {
    const F2 = { ...F, vtext: r => r.text };
    global.window = { __fb: F2 };
    global.document = { body: {}, documentElement: {}, querySelectorAll: () => [], querySelector: () => g };
    global.getComputedStyle = () => ({ overflowY: 'auto', fontWeight: '400' });
    new Function(fs.readFileSync(path.join(__dirname, '../js/msg.js'), 'utf8')).call(global.window);
    return F2.chats(n);
  };
  const full = await run(mk(25, false), 400);
  assert.strictEqual(full.chats.length, 25);
  assert.strictEqual(full.complete, true);
  const capped = await run(mk(31, false), 30);
  assert.strictEqual(capped.chats.length, 30);
  assert.strictEqual(capped.complete, false); // 31st row dropped: not the whole list
  const lazy = await run(mk(40, true), 400);
  assert.strictEqual(lazy.chats.length, 40); // pagination that lands after reaching the bottom is awaited
  assert.strictEqual(lazy.complete, true);
  // BlindFB #32: pagination slower than one bottom recheck (a slow fetch
  // landing ~2.5s after the bottom is reached) must not be proven
  // "complete" at the first mounted page.
  const mkSlow = total => {
    let mounted = Math.min(total, 14), top = 0, grown = null;
    const row = i => ({
      text: ['Chat ' + i, 'hi', '·', '1h'],
      querySelector: q => (q.includes('a[') ? { getAttribute: k => (k === 'href' ? '/t/' + (2000 + i) + '/' : null) } : null),
    });
    return {
      parentElement: null,
      get scrollHeight() { return mounted * 100; },
      clientHeight: 500,
      get scrollTop() { return top; },
      set scrollTop(v) {
        top = Math.min(v, this.scrollHeight - 500);
        if (top + 500 >= this.scrollHeight - 2 && mounted < total && !grown)
          grown = setTimeout(() => { mounted = total; grown = null; }, 2500);
      },
      querySelector: () => true,
      querySelectorAll: s => (s.includes('row') || s.includes('a[') ? Array.from({ length: mounted }, (_, i) => row(i)) : []),
    };
  };
  const slow = await run(mkSlow(40), 400);
  assert.strictEqual(slow.chats.length, 40, 'slow pagination is awaited, not cut at the first page');
  assert.strictEqual(slow.complete, true);
  // BlindFB #35: the same account, slower still — the fetch lands ~5s
  // after the bottom is reached, past the old 3.5s settle window, which
  // proved the list complete at 23 of 26 chats.
  const mkSlower = total => {
    let mounted = Math.min(total, 14), top = 0, grown = null;
    const row = i => ({
      text: ['Chat ' + i, 'hi', '·', '1h'],
      querySelector: q => (q.includes('a[') ? { getAttribute: k => (k === 'href' ? '/t/' + (2000 + i) + '/' : null) } : null),
    });
    return {
      parentElement: null,
      get scrollHeight() { return mounted * 100; },
      clientHeight: 500,
      get scrollTop() { return top; },
      set scrollTop(v) {
        top = Math.min(v, this.scrollHeight - 500);
        if (top + 500 >= this.scrollHeight - 2 && mounted < total && !grown)
          grown = setTimeout(() => { mounted = total; grown = null; }, 5000);
      },
      querySelector: () => true,
      querySelectorAll: s => (s.includes('row') || s.includes('a[') ? Array.from({ length: mounted }, (_, i) => row(i)) : []),
    };
  };
  const slower = await run(mkSlower(40), 400);
  assert.strictEqual(slower.chats.length, 40, 'a fetch landing past the old settle window is still awaited');
  assert.strictEqual(slower.complete, true);
  // BlindFB #35, the stall path: the list does not react to scrolling at
  // all for ~5s (the old ~2.4s stall counter gave up there, mid-list,
  // with 14 of 40 chats); then it scrolls and mounts normally.
  const mkStall = total => {
    let mounted = Math.min(total, 14), top = 0;
    const t0 = Date.now();
    const row = i => ({
      text: ['Chat ' + i, 'hi', '·', '1h'],
      querySelector: q => (q.includes('a[') ? { getAttribute: k => (k === 'href' ? '/t/' + (2000 + i) + '/' : null) } : null),
    });
    return {
      parentElement: null,
      scrollHeight: total * 100,
      clientHeight: 500,
      get scrollTop() { return top; },
      set scrollTop(v) {
        if (Date.now() - t0 < 5000) return; // frozen: no reaction yet
        top = Math.min(v, this.scrollHeight - 500);
        mounted = Math.min(total, mounted + 10);
      },
      querySelector: () => true,
      querySelectorAll: s => (s.includes('row') || s.includes('a[') ? Array.from({ length: mounted }, (_, i) => row(i)) : []),
    };
  };
  const stalled = await run(mkStall(40), 400);
  assert.strictEqual(stalled.chats.length, 40, 'a list frozen for seconds mid-scan is not given up on');
  assert.strictEqual(stalled.complete, true);
  // presence: the "Active now" chunk is the chat's status — captured as its
  // own field, never folded into the name; a row without one gets ""
  const mkPres = () => {
    const texts = [
      ['Active now', 'Bea', 'hello', '·', '2m'],
      ['Cal', 'hey', '·', '3m'],
      ['Active 5m ago', 'Dee', 'yo', '·', '1h'],
    ];
    const row = i => ({
      text: texts[i],
      querySelector: q => (q.includes('a[') ? { getAttribute: k => (k === 'href' ? '/t/' + (3000 + i) + '/' : null) } : null),
    });
    return {
      parentElement: null,
      scrollHeight: 300, clientHeight: 500, scrollTop: 0,
      querySelector: () => true,
      querySelectorAll: () => texts.map((_, i) => row(i)),
    };
  };
  const pres = await run(mkPres(), 10);
  assert.strictEqual(pres.chats.length, 3);
  assert.strictEqual(pres.chats[0].presence, 'Active now');
  assert.strictEqual(pres.chats[0].name, 'Bea');
  assert.strictEqual(pres.chats[1].presence, '');
  assert.strictEqual(pres.chats[2].presence, 'Active 5m ago');
  // BlindFB #34: Czech and Slovak presence text is a status too — without
  // it a Czech account's rows never carry one and `chats --active` (the
  // Active contacts view) answers empty while contacts are active.
  const mkPresCs = () => {
    const texts = [
      // rows as Facebook renders them live in Czech / Slovak (2026-11-29)
      ['Právě aktivní', 'CCB Staff Chat', 'Judy: Guess what?', '·', '2 t'],
      ['Aktivní před 5 min', 'Cal', 'hej', '·', '3 h'],
      ['Teraz aktívne', 'Dee', 'cau', '·', '1 d.'],
      ['Eve', 'Právě aktivní by bylo hezké', '·', '2 h'],
      ['Iva', 'Aktivní před obědem, potom už ne', '·', '2h'],
      ['Aktivní před důchodem', 'poslední zpráva', '·', '3h'],
    ];
    const row = i => ({
      text: texts[i],
      querySelector: q => (q.includes('a[') ? { getAttribute: k => (k === 'href' ? '/t/' + (4000 + i) + '/' : null) } : null),
    });
    return {
      parentElement: null,
      scrollHeight: 300, clientHeight: 500, scrollTop: 0,
      querySelector: () => true,
      querySelectorAll: () => texts.map((_, i) => row(i)),
    };
  };
  const presCs = await run(mkPresCs(), 10);
  assert.strictEqual(presCs.chats.length, 6);
  // před/pred without a real time expression is text, not presence: the
  // preview stays the preview and the group title stays the name
  assert.strictEqual(presCs.chats[4].preview, 'Aktivní před obědem, potom už ne');
  assert.strictEqual(presCs.chats[5].name, 'Aktivní před důchodem');
  assert.strictEqual(presCs.chats[5].presence, '');
  assert.strictEqual(presCs.chats[0].presence, 'Právě aktivní');
  assert.strictEqual(presCs.chats[0].name, 'CCB Staff Chat', 'the status is never the name');
  assert.strictEqual(presCs.chats[1].presence, 'Aktivní před 5 min');
  assert.strictEqual(presCs.chats[2].presence, 'Teraz aktívne');
  // every live form per language, and lookalikes that must stay text
  const presOf = async chunks => (await run({ parentElement: null, scrollHeight: 300, clientHeight: 500, scrollTop: 0, querySelector: () => true,
    querySelectorAll: () => chunks.map((c, i) => ({ text: [c, 'N' + i, 'p', '·', '1h'], querySelector: q => (q.includes('a[') ? { getAttribute: k => (k === 'href' ? '/t/' + (5000 + i) + '/' : null) } : null) })) }, 50)).chats.map(c => c.presence);
  const live = ['Active now', 'Active 5m ago', 'Active 1w ago', 'Active 1y ago', 'En ligne', 'En ligne il y a 3 j', 'En ligne il y a 1 sem.', 'En ligne il y a 1 an',
    'Právě aktivní', 'Aktivní před 2 h', 'Aktivní před 1 t', 'Aktivní před 1r', 'Teraz aktívne', 'Aktívny/-a pred 5 min', 'Aktívny/-a pred 3 d.', 'Aktívny/-a pred 1 r.'];
  assert.deepStrictEqual(await presOf(live), live);
  assert.deepStrictEqual(await presOf(['Active nowhere', 'En ligne droite', 'Aktivní před obědem', 'Teraz aktívne deti']), ['', '', '', '']);
  assert.strictEqual(presCs.chats[3].presence, '', 'a preview merely starting with the word is not a status');
  assert.strictEqual(presCs.chats[3].name, 'Eve');
  // Facebook's current layout (live 2026-11-29): the grid itself does not
  // scroll, a div INSIDE it does. An upward-only scroller search found
  // nothing, so the scan read only the rows mounted at first (BlindFB #35:
  // 23 of 26 chats; 14 on a smaller window).
  const mkInner = total => {
    const inner = mk(total, false);
    const rows = inner.querySelectorAll;
    inner.querySelectorAll = () => [];
    return {
      parentElement: null, scrollHeight: 110, clientHeight: 110, scrollTop: 0,
      querySelector: () => true,
      querySelectorAll: s => (s === 'div' ? [inner] : rows()),
    };
  };
  const inner = await run(mkInner(26), 400);
  assert.strictEqual(inner.chats.length, 26, 'the scroll container inside the grid is scrolled');
  assert.strictEqual(inner.complete, true);
  console.log('js chats ok');
})().then(async () => {
  // pageLoading: Facebook's three in-flight markers, and only those
  const spinRoot = { querySelectorAll: s => (s.includes('progressbar') ? [LOADER] : []) };
  const busyRoot = { querySelectorAll: s => (s.includes('aria-busy') ? [LOADER] : []) };
  const calmRoot = { querySelectorAll: () => [] };
  // Facebook keeps a 0x0 progressbar mounted on finished pages (notifications):
  // counting it held every list read to its full time cap.
  const idleRoot = { querySelectorAll: () => [{ getBoundingClientRect: () => ({ width: 0, height: 0 }) }] };
  assert.strictEqual(F.pageLoading(spinRoot), true);
  assert.strictEqual(F.pageLoading(busyRoot), true);
  assert.strictEqual(F.pageLoading(calmRoot), false);
  assert.strictEqual(F.pageLoading(idleRoot), false);
  console.log('js pageLoading ok');

  // BlindFB #33: a history read must not call the first mounted window
  // the whole conversation when Messenger takes seconds to fetch the
  // next chunk. 40 messages, 27 mounted, the rest land ~2.5s after the
  // scroll first reaches the top (the old ~1s stability check returned 27).
  {
    const total = 40;
    let mounted = 27, top = 0, grown = null;
    const article = i => ({
      getAttribute: () => null,
      closest: () => article._self || null,
      getBoundingClientRect: () => ({ right: 100, left: 0, width: 100, height: 10 }),
      querySelector: s => (s.includes('data-message-id') ? { getAttribute: () => 'm' + i } : s.includes('aria-label') ? {} : null),
      querySelectorAll: s => (s.includes('aria-label') ? [{ getAttribute: () => 'At 4:05 PM, Alice: msg ' + i }] : []),
    });
    const mkArticle = i => { const a = article(i); a.closest = () => a; return a; };
    const log = {
      parentElement: null,
      clientHeight: 500,
      get scrollHeight() { return mounted * 100; },
      get scrollTop() { return top; },
      set scrollTop(v) {
        top = Math.max(0, Math.min(v, this.scrollHeight - 500));
        if (top === 0 && mounted < total && !grown)
          grown = setTimeout(() => { mounted = total; grown = null; }, 2500);
      },
      querySelectorAll: s => {
        if (s.includes('progressbar') || s.includes('aria-busy') || s.includes('loading-state')) return [];
        return Array.from({ length: mounted }, (_, k) => mkArticle(total - mounted + k));
      },
    };
    const F3 = { ...F };
    global.window = { __fb: F3 };
    global.document = { body: {}, documentElement: {}, querySelectorAll: () => [], querySelector: s => (s === '[role=log]' ? log : null) };
    global.getComputedStyle = () => ({ overflowY: 'auto', visibility: 'visible' });
    new Function(fs.readFileSync(path.join(__dirname, '../js/msg.js'), 'utf8')).call(global.window);
    const out = await F3.read(1000000);
    assert.strictEqual(out.msgs.length, total, 'slow history fetch is awaited, not cut at the first window');
    assert.strictEqual(out.complete, true);
    console.log('js read slow history ok');
    // BlindFB #35: the log's scroll container sits inside the log now. The
    // log itself does not scroll; the read must still reach older history.
    mounted = 27; top = 0;
    const scrolling = Object.getOwnPropertyDescriptors(log);
    const box = Object.defineProperties({}, { clientHeight: scrolling.clientHeight, scrollHeight: scrolling.scrollHeight, scrollTop: scrolling.scrollTop });
    const articles = log.querySelectorAll;
    const flat = { parentElement: null, clientHeight: 500, scrollHeight: 500, scrollTop: 0, querySelectorAll: s => (s === 'div' ? [box] : articles(s)) };
    global.document.querySelector = s => (s === '[role=log]' ? flat : null);
    const deep = await F3.read(1000000);
    assert.strictEqual(deep.msgs.length, total, 'history behind an inner scroller is read');
    console.log('js read inner scroller ok');
  }

  // BlindFB #35: the same history read on a slower account — the next
  // chunk lands ~6s after the scroll reaches the top, past the old 3.5s
  // no-growth window, which called 27 messages the whole conversation.
  {
    const total = 40;
    let mounted = 27, top = 0, grown = null;
    const article = i => ({
      getAttribute: () => null,
      closest: () => article._self || null,
      getBoundingClientRect: () => ({ right: 100, left: 0, width: 100, height: 10 }),
      querySelector: s => (s.includes('data-message-id') ? { getAttribute: () => 'm' + i } : s.includes('aria-label') ? {} : null),
      querySelectorAll: s => (s.includes('aria-label') ? [{ getAttribute: () => 'At 4:05 PM, Alice: msg ' + i }] : []),
    });
    const mkArticle = i => { const a = article(i); a.closest = () => a; return a; };
    const log = {
      parentElement: null,
      clientHeight: 500,
      get scrollHeight() { return mounted * 100; },
      get scrollTop() { return top; },
      set scrollTop(v) {
        top = Math.max(0, Math.min(v, this.scrollHeight - 500));
        if (top === 0 && mounted < total && !grown)
          grown = setTimeout(() => { mounted = total; grown = null; }, 6000);
      },
      querySelectorAll: s => {
        if (s.includes('progressbar') || s.includes('aria-busy') || s.includes('loading-state')) return [];
        return Array.from({ length: mounted }, (_, k) => mkArticle(total - mounted + k));
      },
    };
    const F3 = { ...F };
    global.window = { __fb: F3 };
    global.document = { body: {}, documentElement: {}, querySelectorAll: () => [], querySelector: s => (s === '[role=log]' ? log : null) };
    global.getComputedStyle = () => ({ overflowY: 'auto', visibility: 'visible' });
    new Function(fs.readFileSync(path.join(__dirname, '../js/msg.js'), 'utf8')).call(global.window);
    const out = await F3.read(1000000);
    assert.strictEqual(out.msgs.length, total, 'a history fetch landing past the old window is awaited');
    assert.strictEqual(out.complete, true);
    console.log('js read slower history ok');
  }

  // BlindFB #33: Czech Messenger names the delete item "Odstranit chat",
  // which the delete matcher missed (it only knew "Smazat") — deleteChat
  // reported "delete is not offered" while listing that very item.
  {
    let menuOpen = false;
    const items = ['Označit jako přečtené', 'Archivovat chat', 'Odstranit chat'].map(text => ({
      innerText: text, isConnected: true, getClientRects: () => [1],
    }));
    const row = {
      scrollIntoView: () => {},
      querySelector: s => (s.includes('a[') ? { getAttribute: () => '/t/123/' } : {}),
    };
    const grid = { parentElement: null, querySelectorAll: s => (s.includes('row') ? [row] : []) };
    const F4 = { ...F, press: () => { menuOpen = true; } };
    global.window = { __fb: F4 };
    global.document = {
      body: {}, documentElement: {},
      querySelectorAll: s => (s.includes('menuitem') ? (menuOpen ? items : []) : []),
      querySelector: s => (s === '[role=grid]' ? grid : null),
      dispatchEvent: () => {},
    };
    global.getComputedStyle = () => ({ overflowY: 'auto', visibility: 'visible' });
    new Function(fs.readFileSync(path.join(__dirname, '../js/msg.js'), 'utf8')).call(global.window);
    assert.deepStrictEqual(await F4.deleteChat('/t/123/', true), { dry: true }, 'Czech "Odstranit chat" must be offered as delete');
    console.log('js deleteChat Czech menu ok');
  }

  const opsSrc = fs.readFileSync(path.join(__dirname, '../js/ops.js'), 'utf8');
  const F2 = { ...F };
  global.window = { __fb: F2 };
  new Function(opsSrc).call(global.window);

  // places: the directory's city links (href shapes verified live
  // 2026-11-08) become rows; the directory root and other hubs do not
  assert.strictEqual(F2.placePath('https://www.facebook.com/places/Things-to-do-in-Toronto-Ontario/110941395597405/'), '/places/Things-to-do-in-Toronto-Ontario/110941395597405');
  assert.strictEqual(F2.placePath('/places/Things-to-do-in-St-Catharines/108098952555359'), '/places/Things-to-do-in-St-Catharines/108098952555359');
  assert.strictEqual(F2.placePath('https://www.facebook.com/places/'), null);
  assert.strictEqual(F2.placePath('https://www.facebook.com/events/123/'), null);
  console.log('js places ok');

  // gather() (via F.friends): pagination that lands 1.2 s after the
  // scroller reaches the bottom, with a progressbar up the whole time,
  // belongs in the result. The settled-bottom exit must not fire while
  // the page is loading, and neither may the stall tail.
  const mkList = (total, lazyDelay) => {
    let mounted = Math.min(total, 10), pending = null;
    const state = { loading: false };
    const anchor = (href, text) => ({ href, innerText: text, getAttribute: k => (k === 'href' ? href : null) });
    const docEl = { get scrollHeight() { return mounted * 100; } };
    const doc = {
      documentElement: docEl, body: {},
      querySelector: sel => {
        if (sel.includes('progressbar')) return state.loading ? {} : null;
        if (sel.includes('friends_mutual')) return anchor('https://www.facebook.com/friend0/friends_mutual', 'x');
        return null;
      },
      querySelectorAll: sel => {
        if (sel.includes('progressbar')) return state.loading ? [LOADER] : [];
        if (sel.includes('friends_mutual')) return Array.from({ length: mounted }, (_, i) => anchor('https://www.facebook.com/friend' + i + '/friends_mutual', '3 mutual friends'));
        if (sel.includes('a[href]')) return Array.from({ length: mounted }, (_, i) => anchor('https://www.facebook.com/friend' + i, 'Friend ' + i));
        return [];
      },
    };
    const win = { __fb: F2, scrollY: 0, innerHeight: 500 };
    win.scrollBy = (x, dy) => {
      win.scrollY = Math.min(win.scrollY + dy, Math.max(0, docEl.scrollHeight - 500));
      if (lazyDelay && win.scrollY + 500 >= docEl.scrollHeight - 2 && mounted < total && !pending) {
        state.loading = true;
        pending = setTimeout(() => { mounted = total; state.loading = false; pending = null; }, lazyDelay);
      }
    };
    return { doc, win };
  };
  const runFriends = async (total, lazyDelay) => {
    const { doc, win } = mkList(total, lazyDelay);
    global.document = doc; global.window = win; global.innerHeight = 500;
    const t0 = Date.now();
    const r = await F2.friends(400);
    return { rows: r.rows.length, elapsed: Date.now() - t0 };
  };
  const lazy = await runFriends(25, 1200);
  assert.strictEqual(lazy.rows, 25, 'delayed pagination was truncated: ' + JSON.stringify(lazy));
  const settled = await runFriends(10, 0);
  assert.strictEqual(settled.rows, 10);
  assert(settled.elapsed < 3000, 'a settled list should exit on the bottom test, not the stall tail: ' + settled.elapsed);
  console.log('js gather loading ok');

  // category scrapers (BlindFB #36): group videos/files/events + profile
  // photos/albums/reels read their tab grids into [name, url, info] rows.
  global.NodeFilter = { SHOW_TEXT: 4 };
  const catAnchor = (href, text, block) => ({
    href, innerText: text || '',
    getAttribute: k => (k === 'href' ? href : k === 'aria-label' ? null : null),
    querySelector: () => null,
    closest: () => block || null,
    parentElement: block || null,
  });
  const catDoc = (anchors, mainExtra) => {
    const docEl = { scrollHeight: 400 };
    const doc = {
      documentElement: docEl, body: {},
      createTreeWalker: root => {
        const nodes = ((root && root.__texts) || []).map(t => ({ nodeValue: t, parentElement: { closest: () => null } }));
        let i = 0; return { nextNode: () => nodes[i++] || null };
      },
      querySelector: sel => {
        if (sel.includes('progressbar')) return null;
        if (sel === '[role=main]') return mainExtra || {};
        for (const key of Object.keys(anchors)) if (sel.includes(key)) return anchors[key][0] || null;
        return null;
      },
      querySelectorAll: sel => {
        if (sel.includes('progressbar') || sel.includes('aria-busy') || sel.includes('loading-state')) return [];
        for (const key of Object.keys(anchors)) if (sel.includes(key)) return anchors[key];
        return [];
      },
    };
    const win = { __fb: F2, scrollY: 0, innerHeight: 500 };
    win.scrollBy = () => {};
    return { doc, win };
  };
  const runCat = async (anchors, fn, mainExtra) => {
    const { doc, win } = catDoc(anchors, mainExtra);
    global.document = doc; global.window = win; global.innerHeight = 500;
    return fn();
  };
  // group videos: title is the link text, uploader comes out of the URL,
  // a description-less video falls back to a numbered name
  const gv = await runCat({ '/videos/': [
    catAnchor('https://www.facebook.com/michael.wilmot.946/videos/1684366869888073/?idorvanity=1845964302314497', 'Who wants a full episode?'),
    catAnchor('https://www.facebook.com/april.s/videos/2390735365015320/?idorvanity=1845964302314497', 'Video with no available description'),
    catAnchor('https://www.facebook.com/michael.wilmot.946/videos/1684366869888073/?idorvanity=1845964302314497', 'Who wants a full episode?'),
  ] }, () => F2.groupVideos(10));
  assert.deepStrictEqual(gv.rows, [
    ['Who wants a full episode?', 'https://www.facebook.com/michael.wilmot.946/videos/1684366869888073/?idorvanity=1845964302314497', 'michael.wilmot.946'],
    ['Video 2', 'https://www.facebook.com/april.s/videos/2390735365015320/?idorvanity=1845964302314497', 'april.s'],
  ], 'group videos rows: ' + JSON.stringify(gv.rows));
  // group files: only filename-looking permalink links count; the rest of
  // the row (type, date, uploader) becomes the info
  const fileBlock = { __texts: ['2020-CHRISTMAS-FUN-PACK.pdf', 'PDF', 'December 22, 2022', 'April Southerland'] };
  const gf = await runCat({ '/permalink/': [
    catAnchor('https://www.facebook.com/groups/aiofanclub/permalink/3402470739997171/', '2020-CHRISTMAS-FUN-PACK.pdf', fileBlock),
    catAnchor('https://www.facebook.com/groups/aiofanclub/permalink/3402470739997172/', 'A pinned announcement'),
  ] }, () => F2.groupFiles(10));
  assert.strictEqual(gf.rows.length, 1, 'group files rows: ' + JSON.stringify(gf.rows));
  assert.strictEqual(gf.rows[0][0], '2020-CHRISTMAS-FUN-PACK.pdf');
  assert.match(gf.rows[0][2], /PDF/, 'file info carries the type');
  assert.match(gf.rows[0][2], /April Southerland/, 'file info carries the uploader');
  // group events: title from the card, date + creator as info, clean URL
  const evBlock = { __texts: ['Triple 10 Giveaway Livestream!!!', 'Sun, Nov 15', 'Created by Daniel Roth'] };
  const ge = await runCat({ '/events/': [
    catAnchor('https://www.facebook.com/events/4507193409549479/?acontext=%7B%7D', 'Triple 10 Giveaway Livestream!!!', evBlock),
  ] }, () => F2.groupEvents(10));
  assert.deepStrictEqual(ge.rows, [['Triple 10 Giveaway Livestream!!!', 'https://www.facebook.com/events/4507193409549479/', 'Sun, Nov 15 Created by Daniel Roth']], 'group events rows: ' + JSON.stringify(ge.rows));
  // group about: one row per h2 section, section text without the title
  const aboutBox = { __texts: ['About this group', 'Welcome to the fan club!'] };
  const aboutMain = { querySelector: sel => (sel === 'h2' ? {} : null), querySelectorAll: sel => (sel === 'h2' ? [{ innerText: 'About this group', parentElement: aboutBox }] : []) };
  const ga = await runCat({}, () => F2.groupAbout(), aboutMain);
  assert.deepStrictEqual(ga.rows, [['About this group', '', 'Welcome to the fan club!']], 'group about rows: ' + JSON.stringify(ga.rows));
  // profile photos: photo.php?fbid= links, generic tiles numbered
  const pp = await runCat({ 'fbid=': [
    catAnchor('https://www.facebook.com/photo.php?fbid=10153618179516199&set=t.539880583&type=3', ''),
    catAnchor('https://www.facebook.com/photo.php?fbid=10156150343230584&set=t.539880583&type=3', ''),
  ] }, () => F2.profilePhotos(10));
  assert.deepStrictEqual(pp.rows.map(r => r[0]), ['Photo 1', 'Photo 2'], 'profile photos rows: ' + JSON.stringify(pp.rows));
  // profile albums: set=a. tiles only, name + count split
  const albumEl = Object.assign(catAnchor('https://www.facebook.com/media/set/?set=a.123&type=3', ''), { __texts: ['Timeline Photos', '42 photos'] });
  const pa = await runCat({ 'set=a.': [albumEl] }, () => F2.profileAlbums(10));
  assert.deepStrictEqual(pa.rows, [['Timeline Photos', 'https://www.facebook.com/media/set/?set=a.123&type=3', '42 photos']], 'profile albums rows: ' + JSON.stringify(pa.rows));
  // profile reels: numbered names, view count as info
  const reelBlock = { __texts: ['22'] };
  const pr = await runCat({ '/reel/': [
    catAnchor('https://www.facebook.com/reel/305202260360378/?s=fb_shorts_profile', '', reelBlock),
  ] }, () => F2.profileReels(10));
  assert.deepStrictEqual(pr.rows, [['Reel 1', 'https://www.facebook.com/reel/305202260360378/', '22 views']], 'profile reels rows: ' + JSON.stringify(pr.rows));
  // group photos: the description column carries the label text the
  // name did not use, instead of being hard-coded empty
  const photoAnchor = (href, label, block) => ({
    href, innerText: '',
    getAttribute: k => (k === 'href' ? href : k === 'aria-label' ? (label || null) : null),
    querySelector: () => null,
    closest: () => block || null,
    parentElement: block || null,
  });
  const gp = await runCat({ '/photo/?fbid=': [
    photoAnchor('https://www.facebook.com/photo/?fbid=111&set=gm.9', 'Sunset over the bay', { __texts: ['Sunset over the bay', 'June 2024'] }),
    photoAnchor('https://www.facebook.com/photo/?fbid=112&set=gm.9', 'No photo description available.', null),
  ] }, () => F2.groupPhotos(10));
  assert.deepStrictEqual(gp.rows, [
    ['Sunset over the bay', 'https://www.facebook.com/photo/?fbid=111&set=gm.9', 'Sunset over the bay June 2024'],
    ['Photo 2', 'https://www.facebook.com/photo/?fbid=112&set=gm.9', ''],
  ], 'group photos rows: ' + JSON.stringify(gp.rows));
  // dedupe across gather rounds is by ID, not URL: after a scroll the
  // same item can come back under a different set= / idorvanity= URL and
  // must not be listed twice
  const dedupeCase = async (key, first, second, fn) => {
    const anchors = { [key]: first };
    const made = catDoc(anchors);
    let swapped = false;
    made.win.scrollBy = () => { if (!swapped) { swapped = true; anchors[key] = second; } };
    global.document = made.doc; global.window = made.win; global.innerHeight = 500;
    return fn();
  };
  const gpDup = await dedupeCase('/photo/?fbid=',
    [photoAnchor('https://www.facebook.com/photo/?fbid=222&set=a.1', 'Harbour', null)],
    [photoAnchor('https://www.facebook.com/photo/?fbid=222&set=a.2', 'Harbour', null)],
    () => F2.groupPhotos(10));
  assert.strictEqual(gpDup.rows.length, 1, 'group photos dedupe by fbid: ' + JSON.stringify(gpDup.rows));
  const gvDup = await dedupeCase('/videos/',
    [catAnchor('https://www.facebook.com/u.ser/videos/999/?idorvanity=111', 'Clip')],
    [catAnchor('https://www.facebook.com/u.ser/videos/999/?idorvanity=222', 'Clip')],
    () => F2.groupVideos(10));
  assert.strictEqual(gvDup.rows.length, 1, 'group videos dedupe by video id: ' + JSON.stringify(gvDup.rows));
  const ppDup = await dedupeCase('fbid=',
    [catAnchor('https://www.facebook.com/photo.php?fbid=333&set=t.1&type=3', '')],
    [catAnchor('https://www.facebook.com/photo.php?fbid=333&set=p.2&type=3', '')],
    () => F2.profilePhotos(10));
  assert.strictEqual(ppDup.rows.length, 1, 'profile photos dedupe by fbid: ' + JSON.stringify(ppDup.rows));
  const albumDup1 = Object.assign(catAnchor('https://www.facebook.com/media/set/?set=a.123&type=3', ''), { __texts: ['Timeline Photos', '42 photos'] });
  const albumDup2 = Object.assign(catAnchor('https://www.facebook.com/media/set/?set=a.123', ''), { __texts: ['Timeline Photos', '42 photos'] });
  const paDup = await dedupeCase('set=a.', [albumDup1], [albumDup2], () => F2.profileAlbums(10));
  assert.strictEqual(paDup.rows.length, 1, 'profile albums dedupe by album id: ' + JSON.stringify(paDup.rows));
  // group files: a file is known by its row metadata, not by its name's
  // extension — README, module.c, design.sketch and Budget.numbers count
  const gfExt = await runCat({ '/permalink/': [
    catAnchor('https://www.facebook.com/groups/g/permalink/1/', 'README', { __texts: ['README', 'Text', 'Jan 3, 2025', 'April'] }),
    catAnchor('https://www.facebook.com/groups/g/permalink/2/', 'module.c', { __texts: ['module.c', 'C source', 'Jan 3, 2025', 'April'] }),
    catAnchor('https://www.facebook.com/groups/g/permalink/3/', 'design.sketch', { __texts: ['design.sketch', 'Sketch', 'Jan 3, 2025', 'April'] }),
    catAnchor('https://www.facebook.com/groups/g/permalink/4/', 'Budget.numbers', { __texts: ['Budget.numbers', 'Numbers', 'Jan 3, 2025', 'April'] }),
  ] }, () => F2.groupFiles(10));
  assert.deepStrictEqual(gfExt.rows.map(r => r[0]), ['README', 'module.c', 'design.sketch', 'Budget.numbers'], 'group files names: ' + JSON.stringify(gfExt.rows));
  // group about: a section body counts however short it is
  const aboutShort = { querySelector: sel => (sel === 'h2' ? {} : null), querySelectorAll: sel => (sel === 'h2' ? [{ innerText: 'Privacy', parentElement: { __texts: ['Privacy', 'Public'] } }] : []) };
  const gaShort = await runCat({}, () => F2.groupAbout(), aboutShort);
  assert.deepStrictEqual(gaShort.rows, [['Privacy', '', 'Public']], 'group about short section: ' + JSON.stringify(gaShort.rows));
  // pokes: incoming rows carry their profile link and poke text; the
  // suggested rows are name-only. Poke finds a row by path or by name
  // and the click must change the row.
  const pokeLink = (href, name) => ({ href, innerText: name, getAttribute: k => (k === 'href' ? href : null) });
  const mkPokeRow = (text, link) => ({
    innerText: text,
    querySelector: sel => (sel.includes('a[href]') ? link : null),
    parentElement: { innerText: text + ' and a lot more page text around it that is not part of the row at all, really quite a lot of it, more and more' },
  });
  const inRow = mkPokeRow('Danielle Cools\npoked you 8 times in a row! March 21\nPoke back', pokeLink('https://www.facebook.com/danielle.foulds/', 'Danielle Cools'));
  const inBtn = { innerText: 'Poke back', parentElement: inRow, click: () => { inRow.innerText = 'Danielle Cools\nYou poked Danielle! March 21\nPoke'; } };
  inRow.querySelector = sel => (sel.includes('a[href]') ? pokeLink('https://www.facebook.com/danielle.foulds/', 'Danielle Cools') : null);
  const sgRow = mkPokeRow('Wendy Bracey\nPoke', null);
  const sgBtn = { innerText: 'Poke', parentElement: sgRow, click: () => { sgRow.innerText = 'Wendy Bracey\nPoked'; } };
  const pk = await runCat({ 'button': [inBtn, sgBtn] }, () => F2.pokes(10));
  assert.deepStrictEqual(pk.rows, [
    ['Danielle Cools', 'https://www.facebook.com/danielle.foulds/', 'poked you 8 times in a row! March 21', 'back'],
    ['Wendy Bracey', '', 'Suggested poke', 'poke'],
  ], 'pokes rows: ' + JSON.stringify(pk.rows));
  global.document.contains = () => true;
  const peek = await F2.pokePeek('https://www.facebook.com/danielle.foulds/');
  assert.strictEqual(peek.name, 'Danielle Cools', 'poke peek by path: ' + JSON.stringify(peek));
  assert.strictEqual(peek.via, 'Poke back');
  const peekSg = await F2.pokePeek('Wendy Bracey');
  assert.strictEqual(peekSg.via, 'Poke', 'poke peek by name: ' + JSON.stringify(peekSg));
  assert.strictEqual((await F2.pokePeek('Nobody Here')).err, 'no poke row for Nobody Here');
  const poked = await F2.poke('https://www.facebook.com/danielle.foulds/');
  assert.strictEqual(poked.poked, 'Danielle Cools', 'poke by path fragment: ' + JSON.stringify(poked));
  // profile.php rows: the id is part of the match — id=222's spec must
  // never land on id=111's row (Codex P1 on the pokes PR).
  const mkIdRow = (id, name) => {
    const link = { href: 'https://www.facebook.com/profile.php?id=' + id, innerText: name, getAttribute: k => (k === 'href' ? 'https://www.facebook.com/profile.php?id=' + id : null) };
    const row = { innerText: name + '\npoked you! May 4\nPoke back', querySelector: sel => (sel.includes('a[href]') ? link : null), parentElement: { innerText: 'page text '.repeat(40) } };
    const btn = { innerText: 'Poke back', parentElement: row, clicked: false, click: () => { btn.clicked = true; row.innerText = name + '\nYou poked ' + name + '! May 4\nPoke'; } };
    return { row, btn };
  };
  const idA = mkIdRow('111', 'First Person'), idB = mkIdRow('222', 'Second Person');
  await runCat({ 'button': [idA.btn, idB.btn] }, async () => {
    global.document.contains = () => true;
    const pkB = await F2.pokePeek('https://www.facebook.com/profile.php?id=222');
    assert.strictEqual(pkB.name, 'Second Person', 'peek id=222: ' + JSON.stringify(pkB));
    const pkA = await F2.poke('https://www.facebook.com/profile.php?id=111');
    assert.strictEqual(pkA.poked, 'First Person', 'poke id=111: ' + JSON.stringify(pkA));
    assert.ok(idA.btn.clicked && !idB.btn.clicked, 'only the id=111 button was clicked');
  });
  console.log('js pokes profile-id ok');
  // rows render after goto returns, and suggested rows mount late:
  // the search waits, then keeps looking while the page "scrolls".
  const lateRow = mkPokeRow('Late Friend\nPoke', null);
  const lateBtn = { innerText: 'Poke', parentElement: lateRow, click: () => { lateRow.innerText = 'Late Friend\nPoked'; } };
  const lateButtons = [];
  setTimeout(() => { lateButtons.push(lateBtn); }, 900);
  const lateHit = await runCat({ 'button': lateButtons }, async () => { global.document.contains = () => true; return F2.poke('Late Friend'); });
  assert.strictEqual(lateHit.poked, 'Late Friend', 'late-mounted poke: ' + JSON.stringify(lateHit));
  console.log('js pokes late rows ok');
  console.log('js pokes ok');
  console.log('js category scrapers ok');

  // searchFriends: the chip reports aria-pressed the moment it is tapped,
  // 1.2 s before the filtered results land. The read must wait for the
  // results themselves; F.search is stubbed to record whether the
  // stranger row was still on the page when the read started.
  let stranger = true, chipLoading = false, pressed = false;
  const chip = {
    innerText: 'Friends',
    getAttribute: k => (k === 'aria-pressed' ? (pressed ? 'true' : 'false') : null),
    click: () => { pressed = true; chipLoading = true; setTimeout(() => { stranger = false; chipLoading = false; }, 1200); },
  };
  const feedEl = { querySelector: () => null, querySelectorAll: () => [] };
  global.document = {
    querySelectorAll: sel => (sel.includes('[role=button]') ? [chip] : sel.includes('progressbar') && chipLoading ? [LOADER] : []),
    querySelector: sel => {
      if (sel.includes('progressbar')) return chipLoading ? {} : null;
      if (sel.includes('[data-stranger]')) return stranger ? {} : null;
      if (sel.includes('[role=feed]')) return feedEl;
      return null;
    },
  };
  global.window = { __fb: F2 };
  F2.search = async () => ({ rows: [], strangerAtRead: stranger });
  const t0 = Date.now();
  const sr = await F2.searchFriends(5);
  assert.strictEqual(sr.strangerAtRead, false, 'search read results before the friends filter applied');
  assert(Date.now() - t0 >= 1000, 'searchFriends returned before the delayed filter landed');
  console.log('js searchFriends ok');

  // atEnd: a pinned window is only the end when nothing is loading
  let feedLoading = false;
  global.document = {
    documentElement: { scrollHeight: 2000 }, body: { scrollHeight: 2000 },
    querySelector: sel => (sel.includes('progressbar') ? (feedLoading ? {} : null) : null),
    querySelectorAll: sel => (sel.includes('progressbar') && feedLoading ? [LOADER] : []),
  };
  global.window = { __fb: F, scrollY: 1500, innerHeight: 500 };
  new Function(fs.readFileSync(path.join(__dirname, '../js/feed.js'), 'utf8')).call(global.window);
  assert.deepStrictEqual(global.window.__fbFeed.atEnd(), { bottom: true, h: 2000, loading: false });
  feedLoading = true;
  assert.strictEqual(global.window.__fbFeed.atEnd().loading, true);
  console.log('js atEnd ok');

  // reelRoot: a reel page's current reel is the unit snapped to the middle
  // of the screen; the next reel's identical "More options" button must
  // never be picked. Off a reel page there is no reel root.
  {
    const bodyEl = { parentElement: null, querySelector: () => null, querySelectorAll: () => [] };
    const mkUnit = (top, bottom) => {
      const button = { getAttribute: k => (k === 'aria-label' ? 'More options' : null), querySelector: () => null, querySelectorAll: () => [] };
      const rail = { querySelector: () => null, querySelectorAll: () => [], parentElement: null };
      const unit = {
        querySelector: sel => (sel === 'video' ? {} : null),
        querySelectorAll: () => [button],
        parentElement: null,
        getBoundingClientRect: () => ({ top, bottom }),
      };
      button.parentElement = rail; rail.parentElement = unit;
      return { unit, button };
    };
    const A = mkUnit(-100, 900), B = mkUnit(900, 1900);
    const mainEl = { querySelector: () => ({}), querySelectorAll: () => [A.button, B.button], parentElement: bodyEl };
    A.unit.parentElement = mainEl; B.unit.parentElement = mainEl;
    global.document = {
      body: bodyEl,
      querySelectorAll: sel => (sel.includes('aria-haspopup') ? [A.button, B.button] : []),
      querySelector: () => null,
    };
    global.location = { pathname: '/reel/1174401988609147/', href: 'https://www.facebook.com/reel/1174401988609147/' };
    global.innerHeight = 800;
    global.window = { __fb: { ...F, visible: () => true } };
    new Function(fs.readFileSync(path.join(__dirname, '../js/feed.js'), 'utf8')).call(global.window);
    assert.strictEqual(global.window.__fbFeed.reelRoot(), A.unit, 'the centered reel unit wins');
    global.location = { pathname: '/watch/', href: 'https://www.facebook.com/watch/' };
    assert.strictEqual(global.window.__fbFeed.reelRoot(), null, 'no reel root off a reel page');
    global.location = { pathname: '/reel/1174401988609147/', href: 'https://www.facebook.com/reel/1174401988609147/' };
    global.document = { body: bodyEl, querySelectorAll: sel => (sel.includes('aria-haspopup') ? [B.button] : []), querySelector: () => null };
    assert.strictEqual(global.window.__fbFeed.reelRoot(), B.unit, 'a lone reel unit is used even off-centre');
    console.log('js reelRoot ok');
  }

  // feed step: a group post's author ref is the poster's profile path, not
  // the group link, and not the group name merged into the author name
  global.Node = { DOCUMENT_POSITION_FOLLOWING: 4 };
  const anchor = (href, position = 4) => ({ getAttribute: n => (n === 'href' ? href : null), compareDocumentPosition: () => position });
  const userAnchor = anchor('https://www.facebook.com/groups/123/user/456/');
  const profileEl = { innerText: 'Michal Suchy', querySelector: sel => (sel === 'a' ? userAnchor : null), closest: () => null };
  const msgEl = { querySelectorAll: () => [] };
  const card = {
    querySelector: sel => (sel.includes('profile_name') ? profileEl : sel.includes('story_message') ? msgEl : null),
    querySelectorAll: sel => (sel === 'a[href]'
      ? [anchor('https://www.facebook.com/groups/123'), userAnchor, anchor('https://www.facebook.com/groups/123/posts/999')]
      : sel.includes('profile_name') ? [profileEl] : []),
    getAttribute: () => null,
  };
  const F3 = { ...F, postCards: () => [card], postText: () => 'Hello group', vtext: () => ['Michal Suchy', 'Odyssey Group', '2h'], num: () => '0', visible: () => true };
  global.document = { createTreeWalker: () => ({ nextNode: () => null }), querySelectorAll: () => [], querySelector: () => null };
  global.NodeFilter = { SHOW_TEXT: 4 };
  global.window = { __fb: F3 };
  new Function(fs.readFileSync(path.join(__dirname, '../js/feed.js'), 'utf8')).call(global.window);
  const stepped = await global.window.__fbFeed.step();
  assert.strictEqual(stepped.length, 1);
  assert.strictEqual(stepped[0].author, 'Michal Suchy / Odyssey Group');
  assert.strictEqual(stepped[0].aref, '/profile.php?id=456');

  // a profile mentioned in the message is not the author: an unlinked author has no ref
  const mentionEl = { innerText: 'Michal Suchy', querySelector: () => null, closest: () => null };
  const mentionCard = {
    querySelector: sel => (sel.includes('profile_name') ? mentionEl : sel.includes('story_message') ? msgEl : null),
    querySelectorAll: sel => (sel === 'a[href]'
      ? [anchor('https://www.facebook.com/groups/123'), anchor('https://www.facebook.com/bob', 2)]
      : sel.includes('profile_name') ? [mentionEl] : []),
    getAttribute: () => null,
  };
  global.window = { __fb: { ...F3, postCards: () => [mentionCard] } };
  new Function(fs.readFileSync(path.join(__dirname, '../js/feed.js'), 'utf8')).call(global.window);
  assert.strictEqual((await global.window.__fbFeed.step())[0].aref, '');
  console.log('js feed author ref ok');

  // feed step: when neither the scrambled-span decode nor the visible
  // chunks carry a time, the timestamp link's own text is the time
  // (BlindFB issue #16: the details pane's Time line came out empty)
  const timeAnchor = {
    getAttribute: n => (n === 'href' ? 'https://www.facebook.com/alice/posts/999' : null),
    innerText: 'November 3 at 5:30 PM', focus() {}, blur() {}, compareDocumentPosition: () => 4,
  };
  const profileEl2 = { innerText: 'Alice', querySelector: () => null, closest: () => null };
  const card2 = {
    querySelector: sel => (sel.includes('profile_name') ? profileEl2 : sel.includes('story_message') ? msgEl : null),
    querySelectorAll: sel => (sel === 'a[href]' ? [timeAnchor] : sel.includes('profile_name') ? [profileEl2] : []),
    getAttribute: () => null,
  };
  const F4 = { ...F, postCards: () => [card2], postText: () => 'Hello world', vtext: () => ['Alice', 'Hello world'], num: () => '0', visible: () => true };
  global.window = { __fb: F4 };
  new Function(fs.readFileSync(path.join(__dirname, '../js/feed.js'), 'utf8')).call(global.window);
  const stepped2 = await global.window.__fbFeed.step();
  assert.strictEqual(stepped2.length, 1);
  assert.strictEqual(stepped2[0].time, 'November 3 at 5:30 PM');
  console.log('js feed time fallback ok');

  // feed step: a shared post's original author heads an unmarked linked
  // heading, and an ad's label is SVG text behind a chain of <use> references
  const use = id => ({ getAttribute: n => (n === 'href' ? '#' + id : null) });
  const svgAnchor = { ...timeAnchor, innerText: '⁠', querySelector: sel => (sel === 'svg use' ? use('S1') : null) };
  const sharedAnchor = { innerText: 'Tanya Warner', getAttribute: n => (n === 'href' ? 'https://www.facebook.com/tanya' : null), compareDocumentPosition: () => 4 };
  const heading = { querySelector: sel => (sel === 'a[href]' ? sharedAnchor : null), closest: () => null, compareDocumentPosition: () => 4 };
  const profileEl3 = { innerText: 'Brandon Bracey', querySelector: () => null, closest: () => null };
  const card3 = {
    querySelector: sel => (sel.includes('profile_name') ? profileEl3 : sel.includes('story_message') ? msgEl : null),
    querySelectorAll: sel => (sel === 'a[href]' ? [svgAnchor] : sel.includes('profile_name') ? [profileEl3] : sel === 'h2,h3,h4,h5,h6' ? [heading] : []),
    getAttribute: () => null,
  };
  global.document.getElementById = id => ({ S1: { tagName: 'svg', querySelector: () => use('S2') }, S2: { tagName: 'text', textContent: 'Ad', querySelector: () => null } })[id] || null;
  global.window = { __fb: { ...F4, postCards: () => [card3], vtext: () => ['Brandon Bracey', 'Hello world'] } };
  new Function(fs.readFileSync(path.join(__dirname, '../js/feed.js'), 'utf8')).call(global.window);
  const stepped3 = await global.window.__fbFeed.step();
  assert.strictEqual(stepped3[0].author, 'Brandon Bracey / Tanya Warner');
  assert.strictEqual(stepped3[0].time, 'Ad');
  assert.strictEqual(stepped3[0].ad, true);
  delete global.document.getElementById;
  console.log('js feed shared author and svg ad label ok');

  // focusComposer: a mounted-but-hidden dialog (closed Notifications panel) must not block; a shown one must
  const tb = { focus() { global.document.activeElement = tb; } };
  const dlg = { isConnected: true, rects: 0, getClientRects() { return { length: this.rects }; }, innerText: 'Notifications', querySelector: () => null, querySelectorAll: () => [] };
  global.getComputedStyle = () => ({ visibility: 'visible' });
  global.document = { querySelectorAll: s => (s === '[role=dialog]' ? [dlg] : []), querySelector: s => (s.includes('textbox') ? tb : s === '[role=dialog]' ? dlg : null) };
  const F5 = { ...F, sleep: async () => {}, waitFor: async fn => fn(), dismissRestore: async () => true };
  global.window = { __fb: F5 };
  new Function(fs.readFileSync(path.join(__dirname, '../js/msg.js'), 'utf8')).call(global.window);
  assert.strictEqual(await F5.focusComposer(), true);
  dlg.rects = 1;
  await assert.rejects(F5.focusComposer(), /dialog blocks input/);
  console.log('js focusComposer hidden dialog ok');

  // focusComposer: a dismissible prompt over the thread is closed, then the composer takes focus
  // (live 2026-12-05: sends died with "Messenger dialog blocks input" / "no composer")
  {
    let dismissed = false;
    const notNow = { isConnected: true, getClientRects: () => [{}], innerText: 'Not now', getAttribute: () => null,
      click() { dismissed = true; prompt.rects = 0; } };
    const prompt = { isConnected: true, rects: 1, getClientRects() { return { length: this.rects }; }, innerText: 'Get notified',
      getAttribute: () => null, contains: () => false,
      querySelector: () => null, querySelectorAll: s => (s.includes('button') ? [notNow] : []) };
    global.document = { activeElement: null, querySelectorAll: s => (s === '[role=dialog]' ? [prompt] : []),
      querySelector: s => (s.includes('textbox') ? tb : null) };
    assert.strictEqual(await F5.focusComposer(), true);
    assert.strictEqual(dismissed, true, 'the prompt was dismissed instead of blocking the send');
    console.log('js focusComposer dismisses prompt ok');
  }

  // focusComposer: a dialog with a field of its own is never auto-answered, and the error names it
  {
    let continued = false;
    const cont = { isConnected: true, getClientRects: () => [{}], innerText: 'Continue', getAttribute: () => null,
      click() { continued = true; } };
    const pinDlg = { isConnected: true, getClientRects: () => [{}], innerText: 'Enter your PIN to restore',
      getAttribute: n => (n === 'aria-label' ? 'Enter your PIN' : null), contains: () => false,
      querySelector: s => (s.includes('input') ? {} : null), querySelectorAll: s => (s.includes('button') ? [cont] : []) };
    global.document = { activeElement: null, querySelectorAll: s => (s === '[role=dialog]' ? [pinDlg] : []),
      querySelector: s => (s.includes('textbox') ? tb : null) };
    await assert.rejects(F5.focusComposer(), /dialog "Enter your PIN"/);
    assert.strictEqual(continued, false, 'a dialog with an input keeps its Continue unpressed');
    console.log('js focusComposer names a field dialog ok');
  }

  // focusComposer: the secured-chat notice shown as a modal gets its own Continue pressed
  {
    class El {}
    global.Element = El;
    class Btn extends El {
      constructor() { super(); this.isConnected = true; this.clicked = false; }
      getClientRects() { return [{}]; }
      getAttribute() { return null; }
      matches(s) { return s === '[role=button]'; }
      click() { this.clicked = true; notice.rects = 0; }
    }
    const contBtn = new Btn();
    const Notice = function Notice() {};
    const notice = { isConnected: true, rects: 1, getClientRects() { return { length: this.rects }; }, innerText: 'This chat is now secured',
      getAttribute: () => null, contains: e => e === contBtn,
      querySelector: () => null, querySelectorAll: () => [] };
    const fiber = { type: Notice, sibling: null, child: { stateNode: contBtn, sibling: null, child: null } };
    const mount = {}; mount['__reactContainer$test'] = { sibling: null, child: fiber };
    global.require = () => ({ modulesMap: { 'MWDefaultE2eeThreadBlockedComposer.react': { defaultExport: Notice } } });
    global.document = { activeElement: null,
      querySelectorAll: s => (s === '[role=dialog]' ? [notice] : s === '[id^=mount_]' ? [mount] : []),
      querySelector: s => (s.includes('textbox') ? tb : null) };
    assert.strictEqual(await F5.focusComposer(), true);
    assert.strictEqual(contBtn.clicked, true, 'the modal secured-chat Continue was pressed');
    delete global.require;
    delete global.Element;
    console.log('js focusComposer modal secured-chat notice ok');
  }

  // Regression (BlindFB #24): archiveChat/deleteChat/chatMembers live in the
  // unsend IIFE, which never destructured dismissRestore or scroller — every
  // archive/delete call threw "ReferenceError: dismissRestore is not defined"
  // and chatMembers would have thrown on scroller. They must reach F.* through
  // the shared object like the rest of that IIFE (F.scroller, F.dismissRestore).
  {
    const F6 = { ...F, sleep: async () => {}, waitFor: async fn => fn(), dismissRestore: async () => true };
    global.window = { __fb: F6 };
    global.document = { body: {}, querySelectorAll: () => [], querySelector: () => null, dispatchEvent: () => {} };
    new Function(fs.readFileSync(path.join(__dirname, '../js/msg.js'), 'utf8')).call(global.window);
    assert.strictEqual(await F6.archiveChat('/messages/t/1/', false), 'no chat list', 'archiveChat must not throw ReferenceError');
    assert.strictEqual(await F6.deleteChat('/messages/t/1/', false), 'no chat list', 'deleteChat must not throw ReferenceError');
    console.log('js archive/delete scope ok');
  }

  // Regression (BlindFB #24): an archived view with nothing in it mounts a
  // settled grid but never a row — chats() must report an empty list, not
  // the "no chat list" error.
  {
    const emptyGrid = { querySelector: () => null, querySelectorAll: () => [], parentElement: null };
    const F7 = { ...F, sleep: async () => {}, waitFor: async fn => fn(), dismissRestore: async () => true };
    global.window = { __fb: F7 };
    global.document = { body: {}, querySelectorAll: () => [], querySelector: s => (s === '[role=grid]' ? emptyGrid : null) };
    new Function(fs.readFileSync(path.join(__dirname, '../js/msg.js'), 'utf8')).call(global.window);
    const res = await F7.chats(20);
    assert.deepStrictEqual(res, { chats: [], complete: true }, 'empty settled grid is an empty list');
    console.log('js chats empty grid ok');
  }

  // Regression (BlindFB #24, second report): /messages/archived/ is retired —
  // it serves the "content isn't available" page, so navigating there can
  // only ever find "no chat list". openArchived must drive the inbox
  // settings menu instead and prove arrival by the pane heading.
  {
    const state = { menuOpen: false, view: 'inbox', settingsChecks: 0 };
    const settingsBtn = { getAttribute: s => (s === 'aria-label' ? 'Settings, help and more' : null), innerText: '' };
    const archivedItem = { innerText: 'Archived chats', getAttribute: () => null };
    const requestsItem = { innerText: 'Message requests', getAttribute: () => null };
    const F8 = {
      ...F, sleep: async () => {}, dismissRestore: async () => true,
      waitFor: async fn => {
        for (let i = 0; i < 3; i++) {
          const result = await fn();
          if (result) return result;
        }
        return null;
      },
      visible: () => true,
      press: el => {
        if (el === settingsBtn) state.menuOpen = !state.menuOpen;
        if (el === archivedItem) { state.view = 'archived'; state.menuOpen = false; }
      },
    };
    global.window = { __fb: F8 };
    global.document = {
      body: {},
      querySelector: () => null,
      querySelectorAll: s => {
        if (s === 'button,[role=button]') return ++state.settingsChecks > 1 ? [settingsBtn] : [];
        if (s === '[role=menuitem]') return state.menuOpen ? [requestsItem, archivedItem] : [];
        if (s === 'h1') return [{ innerText: state.view === 'archived' ? 'Archived chats' : 'Chats' }];
        return [];
      },
    };
    new Function(fs.readFileSync(path.join(__dirname, '../js/msg.js'), 'utf8')).call(global.window);
    assert.deepStrictEqual(await F8.openArchived(), { ok: true }, 'openArchived waits for the inbox settings menu to mount');
    assert.strictEqual(state.view, 'archived');
    // already there: no menu driving needed
    assert.deepStrictEqual(await F8.openArchived(), { ok: true }, 'openArchived is a no-op when the view is open');
    console.log('js openArchived ok');
  }

  // Regression (BlindFB #27): the archived pane's heading flips before its
  // rows do — the same grid still shows the inbox rows for a beat, and a scan
  // taken then returns the inbox as if it were the archived list.
  // openArchived must not report arrival until the row set has settled.
  {
    const state = { menuOpen: false, view: 'inbox', gridChecks: 0 };
    const settingsBtn = { getAttribute: s => (s === 'aria-label' ? 'Settings, help and more' : null), innerText: '' };
    const archivedItem = { innerText: 'Archived chats', getAttribute: () => null };
    const anchor = href => ({ getAttribute: s => (s === 'href' ? href : null) });
    const grid = {
      getAttribute: s => (s === 'aria-label' ? (state.view === 'archived' ? 'Archived chats' : 'Chats') : null),
      querySelectorAll: s => {
        if (s !== '[role=row] a[href*="/t/"]') return [];
        // the rows lag the heading: the first checks still see inbox rows
        const hrefs = state.gridChecks >= 6 ? ['/t/901/', '/t/902/'] : ['/t/101/', '/t/102/'];
        return hrefs.map(anchor);
      },
    };
    const F10 = {
      ...F, sleep: async () => {}, dismissRestore: async () => true,
      waitFor: async fn => {
        for (let i = 0; i < 3; i++) {
          const result = await fn();
          if (result) return result;
        }
        return null;
      },
      visible: () => true,
      press: el => {
        if (el === settingsBtn) state.menuOpen = !state.menuOpen;
        if (el === archivedItem) { state.view = 'archived'; state.menuOpen = false; }
      },
    };
    global.window = { __fb: F10 };
    global.document = {
      body: {},
      querySelector: s => {
        if (s === '[role=grid]') { state.gridChecks++; return grid; }
        return null;
      },
      querySelectorAll: s => {
        if (s === 'button,[role=button]') return [settingsBtn];
        if (s === '[role=menuitem]') return state.menuOpen ? [archivedItem] : [];
        if (s === 'h1') return [{ innerText: state.view === 'archived' ? 'Archived chats' : 'Chats' }];
        return [];
      },
    };
    new Function(fs.readFileSync(path.join(__dirname, '../js/msg.js'), 'utf8')).call(global.window);
    assert.deepStrictEqual(await F10.openArchived(), { ok: true }, 'openArchived waits out the row lag');
    assert.ok(state.gridChecks >= 8, `openArchived returned before the rows settled (${state.gridChecks} grid checks)`);
    assert.strictEqual(F10.archivedArrived(), true, 'archivedArrived proves the pane after arrival');
    console.log('js openArchived row lag ok');
  }

  // Same regression: a settings menu without an Archived entry must fail
  // with the menu contents in the error, not a bare "no chat list".
  {
    const settingsBtn = { getAttribute: s => (s === 'aria-label' ? 'Settings, help and more' : null), innerText: '' };
    const requestsItem = { innerText: 'Message requests', getAttribute: () => null };
    let open = false;
    const F9 = {
      ...F, sleep: async () => {}, waitFor: async fn => fn(), dismissRestore: async () => true,
      visible: () => true,
      press: el => { if (el === settingsBtn) open = !open; },
    };
    global.window = { __fb: F9 };
    global.document = {
      body: {},
      querySelector: () => null,
      querySelectorAll: s => {
        if (s === 'button,[role=button]') return [settingsBtn];
        if (s === '[role=menuitem]') return open ? [requestsItem] : [];
        if (s === 'h1') return [{ innerText: 'Chats' }];
        return [];
      },
    };
    new Function(fs.readFileSync(path.join(__dirname, '../js/msg.js'), 'utf8')).call(global.window);
    const res = await F9.openArchived();
    assert.match(res.err, /no Archived chats entry/, 'missing entry is reported');
    assert.match(res.err, /Message requests/, 'error lists what the menu offered');
    console.log('js openArchived missing-entry ok');
  }

  // Regression (BlindFB #30): the inbox rows can sit unchanged under the
  // flipped archived heading for many polls — longer than the old
  // stability window — before Facebook swaps them. A stable signature is
  // not arrival: openArchived must keep waiting while the row set still
  // equals the inbox rows captured before the view was opened.
  {
    const state = { menuOpen: false, view: 'inbox', gridChecks: 0 };
    const settingsBtn = { getAttribute: s => (s === 'aria-label' ? 'Settings, help and more' : null), innerText: '' };
    const archivedItem = { innerText: 'Archived chats', getAttribute: () => null };
    const anchor = href => ({ getAttribute: s => (s === 'href' ? href : null) });
    const grid = {
      getAttribute: s => (s === 'aria-label' ? (state.view === 'archived' ? 'Archived chats' : 'Chats') : null),
      querySelectorAll: s => {
        if (s !== '[role=row] a[href*="/t/"]') return [];
        const hrefs = state.gridChecks >= 30 ? ['/t/901/', '/t/902/'] : ['/t/101/', '/t/102/'];
        return hrefs.map(anchor);
      },
    };
    const F11 = {
      ...F, sleep: async () => {}, dismissRestore: async () => true,
      waitFor: async fn => {
        for (let i = 0; i < 3; i++) {
          const result = await fn();
          if (result) return result;
        }
        return null;
      },
      visible: () => true,
      press: el => {
        if (el === settingsBtn) state.menuOpen = !state.menuOpen;
        if (el === archivedItem) { state.view = 'archived'; state.menuOpen = false; }
      },
    };
    global.window = { __fb: F11 };
    global.document = {
      body: {},
      querySelector: s => {
        if (s === '[role=grid]') { state.gridChecks++; return grid; }
        return null;
      },
      querySelectorAll: s => {
        if (s === 'button,[role=button]') return [settingsBtn];
        if (s === '[role=menuitem]') return state.menuOpen ? [archivedItem] : [];
        if (s === 'h1') return [{ innerText: state.view === 'archived' ? 'Archived chats' : 'Chats' }];
        return [];
      },
    };
    new Function(fs.readFileSync(path.join(__dirname, '../js/msg.js'), 'utf8')).call(global.window);
    assert.deepStrictEqual(await F11.openArchived(), { ok: true }, 'openArchived waits out a long inbox-row lag');
    assert.ok(state.gridChecks >= 30, `openArchived returned on the inbox rows (${state.gridChecks} grid checks)`);
    console.log('js openArchived long row lag ok');
  }

  // Regression (BlindFB #30, third report): the page can keep BOTH grids
  // mounted — the inbox grid stays in the document, first in order, while
  // the archived view's grid mounts beside it. Every first-grid lookup
  // then reads the inbox forever: the row-replacement wait can never pass
  // and a scan returns the inbox. The archived grid must be found by its
  // own label, and an archived scan must read that grid only.
  {
    const state = { menuOpen: false, view: 'inbox' };
    const settingsBtn = { getAttribute: s => (s === 'aria-label' ? 'Settings, help and more' : null), innerText: '' };
    const archivedItem = { innerText: 'Archived chats', getAttribute: () => null };
    const anchor = href => ({ getAttribute: s => (s === 'href' ? href : null) });
    const gridWith = (label, hrefs) => ({
      getAttribute: s => (s === 'aria-label' ? label : null),
      querySelector: s => (s.includes('a[') ? anchor(hrefs[0]) : null),
      querySelectorAll: s => (s === '[role=row] a[href*="/t/"]' ? hrefs.map(anchor) : []),
    });
    const inboxGrid = gridWith('Chats', ['/t/101/', '/t/102/']);
    const archivedGridEl = gridWith('Archived chats', ['/t/901/']);
    const F13 = {
      ...F, sleep: async () => {}, dismissRestore: async () => true,
      waitFor: async fn => {
        for (let i = 0; i < 3; i++) {
          const result = await fn();
          if (result) return result;
        }
        return null;
      },
      visible: () => true,
      press: el => {
        if (el === settingsBtn) state.menuOpen = !state.menuOpen;
        if (el === archivedItem) { state.view = 'archived'; state.menuOpen = false; }
      },
    };
    global.window = { __fb: F13 };
    global.document = {
      body: {},
      // document order is the trap: the inbox grid stays first throughout
      querySelector: s => (s === '[role=grid]' ? inboxGrid : null),
      querySelectorAll: s => {
        if (s === '[role=grid]') return state.view === 'archived' ? [inboxGrid, archivedGridEl] : [inboxGrid];
        if (s === 'button,[role=button]') return [settingsBtn];
        if (s === '[role=menuitem]') return state.menuOpen ? [archivedItem] : [];
        if (s === 'h1') return [{ innerText: state.view === 'archived' ? 'Archived chats' : 'Chats' }];
        return [];
      },
    };
    new Function(fs.readFileSync(path.join(__dirname, '../js/msg.js'), 'utf8')).call(global.window);
    assert.deepStrictEqual(await F13.openArchived(), { ok: true }, 'openArchived finds the archived grid beside the mounted inbox grid');
    assert.strictEqual(F13.archivedGrid(), archivedGridEl, 'the archived grid is identified by its label, not document order');
    assert.strictEqual(F13.archivedArrived(), true, 'archivedArrived proves the pane with both grids mounted');
    console.log('js openArchived two grids ok');
  }

  // Same regression, the scan itself: chats(n, true) reads the archived
  // grid; chats(n) still reads the first (inbox) grid.
  {
    const row = (name, href) => ({
      text: [name, 'hi', '·', '1h'],
      querySelector: q => (q.includes('a[') ? { getAttribute: k => (k === 'href' ? href : null) } : null),
    });
    const gridWith = (label, rows) => ({
      parentElement: null,
      getAttribute: s => (s === 'aria-label' ? label : null),
      scrollHeight: 100, clientHeight: 500, scrollTop: 0,
      querySelector: () => true,
      querySelectorAll: s => (s === '[role=row]' ? rows : []),
    });
    const inboxGrid = gridWith('Chats', [row('Inbox pal', '/t/101/')]);
    const archivedGridEl = gridWith('Archived chats', [row('Archived pal', '/t/901/')]);
    const F14 = { ...F, vtext: r => r.text, sleep: async () => {}, dismissRestore: async () => true };
    global.window = { __fb: F14 };
    global.document = {
      body: {}, documentElement: {},
      querySelector: s => (s === '[role=grid]' ? inboxGrid : null),
      querySelectorAll: s => (s === '[role=grid]' ? [inboxGrid, archivedGridEl] : []),
    };
    global.getComputedStyle = () => ({ overflowY: 'auto', fontWeight: '400' });
    new Function(fs.readFileSync(path.join(__dirname, '../js/msg.js'), 'utf8')).call(global.window);
    const archived = await F14.chats(10, true);
    assert.deepStrictEqual(archived.chats.map(c => c.href), ['/t/901/'], 'an archived scan returns the archived grid rows only');
    const inbox = await F14.chats(10);
    assert.deepStrictEqual(inbox.chats.map(c => c.href), ['/t/101/'], 'an inbox scan still reads the first grid');
    console.log('js chats archived grid ok');
  }

  // Regression (BlindFB #31): the archived view can be the ONLY grid on
  // the page while its grid carries no archived label (the pane's heading
  // carries the name instead, which is how openArchived proved arrival
  // and settled). openArchived's settle accepts that single grid, so the
  // scan must too — a pick that insists on a labelled grid can only ever
  // answer "no chat list" on such a page.
  {
    const row = (name, href) => ({
      text: [name, 'hi', '·', '1h'],
      querySelector: q => (q.includes('a[') ? { getAttribute: k => (k === 'href' ? href : null) } : null),
    });
    const gridWith = (label, rows) => ({
      parentElement: null,
      getAttribute: s => (s === 'aria-label' ? label : null),
      scrollHeight: 100, clientHeight: 500, scrollTop: 0,
      querySelector: () => true,
      querySelectorAll: s => (s === '[role=row]' ? rows : []),
    });
    const onlyGrid = gridWith(null, [row('Archived pal', '/t/901/')]);
    const F15 = { ...F, vtext: r => r.text, sleep: async () => {}, dismissRestore: async () => true };
    global.window = { __fb: F15 };
    global.document = {
      body: {}, documentElement: {},
      querySelector: s => (s === '[role=grid]' ? onlyGrid : null),
      querySelectorAll: s => (s === '[role=grid]' ? [onlyGrid] : []),
    };
    global.getComputedStyle = () => ({ overflowY: 'auto', fontWeight: '400' });
    new Function(fs.readFileSync(path.join(__dirname, '../js/msg.js'), 'utf8')).call(global.window);
    const archived = await F15.chats(10, true);
    assert.deepStrictEqual(archived.chats.map(c => c.href), ['/t/901/'], 'an archived scan reads the only grid even when it is unlabelled');
    console.log('js chats archived single unlabelled grid ok');
  }

  // Regression (BlindFB #30): Facebook can accept the PIN and still fail
  // the restore itself — "Messenger could not restore your history."
  // pinDone must surface that as a restore failure, never as success or
  // as a wrong PIN.
  {
    const errText = 'Messenger could not restore your history. Check the PIN, or restore history in Messenger and retry.';
    const input = { type: 'text', value: '123456' };
    const dialog = {
      innerText: 'Enter your PIN ' + errText,
      querySelector: s => (s.includes('input') ? input : null),
      querySelectorAll: s => {
        if (s === '[aria-label]') return [];
        if (s.includes('input')) return [input];
        if (s.includes('[role=alert]')) return [{ innerText: errText }];
        return [];
      },
    };
    const F12 = { ...F, sleep: async () => {}, dismissRestore: async () => true };
    global.window = { __fb: F12 };
    global.document = {
      body: {},
      querySelector: () => null,
      querySelectorAll: s => (s.includes('[role=dialog]') ? [dialog] : []),
    };
    new Function(fs.readFileSync(path.join(__dirname, '../js/msg.js'), 'utf8')).call(global.window);
    const res = await F12.pinDone(5000);
    assert.strictEqual(typeof res, 'string', 'pinDone must not report success on a failed restore');
    assert.match(res, /could not restore your chat history/i);
    assert.match(res, /Messenger app first/);
    console.log('js pinDone restore failure ok');
  }
  // the same words as CHAT CONTENT must not read as a restore failure:
  // the main area holds a conversation grid whose preview says them.
  // And the full-page form (main showing the failure instead of any
  // conversation) must still be named (Codex review, facebook-cli PR #85).
  {
    const runMain = async main => {
      const F13 = { ...F, sleep: async () => {}, dismissRestore: async () => true };
      global.window = { __fb: F13 };
      global.document = {
        body: {},
        querySelector: s => (s.includes('[role=main]') ? main : null),
        querySelectorAll: s => (s.includes('[role=main]') ? [main] : []),
      };
      new Function(fs.readFileSync(path.join(__dirname, '../js/msg.js'), 'utf8')).call(global.window);
      return F13.pinDone(5000);
    };
    const chatMain = {
      innerText: 'Chats Alice I could not restore a deleted photo 1h',
      querySelector: s => (s.includes('[role=grid]') || s.includes('[role=log]') ? {} : null),
      querySelectorAll: () => [],
    };
    assert.strictEqual(await runMain(chatMain), true, 'chat content mentioning restore is not a restore failure');
    const pageMain = {
      innerText: 'Messenger could not restore your history. Check the PIN, or restore history in Messenger and retry.',
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const res2 = await runMain(pageMain);
    assert.strictEqual(typeof res2, 'string', 'the full-page failure form is still named');
    assert.match(res2, /could not restore your chat history/i);
    console.log('js pinDone restore scope ok');
  }

}).catch(e => { console.error(e); process.exit(1); });



// events: hidden links never count toward n, a labelled action link is no detail, a name split across spans stays whole,
// a second link's first line is a detail, and details that render later are merged in
(async () => {
  const vm = require('vm');
  const link = (href, lines, hidden = false) => ({ href, lines, hidden,
    getAttribute: k => (k === 'href' ? href : null),
    get innerText() { return this.lines.join('\n'); },
    getClientRects() { return this.hidden ? [] : [{}]; } });
  const anchors = [
    link('/events/999/', ['Hidden Item'], true),
    link('/events/111/', ['City Library']),
    Object.assign(link('/events/111/', ['View']), { getAttribute: k => (k === 'href' ? '/events/111/' : k === 'aria-label' ? 'View' : null) }),
    link('/events/222/', ['Jazz Night']),
  ];
  let pass = 0;
  const scroll = () => {
    pass++;
    if (pass === 1) anchors.push(link('/events/222/', ['Sat, Nov 14', 'Town Hall']));
    if (pass === 2) anchors[1].lines.push('Library · 1K followers');
  };
  const doc = { querySelector: () => anchors[0], querySelectorAll: sel => (sel.includes('a[href]') ? anchors : []), documentElement: { scrollHeight: 800 } };
  const ctx = vm.createContext({ window: { scrollBy: scroll }, document: doc, location: { href: 'https://www.facebook.com/' }, URL, setTimeout, Date, innerHeight: 800,
    getComputedStyle: () => ({ visibility: 'visible', display: 'block' }) });
  vm.runInContext(src, ctx);
  const G = ctx.window.__fb;
  Object.assign(G, { sleep: async () => {}, waitFor: async f => f() });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/ops.js'), 'utf8'), ctx);
  const one = JSON.parse(JSON.stringify((await G.events(1)).rows));
  assert.strictEqual(one[0][0], 'City Library', 'a hidden link must not fill -n 1: ' + JSON.stringify(one));
  const rows = JSON.parse(JSON.stringify((await G.events(10)).rows));
  assert.deepStrictEqual(rows.map(r => r[0]), ['City Library', 'Jazz Night']);
  assert.strictEqual(rows[0][2], 'Library · 1K followers', 'later details merge in');
  assert.strictEqual(rows[1][2], 'Sat, Nov 14 · Town Hall', 'a second link keeps its first line');
  console.log('js events hub ok');
})().catch(e => { console.error(e); process.exit(1); });

// groups: hidden links never count toward n, a labelled action link is no detail, a name split across spans stays whole,
// a second link's first line is a detail, and details that render later are merged in
(async () => {
  const vm = require('vm');
  const link = (href, lines, hidden = false) => ({ href, lines, hidden,
    getAttribute: k => (k === 'href' ? href : null),
    get innerText() { return this.lines.join('\n'); },
    getClientRects() { return this.hidden ? [] : [{}]; } });
  const anchors = [
    link('/groups/999', ['Hidden Item'], true),
    link('/groups/111', ['City Library']),
    Object.assign(link('/groups/111', ['View']), { getAttribute: k => (k === 'href' ? '/groups/111' : k === 'aria-label' ? 'View' : null) }),
    link('/groups/222', ['Jazz Night']),
  ];
  let pass = 0;
  const scroll = () => {
    pass++;
    if (pass === 1) anchors.push(link('/groups/222', ['Sat, Nov 14', 'Town Hall']));
    if (pass === 2) anchors[1].lines.push('Library · 1K followers');
  };
  const doc = { querySelector: () => anchors[0], querySelectorAll: sel => (sel.includes('a[href]') ? anchors : []), documentElement: { scrollHeight: 800 } };
  const ctx = vm.createContext({ window: { scrollBy: scroll }, document: doc, location: { href: 'https://www.facebook.com/' }, URL, setTimeout, Date, innerHeight: 800,
    getComputedStyle: () => ({ visibility: 'visible', display: 'block' }) });
  vm.runInContext(src, ctx);
  const G = ctx.window.__fb;
  Object.assign(G, { sleep: async () => {}, waitFor: async f => f() });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/ops.js'), 'utf8'), ctx);
  const one = JSON.parse(JSON.stringify((await G.groups(1)).rows));
  assert.strictEqual(one[0][0], 'City Library', 'a hidden link must not fill -n 1: ' + JSON.stringify(one));
  const rows = JSON.parse(JSON.stringify((await G.groups(10)).rows));
  assert.deepStrictEqual(rows.map(r => r[0]), ['City Library', 'Jazz Night']);
  assert.strictEqual(rows[0][2], 'Library · 1K followers', 'later details merge in');
  assert.strictEqual(rows[1][2], 'Sat, Nov 14 · Town Hall', 'a second link keeps its first line');
  console.log('js groups hub ok');
})().catch(e => { console.error(e); process.exit(1); });

// Group creation only reports created once Facebook lands on the group's own
// page; filling the form must never count as created.
(async () => {
  const vm = require('vm');
  function el(tag, text, extra = {}) {
    const e = { tagName: tag.toUpperCase(), children: [], innerText: text || '', _attrs: {}, _click: null,
      getAttribute: k => e._attrs[k] ?? null, setAttribute: (k, v) => { e._attrs[k] = v; },
      dispatchEvent: () => {}, click: () => { e._click && e._click(); }, querySelectorAll: () => [] };
    Object.assign(e, extra);
    return e;
  }
  function span(text) { const s = el('span', text); s.innerText = text; s.children = []; return s; }
  function row(text, fn) { const r = el('div', text); r.children = [span(text)]; r.innerText = text; r._click = fn; return r; }
  class Input {}
  Object.defineProperty(Input.prototype, 'value', { get() { return this._v || ''; }, set(v) { this._v = v; } });

  function build(startPath = '/groups/create/') {
    const field = el('input'); field.type = 'text'; field._v = '';
    let privacyClicks = 0, optionClicks = [], createdName = null, pathname = startPath;
    const mainEl = el('main');
    const createBtn = el('div', 'Create'); createBtn._attrs.role = 'button';
    createBtn._click = () => { createdName = field._v; pathname = '/groups/9001'; };
    mainEl.querySelectorAll = () => [createBtn];
    const privacyEl = el('label', 'Choose privacy'); privacyEl._attrs.role = 'combobox'; privacyEl._attrs['aria-labelledby'] = 'gc1';
    const lab = el('div', 'Choose privacy'); lab._attrs.id = 'gc1';
    let menu = [], sub = [];
    privacyEl._click = () => { privacyClicks++; menu = []; sub = [];
      menu = [row('Public', () => { optionClicks.push('Public'); }),
              row('Private', () => { optionClicks.push('Private'); sub = [row('Visible', () => { optionClicks.push('Visible'); }), row('Hidden', () => { optionClicks.push('Hidden'); })]; })];
    };
    const doc = { querySelectorAll: sel => sel.includes('combobox') ? [privacyEl] : sel.includes('input[type=text]') ? [field] : [...menu, ...sub],
      querySelector: sel => (sel === '[role=main]' ? mainEl : null),
      getElementById: id => (id === 'gc1' ? lab : null) };
    const G = { pageLoading: () => false, clean: s => String(s || '').trim(), visible: () => true,
      sleep: async () => {}, waitFor: async f => f() || null, trunc: s => s };
    const location = { get pathname() { return pathname; } };
    const ctx = vm.createContext({ window: { __fb: G }, document: doc, location, HTMLInputElement: Input, HTMLTextAreaElement: Input, Event: class { constructor(t, o) { Object.assign(this, { type: t }, o); } } });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/act.js'), 'utf8'), ctx);
    return { G, field, state: () => ({ createdName, pathname, privacyClicks, optionClicks }) };
  }

  { // private + hidden: Hidden is picked one step under Private, dry run creates nothing
    const { G, state } = build();
    const r = await G.groupCreate('My group', 'private', true, true);
    assert.strictEqual(r, 'form-filled');
    assert.deepStrictEqual(state().optionClicks, ['Private', 'Visible', 'Hidden'], 'hidden needs Visible first: ' + JSON.stringify(state()));
  }
  { // private + visible real run lands on the group home URL
    const { G, state } = build();
    const r = await G.groupCreate('My group', 'private', false, false);
    assert.strictEqual(r, 'created\thttps://www.facebook.com/groups/9001');
    assert.deepStrictEqual(state().optionClicks, ['Private', 'Visible']);
    assert.strictEqual(state().createdName, 'My group');
  }
  { // public real run
    const { G, state } = build();
    const r = await G.groupCreate('Pub group', 'public', false, false);
    assert.strictEqual(r, 'created\thttps://www.facebook.com/groups/9001');
    assert.deepStrictEqual(state().optionClicks, ['Public']);
  }
  { // wrong page: nothing happens
    const { G, state } = build('/groups/feed');
    const r = await G.groupCreate('X', 'public', false, true);
    assert.match(r, /not on the create form/);
    assert.strictEqual(state().privacyClicks, 0);
  }
  console.log('js groupCreate ok');
})().catch(e => { console.error(e); process.exit(1); });

// Group invitations: exact-one matching, running selection count, dry-run
// cancel, and nothing sent when a name is missing or duplicated.
(async () => {
  const vm = require('vm');
  function el(tag, text, extra = {}) {
    const e = { tagName: tag.toUpperCase(), children: [], innerText: text || '', _attrs: {}, _click: null,
      getAttribute: k => e._attrs[k] ?? null, setAttribute: (k, v) => { e._attrs[k] = v; },
      dispatchEvent: () => {}, click: () => { e._click && e._click(); }, querySelectorAll: () => [] };
    Object.assign(e, extra);
    return e;
  }
  function span(text, fn) { const s = el('span', text); s.innerText = text; s.children = []; s._click = fn; return s; }
  function row(text, fn) { const r = el('div', text); r.children = [span(text, fn)]; r.innerText = text; r._click = fn; return r; }
  class Input {}
  Object.defineProperty(Input.prototype, 'value', { get() { return this._v || ''; }, set(v) { this._v = v; } });

  function build(adminView = false) {
    let sent = null, cancelled = 0, picked = 0, dialogOpen = false;
    const joinedBtn = el('div', 'Joined'); joinedBtn._attrs.role = 'button';
    const mainEl = el('main');
    const inviteBtn = el('div', 'Invite'); inviteBtn._attrs.role = 'button';
    let results = [];
    const search = el('input'); search.type = 'text'; search._v = '';
    const dlg = el('div', '');
    const paintCount = () => { dlg._countText = `${picked} friend${picked === 1 ? '' : 's'} selected`; };
    paintCount();
    dlg.querySelector = sel => (sel === 'input[type=text]' ? search : null);
    dlg.querySelectorAll = sel => (sel.includes('role=button') ? [cancelBtn, sendBtn] : [...results, ...results.map(r => r.children[0])]);
    Object.defineProperty(dlg, 'innerText', { get: () => dlg._countText });
    const cancelBtn = el('div', 'Cancel'); cancelBtn._attrs.role = 'button';
    cancelBtn._click = () => { cancelled++; dialogOpen = false; };
    const sendBtn = el('div', 'Send invites'); sendBtn._attrs.role = 'button';
    sendBtn._click = () => { sent = picked; dialogOpen = false; };
    inviteBtn._click = () => { dialogOpen = true; };
    mainEl.querySelectorAll = () => adminView ? [inviteBtn] : [joinedBtn, inviteBtn];
    const FRIENDS = ['Alice Friend', 'Bob Friend', 'Tanya Warner', 'Tanya Warner'];
    const show = q => { results = FRIENDS.filter(f => !q || f === q).map(f => row(f, () => { picked++; paintCount(); })); };
    show(null);
    // setVal triggers input event? no; groupInvite calls setVal twice (clear, name) then reads results
    search._oninput = () => show(search._v);
    const doc = { querySelectorAll: sel => (sel === '[role=dialog]' ? (dialogOpen ? [dlg] : []) : mainEl.querySelectorAll()),
      querySelector: sel => (sel === '[role=main]' ? mainEl : sel === '[role=dialog]' ? [] : null), getElementById: () => null };
    const G = { pageLoading: () => false, clean: s => String(s || '').trim(), visible: () => true,
      sleep: async () => {}, waitFor: async f => f() || null, trunc: s => s };
    const location = { pathname: '/groups/111' };
    const ctx = vm.createContext({ window: { __fb: G }, document: doc, location, HTMLInputElement: Input, HTMLTextAreaElement: Input, Event: class { constructor(t, o) { Object.assign(this, { type: t }, o); } } });
    // after setVal fires 'input', refresh results (helper does not call _oninput; emulate here)
    const origSetValCheck = search;
    Object.defineProperty(search, 'value', { get() { return search._v || ''; }, set(v) { search._v = v; } });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/act.js'), 'utf8'), ctx);
    // patch: setVal dispatches generic input event; emulate browser by hooking dispatchEvent
    search.dispatchEvent = ev => { if (ev.type === 'input') show(search._v); };
    search._click = null;
    return { G, state: () => ({ sent, cancelled, picked, dialogOpen, results }) };
  }

  { // two friends, dry run: exact counts, cancelled, nothing sent
    const { G, state } = build();
    const r = await G.groupInvite(['Alice Friend', 'Bob Friend'], true);
    assert.strictEqual(r, 'selected\t2');
    assert.strictEqual(state().sent, null);
    assert.strictEqual(state().cancelled, 1);
  }
  { // real send
    const { G } = build();
    const r = await G.groupInvite(['Alice Friend'], false);
    assert.strictEqual(r, 'invited\t1');
  }
  { // unknown friend: nothing sent
    const { G, state } = build();
    const r = await G.groupInvite(['No Such Person'], true);
    assert.match(r, /no friend named/);
    assert.strictEqual(state().sent, null);
  }
  { // duplicated name: nothing sent
    const { G, state } = build();
    const r = await G.groupInvite(['Tanya Warner'], true);
    assert.match(r, /more than one/);
    assert.strictEqual(state().sent, null);
  }
  { // admin view has no membership button, only Invite: dry run still selects
    const { G, state } = build(true);
    const r = await G.groupInvite(['Alice Friend'], true);
    assert.strictEqual(r, 'selected\t1');
    assert.strictEqual(state().sent, null);
  }
  console.log('js groupInvite ok');
})().catch(e => { console.error(e); process.exit(1); });

// profile: a profile page whose layout never mounts a [role=tablist] must
// still read — only the header h1 is guaranteed (BlindFB #28). Before the
// fix this returned 'profile not found / not accessible' even when signed
// in, which failed BlindFB's sign-in session verification.
(async () => {
  const vm = require('vm');
  const nameEl = { children: [], innerText: 'Michal Suchy' };
  const mainEl = {
    querySelector: sel => (sel === 'h1' ? nameEl : null),
    querySelectorAll: sel => (sel === 'h1,h2,span,div' ? [nameEl] : []),
  };
  const G = {
    sleep: async () => {}, clean: s => String(s || '').trim(), vtext: () => [],
    waitFor: async f => f() || null, canon: h => h, trunc: s => s,
    groupPath: s => s, profilePath: s => s, TIME: /$^/, SPON: /$^/, ACT: /$^/,
    scrollerOf: () => null, num: () => 0, pageLoading: () => false,
  };
  const ctx = vm.createContext({
    window: { __fb: G },
    document: { querySelector: sel => (sel === '[role=main]' ? mainEl : null), querySelectorAll: () => [], title: 'Michal Suchy' },
    location: { href: 'https://www.facebook.com/profile.php?id=123' },
    URL, Node: { DOCUMENT_POSITION_PRECEDING: 2 },
    getComputedStyle: () => ({ fontSize: '28px' }),
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/ops.js'), 'utf8'), ctx);
  const out = await G.profile(0);
  assert(!out.err, 'profile without tablist should read, got: ' + (out && out.err));
  assert(out.lines.some(l => l.startsWith('name\tMichal Suchy')), 'profile name line missing: ' + JSON.stringify(out.lines));
  console.log('js profile no-tablist ok');
})().catch(e => { console.error(e); process.exit(1); });
